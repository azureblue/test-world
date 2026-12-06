import { BLOCK_IDS, MAX_BLOCK_ID, MAX_TEXTURES, meshTextureTable } from "../blocks.js";
import { CHUNK_EXT_DATA_SIZE, ChunkDataExt } from "../chunk/extChunk.js";
import { copyData, Resources } from "../utils.js";
import { WASM } from "../wasm.js";
import { meshedModels, meshModels } from "./modelMesher.js";
import { UIntMesher } from "./uIntMesh.js";

const HEADER_SIZE_IN_UINT32 = 8;
const HEADER_SIZE_IN_BYTES = HEADER_SIZE_IN_UINT32 * 4;
const CHUNK_EXT_DATA_SIZE_IN_BYTES = CHUNK_EXT_DATA_SIZE * 4;


const MAX_VOXELS = 32 * 32 * 32;
const MAX_FACES = MAX_VOXELS * 3;

const CHUNK_SIZE_EXTENDED = 32 + 2;
const INPUT_SIZE_BYTES = CHUNK_SIZE_EXTENDED ** 3 * 4;
// room for 6 vertices of 2 uints a face (the C++ side's layout: data_size in mesh/cpp/common.hpp); 4 written
const UINTS_PER_FACE = 6 * 2;
// 6 vertices of 2 uints
const UINTS_PER_CUTOFF_X_FACE = 6 * 2;
const OUTPUT_SIZE_BYTES_SOLID = MAX_FACES * UINTS_PER_FACE * 4;
const OUTPUT_SIZE_BYTES_CUTOFF_X = MAX_VOXELS * UINTS_PER_CUTOFF_X_FACE * 2 * 4;

// scratch area after the cutout output, used by the mesher to sort solid faces front-to-back
const SORT_SCRATCH_BYTES = OUTPUT_SIZE_BYTES_SOLID;
// cutout cube faces (leaves with holes), after the scratch: up to twice the solid faces (the faces between them too)
const OUTPUT_SIZE_BYTES_CUTOUT = OUTPUT_SIZE_BYTES_SOLID * 2;

const BUFFERS_BYTES = INPUT_SIZE_BYTES + OUTPUT_SIZE_BYTES_SOLID * 2 + OUTPUT_SIZE_BYTES_CUTOFF_X + SORT_SCRATCH_BYTES +
    OUTPUT_SIZE_BYTES_CUTOUT;
// the light of the input's cells, a byte each (Lighting.compute), after the buffers (and the output's header): the
// mesher puts it into the cells (apply_light in mesh/cpp/common.hpp); then the water's depth per cell (Lighting.compute
// with water around, else zeros)
const LIGHT_CELLS = CHUNK_SIZE_EXTENDED ** 3;
const LIGHT_BYTES = LIGHT_CELLS * 2;

// the stack and the meshers' static data (the main mesher's: its layers, the sort keys; about 900 KB) come before
// __heap_base, where the buffers start (#create checks they fit)
const STACK_BYTES = 512 * 1024;
const STATIC_BYTES = 512 * 1024;

// the model cells the wasm finds (find_models in mesh/cpp/common.hpp: their indices in the input), after the light: up
// to this many (and one more written), else the JS looks through the whole chunk
const MODEL_LIST_CAP = 8192;
const MODEL_LIST_BYTES = (MODEL_LIST_CAP + 1) * 4;

const TOTAL_BYTES = BUFFERS_BYTES + HEADER_SIZE_IN_BYTES + LIGHT_BYTES + MODEL_LIST_BYTES + STACK_BYTES + STATIC_BYTES;
const INITIAL_PAGES = WASM.bytesToPages(TOTAL_BYTES);

/**
 * Writes the blocks' face textures (src/blocks.json) into a mesher's memory, where its block_table() points
 * (block_table_t in mesh/cpp/blocks.hpp: the water texture, the cutout flag, MAX_BLOCK_ID * 6 face textures, as many
 * opaque ones, then a byte per texture: cutout or not, a byte per shape: its octants).
 * @param {WebAssembly.Exports} exports
 * @param {WebAssembly.Memory} mem
 * @param {boolean} cutout whether blocks with cutout textures use them (meshTextureTable)
 * @param {boolean} cutoutBuried the buried ones too (meshTextureTable)
 */
function writeTextureTable(exports, mem, cutout, cutoutBuried) {
    if (exports.max_block_id() !== MAX_BLOCK_ID)
        throw new Error(`mesher: MAX_BLOCK_ID ${exports.max_block_id()}, blocks.js has ${MAX_BLOCK_ID}`);
    const { waterTexture, cutoutFlag, faces, opaqueFaces, cutoutTextures } = meshTextureTable(cutout, cutoutBuried);
    const base = exports.block_table();
    const table = new Uint32Array(mem.buffer, base, 2 + faces.length + opaqueFaces.length);
    table[0] = waterTexture;
    table[1] = cutoutFlag;
    table.set(faces, 2);
    table.set(opaqueFaces, 2 + faces.length);
    new Uint8Array(mem.buffer, base + table.byteLength, MAX_TEXTURES).set(cutoutTextures);
}

export class UIntExtWasmMesher extends UIntMesher {

    #mesherWasmFunction;
    /** find_models (mesh/cpp/common.hpp): the input's cells that may hold model blocks */
    #findModels;
    #byteModelListOffset;
    #heapBase;
    #byteOutputOffset;
    #byteHeaderOffset;
    #byteOutputDataOffset;
    #byteLightOffset;

    /** @type {WebAssembly.Memory} */
    #mem;

