import { ChunkBlockData, ChunkData } from "../chunk/chunk.js";
import { ChunkDataExtTransfer } from "../chunk/extChunk.js";
import { Vec3 } from "../geom.js";
import { MeshData } from "../mesh/mesh.js";
import { UIntMeshDataTransfer } from "../mesh/uIntMesh.js";

export const CHUNK_DATA_TRANSFER = new ChunkDataExtTransfer();
export const MESH_DATA_TRANSFER = new UIntMeshDataTransfer();

export class CompletablePromise {
    #promise;
    #resolve;
    #reject;

    constructor() {
        this.#promise = new Promise((resolve, reject) => {
            this.#resolve = resolve;
            this.#reject = reject;
        });
    }

    resolve(value) {
        this.#resolve(value);
    }

    reject(reason) {
        this.#reject(reason);
    }

    then(a, b) {
        return this.#promise.then(a, b);
    }

    catch(a) {
        return this.#promise.catch(a);
    }

    finally(a) {
        return this.#promise.finally(a);
    }
}

export class MessageTransportData {

    /**
     * @param {string} type - The type of the message.
     * @param {any} data - The data associated with the message.
     * @param {Array} transferList - The list of transferable objects.
     */
    constructor(type, data, transferList = []) {
        this.message = {
            type: type,
            data: data
        };
        this.type = type;
        this.data = data;
        this.transferList = transferList;
    }

    /**
     * @param {Window | Worker | MessagePort} target - The target to post the message to.
     */
    post(target) {
        target.postMessage(this.message, {
            transfer: this.transferList
        });
    }

    static create(type, data, transferList = []) {
        return new MessageTransportData(type, data, transferList);
    }
}

/**
 * Utility function to check if a message is of the expected type.
 * @param {function} messageClass - The class of the expected message.
 * @param {MessageEvent} message - The message event to check.
 * @throws Will throw an error if the message type does not match the expected type.
 */
function checkType(messageClass, message) {
    if (message.type !== messageClass.type) {
        throw new Error(`Invalid message type for ${messageClass.name}: ${message?.type}`);
    }
}

/**
 * Base class of protocol messages. Subclasses define `static get type()`, `static toMessage(obj)`, which builds
 * a {@link MessageTransportData} with the transfer list, and `static from(message)`, which parses a received message.
 */
export class WorkerMessage {
    static isType(message) {
        return message.type === this.type;
    }
}



export class WorkerReady extends WorkerMessage {
    static get type() {
        return "worker_ready";
    }

    /**
     * @param {string} workerId - The identifier for the worker.
     * @param {Array} supportedEndpoints - The list of supported endpoints.
     */
    constructor(workerId, supportedEndpoints = []) {
        super();
        this.workerId = workerId;
        this.supportedEndpoints = supportedEndpoints;
    }

    static toMessage(workerReadyMessage) {
        return MessageTransportData.create(WorkerReady.type, { workerId: workerReadyMessage.workerId, supportedEndpoints: workerReadyMessage.supportedEndpoints });
    }

    /**
     * @param {MessageEvent} message
     * @returns {WorkerReady}
     */
    static from(message) {
        checkType(this, message);
        const data = message.data;
        return new WorkerReady(data.workerId, data.supportedEndpoints);
    }
}

export class WorkerConnectRequest extends WorkerMessage {
    static get type() {
        return "worker_connect_request";
    }

    constructor(endpointName, connectionId, port) {
        super();
        this.endpointName = endpointName;
        this.connectionId = connectionId;
        this.port = port;
    }

    static toMessage(workerConnectRequest) {
        return MessageTransportData.create(WorkerConnectRequest.type, {
            endpointName: workerConnectRequest.endpointName,
            connectionId: workerConnectRequest.connectionId,
            port: workerConnectRequest.port
        }, [workerConnectRequest.port]);
    }

