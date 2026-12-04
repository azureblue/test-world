import definitions from "./blocks.json" with { type: "json" };
import { loadModels, Model } from "./models.js";

/**
 * A block type, from src/blocks.json (docs/proposals/block-definitions.md).
 */
export class Block {
    #id
    #name
    #model
    #textureIds
    #cutoutTextureIds
    #light
    #full
    #orient
    #shape

    /**
     * @param {number} id
     * @param {string} name
     * @param {string} model "none", "cube" (a solid cube), "liquid", "x_quads" (plants), "slab" (a shaped block: any
     *   octants, docs/proposals/shaped-blocks.md; the item placing slabs, stairs, corners, octants), or a model's name
     *   (blocks.json's "models": its own mesh, docs/proposals/block-models.md)
     * @param {number[]} textureIds texture layers by face: up, front, left, back, right, down (the mesher's Direction)
     * @param {number[] | null} cutoutTextureIds a cube's textures with holes (alpha 0), by face, used instead with
     *   Settings.render.cutoutLeaves: its faces are alpha tested, and it doesn't hide the faces next to it
     * @param {number} light the block light it gives, 0..15 (docs/proposals/lighting.md)
     * @param {string | null} full a shaped block's full block: its octants all filled make it (a name in blocks.json)
     * @param {"none" | "axis" | "face"} orient how it can be turned (blockFacing): "axis" its top along the axis of the
     *   face it's placed on (trunks lying along x or y); "face" (a model) on the floor or a wall, by the face it's
     *   placed on
     * @param {Model | null} shape a model block's model
     */
    constructor(id, name, model, textureIds, cutoutTextureIds = null, light = 0, full = null, orient = "none", shape = null) {
        this.#id = id;
        this.#name = name;
        this.#model = model;
        this.#textureIds = textureIds;
        this.#cutoutTextureIds = cutoutTextureIds;
        this.#light = light;
        this.#full = full;
        this.#orient = orient;
        this.#shape = shape;
    }

    get id() {
        return this.#id;
    }

    get name() {
        return this.#name;
    }

    get model() {
        return this.#model;
    }

    get textureIds() {
        return this.#textureIds;
    }

    get cutoutTextureIds() {
        return this.#cutoutTextureIds;
    }

    get light() {
        return this.#light;
    }

    get isSolid() {
        return this.#model === "cube";
    }

    /** a slab's full block (its name), null if none */
    get full() {
        return this.#full;
    }

    /** how it can be turned: "none", "axis", "face" (see the constructor) */
    get orient() {
        return this.#orient;
    }

    /** a model block's model, null for the other kinds */
    get shape() {
        return this.#shape;
    }
}

// A block value: bit 31 solid cube, bit 30 liquid, bit 29 x-quads (plants), bit 28 shaped (slabs, stairs, ...), bit 27
// flowing (water that isn't a source, see world/waterFlow.js), bits 24..26 the height in 1/8 of a block (0 meaning full:
// water levels; see mesh/cpp/blocks.hpp), bit 14 cutout (a cube with cutout textures), bits 0..9 the block id (the
// meshers' input has the light in bits 10..13 and 16..19). A plant in water (waterlogged) is the plant with the liquid
// bit, the water level and maybe the flowing bit: it's water for everything that checks isLiquid. A shaped block has no
// water level: bits 20..27 are the octants it fills (blockOctants). With the liquid bit it's waterlogged: full water in
// the rest of its cell (blockHeight reads it as full), flowing with bit 29 (a shaped block is never a plant: isXQuads
// leaves them out). A cube's bits 20..22 are its facing (blockFacing; free on blocks that aren't shaped or liquid).
const SOLID_CUBE_BIT = 31;
const LIQUID_BIT = 30;
const X_QUADS = 29;
const SHAPED_BIT = 28;
const FLOWING_BIT = 27;
const HEIGHT_SHIFT = 24;
const OCTANTS_SHIFT = 20;
const FACING_SHIFT = 20;
const CUTOUT_BIT = 14;
/** the water bits of a cell: liquid, flowing, height */
const WATER_BITS = (1 << LIQUID_BIT) | (1 << FLOWING_BIT) | (0b111 << HEIGHT_SHIFT);
/** a shaped block's shape bits: its octants */
const SHAPE_BITS = 0xff << OCTANTS_SHIFT;
const FACING_BITS = 0b111 << FACING_SHIFT;
export const BLOCK_HEIGHT_FULL = 8;
/** the level of water open to the air above, in 1/8 of a block (the generator's sea surface) */
export const WATER_SURFACE_LEVEL = 7;
/** block ids are below this: the size of the meshers' face table (MAX_BLOCK_ID in mesh/cpp/blocks.hpp) */
export const MAX_BLOCK_ID = 1024;
const ID_MASK = MAX_BLOCK_ID - 1;

