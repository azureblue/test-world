/**
 * Block models (docs/proposals/block-models.md): boxes in sixteenths of a block, from the "models" of src/blocks.json,
 * turned into quads per facing and connections (built once, cached). The meshers' model output is these quads moved to
 * the cells (mesh/modelMesher.js).
 */

/** directions in the meshers' order (up, front -y, left -x, back +y, right +x, down) by name */
const DIRECTIONS = ["up", "front", "left", "back", "right", "down"];
/** a face's first corner (the box's, plus these times its size) and its edges W and H (mesh/cpp/common.hpp: the
 * cubes' vertex order: v0, along W, along W and H, along H; a texture runs along W and H) */
const VERTEX_OFFSETS = [[0, 0, 1], [0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0], [0, 1, 0]];
const MERGE_VECTOR_W = [[1, 0, 0], [1, 0, 0], [0, -1, 0], [-1, 0, 0], [0, 1, 0], [1, 0, 0]];
const MERGE_VECTOR_H = [[0, 1, 0], [0, 0, 1], [0, 0, 1], [0, 0, 1], [0, 0, 1], [0, -1, 0]];
/** the faces a face name in a model covers */
const FACE_NAMES = {
    all: [0, 1, 2, 3, 4, 5], sides: [1, 2, 3, 4], top: [0], bottom: [5],
    up: [0], down: [5], front: [1], left: [2], back: [3], right: [4]
};
/** a wall's offset (given for the front wall, -y) turned to the other walls, by facing: (x, y) -> */
const WALL_TURNS = [null, (x, y) => [x, y], (x, y) => [y, -x], (x, y) => [-x, -y], (x, y) => [-y, x]];
/** the sides a model connects to, by bit of its connections (modelConnections in blocks.js): front, left, back, right
 * (directions 1..4) */
const SIDES = ["front", "left", "back", "right"];
/** the texture name meaning the block's own (its "textures" in blocks.json): one model for several blocks */
export const OWN_TEXTURE = "#";

/**
 * A quad of a model: its direction (0..5), texture layer, 4 corners (x, y, z in sixteenths of the cell, in the order
 * v0, along W, along W and H, along H) and their texture coordinates (u, v in sixteenths of the texture, v up: the
 * image's top row at 16), whether it's of a part by connection (an arm: its end where it connects meets the
 * neighbour's).
 * @typedef {{dir: number, texture: number, corners: number[][], uv: number[][], arm: boolean}} ModelQuad
 */

/**
 * A box of a model: from, to in sixteenths, its faces' directions, textures (layers) and uv (null: the box's part of
 * the texture).
 * @typedef {{from: number[], to: number[], faces: {dir: number, texture: number, uv: number[] | null}[]}} ModelElement
 */

/**
 * A box turned a quarter turn about the cell's vertical axis, the way front turns to left (-y to -x): (x, y) to
 * (y, 16 - x), its faces' directions with it.
 * @param {ModelElement} e
 * @returns {ModelElement}
 */
function turnElement(e) {
    const a = [e.from[1], 16 - e.from[0]], b = [e.to[1], 16 - e.to[0]];
    return {
        from: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), e.from[2]],
        to: [Math.max(a[0], b[0]), Math.max(a[1], b[1]), e.to[2]],
        faces: e.faces.map(f => ({ ...f, dir: f.dir >= 1 && f.dir <= 4 ? f.dir % 4 + 1 : f.dir }))
    };
}

/** by side (SIDES): a part shared with the neighbour that way is drawn by this block, stretched along this axis, its
 * face that way (direction) left out; null: by the neighbour (bridges in Model.quads) */
const BRIDGE_SIDES = [null, null, { axis: 1, dir: 3 }, { axis: 0, dir: 4 }];
/** a face's normal axis and whether it points along it, by direction */
const NORMAL_AXIS = [2, 1, 0, 1, 0, 2];
const NORMAL_POSITIVE = [true, false, false, true, true, false];

/**
 * Whether box `other` covers `element`'s face in direction `dir`: the face lies on other's side facing it, within it (a
 * rail's end on the post): never seen.
 * @param {ModelElement} other
 * @param {ModelElement} element
 * @param {number} dir
 */
function covers(other, element, dir) {
    const axis = NORMAL_AXIS[dir], plane = NORMAL_POSITIVE[dir] ? element.to[axis] : element.from[axis];
    if ((NORMAL_POSITIVE[dir] ? other.from[axis] : other.to[axis]) !== plane)
        return false;
    return [0, 1, 2].every(a => a === axis || (other.from[a] <= element.from[a] && other.to[a] >= element.to[a]));
}