    constructor(mesherWasmFunction, findModels, heapBase, mem) {
        super();
        this.#mesherWasmFunction = mesherWasmFunction;
        this.#findModels = findModels;
        this.#heapBase = heapBase;
        this.#byteOutputOffset = this.#heapBase + CHUNK_EXT_DATA_SIZE_IN_BYTES;
        this.#byteHeaderOffset = this.#byteOutputOffset;
        this.#byteOutputDataOffset = this.#byteOutputOffset + HEADER_SIZE_IN_BYTES;
        this.#byteLightOffset = this.#heapBase + BUFFERS_BYTES + HEADER_SIZE_IN_BYTES;
        this.#byteModelListOffset = this.#byteLightOffset + LIGHT_BYTES;
        this.#mem = mem;
    }

    /**
     * @param {ChunkDataExt} chunkData
     * @param {Uint8Array | null} [light] the light of its cells (Lighting.compute: bits 0..3 the sky darkness, 4..7
     *   the block light); none: full sky light
     * @param {Uint32Array} [destData] Optional pre-allocated array to store the result data.
     * @return {{data: Uint32Array, solidEnd: number, liquidEnd: number, xQuadEnd: number, cutoutEnd: number, solidOpenEnd: number, cutoutOpenEnd: number, modelEnd: number, models: number}}
     *   the model blocks' vertices (modelMesher.js) after the wasm mesher's, from cutoutEnd to modelEnd
     */
    mesh(chunkData, light = null, destData = null) {
        const rawData = chunkData.rawData();
        copyData(rawData, this.#mem.buffer, 0, this.#heapBase);
        if (light !== null) {
            const lightBytes = new Uint8Array(this.#mem.buffer, this.#byteLightOffset, LIGHT_BYTES);
            lightBytes.set(light);
            // without the water's depth: none
            if (light.length < LIGHT_BYTES)
                lightBytes.fill(0, light.length);
        }
        // the cells that may hold model blocks (before the mesher: it adds the light into the input's cells)
        const modelCount = this.#findModels(this.#heapBase, BLOCK_IDS.WATER & (MAX_BLOCK_ID - 1), this.#byteModelListOffset, MODEL_LIST_CAP);
        const dataLength = this.#mesherWasmFunction(
            this.#heapBase,
            this.#byteOutputOffset,
            light !== null ? this.#byteLightOffset : 0
        )
        const header = new Uint32Array(this.#mem.buffer, this.#byteHeaderOffset, HEADER_SIZE_IN_UINT32);
        const solidEnd = header[0];
        const liquidEnd = header[1];
        const xQuadEnd = header[2];
        const cutoutEnd = header[3];
        // where the faces with a solid (cutout) block in front start: far away, with the leaves drawn opaque, not drawn
        const solidOpenEnd = header[4];
        const cutoutOpenEnd = header[5];
        const outputData = new Uint32Array(this.#mem.buffer, this.#byteOutputDataOffset, dataLength);
        const modelCells = modelCount <= MODEL_LIST_CAP ? new Uint32Array(this.#mem.buffer, this.#byteModelListOffset, modelCount) : null;
        const models = modelCount === 0 ? null : meshModels(new Uint32Array(rawData), light, modelCells);
        const length = dataLength + (models?.length ?? 0);
        const resultData = destData?.length === length ? destData : new Uint32Array(length);
        resultData.set(outputData);
        if (models !== null)
            resultData.set(models, dataLength);

        return {
            data: resultData,
            solidEnd: solidEnd,
            liquidEnd: liquidEnd,
            xQuadEnd: xQuadEnd,
            cutoutEnd: cutoutEnd,
            solidOpenEnd,
            cutoutOpenEnd,
            modelEnd: length,
            models: models === null ? 0 : meshedModels
        };
    }

    /**
     * The main mesher: merged faces, solid faces sorted front-to-back.
     * @param {{cutout?: boolean, cutoutBuried?: boolean}} [options] cutout: blocks with cutout textures use them
     *   (Settings.render.cutoutLeaves); cutoutBuried: the ones covered on all sides too, not their opaque textures
     *   (Settings.render.cutoutBuriedLeaves)
     */
    static async createMesher({ cutout = false, cutoutBuried = false } = {}) {
        return UIntExtWasmMesher.#create("./mesh/uIntWasmMesher.wasm", cutout, cutoutBuried);
    }

    /**
     * The fast, unoptimized mesher: a quad per face.
     * @param {{cutout?: boolean, cutoutBuried?: boolean}} [options] see {@link UIntExtWasmMesher.createMesher}
     */
    static async createFastMesher({ cutout = false, cutoutBuried = false } = {}) {
        return UIntExtWasmMesher.#create("./mesh/uIntWasmMesherQ.wasm", cutout, cutoutBuried);
    }

    static async #create(path, cutout, cutoutBuried) {
        const mem = new WebAssembly.Memory({
            initial: INITIAL_PAGES,
            maximum: INITIAL_PAGES,
        });
        const result = await WebAssembly.instantiateStreaming(await fetch(Resources.relativeToRoot(path)), {
            env: {
                memory: mem
            }
        });
        writeTextureTable(result.instance.exports, mem, cutout, cutoutBuried);
        const heapBase = WASM.alignUp(result.instance.exports.__heap_base.value, 16);
        if (heapBase + BUFFERS_BYTES + HEADER_SIZE_IN_BYTES + LIGHT_BYTES + MODEL_LIST_BYTES > mem.buffer.byteLength)
            throw new Error(`mesher ${path}: its static data (to ${heapBase}) leaves too little memory: raise STATIC_BYTES`);
        return new UIntExtWasmMesher(result.instance.exports.create_mesh, result.instance.exports.find_models, heapBase, mem);
    }
}
