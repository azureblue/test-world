/**
 * Block models (docs/proposals/block-models.md): boxes in sixteenths of a block, from the "models" of src/blocks.json,
 * turned into quads per facing (built once, cached). The meshers' model output is these quads moved to the cells
 * (mesh/modelMesher.js).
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

/**
 * A quad of a model: its direction (0..5), texture layer, 4 corners (x, y, z in sixteenths of the cell, in the order
 * v0, along W, along W and H, along H) and their texture coordinates (u, v in sixteenths of the texture, v up: the
 * image's top row at 16).
 * @typedef {{dir: number, texture: number, corners: number[][], uv: number[][]}} ModelQuad
 */

/**
 * A model from blocks.json, checked: its elements (boxes) with their faces' textures (as layers).
 */
export class Model {
    /** @type {string} */
    name;
    /** @type {{from: number[], to: number[], faces: {dir: number, texture: number, uv: number[] | null}[]}[]} */
    elements;
    /** the outline and what the ray cast hits: [x0, y0, z0, x1, y1, z1] in sixteenths */
    box;
    /** where it sits on a wall: its offset in sixteenths on the front wall (-y), turned for the others; null: not on
     * walls */
    wall;
    /** the texture of its first face: its icon, its particles */
    mainTexture;
    /** quads by facing, built on first use */
    #quads = [];

    /**
     * @param {string} name
     * @param {object} def the model in blocks.json
     * @param {(name: string) => number} layer a texture's layer by name (throws if there's none)
     */
    constructor(name, def, layer) {
        this.name = name;
        const fail = (what) => { throw new Error(`blocks.json: model ${name}: ${what}`); };
        const sixteenths = (v, what) => {
            if (!Array.isArray(v) || v.length !== 3 || v.some(c => !Number.isInteger(c) || c < 0 || c > 16))
                fail(`${what} ${JSON.stringify(v)}: three whole sixteenths, 0..16`);
            return v;
        };
        if (!Array.isArray(def.elements) || def.elements.length === 0)
            fail("no elements");
        this.elements = def.elements.map((e, i) => {
            const from = sixteenths(e.from, `element ${i} from`), to = sixteenths(e.to, `element ${i} to`);
            if (from.some((c, a) => c >= to[a]))
                fail(`element ${i}: from ${JSON.stringify(from)} not below to ${JSON.stringify(to)}`);
            const faces = [];
            for (const [faceName, face] of Object.entries(e.faces ?? {})) {
                if (!(faceName in FACE_NAMES))
                    fail(`element ${i}: no face "${faceName}" (${Object.keys(FACE_NAMES).join(", ")})`);
                if (face.uv !== undefined && (!Array.isArray(face.uv) || face.uv.length !== 4 || face.uv.some(c => !Number.isInteger(c) || c < 0 || c > 16)))
                    fail(`element ${i} face ${faceName}: uv ${JSON.stringify(face.uv)}: [u0, v0, u1, v1] in whole sixteenths, v from the image's top`);
                for (const dir of FACE_NAMES[faceName])
                    faces.push({ dir, texture: layer(face.texture), uv: face.uv ?? null });
            }
            return { from, to, faces };
        });
        this.box = def.box ?? [0, 0, 0, 16, 16, 16];
        if (!Array.isArray(this.box) || this.box.length !== 6)
            fail(`box ${JSON.stringify(def.box)}: [x0, y0, z0, x1, y1, z1]`);
        this.wall = def.wall ?? null;
        if (this.wall !== null)
            sixteenths(this.wall.map(Math.abs), "wall");
        const first = this.elements.find(e => e.faces.length > 0);
        if (first === undefined)
            fail("no faces");
        this.mainTexture = first.faces[0].texture;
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
     * The outline box for a facing, in blocks (0..1 in the cell, cut to it): [x0, y0, z0, x1, y1, z1].
     * @param {number} facing
     */
    boxAt(facing) {
        const o = this.offset(facing);
        return this.box.map((c, i) => Math.min(Math.max(c + o[i % 3], 0), 16) / 16);
    }

    /**
     * Its quads for a facing (see offset), built once.
     * @param {number} facing
     * @returns {ModelQuad[]}
     */
    quads(facing) {
        return this.#quads[facing] ??= this.#build(facing);
    }

    #build(facing) {
        const offset = this.offset(facing), quads = [];
        for (const { from, to, faces } of this.elements) {
            const size = from.map((c, a) => to[a] - c);
            for (const { dir, texture, uv } of faces) {
                const w = MERGE_VECTOR_W[dir], h = MERGE_VECTOR_H[dir];
                const v0 = from.map((c, a) => c + VERTEX_OFFSETS[dir][a] * size[a]);
                const corner = (dw, dh) => v0.map((c, a) => c + (dw * w[a] + dh * h[a]) * size[a]);
                const corners = [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)];
                // the texture: the uv rectangle given (v from the image's top), or the box's part of it as on a whole
                // cube (along W and H, from the side they start)
                const along = (p, e) => { const a = e.findIndex(c => c !== 0); return e[a] > 0 ? p[a] : 16 - p[a]; };
                const texCoords = uv === null
                    ? corners.map(p => [along(p, w), along(p, h)])
                    : [[uv[0], 16 - uv[3]], [uv[2], 16 - uv[3]], [uv[2], 16 - uv[1]], [uv[0], 16 - uv[1]]];
                const moved = corners.map(p => p.map((c, a) => c + offset[a]));
                if (moved.some(p => p.some(c => c < 0 || c > 16)))
                    throw new Error(`blocks.json: model ${this.name}: facing ${facing} takes it out of its cell`);
                quads.push({ dir, texture, corners: moved, uv: texCoords });
            }
        }
        return quads;
    }
}

/**
 * The models of blocks.json by name.
 * @param {object} defs blocks.json's "models"
 * @param {(name: string) => number} layer a texture's layer by name
 * @returns {Map<string, Model>}
 */
export function loadModels(defs, layer) {
    return new Map(Object.entries(defs ?? {}).map(([name, def]) => [name, new Model(name, def, layer)]));
}

export { DIRECTIONS };
