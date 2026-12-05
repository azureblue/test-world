import { getBlockById, isSolid, MAX_BLOCK_ID } from "../blocks.js";

/**
 * The model blocks' mesh (docs/proposals/block-models.md): each model block's quads (models.js, for its facing and
 * connections: a fence's arms towards fences and solid cubes; a bar between two fences drawn once, by the one on the -x
 * or -y side, across both cells) moved to its cell, after the wasm meshers' output, drawn in their own pass (model.vert
 * / model.frag). A quad on its cell's side against a solid block, or an arm's end where it connects, is left out.
 *
 * A vertex is two words (6 per quad: v0 v1 v2, v0 v2 v3):
 * - x, y, z in sixteenths of a block in the chunk (10 bits each, 0..512);
 * - u, v the texture coordinates in sixteenths (5 bits each, 0..16), the texture (8), the direction (3), the light at
 *   the vertex (as the meshers' input: sky darkness 4, block light 4; from the cells around it, so it changes smoothly
 *   along a part, across cells too).
 *
 * ```
 *   zzzzzzzzzzyyyyyyyyyyxxxxxxxxxx
 *      bbbbddddnnnttttttttvvvvvuuuuu
 * 10987654321098765432109876543210
 * ```
 *
 * Each shape (a model's quads for a facing, connections and state) is encoded once (encode: its vertices relative to
 * the cell, which quads to test for hiding, the light's weights per corner), so meshing a block is adding its cell's
 * offset and the light.
 */

const SIZE_E = 34;
/** an input cell's neighbour by direction (up, front -y, left -x, back +y, right +x, down) */
const STEPS = [SIZE_E * SIZE_E, -SIZE_E, -1, SIZE_E, 1, -SIZE_E * SIZE_E];
/** by direction: the axis of its normal, whether it points along it */
const NORMAL_AXIS = [2, 1, 0, 1, 0, 2];
const NORMAL_POSITIVE = [true, false, false, true, true, false];
/** the sides (models.js SIDES: front, left, back, right) as input steps */
const SIDE_STEPS = [-SIZE_E, -1, SIZE_E, 1];

const KINDS = Array.from({ length: MAX_BLOCK_ID }, (_, id) => getBlockById(id));
/** the models by block id, null for blocks that aren't models */
const MODELS = KINDS.map(k => k?.shape ?? null);
/** 1 for the ids of model blocks: the scan's quick test */
const IS_MODEL = Uint8Array.from(MODELS, m => m !== null ? 1 : 0);
/** 1 for the ids of models that give light (a torch: lit by itself, its own cell's light at every vertex) */
const EMITS = Uint8Array.from(KINDS, k => (k?.light ?? 0) > 0 && k.shape !== null ? 1 : 0);
/** by id: the group a model connects to (1 + its index; 0: none), whether it has parts by connection (arms), whether
 * it's turned horizontally (a gate: connects only at its ends); blocks.js modelConnections, the same rules */
const GROUPS = [...new Set(MODELS.map(m => m?.connects).filter(g => g != null))];
const GROUP = Uint8Array.from(MODELS, m => m?.connects != null ? GROUPS.indexOf(m.connects) + 1 : 0);
const ARMS = Uint8Array.from(MODELS, m => m?.parts.some(p => p.when !== null) ? 1 : 0);
const HORIZONTAL = Uint8Array.from(KINDS, k => k?.orient === "horizontal" ? 1 : 0);
/** by id: whether it turns (its facing in bits 20..22), where its open bit is (0: none) */
const TURNS = Uint8Array.from(KINDS, k => k !== undefined && k.orient !== "none" ? 1 : 0);
/** per kind: where in its value each property its model's state reads is (Model.reads, blocks.js modelState) */
const STATE_SHIFTS = KINDS.map(k => k?.shape ? Uint8Array.from(k.shape.reads, name => k.property(name).shift) : null);

/**
 * A shape encoded: its vertices relative to the cell (2 words each, no light), per quad the direction to test for
 * hiding (255: never hidden) and whether it's an arm's, per vertex its corner, per corner the light's 8 cells (index
 * into the 27 around the block) and weights.
 * @typedef {{words: Uint32Array, hideDir: Uint8Array, arm: Uint8Array, vertexCorner: Uint8Array,
 *   cornerCells: Uint8Array, cornerWeights: Float32Array, corners: number}} Encoded
 */

/** @type {Map<object, Map<number, Encoded>>} by model, by shape key */
const ENCODED = new Map();

/**
 * @param {import("../models.js").Model} model
 * @param {number} facing
 * @param {number} connections
 * @param {number} bridges
 * @param {number} state the model's (blocks.js modelState)
 * @returns {Encoded}
 */