/** the kind bits of a block value by model */
const MODEL_BITS = {
    none: 0,
    cube: 1 << SOLID_CUBE_BIT,
    liquid: 1 << LIQUID_BIT,
    x_quads: 1 << X_QUADS,
    slab: 1 << SHAPED_BIT
};

/** the horizontal directions, the sides stairs rise towards: -x, +x, -y, +y (axis = direction >> 1, high side = & 1) */
const DIRECTION_NAMES = ["X0", "X1", "Y0", "Y1"];

/**
 * Shaped blocks' shapes (docs/proposals/shaped-blocks.md): the octants (half blocks) of the cell they fill, a mask,
 * octant ox | oy << 1 | oz << 2; any of them (1..254) is a shape. Some by name: slabs (SLAB_BOTTOM, SLAB_X0, ...) and
 * stairs: rising towards a direction (STAIRS_X1: their upper step at the high x), upside down (_DOWN), an outer corner
 * (STAIRS_X1_OUTER_Y0: the upper step's quarter towards both) or an inner one (the upper step's quarters towards either).
 */
const shapes = {
    SLAB_BOTTOM: 0b0000_1111, SLAB_TOP: 0b1111_0000,
    // vertical slabs: the half at the low or the high x, y
    SLAB_X0: 0b0101_0101, SLAB_X1: 0b1010_1010, SLAB_Y0: 0b0011_0011, SLAB_Y1: 0b1100_1100
};
const side = (d) => shapes[`SLAB_${DIRECTION_NAMES[d]}`];
for (const down of [false, true]) {
    const [base, step] = down ? [shapes.SLAB_TOP, shapes.SLAB_BOTTOM] : [shapes.SLAB_BOTTOM, shapes.SLAB_TOP];
    const suffix = down ? "_DOWN" : "";
    for (let d = 0; d < 4; d++) {
        shapes[`STAIRS_${DIRECTION_NAMES[d]}${suffix}`] = base | (step & side(d));
        for (const other of d < 2 ? [2, 3] : [0, 1]) {
            shapes[`STAIRS_${DIRECTION_NAMES[d]}_OUTER_${DIRECTION_NAMES[other]}${suffix}`] = base | (step & side(d) & side(other));
            shapes[`STAIRS_${DIRECTION_NAMES[d]}_INNER_${DIRECTION_NAMES[other]}${suffix}`] = base | (step & (side(d) | side(other)));
        }
    }
}
export const SHAPES = Object.freeze(shapes);

/** the slabs (halves of a cell) by axis (x, y, z), then side (low, high): their octants */
export const HALF_SHAPES = Object.freeze([
    [SHAPES.SLAB_X0, SHAPES.SLAB_X1], [SHAPES.SLAB_Y0, SHAPES.SLAB_Y1], [SHAPES.SLAB_BOTTOM, SHAPES.SLAB_TOP]]);

/**
 * The pieces a shaped item places (chosen in the inventory or with controls.variant; placed oriented by where it's aimed
 * at, interaction.js): their names, and their octants as the icon shows them (stairs rising towards the back).
 */
export const VARIANTS = Object.freeze(["slab", "vertical", "stairs", "outer", "inner", "octant"]);
export const VARIANT_LABELS = Object.freeze({
    slab: "slab", vertical: "vertical slab", stairs: "stairs", outer: "outer corner", inner: "inner corner", octant: "octant"
});
export const VARIANT_ICONS = Object.freeze({
    slab: SHAPES.SLAB_BOTTOM, vertical: SHAPES.SLAB_X1, stairs: SHAPES.STAIRS_X1, outer: SHAPES.STAIRS_X1_OUTER_Y0, inner: SHAPES.STAIRS_X1_INNER_Y0,
    octant: 0b0100_0000
});