/**
 * A model from blocks.json, checked: its parts (boxes, some drawn only when it connects that way, or in some states: a
 * gate open or closed, a door's upper half, its hinge) with their faces' textures (as layers). Turned by its block's
 * facing: on a wall (offset, a torch) or, without a wall, a quarter turn per side (as given for facing 1, front: a gate).
 * Its state: the properties of its block it reads (reads: open first, if it toggles; then the ones its parts and
 * collision boxes are for, "if"), each of two values, a bit each in that order (blocks.js modelState).
 */
export class Model {
    /** @type {string} */
    name;
    /** its parts: elements, the part's boxes (the ray cast's, the outline's: its box, or each element's), the side
     * it's for (null: always), the states it's for (its state's bits that must be set, mask: the bits it's for) */
    /** @type {{elements: ModelElement[], boxes: number[][], when: number | null, mask: number, bits: number}[]} */
    parts;
    /** the properties of its block its state is made of (a bit each, in this order) */
    /** @type {string[]} */
    reads;
    /** whether using it (the right button) opens and closes it (a gate): its block's "open" property */
    toggles;
    /** a part given for one side is turned for the other three (a fence's arm) */
    turnParts;
    /** the group it connects to (with solid cubes): blocks of models with the same; null: it doesn't */
    connects;
    /** where it sits on a wall: its offset in sixteenths on the front wall (-y), turned for the others; null: not on
     * walls */
    wall;
    /** the texture of its first face: its icon, its particles */
    mainTexture;
    /** the icon: "model" its boxes drawn, "flat" its main texture as a sprite (a torch) */
    icon;
    /** whether it can stand in water (a fence: waterlogged, blocks.js standsInWater), the water flowing through its cell */
    waterlogs;
    /** whether a torch can stand on its top (a fence post), as on a solid block */
    supports;
    /** the collision boxes: each its box (sixteenths, z up to 32: into the cell above), the side it's there for when
     * connected (as a part's when; null: always), the states it's for (as a part's: mask, bits; open or closed: from
     * collision, openCollision)
     * @type {Array<{box: number[], when: number | null, mask: number, bits: number}>} */
    #collision;
    /** collisionBoxes' by state << 8 | facing << 4 | connections, made on first use */
    #collisionBoxes = new Map();
    /** collisionAt's half blocks by state << 3 | facing, made on first use */
    #collisionAt = [];
    /** quads and boxes by facing, connections (and bridges) and state, built on first use */
    #quads = new Map();
    #boxes = new Map();

