import { BLOCK_IDS, blockProperty, getBlockById, isSolid, withProperty } from "../blocks.js";
import { CHUNK_SIZE_BIT_LEN, CHUNK_SIZE_MASK, NO_TOP } from "../chunk/chunk.js";

const DIRT = BLOCK_IDS.DIRT >>> 0, GRASS = BLOCK_IDS.DIRT_GRASS >>> 0, DIRT_KIND = getBlockById(DIRT);

/**
 * Slow changes at the surface (docs/proposals/entities.md): each tick the top of a few random block columns around the
 * load center (the sky top: the highest cell the sky light doesn't pass, SkyTops) is looked at. Dirt seeing the sky
 * becomes grass next to grass (within 1 block sideways, 3 down, 1 up); grass under a solid block becomes dirt. Dirt
 * resting (its "rest" property: a sheep has just eaten its grass) rests one step less instead: it grows grass only
 * after a few looks (with a look at a column every ~20 s on average, about a minute or more, never at once).
 */
export class RandomTicks {
    #world;
    #skyTops;
    #settings;

    /**
     * @param {{blockAt: (ix: number, iy: number, iz: number) => number, isLoaded: (ix: number, iy: number, iz: number) => boolean,
     *   setBlock: (ix: number, iy: number, iz: number, value: number) => boolean}} world
     * @param {import("./skyTops.js").SkyTops} skyTops
     * @param {{radius: number, columnsPerTick: number}} settings Settings.world.randomTicks
     */
    constructor(world, skyTops, settings) {
        this.#world = world;
        this.#skyTops = skyTops;
        this.#settings = settings;
    }

    /**
     * @param {{x: number, y: number, z: number}} center the load center, in blocks
     * @param {() => number} [random] 0..1
     */
    tick(center, random = Math.random) {
        const { radius, columnsPerTick } = this.#settings, world = this.#world;
        for (let n = 0; n < columnsPerTick; n++) {
            const x = Math.floor(center.x + (random() * 2 - 1) * radius), y = Math.floor(center.y + (random() * 2 - 1) * radius);
            const tops = this.#skyTops.tops(x >> CHUNK_SIZE_BIT_LEN, y >> CHUNK_SIZE_BIT_LEN, Math.floor(center.z - radius));
            const top = tops[(y & CHUNK_SIZE_MASK) * 32 + (x & CHUNK_SIZE_MASK)];
            if (top === NO_TOP || !world.isLoaded(x, y, top) || !world.isLoaded(x, y, top - 1))
                continue;
            const block = world.blockAt(x, y, top);
            if (getBlockById(block) === DIRT_KIND) {
                const rest = blockProperty(block, "rest");
                if (rest > 0)
                    world.setBlock(x, y, top, withProperty(block, "rest", rest - 1));
                else if (this.#grassNear(x, y, top))
                    world.setBlock(x, y, top, GRASS);
            } else if (isSolid(block) && world.blockAt(x, y, top - 1) === GRASS) {
                world.setBlock(x, y, top - 1, DIRT);
            }
        }
    }

    /** whether a grass block is within 1 block sideways, 3 down, 1 up of the cell */
    #grassNear(x, y, z) {
        const world = this.#world;
        for (let dz = -3; dz <= 1; dz++)
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++)
                    if ((dx !== 0 || dy !== 0) && world.blockAt(x + dx, y + dy, z + dz) === GRASS)
                        return true;
        return false;
    }
}