function encoded(model, facing, connections, bridges, state) {
    let byKey = ENCODED.get(model);
    if (byKey === undefined)
        ENCODED.set(model, byKey = new Map());
    const key = state << 11 | facing << 8 | bridges << 4 | connections;
    let e = byKey.get(key);
    if (e === undefined)
        byKey.set(key, e = encode(model.quads(facing, connections, bridges, state)));
    return e;
}

/** @param {import("../models.js").ModelQuad[]} quads */
function encode(quads) {
    const words = new Uint32Array(quads.length * 12), hideDir = new Uint8Array(quads.length), arm = new Uint8Array(quads.length);
    const vertexCorner = new Uint8Array(quads.length * 6);
    /** @type {Map<number, number>} the corners by position */
    const corners = new Map();
    const cornerCells = [], cornerWeights = [];
    quads.forEach((q, n) => {
        const axis = NORMAL_AXIS[q.dir], side = NORMAL_POSITIVE[q.dir] ? 16 : 0;
        hideDir[n] = q.corners.every(p => p[axis] === side) ? q.dir : 255;
        arm[n] = q.arm ? 1 : 0;
        [0, 1, 2, 0, 2, 3].forEach((k, v) => {
            const p = q.corners[k], uv = q.uv[k];
            const position = p[0] | p[1] << 10 | p[2] << 20;
            words[n * 12 + v * 2] = position;
            words[n * 12 + v * 2 + 1] = (q.texture << 10 | q.dir << 18 | uv[0] | uv[1] << 5) >>> 0;
            let c = corners.get(position);
            if (c === undefined) {
                corners.set(position, c = corners.size);
                // trilinear between the centres of the 8 cells around it (indices into the 27 around the block)
                const u = p.map(c => c / 16 - 0.5), b = u.map(Math.floor), f = u.map((c, a) => c - b[a]);
                for (let i = 0; i < 8; i++) {
                    const d = [i & 1, i >> 1 & 1, i >> 2];
                    cornerCells.push((b[2] + d[2] + 1) * 9 + (b[1] + d[1] + 1) * 3 + b[0] + d[0] + 1);
                    cornerWeights.push(d.reduce((w, di, a) => w * (di ? f[a] : 1 - f[a]), 1));
                }
            }
            vertexCorner[n * 6 + v] = c;
        });
    });
    return {
        words, hideDir, arm, vertexCorner, corners: corners.size,
        cornerCells: Uint8Array.from(cornerCells), cornerWeights: Float32Array.from(cornerWeights)
    };
}

/** the output, reused (grown as needed): meshModels returns a view of it */
let out = new Uint32Array(1 << 14);
/** the light of the 27 cells around a block (gatherLight): sky darkness, block light, whether open (not solid) */
const AROUND_SKY = new Uint8Array(27), AROUND_BLOCK = new Uint8Array(27), AROUND_OPEN = new Uint8Array(27);
/** a block's corners' light bits (in place in the vertex), uneven light */
let cornerLight = new Uint32Array(64);

/**
 * The model blocks' vertices of a chunk.
 * @param {Uint32Array} cells the meshers' input: the chunk with a 1 block border, 34³ cells (ChunkDataExt.rawData)
 * @param {Uint8Array | null} light the cells' light (the same order; bits 0..3 the sky darkness, 4..7 the block light),
 *   null: full sky light
 * @param {Uint32Array | null} [candidates] the cells that may hold model blocks (the wasm's find_models: indices into
 *   cells, the chunk's, not its border's); null: the whole chunk looked through
 * @returns {Uint32Array | null} the vertices (a view of a buffer the next call reuses: copy it), null without model
 *   blocks
 */
export function meshModels(cells, light, candidates = null) {
    o = 0;
    let found = false;
    if (candidates !== null) {
        for (let k = 0; k < candidates.length; k++)
            found = meshBlock(cells, light, candidates[k]) || found;
    } else {
        for (let h = 1; h <= 32; h++)
            for (let y = 1; y <= 32; y++)
                for (let x = 1, i = (h * SIZE_E + y) * SIZE_E + 1; x <= 32; x++, i++)
                    found = meshBlock(cells, light, i) || found;
    }
    return found ? out.subarray(0, o) : null;
}

/** where meshBlock writes next in out */
let o = 0;

/**
 * A cell's model block meshed into out (at o), if it holds one.
 * @param {Uint32Array} cells
 * @param {Uint8Array | null} light
 * @param {number} i the cell in the input
 * @returns {boolean} whether it's a model block
 */