    /**
     * @param {string} name
     * @param {object} def the model in blocks.json
     * @param {(name: string) => number} layer a texture's layer by name (throws if there's none)
     * @param {number | null} own the block's own texture's layer (OWN_TEXTURE in the model), null: it has none
     */
    constructor(name, def, layer, own = null) {
        this.name = name;
        const fail = (what) => { throw new Error(`blocks.json: model ${name}: ${what}`); };
        const sixteenths = (v, what, max = 16) => {
            if (!Array.isArray(v) || v.length !== 3 || v.some(c => !Number.isInteger(c) || c < 0 || c > max))
                fail(`${what} ${JSON.stringify(v)}: three whole sixteenths, 0..${max}`);
            return v;
        };
        const texture = (textureName, where) => {
            if (textureName !== OWN_TEXTURE)
                return layer(textureName);
            if (own === null)
                fail(`${where}: texture "${OWN_TEXTURE}" (the block's own), the block gives none ("textures")`);
            return own;
        };
        const element = (e, i, where) => {
            const from = sixteenths(e.from, `${where} element ${i} from`), to = sixteenths(e.to, `${where} element ${i} to`);
            if (from.some((c, a) => c >= to[a]))
                fail(`${where} element ${i}: from ${JSON.stringify(from)} not below to ${JSON.stringify(to)}`);
            const faces = [];
            for (const [faceName, face] of Object.entries(e.faces ?? {})) {
                if (!(faceName in FACE_NAMES))
                    fail(`${where} element ${i}: no face "${faceName}" (${Object.keys(FACE_NAMES).join(", ")})`);
                if (face.uv !== undefined && (!Array.isArray(face.uv) || face.uv.length !== 4 || face.uv.some(c => !Number.isInteger(c) || c < 0 || c > 16)))
                    fail(`${where} element ${i} face ${faceName}: uv ${JSON.stringify(face.uv)}: [u0, v0, u1, v1] in whole sixteenths, v from the image's top`);
                for (const dir of FACE_NAMES[faceName])
                    faces.push({ dir, texture: texture(face.texture, `${where} element ${i} face ${faceName}`), uv: face.uv ?? null });
            }
            return { from, to, faces };
        };
        const box = (b, what) => {
            if (!Array.isArray(b) || b.length !== 6)
                fail(`${what} ${JSON.stringify(b)}: [x0, y0, z0, x1, y1, z1]`);
            return b;
        };

        // a plain model: its elements, one part; else parts
        if ((def.elements === undefined) === (def.parts === undefined))
            fail("elements or parts, one of them");
        const partDefs = def.parts ?? [{ elements: def.elements, box: def.box }];
        // the state: the properties read, open first (it toggles), then those the parts and collision boxes are for
        this.toggles = def.toggles ?? false;
        const conditions = (p) => ({ ...(p.state === undefined ? {} : { open: ["closed", "open"].indexOf(p.state) }), ...(p.if ?? {}) });
        const named = new Set([...partDefs, ...(def.collision ?? []), ...(def.openCollision ?? [])]
            .flatMap(p => Array.isArray(p) ? [] : Object.keys(conditions(p))));
        named.delete("open");
        if (named.size + (this.toggles ? 1 : 0) > 3)
            fail(`a state of ${[...named].join(", ")}${this.toggles ? ", open" : ""}: 3 properties at most`);
        this.reads = [...(this.toggles ? ["open"] : []), ...[...named].sort()];
        // a part's or a collision box's states: the bits of those it's for (each value 0 or 1)
        const states = (p, where) => {
            let mask = 0, bits = 0;
            for (const [name, value] of Object.entries(conditions(p))) {
                const i = this.reads.indexOf(name);
                if (i < 0)
                    fail(`${where}: for ${name} ${value}: a model that opens and closes (toggles) reads open`);
                if (value !== 0 && value !== 1)
                    fail(`${where}: for ${name} ${JSON.stringify(value)}: 0 or 1 (a state ${p.state !== undefined ? `"${p.state}": "open" or "closed"` : ""})`);
                mask |= 1 << i;
                bits |= value << i;
            }
            return { mask, bits };
        };
        this.parts = partDefs.map((p, k) => {
            const where = def.parts === undefined ? "" : `part ${k}`;
            if (!Array.isArray(p.elements) || p.elements.length === 0)
                fail(`${where} no elements`.trim());
            const when = p.when === undefined ? null : SIDES.indexOf(p.when);
            if (when === -1)
                fail(`${where}: when "${p.when}", one of ${SIDES.join(", ")}`);
            const elements = p.elements.map((e, i) => element(e, i, where));
            const boxes = p.box === undefined ? elements.map(e => [...e.from, ...e.to]) : [box(p.box, `${where} box`.trim())];
            return { elements, boxes, when, ...states(p, `${where} state`.trim()) };
        });
        if (def.box !== undefined && def.parts !== undefined)
            fail("box: give each part its own");
        this.turnParts = def.turnParts ?? false;
        this.connects = def.connects ?? null;
        if (this.connects !== null && typeof this.connects !== "string")
            fail(`connects ${JSON.stringify(this.connects)}: a group's name`);
        if (this.parts.some(p => p.when !== null) && this.connects === null)
            fail("parts by connection (when) without connects");

        this.wall = def.wall ?? null;
        if (this.wall !== null)
            sixteenths(this.wall.map(Math.abs), "wall");
        this.waterlogs = def.waterlogs ?? false;
        this.supports = def.supports ?? false;
        // water flowing into its cell takes it (a torch), instead of being stopped by it
        this.washesAway = def.washesAway ?? false;
        // its faces shadowed by the solid blocks around (AO, modelMesher.js); false: not (a fence: a thin post's foot
        // would look darker than a block's)
        this.ao = def.ao ?? true;
        if (this.ao !== true && this.ao !== false)
            fail(`ao ${JSON.stringify(this.ao)}: true or false`);
        this.icon = def.icon ?? "model";
        if (this.icon !== "model" && this.icon !== "flat")
            fail(`icon "${this.icon}": "model" or "flat"`);
        // what bodies bump into: closed (collision), open (openCollision: none by default); a box, or one there only
        // when connected to a side ({when, box}: an arm, turned to each side it connects to with turnParts), or in
        // some states ({if, box}: a door's open leaf by its hinge)
        const collision = (list, what, open) => (list ?? []).map((entry, i) => {
            const c = Array.isArray(entry) ? entry : entry?.box;
            if (!Array.isArray(c) || c.length !== 6 || c.some((v, a) => !Number.isInteger(v) || v < 0 || v > (a % 3 === 2 ? 32 : 16)) || c[0] >= c[3] || c[1] >= c[4] || c[2] >= c[5])
                fail(`${what} box ${i} ${JSON.stringify(c)}: [x0, y0, z0, x1, y1, z1] in whole sixteenths, z up to 32`);
            const when = Array.isArray(entry) || entry.when === undefined ? null : SIDES.indexOf(entry.when);
            if (when === -1)
                fail(`${what} box ${i}: when "${entry.when}", one of ${SIDES.join(", ")}`);
            if (when !== null && this.connects === null)
                fail(`${what} box ${i}: by connection (when) without connects`);
            const { mask, bits } = states({ ...(this.toggles ? { if: { open, ...(entry.if ?? {}) } } : { if: entry.if ?? {} }) }, `${what} box ${i}`);
            return { box: c, when, mask, bits };
        });
        this.#collision = [...collision(def.collision, "collision", 0), ...collision(def.openCollision, "openCollision", 1)];
        if (def.openCollision !== undefined && !this.toggles)
            fail("openCollision without toggles");
        const first = this.parts.flatMap(p => p.elements).find(e => e.faces.length > 0);
        if (first === undefined)
            fail("no faces");
        this.mainTexture = first.faces[0].texture;
    }

