// Run as (the leaves drawn without cutouts, for one):
//
//   scenarios/index.html?name=forest&render.cutoutDistance=0
//
// Settings in the URL apply. The view is fixed (controls.enabled false: the mouse and the movement keys do nothing,
// Tab still shows the stats) and the render distance 8, unless the URL gives them (&controls.enabled=true to fly around;
// passed on here, as the test game's settings would win over the URL's).
import { BLOCK_IDS } from "../src/blocks.js";
import { CHUNK_SIZE, ChunkBlockData, ChunkGenerator } from "../src/chunk/chunk.js";
import { mix32 } from "../src/noise/hash.js";
import { SPECIES, TreeBuilder } from "../src/gen/trees/treeBuilder.js";

/** what it is: in the list of scenarios (index.html) */
export const description = "A benchmark: a dense forest everywhere on flat grass, to compare the frame rate across " +
    "settings (the leaves: render.cutoutLeaves, render.cutoutDistance; world.renderDistance, ...). Trees of the " +
    "broadleaf and conifer species alternate in patches, on a grid 5 blocks apart, each moved a little off it, " +
    "their canopies overlapping. The camera flies above the trees looking over them towards the horizon: many chunks " +
    "of leaves, near and far.";

const url = typeof location === "undefined" ? new URLSearchParams() : new URLSearchParams(location.search);
export const settings = {
    "world.renderDistance": url.has("world.renderDistance") ? Number(url.get("world.renderDistance")) : 8,
    "controls.enabled": url.get("controls.enabled") === "true"
};

/** blocks between the trees' grid points */
const SPACING = 5;
/** how far a tree is moved off its grid point, at most, each way */
const JITTER = 1;
/** the species by patch: PATCH x PATCH grid points each */
const PATCH = 6;
const PATCH_SPECIES = [SPECIES.OAK, SPECIES.BIG_OAK, SPECIES.BIRCH, SPECIES.SPRUCE, SPECIES.PINE, SPECIES.TALL_BIRCH];

/** Flat grass at level 0 (dirt under it), a tree on every grid point. */
class ForestGenerator extends ChunkGenerator {
    #trees = new TreeBuilder();

    /** nothing above the trees' tops */
    get maxHeight() {
        return TreeBuilder.MAX_HEIGHT + 2;
    }

    generateChunk(chunkPos) {
        const chunk = new ChunkBlockData();
        const startX = chunkPos.x * CHUNK_SIZE, startY = chunkPos.y * CHUNK_SIZE, startH = chunkPos.z * CHUNK_SIZE;
        for (let h = Math.max(-3 - startH, 0); h <= Math.min(-startH, CHUNK_SIZE - 1); h++)
            for (let y = 0; y < CHUNK_SIZE; y++)
                for (let x = 0; x < CHUNK_SIZE; x++)
                    chunk.setHXY(h, x, y, h === -startH ? BLOCK_IDS.DIRT_GRASS : BLOCK_IDS.DIRT);
        // the grid points whose trees can reach the chunk
        const reach = TreeBuilder.MAX_RADIUS + JITTER;
        const gx0 = Math.ceil((startX - reach) / SPACING), gx1 = Math.floor((startX + CHUNK_SIZE - 1 + reach) / SPACING);
        const gy0 = Math.ceil((startY - reach) / SPACING), gy1 = Math.floor((startY + CHUNK_SIZE - 1 + reach) / SPACING);
        const baseH = 1 - startH;
        for (let gy = gy0; gy <= gy1; gy++)
            for (let gx = gx0; gx <= gx1; gx++) {
                const hash = mix32(Math.imul(gx, 73856093) ^ Math.imul(gy, 19349663) ^ this.seed);
                const baseX = gx * SPACING + (hash % (2 * JITTER + 1)) - JITTER - startX;
                const baseY = gy * SPACING + ((hash >>> 8) % (2 * JITTER + 1)) - JITTER - startY;
                if (!TreeBuilder.canReachChunk(baseH, baseX, baseY))
                    continue;
                const patch = Math.floor(gx / PATCH) * 7 + Math.floor(gy / PATCH) * 3;
                const species = PATCH_SPECIES[((patch % PATCH_SPECIES.length) + PATCH_SPECIES.length) % PATCH_SPECIES.length];
                this.#trees.generate(chunk, baseH, baseX, baseY, hash, species);
            }
        return chunk;
    }
}

export async function world(seed) {
    return new ForestGenerator(seed);
}

/** @param {import("./testGame.js").TestGame} game */
export async function run(game) {
    game.fly();
    game.setPosition(0, 0, 24);
    game.lookAt(60, 60, 8);
}