    /**
     * @param {MessageEvent} message
     * @returns {WorkerConnectRequest}
     */
    static from(message) {
        checkType(this, message);
        const data = message.data;
        return new WorkerConnectRequest(data.endpointName, data.connectionId, data.port);
    }
}

export class WorkerConnectAck extends WorkerMessage {
    static get type() {
        return "worker_connect_ack";
    }

    constructor(endpointName, connectionId) {
        super();
        this.endpointName = endpointName;
        this.connectionId = connectionId;
    }

    static toMessage(workerConnectAckMessage) {
        return MessageTransportData.create(WorkerConnectAck.type, { endpointName: workerConnectAckMessage.endpointName, connectionId: workerConnectAckMessage.connectionId });
    }

    /**
     * @param {MessageEvent} message
     * @returns {WorkerConnectAck}
     */
    static from(message) {
        checkType(this, message);
        const data = message.data;
        return new WorkerConnectAck(data.endpointName, data.connectionId);
    }
}

export class WorkerConnectReject extends WorkerMessage {
    static get type() {
        return "worker_connect_reject";
    }

    constructor(endpointName, connectionId, reason) {
        super();
        this.endpointName = endpointName;
        this.connectionId = connectionId;
        this.reason = reason;
    }

    static toMessage(workerConnectRejectMessage) {
        return MessageTransportData.create(WorkerConnectReject.type, {
            endpointName: workerConnectRejectMessage.endpointName,
            connectionId: workerConnectRejectMessage.connectionId,
            reason: workerConnectRejectMessage.reason
        });
    }

    /**
     * @param {MessageEvent} message
     * @returns {WorkerConnectReject}
     */
    static from(message) {
        checkType(this, message);
        const data = message.data;
        return new WorkerConnectReject(data.endpointName, data.connectionId, data.reason);
    }
}


export class ChunkRequest extends WorkerMessage {

    static get type() {
        return "chunk_request";
    }

    /**
     * @param {Vec3} chunkPos - The position of the chunk to be generated.
     * @param {number} requestId - Returned in the {@link ChunkResponse}, lets the requester drop responses to outdated requests.
     */
    constructor(chunkPos, requestId) {
        super();
        this.chunkPos = chunkPos;
        this.requestId = requestId;
    }

    static toMessage(chunkRequest) {
        return new MessageTransportData(ChunkRequest.type, { chunkPos: chunkRequest.chunkPos, requestId: chunkRequest.requestId });
    }

    /**
     * Creates a ChunkRequest from a given message event.
     * @param {MessageEvent} message - The message event containing the chunk request data.
     * @returns {ChunkRequest} A new instance of ChunkRequest.
     * @throws Will throw an error if the message type is not "chunkRequest".
     */
    static from(message) {
        checkType(this, message);
        const data = message.data;
        return new ChunkRequest(toVec3(data.chunkPos), data.requestId);
    }
}


/**
 * A chunk's data and mesh from the world worker: the response to a {@link ChunkRequest}, or an update after the
 * chunk changed (edits, flowing water). Either way a consistent snapshot of the chunk; a newer version replaces an
 * older one.
 */
export class ChunkResponse extends WorkerMessage {

    static get type() {
        return "chunk_response";
    }

    /**
     * @param {Vec3} chunkPos - The position of the generated chunk.
     * @param {ChunkData} chunkData - Chunk data to transfer.
     * @param {ChunkMesh} chunkMesh - Mesh data to transfer.
     * @param {number} requestId - The id of the {@link ChunkRequest} this responds to, 0 for an update.
     * @param {number} version - Increases with every chunk message the worker sends.
     * @param {number} editAck - The seq of the last {@link BlockEdit} the worker applied before this snapshot.
     * @param {Uint8Array | null} light - The light the mesh was made with (world/lighting.js), null: full sky light (or
     *   dark, see dark); the client's quick meshes of its edits use it until the next message.
     * @param {boolean} dark - With light null: the chunk with its border all solid, its light darkness (not full sky
     *   light), for the quick mesh of a cave dug into it.
     */
    constructor(chunkPos, chunkData, chunkMesh, requestId, version, editAck, light = null, dark = false) {
        super();
        this.chunkPos = chunkPos;
        this.chunkData = chunkData;
        this.chunkMesh = chunkMesh;
        this.requestId = requestId;
        this.version = version;
        this.editAck = editAck;
        this.light = light;
        this.dark = dark;
    }

