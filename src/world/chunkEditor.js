import { BLOCK_IDS } from "../blocks.js";
import { CHUNK_SIZE, CHUNK_SIZE_BIT_LEN, CHUNK_SIZE_MASK } from "../chunk/chunk.js";
import { ChunkDataExt } from "../chunk/extChunk.js";
import { vec3 } from "../geom.js";
import { Logger } from "../logging.js";
import { MeshHandler } from "../mesh/mesh.js";
import { UIntExtWasmMesher } from "../mesh/uIntWasmMesher.js";
import { Settings } from "../settings.js";
import { MovingAverage, perfDiff } from "../utils.js";
import { ChunkResponse } from "../worker/common.js";
import { ChunkEntry } from "./chunkEntry.js";
import { ChunkManager } from "./chunkManager.js";
import { WorldClient } from "./worldClient.js";

const logger = new Logger("ChunkEditor");

// unoptimized but fast mesher for predicted edits; the optimized mesh comes from the world worker
export const editMesher = await UIntExtWasmMesher.createFastMesher({ cutout: Settings.render.cutoutLeaves, cutoutBuried: Settings.render.cutoutBuriedLeaves });

/**
 * The client's own block edits. The world worker owns the world, so an edit is sent there, and predicted here until
 * the worker's chunk messages include it: the client's chunk data changes right away (reads see it at once), and the
 * chunks whose data contains the block get a quick, unoptimized mesh in the next {@link update}, once per frame
 * however many edits they got.
 *
 * Every edit has a seq, and every chunk message says the last seq the worker had applied (editAck). A message is a
 * snapshot of the worker's world, so it replaces the client's data; edits after its editAck aren't in it yet and are
 * applied again on top ({@link onChunkData}).
 */
/**
 * A change the world worker made (WorldChange): which (its falling block's id, start or end), the cell, its old and new
 * value, the chunk updates' version then.
 * @typedef {{id: number, start: boolean, x: number, y: number, z: number, old: number, value: number, version: number}} RemoteChange
 */

export class ChunkEditor {
    #chunks;
    #worldClient;
    #meshHandler;
    /** edits sent and not acknowledged by the worker yet, in seq order
     * @type {Array<{seq: number, ix: number, iy: number, iz: number, value: number}>} */
    #pendingEdits = [];
    /** the world worker's changes (addChange) not done with yet: shown or not
     * @type {Array<RemoteChange & {shown: boolean}>} */
    #changes = [];
    /** loaded chunks whose data changed since the last update, get a quick mesh in it
     * @type {Set<ChunkEntry>} */
    #quickMeshQueue = new Set();
    /** the quick mesher's time per chunk, ms, over the last quick meshes */
    #meshTime = new MovingAverage(50);

    /**
     * @param {ChunkManager} chunks
     * @param {WorldClient} worldClient
     * @param {MeshHandler} meshHandler
     */
    constructor(chunks, worldClient, meshHandler) {
        this.#chunks = chunks;
        this.#worldClient = worldClient;
        this.#meshHandler = meshHandler;
    }

    /** the quick mesher's time per chunk, ms: the moving average of the last 50 (0 before the first) */
    get quickMeshTime() {
        return this.#meshTime.average();
    }

