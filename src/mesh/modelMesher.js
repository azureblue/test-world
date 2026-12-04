import { blockFacing, getBlockById, isSolid, MAX_BLOCK_ID } from "../blocks.js";

/**
 * The model blocks' mesh (docs/proposals/block-models.md): each model block's quads (models.js, for its facing and
 * connections: a fence's arms towards fences and solid cubes; a bar between two fences drawn once, by the one on the -x
 * or -y side, across both cells) moved to its cell, after the wasm meshers' output, drawn in their own pass (model.vert
 * / model.frag). A quad on its cell's side against a solid block, or where it connects, is left out.
 *
 * A vertex is two words (6 per quad: v0 v1 v2, v0 v2 v3):
 * - x, y, z in sixteenths of a block in the chunk (10 bits each, 0..512);
 * - u, v the texture coordinates in sixteenths (5 bits each, 0..16), the texture (8), the direction (3), the cell's
 *   light (as the meshers' input: sky darkness 4, block light 4).
 *
 * ```
 *   zzzzzzzzzzyyyyyyyyyyxxxxxxxxxx
 *      bbbbddddnnnttttttttvvvvvuuuuu
 * 10987654321098765432109876543210
 * ```
 */

const SIZE_E = 34;
/** an input cell's neighbour by direction (up, front -y, left -x, back +y, right +x, down) */
const STEPS = [SIZE_E * SIZE_E, -SIZE_E, -1, SIZE_E, 1, -SIZE_E * SIZE_E];
/** by direction: the axis of its normal, whether it points along it */
const NORMAL_AXIS = [2, 1, 0, 1, 0, 2];
const NORMAL_POSITIVE = [true, false, false, true, true, false];

/** the models by block id, null for blocks that aren't models */
const MODELS = Array.from({ length: MAX_BLOCK_ID }, (_, id) => getBlockById(id)?.shape ?? null);
/** 1 for the ids of model blocks: the scan's quick test */
const IS_MODEL = Uint8Array.from(MODELS, m => m !== null ? 1 : 0);
/** the group a model connects to by id (models.js connects), null: none */
const CONNECTS = MODELS.map(m => m?.connects ?? null);

/**
 * The model blocks' vertices of a chunk.
 * @param {Uint32Array} cells the meshers' input: the chunk with a 1 block border, 34³ cells (ChunkDataExt.rawData)
 * @param {Uint8Array | null} light the cells' light (the same order; bits 0..3 the sky darkness, 4..7 the block light),
 *   null: full sky light
 * @returns {Uint32Array | null} the vertices, null without model blocks
 */
export function meshModels(cells, light) {
    /** @type {number[]} */
    let out = null;
    for (let h = 1; h <= 32; h++)
        for (let y = 1; y <= 32; y++) {
            let i = (h * SIZE_E + y) * SIZE_E + 1;
            for (let x = 1; x <= 32; x++, i++) {
                const block = cells[i];
                if (block === 0 || IS_MODEL[block & (MAX_BLOCK_ID - 1)] === 0)
                    continue;
                out ??= [];
                const lightBits = (light === null ? 0 : light[i]) << 21;
                const id = block & (MAX_BLOCK_ID - 1), links = connectionsAt(cells, i, CONNECTS[id]), connections = links & 15;
                for (const q of MODELS[id].quads(blockFacing(block), connections, links >> 4)) {
                    // on its cell's side against a solid block, or where it connects: hidden
                    const axis = NORMAL_AXIS[q.dir], side = NORMAL_POSITIVE[q.dir] ? 16 : 0;
                    if (q.corners.every(p => p[axis] === side) && (isSolid(cells[i + STEPS[q.dir]]) || (q.dir >= 1 && q.dir <= 4 && connections >> (q.dir - 1) & 1)))
                        continue;
                    const word1 = q.texture << 10 | q.dir << 18 | lightBits;
                    for (const k of [0, 1, 2, 0, 2, 3]) {
                        const p = q.corners[k], uv = q.uv[k];
                        out.push(((x - 1) * 16 + p[0]) | ((y - 1) * 16 + p[1]) << 10 | ((h - 1) * 16 + p[2]) << 20, (word1 | uv[0] | uv[1] << 5) >>> 0);
                    }
                }
            }
        }
    return out === null ? null : Uint32Array.from(out);
}

/**
 * The sides a model block in the input connects to (blocks.js modelConnections, from the cells): bits 0..3 front, left,
 * back, right; bits 4..7 those of them where it's a model of its group (Model.quads' bridges: the part between the two
 * drawn once); 0 for a model that doesn't connect.
 * @param {Uint32Array} cells
 * @param {number} i the block's cell
 * @param {string | null} group its model's connects
 */
function connectionsAt(cells, i, group) {
    if (group === null)
        return 0;
    let connections = 0;
    for (let side = 0; side < 4; side++) {
        const other = cells[i + STEPS[side + 1]];
        if (isSolid(other))
            connections |= 1 << side;
        else if (other !== 0 && CONNECTS[other & (MAX_BLOCK_ID - 1)] === group)
            connections |= 0x11 << side;
    }
    return connections;
}