    static toMessage(chunkResponse) {
        const tMeshData = MESH_DATA_TRANSFER.transfer(chunkResponse.chunkMesh);
        const tChunkData = CHUNK_DATA_TRANSFER.transfer(chunkResponse.chunkData);
        const light = chunkResponse.light;
        return new MessageTransportData(ChunkResponse.type, {
            chunkPos: chunkResponse.chunkPos, chunkData: tChunkData.data, chunkMesh: tMeshData.data,
            requestId: chunkResponse.requestId, version: chunkResponse.version, editAck: chunkResponse.editAck, light,
            dark: chunkResponse.dark
        }, [...tChunkData.transferList, ...tMeshData.transferList, ...(light === null ? [] : [light.buffer])]);
    }

    /**
     * Creates a ChunkResponse from a given message event.
     * @param {MessageEvent} message - The message event containing the chunk response data.
     * @returns {ChunkResponse} A new instance of ChunkResponse.
     * @throws Will throw an error if the message type is not "chunk_response".
     */
    static from(message) {
        checkType(this, message);
        const data = message.data;
        return new ChunkResponse(toVec3(data.chunkPos),
            CHUNK_DATA_TRANSFER.createFrom(data.chunkData),
            MESH_DATA_TRANSFER.createFrom(data.chunkMesh),
            data.requestId, data.version, data.editAck, data.light ?? null, data.dark ?? false);
    }
}

/**
 * A chunk from the world server (worker/worldServer.js) to a client worker (worker/clientWorker.js): a ChunkResponse
 * without the mesh (the client worker meshes it: its data has its 1 block border from the neighbours, its light the
 * border's too).
 */
export class ServerChunk extends WorkerMessage {

    static get type() {
        return "server_chunk";
    }

    /**
     * @param {Vec3} chunkPos
     * @param {ChunkData} chunkData
     * @param {number} requestId the ChunkRequest's, 0 for an update
     * @param {number} version
     * @param {number} editAck
     * @param {Uint8Array | null} light
     * @param {boolean} dark
     */
    constructor(chunkPos, chunkData, requestId, version, editAck, light = null, dark = false) {
        super();
        this.chunkPos = chunkPos;
        this.chunkData = chunkData;
        this.requestId = requestId;
        this.version = version;
        this.editAck = editAck;
        this.light = light;
        this.dark = dark;
    }

    static toMessage(chunk) {
        const tChunkData = CHUNK_DATA_TRANSFER.transfer(chunk.chunkData);
        const light = chunk.light;
        return new MessageTransportData(ServerChunk.type, {
            chunkPos: chunk.chunkPos, chunkData: tChunkData.data, requestId: chunk.requestId, version: chunk.version,
            editAck: chunk.editAck, light, dark: chunk.dark
        }, [...tChunkData.transferList, ...(light === null ? [] : [light.buffer])]);
    }

    /**
     * @param {MessageEvent} message
     * @returns {ServerChunk}
     */
    static from(message) {
        checkType(this, message);
        const data = message.data;
        return new ServerChunk(toVec3(data.chunkPos), CHUNK_DATA_TRANSFER.createFrom(data.chunkData), data.requestId, data.version, data.editAck,
            data.light ?? null, data.dark ?? false);
    }
}

/**
 * The chunk the camera is in and the load range. The world worker processes pending requests nearest to this chunk
 * first and drops pending requests out of the range, by the same rule the requester uses to drop chunks that are
 * not loaded yet, so no cancel message is needed for them.
 */
