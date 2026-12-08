import { CHUNK_SIZE, CHUNK_SIZE_BIT_LEN, ChunkDataLoader, posToKey3 } from "../chunk/chunk.js";
import { ChunkExtDataFactory } from "../chunk/extChunk.js";
import { ChunkGeneratorFactory } from "../gen/registry.js";
import { Vec3 } from "../geom.js";
import { Logger } from "../logging.js";
import { Settings } from "../settings.js";
import { Ticker } from "../ticker.js";
import { perfDiff } from "../utils.js";
import { BLOCK_HEIGHT_FULL, BLOCK_LIGHT, blockHeight, blockOctants, isLiquid, MAX_BLOCK_ID } from "../blocks.js";
import { Entities, ENTITY_FLOATS, ENTITY_GONE_AFTER, ENTITY_GROUPS } from "../entities/entities.js";
import { FallingBlocks } from "../world/fallingBlocks.js";
import { RandomTicks } from "../world/randomTicks.js";
import { pos3ToKey } from "../world/chunkEntry.js";
import { BLOCK_LIGHT_MARGIN, LIGHT_MARGIN, Lighting } from "../world/lighting.js";
import { SkyTops } from "../world/skyTops.js";
import { WaterFlow } from "../world/waterFlow.js";
import { SavedChunks } from "../save/savedChunks.js";
import { WorldStore } from "../save/worldStore.js";
import { GeneratorPool } from "./generatorPool.js";
import { BlockEdit, ChunkCancel, ChunkLoadCenter, ChunkRequest, EntityUpdate, PlayerBox, ServerChunk, StartPoint, WORLD_CHANGE_FLOATS, WorldChange, WorldSave, WorldSaved, WorldTime } from "./common.js";
import { WorkerConnection, WorkerServer } from "./worker.js";

// The world server owns the world (docs/proposals/multiplayer.md): the block data (generated, with every edit
// applied), the light, the simulation (flowing water, animals, falling blocks, random ticks) and the save. Its clients
// (a client worker per player: worker/clientWorker.js, which meshes the chunks for its page) request chunks, send their
// edits and get the chunks (ServerChunk: blocks with their border and light, no mesh) and updates; a page's own copy
// of the world only predicts its edits until an update confirms them. In single player it's a worker of the client
// worker's. Settings come from the same URL parameters as the page's (passed on).
//
// A saved world (Settings.world.id) is read from its database first: its record gives the generator and the seed,
// its saved chunks are taken instead of generated; the chunks that change are saved whole when the page asks
// (WorldSave), and every Settings.world.saveInterval if it's above 0. The page saves the world's record (the player).

const workerId = new URL(self.location.href).searchParams.get("workerId");

const logger = new Logger("world server " + workerId);

const worldId = Settings.world.id;
const store = worldId === "" ? null : await WorldStore.open();
const worldInfo = store === null ? null : await store.getWorld(worldId);
if (store !== null && worldInfo === null)
    throw new Error(`no saved world "${worldId}"`);
const savedChunks = store === null ? null :
    new SavedChunks(await store.loadChunks(worldId), (name) => logger.warn(() => `saved block "${name}" isn't a block any more`));
if (savedChunks !== null)
    logger.info(() => `world "${worldInfo.name}": ${savedChunks.size} saved chunks`);

const generator = await ChunkGeneratorFactory.createForName(worldInfo?.generator ?? Settings.world.generator,
    worldInfo?.seed ?? Settings.world.seed);

const chunkDataLoader = new ChunkDataLoader(generator, new ChunkExtDataFactory(), savedChunks);
const skyTops = new SkyTops(chunkDataLoader, generator);
// the saved chunks' highest blocks that stop the sky light, above the generator's tops where something was built: the
// sky light's scan of their columns starts there
if (savedChunks !== null)
    for (const { cx, cy, cz, top } of savedChunks.tops())
        if (top !== null)
            skyTops.addTop(cx * CHUNK_SIZE, cy * CHUNK_SIZE, cz * CHUNK_SIZE + top);
const lighting = Settings.light.enabled ? await Lighting.create(chunkDataLoader, skyTops) : null;

/** what a block does to the light: the octants it fills (all: solid, it stops it), the block light it gives */
function lightKind(block) {
    return blockOctants(block) | BLOCK_LIGHT[block & (MAX_BLOCK_ID - 1)] << 8;
}