    /**
     * Changes a block in a loaded chunk. Chunk space coordinates (iz is the height).
     * @returns {boolean} whether the block was changed
     */
    setBlock(ix, iy, iz, value) {
        const start = performance.now();
        value >>>= 0; // BLOCK_IDS with the solid bit are negative, chunk data (Uint32Array) returns them unsigned
        const entry = this.#chunks.getLoaded(ix >> CHUNK_SIZE_BIT_LEN, iy >> CHUNK_SIZE_BIT_LEN, iz >> CHUNK_SIZE_BIT_LEN);
        if (entry === undefined)
            return false;
        const bx = ix & CHUNK_SIZE_MASK;
        const by = iy & CHUNK_SIZE_MASK;
        const bh = iz & CHUNK_SIZE_MASK;
        if (entry.chunk.data.getVoxelXYZ(bx, by, bh) === value)
            return false;

        const seq = this.#worldClient.edit(vec3(ix, iy, iz), value);
        this.#pendingEdits.push({ seq, ix, iy, iz, value });

        // the chunk loads a neighbour's border only if it has blocks next to that side; a placed block may be the
        // first one there, so take the cells around it from the loaded neighbours (its faces and shading need them)
        this.#syncBorderAround(entry, bx, by, bh);
        let changed = 0;
        const cx = entry.position.x, cy = entry.position.y, cz = entry.position.z;
        for (let dz = -1; dz <= 1; dz++)
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    const neighbour = this.#chunks.getLoaded(cx + dx, cy + dy, cz + dz);
                    if (neighbour !== undefined && this.#apply(neighbour, ix, iy, iz, value))
                        changed++;
                }

        logger.debug(() => `block (${ix}, ${iy}, ${iz}) set, ${changed} chunks changed in ${perfDiff(start)} ms`);
        return true;
    }

    /**
     * A change the world worker made (WorldChange: a block becoming a falling one, or back), shown when its time comes
     * (showChange: in step with the entities); until then its old value's kept, after it its new one, in the chunks'
     * data and their quick meshes, whatever chunk updates come meanwhile (as edits: an update older than it is behind
     * it, a newer one ahead of the time it's shown); dropped once shown and in an update of its chunk newer than it.
     * @param {RemoteChange} change
     */
    addChange(change) {
        this.#changes.push({ ...change, shown: false });
    }

    /** a change (addChange) shown now: its new value in the chunks' data, quick meshed */
    showChange(change) {
        const c = this.#changes.find(c => c.id === change.id && c.start === change.start);
        if (c === undefined)
            return;
        c.shown = true;
        this.#applyNear(c.x, c.y, c.z, c.value);
    }