/** all 8 octants: a solid cube */
export const FULL_OCTANTS = 0xFF;

/** faces in the mesher's order (Direction in mesh/cpp/common.hpp) */
const FACES = ["up", "front", "left", "back", "right", "down"];

/**
 * The blocks of src/blocks.json; a block's textures (and a cube's optional cutout textures) are one name for all faces
 * or {top, sides, bottom}.
 * @returns {Block[]} indexed by id
 */
function loadBlocks() {
    /** @type {Map<string, number>} texture name -> layer: its index in the list (blockTextures.js composes them so) */
    const layers = new Map(definitions.textures.map((t, i) => [t.name, i]));
    if (layers.size !== definitions.textures.length)
        throw new Error("blocks.json: texture names repeat");
    const layer = (name, block) => {
        if (!layers.has(name))
            throw new Error(`blocks.json: block ${block}: no texture "${name}"`);
        return layers.get(name);
    };
    const models = loadModels(definitions.models, name => layer(name, "a model"));
    const blocks = [];
    for (const def of definitions.blocks) {
        if (!(def.model in MODEL_BITS) && !models.has(def.model))
            throw new Error(`blocks.json: block ${def.name}: no model "${def.model}"`);
        // a model block: its model, with its own texture where the model has OWN_TEXTURE (one fence model, a block for
        // each wood)
        const ownTexture = models.has(def.model) && models.usesOwnTexture(def.model);
        if (ownTexture && typeof def.textures !== "string")
            throw new Error(`blocks.json: block ${def.name}: its model ${def.model} takes the block's texture: "textures": a name`);
        const shape = models.has(def.model) ? models.get(def.model, ownTexture ? layer(def.textures, def.name) : null) : null;
        if (!Number.isInteger(def.id) || def.id < 0 || def.id >= MAX_BLOCK_ID || blocks[def.id] !== undefined)
            throw new Error(`blocks.json: block ${def.name}: id ${def.id} invalid or taken`);
        const t = def.textures;
        if ((t === undefined) !== (def.model === "none" || (shape !== null && !ownTexture)))
            throw new Error(`blocks.json: block ${def.name}: textures ${t === undefined ? "missing" : "for nothing to draw"}`);
        if (def.cutout !== undefined && def.model !== "cube")
            throw new Error(`blocks.json: block ${def.name}: cutout textures on a ${def.model}, only cubes have them`);
        if (def.full !== undefined && def.model !== "slab")
            throw new Error(`blocks.json: block ${def.name}: a full block for a ${def.model}, only slabs have one`);
        const orient = def.orient ?? "none";
        if (orient !== "none" && orient !== "axis" && orient !== "face")
            throw new Error(`blocks.json: block ${def.name}: orient "${orient}", "none", "axis" or "face"`);
        if (orient === "axis" && def.model !== "cube")
            throw new Error(`blocks.json: block ${def.name}: orient axis on a ${def.model}, only cubes`);
        if (orient === "face" && shape === null)
            throw new Error(`blocks.json: block ${def.name}: orient face on a ${def.model}, only models`);
        const byFace = (t) => (typeof t === "string" ? FACES.map(() => t)
            : FACES.map(face => face === "up" ? t.top : face === "down" ? t.bottom : t.sides)).map(name => layer(name, def.name));
        // nothing drawn: layer 0, never used; a model its main texture (icon, particles; the meshers don't draw it)
        const textureIds = shape !== null ? FACES.map(() => shape.mainTexture) : t === undefined ? FACES.map(() => 0) : byFace(t);
        const cutoutTextureIds = def.cutout === undefined ? null : byFace(def.cutout);
        const light = def.light ?? 0;
        if (!Number.isInteger(light) || light < 0 || light > 15)
            throw new Error(`blocks.json: block ${def.name}: light ${light}, 0..15`);
        // the light pass seeds an emitter's light in the open cells next to it (a solid cube) or in its own (a model)
        if (light > 0 && def.model !== "cube" && shape === null)
            throw new Error(`blocks.json: block ${def.name}: light on a ${def.model}, only cubes and models give light`);
        blocks[def.id] = new Block(def.id, def.name, def.model, textureIds, cutoutTextureIds, light, def.full ?? null, orient, shape);
    }
    // two halves of a slab make its full block: a cube
    for (const block of blocks)
        if (block?.full != null && blocks.find(b => b?.name === block.full)?.model !== "cube")
            throw new Error(`blocks.json: block ${block.name}: full block ${block.full} isn't a cube`);
    // the water vertices have 4 bits for the texture (mesh/cpp/quad_encode.hpp): liquid textures early in the list
    for (const block of blocks)
        if (block?.model === "liquid" && block.textureIds.some(id => id >= 16))
            throw new Error(`blocks.json: block ${block.name}: liquid textures must be among the first 16`);
    return blocks;
}

