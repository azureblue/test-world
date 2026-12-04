/**
 * The sheep's look (docs/proposals/entities.md): boxes in sixteenths of a block, in the sheep's own frame (x to its
 * right, y forward, z up, its feet's middle at 0), each with where it turns (pivot) and its place in the texture (the
 * box unwrapped: entity.vert), and the texture, painted once.
 */

/** the texture's size, texels */
export const SHEEP_TEXTURE_SIZE = 64;

/**
 * A box of a model: from, size in sixteenths (x width, y length, z height), its unwrapped faces' corner in the texture,
 * the point it turns about (sixteenths), which way it turns: "head" (pitched down eating), "leg" (swinging, in phase
 * 0 or 1: diagonal pairs together), or none.
 * @typedef {{from: number[], size: number[], uv: number[], pivot?: number[], turn?: "head" | "leg", phase?: number}} EntityBox
 */

/** @type {EntityBox[]} */
export const SHEEP_BOXES = [
    { from: [-6, -9, 7], size: [12, 18, 11], uv: [0, 0] },
    // the head: in front, its top above the body's
    { from: [-3.5, 7, 13], size: [7, 7, 7], uv: [0, 30], pivot: [0, 8, 15], turn: "head" },
    // the legs: a gap of 2 between the left and the right ones; the back ones a quarter narrower on each side, so a front
    // and a back leg crossing (swinging past each other) never have their sides in one plane (no fight for depth)
    { from: [-5, 3, 0], size: [4, 4, 8], uv: [32, 30], pivot: [-3, 5, 8], turn: "leg", phase: 0 },
    { from: [1, 3, 0], size: [4, 4, 8], uv: [32, 30], pivot: [3, 5, 8], turn: "leg", phase: 1 },
    { from: [-4.75, -7, 0], size: [3.5, 4, 8], uv: [32, 30], pivot: [-3, -5, 8], turn: "leg", phase: 1 },
    { from: [1.25, -7, 0], size: [3.5, 4, 8], uv: [32, 30], pivot: [3, -5, 8], turn: "leg", phase: 0 }
];

/**
 * The unwrapped faces of a box (entity.vert has the same): by face (up, down, right +x, front +y, left -x, back -y)
 * its rectangle's corner and size, in texels from the box's uv.
 * @param {number[]} size W, L, H
 * @returns {number[][]} [u, v, width, height] each
 */
export function boxFaces([w, l, h]) {
    return [[l, 0, w, l], [l + w, 0, w, l], [0, l, l, h], [l, l, w, h], [l + w, l, l, h], [2 * l + w, l, w, h]];
}

/**
 * The sheep's texture: wool (off-white, a little uneven) on the body, the head's top, back and sides; its face in front
 * (beige, dark eyes, a pink nose); the legs beige with wool at the top and dark hooves.
 * @returns {Uint8Array} RGBA, SHEEP_TEXTURE_SIZE², rows from the top
 */
export function sheepTexture() {
    const n = SHEEP_TEXTURE_SIZE, data = new Uint8Array(n * n * 4);
    // a fixed noise per texel
    const noise = (u, v) => {
        let h = Math.imul(u * 374761393 + v * 668265263, 1274126177);
        h ^= h >>> 13;
        return ((Math.imul(h, 1103515245) >>> 16) & 255) / 255;
    };
    const set = (u, v, [r, g, b]) => data.set([r, g, b, 255], (v * n + u) * 4);
    const wool = (u, v) => { const k = 0.88 + 0.12 * noise(u, v); return [236 * k, 232 * k, 222 * k]; };
    const skin = (u, v) => { const k = 0.94 + 0.06 * noise(u, v); return [196 * k, 170 * k, 140 * k]; };
    // each box's faces: what's painted there, by the texel within the face (s, t: 0..1, t from the top)
    const paint = (box, painter) => boxFaces(box.size).forEach(([fu, fv, fw, fh], face) => {
        for (let v = 0; v < fh; v++)
            for (let u = 0; u < fw; u++) {
                const tu = box.uv[0] + fu + u, tv = box.uv[1] + fv + v;
                set(tu, tv, painter(face, (u + 0.5) / fw, (v + 0.5) / fh, tu, tv));
            }
    });
    const [body, head, leg] = [SHEEP_BOXES[0], SHEEP_BOXES[1], SHEEP_BOXES[2]];
    paint(body, (face, s, t, u, v) => wool(u, v));
    paint(head, (face, s, t, u, v) => {
        if (face !== 3)
            return face === 1 || ((face === 2 || face === 4) && t > 0.5) ? skin(u, v) : wool(u, v);
        // the face: eyes at a third of the height, the nose low in the middle, wool on the top row
        if (t < 0.17)
            return wool(u, v);
        if (t > 0.33 && t < 0.5 && (Math.abs(s - 0.25) < 0.09 || Math.abs(s - 0.75) < 0.09))
            return [30, 26, 24];
        if (t > 0.75 && Math.abs(s - 0.5) < 0.17)
            return [214, 150, 150];
        return skin(u, v);
    });
    paint(leg, (face, s, t, u, v) => face === 1 || t > 0.85 ? [70, 58, 48] : face === 0 || t < 0.3 ? wool(u, v) : skin(u, v));
    return data;
}
