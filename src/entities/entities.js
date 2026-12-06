import { BLOCK_IDS, collisionOctants, isLiquid } from "../blocks.js";
import { CHUNK_SIZE_BIT_LEN, CHUNK_SIZE_MASK, NO_TOP } from "../chunk/chunk.js";
import { Settings } from "../settings.js";
import { EntityGrid, separate } from "./entityGrid.js";
import { Animal } from "./animal.js";
import { KINDS } from "./kinds.js";

const GRASS = BLOCK_IDS.DIRT_GRASS >>> 0;

/** floats per entity in an update (EntityUpdate): id, kind, x, y, z (its feet), yaw, head pitch, state (sheep.js
 * ENTITY_STATES), speed on the ground (blocks per second) */
export const ENTITY_FLOATS = 9;
/** an update (one a tick) carries one group of the entities (by id: id % ENTITY_GROUPS), the groups in turn: each
 * entity in every ENTITY_GROUPS-th update, the messages smaller; a client takes one missing from ENTITY_GONE_AFTER
 * updates in a row as gone (entityView.js) */
export const ENTITY_GROUPS = 2;
export const ENTITY_GONE_AFTER = 2 * ENTITY_GROUPS;

/** a player's box in the grid: it pushes, it isn't pushed (the player is the client's) */
function NOT_PUSHED() {
    return 0;
}

/** how far from its spot a herd's animals spawn (blocks, along x and y) */
const HERD_SPREAD = 3;

/**
 * The look of another kind matching one of this kind's by place (a black cow's calf black, and the calf grown a black
 * cow); its first if it has fewer.
 * @param {import("./kinds.js").AnimalKind} from
 * @param {number} look one of from's looks
 * @param {import("./kinds.js").AnimalKind} to
 */
function matchingLook(from, look, to) {
    return to.looks[from.looks.indexOf(look)] ?? to.looks[0];
}

/**
 * A herd spot (the generator's: gen/herds.js) and how many of its herd are alive (none: it can spawn again).
 * @typedef {{spot: import("../gen/herds.js").HerdSpot, alive: number}} Herd
 */

/**
 * The world worker's entities (docs/proposals/entities.md): the animals, ticked with the world, kept around the load
 * center (up to Settings.entities.count, a herd at a time at the generator's herd spots within spawnRadius, on grass:
 * its kind's grown ones and young ones, one look for the herd; removed beyond despawnRadius); a young one grows up
 * (its kind's growsInto, after its growUp seconds: the same animal, grown); after moving, the ones overlapping (each
 * other, a player) pushed apart. Each can ask who's near (nearest).
 */
export class Entities {
    /** @type {Map<number, Animal>} */
    #all = new Map();
    #nextId = 1;
    #world;
    #skyTops;
    #generator;
    /** chunk column key -> its herds (the generator's spots), for the columns near the center
     * @type {Map<string, Array<Herd>>} */
    #herds = new Map();
    /** entity id -> the herd it came with
     * @type {Map<number, Herd>} */
    #herdOf = new Map();
    /** seconds to the next look at the count */
    #spawnIn = 0;
    #grid = new EntityGrid();
    /** the grid's boxes: the entities, then the players' (kept, their fields set every tick)
     * @type {Array<import("./entityGrid.js").Pushable>} */
    #boxes = [];
    /** @type {Array<import("./entityGrid.js").Pushable>} */
    #playerBoxes = [];

    /**
     * @param {import("../player.js").World & {setBlock: (ix: number, iy: number, iz: number, value: number) => boolean}} world
     * @param {import("../world/skyTops.js").SkyTops} skyTops
     * @param {{herds: (cx: number, cy: number) => Array<import("../gen/herds.js").HerdSpot>}} generator where herds
     * spawn (ChunkGenerator.herds)
     */
    constructor(world, skyTops, generator) {
        this.#world = world;
        this.#skyTops = skyTops;
        this.#generator = generator;
    }

    get size() {
        return this.#all.size;
    }