const BLOCKS = loadBlocks();
Object.freeze(BLOCKS);

/** the block light each block gives (0..15), by id: the light pass's emitters (world/lighting.js) */
export const BLOCK_LIGHT = new Uint8Array(MAX_BLOCK_ID);
for (const block of BLOCKS)
    if (block !== undefined)
        BLOCK_LIGHT[block.id] = block.light;

/** block values by name (the id with the model's kind bits), e.g. BLOCK_IDS.DIRT_GRASS */
export const BLOCK_IDS = Object.freeze(Object.fromEntries(
    BLOCKS.filter(b => b !== undefined).map(b => [b.name, (b.id | (MODEL_BITS[b.model] ?? 0) | (b.cutoutTextureIds !== null ? 1 << CUTOUT_BIT : 0)) >>> 0])));

/** texture layers are below this: 8 bits in the solid vertices (mesh/cpp/quad_encode.hpp), the meshers' table */
export const MAX_TEXTURES = 256;
if (definitions.textures.length > MAX_TEXTURES)
    throw new Error(`blocks.json: ${definitions.textures.length} textures, at most ${MAX_TEXTURES}`);

/**
 * What the meshers need (UIntExtWasmMesher writes it into their memory, block_table_t in mesh/cpp/blocks.hpp): the
 * texture layer of every face of every block id, the water's (the water faces of water and of plants in water), and
 * with cutout the cutout blocks (their cutout textures instead, faces next to them not hidden) and textures (faces
 * drawn alpha tested, apart from the opaque ones).
 * @param {boolean} cutout whether blocks with cutout textures use them (Settings.render.cutoutLeaves)
 * @param {boolean} [cutoutBuried] with cutout: the cutout blocks covered on all sides use them too (their opaqueFaces
 *   are the cutout textures; Settings.render.cutoutBuriedLeaves)
 * @returns {{waterTexture: number, cutoutFlag: number, faces: Uint32Array, opaqueFaces: Uint32Array, cutoutTextures: Uint8Array}}
 *   faces: MAX_BLOCK_ID * 6, by id then face; opaqueFaces: the same with the opaque textures (cutout blocks covered on
 *   all sides use them); cutoutFlag: the cutout bit of block values with cutout, else 0; cutoutTextures: 1 by layer
 */
export function meshTextureTable(cutout, cutoutBuried = false) {
    const faces = new Uint32Array(MAX_BLOCK_ID * 6), opaqueFaces = new Uint32Array(MAX_BLOCK_ID * 6);
    const cutoutBlocks = new Uint8Array(MAX_BLOCK_ID), cutoutTextures = new Uint8Array(MAX_TEXTURES);
    for (const block of BLOCKS) {
        if (block === undefined)
            continue;
        const ids = cutout && block.cutoutTextureIds !== null ? block.cutoutTextureIds : block.textureIds;
        faces.set(ids, block.id * 6);
        opaqueFaces.set(cutoutBuried ? ids : block.textureIds, block.id * 6);
        if (ids !== block.textureIds) {
            cutoutBlocks[block.id] = 1;
            for (const id of ids)
                cutoutTextures[id] = 1;
        }
    }
    for (const block of BLOCKS)
        if (block !== undefined && !cutoutBlocks[block.id] && block.textureIds.some(id => cutoutTextures[id]))
            throw new Error(`blocks.json: block ${block.name} uses a cutout texture without being cutout`);
    return { waterTexture: BLOCKS[BLOCK_IDS.WATER & ID_MASK].textureIds[0], cutoutFlag: cutout ? 1 << CUTOUT_BIT : 0, faces, opaqueFaces, cutoutTextures };
}

