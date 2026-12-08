import { Vec3 } from "../geom.js";
import { Logger } from "../logging.js";
import { settingsParams } from "../settings.js";
import { Resources } from "../utils.js";
import { BlockEdit, ChunkCancel, ChunkLoadCenter, ChunkRequest, ChunkResponse, EntityUpdate, MessageTransportData, PlayerBox, StartPoint, WorldChange, WorldSave, WorldSaved, WorldTime } from "../worker/common.js";
import { WorkerClient } from "../worker/worker.js";
import { ChunkEntry } from "./chunkEntry.js";

const logger = new Logger("WorldClient");

/**
 * The main thread's side of the world: its client worker (worker/clientWorker.js: the world server, worker/worldServer.js,
 * behind it, which owns the world; the client worker meshes its chunks): chunk requests and their
 * ids, cancels, edits and the load center go out, chunk responses and updates come in. Messages posted before the
 * worker is connected are sent in order once it is.
 */
export class WorldClient {
    #workerClient;
    /** @type {MessagePort} */
    #port = null;
    /** @type {Array<MessageTransportData>} */
    #initialMessageQueue = [];
    #nextRequestId = 1;
    #nextEditSeq = 1;
    #nextSaveSeq = 1;
    /** saves asked for and not answered: seq -> what waits for the answer
     * @type {Map<number, {resolve: (chunks: number) => void, reject: (err: Error) => void}>} */
    #saves = new Map();
    /** gets the entities' updates (EntityUpdate: their state, entities/entities.js; the worker's tick), null: dropped
     * @type {((entities: Float64Array, tick: number) => void) | null} */
    onEntities = null;
    /** gets the worker's changes shown in step with the entities (WorldChange: falling blocks)
     * @type {((change: WorldChange) => void) | null} */
    onWorldChange = null;
    /** gets the world's time (WorldTime: seconds since the first noon)
     * @type {((seconds: number) => void) | null} */
    onWorldTime = null;

    /**
     * @param {(response: ChunkResponse) => void} onChunk
     */
    constructor(onChunk) {
        // the settings changed from their defaults (URL parameters, overrideSettings), so the worker has the same
        const params = settingsParams();
        params.set("workerId", "client0");
        // the client worker (its world server behind it: docs/proposals/multiplayer.md)
        this.#workerClient = new WorkerClient(
            new Worker(Resources.relativeToRoot(`./worker/clientWorker.js?${params}`), { type: "module" }),
            logger
        );
        this.#workerClient.connect("world").then((messagePort) => {
            logger.info(() => "connected to the client worker");
            this.#port = messagePort;
            this.#port.onmessage = (message) => {
                if (WorldSaved.isType(message.data))
                    this.#onSaved(WorldSaved.from(message.data));
                else if (StartPoint.isType(message.data))
                    this.#onStartPoint(StartPoint.from(message.data).point);
                else if (WorldChange.isType(message.data))
                    this.onWorldChange?.(WorldChange.from(message.data));
                else if (WorldTime.isType(message.data))
                    this.onWorldTime?.(WorldTime.from(message.data).seconds);
                else if (EntityUpdate.isType(message.data)) {
                    const update = EntityUpdate.from(message.data);
                    this.onEntities?.(update.entities, update.tick);
                }
                else
                    onChunk(ChunkResponse.from(message.data));
            };
            for (const message of this.#initialMessageQueue)
                message.post(this.#port);
            this.#initialMessageQueue = [];
        }).catch((err) => logger.error(() => `connecting to the world worker failed: ${err}`));
    }

    /**
     * Requests the chunk under a new request id.
     * @param {ChunkEntry} entry
     */
    request(entry) {
        entry.requestId = this.#nextRequestId++;
        this.#post(ChunkRequest.toMessage(new ChunkRequest(entry.position, entry.requestId)));
    }

    /**
     * Drops pending requests (ids of requests already processed or unknown are ignored).
     * @param {Array<number>} requestIds
     */
    cancel(requestIds) {
        this.#post(ChunkCancel.toMessage(new ChunkCancel(requestIds)));
    }

    /**
     * Sends an edit. The worker applies it before the requests posted after it.
     * @param {Vec3} blockPos chunk space block position
     * @param {number} value
     * @returns {number} the edit's seq, see {@link ChunkResponse#editAck}
     */
    edit(blockPos, value) {
        const seq = this.#nextEditSeq++;
        this.#post(BlockEdit.toMessage(new BlockEdit(blockPos, value, seq)));
        return seq;
    }

    /**
     * Pending requests nearest to the center are loaded first, the ones farther than the range dropped; the range is
     * also where the worker simulates.
     * @param {Vec3} chunkPos
     * @param {number} rangeSq
     */
    setCenter(chunkPos, rangeSq) {
        this.#post(ChunkLoadCenter.toMessage(new ChunkLoadCenter(chunkPos, rangeSq)));
    }

    /**
     * Its player's box, for the worker's entities to bump into (docs/proposals/entities.md).
     * @param {PlayerBox} box
     */
    setPlayer(box) {
        this.#post(PlayerBox.toMessage(box));
    }

    /** the answers waiting for the worker's start point (startPoint) */
    #startWaiting = [];

    /**
     * Where a new player starts: the world's generator's (ChunkGenerator.startPoint), asked of the worker.
     * @returns {Promise<{x: number, y: number, z: number} | null>} the feet; null: anywhere
     */
    startPoint() {
        return new Promise((resolve) => {
            this.#startWaiting.push(resolve);
            this.#post(StartPoint.toMessage(new StartPoint(null)));
        });
    }

    #onStartPoint(point) {
        this.#startWaiting.shift()?.(point);
    }

    /**
     * Asks the worker to save the world's changed chunks now (a saved world; for one that isn't, it answers at once).
     * The edits sent before are in it.
     * @returns {Promise<number>} the chunks written
     */
    save() {
        const seq = this.#nextSaveSeq++;
        return new Promise((resolve, reject) => {
            this.#saves.set(seq, { resolve, reject });
            this.#post(WorldSave.toMessage(new WorldSave(seq)));
        });
    }

    /** @param {WorldSaved} saved */
    #onSaved(saved) {
        const waiting = this.#saves.get(saved.seq);
        this.#saves.delete(saved.seq);
        if (saved.error === null)
            waiting?.resolve(saved.chunks);
        else
            waiting?.reject(new Error(saved.error));
    }

    /** @param {MessageTransportData} message */
    #post(message) {
        if (this.#port === null)
            this.#initialMessageQueue.push(message);
        else
            message.post(this.#port);
    }
}
