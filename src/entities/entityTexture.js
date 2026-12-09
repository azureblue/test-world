/**
 * What the animals' models are made of (docs/proposals/entities.md, drawing): boxes in sixteenths of a block, in the
 * animal's own frame (x to its right, y forward, z up, its feet's middle at 0), each with where it turns (pivot) and its
 * place in its texture (the box unwrapped: boxFaces, entity.vert); each look's texture a PNG, ENTITY_TEXTURE_SIZE square
 * (images/entities/<name>.png: ENTITY_LOOKS in kinds.js).
 */

/** a model's texture's size, texels (the textures side by side in one: entityRenderer.js) */
export const ENTITY_TEXTURE_SIZE = 64;

/**
 * A box of a model: what part it is (a name: body, head, leg...), from, size in sixteenths (x width, y length, z height), its
 * unwrapped faces' corner in the texture, the point it turns about (sixteenths), which way it turns: "head" (pitched
 * down grazing), "leg" (swinging, in phase 0 or 1: diagonal pairs together), or none; the size its faces are laid out
 * for in the texture (texSize: whole texels; by default its size rounded up), stretched over the box (a size can be a
 * fraction, a texel can't).
 * @typedef {{part: string, from: number[], size: number[], uv: number[], texSize?: number[], pivot?: number[], turn?: "head" | "leg", phase?: number}} EntityBox
 */

/**
 * A pattern's patches painted (in place): a patch pixel is pure magenta, (v, 0, v) with v > 0 (exactly: no other pixel
 * is), its shade v / 255; it becomes the pigment times its shade, the shade varied by a texel's noise (the same for
 * the texel every time).
 * @param {Uint8ClampedArray | Uint8Array} data RGBA, ENTITY_TEXTURE_SIZE square
 * @param {{pigment: number[], noise: number}} colouring
 */
export function paintPatches(data, { pigment, noise }) {
    for (let i = 0; i < data.length; i += 4) {
        const v = data[i];
        if (v === 0 || data[i + 1] !== 0 || data[i + 2] !== v)
            continue;
        // the texel's noise: its index hashed, -1..1
        let h = Math.imul(i / 4 + 1, 0x9e3779b1);
        h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
        const shade = v / 255 * (1 + noise * (h / 0xffffffff * 2 - 1));
        for (let c = 0; c < 3; c++)
            data[i + c] = Math.min(255, Math.round(pigment[c] * shade));
    }
}

/**
 * The size a box's faces are laid out for in its texture (texels): its texSize, or its size rounded up.
 * @param {EntityBox} box
 * @returns {number[]} W, L, H
 */
export function textureSize(box) {
    return box.texSize ?? box.size.map(Math.ceil);
}

/**
 * The unwrapped faces of a box (entity.vert has the same): by face (up, down, right +x, front +y, left -x, back -y)
 * its rectangle's corner and size, in texels from the box's uv.
 * @param {number[]} size W, L, H
 * @returns {number[][]} [u, v, width, height] each
 */
export function boxFaces([w, l, h]) {
    return [[l, 0, w, l], [l + w, 0, w, l], [0, l, l, h], [l, l, w, h], [l + w, l, l, h], [2 * l + w, l, w, h]];
}
