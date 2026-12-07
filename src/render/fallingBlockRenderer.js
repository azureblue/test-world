import { isSolid, MAX_BLOCK_ID } from "../blocks.js";
import { ChunkDataExt } from "../chunk/extChunk.js";
import { vec3 } from "../geom.js";
import { UIntMeshData } from "../mesh/uIntMesh.js";
import { editMesher } from "../world/chunkEditor.js";

/** the meshers' input cells (a chunk with its 1 block border, 34 a side) */
const SIDE = 34;
/** the meshes kept (by neighbourhood), the least recently used dropped past it */
const KEPT = 64;
/** the block's cell in the chunk meshed: its neighbours round it inside the chunk too (their faces left out) */
const AT = 1;
/** ms a landed one is drawn at most, waiting for its block in the page's world */
const LANDED_WAIT = 2000;
/** the neighbourhood's cells (index: x fastest, then y, z) above and below the block */
const ABOVE = 22, BELOW = 4;
/** another falling block nearer above it than this (blocks): it covers its top */
const COVERED = 1.5;

/**
 * Draws the falling blocks (world/fallingBlocks.js, EntityView.falling) as the blocks they are, with the cube program:
 * each meshed by the quick mesher with the neighbourhood of the cell it's in now (the 3 × 3 × 3 blocks round it and
 * their light, the page's world), only its own faces kept: lit and shaded (AO) as the block would be there, so where
 * it lands it looks as the block put there does. Kept by neighbourhood (meshed again entering a cell that differs).
 * As it starts, its block's gone from the page's world at once (EntityView.onFallingStart: World). Once it's landed
 * (speed 0: fallingBlocks.js), not drawn when its block's in its cell in the page's world (the chunk with it here):
 * that block's drawn there (both: fighting for depth). A landed one
 * is drawn where it landed until its block is in the page's world (LANDED_WAIT at most), after it's gone from the
 * updates too: the worker sends a chunk again only so often (world.chunkUpdateInterval), so the one landing just after
 * another in the same chunk comes a while later (nothing there meanwhile). Moving, its top and bottom aren't hidden
 * by the blocks over and under its cell (it isn't flush with them: they'd leave a hole), and its top is in the dark
 * with a block over it, in the page's world or falling in its column (a column falling: covered as it was, not a
 * flash of light on the top in between).
 */
export class FallingBlockRenderer {
    /** @type {import("../mesh/uIntMesh.js").UIntMeshHandler} */
    #handler;
    /** its neighbourhood (key) -> its mesh, the last used last
     * @type {Map<string, import("../mesh/uIntMesh.js").UIntMesh>} */
    #meshes = new Map();
    #chunk = new ChunkDataExt();
    #cellLight = new Uint8Array(SIDE ** 3);
    /** the neighbourhood being looked at: blocks, light (27 each, x fastest) */
    #blocks = new Uint32Array(27);
    #light = new Uint8Array(27);
    /** the landed ones (by id) waiting for their block: where, which, since when (performance.now())
     * @type {Map<number, {x: number, y: number, z: number, block: number, since: number}>} */
    #landed = new Map();

    /** @param {import("../mesh/uIntMesh.js").UIntMeshHandler} handler */
    constructor(handler) {
        this.#handler = handler;
    }

    /**
     * With the cube program in use.
     * @param {import("../entities/entityView.js").EntityView} view
     * @param {{blockAt: (x: number, y: number, z: number) => number, lightAt: (x: number, y: number, z: number) => number}} world
     * @param {import("../mesh/uIntMesh.js").UIntMeshDrawer} drawer
     */
    draw(view, world, drawer) {
        const now = performance.now(), there = (block, x, y, z) => ((world.blockAt(x, y, z) ^ block) & (MAX_BLOCK_ID - 1)) === 0;
        for (const [id, e] of view.falling) {
            const block = e.state >>> 0, x = Math.floor(e.x), y = Math.floor(e.y), z = Math.round(e.z);
            if (e.speed === 0 && !this.#landed.has(id))
                this.#landed.set(id, { x, y, z, block, since: now });
            if (e.speed === 0 && there(block, x, y, z))
                continue;
            this.#drawAt(block, world, x, y, e.z, drawer, e.speed > 0, this.#coveredAbove(view, x, y, e.z));
        }
        // landed, gone from the updates, its block not here yet: still drawn there
        for (const [id, l] of this.#landed) {
            if (there(l.block, l.x, l.y, l.z) || now - l.since > LANDED_WAIT)
                this.#landed.delete(id);
            else if (!view.falling.has(id))
                this.#drawAt(l.block, world, l.x, l.y, l.z, drawer, false, false);
        }
    }

    /** whether another falling block (falling, or landed: settling) is over one at height z in column x, y, nearer than
     * COVERED */
    #coveredAbove(view, x, y, z) {
        for (const o of view.falling.values())
            if (Math.floor(o.x) === x && Math.floor(o.y) === y && o.z > z && o.z - z < COVERED)
                return true;
        return false;
    }

