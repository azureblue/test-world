import { BLOCK_HEIGHT_FULL, BLOCK_IDS, blockFacing, blockHeight, blockOctants, getBlockById, isLiquid, modelState, isShaped, isSolid, isXQuads, modelConnections } from "../blocks.js";
import { Chunk, CHUNK_SIZE, CHUNK_SIZE_BIT_LEN, CHUNK_SIZE_MASK } from "../chunk/chunk.js";
import { FVec3 } from "../geom.js";
import { MeshHandler } from "../mesh/mesh.js";
import { Settings } from "../settings.js";
import { dayCycle } from "../sun.js";
import { EntityView } from "../entities/entityView.js";
import { PlayerBox, WORLD_CHANGE_FLOATS } from "../worker/common.js";
import { ChunkEditor } from "./chunkEditor.js";
import { ChunkManager } from "./chunkManager.js";

/**
 * The world as the rest of the game sees it: blocks to read and change, raycasts, the chunks to draw. It's the
 * client's copy: the world worker (worker/worldServer.js) owns the world and runs the simulation (flowing water);
 * chunks come from it through {@link ChunkManager}, the client's edits go to it through {@link ChunkEditor}, which
 * predicts them until the worker's chunk messages include them.
 *
 * Coordinates are the blocks' everywhere: x, y on the ground, z the height; the block (ix, iy, iz) fills
 * [ix, ix + 1) x [iy, iy + 1) x [iz, iz + 1). Only the camera's view matrix turns that into the screen's y up.
 */
export class World {
    #chunks;
    #editor;
    /** the animals, as the world worker sends them (docs/proposals/entities.md) */
    entities = new EntityView();

