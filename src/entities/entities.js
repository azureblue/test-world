import { BLOCK_IDS, collisionOctants, isLiquid } from "../blocks.js";
import { CHUNK_SIZE_BIT_LEN, CHUNK_SIZE_MASK, NO_TOP } from "../chunk/chunk.js";
import { Settings } from "../settings.js";
import { Sheep } from "./sheep.js";

const GRASS = BLOCK_IDS.DIRT_GRASS >>> 0;

/** floats per entity in an update (EntityUpdate): id, kind, x, y, z (its feet), yaw, head pitch, state (sheep.js
 * ENTITY_STATES), speed on the ground (blocks per second) */
export const ENTITY_FLOATS = 9;

/**
 * The world worker's entities (docs/proposals/entities.md): ticked with the world, kept around the load center (the
 * sheep: Settings.entities.sheep.count within spawnRadius, put on a grass block; removed beyond despawnRadius).
 */
export class Entities {
    /** @type {Map<number, Sheep>} */
    #all = new Map();
    #nextId = 1;
    #world;
    #skyTops;
    /** seconds to the next look at the count */
    #spawnIn = 0;

    /**
     * @param {import("../player.js").World & {setBlock: (ix: number, iy: number, iz: number, value: number) => boolean}} world
     * @param {import("../world/skyTops.js").SkyTops} skyTops
     */
    constructor(world, skyTops) {
        this.#world = world;
        this.#skyTops = skyTops;
    }

    get size() {
        return this.#all.size;
    }

    /**
     * @param {number} tickTime seconds
     * @param {{x: number, y: number, z: number}} center the load center, in blocks
     */
    tick(tickTime, center) {
        const s = Settings.entities.sheep;
        this.#spawnIn -= tickTime;
        if (this.#spawnIn <= 0) {
            this.#spawnIn = 1;
            for (const [id, e] of this.#all)
                if (Math.hypot(e.x - center.x, e.y - center.y, e.z - center.z) > s.despawnRadius)
                    this.#all.delete(id);
            if (this.#all.size < s.count)
                this.#trySpawn(center, s.spawnRadius);
        }
        for (const e of this.#all.values())
            e.tick(tickTime);
    }

    /** a sheep on a grass block with room above, in a random column near the center (one try) */
    #trySpawn(center, radius) {
        const x = Math.floor(center.x + (Math.random() * 2 - 1) * radius), y = Math.floor(center.y + (Math.random() * 2 - 1) * radius);
        const tops = this.#skyTops.tops(x >> CHUNK_SIZE_BIT_LEN, y >> CHUNK_SIZE_BIT_LEN, Math.floor(center.z - radius));
        const top = tops[(y & CHUNK_SIZE_MASK) * 32 + (x & CHUNK_SIZE_MASK)];
        const world = this.#world;
        if (top === NO_TOP || !world.isLoaded(x, y, top) || !world.isLoaded(x, y, top + 2) || world.blockAt(x, y, top) !== GRASS)
            return;
        for (const z of [top + 1, top + 2]) {
            const b = world.blockAt(x, y, z);
            if (collisionOctants(b) !== 0 || isLiquid(b))
                return;
        }
        const id = this.#nextId++;
        this.#all.set(id, new Sheep(id, world, x + 0.5, y + 0.5, top + 1));
    }

    /**
     * Their state for the clients: ENTITY_FLOATS each (doubles: positions far from the origin keep their precision).
     * @returns {Float64Array}
     */
    snapshot() {
        const out = new Float64Array(this.#all.size * ENTITY_FLOATS);
        let o = 0;
        for (const e of this.#all.values()) {
            out[o++] = e.id;
            out[o++] = e.kind;
            out[o++] = e.x;
            out[o++] = e.y;
            out[o++] = e.z;
            out[o++] = e.yaw;
            out[o++] = e.headPitch;
            out[o++] = e.state;
            out[o++] = e.speed;
        }
        return out;
    }
}
