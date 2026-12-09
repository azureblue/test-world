/**
 * The sheep's look (docs/proposals/entities.md, drawing): its boxes (entityTexture.js); its texture
 * images/entities/sheep.png.
 * @typedef {import("./entityTexture.js").EntityBox} EntityBox
 */

/** @type {EntityBox[]} */
export const SHEEP_BOXES = [
    { part: "body", from: [-6, -9, 7], size: [12, 18, 11], uv: [0, 0] },
    // the head: a bush of wool in front, its top above the body's, and the face sticking out of it by 1 (narrower by a
    // pixel each side, lower: wool beside it and above it); both turn together
    { part: "headWool", from: [-3.75, 5.5, 13], size: [7.5, 7.5, 7.5], uv: [0, 30], pivot: [0, 2.25, 11], turn: "head" },
    { part: "face", from: [-3, 13, 13.5], size: [6, 1, 6], uv: [0, 0], pivot: [0, 2.25, 11], turn: "head" },
    // a short tail of wool at the back, under the body's top
    { part: "tail", from: [-1.5, -11, 11], size: [3, 2, 5], uv: [42, 0] },
    // the legs, each its own place in the texture (side by side in its bottom row): a gap of 2 between the left and the right ones; the back ones a
    // quarter narrower on each side, so a front and a back leg crossing (swinging past each other) never have their
    // sides in one plane (no fight for depth)
    { part: "front left leg", from: [-5, 3, 0], size: [4, 4, 9], uv: [0, 51], pivot: [-3, 5, 8], turn: "leg", phase: 0 },
    { part: "front right leg", from: [1, 3, 0], size: [4, 4, 9], uv: [16, 51], pivot: [3, 5, 8], turn: "leg", phase: 1 },
    { part: "back left leg", from: [-4.75, -7, 0], size: [3.5, 4, 9], uv: [32, 51], pivot: [-3, -5, 8], turn: "leg", phase: 1 },
    { part: "back right leg", from: [1.25, -7, 0], size: [3.5, 4, 9], uv: [48, 51], pivot: [3, -5, 8], turn: "leg", phase: 0 }
];
