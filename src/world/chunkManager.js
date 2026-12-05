import { Chunk } from "../chunk/chunk.js";
import { ivec3, Vec3, vec3 } from "../geom.js";
import { Logger } from "../logging.js";
import { MeshHandler } from "../mesh/mesh.js";
import { Settings } from "../settings.js";
import { GenericBuffer, perfDiff } from "../utils.js";
import { ChunkResponse } from "../worker/common.js";
import { ChunkEntry, pos3ToKey } from "./chunkEntry.js";
import { WorldClient } from "./worldClient.js";

const logger = new Logger("ChunkManager");

const CHUNK_RENDER_DIST = Settings.world.renderDistance;
const CHUNK_RENDER_DIST_SQ = CHUNK_RENDER_DIST * CHUNK_RENDER_DIST;
const CHUNK_RETAIN_DIST_SQ = CHUNK_RENDER_DIST_SQ * Settings.world.retainDistanceFactor ** 2;
/** chunk responses applied per frame at most (each uploads a mesh) */
const RESPONSES_PER_FRAME = 10;
/** the lookup grid's size along each axis (chunks): the kept chunks are within the retain distance of the center, so
 * along an axis at most 2 floor(retain) + 1 apart, and no two share a slot (their coordinates modulo this) */
const GRID = 2 * Math.floor(Math.sqrt(CHUNK_RETAIN_DIST_SQ)) + 1;

/**
 * The chunks around the center: requests the ones that come into the render range from the world worker, applies its
 * chunk responses and updates, drops the chunks beyond the retain range. Chunk coordinates.
 */
export class ChunkManager {
    #worldClient;
    #meshHandler;
    #onChunkData;

    /** the kept chunks by key, for going through them (moving the center); looked up by #grid
     * @type {Map<string, ChunkEntry>} */
    #chunks = new Map();
    /** the kept chunks by slot (#slot: the coordinates modulo GRID, a world wrapped round the center), each checked
     * against the coordinates asked for: a lookup without a key (World.blockAt's, the light's)
     * @type {Array<ChunkEntry | undefined>} */
    #grid = new Array(GRID * GRID * GRID).fill(undefined);
    /** the newest chunk message per chunk, applied in {@link update}
     * @type {Map<string, ChunkResponse>} */
    #responseQueue = new Map();

    #messagesReceived = 0;
    #center = ivec3(0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF);
    #centerChanged = false;
    /** offsets of the chunks in the render range, nearest first
     * @type {Array<Vec3>} */
    #rangeDeltas;
    /** the entries in the render range, nearest first and the other way round (kept while the center stays)
     * @type {GenericBuffer<ChunkEntry>} */
    #inRange = new GenericBuffer(2000);
    /** @type {GenericBuffer<ChunkEntry>} */
    #inRangeReversed = new GenericBuffer(2000);
    #tmpBuffer = new GenericBuffer(1000);

    /**
     * @param {MeshHandler} meshHandler
     * @param {(entry: ChunkEntry, response: ChunkResponse) => void} onChunkData called after a chunk message was
     *   applied to the entry, and for messages about chunks that aren't kept (entry undefined)
     */
    constructor(meshHandler, onChunkData) {
        this.#meshHandler = meshHandler;
        this.#onChunkData = onChunkData;
        this.#worldClient = new WorldClient((response) => this.#onChunk(response));
        /** @type {GenericBuffer<Vec3>} */
        const tmpBuff = new GenericBuffer(512);
        for (let dx = -CHUNK_RENDER_DIST; dx <= CHUNK_RENDER_DIST; dx++)
            for (let dy = -CHUNK_RENDER_DIST; dy <= CHUNK_RENDER_DIST; dy++)
                for (let dz = -CHUNK_RENDER_DIST; dz <= CHUNK_RENDER_DIST; dz++) {
                    if ((dx * dx + dy * dy + dz * dz) <= CHUNK_RENDER_DIST_SQ) {
                        tmpBuff.put(vec3(dx, dy, dz));
                    }
                }
        this.#rangeDeltas = tmpBuff.trimmed();
        this.#rangeDeltas.sort((a, b) => (a.x * a.x + a.y * a.y + a.z * a.z) - (b.x * b.x + b.y * b.y + b.z * b.z));
    }

    get worldClient() {
        return this.#worldClient;
    }

    /** the number of chunks in the render range */
    get chunksInRange() {
        return this.#rangeDeltas.length;
    }

    /** the number of chunks in the render range that are loaded */
    get loadedInRange() {
        let count = 0;
        this.#forEachLoaded(this.#inRange, () => count++);
        return count;
    }

    /** chunk messages received from the world worker so far (a test can wait until they stop) */
    get messagesReceived() {
        return this.#messagesReceived;
    }

    /**
     * @returns {ChunkEntry | undefined}
     */
    get(cx, cy, cz) {
        const entry = this.#grid[slot(cx, cy, cz)];
        return entry !== undefined && entry.position.x === cx && entry.position.y === cy && entry.position.z === cz ? entry : undefined;
    }

    /**
     * @returns {ChunkEntry | undefined} the entry if it's loaded
     */
    getLoaded(cx, cy, cz) {
        const entry = this.get(cx, cy, cz);
        return entry !== undefined && entry.loaded ? entry : undefined;
    }

    /**
     * Whether the entry is still the one kept for its position (not dropped, not replaced by a new entry).
     * @param {ChunkEntry} entry
     */
    contains(entry) {
        const p = entry.position;
        return this.#grid[slot(p.x, p.y, p.z)] === entry;
    }