/**
 * The opaque texture of every texture layer: a cutout block's cutout texture to its opaque one, every other layer to
 * itself. The far leaves are drawn with them (WorldRenderer).
 * @returns {Uint32Array} MAX_TEXTURES layers
 */
export function opaqueTextureTable() {
    const table = new Uint32Array(MAX_TEXTURES).map((_, i) => i);
    for (const block of BLOCKS)
        if (block !== undefined && block.cutoutTextureIds !== null)
            block.cutoutTextureIds.forEach((id, face) => table[id] = block.textureIds[face]);
    return table;
}

export function isSolid(block) {
    return (block >>> SOLID_CUBE_BIT & 1) !== 0;
}

/**
 * The sides a model block connects to (a fence: to fences and solid cubes), bits by side: front (-y), left (-x), back
 * (+y), right (+x) (models.js SIDES); 0 for blocks that don't connect.
 * @param {number} block
 * @param {(dx: number, dy: number) => number} neighbour the block next to it that way
 */
export function modelConnections(block, neighbour) {
    const group = getBlockById(block)?.shape?.connects ?? null;
    if (group === null)
        return 0;
    let connections = 0;
    for (let side = 0; side < 4; side++) {
        const [dx, dy] = SIDE_STEPS[side], other = neighbour(dx, dy);
        if (isSolid(other) || (other !== BLOCK_IDS.EMPTY && getBlockById(other)?.shape?.connects === group))
            connections |= 1 << side;
    }
    return connections;
}

/** modelConnections' sides as steps on the ground */
export const SIDE_STEPS = [[0, -1], [-1, 0], [0, 1], [1, 0]];

/**
 * The half blocks a block stops the player in (Player: half-block cells, ox | oy << 1 | oz << 2): its octants (a solid
 * cube's, a shaped block's), a model's collision; and those of the cell above it (a fence 1.5 high).
 * @param {number} block
 */
export function collisionOctants(block) {
    return blockOctants(block) | (getBlockById(block)?.shape?.collisionOctants ?? 0);
}

/** @param {number} block */
export function collisionAbove(block) {
    return getBlockById(block)?.shape?.collisionAbove ?? 0;
}

export function isSolidInt(block) {
    return block >>> SOLID_CUBE_BIT & 1;
}

export function isLiquid(block) {
    return (block >>> LIQUID_BIT & 1) !== 0;
}

export function isXQuads(block) {
    return (block >>> X_QUADS & 1) !== 0 && !isShaped(block);
}

/**
 * Whether a block can stand in water, keeping its own id with the water's bits (level, flowing) added: a plant, a model
 * that waterlogs (a fence; models.js waterlogs).
 * @param {number} block
 */
export function standsInWater(block) {
    return isXQuads(block) || (block !== BLOCK_IDS.EMPTY && !isShaped(block) && getBlockById(block)?.shape?.waterlogs === true);
}

/**
 * Whether water can flow into the cell: empty, or a plant or a waterlogging model not in water yet.
 * @param {number} block
 */
export function canFlood(block) {
    return block === BLOCK_IDS.EMPTY || (standsInWater(block) && !isLiquid(block));
}

/** water that isn't a source: it stays only as long as its neighbours feed it (world/waterFlow.js) */
export function isFlowing(block) {
    if (isShaped(block))
        return isLiquid(block) && (block >>> X_QUADS & 1) !== 0;
    return (block >>> FLOWING_BIT & 1) !== 0;
}

/**
 * Whether a block holds water up as ground: a solid block, a shaped one (with water in it or not): water on it spreads
 * sideways.
 * @param {number} block
 */
export function holdsWater(block) {
    return isSolid(block) || isShaped(block);
}

/** source water: generated or placed, it never drains */
export function isSource(block) {
    return isLiquid(block) && !isFlowing(block);
}

/**
 * The cell with water at the level in it: water for an empty cell or water, the plant (a waterlogging model) in water
 * for a plant (the model); a shaped
 * block waterlogged (always full: the level left out).
 * @param {number} block a cell that {@link canFlood}, or water (its water changes), or a shaped block
 * @param {number} level in 1/8 of a block, 1..8
 * @param {boolean} flowing
 * @returns {number} unsigned, as chunk data returns blocks
 */
