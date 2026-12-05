import { posToKey3 } from "../chunk/chunk.js";
import { Vec3 } from "../geom.js";
import { Logger } from "../logging.js";
import { GenerateChunkRequest, GenerateChunkResponse } from "./common.js";
import { WorkerClient } from "./worker.js";

/** requests a generator worker holds at once (one generating, one waiting: no gap between them), and how many more
 * wait for it here */
const IN_FLIGHT = 2;
const QUEUED = 2;

const logger = new Logger("generator pool");

/**
 * Generator workers (generatorWorker.js) for the world worker (docs/proposals/worker-pipeline.md): it asks for chunks
 * it'll need, they're generated in parallel, off its thread, and handed to onGenerated with their column's tops. A
 * chunk asked for while it's being generated isn't asked again.
 *
 * A block column's chunks all go to the same worker (by a hash of its x, y): a generator works out a column once and
 * keeps it (the climate generator's terrain: most of the cost), so spread over the workers each would work it out
 * again. Requests wait here for their worker (IN_FLIGHT, then QUEUED each); the caller asks only where there's room
 * (hasRoom), nearest first, so the nearest go first.
 */
export class GeneratorPool {
    /** @type {Array<{port: MessagePort | null, busy: number, queue: Array<Vec3>}>} */
    #workers = [];
    /** chunk keys being generated or waiting for their worker */
    #pending = new Set();
    #onGenerated;

    /**
     * @param {number} size how many workers
     * @param {URLSearchParams} params the world worker's (the settings), with the generator's name and seed added
     * @param {(chunkPos: Vec3, chunkBlockData: import("../chunk/chunk.js").ChunkBlockData, solidTops: Int32Array) => void} onGenerated
     */
    constructor(size, params, onGenerated) {
        this.#onGenerated = onGenerated;
        for (let i = 0; i < size; i++) {
            const workerParams = new URLSearchParams(params);
            workerParams.set("workerId", `generator${i}`);
            const entry = { port: null, busy: 0, queue: [] };
            this.#workers.push(entry);
            const client = new WorkerClient(new Worker(new URL(`./generatorWorker.js?${workerParams}`, import.meta.url), { type: "module" }), logger);
            client.connect("generate").then((port) => {
                entry.port = port;
                port.onmessage = (message) => this.#onResponse(entry, GenerateChunkResponse.from(message.data));
                this.#pump(entry);
            }).catch((err) => logger.error(() => `connecting to generator ${i} failed: ${err}`));
        }
    }

    /** whether any of its workers is connected (until then nothing is generated) */
    get connected() {
        return this.#workers.some(w => w.port !== null);
    }

    /** the worker a chunk's column goes to */
    #workerFor(chunkPos) {
        const h = Math.imul(chunkPos.x, 73856093) ^ Math.imul(chunkPos.y, 19349663);
        return this.#workers[(h >>> 0) % this.#workers.length];
    }

    /**
     * Whether a chunk can be asked for now: its worker connected and not full (the rest would wait longer than the
     * caller should: it asks again next time, nearest first).
     * @param {Vec3} chunkPos
     */
    hasRoom(chunkPos) {
        const w = this.#workerFor(chunkPos);
        return w.port !== null && w.busy + w.queue.length < IN_FLIGHT + QUEUED;
    }

    /** whether a chunk is being generated (or waits for its worker) */
    isPending(key) {
        return this.#pending.has(key);
    }

    /**
     * @param {Vec3} chunkPos
     * @param {string} key its key (posToKey3)
     */
    request(chunkPos, key) {
        if (this.#pending.has(key))
            return;
        this.#pending.add(key);
        const w = this.#workerFor(chunkPos);
        w.queue.push(chunkPos);
        this.#pump(w);
    }

    /** @param {{port: MessagePort | null, busy: number, queue: Array<Vec3>}} w */
    #pump(w) {
        while (w.port !== null && w.busy < IN_FLIGHT && w.queue.length > 0) {
            w.busy++;
            GenerateChunkRequest.toMessage(new GenerateChunkRequest(w.queue.shift())).post(w.port);
        }
    }

    /**
     * @param {{port: MessagePort | null, busy: number, queue: Array<Vec3>}} worker
     * @param {GenerateChunkResponse} response
     */
    #onResponse(worker, response) {
        worker.busy--;
        const p = response.chunkPos;
        this.#pending.delete(posToKey3(p.x, p.y, p.z));
        this.#onGenerated(p, response.chunkBlockData, response.solidTops);
        this.#pump(worker);
    }
}