    /** whether it uses the block's own texture (OWN_TEXTURE): the block must give one */
    static usesOwnTexture(def) {
        const parts = def.parts ?? [{ elements: def.elements ?? [] }];
        return parts.some(p => (p.elements ?? []).some(e => Object.values(e.faces ?? {}).some(f => f.texture === OWN_TEXTURE)));
    }

    /**
     * What the player bumps into, as half blocks (the player collides with half-block cells: the octants any of the
     * collision boxes, turned with it, reaches into, ox | oy << 1 | oz << 2): of its own cell, of the cell above (up to
     * 32 sixteenths high).
     * @param {number} facing
     * @param {number} state (blocks.js modelState)
     * @returns {{octants: number, above: number}}
     */
    collisionAt(facing, state) {
        const key = state << 3 | facing;
        let c = this.#collisionAt[key];
        if (c === undefined) {
            c = { octants: 0, above: 0 };
            for (const { box: b, when, mask, bits } of this.#collision) {
                if (when !== null || (state & mask) !== bits)
                    continue;
                const turned = this.#turned({ from: b.slice(0, 3), to: b.slice(3), faces: [] }, facing);
                for (let o = 0; o < 16; o++) {
                    const lo = [o & 1, o >> 1 & 1, o >> 2].map(h => h * 8);
                    if ([0, 1, 2].every(a => turned.from[a] < lo[a] + 8 && turned.to[a] > lo[a]))
                        o < 8 ? c.octants |= 1 << o : c.above |= 1 << (o - 8);
                }
            }
            this.#collisionAt[key] = c;
        }
        return c;
    }

    /**
     * What bodies bump into (player.js: exactly, not by half blocks): the collision boxes for a facing, connections
     * (the arms for the sides it connects to) and state, in blocks (0..1 in the cell, z up to 2: into the cell above):
     * [x0, y0, z0, x1, y1, z1] each. Don't change them.
     * @param {number} facing
     * @param {number} connections bits by side (SIDES)
     * @param {number} state (blocks.js modelState)
     * @returns {number[][]}
     */
    collisionBoxes(facing, connections, state) {
        const key = state << 8 | facing << 4 | connections;
        let boxes = this.#collisionBoxes.get(key);
        if (boxes === undefined) {
            boxes = [];
            const asElement = b => ({ from: b.slice(0, 3), to: b.slice(3), faces: [] });
            for (const { box, when, mask, bits } of this.#collision) {
                if ((state & mask) !== bits)
                    continue;
                if (when === null) {
                    const t = this.#turned(asElement(box), facing);
                    boxes.push([...t.from, ...t.to]);
                    continue;
                }
                for (let side = 0; side < 4; side++) {
                    if (!(connections >> side & 1) || (!this.turnParts && side !== when))
                        continue;
                    // quarter turns from the side it's given for to this one, as a part's (#partsFor)
                    let t = asElement(box);
                    for (let k = (side - when + 4) % 4; k > 0; k--)
                        t = turnElement(t);
                    boxes.push([...t.from, ...t.to]);
                }
            }
            boxes = boxes.map(b => b.map(c => c / 16));
            this.#collisionBoxes.set(key, boxes);
        }
        return boxes;
    }