    setCenter(cx, cy, cz) {
        if (this.#center.x === cx && this.#center.y === cy && this.#center.z === cz)
            return;
        this.#center.x = cx;
        this.#center.y = cy;
        this.#center.z = cz;
        this.#centerChanged = true;
    }

    /** Call once per frame. */
    update() {
        if (this.#centerChanged) {
            this.#updateChunksInRange();
            this.#centerChanged = false;
            return;
        }
        if (this.#responseQueue.size > 0) {
            const entriesIter = this.#responseQueue.entries();
            for (let i = 0; i < RESPONSES_PER_FRAME; i++) {
                const next = entriesIter.next();
                if (next.done)
                    break;
                const [key, response] = next.value;
                this.#responseQueue.delete(key);
                this.#applyResponse(response);
            }
        }
    }

    /**
     * @param {(chunk: Chunk) => void} chunkProcessor
     */
    forEachChunkInRangeFarToNear(chunkProcessor) {
        this.#forEachLoaded(this.#inRangeReversed, chunkProcessor);
    }

    /**
     * @param {(chunk: Chunk) => void} chunkProcessor
     */
    forEachChunkInRangeNearToFar(chunkProcessor) {
        this.#forEachLoaded(this.#inRange, chunkProcessor);
    }

    /**
     * @param {GenericBuffer<ChunkEntry>} entries
     * @param {(chunk: Chunk) => void} chunkProcessor
     */
    #forEachLoaded(entries, chunkProcessor) {
        const arr = entries.array;
        const len = entries.length;
        for (let i = 0; i < len; i++) {
            const entry = arr[i];
            if (entry.loaded)
                chunkProcessor(entry.chunk);
        }
    }

    /** @param {ChunkResponse} response */
    #onChunk(response) {
        this.#messagesReceived++;
        const chunkPos = response.chunkPos;
        const key = pos3ToKey(chunkPos.x, chunkPos.y, chunkPos.z);
        // only the newest message per chunk is applied
        const queued = this.#responseQueue.get(key);
        if (queued === undefined || response.version > queued.version)
            this.#responseQueue.set(key, response);
    }

    /** @param {ChunkResponse} response */
    #applyResponse(response) {
        const chunkPos = response.chunkPos;
        const entry = this.get(chunkPos.x, chunkPos.y, chunkPos.z);
        if (entry === undefined || response.version <= entry.version) {
            // not kept (left the range, an update for a chunk never requested), or older than what it has; every
            // message is a whole snapshot, so a newer one has all an older one had
            this.#onChunkData(undefined, response);
            return;
        }

        const now = performance.now();
        const meshData = response.chunkMesh;
        const mesh = meshData.isEmpty() ? null : this.#meshHandler.upload(meshData);
        const oldMesh = entry.chunk?.mesh;
        if (oldMesh)
            this.#meshHandler.dispose(oldMesh);
        entry.chunk = new Chunk(chunkPos, response.chunkData, mesh);
        entry.loaded = true;
        entry.version = response.version;
        entry.light = response.light;
        entry.dark = response.dark;
        logger.debug(() => `uploading mesh time: ${perfDiff(now)}`);
        this.#onChunkData(entry, response);
    }

    /** an entry no longer kept: out of the map and its slot */
    #drop(key, entry) {
        this.#chunks.delete(key);
        const p = entry.position, i = slot(p.x, p.y, p.z);
        if (this.#grid[i] === entry)
            this.#grid[i] = undefined;
    }

    #updateChunksInRange() {
        const center = this.#center;
        // the loader picks pending requests nearest to this chunk first and drops the ones out of range,
        // by the same rule as below for entries that are not loaded yet
        this.#worldClient.setCenter(vec3(center.x, center.y, center.z), CHUNK_RENDER_DIST_SQ);
        this.#tmpBuffer.reset();
        for (const key of this.#chunks.keys())
            this.#tmpBuffer.put(key);
        for (let i = 0; i < this.#tmpBuffer.length; i++) {
            const key = this.#tmpBuffer.get(i);
            const entry = this.#chunks.get(key);
            const dx = entry.position.x - center.x;
            const dy = entry.position.y - center.y;
            const dz = entry.position.z - center.z;
            const distSq = dx * dx + dy * dy + dz * dz;
            if (!entry.loaded && distSq > CHUNK_RENDER_DIST_SQ) {
                // not loaded yet and out of range: the loader drops the request too (see ChunkLoadCenter),
                // it's requested again when it gets back in range
                this.#drop(key, entry);
            } else if (distSq > CHUNK_RETAIN_DIST_SQ) {
                const mesh = entry.chunk?.mesh;
                if (mesh)
                    this.#meshHandler.dispose(mesh);
                this.#drop(key, entry);
            }
        }
        this.#inRange.reset();
        for (const delta of this.#rangeDeltas) {
            const cx = center.x + delta.x;
            const cy = center.y + delta.y;
            const cz = center.z + delta.z;
            let entry = this.get(cx, cy, cz);
            if (entry === undefined) {
                entry = new ChunkEntry(vec3(cx, cy, cz));
                this.#chunks.set(pos3ToKey(cx, cy, cz), entry);
                this.#grid[slot(cx, cy, cz)] = entry;
                this.#worldClient.request(entry);
            }
            this.#inRange.put(entry);
        }
        this.#inRange.trimToSize();
        this.#inRangeReversed.reset();
        this.#inRangeReversed.add(this.#inRange.array);
        this.#inRangeReversed.trimToSize();
        this.#inRangeReversed.array.reverse();
    }
}

/** a chunk's slot in the lookup grid: its coordinates modulo GRID (also below 0) */
function slot(cx, cy, cz) {
    return ((cx % GRID + GRID) % GRID * GRID + (cy % GRID + GRID) % GRID) * GRID + (cz % GRID + GRID) % GRID;
}
