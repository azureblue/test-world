/**
 * The cow's look (docs/proposals/entities.md, drawing): a long body high on long legs, a long head with a muzzle and
 * small horns, a tail hanging down the back; white with patches of a colour: its patterns images/entities/cow_<n>.png
 * (the patches magenta, painted in each colouring: kinds.js COLOURINGS).
 * @type {import("./entityTexture.js").EntityBox[]}
 */
export const COW_BOXES = [
    { part: "body", from: [-6, -10, 10], size: [12, 20, 10], uv: [0, 0] },
    // the head in front, above the body's top; the muzzle out of its lower half; the horns at its top's sides, sticking
    // up and out (all turn together)
    { part: "head", from: [-4, 9, 14], size: [8, 7, 8], uv: [0, 30], pivot: [0, 5.75, 15.25], turn: "head" },
    { part: "muzzle", from: [-3, 16, 14], size: [6, 2, 4], uv: [28, 30], pivot: [0, 5.75, 15.25], turn: "head" },
    { part: "horn", from: [-5, 11, 20], size: [1, 1, 3], uv: [44, 30], pivot: [0, 5.75, 15.25], turn: "head" },
    { part: "horn", from: [4, 11, 20], size: [1, 1, 3], uv: [44, 30], pivot: [0, 5.75, 15.25], turn: "head" },
    { part: "tail", from: [-0.5, -11, 11], size: [1, 1, 8], uv: [48, 30] },
    // the legs, each its own place in the texture (side by side in its bottom row), the back ones narrower (as the sheep's: crossing, their sides never
    // in one plane)
    { part: "front left leg", from: [-5, 5, 0], size: [4, 4, 12], uv: [0, 48], pivot: [-3, 7, 10], turn: "leg", phase: 0 },
    { part: "front right leg", from: [1, 5, 0], size: [4, 4, 12], uv: [16, 48], pivot: [3, 7, 10], turn: "leg", phase: 1 },
    { part: "back left leg", from: [-4.75, -9, 0], size: [3.5, 4, 12], uv: [32, 48], pivot: [-3, -7, 10], turn: "leg", phase: 1 },
    { part: "back right leg", from: [1.25, -9, 0], size: [3.5, 4, 12], uv: [48, 48], pivot: [3, -7, 10], turn: "leg", phase: 0 }
];