    /**
     * @param {MeshHandler} meshHandler
     */
    constructor(meshHandler) {
        this.#chunks = new ChunkManager(meshHandler, (entry, response) => this.#editor.onChunkData(entry, response));
        this.#editor = new ChunkEditor(this.#chunks, this.#chunks.worldClient, meshHandler);
        this.#chunks.worldClient.onEntities = (data, tick) => this.entities.onUpdate(data, tick, performance.now());
        // the worker's changes (falling blocks): each block's change kept by the editor, shown with its falling one when
        // the entities' time reaches it (a block gone as its falling one appears, and back)
        this.#chunks.worldClient.onWorldChange = (change) => {
            for (let o = 0; o < change.changes.length; o += WORLD_CHANGE_FLOATS) {
                const [start, id, x, y, z, old, value] = change.changes.subarray(o, o + WORLD_CHANGE_FLOATS);
                this.#editor.addChange({ id, start: start === 1, x, y, z, old, value, version: change.version });
            }
            this.entities.schedule(change.changes, change.tick);
        };
        this.entities.onChange = (c) => this.#editor.showChange(c);
        this.#chunks.worldClient.onWorldTime = (seconds) => {
            this.#worldTime = seconds;
            this.#worldTimeAt = performance.now();
        };
    }

    /** the number of chunks in the render range */
    get chunksInView() {
        return this.#chunks.chunksInRange;
    }

    /** the number of chunks in the render range that are loaded */
    get chunksLoaded() {
        return this.#chunks.loadedInRange;
    }

    /** the quick mesher's time per chunk (edits), ms, a moving average */
    get quickMeshTime() {
        return this.#editor.quickMeshTime;
    }

    /** chunk messages received from the world worker so far */
    get chunkMessages() {
        return this.#chunks.messagesReceived;
    }

    /**
     * Moves the center of the loaded range to the chunk of a position.
     */
    moveTo(x, y, z) {
        this.#chunks.setCenter(
            Math.floor(x) >> CHUNK_SIZE_BIT_LEN,
            Math.floor(y) >> CHUNK_SIZE_BIT_LEN,
            Math.floor(z) >> CHUNK_SIZE_BIT_LEN);
    }

    /** the player's box last sent (sent again when it moves) */
    #playerBox = new PlayerBox(NaN, NaN, NaN, 0, 0);

    /**
     * Tells the world worker where the player is, for its entities to bump into (docs/proposals/entities.md): its box,
     * when it moved.
     * @param {{x: number, y: number, z: number, width: number, height: number}} player
     */
    setPlayer(player) {
        const b = this.#playerBox;
        if (b.x === player.x && b.y === player.y && b.z === player.z && b.width === player.width && b.height === player.height)
            return;
        Object.assign(b, { x: player.x, y: player.y, z: player.z, width: player.width, height: player.height });
        this.#chunks.worldClient.setPlayer(b);
    }

    /** the world's time last told (WorldTime: the world server's), when it came; null: not told yet */
    #worldTime = null;
    #worldTimeAt = 0;

    /**
     * The world's time now: seconds since the first noon (sun.js DayCycle), the world server's moved on by the clock
     * since it came; null before the first.
     * @param {number} now performance.now()
     */
    worldTime(now) {
        return this.#worldTime === null ? null : this.#worldTime + (now - this.#worldTimeAt) / 1000;
    }

    /**
     * Where a new player starts (the generator's: ChunkGenerator.startPoint).
     * @returns {Promise<{x: number, y: number, z: number} | null>} the feet; null: anywhere
     */
    startPoint() {
        return this.#chunks.worldClient.startPoint();
    }

    /** Call once per frame. */
    update() {
        // chunk messages first, so a chunk with edits applied again on top gets its quick mesh in the same frame
        this.#chunks.update();
        this.#editor.update();
    }

    /**
     * @param {(chunk: Chunk) => void} chunkProcessor
     */
    forEachChunkInRangeFarToNear(chunkProcessor) {
        this.#chunks.forEachChunkInRangeFarToNear(chunkProcessor);
    }

    /**
     * @param {(chunk: Chunk) => void} chunkProcessor
     */
    forEachChunkInRangeNearToFar(chunkProcessor) {
        this.#chunks.forEachChunkInRangeNearToFar(chunkProcessor);
    }

    /**
     * Performs voxel-accurate DDA raycast without integer casting.
     * @param {FVec3} pos 
     * @param {FVec3} dir 
     * @param {number} maxDist - Maximum ray distance
     * Any non-empty block except water stops the ray (solid blocks, plants as full cubes, also plants in water; a
     * shaped block where the ray hits one of its octants, a model block where it hits one of its boxes); the starting cell stops
     * it only if it's solid (standing in a plant's cell doesn't keep targeting the plant).
     * @returns {{hit: boolean, x: number, y: number, z: number, block: number, nx: number, ny: number, nz: number,
     *   t: number, box?: number[]} | null} the hit block, the normal of the face the ray entered through (pointing back
     *   towards the ray origin; all 0 when the origin itself is inside the block) and how far along the ray it is; a
     *   model block's outline box (round its boxes, 0..1 in the cell)
     */
    raycasti(pos, dir, maxDist = 5) {
        let x = Math.floor(pos.x);
        let y = Math.floor(pos.y);
        let z = Math.floor(pos.z);

        // Direction of step in each axis (+1 or -1)
        const stepX = Math.sign(dir.x);
        const stepY = Math.sign(dir.y);
        const stepZ = Math.sign(dir.z);

        // How far along the ray we must move in order to cross a voxel boundary on each axis
        const tDeltaX = dir.x !== 0 ? Math.abs(1 / dir.x) : Infinity;
        const tDeltaY = dir.y !== 0 ? Math.abs(1 / dir.y) : Infinity;
        const tDeltaZ = dir.z !== 0 ? Math.abs(1 / dir.z) : Infinity;

        // Calculate initial tMax values: distance to the first voxel boundary
        const tMaxX = dir.x !== 0
            ? ((stepX > 0 ? (x + 1 - pos.x) : (pos.x - x)) * tDeltaX)
            : Infinity;
        const tMaxY = dir.y !== 0
            ? ((stepY > 0 ? (y + 1 - pos.y) : (pos.y - y)) * tDeltaY)
            : Infinity;
        const tMaxZ = dir.z !== 0
            ? ((stepZ > 0 ? (z + 1 - pos.z) : (pos.z - z)) * tDeltaZ)
            : Infinity;

        let tMax = { x: tMaxX, y: tMaxY, z: tMaxZ };
        let t = 0;
        // the face the ray entered the current voxel through is opposite to the last step
        let nx = 0, ny = 0, nz = 0;
        let first = true;

        while (t <= maxDist) {
            const block = this.blockAt(x, y, z);
            const shape = block === BLOCK_IDS.EMPTY ? null : getBlockById(block)?.shape ?? null;
            if (!first && isShaped(block)) {
                const hit = rayOctants(pos, dir, x, y, z, blockOctants(block));
                if (hit !== null && hit.t <= maxDist)
                    return { hit: true, x, y, z, block, nx: hit.nx, ny: hit.ny, nz: hit.nz, t: hit.t };
            } else if (shape !== null) {
                // a model block: its boxes (turned with it, a fence's arms where it connects), the nearest hit; the
                // outline round all of them
                const connections = modelConnections(block, (dx, dy) => this.blockAt(x + dx, y + dy, z)) & 15;
                const boxes = shape.boxesAt(blockFacing(block), connections, modelState(block));
                const cell = [x, y, z];
                let hit = null;
                for (const box of first ? [] : boxes) {
                    const h = rayBox([pos.x, pos.y, pos.z], [dir.x, dir.y, dir.z], cell.map((c, a) => c + box[a]), cell.map((c, a) => c + box[a + 3]));
                    if (h !== null && (hit === null || h.t < hit.t))
                        hit = h;
                }
                if (hit !== null && hit.t <= maxDist) {
                    const outline = [0, 1, 2].map(a => Math.min(...boxes.map(b => b[a]))).concat([3, 4, 5].map(a => Math.max(...boxes.map(b => b[a]))));
                    return { hit: true, x, y, z, block, nx: hit.nx, ny: hit.ny, nz: hit.nz, t: hit.t, box: outline };
                }
            } else if (first ? isSolid(block) : block !== BLOCK_IDS.EMPTY && (!isLiquid(block) || isXQuads(block))) {
                return { hit: true, x, y, z, block, nx, ny, nz, t };
            }
            first = false;

            // Step to the next voxel
            if (tMax.x < tMax.y && tMax.x < tMax.z) {
                x += stepX;
                t = tMax.x;
                tMax.x += tDeltaX;
                nx = -stepX; ny = 0; nz = 0;
            } else if (tMax.y < tMax.z) {
                y += stepY;
                t = tMax.y;
                tMax.y += tDeltaY;
                nx = 0; ny = -stepY; nz = 0;
            } else {
                z += stepZ;
                t = tMax.z;
                tMax.z += tDeltaZ;
                nx = 0; ny = 0; nz = -stepZ;
            }
        }

        return null;
    }

    /**
     * Changes a block in a loaded chunk, see {@link ChunkEditor}.
     * @returns {boolean} whether the block was changed
     */
    setBlock(ix, iy, iz, value) {
        return this.#editor.setBlock(ix, iy, iz, value);
    }

    /**
     * Saves the changed chunks of a saved world now (the world worker also does every Settings.world.saveInterval, if
     * it's above 0); the edits made before are in it.
     * @returns {Promise<number>} the chunks written
     */
    save() {
        return this.#chunks.worldClient.save();
    }

    /**
     * Whether the chunk holding a block is loaded (blockAt returns EMPTY for blocks of chunks that aren't).
     */
    isLoaded(ix, iy, iz) {
        return this.#chunks.getLoaded(ix >> CHUNK_SIZE_BIT_LEN, iy >> CHUNK_SIZE_BIT_LEN, iz >> CHUNK_SIZE_BIT_LEN) !== undefined;
    }

    /**
     * Whether a point is under the water surface: in a water cell, below its level (as the mesher draws it).
     */
    isInWater(x, y, z) {
        const iz = Math.floor(z);
        const block = this.blockAt(Math.floor(x), Math.floor(y), iz);
        return isLiquid(block) && z - iz < blockHeight(block) / BLOCK_HEIGHT_FULL;
    }

    /**
     * @returns {number} the block, EMPTY in chunks that aren't loaded
     */
    blockAt(ix, iy, iz) {
        const entry = this.#chunks.getLoaded(ix >> CHUNK_SIZE_BIT_LEN, iy >> CHUNK_SIZE_BIT_LEN, iz >> CHUNK_SIZE_BIT_LEN);
        if (entry === undefined)
            return BLOCK_IDS.EMPTY;
        return entry.chunk.data.getVoxelXYZ(ix & CHUNK_SIZE_MASK, iy & CHUNK_SIZE_MASK, iz & CHUNK_SIZE_MASK);
    }

    /**
     * A cell's light as the meshers have it: bits 0..3 the sky darkness (15 - sky light), 4..7 the block light. In chunks
     * without light (ChunkResponse.light null) or not loaded full sky light and no block light (0), in a dark one's
     * (ChunkResponse.dark) none (15).
     */
    lightAt(ix, iy, iz) {
        return lightIn(this.#chunks.getLoaded(ix >> CHUNK_SIZE_BIT_LEN, iy >> CHUNK_SIZE_BIT_LEN, iz >> CHUNK_SIZE_BIT_LEN), ix, iy, iz);
    }

    /**
     * The light at a point, smooth: the 8 cells around it blended by how near it is to their middles (the solid ones
     * left out: they hold no light), so something moving through the cells (an animal) changes its light gradually.
     * The 8 cells are mostly in one chunk: then it's looked up once (else each cell's).
     * @param {{sky: number, block: number}} out sky darkness and block light, 0..15 (fractions between)
     */
    smoothLightAt(x, y, z, out) {
        const fx = x - 0.5, fy = y - 0.5, fz = z - 0.5;
        const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz), tx = fx - x0, ty = fy - y0, tz = fz - z0;
        const b = CHUNK_SIZE_BIT_LEN, cx = x0 >> b, cy = y0 >> b, cz = z0 >> b;
        const oneChunk = (x0 + 1) >> b === cx && (y0 + 1) >> b === cy && (z0 + 1) >> b === cz;
        const chunk = oneChunk ? this.#chunks.getLoaded(cx, cy, cz) : undefined;
        let weights = 0, sky = 0, block = 0;
        for (let k = 0; k < 8; k++) {
            const dx = k & 1, dy = k >> 1 & 1, dz = k >> 2, ix = x0 + dx, iy = y0 + dy, iz = z0 + dz;
            const weight = (dx ? tx : 1 - tx) * (dy ? ty : 1 - ty) * (dz ? tz : 1 - tz);
            if (weight === 0)
                continue;
            const entry = oneChunk ? chunk : this.#chunks.getLoaded(ix >> b, iy >> b, iz >> b);
            if (entry !== undefined && isSolid(entry.chunk.data.getVoxelXYZ(ix & CHUNK_SIZE_MASK, iy & CHUNK_SIZE_MASK, iz & CHUNK_SIZE_MASK)))
                continue;
            const l = lightIn(entry, ix, iy, iz);
            sky += weight * (l & 15);
            block += weight * (l >> 4 & 15);
            weights += weight;
        }
        if (weights === 0) {
            // all solid round it (inside a wall): its own cell's
            const l = this.lightAt(Math.floor(x), Math.floor(y), Math.floor(z));
            out.sky = l & 15;
            out.block = l >> 4 & 15;
        } else {
            out.sky = sky / weights;
            out.block = block / weights;
        }
    }

    /**
     * The brightness of a cell's light, 0..1, as cube_solid.vert works it out (without the faces' shading): in chunks
     * without light (ChunkResponse.light null) or not loaded, full sky light's (its strength now: sun.js) and no block light,
     * in a dark one's (ChunkResponse.dark) none.
     */
    brightnessAt(ix, iy, iz) {
        const l = this.lightAt(ix, iy, iz);
        const falloff = Settings.light.falloff, sun = dayCycle.skyLight;
        // sky light 0..15 from falloff ^ 7 to 1; block light 0..15 on the lightmap curve, from sky light 0's darkness
        const dark = Math.pow(falloff, 7), r = 1 - (l >> 4) / 15;
        return Math.max(Math.pow(falloff, (15 - (15 - (l & 15)) * sun) * 7 / 15), dark + (1 - dark) * (1 - r) / (r * 3 + 1));
    }
}

