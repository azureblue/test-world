import { Logger } from "../logging.js";
import { UIntExtWasmMesher } from "../mesh/uIntWasmMesher.js";
import { Settings } from "../settings.js";
import { ChunkCancel, ChunkLoadCenter, ChunkResponse, ServerChunk } from "./common.js";
import { WorkerClient, WorkerServer } from "./worker.js";

// A player's client worker (docs/proposals/multiplayer.md): between its page and the world server (worker/worldServer.js,
// the world). To the page it's the world: the same messages both ways; the server's chunks (ServerChunk: blocks with
// their border, light) meshed here and sent on as ChunkResponse with their mesh, everything else passed through as it is.
// In single player the server is its own worker here (a port between them); later a WebSocket to a server elsewhere.
// Settings come from the same URL parameters as the page's (passed on to the server too).

const params = new URL(self.location.href).searchParams;
const workerId = params.get("workerId");
const logger = new Logger("client worker " + workerId);

const meshOptions = { cutout: Settings.render.cutoutLeaves, cutoutBuried: Settings.render.cutoutBuriedLeaves };
const mesher = await (Settings.world.fastMesher ? UIntExtWasmMesher.createFastMesher(meshOptions) : UIntExtWasmMesher.createMesher(meshOptions));

// the world server: a worker of this one (single player), the same settings, its own id
const serverParams = new URLSearchParams(params);
serverParams.set("workerId", "server0");
const server = new WorkerClient(new Worker(new URL(`./worldServer.js?${serverParams}`, import.meta.url), { type: "module" }), logger);

/**
 * A page's connection's link to the server: its port there once connected, the page's messages that came before; the
 * page's load center and range, its cancelled requests (read as they pass: a server chunk the page would drop isn't
 * meshed, see toPage).
 * @typedef {{port: MessagePort | null, waiting: Array<any>, center: {x: number, y: number, z: number} | null, rangeSq: number,
 *   cancelled: Set<number>}} Link
 */

const workerServer = new WorkerServer(self, workerId, {

    world: {
        /**
         * A page connected: a connection of its own to the server, the server's messages to the page (its chunks
         * meshed first).
         * @param {import("./worker.js").WorkerConnection} connection
         */
        onConnect: (connection) => {
            /** @type {Link} */
            const link = { port: null, waiting: [], center: null, rangeSq: Infinity, cancelled: new Set() };
            connection.state = link;
            server.connect("world").then((port) => {
                port.onmessage = (message) => toPage(message.data, connection);
                link.port = port;
                for (const data of link.waiting)
                    port.postMessage(data);
                link.waiting = [];
            }).catch((err) => logger.error(() => `connecting to the world server failed: ${err}`));
        },

        /**
         * A page's message: on to the server as it is (kept until connected).
         * @param {any} data
         * @param {import("./worker.js").WorkerConnection} connection
         */
        onMessage: (data, connection) => {
            /** @type {Link} */
            const link = connection.state;
            if (ChunkLoadCenter.isType(data)) {
                const center = ChunkLoadCenter.from(data);
                link.center = center.chunkPos;
                link.rangeSq = center.rangeSq;
            } else if (ChunkCancel.isType(data)) {
                for (const id of ChunkCancel.from(data).requestIds)
                    link.cancelled.add(id);
            }
            if (link.port === null)
                link.waiting.push(data);
            else
                link.port.postMessage(data);
        }
    }
});

/**
 * A server's message to its page: a chunk meshed (ChunkResponse with its mesh), anything else as it is. A requested
 * chunk the page would drop isn't meshed nor sent: its request cancelled, or out of the load range (the page's and the
 * server's rule for requests: further than rangeSq from its center). The server makes chunks faster than they're meshed
 * here (it doesn't mesh): ones left behind (the player moving on) would wait in line before the ones needed. Never an
 * update (requestId 0): the page keeps chunks past the load range (its retain distance), they must stay current. (A
 * dropped one's edit acknowledgement: the next chunk message has a newer one.)
 */
function toPage(data, connection) {
    if (!ServerChunk.isType(data)) {
        connection.port.postMessage(data);
        return;
    }
    const start = performance.now();
    const chunk = ServerChunk.from(data);
    /** @type {Link} */
    const link = connection.state, p = chunk.chunkPos, c = link.center;
    if (chunk.requestId !== 0 && (link.cancelled.delete(chunk.requestId) ||
        (c !== null && (p.x - c.x) ** 2 + (p.y - c.y) ** 2 + (p.z - c.z) ** 2 > link.rangeSq))) {
        logger.debug(() => `chunk (${p.x}, ${p.y}, ${p.z}) dropped: out of range or cancelled`);
        return;
    }
    const mesh = mesher.createMesh(chunk.chunkPos, chunk.chunkData, chunk.light);
    ChunkResponse.toMessage(new ChunkResponse(chunk.chunkPos, chunk.chunkData, mesh, chunk.requestId, chunk.version, chunk.editAck, chunk.light,
        chunk.dark)).post(connection.port);
    logger.debug(() => `meshed chunk (${chunk.chunkPos.x}, ${chunk.chunkPos.y}, ${chunk.chunkPos.z}) in ${(performance.now() - start).toFixed(2)} ms`);
}

workerServer.start();
