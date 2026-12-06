import { blockOctants, getBlockById, isSolid, MAX_BLOCK_ID } from "../blocks.js";

/**
 * The model blocks' mesh (docs/proposals/block-models.md): each model block's quads (models.js, for its facing and
 * connections: a fence's arms towards fences and solid cubes; a bar between two fences drawn once, by the one on the -x
 * or -y side, across both cells) moved to its cell, after the wasm meshers' output, drawn in their own pass (model.vert
 * / model.frag). A quad on its cell's side against a solid block, or an arm's end where it connects, is left out.
 *
 * A vertex is two words, 4 per quad (drawn as v0 v1 v2, v0 v2 v3 by shared indices: uIntMesh.js):
 * - x, y, z in sixteenths of a block in the chunk (10 bits each, 0..512);
 * - u, v the texture coordinates in sixteenths (5 bits each, 0..16), the texture (8), the direction (3), the light at
 *   the vertex (as the meshers' input: sky darkness 4, block light 4; from the cells around it, so it changes smoothly
 *   along a part, across cells too), its shadow (AO, 0..7 for 0..3: as the cubes' corners, the solid ones of the 4
 *   cells around a corner just in front of a face, in its plane; for a model, at the 4 corners of the cell's square in
 *   the face's plane, at its depth, blended to the vertex by where it is in the square: a shadow across the cell, the
 *   same on a door's leaf and its handle or window frame, on both sides of a window).
 *
 * ```
 *   zzzzzzzzzzyyyyyyyyyyxxxxxxxxxx
 *    ssbbbbddddnnnttttttttvvvvvuuuuu
 * 10987654321098765432109876543210
 * ```
 *
 * Each shape (a model's quads for a facing, connections and state) is encoded once (encode: its vertices relative to
 * the cell, which quads to test for hiding, the light's weights per corner, the cells its corners' shadows look at),
 * so meshing a block is adding its cell's offset, the light and the shadows.
 */

const SIZE_E = 34;
/** an input cell's neighbour by direction (up, front -y, left -x, back +y, right +x, down) */
const STEPS = [SIZE_E * SIZE_E, -SIZE_E, -1, SIZE_E, 1, -SIZE_E * SIZE_E];
/** by direction: the opposite one */
const OPPOSITE = [5, 3, 4, 1, 2, 0];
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
 * hiding (255: never hidden) and whether it's an arm's, per vertex its corner, its shadow's plane and where it is in
 * it (0..1 along the plane's two axes, ascending), per corner the light's 8 cells (index into the 27 around the block)
 * and weights, per shadow's plane (a direction and a depth) the 4 cells at each of the 4 corners of its cell's square
 * and the octant of each its point is in.
 * Its faces on the cell's sides (sideKeys) and per quad the face of a neighbouring model it presses flat against
 * (matchKey): both hidden.
 * @typedef {{words: Uint32Array, hideDir: Uint8Array, arm: Uint8Array, vertexCorner: Uint8Array, sideKeys: Set<number>,
 *   matchKey: Uint32Array,
 *   cornerCells: Uint8Array, cornerWeights: Float32Array, corners: number, vertexPlane: Uint16Array,
 *   vertexAlong: Float32Array, planes: number, planeCells: Uint8Array, planeOctants: Uint8Array}} Encoded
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
    const words = new Uint32Array(quads.length * 8), hideDir = new Uint8Array(quads.length), arm = new Uint8Array(quads.length);
    // the faces on the cell's sides by their place there (sideKey), and per such quad the key of the neighbour's face
    // it'd press flat against (the opposite direction, the same rectangle)
    const sideKeys = new Set(), matchKey = new Uint32Array(quads.length);
    const vertexCorner = new Uint8Array(quads.length * 4);
    const vertexPlane = new Uint16Array(quads.length * 4), vertexAlong = new Float32Array(quads.length * 8);
    /** @type {Map<number, number>} the corners by position; the shadows' planes by direction and depth */
    const corners = new Map(), planes = new Map();
    const cornerCells = [], cornerWeights = [], planeCells = [], planeOctants = [];
    quads.forEach((q, n) => {
        const axis = NORMAL_AXIS[q.dir], side = NORMAL_POSITIVE[q.dir] ? 16 : 0;
        const [t1, t2] = [0, 1, 2].filter(a => a !== axis);
        hideDir[n] = q.corners.every(p => p[axis] === side) ? q.dir : 255;
        if (hideDir[n] !== 255) {
            sideKeys.add(sideKey(q.dir, q.corners, t1, t2));
            matchKey[n] = sideKey(OPPOSITE[q.dir], q.corners, t1, t2);
        }
        arm[n] = q.arm ? 1 : 0;
        for (let v = 0; v < 4; v++) {
            const p = q.corners[v], uv = q.uv[v];
            const position = p[0] | p[1] << 10 | p[2] << 20;
            words[n * 8 + v * 2] = position;
            words[n * 8 + v * 2 + 1] = (q.texture << 10 | q.dir << 18 | uv[0] | uv[1] << 5) >>> 0;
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
            vertexCorner[n * 4 + v] = c;
            // the shadow: its face's plane (its direction, its depth in the cell): at the 4 corners of the cell's square
            // in it the 4 cells around the point just in front (half a sixteenth off along the normal and each of the
            // two other axes), blended to the vertex by where it is in the square
            const depth = p[axis], planeKey = q.dir * 32 + depth;
            let plane = planes.get(planeKey);
            if (plane === undefined) {
                planes.set(planeKey, plane = planes.size);
                const front = depth + (NORMAL_POSITIVE[q.dir] ? 0.5 : -0.5);
                for (const c2 of [0, 16])
                    for (const c1 of [0, 16])
                        for (const s2 of [-0.5, 0.5])
                            for (const s1 of [-0.5, 0.5]) {
                                const at = [0, 0, 0];
                                at[axis] = front;
                                at[t1] = c1 + s1;
                                at[t2] = c2 + s2;
                                const cell = at.map(c => Math.floor(c / 16) + 1);
                                planeCells.push(cell[2] * 9 + cell[1] * 3 + cell[0]);
                                // the octant of that cell the point is in (a shaped block shadows by its own)
                                const inCell = at.map(c => (c % 16 + 16) % 16 >= 8 ? 1 : 0);
                                planeOctants.push(inCell[0] | inCell[1] << 1 | inCell[2] << 2);
                            }
            }
            vertexPlane[n * 4 + v] = plane;
            vertexAlong[(n * 4 + v) * 2] = p[t1] / 16;
            vertexAlong[(n * 4 + v) * 2 + 1] = p[t2] / 16;
        }
    });
    return {
        words, hideDir, arm, vertexCorner, corners: corners.size,
        cornerCells: Uint8Array.from(cornerCells), cornerWeights: Float32Array.from(cornerWeights),
        vertexPlane, vertexAlong, planes: planes.size, planeCells: Uint8Array.from(planeCells), planeOctants: Uint8Array.from(planeOctants),
        sideKeys, matchKey
    };
}