/**
 * A connected client: where its chunks go and the last of its edits applied.
 */
class Client {
    editAck = 0;
    /** its player's box (PlayerBox), the entities bump into it; null until it's sent
     * @type {PlayerBox | null} */
    player = null;

    /** @param {WorkerConnection} connection */
    constructor(connection) {
        this.connection = connection;
    }
}

/**
 * The authoritative world: blocks, the simulated range, the chunks changed since they were last sent. Implements the
 * water flow's {@link import("../world/waterFlow.js").BlockAccess}.
 */
class WorldState {
    /** @type {Map<WorkerConnection, Client>} */
    clients = new Map();
    /** @type {WaterFlow | null} */
    water = null;
    /** sand, gravel, snow with nothing under them falling (world/fallingBlocks.js)
     * @type {FallingBlocks} */
    falling = new FallingBlocks(this);

    /** @type {Vec3 | null} null until the first client sets it */
    #center = null;
    #rangeSq = 0;
    #version = 0;
    /** chunks changed since they were last sent: key -> position
     * @type {Map<string, Vec3>} */
    #changed = new Map();
    /** key -> when it was last sent (performance.now)
     * @type {Map<string, number>} */
    #lastSent = new Map();

    /**
     * @param {WorkerConnection} connection
     * @returns {Client}
     */
    client(connection) {
        let client = this.clients.get(connection);
        if (client === undefined) {
            client = new Client(connection);
            this.clients.set(connection, client);
        }
        return client;
    }

    /**
     * The simulated range: the client's load range. One client for now; with more, the union of their ranges.
     * @param {Vec3} chunkPos
     * @param {number} rangeSq
     */
    setRange(chunkPos, rangeSq) {
        this.#center = chunkPos;
        this.#rangeSq = rangeSq;
        this.water?.resumeWaiting();
    }

    blockAt(ix, iy, iz) {
        return chunkDataLoader.getBlock(ix, iy, iz);
    }

    /** whether a point is under the water surface (as World.isInWater: an animal's body swims there) */
    isInWater(x, y, z) {
        const iz = Math.floor(z);
        const block = this.blockAt(Math.floor(x), Math.floor(y), iz);
        return isLiquid(block) && z - iz < blockHeight(block) / BLOCK_HEIGHT_FULL;
    }

    /** the load center's chunk's middle, in blocks (where the player is, near enough); null until a client sets it */
    get center() {
        const c = this.#center;
        return c === null ? null : { x: (c.x + 0.5) * CHUNK_SIZE, y: (c.y + 0.5) * CHUNK_SIZE, z: (c.z + 0.5) * CHUNK_SIZE };
    }