export function flooded(block, level, flowing = false) {
    if (isShaped(block))
        return ((block & ~(1 << X_QUADS)) | 1 << LIQUID_BIT | (flowing ? 1 << X_QUADS : 0)) >>> 0;
    const water = standsInWater(block) ? (block & ~WATER_BITS) | (1 << LIQUID_BIT) : BLOCK_IDS.WATER;
    return withHeight(flowing ? water | (1 << FLOWING_BIT) : water, level);
}

/**
 * The cell without its water: nothing for water, the plant (model) for a plant (model) in water, the shape for a
 * waterlogged one.
 * @param {number} block
 * @returns {number} unsigned
 */
export function drained(block) {
    if (isShaped(block))
        return (block & ~(1 << LIQUID_BIT | 1 << X_QUADS)) >>> 0;
    return standsInWater(block) ? (block & ~WATER_BITS) >>> 0 : BLOCK_IDS.EMPTY;
}

/**
 * What's left of a cell when its block is removed: the water of a plant or a model in water or of a waterlogged shaped block,
 * otherwise nothing.
 * @param {number} block
 */
export function removed(block) {
    return (standsInWater(block) || isShaped(block)) && isLiquid(block) ? flooded(BLOCK_IDS.EMPTY, blockHeight(block), isFlowing(block)) : BLOCK_IDS.EMPTY;
}

/**
 * The faces of a cell octants close: all 4 octants at the face filled. Bits by face: 0 -x, 1 +x, 2 -y, 3 +y, 4 -z, 5 +z;
 * the octants at each.
 */
const FACE_OCTANTS = [0b0101_0101, 0b1010_1010, 0b0011_0011, 0b1100_1100, 0b0000_1111, 0b1111_0000];
export const FACE_UP = 1 << 5, FACE_DOWN = 1 << 4;
/** by octants, the faces they close */
const CLOSED_FACES = Uint8Array.from({ length: 256 }, (_, octants) =>
    FACE_OCTANTS.reduce((faces, f, i) => faces | ((octants & f) === f ? 1 << i : 0), 0));

/**
 * The faces of a shaped block's cell its octants close (bits: 0 -x, 1 +x, 2 -y, 3 +y, 4 -z, 5 +z): light passes
 * through the others (docs/proposals/lighting.md; the empty octants of a shape are connected). 0 for anything else.
 * @param {number} block
 */
export function closedFaces(block) {
    return isShaped(block) ? CLOSED_FACES[blockOctants(block)] : 0;
}

/**
 * Whether water flows from a cell to its neighbour through the face between them (0 -x, 1 +x, 2 -y, 3 +y, 4 -z, 5 +z:
 * the source's face): where an octant of the source at the face is open, and the neighbour's facing it. Sideways water
 * at most half a block deep (level) only through the lower half's: a bottom slab holds it back, a top slab doesn't.
 * Solid blocks are all octants, anything else that isn't shaped none.
 * @param {number} from
 * @param {number} to
 * @param {number} face
 * @param {number} level the source's water, 1..8
 */
export function waterPasses(from, to, face, level) {
    return waterPassesOctants(openOctants(from), openOctants(to), face, level);
}

/**
 * waterPasses by the open octants on each side: the source's that hold its water (a component of a shaped block's),
 * the neighbour's.
 * @param {number} from octants
 * @param {number} to octants
 * @param {number} face
 * @param {number} level
 */
export function waterPassesOctants(from, to, face, level) {
    const out = from & FACE_OCTANTS[face], into = to & FACE_OCTANTS[face ^ 1];
    // the neighbour's octants moved onto the source's side, along the face's axis: the pairs facing each other
    const step = 1 << (face >> 1), facing = face & 1 ? into << step : into >> step;
    const reached = face < 4 && level <= BLOCK_HEIGHT_FULL / 2 ? 0x0f : 0xff;
    return (out & facing & reached) !== 0;
}

/** the octants of a block's cell it leaves open */
export function openOctants(block) {
    return ~blockOctants(block) & FULL_OCTANTS;
}

/**
 * By octants, the components of the cell's open ones: the open octants connected through faces (two touching only at
 * an edge are apart: water doesn't pass between them), each a mask.
 * @type {number[][]}
 */