/** a face on its cell's side by its direction and its rectangle there (its corners along the side's two axes) */
function sideKey(dir, corners, t1, t2) {
    const lo1 = Math.min(...corners.map(p => p[t1])), hi1 = Math.max(...corners.map(p => p[t1]));
    const lo2 = Math.min(...corners.map(p => p[t2])), hi2 = Math.max(...corners.map(p => p[t2]));
    return dir | lo1 << 3 | hi1 << 8 | lo2 << 13 | hi2 << 18;
}

/** the output, reused (grown as needed): meshModels returns a view of it */
let out = new Uint32Array(1 << 14);
/** the light of the 27 cells around a block (gatherLight): sky darkness, block light, whether open (not solid) */
const AROUND_SKY = new Uint8Array(27), AROUND_BLOCK = new Uint8Array(27), AROUND_OPEN = new Uint8Array(27);
/** the octants the 27 cells around a block fill (gatherLight, gatherOpen: a solid block all, a shaped one its own), and
 * whether any is shaped (not all or none) */
const AROUND_FILL = new Uint8Array(27);
let aroundShaped = false;
/** a block's corners' light bits (in place in the vertex), uneven light */
let cornerLight = new Uint32Array(64);
/** 1 for the ids of models whose corners are shadowed (Model.ao: not a fence) */
const SHADOWED = Uint8Array.from(MODELS, m => m !== null && m.ao !== false ? 1 : 0);
/** no shadows (a model without them), grown as needed */
let noShadow = new Uint32Array(64);
/** which of the 27 cells around a block are open, a bit each (gatherLight, gatherOpen): the shadows' key */
let aroundOpenBits = 0;
/** a shape's vertices' shadow bits (in place in the vertex) by the cells around it (aroundOpenBits), worked out once:
 * neighbourhoods repeat (fences on flat ground); a shape's at most SHADOW_KEPT, then forgotten
 * @type {WeakMap<Encoded, Map<number, Uint32Array>>} */
const SHADOWS = new WeakMap();
const SHADOW_KEPT = 256;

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
    meshedModels = 0;
    round++;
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
/** each input cell's model shape (shapeAt), kept for one meshModels (by its round: a neighbour asked for it, then itself
 * meshed: worked out once) */