    /**
     * @param {number} tickTime seconds
     * @param {{x: number, y: number, z: number}} center the load center, in blocks
     * @param {Array<{x: number, y: number, z: number, width: number, height: number}>} players the clients' players'
     * boxes
     */
    tick(tickTime, center, players) {
        const s = Settings.entities;
        this.#spawnIn -= tickTime;
        if (this.#spawnIn <= 0) {
            this.#spawnIn = 1;
            for (const [id, e] of this.#all)
                if (Math.hypot(e.x - center.x, e.y - center.y, e.z - center.z) > s.despawnRadius)
                    this.#remove(id);
            this.#dropFarHerds(center, s.despawnRadius);
            if (this.#all.size < s.count)
                this.#spawnHerd(center, s.spawnRadius);
        }
        for (const e of this.#all.values())
            e.tick(tickTime);
        this.#growUp();
        this.#bump(players, tickTime);
    }

    /**
     * The nearest animal of a kind within reach (blocks, on the ground) of a point, null if none (its x, y, kept: don't
     * change them).
     * @param {string} kind
     * @returns {Animal | null}
     */
    nearest(kind, x, y, reach) {
        let best = null, bestSq = reach * reach;
        for (const e of this.#all.values()) {
            if (e.type.name !== kind)
                continue;
            const dSq = (e.x - x) ** 2 + (e.y - y) ** 2;
            if (dSq <= bestSq) {
                best = e;
                bestSq = dSq;
            }
        }
        return best;
    }

    /** the young old enough grown up: the same animal (its id, place, way it faces, herd), its grown kind */
    #growUp() {
        for (const [id, e] of this.#all) {
            const into = e.type.growsInto;
            if (into === undefined || e.age < e.settings.growUp)
                continue;
            const grown = new Animal(id, KINDS[into], this.#world, e.x, e.y, e.z, matchingLook(e.type, e.kind, KINDS[into]), this);
            grown.yaw = e.yaw;
            this.#all.set(id, grown);
        }
    }

    /**
     * The ones overlapping pushed apart (entityGrid.js separate): each other by who moves into whom; a player's box
     * pushes an animal at most Settings.entities.shoveSpeed (it isn't pushed: the player is the client's, pushed out of
     * the animals there but for a lean, so it's held back to that speed too). Twice: in a pile a push into a third one
     * is mostly undone by the second pass; the first tells each what it ran into (its brain reacts: Animal.bumped).
     */
    #bump(players, tickTime) {
        const boxes = this.#boxes;
        boxes.length = 0;
        for (const e of this.#all.values())
            boxes.push(e);
        for (let i = 0; i < players.length; i++) {
            const box = this.#playerBoxes[i] ??= { x: 0, y: 0, z: 0, width: 0, height: 0, push: NOT_PUSHED, player: true };
            Object.assign(box, players[i]);
            boxes.push(box);
        }
        this.#shove = Settings.entities.shoveSpeed * tickTime;
        this.#grid.rebuild(boxes);
        this.#grid.forEachPair(this.#separateTelling);
        this.#grid.forEachPair(this.#separate);
    }

    /** how far a player's box pushes an animal this tick (blocks) */
    #shove = 0;

    #separate = (a, b) => separate(a, b, a.player || b.player ? this.#shove : Infinity);

    #separateTelling = (a, b) => {
        if (this.#separate(a, b)) {
            a.bumped?.(b);
            b.bumped?.(a);
        }
    };

    #remove(id) {
        this.#all.delete(id);
        const herd = this.#herdOf.get(id);
        if (herd !== undefined) {
            herd.alive--;
            this.#herdOf.delete(id);
        }
    }

    /** the herds of a chunk column (asked of the generator once, kept while near) */
    #herdsIn(cx, cy) {
        const key = `${cx},${cy}`;
        let herds = this.#herds.get(key);
        if (herds === undefined) {
            herds = this.#generator.herds(cx, cy).map(spot => ({ spot, alive: 0 }));
            this.#herds.set(key, herds);
        }
        return herds;
    }

