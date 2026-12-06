import { SceneGenerator } from "../src/gen/sceneGenerator.js";

/** what it is: in the list of scenarios (index.html) */
export const description = "Sheep with their lambs on flat grass, their herds where the scene puts them: one in the open, " +
    "one in a fenced pen, one on a platform a block high next to one two high (they take the step down by chance, " +
    "never the drop); a herd of cows; a trench a block wide with a dead end and a wall, to get cornered by. Walk into " +
    "them: they're pushed away, slide along each other.";

export const settings = { "world.renderDistance": 3, "entities.count": 25 };

/** the scene, built in the world worker */
export async function world(seed) {
    return (await SceneGenerator.over("flat", seed))
        // the pen: a ring of fence
        .fill(8, -6, 1, 16, -6, 1, "FENCE")
        .fill(8, 2, 1, 16, 2, 1, "FENCE")
        .fill(8, -6, 1, 8, 2, 1, "FENCE")
        .fill(16, -6, 1, 16, 2, 1, "FENCE")
        // a platform a block high, next to one two high
        .fill(-14, 4, 1, -6, 10, 1, "DIRT_GRASS")
        .fill(-14, 11, 1, -6, 16, 1, "DIRT")
        .fill(-14, 11, 2, -6, 16, 2, "DIRT_GRASS")
        // a trench a block wide and deep, closed at x -14
        .fill(-14, -8, 0, -4, -8, 0, "EMPTY")
        // a wall
        .fill(-4, 20, 1, 4, 20, 2, "ROCK")
        .herd(0, 10, 4, "sheep", 2)
        .herd(12, -2, 5, "sheep", 2)
        // cows in the open
        .herd(14, 14, 4, "cow", 2)
        .herd(-10, 7, 3, "sheep", 1)
        // .fillBorder(-20, -20, 1, 20, 20, 1, "ROCK");

}

/** @param {import("./testGame.js").TestGame} game */
export async function run(game) {
    game.walk();
    game.setPosition(0, -12, 1);
    game.lookAt(0, 4, 1);
}
