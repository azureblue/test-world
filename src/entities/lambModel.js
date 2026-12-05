import { paintModel } from "./entityTexture.js";
import { woollyPainters } from "./sheepModel.js";

/**
 * The lamb's look (docs/proposals/entities.md, drawing): a sheep's parts, young: a small body on short legs, the head
 * big for it (not a sheep scaled down); painted as a sheep.
 * @type {import("./entityTexture.js").EntityBox[]}
 */
export const LAMB_BOXES = [
    { part: "body", from: [-4, -6, 5], size: [8, 12, 7], uv: [0, 0] },
    // the head: a bush of wool, its top above the body's, the face out of it by 2 (a pixel of wool beside it)
    { part: "headWool", from: [-3, 4, 9], size: [6, 5, 6], uv: [0, 20], pivot: [0, 5, 11], turn: "head" },
    { part: "face", from: [-2, 9, 9.5], size: [4, 2, 5], uv: [24, 20], pivot: [0, 5, 11], turn: "head" },
    { part: "tail", from: [-1, -7, 8], size: [2, 1, 3], uv: [40, 20] },
    // the legs, the back ones narrower (as the sheep's: crossing, their sides never in one plane)
    { part: "leg", from: [-3.5, 2, 0], size: [3, 3, 5], uv: [0, 32], pivot: [-2, 3.5, 5], turn: "leg", phase: 0 },
    { part: "leg", from: [0.5, 2, 0], size: [3, 3, 5], uv: [0, 32], pivot: [2, 3.5, 5], turn: "leg", phase: 1 },
    { part: "leg", from: [-3.25, -5, 0], size: [2.5, 3, 5], uv: [0, 32], pivot: [-2, -3.5, 5], turn: "leg", phase: 1 },
    { part: "leg", from: [0.75, -5, 0], size: [2.5, 3, 5], uv: [0, 32], pivot: [2, -3.5, 5], turn: "leg", phase: 0 }
];

/** @returns {Uint8Array} the lamb's texture (paintModel) */
export function lambTexture() {
    return paintModel(LAMB_BOXES, woollyPainters());
}