    isLoaded(ix, iy, iz) {
        if (this.#center === null)
            return false;
        const dx = (ix >> CHUNK_SIZE_BIT_LEN) - this.#center.x;
        const dy = (iy >> CHUNK_SIZE_BIT_LEN) - this.#center.y;
        const dz = (iz >> CHUNK_SIZE_BIT_LEN) - this.#center.z;
        return dx * dx + dy * dy + dz * dz <= this.#rangeSq;
    }

    /**
     * Changes a block: the loader keeps the edit (later requests and regenerations get it), the chunks whose data
     * contains the block are sent again, the water around it is woken. Chunk space coordinates (iz is the height).
     * @returns {boolean} whether the block was changed
     */
    setBlock(ix, iy, iz, value) {
        value >>>= 0;
        const old = chunkDataLoader.getBlock(ix, iy, iz);
        if (old === value)
            return false;
        chunkDataLoader.setBlock(ix, iy, iz, value);
        // the chunks whose data has the block (32^3 plus a 1 block border from the neighbours); with a change to the
        // light, the ones whose light it can reach, and under a column whose sky top moved
        if (lightKind(old) === lightKind(value)) {
            this.#changedAround(ix, iy, iz, iz, 1);
        } else {
            lighting?.onBlockChanged(ix, iy, iz, value);
            // as far as the sky light, or the block light for an emitter placed or removed, or near emitters
            const emitter = BLOCK_LIGHT[old & (MAX_BLOCK_ID - 1)] > 0 || BLOCK_LIGHT[value & (MAX_BLOCK_ID - 1)] > 0;
            const margin = emitter ? BLOCK_LIGHT_MARGIN : lighting?.marginAt(ix, iy, iz) ?? LIGHT_MARGIN;
            this.#changedAround(ix, iy, iz, iz, margin);
            const top = skyTops.onBlockChanged(ix, iy, iz, value);
            if (top !== null)
                this.#changedAround(ix, iy, Math.min(top.from, top.to), Math.max(top.from, top.to), LIGHT_MARGIN);
        }
        this.water?.onBlockChanged(ix, iy, iz);
        this.falling.onBlockChanged(ix, iy, iz);
        return true;
    }

    /**
     * Marks the chunks with a block within margin of the column ix, iy from height z0 to z1 as changed. For a taller
     * range (a sky top that moved, maybe by far, or from or to NO_TOP), only the chunks in the simulated range.
     */
    #changedAround(ix, iy, z0, z1, margin) {
        const column = z1 > z0;
        // not >>: NO_TOP - margin is out of the 32-bit range
        let cz0 = Math.floor((z0 - margin) / CHUNK_SIZE), cz1 = Math.floor((z1 + margin) / CHUNK_SIZE);
        if (column) {
            if (this.#center === null)
                return;
            const range = Math.ceil(Math.sqrt(this.#rangeSq));
            cz0 = Math.max(cz0, this.#center.z - range);
            cz1 = Math.min(cz1, this.#center.z + range);
        }
        for (let cz = cz0; cz <= cz1; cz++)
            for (let cy = (iy - margin) >> CHUNK_SIZE_BIT_LEN; cy <= (iy + margin) >> CHUNK_SIZE_BIT_LEN; cy++)
                for (let cx = (ix - margin) >> CHUNK_SIZE_BIT_LEN; cx <= (ix + margin) >> CHUNK_SIZE_BIT_LEN; cx++) {
                    if (column && !this.isLoaded(cx * CHUNK_SIZE, cy * CHUNK_SIZE, cz * CHUNK_SIZE))
                        continue;
                    const key = pos3ToKey(cx, cy, cz);
                    if (!this.#changed.has(key))
                        this.#changed.set(key, new Vec3(cx, cy, cz));
                }
    }

    /**
     * Sends the changed chunks that weren't sent within Settings.world.chunkUpdateInterval.
     * @param {number} now performance.now()
     */
    sendChanged(now) {
        if (this.#changed.size === 0)
            return;
        const interval = Settings.world.chunkUpdateInterval * 1000;
        for (const [key, chunkPos] of this.#changed) {
            if (now - (this.#lastSent.get(key) ?? -Infinity) < interval)
                continue;
            this.#changed.delete(key);
            this.sendChunk(chunkPos, 0, null);
        }
    }

    /**
     * Builds the chunk's data and mesh from the current state and sends them: to the requesting client, or to every
     * client for an update (clients that don't keep the chunk drop it).
     * @param {Vec3} chunkPos
     * @param {number} requestId 0 for an update
     * @param {Client | null} client null for every client
     */
    /** the chunk updates' version so far (the last one sent: a WorldChange from now is in the next ones) */
    get version() {
        return this.#version;
    }

    sendChunk(chunkPos, requestId, client) {
        const start = performance.now();
        const key = pos3ToKey(chunkPos.x, chunkPos.y, chunkPos.z);
        this.#lastSent.set(key, start);
        const targets = client === null ? this.clients.values() : [client];
        for (const target of targets) {
            const chunkData = chunkDataLoader.loadChunk(chunkPos);
            const light = lighting?.compute(chunkPos) ?? null;
            // no mesh: the client worker meshes it (its data with its border, its light); the light's own copy (the
            // lighting's buffer is reused, the message's is transferred)
            const chunk = new ServerChunk(chunkPos, chunkData, requestId, ++this.#version, target.editAck, light?.slice() ?? null,
                light === null && (lighting?.dark ?? false));
            ServerChunk.toMessage(chunk).post(target.connection.port);
        }
        logger.debug(() => `sent chunk (${chunkPos.x}, ${chunkPos.y}, ${chunkPos.z}) ${requestId === 0 ? "update" : "response"} in ${perfDiff(start)} ms`);
    }
}

const world = new WorldState();
if (Settings.water.flow.enabled) {
    const flow = Settings.water.flow;
    world.water = new WaterFlow(world, Math.max(1, Math.round(flow.interval * Settings.simulation.tickRate)), flow.maxUpdatesPerTick);
}

/** waiting for the pool, the scheduler looks again after this long (ms) even if it's not woken */
const RECHECK_MS = 250;

/**
 * Requests are not processed when they arrive. They wait in `pending`, and one chunk is loaded per step, nearest to
 * the latest load center first; requests out of the load range are dropped in the same pass. Between steps the worker
 * yields, so new messages (a new center, cancels, edits) and the simulation run before the next chunk; otherwise they
 * would only be seen after all requests queued before them were processed.
 *
 * With generator workers (GeneratorPool), a chunk is loaded once the chunks it's made from are generated: it and its
 * 26 neighbours (its border, its light). Each step loads the nearest whose neighbourhood is ready and asks the pool for
 * what the nearest waiting ones miss (as many as it has room for); with none ready it waits for the pool (wake). So
 * the generating, the slow part, runs in parallel off this thread; what's still missing when it's read (the water, the
 * animals, a sky top deep down) is generated here, as without the pool.
 */
class ChunkLoadScheduler {
    /** @type {Map<number, {request: ChunkRequest, client: Client}>} requestId -> pending request */
    #pending = new Map();
    #center = new Vec3(0, 0, 0);
    #rangeSq = Infinity;
    #stepScheduled = false;
    // a message to ourselves yields without the minimum delay of nested setTimeout
    #yieldChannel = new MessageChannel();

    constructor() {
        this.#yieldChannel.port1.onmessage = () => this.#step();
    }

    /**
     * @param {ChunkRequest} request
     * @param {Client} client
     */
    add(request, client) {
        this.#pending.set(request.requestId, { request, client });
        this.#scheduleStep();
    }

    /** @param {Array<number>} requestIds */
    cancel(requestIds) {
        for (const requestId of requestIds)
            this.#pending.delete(requestId);
        logger.debug(() => `cancelled ${requestIds.length} requests, ${this.#pending.size} pending`);
    }

    /**
     * @param {Vec3} chunkPos
     * @param {number} rangeSq
     */
    setCenter(chunkPos, rangeSq) {
        this.#center = chunkPos;
        this.#rangeSq = rangeSq;
    }

    #scheduleStep() {
        if (this.#stepScheduled || this.#pending.size === 0)
            return;
        this.#stepScheduled = true;
        this.#yieldChannel.port2.postMessage(null);
    }

    /** a chunk was generated: maybe one waiting can be loaded now */
    wake() {
        this.#scheduleStep();
    }

    #step() {
        this.#stepScheduled = false;
        simulate();
        const next = pool === null ? this.#takeNearest() : this.#takeReady();
        if (next === undefined) {
            // waiting for the pool: it wakes the scheduler; and a look again in a while, as what's missing may come
            // without it (generated here, read by the simulation or another chunk's light: nothing wakes it then)
            clearTimeout(this.#recheck);
            this.#recheck = setTimeout(() => this.#scheduleStep(), RECHECK_MS);
            this.#watchStall();
            return;
        }
        this.#lastLoaded = performance.now();
        this.#stallReported = false;
        if (next !== null) {
            try {
                world.sendChunk(next.request.chunkPos, next.request.requestId, next.client);
            } catch (err) {
                const p = next.request.chunkPos;
                logger.error(() => `loading chunk (${p.x}, ${p.y}, ${p.z}) failed: ${err}`);
            }
        }
        this.#scheduleStep();
    }

    /** the look again while waiting (#step) */
    #recheck = 0;
    /** when a chunk was last taken to load; whether the stall since was reported (#watchStall) */
    #lastLoaded = performance.now();
    #stallReported = false;
    #stallTimer = 0;

    /**
     * Waiting for the pool with requests pending: if nothing's loaded for 3 s, reports once what the nearest waiting
     * chunk misses and the pool's state (a stall: nothing comes back to wake the scheduler).
     */
    #watchStall() {
        clearTimeout(this.#stallTimer);
        this.#stallTimer = setTimeout(() => {
            if (this.#stallReported || this.#pending.size === 0 || performance.now() - this.#lastLoaded < 3000)
                return;
            this.#stallReported = true;
            const c = this.#center;
            let nearest = null, best = Infinity;
            for (const entry of this.#pending.values()) {
                const p = entry.request.chunkPos, d = (p.x - c.x) ** 2 + (p.y - c.y) ** 2 + (p.z - c.z) ** 2;
                if (d < best) { best = d; nearest = p; }
            }
            const missing = [];
            for (let dz = -1; dz <= 1; dz++)
                for (let dy = -1; dy <= 1; dy++)
                    for (let dx = -1; dx <= 1; dx++) {
                        const n = new Vec3(nearest.x + dx, nearest.y + dy, nearest.z + dz), key = posToKey3(n.x, n.y, n.z);
                        if (!chunkDataLoader.isReady(n))
                            missing.push(`chunk ${key} (generator${pool.workerIndex(n.x, n.y)}: ${pool.isPending(key) ? "pending" : pool.hasRoom(n.x, n.y) ? "not asked" : "no room"})`);
                    }
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    const cx = nearest.x + dx, cy = nearest.y + dy, key = `${cx},${cy}`;
                    if (!skyTops.hasSolidTops(cx, cy))
                        missing.push(`tops ${key} (generator${pool.workerIndex(cx, cy)}: ${pool.isPending(key) ? "pending" : pool.hasRoom(cx, cy) ? "not asked" : "no room"})`);
                }
            logger.warn(() => `stalled ${((performance.now() - this.#lastLoaded) / 1000).toFixed(1)} s: ${this.#pending.size} requests, the nearest ` +
                `(${nearest.x}, ${nearest.y}, ${nearest.z}) of center (${c.x}, ${c.y}, ${c.z}) misses ${missing.join(", ") || "nothing"}; ${pool.describe()}`);
        }, 3200);
    }

    #takeNearest() {
        let best = null;
        let bestDistSq = Infinity;
        const c = this.#center;
        const rangeSq = this.#rangeSq;
        for (const entry of this.#pending.values()) {
            const p = entry.request.chunkPos;
            const dx = p.x - c.x, dy = p.y - c.y, dz = p.z - c.z;
            const distSq = dx * dx + dy * dy + dz * dz;
            if (distSq > rangeSq) {
                // left the range; the requester dropped it by the same rule (deleting while iterating a Map is safe)
                this.#pending.delete(entry.request.requestId);
                continue;
            }
            if (distSq < bestDistSq) {
                bestDistSq = distSq;
                best = entry;
            }
        }
        if (best !== null)
            this.#pending.delete(best.request.requestId);
        return best;
    }

    /**
     * The nearest request whose chunk can be loaded without generating (its neighbourhood ready: GeneratorPool); the
     * missing chunks of the nearest few waiting asked for. Undefined while they all wait for the pool, null with none
     * left.
     */
    #takeReady() {
        const c = this.#center, rangeSq = this.#rangeSq;
        const waiting = [];
        for (const entry of this.#pending.values()) {
            const p = entry.request.chunkPos;
            const distSq = (p.x - c.x) ** 2 + (p.y - c.y) ** 2 + (p.z - c.z) ** 2;
            if (distSq > rangeSq)
                this.#pending.delete(entry.request.requestId);
            else
                waiting.push({ entry, distSq });
        }
        if (waiting.length === 0)
            return null;
        waiting.sort((a, b) => a.distSq - b.distSq);
        let asked = false;
        for (let i = 0; i < Math.min(waiting.length, SCAN_WAITING); i++) {
            const { entry } = waiting[i], p = entry.request.chunkPos;
            // ready: its 27 chunks at hand (its border, its light), and the tops of the 9 columns around (the sky tops,
            // its light); what's missing asked for
            let ready = true;
            const ask = (key, cx, cy, request) => {
                ready = false;
                if (pool.isPending(key)) {
                    asked = true;
                } else if (pool.hasRoom(cx, cy)) {
                    request();
                    asked = true;
                }
            };
            for (let dz = -1; dz <= 1; dz++)
                for (let dy = -1; dy <= 1; dy++)
                    for (let dx = -1; dx <= 1; dx++) {
                        const n = new Vec3(p.x + dx, p.y + dy, p.z + dz);
                        if (!chunkDataLoader.isReady(n)) {
                            const key = posToKey3(n.x, n.y, n.z);
                            ask(key, n.x, n.y, () => pool.requestChunk(n, key));
                        }
                    }
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    const cx = p.x + dx, cy = p.y + dy;
                    if (!skyTops.hasSolidTops(cx, cy))
                        ask(`${cx},${cy}`, cx, cy, () => pool.requestColumn(cx, cy));
                }
            if (ready) {
                this.#pending.delete(entry.request.requestId);
                return entry;
            }
        }
        // nothing ready and the pool not running yet (its workers connecting): the nearest, generated here (with the
        // pool full of others' chunks it's waited for: they'll come)
        if (!asked && !pool.connected) {
            const nearest = waiting[0].entry;
            this.#pending.delete(nearest.request.requestId);
            return nearest;
        }
        return undefined;
    }
}

/** how many of the nearest waiting requests a step looks at (their neighbourhoods asked for) */
const SCAN_WAITING = 16;

const scheduler = new ChunkLoadScheduler();

// generator workers (Settings.world.generatorWorkers; 0: generated here): the same generator and seed, the same settings
const generatorWorkers = Settings.world.generatorWorkers < 0
    ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency ?? 4) - 2)) : Settings.world.generatorWorkers;
const pool = generatorWorkers === 0 ? null : (() => {
    const params = new URL(self.location.href).searchParams;
    params.set("gen", worldInfo?.generator ?? Settings.world.generator);
    params.set("seed", String(worldInfo?.seed ?? Settings.world.seed));
    return new GeneratorPool(generatorWorkers, params, (chunkPos, blockData) => {
        chunkDataLoader.addGenerated(chunkPos, blockData);
        scheduler.wake();
    }, (cx, cy, solidTops) => {
        skyTops.giveSolidTops(cx, cy, solidTops);
        scheduler.wake();
    });
})();

/**
 * Writes the chunks changed since the last save and the animals (docs/proposals/saving-animals.md: every column's, in
 * the same transaction), one save at a time (a save asked for while one is being written waits for it, then writes
 * what changed meanwhile). Chunks that couldn't be written are written by the next save.
 */
class WorldSaver {
    /** @type {Promise<number>} the save being written, resolves to the chunks written */
    #last = Promise.resolve(0);

