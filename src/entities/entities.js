import { BLOCK_IDS, collisionOctants, isLiquid } from "../blocks.js";
import { CHUNK_SIZE_BIT_LEN, CHUNK_SIZE_MASK, NO_TOP } from "../chunk/chunk.js";
import { Settings } from "../settings.js";
import { EntityGrid, separate } from "./entityGrid.js";
import { Animal } from "./animal.js";
import { ENTITY_LOOKS, KINDS, LOOK_RENAMES } from "./kinds.js";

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

/** how far from its spot a herd's animals appear (blocks, along x and y) */
const HERD_SPREAD = 3;
/** a herd appears only where it can walk about: this many cells reachable from its spot (stepping a block up or down at
 * most), looked for within HERD_ROOM_RADIUS blocks of it; else the spot's tried again HERD_RETRY housekeeping rounds
 * (seconds) later (a ledge, a pit, a cliff top: not a herd stuck there) */
const HERD_ROOM = 40;
const HERD_ROOM_RADIUS = 8;
const HERD_RETRY = 30;

/**
 * A look of a kind with another look's colouring, its pattern at random (a black cow's calf black, and the calf grown a
 * black cow; a herd's animals one colouring); its first if it has none of it.
 * @param {import("./kinds.js").AnimalKind} kind
 * @param {number} look any kind's look (ENTITY_LOOKS index)
 */
function lookLike(kind, look) {
    const colouring = ENTITY_LOOKS[look].colouring, like = kind.looks.filter(l => ENTITY_LOOKS[l].colouring === colouring);
    return like.length === 0 ? kind.looks[0] : like[Math.floor(Math.random() * like.length)];
}

/** a chunk column's key (Entities' frozen ones, herds): its coordinates in one number */
function columnKey(cx, cy) {
    return (cx + 0x8000) * 0x10000 + (cy + 0x8000);
}

/** a chunk column by its key (columnKey) */
function columnOf(key) {
    return { cx: Math.floor(key / 0x10000) - 0x8000, cy: key % 0x10000 - 0x8000 };
}

/** the version of the saved animals' records (Entities.save); one saved by a newer version is left out */
const ANIMALS_VERSION = 1;

/**
 * A chunk column's saved animals (save/worldStore.js "animals"): the herd spots used (indices in the generator's spots
 * of the column), the animals in it (kind and look by name: the kind, the look's name; feet, yaw, age).
 * @typedef {{version: number, herds: number[], animals: Array<{kind: string, look: string, x: number, y: number,
 *     z: number, yaw: number, age: number}>}} AnimalsRecord
 */

/**
 * A herd spot (the generator's: gen/herds.js) and whether it's been used (its herd appeared: once, then they're animals
 * like any, wherever they go; docs/proposals/saving-animals.md), the round it may be tried again (too little room
 * round it: HERD_ROOM).
 * @typedef {{spot: import("../gen/herds.js").HerdSpot, used: boolean, retryAt?: number}} Herd
 */

/**
 * The world worker's entities (docs/proposals/entities.md): the animals, ticked with the world in the chunk columns
 * near the load center (simulated: within Settings.entities.simulationDistance chunks, at most the render distance),
 * frozen beyond (docs/proposals/saving-animals.md: taken out, kept by the column they're in, standing still, idle; put
 * back when it's simulated again and their ground loaded); none walks out of the simulated columns. A herd at a time
 * at the generator's herd spots within appearRadius, on grass, while fewer than Settings.entities.count are simulated:
 * its kind's grown ones and young ones, one colouring for the herd. A young one grows up (its kind's growsInto, after its
 * growUp seconds simulated: the same animal, grown); after moving, the ones overlapping (each other, a player) pushed
 * apart. Each can ask who's near (nearest: the simulated ones).
 */