export class ChunkLoadCenter extends WorkerMessage {

    static get type() {
        return "chunk_load_center";
    }

    /**
     * @param {Vec3} chunkPos - The chunk the camera is in.
     * @param {number} rangeSq - Squared load range in chunks; requests with a larger squared distance are dropped.
     */
    constructor(chunkPos, rangeSq) {
        super();
        this.chunkPos = chunkPos;
        this.rangeSq = rangeSq;
    }

    static toMessage(chunkLoadCenter) {
        return MessageTransportData.create(ChunkLoadCenter.type, { chunkPos: chunkLoadCenter.chunkPos, rangeSq: chunkLoadCenter.rangeSq });
    }

    /**
     * @param {MessageEvent} message
     * @returns {ChunkLoadCenter}
     */
    static from(message) {
        checkType(this, message);
        return new ChunkLoadCenter(toVec3(message.data.chunkPos), message.data.rangeSq);
    }
}

/**
 * Cancels pending {@link ChunkRequest}s. Requests the loader already processed are answered anyway,
 * the requester drops those responses by request id.
 */
export class ChunkCancel extends WorkerMessage {

    static get type() {
        return "chunk_cancel";
    }

    /**
     * @param {Array<number>} requestIds - Ids of the requests to cancel.
     */
    constructor(requestIds) {
        super();
        this.requestIds = requestIds;
    }

    static toMessage(chunkCancel) {
        return MessageTransportData.create(ChunkCancel.type, { requestIds: chunkCancel.requestIds });
    }

    /**
     * @param {MessageEvent} message
     * @returns {ChunkCancel}
     */
    static from(message) {
        checkType(this, message);
        return new ChunkCancel(message.data.requestIds);
    }
}

export class GenerateChunkRequest extends WorkerMessage {

    static get type() {
        return "generate_chunk_request";
    }

    /**
     * @param {Vec3} chunkPos - The position of the chunk to generate.
     */
    constructor(chunkPos) {
        super();
        this.chunkPos = chunkPos;
    }

    static toMessage(generateChunkRequest) {
        return MessageTransportData.create(GenerateChunkRequest.type, { chunkPos: generateChunkRequest.chunkPos });
    }

    /**
     * @param {MessageEvent} message
     * @returns {GenerateChunkRequest}
     */
    static from(message) {
        checkType(this, message);
        return new GenerateChunkRequest(toVec3(message.data.chunkPos));
    }
}

export class GenerateChunkResponse extends WorkerMessage {

    static get type() {
        return "generate_chunk_response";
    }

    /**
     * @param {Vec3} chunkPos - The position of the generated chunk.
     * @param {ChunkBlockData} chunkBlockData - Generated blocks, transferred.
     */
    constructor(chunkPos, chunkBlockData) {
        super();
        this.chunkPos = chunkPos;
        this.chunkBlockData = chunkBlockData;
    }

    static toMessage(generateChunkResponse) {
        const buffer = generateChunkResponse.chunkBlockData.data.buffer;
        return MessageTransportData.create(GenerateChunkResponse.type,
            { chunkPos: generateChunkResponse.chunkPos, chunkBlockData: buffer },
            [buffer]);
    }

    /**
     * @param {MessageEvent} message
     * @returns {GenerateChunkResponse}
     */
    static from(message) {
        checkType(this, message);
        const data = message.data;
        return new GenerateChunkResponse(toVec3(data.chunkPos), new ChunkBlockData(new Uint32Array(data.chunkBlockData)));
    }
}

/**
 * World worker -> generator worker: a block column's tops (ChunkGenerator.solidTops: where its terrain and trees top
 * out; the world worker's sky tops start there).
 */
export class ColumnTopsRequest extends WorkerMessage {

    static get type() {
        return "column_tops_request";
    }

    /**
     * @param {number} cx - The chunk column.
     * @param {number} cy
     */
    constructor(cx, cy) {
        super();
        this.cx = cx;
        this.cy = cy;
    }

