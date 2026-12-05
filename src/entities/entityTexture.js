/**
 * What the animals' models are made of (docs/proposals/entities.md, drawing): boxes in sixteenths of a block, in the
 * animal's own frame (x to its right, y forward, z up, its feet's middle at 0), each with where it turns (pivot) and its
 * place in its texture (the box unwrapped: entity.vert); each model's texture painted once, ENTITY_TEXTURE_SIZE square.
 */

/** a model's texture's size, texels (the textures side by side in one: entityRenderer.js) */
export const ENTITY_TEXTURE_SIZE = 64;

/**
 * A box of a model: what part it is (its painting), from, size in sixteenths (x width, y length, z height), its
 * unwrapped faces' corner in the texture, the point it turns about (sixteenths), which way it turns: "head" (pitched
 * down grazing), "leg" (swinging, in phase 0 or 1: diagonal pairs together), or none.
 * @typedef {{part: string, from: number[], size: number[], uv: number[], pivot?: number[], turn?: "head" | "leg", phase?: number}} EntityBox
 */

/**
 * A texel's colour by its face and place on it: the face (up, down, right +x, front +y, left -x, back -y), s, t (0..1
 * across it, t from the top), the texel (u, v: for noise), the box.
 * @typedef {(face: number, s: number, t: number, u: number, v: number, box: EntityBox) => number[]} Painter
 */

/**
 * The unwrapped faces of a box (entity.vert has the same): by face (up, down, right +x, front +y, left -x, back -y)
 * its rectangle's corner and size, in texels from the box's uv.
 * @param {number[]} size W, L, H
 * @returns {number[][]} [u, v, width, height] each
 */
export function boxFaces([w, l, h]) {
    return [[l, 0, w, l], [l + w, 0, w, l], [0, l, l, h], [l, l, w, h], [l + w, l, l, h], [2 * l + w, l, w, h]];
}

/** a fixed noise per texel, 0..1 */
export function noise(u, v) {
    let h = Math.imul(u * 374761393 + v * 668265263, 1274126177);
    h ^= h >>> 13;
    return ((Math.imul(h, 1103515245) >>> 16) & 255) / 255;
}

/** wool: off-white, a little uneven */
export const wool = (u, v) => { const k = 0.88 + 0.12 * noise(u, v); return [236 * k, 232 * k, 222 * k]; };
/** a sheep's skin: beige */
export const skin = (u, v) => { const k = 0.94 + 0.06 * noise(u, v); return [196 * k, 170 * k, 140 * k]; };

/**
 * A model's texture: each part's boxes painted by its painter (boxes sharing a texture place painted once).
 * @param {EntityBox[]} boxes
 * @param {Record<string, Painter>} painters by part
 * @returns {Uint8Array} RGBA, ENTITY_TEXTURE_SIZE², rows from the top
 */
export function paintModel(boxes, painters) {
    const n = ENTITY_TEXTURE_SIZE, data = new Uint8Array(n * n * 4);
    const painted = new Set();
    for (const box of boxes) {
        const key = box.uv.join();
        if (painted.has(key))
            continue;
        painted.add(key);
        const painter = painters[box.part];
        if (painter === undefined)
            throw new Error(`entity model: no painter for "${box.part}"`);
        boxFaces(box.size).forEach(([fu, fv, fw, fh], face) => {
            for (let v = 0; v < Math.ceil(fh); v++)
                for (let u = 0; u < Math.ceil(fw); u++) {
                    const tu = box.uv[0] + fu + u, tv = box.uv[1] + fv + v;
                    const [r, g, b] = painter(face, (u + 0.5) / fw, (v + 0.5) / fh, tu, tv, box);
                    data.set([r, g, b, 255], (tv * n + tu) * 4);
                }
        });
    }
    return data;
}
