import { paintModel, skin, wool } from "./entityTexture.js";

/**
 * The sheep's look (docs/proposals/entities.md, drawing): its boxes (entityTexture.js) and its texture, painted once.
 * @typedef {import("./entityTexture.js").EntityBox} EntityBox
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
 * A woolly animal's painters (a sheep's, a lamb's) by part: wool on the body, the head's bush and the tail; the face
 * beige (wool on its top, eyes dark and white and a pink nose in front, by texel: any face's size); the legs beige with
 * wool at the top and dark hooves.
 * @returns {Record<string, import("./entityTexture.js").Painter>}
 */
export function woollyPainters() {
    const woolly = (face, s, t, u, v) => wool(u, v);
    return {
        body: woolly, headWool: woolly, tail: woolly,
        face(face, s, t, u, v, box) {
            const [faceWidth, , faceHeight] = box.size;
            // wool on top, as a fringe of the bush
            if (face === 0)
                return wool(u, v);
            if (face !== 3)
                return skin(u, v);
            // in front, by texel (column from the left, row from the top): a row of wool on top; the eyes in the third
            // row, at the sides, dark outside and white towards the middle; the nose low in the middle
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
        },
        leg: (face, s, t, u, v) => face === 1 || t > 0.85 ? [70, 58, 48] : face === 0 || t < 0.3 ? wool(u, v) : skin(u, v)
    };
}

/** @returns {Uint8Array} the sheep's texture (paintModel) */
export function sheepTexture() {
    return paintModel(SHEEP_BOXES, woollyPainters());
}