    static toMessage(request) {
        return MessageTransportData.create(ColumnTopsRequest.type, { cx: request.cx, cy: request.cy });
    }

    /**
     * @param {MessageEvent} message
     * @returns {ColumnTopsRequest}
     */
    static from(message) {
        checkType(this, message);
        return new ColumnTopsRequest(message.data.cx, message.data.cy);
    }
}

export class ColumnTopsResponse extends WorkerMessage {

    static get type() {
        return "column_tops_response";
    }

    /**
     * @param {number} cx - The chunk column.
     * @param {number} cy
     * @param {Int32Array} solidTops - Its tops (index y * 32 + x), transferred.
     */
    constructor(cx, cy, solidTops) {
        super();
        this.cx = cx;
        this.cy = cy;
        this.solidTops = solidTops;
    }

    static toMessage(response) {
        return MessageTransportData.create(ColumnTopsResponse.type, { cx: response.cx, cy: response.cy, solidTops: response.solidTops },
            [response.solidTops.buffer]);
    }

    /**
     * @param {MessageEvent} message
     * @returns {ColumnTopsResponse}
     */
    static from(message) {
        checkType(this, message);
        return new ColumnTopsResponse(message.data.cx, message.data.cy, message.data.solidTops);
    }
}

export class MeshChunkRequest extends WorkerMessage {

    static get type() {
        return "mesh_chunk_request";
    }

    /**
     * @param {Vec3} chunkPos - The position of the chunk to mesh.
     * @param {ChunkData} chunkData - Chunk data with borders, transferred.
     * @param {number} [requestId] - Returned in the {@link MeshChunkResponse}.
     */
    constructor(chunkPos, chunkData, requestId = 0) {
        super();
        this.chunkPos = chunkPos;
        this.chunkData = chunkData;
        this.requestId = requestId;
    }

    static toMessage(meshChunkRequest) {
        const tChunkData = CHUNK_DATA_TRANSFER.transfer(meshChunkRequest.chunkData);
        return MessageTransportData.create(MeshChunkRequest.type,
            { chunkPos: meshChunkRequest.chunkPos, chunkData: tChunkData.data, requestId: meshChunkRequest.requestId },
            tChunkData.transferList);
    }

    /**
     * @param {MessageEvent} message
     * @returns {MeshChunkRequest}
     */
    static from(message) {
        checkType(this, message);
        const data = message.data;
        return new MeshChunkRequest(toVec3(data.chunkPos), CHUNK_DATA_TRANSFER.createFrom(data.chunkData), data.requestId);
    }
}

/**
 * The mesher sends the chunk data back together with the mesh, so the requester can forward it
 * (for example to the main thread) without keeping a copy while the chunk is being meshed.
 */
export class MeshChunkResponse extends WorkerMessage {

    static get type() {
        return "mesh_chunk_response";
    }

    /**
     * @param {Vec3} chunkPos - The position of the meshed chunk.
     * @param {MeshData} meshData - Mesh data, transferred.
     * @param {ChunkData} chunkData - The chunk data the mesh was created from, transferred back.
     * @param {number} [requestId] - The id of the {@link MeshChunkRequest} this responds to.
     */
    constructor(chunkPos, meshData, chunkData, requestId = 0) {
        super();
        this.chunkPos = chunkPos;
        this.meshData = meshData;
        this.chunkData = chunkData;
        this.requestId = requestId;
    }

    static toMessage(meshChunkResponse) {
        const tMeshData = MESH_DATA_TRANSFER.transfer(meshChunkResponse.meshData);
        const tChunkData = CHUNK_DATA_TRANSFER.transfer(meshChunkResponse.chunkData);
        return MessageTransportData.create(MeshChunkResponse.type, {
            chunkPos: meshChunkResponse.chunkPos, meshData: tMeshData.data, chunkData: tChunkData.data,
            requestId: meshChunkResponse.requestId
        }, [...tMeshData.transferList, ...tChunkData.transferList]);
    }

