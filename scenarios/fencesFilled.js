import { SceneGenerator } from "../src/gen/sceneGenerator.js";

/** what it is: in the list of scenarios (index.html) */
export const description = "A whole chunk filled with fences (chunk 0, 0, 0): the model mesher's worst case (break " +
    "one: the quick mesh's time in the stats).";

export async function world(seed) {
    return new SceneGenerator()
        // chunk 0, 0, 0 all fences
        .fill(0, 0, 0, 31, 31, 31, "FENCE");
}

/** @param {import("./testGame.js").TestGame} game */
export async function run(game) {
    game.fly();
    game.setPosition(-6, 16, 0);
    game.lookAt(0, 16, 1.5);
}
