import { isSolid, MAX_BLOCK_ID } from "../blocks.js";
import { ChunkDataExt } from "../chunk/extChunk.js";
import { vec3 } from "../geom.js";
import { UIntMeshData } from "../mesh/uIntMesh.js";
import { editMesher } from "../world/chunkEditor.js";

/** the meshers' input cells (a chunk with its 1 block border, 34 a side) */
const SIDE = 34;
/** the block's cell in the chunk meshed: its neighbours round it inside the chunk too (their faces left out) */
const AT = 1;
/** ms a landed one is drawn at most, waiting for its block in the page's world */
const LANDED_WAIT = 2000;
/** the neighbourhood's cells (index: x fastest, then y, z) above and below the block */
const ABOVE = 22, BELOW = 4;

/**
 * Draws the falling blocks (world/fallingBlocks.js, EntityView.falling) as the blocks they are, with the cube program.
 * Each keeps one lighting all the way down: meshed once, when it's first seen, by the quick mesher with the
 * neighbourhood of the cell it starts from (the 3 × 3 × 3 blocks round it and their light, the page's world), only its
 * own faces kept, lit and shaded (AO) as the block was there; its top and bottom not hidden by the blocks over and
 * under that cell (it moves off them: they'd leave a hole), its top in the dark with a block over it (in the page's
 * world, or another falling block in its column: a column's middle covered as it was). As it starts, its block's gone
 * from the page's world at once (EntityView.onFallingStart: World). Once it's landed (the newest update's speed 0:
 * fallingBlocks.js), not drawn when its block's in its cell in the page's world (the chunk with it here): that block's
 * drawn there (both: fighting for depth); until then drawn where it landed (LANDED_WAIT at most), after it's gone from
 * the updates too: the worker sends a chunk again only so often (world.chunkUpdateInterval), so the one landing just
 * after another in the same chunk comes a while later (nothing there meanwhile).
 */
export class FallingBlockRenderer {
    /** @type {import("../mesh/uIntMesh.js").UIntMeshHandler} */
    #handler;
    /** each one's mesh (by id), made when it's first seen, freed when it's gone
     * @type {Map<number, import("../mesh/uIntMesh.js").UIntMesh>} */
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
            const block = e.state >>> 0, x = Math.floor(e.x), y = Math.floor(e.y);
            // its cell in the newest update (not where it's drawn: a few ticks behind): where it starts, where it landed
            const newestZ = Math.round(e.states[e.newest * 5 + 2]);
            if (!this.#meshes.has(id))
                this.#meshes.set(id, this.#mesh(block, world, x, y, newestZ, e.speed > 0, this.#coveredAbove(view, x, y, e.z)));
            if (e.speed === 0 && !this.#landed.has(id))
                this.#landed.set(id, { x, y, z: newestZ, block, since: now });
            if (e.speed === 0 && there(block, x, y, newestZ))
                continue;
            this.#drawAt(this.#meshes.get(id), x, y, e.z, drawer);
        }
        // landed, gone from the updates, its block not here yet: still drawn there
        for (const [id, l] of this.#landed) {
            if (there(l.block, l.x, l.y, l.z) || now - l.since > LANDED_WAIT)
                this.#landed.delete(id);
            else if (!view.falling.has(id))
                this.#drawAt(this.#meshes.get(id), l.x, l.y, l.z, drawer);
        }
        // the meshes of the ones gone
        for (const [id, mesh] of this.#meshes)
            if (!view.falling.has(id) && !this.#landed.has(id)) {
                this.#meshes.delete(id);
                this.#handler.dispose(mesh);
            }
    }

    /** whether another falling block (falling, or landed: settling) is over one at height z in column x, y, at any
     * height: it'll land on it (a column's gaps grow as it falls, each block starting a while after the one under it) */
    #coveredAbove(view, x, y, z) {
        for (const o of view.falling.values())
            if (Math.floor(o.x) === x && Math.floor(o.y) === y && o.z > z)
                return true;
        return false;
    }

    /** a falling block's mesh drawn in column x, y at height z (its bottom) */
    #drawAt(mesh, x, y, z, drawer) {
        if (mesh === undefined)
            return;
        // the mesh's block at the chunk's cell AT: moved to where it's drawn
        const t = mesh.mTranslation;
        t.x = x - AT;
        t.y = y - AT;
        t.z = z - AT;
        drawer.draw(mesh);
    }

    /**
     * A block's mesh in the neighbourhood of cell x, y, z.
     * @param {boolean} moving its top and bottom not hidden by the blocks over and under the cell (it moves off them)
     * @param {boolean} covered another falling block over it (its top dark)
     */
    #mesh(block, world, x, y, z, moving, covered) {
        const blocks = this.#blocks, light = this.#light;
        for (let k = 0; k < 27; k++) {
            const dx = k % 3 - 1, dy = (k / 3 | 0) % 3 - 1, dz = (k / 9 | 0) - 1;
            blocks[k] = k === 13 ? block : world.blockAt(x + dx, y + dy, z + dz) >>> 0;
            light[k] = world.lightAt(x + dx, y + dy, z + dz);
        }
        // over it a falling block or, moving, a block still in the world: its top in the dark (ownFaces), not hidden
        const dark = covered || (moving && isSolid(blocks[ABOVE]));
        if (moving)
            blocks[ABOVE] = blocks[BELOW] = 0;
        const chunk = this.#chunk, cellLight = this.#cellLight;
        for (let k = 0; k < 27; k++) {
            const cx = AT + k % 3 - 1, cy = AT + (k / 3 | 0) % 3 - 1, cz = AT + (k / 9 | 0) - 1;
            chunk.setVoxelXYZ(cx, cy, cz, blocks[k]);
            cellLight[((cz + 1) * SIDE + cy + 1) * SIDE + cx + 1] = light[k];
        }
        const meshed = editMesher.createMesh(vec3(0, 0, 0), chunk, cellLight);
        for (let k = 0; k < 27; k++)
            chunk.setVoxelXYZ(AT + k % 3 - 1, AT + (k / 3 | 0) % 3 - 1, AT + (k / 9 | 0) - 1, 0);
        return this.#handler.upload(ownFaces(meshed, dark));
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