/**
 * A cell's light in its chunk's entry (World.lightAt): the cell in the light, the chunk with a 1 block border; none
 * (not loaded, no light) full sky light, a dark one's none.
 */
function lightIn(entry, ix, iy, iz) {
    const size = CHUNK_SIZE + 2;
    return entry?.light == null ? (entry?.dark ? 15 : 0)
        : entry.light[(((iz & CHUNK_SIZE_MASK) + 1) * size + (iy & CHUNK_SIZE_MASK) + 1) * size + (ix & CHUNK_SIZE_MASK) + 1];
}

/**
 * A position, and the block, chunk and block in its chunk holding it.
 */
export class Position {
    x = 0; y = 0; z = 0;

    set(x, y, z) {
        this.x = x;
        this.y = y;
        this.z = z;
    }

    get ix() {
        return Math.floor(this.x);
    }

    get iy() {
        return Math.floor(this.y);
    }

    get iz() {
        return Math.floor(this.z);
    }

    get cx() {
        return this.ix >> CHUNK_SIZE_BIT_LEN;
    }

    get cy() {
        return this.iy >> CHUNK_SIZE_BIT_LEN;
    }

    get cz() {
        return this.iz >> CHUNK_SIZE_BIT_LEN;
    }

    get bx() {
        return this.ix & CHUNK_SIZE_MASK;
    }