    /** @returns {Promise<number>} the chunks written */
    save() {
        this.#last = this.#last.catch(() => 0).then(async () => {
            if (!chunkDataLoader.hasChanges && entities === null)
                return 0;
            // none lost mid-fall: put down where they are (the clients told)
            world.falling.landAll();
            sendWorldChanges();
            const chunks = chunkDataLoader.saveChanged();
            try {
                await store.putChunks(worldId, chunks, entities?.save() ?? null);
            } catch (err) {
                chunkDataLoader.markChanged(chunks.map(c => c.position));
                throw err;
            }
            logger.debug(() => `saved ${chunks.length} chunks`);
            return chunks.length;
        });
        return this.#last;
    }
}

const saver = store === null ? null : new WorldSaver();
if (saver !== null && Settings.world.saveInterval > 0)
    setInterval(() => saver.save().catch(err => logger.error(() => `saving failed: ${err}`)), Settings.world.saveInterval * 1000);

// slow changes at the surface (grass spreading) and the animals (docs/proposals/entities.md)
const randomTicks = Settings.world.randomTicks.enabled ? new RandomTicks(world, skyTops, Settings.world.randomTicks) : null;
const entities = Settings.entities.enabled ? new Entities(world, skyTops, generator) : null;
// the saved ones (docs/proposals/saving-animals.md), frozen until their columns are simulated
if (entities !== null && store !== null)
    entities.load(await store.loadAnimals(worldId), (message) => logger.warn(() => message));