export const OPEN_COMPONENTS = Array.from({ length: 256 }, (_, octants) => {
    const components = [];
    for (let left = ~octants & 0xff; left !== 0;) {
        let component = left & -left;
        for (let grown = 0; grown !== component;) {
            grown = component;
            for (let o = 0; o < 8; o++)
                if (grown >> o & 1)
                    component |= (1 << (o ^ 1) | 1 << (o ^ 2) | 1 << (o ^ 4)) & left;
        }
        components.push(component);
        left &= ~component;
    }
    return components;
});

/**
 * The water in a shaped block's cell, by octant: its level (1/8 of a block), 0 where there's none. The cell's open
 * octants hold water by component (OPEN_COMPONENTS), each its own: a waterlogged source's all, at the surface (7/8; full
 * under a solid block or water reaching it from above); flowing water's where it's fed, as a flowing cell would be:
 * full where water above reaches it, else 6/8 beside a source or falling water reaching it, or one less than the
 * highest reaching it (a shaped block's flowing water beside it doesn't feed it: a row of slabs doesn't carry water on
 * and on; a waterlogged source does, its level its own), and only
 * with an open octant below its level (room for the water). The meshers' the same (shaped.hpp: shape_water_levels).
 * @param {number} block a shaped block
 * @param {number} above the block above
 * @param {number[]} sides the 4 blocks beside it
 * @param {number[]} faces the face of each side towards the cell (waterPasses)
 * @returns {number[]} by octant
 */
export function shapeWaterLevels(block, above, sides, faces) {
    const levels = new Array(8).fill(0);
    if (!isLiquid(block))
        return levels;
    const octants = blockOctants(block);
    const fromAbove = (component) => isLiquid(above) && waterPassesOctants(openOctants(above), component, 4, BLOCK_HEIGHT_FULL);
    for (const component of OPEN_COMPONENTS[octants]) {
        let level = 0;
        if (!isFlowing(block)) {
            level = isSolid(above) || fromAbove(component) ? BLOCK_HEIGHT_FULL : WATER_SURFACE_LEVEL;
        } else if (fromAbove(component)) {
            level = BLOCK_HEIGHT_FULL;
        } else {
            for (let i = 0; i < 4; i++) {
                const side = sides[i];
                // a shape's flowing water doesn't feed it (its level is from its own neighbours), a shape's source does
                if (!isLiquid(side) || isShaped(side) && isFlowing(side) ||
                    !waterPassesOctants(openOctants(side), component, faces[i], blockHeight(side)))
                    continue;
                const source = !isFlowing(side), falling = !source && blockHeight(side) === BLOCK_HEIGHT_FULL;
                level = Math.max(level, source || falling ? WATER_SURFACE_LEVEL - 1 : blockHeight(side) - 1);
            }
            if (level <= BLOCK_HEIGHT_FULL / 2 && (component & 0x0f) === 0)
                level = 0;
        }
        for (let o = 0; o < 8; o++)
            if (component >> o & 1)
                levels[o] = level;
    }
    return levels;
}

/**
 * Whether a block stops the sky light falling straight down: a solid one, a shaped one with its top or bottom closed
 * (a slab; not a vertical slab).
 * @param {number} block
 */
export function stopsSkyLight(block) {
    return isSolid(block) || (closedFaces(block) & (FACE_UP | FACE_DOWN)) !== 0;
}

/** a shaped block (a slab): it fills the octants of its shape (blockOctants) */
export function isShaped(block) {
    return (block >>> SHAPED_BIT & 1) !== 0;
}

/**
 * @param {number} block a shaped block
 * @param {number} octants its shape: the octants it fills (1..254)
 * @returns {number} the block with that shape (unsigned; a stair's facing kept)
 */
export function withShape(block, octants) {
    return ((block & ~(0xff << OCTANTS_SHIFT)) | (octants & 0xff) << OCTANTS_SHIFT) >>> 0;
}

/**
 * A cube's facing: where its top points, a direction in the meshers' order (0 up: as defined, 1 front -y, 2 left -x,
 * 3 back +y, 4 right +x, 5 down); its faces show the faces turned there (mesh/cpp/common.hpp: oriented_faces).
 * @param {number} block
 */
