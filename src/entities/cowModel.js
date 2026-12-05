import { noise, paintModel } from "./entityTexture.js";

/**
 * The cow's look (docs/proposals/entities.md, drawing): a long body high on long legs, a long head with a muzzle and
 * small horns, a tail hanging down the back; white with patches of a colour (cowTexture: black or brown).
 * @type {import("./entityTexture.js").EntityBox[]}
 */
export const COW_BOXES = [
    { part: "body", from: [-6, -10, 10], size: [12, 20, 10], uv: [0, 0] },
    // the head in front, above the body's top; the muzzle out of its lower half; the horns at its top's sides, sticking
    // up and out (all turn together)
    { part: "head", from: [-4, 9, 14], size: [8, 6, 8], uv: [0, 30], pivot: [0, 10, 18], turn: "head" },
    { part: "muzzle", from: [-3, 15, 14], size: [6, 2, 4], uv: [28, 30], pivot: [0, 10, 18], turn: "head" },
    { part: "horn", from: [-5, 11, 20], size: [1, 1, 3], uv: [44, 30], pivot: [0, 10, 18], turn: "head" },
    { part: "horn", from: [4, 11, 20], size: [1, 1, 3], uv: [44, 30], pivot: [0, 10, 18], turn: "head" },
    { part: "tail", from: [-0.5, -11, 11], size: [1, 1, 8], uv: [48, 30] },
    // the legs, the back ones narrower (as the sheep's: crossing, their sides never in one plane)
    { part: "leg", from: [-5, 5, 0], size: [4, 4, 10], uv: [0, 44], pivot: [-3, 7, 10], turn: "leg", phase: 0 },
    { part: "leg", from: [1, 5, 0], size: [4, 4, 10], uv: [0, 44], pivot: [3, 7, 10], turn: "leg", phase: 1 },
    { part: "leg", from: [-4.75, -9, 0], size: [3.5, 4, 10], uv: [0, 44], pivot: [-3, -7, 10], turn: "leg", phase: 1 },
    { part: "leg", from: [1.25, -9, 0], size: [3.5, 4, 10], uv: [0, 44], pivot: [3, -7, 10], turn: "leg", phase: 0 }
];

/** the patches' colours: black, brown */
export const COW_BLACK = [44, 40, 38];
export const COW_BROWN = [122, 72, 42];

/**
 * The cow's texture: white, patches of a colour (blobs a few texels big, by smooth noise over the texture: a patch
 * may end at a box's edge), dark hooves and the tail's tuft; the head's front white with eyes, the muzzle pink with
 * nostrils, the horns ivory.
 * @param {number[]} colour the patches' (COW_BLACK, COW_BROWN)
 * @returns {Uint8Array} (paintModel)
 */
export function cowTexture(colour) {
    const white = (u, v) => { const k = 0.92 + 0.08 * noise(u, v); return [238 * k, 234 * k, 228 * k]; };
    const tinted = (u, v) => { const k = 0.9 + 0.1 * noise(u, v); return colour.map(c => c * k); };
    // smooth noise: between the corners of a 5 texel grid (its offset: a third of the coat in patches, the body's too)
    const blob = (u, v) => {
        const gu = u / 5, gv = v / 5, iu = Math.floor(gu), iv = Math.floor(gv), fu = gu - iu, fv = gv - iv;
        const n = (a, b) => noise(a + 1277, b + 931);
        const top = n(iu, iv) * (1 - fu) + n(iu + 1, iv) * fu, bottom = n(iu, iv + 1) * (1 - fu) + n(iu + 1, iv + 1) * fu;
        return top * (1 - fv) + bottom * fv;
    };
    const patched = (u, v) => blob(u, v) > 0.62 ? tinted(u, v) : white(u, v);
    const hoof = [52, 44, 40];
    return paintModel(COW_BOXES, {
        body: (face, s, t, u, v) => patched(u, v),
        head(face, s, t, u, v, box) {
            if (face !== 3)
                return patched(u, v);
            // in front, by texel: patches at the sides, white down the middle; the eyes in the third row from the top,
            // at the sides (the muzzle covers the lower half)
            const [w, , h] = box.size, column = Math.floor(s * w), row = Math.floor(t * h);
            if (row === 2 && (column === 1 || column === w - 2))
                return [30, 26, 24];
            return column <= 1 || column >= w - 2 ? tinted(u, v) : white(u, v);
        },
        muzzle(face, s, t, u, v, box) {
            const [w, , h] = box.size, column = Math.floor(s * w), row = Math.floor(t * h);
            if (face === 3 && row === 1 && (column === 1 || column === w - 2))
                return [90, 60, 58];
            const k = 0.94 + 0.06 * noise(u, v);
            return [214 * k, 160 * k, 150 * k];
        },
        horn: (face, s, t, u, v) => face === 0 || t < 0.3 ? [170, 160, 136] : [222, 212, 184],
        tail: (face, s, t, u, v) => t > 0.75 || face === 1 ? hoof : tinted(u, v),
        leg: (face, s, t, u, v) => face === 1 || t > 0.88 ? hoof : patched(u, v)
    });
}
