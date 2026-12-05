import { SceneGenerator } from "../src/gen/sceneGenerator.js";

/** what it is: in the list of scenarios (index.html) */
export const description = "Every tree species (TreeBuilder) on flat grass: each column along x one species, each " +
    "row along y another seed of it (see TreeGalleryGenerator).";

export const settings = { "world.renderDistance": 5 };

export async function world(seed) {
    return SceneGenerator.over("trees", seed);
}

/** @param {import("./testGame.js").TestGame} game */
export async function run(game) {
    game.fly();
    game.setPosition(-10, -12, 10);
    game.lookAt(30, 30, 5);
}