const SHAPES_AT = new Array(SIZE_E * SIZE_E * SIZE_E);
const SHAPE_ROUND = new Uint32Array(SIZE_E * SIZE_E * SIZE_E);
let round = 0;
/** the model blocks the last meshModels meshed (the stats) */
export let meshedModels = 0;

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
    const e = shapeAt(cells, i, block, id);
    meshedModels++;
    if (out.length < o + e.words.length) {
        const bigger = new Uint32Array(Math.max(out.length * 2, o + e.words.length));
        bigger.set(out.subarray(0, o));
        out = bigger;
    }
    // the light: the block's own cell's at every vertex if it's even around it (or the block gives light), else per
    // corner from the 8 cells around it
    const gathered = light !== null && EMITS[id] === 0, shadowed = SHADOWED[id] === 1;
    const even = !gathered || gatherLight(cells, light, i, shadowed);
    const blockLight = (light === null ? 0 : light[i]) << 21;
    if (!even)
        lightCorners(e);
    // the shadows: by the cells around it being solid (gathered with the light, or on their own); none for a model
    // without them
    let vertexShadow = noShadow;
    if (!shadowed) {
        if (noShadow.length < e.vertexPlane.length)
            vertexShadow = noShadow = new Uint32Array(e.vertexPlane.length * 2);
    } else {
        if (!gathered)
            gatherOpen(cells, i);
        vertexShadow = shadowVertices(e);
    }
    const offset = (x - 1) * 16 | (y - 1) * 16 << 10 | (h - 1) * 16 << 20;
    const words = e.words, corner = e.vertexCorner, quads = e.hideDir.length, plain = even && !shadowed;
    for (let n = 0; n < quads; n++) {
        // on its cell's side against a solid block, or an arm's end where it connects (meeting the neighbour's arm, a
        // gate's post): hidden
        const dir = e.hideDir[n];
        if (dir !== 255 && (isSolid(cells[i + STEPS[dir]]) || (e.arm[n] === 1 && dir >= 1 && dir <= 4 && (links >> (dir - 1) & 1) !== 0)
            || pressedFlat(cells, i, x, y, h, dir, e.matchKey[n])))
            continue;
        const w = n * 8;
        if (plain) {
            // one light, no shadows (a fence in even light): the same bits for every vertex
            out[o] = words[w] + offset;
            out[o + 1] = words[w + 1] | blockLight;
            out[o + 2] = words[w + 2] + offset;
            out[o + 3] = words[w + 3] | blockLight;
            out[o + 4] = words[w + 4] + offset;
            out[o + 5] = words[w + 5] | blockLight;
            out[o + 6] = words[w + 6] + offset;
            out[o + 7] = words[w + 7] | blockLight;
            o += 8;
            continue;
        }
        for (let v = 0; v < 4; v++) {
            out[o++] = words[w + v * 2] + offset;
            out[o++] = words[w + v * 2 + 1] | (even ? blockLight : cornerLight[corner[n * 4 + v]]) | vertexShadow[n * 4 + v];
        }
    }
    return true;
}

/**
 * A model block's shape (encoded): by its facing, connections (connectionsAt) and state; kept for the mesh (SHAPES_AT).
 * @param {Uint32Array} cells
 * @param {number} i its cell
 * @param {number} block
 * @param {number} id its id
 * @returns {Encoded}
 */
function shapeAt(cells, i, block, id) {
    if (SHAPE_ROUND[i] === round)
        return SHAPES_AT[i];
    const links = GROUP[id] === 0 ? 0 : connectionsAt(cells, i, id);
    const facing = TURNS[id] === 1 ? block >>> 20 & 7 : 0, shifts = STATE_SHIFTS[id];
    let state = 0;
    for (let k = 0; k < shifts.length; k++)
        state |= (block >>> shifts[k] & 1) << k;
    const e = encoded(MODELS[id], facing, links & 15, links >> 4, state);
    SHAPE_ROUND[i] = round;
    SHAPES_AT[i] = e;
    return e;
}

/**
 * Whether a face on a model's cell's side presses flat against a face of the model next to it there (the same
 * rectangle, facing back: a post's top against the post above): both are inside, hidden. Only for a neighbour inside
 * the chunk (its own neighbours, its connections, in the input).
 * @param {number} key the face it'd press against (Encoded.matchKey)
 */
