/**
 * The sheep's look (docs/proposals/entities.md, drawing): its boxes (entityTexture.js); its texture
 * images/entities/sheep.png.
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