/** the entity updates sent (the group's turn), the ones since there were none (sendEntities) */
let entitiesSent = 0;
let entitiesQuiet = Infinity;
/** the clients' players' boxes, for the entities (gathered every tick) */
const players = [];

/** one simulation tick: the water, the random ticks, the entities */
function tick() {
    world.water?.tick(ticker.tick);
    world.falling.tick(ticker.tickTime);
    const center = world.center;
    if (center === null)
        return;
    randomTicks?.tick(center);
    if (entities === null)
        return;
    players.length = 0;
    for (const client of world.clients.values())
        if (client.player !== null)
            players.push(client.player);
    entities.tick(ticker.tickTime, center, players);
}

/** a group of the entities' state to every client (ENTITY_GROUPS: the groups in turn, an update a tick), and every
 * falling block (in every update: they move fast); none left, empty updates for a while (ENTITY_GONE_AFTER: the clients
 * drop the last ones) */
function sendEntities() {
    // the frozen ones too (sent standing still)
    const animals = entities === null ? 0 : entities.size + entities.frozenCount;
    entitiesQuiet = animals + world.falling.size > 0 ? 0 : entitiesQuiet + 1;
    if (entitiesQuiet > ENTITY_GONE_AFTER)
        return;
    const group = entitiesSent++ % ENTITY_GROUPS;
    for (const client of world.clients.values()) {
        const animalStates = entities?.snapshot(group) ?? new Float64Array(0), falling = world.falling.snapshot(ENTITY_FLOATS);
        const states = new Float64Array(animalStates.length + falling.length);
        states.set(animalStates);
        states.set(falling, animalStates.length);
        EntityUpdate.toMessage(new EntityUpdate(states, ticker.tick)).post(client.connection.port);
    }
}