    /** a box turned by a facing: a quarter turn per side from front (1) for a model without a wall, else as it is */
    #turned(e, facing) {
        if (this.wall !== null || facing < 1 || facing > 4)
            return e;
        for (let k = facing - 1; k > 0; k--)
            e = turnElement(e);
        return e;
    }

    /**
     * Its offset for a facing (orient "face": 0 on the floor, 1..4 on a wall: the wall's side), in sixteenths.
     * @param {number} facing
     */
    offset(facing) {
        if (facing === 0 || this.wall === null || facing > 4)
            return [0, 0, 0];
        const [x, y] = WALL_TURNS[facing](this.wall[0], this.wall[1]);
        return [x, y, this.wall[2]];
    }

    /**
     * Its parts drawn for a facing and connections: the parts for no side, and those for each side it connects to
     * (turned to it from the side given, with turnParts).
     * @param {number} connections bits by side (SIDES): the sides it connects to
     * @param {number} [bridges] the sides (of those) where the neighbour is a model of its group: a part for one of them
     *   is drawn once for the two, by the block on the -x or -y side, across both cells (BRIDGE_SIDES: stretched to the
     *   neighbour's matching part, its end left out); for the other two sides by the neighbour, so not here. Only for
     *   the mesh: the ray cast's boxes stay each block's own.
     * @param {number} [facing] the parts that aren't by connection turned by it (#turned)
     * @param {number} [state] its state (blocks.js modelState): the parts for other states left out
     * @returns {{elements: ModelElement[], boxes: number[][]}[]}
     */
    #partsFor(connections, bridges = 0, facing = 0, state = 0) {
        const parts = [];
        const asElement = b => ({ from: b.slice(0, 3), to: b.slice(3), faces: [] });
        for (const part of this.parts) {
            if ((state & part.mask) !== part.bits)
                continue;
            if (part.when === null) {
                parts.push({
                    elements: part.elements.map(e => this.#turned(e, facing)),
                    boxes: part.boxes.map(b => { const t = this.#turned(asElement(b), facing); return [...t.from, ...t.to]; })
                });
                continue;
            }
            for (let side = 0; side < 4; side++) {
                if (!(connections >> side & 1) || (!this.turnParts && side !== part.when))
                    continue;
                const bridge = (bridges >> side & 1) !== 0;
                if (bridge && BRIDGE_SIDES[side] === null)
                    continue;
                // quarter turns from the side it's given for to this one (front, left, back, right: one turn each)
                let { elements } = part, boxes = part.boxes.map(asElement);
                for (let k = (side - part.when + 4) % 4; k > 0; k--) {
                    elements = elements.map(turnElement);
                    boxes = boxes.map(turnElement);
                }
                if (bridge) {
                    // on to the neighbour's matching part (as far into its cell as this one reaches from the cell's
                    // side into this one), the end there left out
                    const { axis, dir } = BRIDGE_SIDES[side];
                    elements = elements.map(e => ({ ...e, to: e.to.map((c, a) => a === axis ? c + 16 - e.from[a] : c), faces: e.faces.filter(f => f.dir !== dir) }));
                }
                parts.push({ elements: elements.map(e => ({ ...e, arm: true })), boxes: boxes.map(b => [...b.from, ...b.to]) });
            }
        }
        return parts;
    }

    /**
     * The boxes the ray cast hits and the outline is drawn round, for a facing, connections and state, in blocks (0..1
     * in the cell, cut to it): [x0, y0, z0, x1, y1, z1] each.
     * @param {number} facing
     * @param {number} [connections]
     * @param {number} [state] (blocks.js modelState)
     * @returns {number[][]}
     */
    boxesAt(facing, connections = 0, state = 0) {
        const key = state << 8 | facing << 4 | connections;
        let boxes = this.#boxes.get(key);
        if (boxes === undefined) {
            const o = this.offset(facing);
            boxes = this.#partsFor(connections, 0, facing, state).flatMap(p => p.boxes)
                .map(b => b.map((c, i) => Math.min(Math.max(c + o[i % 3], 0), 16) / 16));
            this.#boxes.set(key, boxes);
        }
        return boxes;
    }

    /**
     * Its elements for connections, unturned, in state 0 (closed; a door's lower half: the icon draws them).
     * @param {number} connections
     * @returns {ModelElement[]}
     */
    elementsFor(connections) {
        return this.#partsFor(connections).flatMap(p => p.elements);
    }

    /**
     * Its quads for a facing (#turned, offset), connections and bridges (#partsFor) and state, built once. A face lying
     * on another of its boxes (a rail's end on the post) is left out.
     * @param {number} facing
     * @param {number} [connections]
     * @param {number} [bridges]
     * @param {number} [state] (blocks.js modelState)
     * @returns {ModelQuad[]}
     */
    quads(facing, connections = 0, bridges = 0, state = 0) {
        const key = state << 11 | facing << 8 | bridges << 4 | connections;
        let quads = this.#quads.get(key);
        if (quads === undefined)
            this.#quads.set(key, quads = this.#build(facing, connections, bridges, state));
        return quads;
    }

    #build(facing, connections, bridges, state) {
        const offset = this.offset(facing), quads = [];
        const elements = this.#partsFor(connections, bridges, facing, state).flatMap(p => p.elements);
        for (const element of elements) {
            const { from, to, faces } = element;
            const size = from.map((c, a) => to[a] - c);
            for (const { dir, texture, uv } of faces) {
                if (elements.some(other => other !== element && covers(other, element, dir)))
                    continue;
                const w = MERGE_VECTOR_W[dir], h = MERGE_VECTOR_H[dir];
                const v0 = from.map((c, a) => c + VERTEX_OFFSETS[dir][a] * size[a]);
                const corner = (dw, dh) => v0.map((c, a) => c + (dw * w[a] + dh * h[a]) * size[a]);
                const corners = [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)];
                // the texture: the uv rectangle given (v from the image's top), or the box's part of it as on a whole
                // cube (along W and H, from the side they start)
                const along = (p, e) => { const a = e.findIndex(c => c !== 0); return e[a] > 0 ? p[a] : 16 - p[a]; };
                let texCoords = uv === null
                    ? corners.map(p => [along(p, w), along(p, h)])
                    : [[uv[0], 16 - uv[3]], [uv[2], 16 - uv[3]], [uv[2], 16 - uv[1]], [uv[0], 16 - uv[1]]];
                // a part across two cells (a bridge) reaches past the texture's edge, either way (a coordinate counting
                // down along W or H goes below 0): moved back into it (sampled clamped, not repeating)
                for (const k of [0, 1]) {
                    const values = texCoords.map(t => t[k]);
                    const shift = Math.max(0, -Math.min(...values)) - Math.max(0, Math.max(...values) - 16);
                    if (shift !== 0)
                        texCoords = texCoords.map(t => k === 0 ? [t[0] + shift, t[1]] : [t[0], t[1] + shift]);
                }
                const moved = corners.map(p => p.map((c, a) => c + offset[a]));
                if (moved.some(p => p.some(c => c < 0 || c > (bridges !== 0 ? 32 : 16))))
                    throw new Error(`blocks.json: model ${this.name}: facing ${facing} takes it out of its cell`);
                quads.push({ dir, texture, corners: moved, uv: texCoords, arm: element.arm === true });
            }
        }
        return quads;
    }
}

/**
 * The models of blocks.json: a block's model by its name and the block's own texture (OWN_TEXTURE), made once each.
 * @param {object} defs blocks.json's "models"
 * @param {(name: string) => number} layer a texture's layer by name
 * @returns {{has: (name: string) => boolean, usesOwnTexture: (name: string) => boolean, get: (name: string, own: number | null) => Model}}
 */
export function loadModels(defs, layer) {
    defs ??= {};
    const made = new Map();
    const get = (name, own) => {
        const key = `${name} ${own}`;
        if (!made.has(key))
            made.set(key, new Model(name, defs[name], layer, own));
        return made.get(key);
    };
    // each checked once even if no block uses it
    for (const name of Object.keys(defs))
        if (!Model.usesOwnTexture(defs[name]))
            get(name, null);
    return { has: name => Object.hasOwn(defs, name), usesOwnTexture: name => Model.usesOwnTexture(defs[name]), get };
}

export { DIRECTIONS, SIDES };
