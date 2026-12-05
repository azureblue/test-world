import { ChunkGeneratorFactory } from "../gen/registry.js";
import { Logger } from "../logging.js";
import { perfDiff } from "../utils.js";
import { ColumnTopsRequest, ColumnTopsResponse, GenerateChunkRequest, GenerateChunkResponse } from "./common.js";
import { WorkerConnection, WorkerServer } from "./worker.js";

// Generates block data only: chunk position in, block data out; and a block column's tops (ChunkGenerator.solidTops).
// Keeps nothing between requests but the generator's own caches (a column's terrain: the world worker sends a column's
// chunks to the same worker), so any number of these can run in parallel behind a coordinator (see
// docs/proposals/worker-pipeline.md).

const params = new URL(self.location.href).searchParams;
const workerId = params.get("workerId");
const generatorName = params.get("gen") ?? "climate";
const seed = Number(params.get("seed"));

const logger = new Logger("chunk generator worker " + workerId);
const generator = await ChunkGeneratorFactory.createForName(generatorName, seed);

const workerServer = new WorkerServer(self, workerId, {

    generate: {
        /**
         * @param {any} data
         * @param {WorkerConnection} connection
         */
        onMessage: (data, connection) => {
            if (ColumnTopsRequest.isType(data)) {
                const { cx, cy } = ColumnTopsRequest.from(data);
                const tops = Int32Array.from(generator.solidTops(cx, cy));
                ColumnTopsResponse.toMessage(new ColumnTopsResponse(cx, cy, tops)).post(connection.port);
                return;
            }
            const chunkPos = GenerateChunkRequest.from(data).chunkPos;
            const start = performance.now();
            const chunkBlockData = generator.generateChunk(chunkPos);
            logger.debug(() => `generated chunk (${chunkPos.x}, ${chunkPos.y}, ${chunkPos.z}) in ${perfDiff(start)} ms`);

            GenerateChunkResponse.toMessage(new GenerateChunkResponse(chunkPos, chunkBlockData)).post(connection.port);
        }
    }
});

workerServer.start();