// the simulation clock, like the main thread's: ticks of a fixed length, the changed chunks and the entities sent after
// them. Run on a timer, and before each chunk the scheduler loads: its steps (messages to itself) would otherwise keep
// the timer waiting while chunks are queued, the ticks coming in bursts (the animals jerking)
const ticker = new Ticker(Settings.simulation.tickRate, Settings.simulation.maxTicksPerFrame);
let lastStep = performance.now();
/** where a new player starts (StartPoint: the generator's), once asked
 * @type {{point: {x: number, y: number, z: number} | null} | null} */
let startPoint = null;
function simulate() {
    const now = performance.now();
    const before = ticker.tick;
    ticker.advance((now - lastStep) / 1000, tick);
    lastStep = now;
    // the falling blocks' changes before the chunk updates that have them (their version: the one before these)
    sendWorldChanges();
    if (ticker.tick !== before)
        sendEntities();
    world.sendChanged(now);
    // the world's time, once a second (the clients move it on themselves in between)
    if (Math.floor(ticker.tick * ticker.tickTime) !== Math.floor(before * ticker.tickTime))
        sendTime();
}

/** the world's time to every client (WorldTime: seconds since the first noon, by the ticks run) */
function sendTime() {
    for (const client of world.clients.values())
        WorldTime.toMessage(new WorldTime(ticker.tick * ticker.tickTime)).post(client.connection.port);
}