    /**
     * A block drawn in column x, y at height z (its bottom; its mesh by the highest cell it's in: a place's shading, the
     * floor's AO, only once it's all in its cell, landed).
     * @param {boolean} moving its top and bottom not hidden by the blocks over and under its cell
     * @param {boolean} covered another falling block over it (its top dark)
     */
    #drawAt(block, world, x, y, z, drawer, moving, covered) {
        const mesh = this.#mesh(block, world, x, y, Math.ceil(z - 1e-6), moving, covered);
        // the mesh's block at the chunk's cell AT: moved to where it's drawn
        const t = mesh.mTranslation;
        t.x = x - AT;
        t.y = y - AT;
        t.z = z - AT;
        drawer.draw(mesh);
    }

    /** the block's mesh in the neighbourhood of cell x, y, z (moving, covered: #drawAt) */
    #mesh(block, world, x, y, z, moving, covered) {
        const blocks = this.#blocks, light = this.#light;
        for (let k = 0; k < 27; k++) {
            const dx = k % 3 - 1, dy = (k / 3 | 0) % 3 - 1, dz = (k / 9 | 0) - 1;
            blocks[k] = k === 13 ? block : world.blockAt(x + dx, y + dy, z + dz) >>> 0;
            light[k] = world.lightAt(x + dx, y + dy, z + dz);
        }
        // over it a falling block (landed under it, settling, or falling just above it) or, moving, a block still in the
        // world: its top in the dark (ownFaces), not hidden
        const dark = covered || (moving && isSolid(blocks[ABOVE]));
        if (moving)
            blocks[ABOVE] = blocks[BELOW] = 0;
        const key = `${blocks.join()}|${light.join()}|${dark}`;
        let mesh = this.#meshes.get(key);
        if (mesh !== undefined) {
            this.#meshes.delete(key);
            this.#meshes.set(key, mesh);
            return mesh;
        }
        const chunk = this.#chunk, cellLight = this.#cellLight;
        for (let k = 0; k < 27; k++) {
            const cx = AT + k % 3 - 1, cy = AT + (k / 3 | 0) % 3 - 1, cz = AT + (k / 9 | 0) - 1;
            chunk.setVoxelXYZ(cx, cy, cz, blocks[k]);
            cellLight[((cz + 1) * SIDE + cy + 1) * SIDE + cx + 1] = light[k];
        }
        const meshed = editMesher.createMesh(vec3(0, 0, 0), chunk, cellLight);
        for (let k = 0; k < 27; k++)
            chunk.setVoxelXYZ(AT + k % 3 - 1, AT + (k / 3 | 0) % 3 - 1, AT + (k / 9 | 0) - 1, 0);
        mesh = this.#handler.upload(ownFaces(meshed, dark));
        this.#meshes.set(key, mesh);
        if (this.#meshes.size > KEPT) {
            const [oldest, old] = this.#meshes.entries().next().value;
            this.#meshes.delete(oldest);
            this.#handler.dispose(old);
        }
        return mesh;
    }
}

/**
 * Of a mesh of the block and its neighbours, the block's own faces: the solid quads (4 vertices of 2 uints) with every
 * corner in its cell (AT .. AT + 1 on each axis; a neighbour's faces there are hidden by the block: none of them is).
 * @param {UIntMeshData} meshData
 * @param {boolean} [darkTop] its top face in full shadow (the strongest AO at every vertex, its light kept), as a
 *   covered one
 * @returns {UIntMeshData}
 */
export function ownFaces(meshData, darkTop = false) {
    const data = meshData.data, kept = [];
    const inCell = (v) => v >= AT && v <= AT + 1;
    for (let q = 0; q < meshData.solidEnd; q += 8) {
        let own = true;
        for (let v = 0; v < 4 && own; v++) {
            const p = data[q + v * 2], aux = data[q + v * 2 + 1];
            own = inCell((p & 63) + (aux >>> 29 & 1) / 2) && inCell((p >>> 6 & 63) + (aux >>> 30 & 1) / 2) && inCell((p >>> 12 & 63) + (aux >>> 31) / 2);
        }
        if (!own)
            continue;
        const quad = data.slice(q, q + 8);
        // the top (direction 0): the full shadow (AO 3, both levels: aux bits 27..28 and 14..15), its light kept: the
        // sums (bits 18..23 sky darkness, 24..29 block light) over the open cells, now 1 (cube_solid.vert divides by
        // them: 4 less the shadow, 1 for 3)
        if (darkTop && (quad[1] >>> 16 & 7) === 0)
            for (let v = 0; v < 8; v += 2) {
                const shadow = quad[v + 1] >>> 27 & 3, open = shadow === 3 ? 1 : 4 - shadow;
                const sky = Math.round((quad[v] >>> 18 & 63) / open), block = Math.round((quad[v] >>> 24 & 63) / open);
                quad[v] = (quad[v] & ~(0xfff << 18)) | sky << 18 | block << 24;
                quad[v + 1] = (quad[v + 1] & ~(3 << 27 | 3 << 14)) | 3 << 27 | 3 << 14;
            }
        kept.push(...quad);
    }
    const n = kept.length;
    return new UIntMeshData(meshData.mTranslation, Uint32Array.from(kept), n, n, n, n, n, n, n);
}
