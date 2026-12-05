import { SceneGenerator } from "../src/gen/sceneGenerator.js";

/** what it is: in the list of scenarios (index.html) */
export const description = "Sheep and their lambs in confined space";

export const settings = { "world.renderDistance": 3, "entities.count": 10 };

/** the scene, built in the world worker */
export async function world(seed) {
    return (await SceneGenerator.over("flat", seed))
        // the pen: a ring of fence
        .fillBorder(-5, -5, 1, 5, 5, 1, "FENCE")
        .herd(0, 0, 15, "sheep", 5)
        
        // .fillBorder(-20, -20, 1, 20, 20, 1, "ROCK");

}

/** @param {import("./testGame.js").TestGame} game */
export async function run(game) {
    game.walk();
    game.setPosition(5, 5, 1);
    game.lookAt(0, 4, 1);
}
