/**
 * The calf's look (docs/proposals/entities.md, drawing): a cow's parts, young: a small body high on long legs, the head
 * big for it, no horns (not a cow scaled down); its textures images/entities/calf_black.png, calf_brown.png (its herd's
 * colours).
 * @type {import("./entityTexture.js").EntityBox[]}
 */
export const CALF_BOXES = [
    { part: "body", from: [-4, -7, 7], size: [8, 14, 7], uv: [0, 0] },
    // the head in front, its top above the body's; the muzzle out of its lower half (both turn together)
    { part: "head", from: [-3, 6, 10], size: [6, 5, 6], uv: [0, 22], pivot: [0, 5, 12], turn: "head" },
    { part: "muzzle", from: [-2, 11, 10], size: [4, 2, 3], uv: [24, 22], pivot: [0, 5, 12], turn: "head" },
    { part: "tail", from: [-0.5, -8, 8], size: [1, 1, 5], uv: [40, 22] },
    // the legs, the back ones narrower (as the cow's: crossing, their sides never in one plane)
    { part: "leg", from: [-3.5, 3, 0], size: [3, 3, 9], uv: [0, 34], pivot: [-2, 4.5, 7], turn: "leg", phase: 0 },
    { part: "leg", from: [0.5, 3, 0], size: [3, 3, 9], uv: [0, 34], pivot: [2, 4.5, 7], turn: "leg", phase: 1 },
    { part: "leg", from: [-3.25, -6, 0], size: [2.5, 3, 9], uv: [0, 34], pivot: [-2, -4.5, 7], turn: "leg", phase: 1 },
    { part: "leg", from: [0.75, -6, 0], size: [2.5, 3, 9], uv: [0, 34], pivot: [2, -4.5, 7], turn: "leg", phase: 0 }
];