export class Entities {
    /** the simulated ones by id
     * @type {Map<number, Animal>} */
    #all = new Map();
    /** the frozen ones by the chunk column they're in (its key: columnKey)
     * @type {Map<number, Array<Animal>>} */
    #frozen = new Map();
    /** the simulated columns: within #reach chunks of this one (Chebyshev) */
    #centerCx = 0;
    #centerCy = 0;
    #reach = -1;
    #nextId = 1;
    #world;
    #skyTops;
    #generator;
    /** chunk column key (columnKey) -> its herds (the generator's spots), for the columns asked about
     * @type {Map<number, Array<Herd>>} */
    #herds = new Map();
    /** the saved used herd spots (load: their indices) of the columns not asked about yet (then in #herds)
     * @type {Map<number, number[]>} */
    #usedSaved = new Map();
    /** the columns with a saved record (load, save): one left with no animals and no used spots is deleted */
    #savedColumns = new Set();
    /** seconds to the next look at the count */
    #appearIn = 0;
    /** seconds (housekeeping rounds, one a second) to the next chance of a herd reappearing */
    #reappearIn = 0;
    /** the housekeeping rounds so far (a spot without room retried later: Herd.retryAt) */
    #rounds = 0;
    #grid = new EntityGrid();
    /** the grid's boxes: the entities, then the players' (kept, their fields set every tick)
     * @type {Array<import("./entityGrid.js").Pushable>} */
    #boxes = [];
    /** @type {Array<import("./entityGrid.js").Pushable>} */
    #playerBoxes = [];
    /** the ones a snapshot sends (kept)
     * @type {Array<Animal>} */
    #sent = [];

    /**
     * @param {import("../player.js").World & {setBlock: (ix: number, iy: number, iz: number, value: number) => boolean}} world
     * @param {import("../world/skyTops.js").SkyTops} skyTops
     * @param {{herds: (cx: number, cy: number) => Array<import("../gen/herds.js").HerdSpot>}} generator where herds
     * appear (ChunkGenerator.herds)
     */
    constructor(world, skyTops, generator) {
        this.#world = world;
        this.#skyTops = skyTops;
        this.#generator = generator;
    }

    /** the simulated ones */
    get size() {
        return this.#all.size;
    }

