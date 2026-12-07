import { isSolid } from "../blocks.js";
import { ChunkDataExt } from "../chunk/extChunk.js";
import { vec3 } from "../geom.js";
import { UIntMeshData } from "../mesh/uIntMesh.js";
import { editMesher } from "../world/chunkEditor.js";

/** the meshers' input cells (a chunk with its 1 block border, 34 a side) */
const SIDE = 34;
/** the block's cell in the chunk meshed: its neighbours round it inside the chunk too (their faces left out) */
const AT = 1;
/** the neighbourhood's cells (index: x fastest, then y, z) above and below the block */
const ABOVE = 22, BELOW = 4;

/**
 * Draws the falling blocks (world/fallingBlocks.js, EntityView.falling) as the blocks they are, with the cube program,
 * from their start to their end (EntityView.schedule: shown in step with their blocks, the block gone as its falling one
 * appears and back). Each keeps one lighting all the way down: meshed once, when it's first drawn, by the quick mesher
 * with the neighbourhood of the cell it starts from (the 3 × 3 × 3 blocks round it and their light, the page's world),
 * only its own faces kept, lit and shaded (AO) as the block was there; its top and bottom not hidden by the blocks over
 * and under that cell (it moves off them: they'd leave a hole), its top in the dark with a block over it (in the page's
 * world, or another falling block in its column: a column's middle covered as it was).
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
        for (const [id, e] of view.falling) {
            if (e.waiting)
                continue;
            const x = Math.floor(e.x), y = Math.floor(e.y);
            let mesh = this.#meshes.get(id);
            if (mesh === undefined) {
                mesh = this.#mesh(e.state >>> 0, world, x, y, Math.round(e.z), this.#coveredAbove(view, x, y, e.z));
                this.#meshes.set(id, mesh);
            }
            // the mesh's block at the chunk's cell AT: moved to where it's drawn
            const t = mesh.mTranslation;
            t.x = x - AT;
            t.y = y - AT;
            t.z = e.z - AT;
            drawer.draw(mesh);
        }
        // the meshes of the ones gone
        for (const [id, mesh] of this.#meshes)
            if (!view.falling.has(id)) {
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

    /**
     * A falling block's mesh in the neighbourhood of cell x, y, z: its top and bottom not hidden by the blocks over and
     * under the cell (it moves off them).
     * @param {boolean} covered another falling block over it (its top dark)
     */
    #mesh(block, world, x, y, z, covered) {
        const blocks = this.#blocks, light = this.#light;
        for (let k = 0; k < 27; k++) {
            const dx = k % 3 - 1, dy = (k / 3 | 0) % 3 - 1, dz = (k / 9 | 0) - 1;
            blocks[k] = k === 13 ? block : world.blockAt(x + dx, y + dy, z + dz) >>> 0;
            light[k] = world.lightAt(x + dx, y + dy, z + dz);
        }
        // over it a falling block or a block in the world: its top in the dark (ownFaces), not hidden
        const dark = covered || isSolid(blocks[ABOVE]);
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