    /**
     * @param {MessageEvent} message
     * @returns {MeshChunkResponse}
     */
    static from(message) {
        checkType(this, message);
        const data = message.data;
        return new MeshChunkResponse(toVec3(data.chunkPos),
            MESH_DATA_TRANSFER.createFrom(data.meshData),
            CHUNK_DATA_TRANSFER.createFrom(data.chunkData),
            data.requestId);
    }
}

/**
 * A block change, sent to the world worker so it applies it to its cached data and to every later generation
 * of the chunk (the edit survives reloads, and neighbours get it in their border data).
 */
export class BlockEdit extends WorkerMessage {

    static get type() {
        return "block_edit";
    }

    /**
     * @param {Vec3} blockPos - Block position in chunk space (z is the height).
     * @param {number} value - The new block.
     * @param {number} seq - Increases with every edit the client sends, see {@link ChunkResponse#editAck}.
     */
    constructor(blockPos, value, seq) {
        super();
        this.blockPos = blockPos;
        this.value = value;
        this.seq = seq;
    }

    static toMessage(blockEdit) {
        return MessageTransportData.create(BlockEdit.type, { blockPos: blockEdit.blockPos, value: blockEdit.value, seq: blockEdit.seq });
    }

    /**
     * @param {MessageEvent} message
     * @returns {BlockEdit}
     */
    static from(message) {
        checkType(this, message);
        return new BlockEdit(toVec3(message.data.blockPos), message.data.value, message.data.seq);
    }
}

/**
 * Asks the world worker to save the chunks changed since its last save now (it also saves them every
 * Settings.world.saveInterval); answered with a {@link WorldSaved} of the same seq once they're written.
 */
export class WorldSave extends WorkerMessage {

    static get type() {
        return "world_save";
    }

    /** @param {number} seq - Increases with every save asked for, the answer has it. */
    constructor(seq) {
        super();
        this.seq = seq;
    }

    static toMessage(worldSave) {
        return MessageTransportData.create(WorldSave.type, { seq: worldSave.seq });
    }

    /**
     * @param {MessageEvent} message
     * @returns {WorldSave}
     */
    static from(message) {
        checkType(this, message);
        return new WorldSave(message.data.seq);
    }
}

/**
 * The world worker's answer to a {@link WorldSave}: the chunks changed before it are written (or the save failed).
 */
export class WorldSaved extends WorkerMessage {

    static get type() {
        return "world_saved";
    }

    /**
     * @param {number} seq - The {@link WorldSave}'s.
     * @param {number} chunks - How many chunks were written.
     * @param {string | null} error - Why the save failed, null if it didn't.
     */
    constructor(seq, chunks, error) {
        super();
        this.seq = seq;
        this.chunks = chunks;
        this.error = error;
    }

    static toMessage(worldSaved) {
        return MessageTransportData.create(WorldSaved.type, { seq: worldSaved.seq, chunks: worldSaved.chunks, error: worldSaved.error });
    }

    /**
     * @param {MessageEvent} message
     * @returns {WorldSaved}
     */
    static from(message) {
        checkType(this, message);
        return new WorldSaved(message.data.seq, message.data.chunks, message.data.error);
    }
}

/**
 * World worker -> client, after each simulation tick: the entities' state (entities/entities.js: ENTITY_FLOATS each:
 * id, kind, feet position, yaw, head pitch, what it's doing, its speed); the ones missing are gone.
 */
export class EntityUpdate extends WorkerMessage {

    static get type() {
        return "entity_update";
    }

    /**
     * @param {Float64Array} entities
     * @param {number} tick - The worker's tick it's from.
     */
    constructor(entities, tick) {
        super();
        this.entities = entities;
        this.tick = tick;
    }

    static toMessage(update) {
        return MessageTransportData.create(EntityUpdate.type, { entities: update.entities, tick: update.tick }, [update.entities.buffer]);
    }