function pressedFlat(cells, i, x, y, h, dir, key) {
    const j = i + STEPS[dir], other = cells[j], oid = other & (MAX_BLOCK_ID - 1);
    if (other === 0 || IS_MODEL[oid] === 0)
        return false;
    const ox = x + (dir === 4 ? 1 : dir === 2 ? -1 : 0), oy = y + (dir === 3 ? 1 : dir === 1 ? -1 : 0), oh = h + (dir === 0 ? 1 : dir === 5 ? -1 : 0);
    if (ox < 1 || ox > 32 || oy < 1 || oy > 32 || oh < 1 || oh > 32)
        return false;
    return shapeAt(cells, j, other, oid).sideKeys.has(key);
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
 * @param {boolean} fills the octants they fill too (AROUND_FILL: for the shadows; a model without them doesn't need it)
 * @returns {boolean} whether it's even: the open ones all have the block's own cell's light
 */
function gatherLight(cells, light, i, fills) {
    const own = light[i];
    let even = true, bits = 0, shaped = false;
    for (let dz = -1, k = 0; dz <= 1; dz++)
        for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++, k++) {
                const n = i + dx + dy * SIZE_E + dz * SIZE_E * SIZE_E, l = light[n];
                const open = isSolid(cells[n]) ? 0 : 1;
                AROUND_OPEN[k] = open;
                if (fills) {
                    const fill = blockOctants(cells[n]);
                    AROUND_FILL[k] = fill;
                    shaped ||= fill !== 0 && fill !== 0xff;
                }
                bits |= open << k;
                AROUND_SKY[k] = l & 15;
                AROUND_BLOCK[k] = l >> 4;
                if (open === 1 && l !== own)
                    even = false;
            }
    aroundOpenBits = bits;
    aroundShaped = shaped;
    return even;
}

/**
 * Which of the 27 cells around a model block are open (not solid), into AROUND_OPEN (gatherLight does it with the
 * light).
 * @param {Uint32Array} cells
 * @param {number} i the block's cell in the input
 */
function gatherOpen(cells, i) {
    let bits = 0, shaped = false;
    for (let dz = -1, k = 0; dz <= 1; dz++)
        for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++, k++) {
                const block = cells[i + dx + dy * SIZE_E + dz * SIZE_E * SIZE_E], open = isSolid(block) ? 0 : 1, fill = blockOctants(block);
                AROUND_OPEN[k] = open;
                AROUND_FILL[k] = fill;
                shaped ||= fill !== 0 && fill !== 0xff;
                bits |= open << k;
            }
    aroundOpenBits = bits;
    aroundShaped = shaped;
}

/** a plane's corners' shadows (shadowVertices), reused; the vertices' shadows among shaped blocks (not kept), reused */
let planeShadow = new Float32Array(16);
let shapedShadow = new Uint32Array(64);

/**
 * The shadows at a shape's vertices (after gatherLight or gatherOpen), in place in the vertex (0..7 for 0..3): per
 * plane at the 4 corners of its square how many of their 4 cells fill the octant its point is in (a solid block, a
 * shaped one's octant: a slab, stairs; at most 3), blended to each vertex by where it is in it; kept by the cells
 * around (SHADOWS), but not among shaped blocks (too many ways: worked out each time).
 * @param {Encoded} e
 * @returns {Uint32Array} by vertex (a quad's 4)
 */
function shadowVertices(e) {
    let byAround = null;
    if (!aroundShaped) {
        byAround = SHADOWS.get(e);
        if (byAround === undefined)
            SHADOWS.set(e, byAround = new Map());
        const kept = byAround.get(aroundOpenBits);
        if (kept !== undefined)
            return kept;
        if (byAround.size >= SHADOW_KEPT)
            byAround.clear();
    }
    if (planeShadow.length < e.planes * 4)
        planeShadow = new Float32Array(e.planes * 8);
    const cells = e.planeCells, octants = e.planeOctants;
    for (let c = 0, j = 0; c < e.planes * 4; c++, j += 4) {
        let solid = 0;
        for (let q = j; q < j + 4; q++)
            solid += AROUND_FILL[cells[q]] >> octants[q] & 1;
        planeShadow[c] = solid > 3 ? 3 : solid;
    }
    let shadow;
    if (byAround === null) {
        if (shapedShadow.length < e.vertexPlane.length)
            shapedShadow = new Uint32Array(e.vertexPlane.length * 2);
        shadow = shapedShadow;
    } else {
        shadow = new Uint32Array(e.vertexPlane.length);
    }
    for (let v = 0; v < e.vertexPlane.length; v++) {
        const k = e.vertexPlane[v] * 4, f1 = e.vertexAlong[v * 2], f2 = e.vertexAlong[v * 2 + 1];
        const ao = (planeShadow[k] * (1 - f1) + planeShadow[k + 1] * f1) * (1 - f2) + (planeShadow[k + 2] * (1 - f1) + planeShadow[k + 3] * f1) * f2;
        shadow[v] = Math.round(ao * 7 / 3) << 29;
    }
    byAround?.set(aroundOpenBits, shadow);
    return shadow;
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