/** the falling blocks' changes since the last time (WorldChange: the page shows each block and falling one at once) */
function sendWorldChanges() {
    const changes = world.falling.takeChanges();
    if (changes.length === 0)
        return;
    for (const client of world.clients.values()) {
        const data = new Float64Array(changes.length * WORLD_CHANGE_FLOATS);
        changes.forEach((c, k) => data.set([c.start ? 1 : 0, c.id, c.x, c.y, c.z, c.old, c.value, c.block], k * WORLD_CHANGE_FLOATS));
        WorldChange.toMessage(new WorldChange(data, ticker.tick, world.version)).post(client.connection.port);
    }
}
setInterval(simulate, 1000 / Settings.simulation.tickRate);

const workerServer = new WorkerServer(self, workerId, {

    world: {
        /**
         * @param {any} data - Data related to the request.
         * @param {WorkerConnection} connection
         */
        onMessage: (data, connection) => {
            const client = world.client(connection);
            if (ChunkRequest.isType(data)) {
                scheduler.add(ChunkRequest.from(data), client);
            } else if (ChunkCancel.isType(data)) {
                scheduler.cancel(ChunkCancel.from(data).requestIds);
            } else if (BlockEdit.isType(data)) {
                // applied right away, so requests processed after this message already see the edit
                const edit = BlockEdit.from(data);
                world.setBlock(edit.blockPos.x, edit.blockPos.y, edit.blockPos.z, edit.value);
                client.editAck = edit.seq;
            } else if (WorldSave.isType(data)) {
                const { seq } = WorldSave.from(data);
                const answer = (chunks, error) => WorldSaved.toMessage(new WorldSaved(seq, chunks, error)).post(connection.port);
                if (saver === null)
                    answer(0, null);
                else
                    saver.save().then(chunks => answer(chunks, null), err => answer(0, String(err)));
            } else if (StartPoint.isType(data)) {
                // worked out once (the generator's search)
                startPoint ??= { point: generator.startPoint() };
                StartPoint.toMessage(new StartPoint(startPoint.point)).post(connection.port);
            } else if (PlayerBox.isType(data)) {
                client.player = PlayerBox.from(data);
            } else if (ChunkLoadCenter.isType(data)) {
                const center = ChunkLoadCenter.from(data);
                scheduler.setCenter(center.chunkPos, center.rangeSq);
                world.setRange(center.chunkPos, center.rangeSq);
            } else {
                logger.warn(() => `unknown message type: ${data?.type}`);
            }
        }
    }
});

workerServer.start();