    get by() {
        return this.iy & CHUNK_SIZE_MASK;
    }

    get bz() {
        return this.iz & CHUNK_SIZE_MASK;
    }
}

/**
 * Where a ray hits a box, if it does (the slab method: it's in the box between the last entry and the first exit over
 * the axes).
 * @param {number[]} origin
 * @param {number[]} d the direction
 * @param {number[]} lo the box's low corner
 * @param {number[]} hi its high corner
 * @returns {{t: number, nx: number, ny: number, nz: number} | null} how far along the ray, and the normal of the face
 *   it enters through; null if it misses or the origin is in the box
 */
function rayBox(origin, d, lo, hi) {
    let enter = -Infinity, exit = Infinity, axis = -1;
    for (let a = 0; a < 3; a++) {
        if (d[a] === 0) {
            if (origin[a] < lo[a] || origin[a] > hi[a])
                return null;
            continue;
        }
        const t0 = (lo[a] - origin[a]) / d[a], t1 = (hi[a] - origin[a]) / d[a];
        const near = Math.min(t0, t1), far = Math.max(t0, t1);
        if (near > enter) {
            enter = near;
            axis = a;
        }
        exit = Math.min(exit, far);
    }
    if (axis < 0 || enter > exit || enter < 0)
        return null;
    const n = [0, 0, 0];
    n[axis] = -Math.sign(d[axis]);
    return { t: enter, nx: n[0], ny: n[1], nz: n[2] };
}

/**
 * Where a ray hits the first of a cell's octants (half-block boxes), if it does.
 * @param {FVec3} pos
 * @param {FVec3} dir
 * @param {number} octants bit ox | oy << 1 | oz << 2 (blockOctants)
 * @returns {{t: number, nx: number, ny: number, nz: number} | null} how far along the ray, and the normal of the face
 *   it enters through
 */
function rayOctants(pos, dir, x, y, z, octants) {
    const origin = [pos.x, pos.y, pos.z], d = [dir.x, dir.y, dir.z], cell = [x, y, z];
    let best = null;
    for (let o = 0; o < 8; o++) {
        if (!(octants >> o & 1))
            continue;
        const lo = cell.map((c, a) => c + (o >> a & 1) / 2), hit = rayBox(origin, d, lo, lo.map(c => c + 0.5));
        if (hit !== null && (best === null || hit.t < best.t))
            best = hit;
    }
    return best;
}