    /** the herds of chunk columns far from the center forgotten, but not while any of a column's herds is alive (asked
     * again, it'd spawn twice) */
    #dropFarHerds(center, radius) {
        const ccx = Math.floor(center.x) >> CHUNK_SIZE_BIT_LEN, ccy = Math.floor(center.y) >> CHUNK_SIZE_BIT_LEN;
        const far = (radius >> CHUNK_SIZE_BIT_LEN) + 2;
        for (const [key, herds] of this.#herds) {
            const [cx, cy] = key.split(",").map(Number);
            if (Math.max(Math.abs(cx - ccx), Math.abs(cy - ccy)) > far && herds.every(h => h.alive === 0))
                this.#herds.delete(key);
        }
    }

    /** a herd at a random spot within radius of the center with none of its herd alive: its size on grass around it */
    #spawnHerd(center, radius) {
        const candidates = [];
        const x0 = Math.floor(center.x - radius) >> CHUNK_SIZE_BIT_LEN, x1 = Math.floor(center.x + radius) >> CHUNK_SIZE_BIT_LEN;
        const y0 = Math.floor(center.y - radius) >> CHUNK_SIZE_BIT_LEN, y1 = Math.floor(center.y + radius) >> CHUNK_SIZE_BIT_LEN;
        for (let cy = y0; cy <= y1; cy++)
            for (let cx = x0; cx <= x1; cx++)
                for (const herd of this.#herdsIn(cx, cy))
                    if (herd.alive === 0 && Math.hypot(herd.spot.x + 0.5 - center.x, herd.spot.y + 0.5 - center.y) <= radius)
                        candidates.push(herd);
        if (candidates.length === 0)
            return;
        const herd = candidates[Math.floor(Math.random() * candidates.length)];
        const { spot } = herd, kind = KINDS[spot.kind], young = kind.young === undefined ? null : KINDS[kind.young];
        // one look for the herd (a cow's colours)
        const look = kind.looks[Math.floor(Math.random() * kind.looks.length)];
        const total = spot.size + (young === null ? 0 : spot.young ?? 0);
        for (let tries = total * 6; tries > 0 && herd.alive < total; tries--) {
            const x = spot.x + Math.floor(Math.random() * (2 * HERD_SPREAD + 1)) - HERD_SPREAD;
            const y = spot.y + Math.floor(Math.random() * (2 * HERD_SPREAD + 1)) - HERD_SPREAD;
            const z = this.#grassAt(x, y, center.z - radius);
            if (z === null)
                continue;
            const id = this.#nextId++, grown = herd.alive < spot.size;
            const animal = grown ? new Animal(id, kind, this.#world, x + 0.5, y + 0.5, z, look, this)
                : new Animal(id, young, this.#world, x + 0.5, y + 0.5, z, matchingLook(kind, look, young), this);
            this.#all.set(id, animal);
            this.#herdOf.set(id, herd);
            herd.alive++;
        }
    }

    /**
     * Where an animal can stand in a block column: on its top, a grass block with room above, loaded (its height:
     * the top's + 1); null if not. One there already doesn't matter (they push apart).
     * @param {number} downTo how far down the column's top is looked for
     */
    #grassAt(x, y, downTo) {
        const tops = this.#skyTops.tops(x >> CHUNK_SIZE_BIT_LEN, y >> CHUNK_SIZE_BIT_LEN, Math.floor(downTo));
        const top = tops[(y & CHUNK_SIZE_MASK) * 32 + (x & CHUNK_SIZE_MASK)];
        const world = this.#world;
        if (top === NO_TOP || !world.isLoaded(x, y, top) || !world.isLoaded(x, y, top + 2) || world.blockAt(x, y, top) !== GRASS)
            return null;
        for (const z of [top + 1, top + 2]) {
            const b = world.blockAt(x, y, z);
            if (collisionOctants(b) !== 0 || isLiquid(b))
                return null;
        }
        return top + 1;
    }

    /**
     * The state of a group of them (ENTITY_GROUPS: the ones with id % ENTITY_GROUPS === group) for the clients:
     * ENTITY_FLOATS each (doubles: positions far from the origin keep their precision).
     * @param {number} [group] none: all of them
     * @returns {Float64Array}
     */
    snapshot(group = -1) {
        let count = 0;
        for (const id of this.#all.keys())
            count += group < 0 || id % ENTITY_GROUPS === group ? 1 : 0;
        const out = new Float64Array(count * ENTITY_FLOATS);
        let o = 0;
        for (const e of this.#all.values()) {
            if (group >= 0 && e.id % ENTITY_GROUPS !== group)
                continue;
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
