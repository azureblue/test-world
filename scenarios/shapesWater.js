import { BLOCK_IDS, flooded, SHAPES, withShape } from "../src/blocks.js";
import { SceneGenerator } from "../src/gen/sceneGenerator.js";

/** what it is: in the list of scenarios (index.html) */
export const description = "Shaped pieces in a pool, the water around and in them drawn on the octant grid: a row at " +
    "the surface (waterlogged), a row under it (waterlogged, under water), a row put in dry at the surface (the " +
    "water flow fills them through their open faces). From the left: a slab, a top slab, a vertical slab, stairs, an " +
    "outer and an inner corner, a lower and an upper octant.";

export const settings = { "world.renderDistance": 3 };

const PIECES = [SHAPES.SLAB_BOTTOM, SHAPES.SLAB_TOP, SHAPES.SLAB_X0, SHAPES.STAIRS_X1, SHAPES.STAIRS_X1_OUTER_Y0,
    SHAPES.STAIRS_X1_INNER_Y0, 0b0000_0001, 0b1000_0000];
const piece = (octants) => withShape(BLOCK_IDS.PLANKS_SLAB, octants);

/** the scene, built in the world worker */
export async function world(seed) {
    // the pool: x 0..16, y 0..6, 3 deep (z -2..0), full water under the surface's (7/8)
    const scene = (await SceneGenerator.over("flat", seed))
        .fill(0, 0, -2, 16, 6, -1, flooded(BLOCK_IDS.EMPTY, 8)).fill(0, 0, 0, 16, 6, 0, flooded(BLOCK_IDS.EMPTY, 7));
    for (const [i, octants] of PIECES.entries()) {
        const x = 1 + i * 2;
        scene.set(x, 1, 0, flooded(piece(octants), 8))
            .set(x, 3, -1, flooded(piece(octants), 8));
    }
    return scene;
}

/** @param {import("./testGame.js").TestGame} game */
export async function run(game) {
    game.walk();
    game.setPosition(8, -4, 1);
    game.lookAt(8, 3, 0);
    // the dry row put in once loaded, like the player's (generated water stays still: only a change wakes the flow)
    await game.ready();
    for (const [i, octants] of PIECES.entries())
        game.set(1 + i * 2, 5, 0, piece(octants));
}
