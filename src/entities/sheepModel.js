/**
 * The sheep's look (docs/proposals/entities.md): boxes in sixteenths of a block, in the sheep's own frame (x to its
 * right, y forward, z up, its feet's middle at 0), each with where it turns (pivot) and its place in the texture (the
 * box unwrapped: entity.vert), and the texture, painted once.
 */

/** the texture's size, texels */
export const SHEEP_TEXTURE_SIZE = 64;

/**
 * A box of a model: what part it is (its painting), from, size in sixteenths (x width, y length, z height), its
 * unwrapped faces' corner in the texture, the point it turns about (sixteenths), which way it turns: "head" (pitched
 * down eating), "leg" (swinging, in phase 0 or 1: diagonal pairs together), or none.
 * @typedef {{part: string, from: number[], size: number[], uv: number[], pivot?: number[], turn?: "head" | "leg", phase?: number}} EntityBox
 */

/** @type {EntityBox[]} */
export const SHEEP_BOXES = [
    { part: "body", from: [-6, -9, 7], size: [12, 18, 11], uv: [0, 0] },
    // the head: a bush of wool in front, its top above the body's, and the face sticking out of it by 2 (narrower by a
    // pixel each side, lower: wool beside it and above it); both turn together
    { part: "headWool", from: [-4, 6, 13], size: [8, 6, 8], uv: [0, 30], pivot: [0, 8, 15], turn: "head" },
    { part: "face", from: [-3, 12, 13.5], size: [6, 2, 6], uv: [0, 46], pivot: [0, 8, 15], turn: "head" },
    // a short tail of wool at the back, under the body's top
    { part: "tail", from: [-1.5, -11, 11], size: [3, 2, 5], uv: [20, 46] },
    // the legs: a gap of 2 between the left and the right ones; the back ones a quarter narrower on each side, so a front
    // and a back leg crossing (swinging past each other) never have their sides in one plane (no fight for depth)
    { part: "leg", from: [-5, 3, 0], size: [4, 4, 8], uv: [32, 30], pivot: [-3, 5, 8], turn: "leg", phase: 0 },
    { part: "leg", from: [1, 3, 0], size: [4, 4, 8], uv: [32, 30], pivot: [3, 5, 8], turn: "leg", phase: 1 },
    { part: "leg", from: [-4.75, -7, 0], size: [3.5, 4, 8], uv: [32, 30], pivot: [-3, -5, 8], turn: "leg", phase: 1 },
    { part: "leg", from: [1.25, -7, 0], size: [3.5, 4, 8], uv: [32, 30], pivot: [3, -5, 8], turn: "leg", phase: 0 }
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
 * The sheep's texture: wool (off-white, a little uneven) on the body, the head's bush and the tail; the face beige
 * (wool on its top, eyes dark and white and a pink nose in front); the legs beige with wool at the top and dark hooves.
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
    const part = (name) => SHEEP_BOXES.find(b => b.part === name);
    for (const name of ["body", "headWool", "tail"])
        paint(part(name), (face, s, t, u, v) => wool(u, v));
    const faceBox = part("face"), [faceWidth, , faceHeight] = faceBox.size;
    paint(faceBox, (face, s, t, u, v) => {
        // wool on top, as a fringe of the bush
        if (face === 0)
            return wool(u, v);
        if (face !== 3)
            return skin(u, v);
        // in front, by texel (column from the left, row from the top): a row of wool on top; the eyes in the third row,
        // at the sides, dark outside and white towards the middle; the nose low in the middle
        const column = Math.floor(s * faceWidth), row = Math.floor(t * faceHeight);
        if (row === 0)
            return wool(u, v);
        if (row === 2 && (column === 0 || column === faceWidth - 1))
            return [30, 26, 24];
        if (row === 2 && (column === 1 || column === faceWidth - 2))
            return [236, 234, 228];
        if (row >= faceHeight - 2 && Math.abs(column - (faceWidth - 1) / 2) <= 1)
            return [214, 150, 150];
        return skin(u, v);
    });
    paint(part("leg"), (face, s, t, u, v) => face === 1 || t > 0.85 ? [70, 58, 48] : face === 0 || t < 0.3 ? wool(u, v) : skin(u, v));
    return data;
}