    /** the frozen ones */
    get frozenCount() {
        let n = 0;
        for (const animals of this.#frozen.values())
            n += animals.length;
        return n;
    }

    /** whether the chunk column of a block column is simulated (its animals ticked; one can walk into it) */
    simulated(x, y) {
        return Math.max(Math.abs((x >> CHUNK_SIZE_BIT_LEN) - this.#centerCx), Math.abs((y >> CHUNK_SIZE_BIT_LEN) - this.#centerCy)) <= this.#reach;
    }

    /**
     * @param {number} tickTime seconds
     * @param {{x: number, y: number, z: number}} center the load center, in blocks
     * @param {Array<{x: number, y: number, z: number, width: number, height: number}>} players the clients' players'
     * boxes
     */
    tick(tickTime, center, players) {
        const s = Settings.entities;
        this.#appearIn -= tickTime;
        if (this.#appearIn <= 0) {
            this.#appearIn = 1;
            this.#rounds++;
            this.#centerCx = Math.floor(center.x) >> CHUNK_SIZE_BIT_LEN;
            this.#centerCy = Math.floor(center.y) >> CHUNK_SIZE_BIT_LEN;
            this.#reach = Math.min(s.simulationDistance, Settings.world.renderDistance);
            this.#freezeFar();
            this.#thawNear();
            if (this.#all.size < s.count)
                this.#bringHerd(center, s.appearRadius);
            this.#reappearIn -= 1;
            if (this.#reappearIn <= 0) {
                this.#reappearIn = s.reappear.interval;
                this.#reappear(center);
            }
        }
        for (const e of this.#all.values())
            e.tick(tickTime);
        this.#growUp();
        this.#bump(players, tickTime);
        // none out of the simulated columns (walked or pushed: back where it was)
        for (const e of this.#all.values())
            if (!this.simulated(Math.floor(e.x), Math.floor(e.y)))
                e.stepBack();
    }

    /** the simulated ones in columns no longer simulated frozen, kept by their column */
    #freezeFar() {
        for (const [id, e] of this.#all) {
            const x = Math.floor(e.x), y = Math.floor(e.y);
            if (this.simulated(x, y))
                continue;
            this.#all.delete(id);
            e.freeze();
            const key = columnKey(x >> CHUNK_SIZE_BIT_LEN, y >> CHUNK_SIZE_BIT_LEN);
            const animals = this.#frozen.get(key);
            if (animals === undefined)
                this.#frozen.set(key, [e]);
            else
                animals.push(e);
        }
    }

    /** the frozen ones in simulated columns back, a column's when all of their ground and room is loaded (else none
     * of them yet: they'd fall) */
    #thawNear() {
        const world = this.#world;
        for (const [key, animals] of this.#frozen) {
            const e0 = animals[0];
            if (!this.simulated(Math.floor(e0.x), Math.floor(e0.y)))
                continue;
            if (!animals.every(e => world.isLoaded(Math.floor(e.x), Math.floor(e.y), Math.floor(e.z) - 1)
                && world.isLoaded(Math.floor(e.x), Math.floor(e.y), Math.floor(e.z + e.height))))
                continue;
            this.#frozen.delete(key);
            for (const e of animals)
                this.#all.set(e.id, e);
        }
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
            const grown = new Animal(id, KINDS[into], this.#world, e.x, e.y, e.z, lookLike(KINDS[into], e.kind), this);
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

    /** the herds of a chunk column (asked of the generator once, kept while near) */
    #herdsIn(cx, cy) {
        const key = columnKey(cx, cy);
        let herds = this.#herds.get(key);
        if (herds === undefined) {
            const used = this.#usedSaved.get(key) ?? [];
            this.#usedSaved.delete(key);
            herds = this.#generator.herds(cx, cy).map((spot, i) => ({ spot, used: used.includes(i) }));
            this.#herds.set(key, herds);
        }
        return herds;
    }

    /**
     * The saved state (docs/proposals/saving-animals.md, save/worldStore.js "animals"): per chunk column with animals
     * (the ones in it, simulated or frozen) or used herd spots a record; the columns saved before that have neither now
     * (gone: their records to delete). Kinds and looks by name (the kind, the look's: ENTITY_LOOKS), so new ones don't shift
     * them.
     * @returns {{put: Array<{cx: number, cy: number, record: AnimalsRecord}>, gone: Array<{cx: number, cy: number}>}}
     */
    save() {
        /** @type {Map<number, AnimalsRecord>} */
        const records = new Map();
        const recordOf = (key) => {
            let record = records.get(key);
            if (record === undefined)
                records.set(key, record = { version: ANIMALS_VERSION, herds: [], animals: [] });
            return record;
        };
        const saved = (e) => ({ kind: e.type.name, look: ENTITY_LOOKS[e.kind].name, x: e.x, y: e.y, z: e.z, yaw: e.yaw, age: e.age });
        for (const e of this.#all.values())
            recordOf(columnKey(Math.floor(e.x) >> CHUNK_SIZE_BIT_LEN, Math.floor(e.y) >> CHUNK_SIZE_BIT_LEN)).animals.push(saved(e));
        for (const [key, animals] of this.#frozen)
            recordOf(key).animals.push(...animals.map(saved));
        for (const [key, herds] of this.#herds)
            herds.forEach((h, i) => { if (h.used) recordOf(key).herds.push(i); });
        for (const [key, used] of this.#usedSaved)
            recordOf(key).herds.push(...used);
        const put = [...records].map(([key, record]) => ({ ...columnOf(key), record }));
        const gone = [...this.#savedColumns].filter(key => !records.has(key)).map(columnOf);
        this.#savedColumns = new Set(records.keys());
        return { put, gone };
    }

    /**
     * The saved animals and used herd spots (save), before the first tick: the animals frozen (put back as their columns
     * are simulated). An animal of a kind or look that's no more is left out (warned of), as one of a newer version.
     * @param {Array<{cx: number, cy: number, record: AnimalsRecord}>} records
     * @param {(message: string) => void} warn
     */
    load(records, warn) {
        for (const { cx, cy, record } of records) {
            if (record.version > ANIMALS_VERSION) {
                warn(`chunk column ${cx},${cy}: animals saved by a newer version (${record.version}), left out`);
                continue;
            }
            const key = columnKey(cx, cy);
            this.#savedColumns.add(key);
            if (record.herds.length > 0)
                this.#usedSaved.set(key, [...record.herds]);
            const animals = [];
            for (const a of record.animals) {
                const name = LOOK_RENAMES[a.look] ?? a.look;
                const kind = KINDS[a.kind], look = ENTITY_LOOKS.findIndex(l => l.kind === a.kind && l.name === name);
                if (kind === undefined || look < 0 || !kind.looks.includes(look)) {
                    warn(`a saved ${a.kind} (${a.look}) isn't an animal any more, left out`);
                    continue;
                }
                const e = new Animal(this.#nextId++, kind, this.#world, a.x, a.y, a.z, look, this);
                e.yaw = a.yaw;
                e.age = a.age;
                animals.push(e);
            }
            if (animals.length > 0)
                this.#frozen.set(key, animals);
        }
    }

    /** a herd at a random spot not used yet within radius of the center, in a simulated column: its herd on grass
     * around it, the spot used (once one stands there; none could: tried again later) */
    #bringHerd(center, radius) {
        const candidates = [];
        const x0 = Math.floor(center.x - radius) >> CHUNK_SIZE_BIT_LEN, x1 = Math.floor(center.x + radius) >> CHUNK_SIZE_BIT_LEN;
        const y0 = Math.floor(center.y - radius) >> CHUNK_SIZE_BIT_LEN, y1 = Math.floor(center.y + radius) >> CHUNK_SIZE_BIT_LEN;
        for (let cy = y0; cy <= y1; cy++)
            for (let cx = x0; cx <= x1; cx++)
                for (const herd of this.#herdsIn(cx, cy))
                    if (!herd.used && (herd.retryAt ?? 0) <= this.#rounds && Math.hypot(herd.spot.x + 0.5 - center.x, herd.spot.y + 0.5 - center.y) <= radius &&
                        this.simulated(herd.spot.x, herd.spot.y))
                        candidates.push(herd);
        if (candidates.length === 0)
            return;
        const herd = candidates[Math.floor(Math.random() * candidates.length)];
        herd.used = this.#placeHerd(herd.spot, herd.spot.size, herd.spot.young ?? 0, center.z - radius) > 0;
        if (!herd.used)
            herd.retryAt = this.#rounds + HERD_RETRY;
    }

    /**
     * Now and then (Settings.entities.reappear: every interval seconds, while fewer than below are simulated, with a
     * chance) a small herd again at a used spot in a simulated column with no animal within clear blocks, out of the
     * player's sight (farther than hidden blocks from the center): a world emptied doesn't stay empty
     * (docs/proposals/saving-animals.md, a slow return).
     */
    #reappear(center) {
        const r = Settings.entities.reappear;
        if (this.#all.size >= r.below || Math.random() >= r.chance)
            return;
        const candidates = [];
        for (const herds of this.#herds.values())
            for (const herd of herds) {
                const { x, y } = herd.spot;
                if (herd.used && this.simulated(x, y) && Math.hypot(x + 0.5 - center.x, y + 0.5 - center.y) > r.hidden && !this.#anyWithin(x + 0.5, y + 0.5, r.clear))
                    candidates.push(herd);
            }
        if (candidates.length === 0)
            return;
        const { spot } = candidates[Math.floor(Math.random() * candidates.length)];
        this.#placeHerd(spot, Math.min(spot.size, 2), Math.min(spot.young ?? 0, 1), center.z - Settings.entities.appearRadius);
    }

    /** whether a simulated animal is within reach (blocks, on the ground) of a point */
    #anyWithin(x, y, reach) {
        for (const e of this.#all.values())
            if ((e.x - x) ** 2 + (e.y - y) ** 2 <= reach * reach)
                return true;
        return false;
    }

    /**
     * A herd at a spot: size of its kind and young of its young kind (if it has one), on grass blocks within
     * HERD_SPREAD of it that it can walk to, one colouring for them (a cow's colours: its calves' matching), each its
     * pattern. None where the spot's grass can't be stood on, or with less than HERD_ROOM cells to walk about from it
     * (#walkable).
     * @param {import("../gen/herds.js").HerdSpot} spot
     * @param {number} downTo how far down the columns' tops are looked for
     * @returns {number} how many were placed
     */
    #placeHerd(spot, size, youngCount, downTo) {
        const start = this.simulated(spot.x, spot.y) ? this.#grassAt(spot.x, spot.y, downTo) : null;
        if (start === null)
            return 0;
        const area = this.#walkable(spot.x, spot.y, start);
        if (area.length / 3 < HERD_ROOM)
            return 0;
        // the cells near the spot with grass to stand on
        const cells = [];
        for (let i = 0; i < area.length; i += 3)
            if (Math.abs(area[i] - spot.x) <= HERD_SPREAD && Math.abs(area[i + 1] - spot.y) <= HERD_SPREAD &&
                this.#world.blockAt(area[i], area[i + 1], area[i + 2] - 1) === GRASS)
                cells.push(i);
        if (cells.length === 0)
            return 0;
        const kind = KINDS[spot.kind], young = kind.young === undefined ? null : KINDS[kind.young];
        const look = kind.looks[Math.floor(Math.random() * kind.looks.length)];
        const total = size + (young === null ? 0 : youngCount);
        for (let placed = 0; placed < total; placed++) {
            const i = cells[Math.floor(Math.random() * cells.length)], x = area[i], y = area[i + 1], z = area[i + 2];
            const id = this.#nextId++, grown = placed < size;
            const animal = grown ? new Animal(id, kind, this.#world, x + 0.5, y + 0.5, z, lookLike(kind, look), this)
                : new Animal(id, young, this.#world, x + 0.5, y + 0.5, z, lookLike(young, look), this);
            this.#all.set(id, animal);
        }
        return total;
    }

    /**
     * The cells an animal can walk to from one (x, y, its feet z) within HERD_ROOM_RADIUS: in simulated columns, on
     * the ground (#standsAt), from one to the next along x or y stepping at most a block up or down. Stops past
     * HERD_ROOM (enough).
     * @returns {number[]} x, y, z each
     */
    #walkable(x0, y0, z0) {
        const out = [x0, y0, z0], seen = new Set([`${x0},${y0}`]);
        for (let i = 0; i < out.length && out.length / 3 < HERD_ROOM; i += 3) {
            const x = out[i], y = out[i + 1], z = out[i + 2];
            for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                const nx = x + dx, ny = y + dy, key = `${nx},${ny}`;
                if (seen.has(key) || Math.abs(nx - x0) > HERD_ROOM_RADIUS || Math.abs(ny - y0) > HERD_ROOM_RADIUS || !this.simulated(nx, ny))
                    continue;
                for (const nz of [z, z + 1, z - 1])
                    if (this.#standsAt(nx, ny, nz)) {
                        seen.add(key);
                        out.push(nx, ny, nz);
                        break;
                    }
            }
        }
        return out;
    }

    /** whether an animal can stand with its feet in cell x, y, z: the block under it fills its lower half (a cube, a
     * bottom slab: not a fence, nor water), its cell and the one above it open and dry, loaded */
    #standsAt(x, y, z) {
        const world = this.#world;
        if (!world.isLoaded(x, y, z - 1) || !world.isLoaded(x, y, z + 1))
            return false;
        const under = world.blockAt(x, y, z - 1);
        if ((collisionOctants(under) & 0x0f) !== 0x0f || isLiquid(under))
            return false;
        for (const b of [world.blockAt(x, y, z), world.blockAt(x, y, z + 1)])
            if (collisionOctants(b) !== 0 || isLiquid(b))
                return false;
        return true;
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
     * ENTITY_FLOATS each (doubles: positions far from the origin keep their precision). The simulated ones and the
     * frozen ones within the render distance (standing still).
     * @param {number} [group] none: all of them
     * @returns {Float64Array}
     */
    snapshot(group = -1) {
        const sent = this.#sent;
        sent.length = 0;
        for (const e of this.#all.values())
            if (group < 0 || e.id % ENTITY_GROUPS === group)
                sent.push(e);
        const far = Settings.world.renderDistance;
        for (const animals of this.#frozen.values()) {
            const e0 = animals[0];
            if (Math.max(Math.abs((Math.floor(e0.x) >> CHUNK_SIZE_BIT_LEN) - this.#centerCx),
                Math.abs((Math.floor(e0.y) >> CHUNK_SIZE_BIT_LEN) - this.#centerCy)) > far)
                continue;
            for (const e of animals)
                if (group < 0 || e.id % ENTITY_GROUPS === group)
                    sent.push(e);
        }
        const out = new Float64Array(sent.length * ENTITY_FLOATS);
        let o = 0;
        for (const e of sent) {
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