    /** a block's value into the loaded chunks with it in their data (its own, its neighbours' borders) */
    #applyNear(ix, iy, iz, value) {
        const cx = ix >> CHUNK_SIZE_BIT_LEN, cy = iy >> CHUNK_SIZE_BIT_LEN, cz = iz >> CHUNK_SIZE_BIT_LEN;
        for (let dz = -1; dz <= 1; dz++)
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    const neighbour = this.#chunks.getLoaded(cx + dx, cy + dy, cz + dz);
                    if (neighbour !== undefined)
                        this.#apply(neighbour, ix, iy, iz, value >>> 0);
                }
    }

    /**
     * After a chunk message was applied: drops the acknowledged edits, applies the others to the new data.
     * @param {ChunkEntry | undefined} entry undefined if the message wasn't applied
     * @param {ChunkResponse} response
     */
    onChunkData(entry, response) {
        let acknowledged = 0;
        while (acknowledged < this.#pendingEdits.length && this.#pendingEdits[acknowledged].seq <= response.editAck)
            acknowledged++;
        if (acknowledged > 0)
            this.#pendingEdits.splice(0, acknowledged);
        if (entry === undefined)
            return;
        for (const edit of this.#pendingEdits)
            this.#apply(entry, edit.ix, edit.iy, edit.iz, edit.value);
        // the worker's changes (addChange): its old value until shown, its new one after; done with once shown and in
        // an update of its own chunk newer than it
        const p = entry.position;
        this.#changes = this.#changes.filter(c => {
            const own = c.x >> CHUNK_SIZE_BIT_LEN === p.x && c.y >> CHUNK_SIZE_BIT_LEN === p.y && c.z >> CHUNK_SIZE_BIT_LEN === p.z;
            if (c.shown && own && response.version > c.version)
                return false;
            this.#apply(entry, c.x, c.y, c.z, (c.shown ? c.value : c.old) >>> 0);
            return true;
        });
    }

    /**
     * Quick meshes for the chunks changed since the last update. Call once per frame, after the chunk manager applied
     * chunk messages.
     */
    update() {
        if (this.#quickMeshQueue.size === 0)
            return;
        const start = performance.now();
        for (const entry of this.#quickMeshQueue)
            if (entry.loaded && this.#chunks.contains(entry))
                this.#replaceMesh(entry);
        logger.debug(() => `${this.#quickMeshQueue.size} quick meshes in ${perfDiff(start)} ms`);
        this.#quickMeshQueue.clear();
    }

    /**
     * Writes a block into the chunk's extended data if it's in it (inside or in the border) and different there.
     * @param {ChunkEntry} entry a loaded chunk
     * @returns {boolean} whether the data changed
     */
    #apply(entry, ix, iy, iz, value) {
        // the block's cell in this chunk's extended data (32^3 plus a 1 block border from the neighbours)
        const ex = ix - (entry.position.x << CHUNK_SIZE_BIT_LEN) + 1;
        const ey = iy - (entry.position.y << CHUNK_SIZE_BIT_LEN) + 1;
        const eh = iz - (entry.position.z << CHUNK_SIZE_BIT_LEN) + 1;
        if (ex < 0 || ex > CHUNK_SIZE + 1 || ey < 0 || ey > CHUNK_SIZE + 1 || eh < 0 || eh > CHUNK_SIZE + 1)
            return false;
        const data = /** @type {ChunkDataExt} */ (entry.chunk.data);
        const old = data.getExtVoxel(ex, ey, eh);
        if (old === value)
            return false;
        data.setExtVoxel(ex, ey, eh, value);
        this.#predictLight(entry, ex, ey, eh, old, value);
        const inside = ex >= 1 && ex <= CHUNK_SIZE && ey >= 1 && ey <= CHUNK_SIZE && eh >= 1 && eh <= CHUNK_SIZE;
        if (inside && value !== BLOCK_IDS.EMPTY)
            entry.chunk.includeBlock(ex - 1, ey - 1, eh - 1);
        this.#quickMeshQueue.add(entry);
        return true;
    }

    /**
     * The light of a changed cell for the quick mesh, until the world worker's update has the real one: 0 for a solid
     * block (as the mesher expects); a cell opened (solid before: dug out), its brightest open neighbour's light, 1 less
     * (none: dark); one open before and after (a slab, an octant, water, a plant placed or changed) keeps its light, so
     * its faces' and its neighbours' don't flash darker. A chunk without light gets its own ({@link #startLight}).
     * @param {ChunkEntry} entry
     * @param {number} old the block before
     * @param {number} value the block now
     */
    #predictLight(entry, ex, ey, eh, old, value) {
        const size = CHUNK_SIZE + 2;
        const light = entry.light ??= this.#startLight(entry);
        const i = (eh * size + ey) * size + ex;
        if (value >>> 31) {
            light[i] = 0;
            return;
        }
        if (!(old >>> 31))
            return;
        const data = /** @type {ChunkDataExt} */ (entry.chunk.data);
        let sky = 0, block = 0;
        const from = (x, y, h) => {
            if (x < 0 || x >= size || y < 0 || y >= size || h < 0 || h >= size || data.getExtVoxel(x, y, h) >>> 31)
                return;
            const l = light[(h * size + y) * size + x];
            sky = Math.max(sky, 15 - (l & 15));
            block = Math.max(block, l >> 4);
        };
        from(ex - 1, ey, eh); from(ex + 1, ey, eh);
        from(ex, ey - 1, eh); from(ex, ey + 1, eh);
        from(ex, ey, eh - 1); from(ex, ey, eh + 1);
        light[i] = (15 - Math.max(0, sky - 1)) | Math.max(0, block - 1) << 4;
    }

    /**
     * The light of a chunk without any (ChunkResponse.light null), for its quick meshes: full sky light (all 0); a dark
     * one's (all solid, ChunkResponse.dark) darkness, its border cells the neighbours' light where they have it (a cave
     * dug into it from one lit beside it isn't dark at its mouth, nor lit all the way before the light pass).
     * @param {ChunkEntry} entry
     * @returns {Uint8Array}
     */
    #startLight(entry) {
        const size = CHUNK_SIZE + 2;
        const light = new Uint8Array(size ** 3);
        if (!entry.dark)
            return light;
        // sky darkness 15, no block light
        light.fill(15);
        const p = entry.position;
        for (let eh = 0; eh < size; eh++)
            for (let ey = 0; ey < size; ey++)
                for (let ex = 0; ex < size; ex++) {
                    const dx = ex === 0 ? -1 : (ex === size - 1 ? 1 : 0), dy = ey === 0 ? -1 : (ey === size - 1 ? 1 : 0);
                    const dz = eh === 0 ? -1 : (eh === size - 1 ? 1 : 0);
                    if (dx === 0 && dy === 0 && dz === 0)
                        continue;
                    const neighbour = this.#chunks.getLoaded(p.x + dx, p.y + dy, p.z + dz);
                    if (neighbour === undefined)
                        continue;
                    // the cell inside the neighbour, in its light (its own border included)
                    const nx = ex - dx * CHUNK_SIZE, ny = ey - dy * CHUNK_SIZE, nh = eh - dz * CHUNK_SIZE;
                    light[(eh * size + ey) * size + ex] = neighbour.light === null ? (neighbour.dark ? 15 : 0)
                        : neighbour.light[(nh * size + ny) * size + nx];
                }
        return light;
    }

    /**
     * Copies the border cells of the chunk's extended data around a block from the loaded neighbours.
     * @param {ChunkEntry} entry
     */
    #syncBorderAround(entry, bx, by, bh) {
        const data = /** @type {ChunkDataExt} */ (entry.chunk.data);
        const p = entry.position;
        for (let oz = -1; oz <= 1; oz++)
            for (let oy = -1; oy <= 1; oy++)
                for (let ox = -1; ox <= 1; ox++) {
                    const ex = bx + 1 + ox, ey = by + 1 + oy, eh = bh + 1 + oz;
                    // which neighbour the cell belongs to (0: inside this chunk)
                    const dx = ex === 0 ? -1 : (ex === CHUNK_SIZE + 1 ? 1 : 0);
                    const dy = ey === 0 ? -1 : (ey === CHUNK_SIZE + 1 ? 1 : 0);
                    const dz = eh === 0 ? -1 : (eh === CHUNK_SIZE + 1 ? 1 : 0);
                    if (dx === 0 && dy === 0 && dz === 0)
                        continue;
                    const neighbour = this.#chunks.getLoaded(p.x + dx, p.y + dy, p.z + dz);
                    if (neighbour === undefined)
                        continue;
                    const value = neighbour.chunk.data.getVoxelXYZ(ex - 1 - dx * CHUNK_SIZE, ey - 1 - dy * CHUNK_SIZE, eh - 1 - dz * CHUNK_SIZE);
                    data.setExtVoxel(ex, ey, eh, value);
                }
    }

    /**
     * Replaces the chunk's mesh with a quick one from its current data, with the light of the last chunk message (the
     * edit's own change to the light comes with the world worker's update).
     * @param {ChunkEntry} entry
     */
    #replaceMesh(entry) {
        const start = performance.now();
        const meshData = editMesher.createMesh(entry.position, /** @type {ChunkDataExt} */ (entry.chunk.data), entry.light);
        this.#meshTime.add(performance.now() - start);
        const oldMesh = entry.chunk.mesh;
        entry.chunk.mesh = meshData.isEmpty() ? null : this.#meshHandler.upload(meshData);
        if (oldMesh)
            this.#meshHandler.dispose(oldMesh);
    }
}