    /**
     * @param {MessageEvent} message
     * @returns {EntityUpdate}
     */
    static from(message) {
        checkType(this, message);
        return new EntityUpdate(message.data.entities, message.data.tick);
    }
}

/**
 * A client's player's box for the world worker (its entities bump into it: docs/proposals/entities.md): feet position,
 * width, height. Sent when it moves.
 */
/**
 * Where a new player starts (ChunkGenerator.startPoint): the page asks with point null, the world worker answers.
 */
export class StartPoint extends WorkerMessage {

    static get type() {
        return "start_point";
    }

    /** @param {{x: number, y: number, z: number} | null} point the feet; null: asking, or anywhere */
    constructor(point) {
        super();
        this.point = point;
    }

    static toMessage(start) {
        return MessageTransportData.create(StartPoint.type, { point: start.point });
    }

    /**
     * @param {MessageEvent} message
     * @returns {StartPoint}
     */
    static from(message) {
        checkType(this, message);
        return new StartPoint(message.data.point);
    }
}

/**
 * Changes the world worker made that the page shows in step with the entities (world/fallingBlocks.js: a block becoming
 * a falling one, a falling one becoming a block), from one tick: each the block's cell, its old and new value, the
 * falling one (WORLD_CHANGE_FLOATS each: start 1 or 0, id, x, y, z, old, value, block). The version: the chunk updates'
 * then (a chunk update newer than it has them).
 */
export class WorldChange extends WorkerMessage {

    static get type() {
        return "world_change";
    }

    /**
     * @param {Float64Array} changes
     * @param {number} tick the worker's tick they're from
     * @param {number} version
     */
    constructor(changes, tick, version) {
        super();
        this.changes = changes;
        this.tick = tick;
        this.version = version;
    }

    static toMessage(change) {
        return MessageTransportData.create(WorldChange.type, { changes: change.changes, tick: change.tick, version: change.version }, [change.changes.buffer]);
    }

    /**
     * @param {MessageEvent} message
     * @returns {WorldChange}
     */
    static from(message) {
        checkType(this, message);
        return new WorldChange(message.data.changes, message.data.tick, message.data.version);
    }
}

/** floats per change in a WorldChange */
export const WORLD_CHANGE_FLOATS = 8;

/**
 * The world's time (the world server's: its ticks; seconds since the first noon, sun.js DayCycle), sent now and then:
 * the page shows it, moved on by its own clock in between (paused, the world's time goes on as the world does).
 */
export class WorldTime extends WorkerMessage {

    static get type() {
        return "world_time";
    }

    /** @param {number} seconds */
    constructor(seconds) {
        super();
        this.seconds = seconds;
    }

    static toMessage(time) {
        return MessageTransportData.create(WorldTime.type, { seconds: time.seconds });
    }

    /**
     * @param {MessageEvent} message
     * @returns {WorldTime}
     */
    static from(message) {
        checkType(this, message);
        return new WorldTime(message.data.seconds);
    }
}

export class PlayerBox extends WorkerMessage {

    static get type() {
        return "player_box";
    }

    constructor(x, y, z, width, height) {
        super();
        this.x = x;
        this.y = y;
        this.z = z;
        this.width = width;
        this.height = height;
    }

    static toMessage(box) {
        return MessageTransportData.create(PlayerBox.type, { x: box.x, y: box.y, z: box.z, width: box.width, height: box.height });
    }

    /**
     * @param {MessageEvent} message
     * @returns {PlayerBox}
     */
    static from(message) {
        checkType(this, message);
        const d = message.data;
        return new PlayerBox(d.x, d.y, d.z, d.width, d.height);
    }
}

/**
 * Structured clone drops the prototype, so positions arrive as plain objects.
 * @param {{x: number, y: number, z: number}} pos
 * @returns {Vec3}
 */
function toVec3(pos) {
    return new Vec3(pos.x, pos.y, pos.z);
}