function meshBlock(cells, light, i) {
    const block = cells[i], id = block & (MAX_BLOCK_ID - 1);
    if (block === 0 || IS_MODEL[id] === 0)
        return false;
    const x = i % SIZE_E, y = (i / SIZE_E | 0) % SIZE_E, h = i / (SIZE_E * SIZE_E) | 0;
    const links = GROUP[id] === 0 ? 0 : connectionsAt(cells, i, id);
    const facing = TURNS[id] === 1 ? block >>> 20 & 7 : 0, shifts = STATE_SHIFTS[id];
    let state = 0;
    for (let i = 0; i < shifts.length; i++)
        state |= (block >>> shifts[i] & 1) << i;
    const e = encoded(MODELS[id], facing, links & 15, links >> 4, state);
    if (out.length < o + e.words.length) {
        const bigger = new Uint32Array(Math.max(out.length * 2, o + e.words.length));
        bigger.set(out.subarray(0, o));
        out = bigger;
    }
    // the light: the block's own cell's at every vertex if it's even around it (or the block gives light), else per
    // corner from the 8 cells around it
    const even = light === null || EMITS[id] === 1 || gatherLight(cells, light, i);
    const blockLight = (light === null ? 0 : light[i]) << 21;
    if (!even)
        lightCorners(e);
    const offset = (x - 1) * 16 | (y - 1) * 16 << 10 | (h - 1) * 16 << 20;
    const words = e.words, corner = e.vertexCorner, quads = e.hideDir.length;
    for (let n = 0; n < quads; n++) {
        // on its cell's side against a solid block, or an arm's end where it connects (meeting the neighbour's arm, a
        // gate's post): hidden
        const dir = e.hideDir[n];
        if (dir !== 255 && (isSolid(cells[i + STEPS[dir]]) || (e.arm[n] === 1 && dir >= 1 && dir <= 4 && (links >> (dir - 1) & 1) !== 0)))
            continue;
        for (let v = 0, w = n * 12; v < 6; v++, w += 2) {
            out[o++] = words[w] + offset;
            out[o++] = words[w + 1] | (even ? blockLight : cornerLight[corner[n * 6 + v]]);
        }
    }
    return true;
}

/**
 * The sides a model block in the input connects to: bits 0..3 front, left, back, right; 4..7 those where it's a model
 * of its group with arms too (bridges). The same rules as blocks.js modelConnections, by the tables.
 * @param {Uint32Array} cells
 * @param {number} i the block's cell
 * @param {number} id its id
 */
function connectionsAt(cells, i, id) {
    let links = 0;
    for (let side = 0; side < 4; side++) {
        const other = cells[i + SIDE_STEPS[side]], oid = other & (MAX_BLOCK_ID - 1);
        if (isSolid(other)) {
            links |= 1 << side;
            continue;
        }
        if (other === 0 || GROUP[oid] !== GROUP[id])
            continue;
        // a gate facing along y (1, 3) has its ends on the x sides (1, 3), and the other way round
        if (HORIZONTAL[oid] === 1 && (((other >>> 20 & 7) - 1) & 1) === (side & 1))
            continue;
        links |= (ARMS[id] === 1 && ARMS[oid] === 1 ? 0x11 : 0x01) << side;
    }
    return links;
}

/**
 * Reads the light of the 27 cells around a model block (itself in the middle).
 * @param {Uint32Array} cells
 * @param {Uint8Array} light
 * @param {number} i the block's cell in the input
 * @returns {boolean} whether it's even: the open ones all have the block's own cell's light
 */
function gatherLight(cells, light, i) {
    const own = light[i];
    let even = true;
    for (let dz = -1, k = 0; dz <= 1; dz++)
        for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++, k++) {
                const n = i + dx + dy * SIZE_E + dz * SIZE_E * SIZE_E, l = light[n];
                const open = isSolid(cells[n]) ? 0 : 1;
                AROUND_OPEN[k] = open;
                AROUND_SKY[k] = l & 15;
                AROUND_BLOCK[k] = l >> 4;
                if (open === 1 && l !== own)
                    even = false;
            }
    return even;
}

/**
 * The light at a shape's corners (after gatherLight) into cornerLight: the 8 cells' around each interpolated (trilinear
 * between their centres), the solid ones left out (they have none); the block's own cell's if all are.
 * @param {Encoded} e
 */
function lightCorners(e) {
    if (cornerLight.length < e.corners)
        cornerLight = new Uint32Array(e.corners * 2);
    const cellsOf = e.cornerCells, weightsOf = e.cornerWeights;
    for (let c = 0, j = 0; c < e.corners; c++) {
        let weights = 0, sky = 0, block = 0;
        for (const end = j + 8; j < end; j++) {
            const k = cellsOf[j];
            if (AROUND_OPEN[k] === 0)
                continue;
            const w = weightsOf[j];
            weights += w;
            sky += w * AROUND_SKY[k];
            block += w * AROUND_BLOCK[k];
        }
        const l = weights === 0 ? AROUND_SKY[13] | AROUND_BLOCK[13] << 4 : Math.round(sky / weights) | Math.round(block / weights) << 4;
        cornerLight[c] = l << 21;
    }
}
