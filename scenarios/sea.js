import { BLOCK_IDS, flooded } from "../src/blocks.js";
import { SceneGenerator } from "../src/gen/sceneGenerator.js";

/** what it is: in the list of scenarios (index.html) */
export const description = "Water depth: a sea whose floor slopes from the shore (x 0) down to 24 blocks deep (x 48 " +
    "and on), a rock overhang over the shallows, a rock pillar out in the deep. The light under water dims with " +
    "depth (Settings.light.water); seen from above flying over the shore towards the deep.";

export const settings = { "world.renderDistance": 4 };

export async function world(seed) {
    const scene = new SceneGenerator();
    // the land: sand to z 0 for x < 0
    scene.fill(-40, -60, -30, -1, 60, 0, "SAND");
    // the sea floor: half a block down per block out, then flat at -24
    for (let x = 0; x < 100; x++) {
        const floor = -Math.min(24, Math.floor(x / 2) + 1);
        scene.fill(x, -60, -30, x, 60, floor, "SAND");
        scene.fill(x, -60, floor + 1, x, 60, -1, flooded(BLOCK_IDS.EMPTY, 8));
        scene.fill(x, -60, 0, x, 60, 0, flooded(BLOCK_IDS.EMPTY, 7));
    }
    // an overhang over the shallows, a pillar out in the deep
    scene.fill(0, -10, 1, 8, 10, 2, "ROCK");
    scene.fill(60, 0, -24, 62, 2, 3, "ROCK");
    return scene;
}

/** @param {import("./testGame.js").TestGame} game */
export async function run(game) {
    game.fly();
    game.setPosition(-8, -20, 10);
    game.lookAt(40, 10, -10);
}
