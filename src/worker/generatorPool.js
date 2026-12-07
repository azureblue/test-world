import { posToKey3 } from "../chunk/chunk.js";
import { Vec3 } from "../geom.js";
import { Logger } from "../logging.js";
import { ColumnTopsRequest, ColumnTopsResponse, GenerateChunkRequest, GenerateChunkResponse } from "./common.js";
import { WorkerClient } from "./worker.js";

/** requests a generator worker holds at once (one at work, one waiting: no gap between them), and how many more wait
 * for it here */
const IN_FLIGHT = 2;
const QUEUED = 2;

const logger = new Logger("generator pool");

/**
 * A worker of the pool: its port (null until connected), the requests it has, the ones waiting for it (messages ready
 * to post).
 * @typedef {{port: MessagePort | null, busy: number, queue: Array<import("./common.js").MessageTransportData>}} PoolWorker
 */

/**
 * Generator workers (generatorWorker.js) for the world worker (docs/proposals/worker-pipeline.md), for two things it
 * needs: chunks (generated) and block columns' tops (ChunkGenerator.solidTops: its sky tops start there). They're
 * worked out in parallel, off its thread, and handed to onChunk, onColumn; one asked for while it's being worked out
 * isn't asked again.
 *
 * A block column (its chunks, its tops) always goes to the same worker (by a hash of its x, y): a generator works out a
 * column's terrain once and keeps it (the climate generator: most of the cost), so spread over the workers each would
 * work it out again. Requests wait here for their worker (IN_FLIGHT, then QUEUED each); the caller asks only where
 * there's room (hasRoom), nearest first, so the nearest go first.
 */
export class GeneratorPool {
    /** @type {Array<PoolWorker>} */
    #workers = [];
    /** chunk keys (posToKey3) and column keys ("cx,cy") being worked out or waiting for their worker */
    #pending = new Set();
    #onChunk;
    #onColumn;

    /**
     * @param {number} size how many workers
     * @param {URLSearchParams} params the world worker's (the settings), with the generator's name and seed added
     * @param {(chunkPos: Vec3, chunkBlockData: import("../chunk/chunk.js").ChunkBlockData) => void} onChunk
     * @param {(cx: number, cy: number, solidTops: Int32Array) => void} onColumn
     */
    constructor(size, params, onChunk, onColumn) {
        this.#onChunk = onChunk;
        this.#onColumn = onColumn;
        for (let i = 0; i < size; i++) {
            const workerParams = new URLSearchParams(params);
            workerParams.set("workerId", `generator${i}`);
            /** @type {PoolWorker} */
            const entry = { port: null, busy: 0, queue: [] };
            this.#workers.push(entry);
            const client = new WorkerClient(new Worker(new URL(`./generatorWorker.js?${workerParams}`, import.meta.url), { type: "module" }), logger);
            client.connect("generate").then((port) => {
                entry.port = port;
                port.onmessage = (message) => this.#onResponse(entry, message.data);
                this.#pump(entry);
            }).catch((err) => logger.error(() => `connecting to generator ${i} failed: ${err}`));
        }
    }

    /** whether any of its workers is connected (until then nothing is worked out) */
    get connected() {
        return this.#workers.some(w => w.port !== null);
    }

    /** the worker a chunk column goes to */
    #workerFor(cx, cy) {
        const h = Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663);
        return this.#workers[(h >>> 0) % this.#workers.length];
    }

    /**
     * Whether something in a chunk column can be asked for now: its worker connected and not full (the caller asks
     * again later, nearest first).
     */
    hasRoom(cx, cy) {
        const w = this.#workerFor(cx, cy);
        return w.port !== null && w.busy + w.queue.length < IN_FLIGHT + QUEUED;
    }

    /** each worker's state (a stall's report: worldWorker.js): connected, requests it has, waiting for it */
    describe() {
        return this.#workers.map((w, i) => `generator${i}: ${w.port === null ? "not connected" : "connected"}, busy ${w.busy}, queued ${w.queue.length}`).join("; ") +
            `; ${this.#pending.size} pending`;
    }

    /** the worker index a chunk column goes to (a stall's report) */
    workerIndex(cx, cy) {
        return this.#workers.indexOf(this.#workerFor(cx, cy));
    }

    /** whether a chunk (its posToKey3) or a column ("cx,cy") is being worked out, or waits for its worker */
    isPending(key) {
        return this.#pending.has(key);
    }

    /**
     * @param {Vec3} chunkPos
     * @param {string} key its key (posToKey3)
     */
    requestChunk(chunkPos, key) {
        this.#request(chunkPos.x, chunkPos.y, key, () => GenerateChunkRequest.toMessage(new GenerateChunkRequest(chunkPos)));
    }

    /** a chunk column's tops */
    requestColumn(cx, cy) {
        this.#request(cx, cy, `${cx},${cy}`, () => ColumnTopsRequest.toMessage(new ColumnTopsRequest(cx, cy)));
    }

    #request(cx, cy, key, message) {
        if (this.#pending.has(key))
            return;
        this.#pending.add(key);
        const w = this.#workerFor(cx, cy);
        w.queue.push(message());
        this.#pump(w);
    }

    /** @param {PoolWorker} w */
    #pump(w) {
        while (w.port !== null && w.busy < IN_FLIGHT && w.queue.length > 0) {
            w.busy++;
            w.queue.shift().post(w.port);
        }
    }

    /**
     * @param {PoolWorker} worker
     * @param {any} data a GenerateChunkResponse's or a ColumnTopsResponse's
     */
    #onResponse(worker, data) {
        worker.busy--;
        if (ColumnTopsResponse.isType(data)) {
            const { cx, cy, solidTops } = ColumnTopsResponse.from(data);
            this.#pending.delete(`${cx},${cy}`);
            this.#onColumn(cx, cy, solidTops);
        } else {
            const { chunkPos: p, chunkBlockData } = GenerateChunkResponse.from(data);
            this.#pending.delete(posToKey3(p.x, p.y, p.z));
            this.#onChunk(p, chunkBlockData);
        }
        this.#pump(worker);
    }
}