export function blockFacing(block) {
    return block >>> FACING_SHIFT & 0b111;
}

/**
 * The block turned to a facing (blockFacing).
 * @param {number} block a cube
 * @param {number} facing 0..5
 */
export function withFacing(block, facing) {
    return ((block & ~(0b111 << FACING_SHIFT)) | (facing & 0b111) << FACING_SHIFT) >>> 0;
}

/**
 * The facing of a block placed with orient "axis" on a face: its top along the face's axis (up, along x: 4, along y: 3).
 * @param {number[]} normal the face's normal (x, y, z)
 */
export function axisFacing(normal) {
    return normal[0] !== 0 ? 4 : normal[1] !== 0 ? 3 : 0;
}

/**
 * The facing of a block placed with orient "face" (a torch) on a face: 0 on a top face (the floor), on a side face the
 * wall it's against (the face's block is on that side of it: a +x face, the wall at -x, 2 left). Null on a bottom face.
 * @param {number[]} normal the face's normal (x, y, z), out of the block it's on
 */
export function faceFacing(normal) {
    return normal[2] > 0 ? 0 : normal[2] < 0 ? null : normal[0] > 0 ? 2 : normal[0] < 0 ? 4 : normal[1] > 0 ? 1 : 3;
}

/**
 * The octants (half blocks) of its cell a block fills, bit ox | oy << 1 | oz << 2: all of a solid cube, its shape's of
 * a shaped block, none of anything else (water, plants: they don't block).
 * @param {number} block
 */
export function blockOctants(block) {
    return isSolid(block) ? FULL_OCTANTS : isShaped(block) ? block >>> OCTANTS_SHIFT & 0xff : 0;
}

/**
 * Whether a block fills the point of its cell (a position in the cell, 0..1 each): see blockOctants.
 * @param {number} block
 */
export function fillsPoint(block, fx, fy, fz) {
    return (blockOctants(block) >> ((fx >= 0.5 ? 1 : 0) | (fy >= 0.5 ? 2 : 0) | (fz >= 0.5 ? 4 : 0)) & 1) !== 0;
}

/**
 * The box around octants, in a cell (0..1 each).
 * @param {number} octants a mask (blockOctants), not 0
 * @returns {number[]} x0, y0, z0, x1, y1, z1
 */
export function octantsBox(octants) {
    const box = [1, 1, 1, 0, 0, 0];
    for (let o = 0; o < 8; o++) {
        if (!(octants >> o & 1))
            continue;
        for (let a = 0; a < 3; a++) {
            const at = (o >> a & 1) / 2;
            box[a] = Math.min(box[a], at);
            box[a + 3] = Math.max(box[a + 3], at + 0.5);
        }
    }
    return box;
}

export function isLiquidInt(block) {
    return block >>> LIQUID_BIT & 1;
}

export function getBlockById(id) {
    return BLOCKS[id & ID_MASK];
}

/**
 * The bits of a block value that are its state, not given by its kind in blocks.json: the water bits (liquid for a
 * plant or a model in water, flowing, the level), a turned block's facing (a trunk on its side, a torch on a wall), a
 * shaped block's shape and its water (waterlogged). A block value is its kind's value (BLOCK_IDS) with these
 * (save/chunkCodec.js).
 * @param {number} block
 */
export function blockState(block) {
    return (block & (isShaped(block) ? SHAPE_BITS | 1 << LIQUID_BIT | 1 << X_QUADS : WATER_BITS | FACING_BITS)) >>> 0;
}

/**
 * @param {number} block
 * @returns {number} the height in 1/8 of a block, 1..8 (a shaped block's water: full)
 */
export function blockHeight(block) {
    if (isShaped(block))
        return BLOCK_HEIGHT_FULL;
    const height = (block >>> HEIGHT_SHIFT) & 0b111;
    return height === 0 ? BLOCK_HEIGHT_FULL : height;
}

/**
 * @param {number} block
 * @param {number} height in 1/8 of a block, 1..8
 * @returns {number} the block with that height (unsigned, as chunk data returns blocks)
 */
export function withHeight(block, height) {
    return ((block & ~(0b111 << HEIGHT_SHIFT)) | ((height & 0b111) << HEIGHT_SHIFT)) >>> 0;
}

