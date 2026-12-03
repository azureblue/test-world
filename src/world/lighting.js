import { BLOCK_LIGHT, isLiquid, MAX_BLOCK_ID } from "../blocks.js";
import { CHUNK_SIZE, CHUNK_SIZE_BIT_LEN, ChunkDataLoader, posToKey3 } from "../chunk/chunk.js";
import { Vec3 } from "../geom.js";
import { Settings } from "../settings.js";
import { Resources } from "../utils.js";
import { NO_TOP, SkyTops } from "./skyTops.js";

/** sky light travels at most this far (15 under the open sky, then 1 less per block): a chunk's sky light depends on
 * the blocks this close to it */
export const LIGHT_MARGIN = 15;
/** block light travels at most this far (15 next to an emitter, then 1 less per block) */
export const BLOCK_LIGHT_MARGIN = 15;
const SIZE = CHUNK_SIZE + 2 * LIGHT_MARGIN;
const BLOCK_SIZE = CHUNK_SIZE + 2 * BLOCK_LIGHT_MARGIN;
/** the light's size: the mesher's input, the chunk with a 1 block border */
const OUT_SIZE = CHUNK_SIZE + 2;

/**
 * per neighbour offset along an axis: the neighbour's cells in a region with this margin, [from, to) and where they
 * start in it
 * @returns {Map<number, number[]>}
 */
const ranges = (margin) => new Map([
    [-1, [CHUNK_SIZE - margin, CHUNK_SIZE, 0]],
    [0, [0, CHUNK_SIZE, margin]],
    [1, [0, margin, margin + CHUNK_SIZE]]]);
const RANGES = ranges(LIGHT_MARGIN);

/**
 * A chunk's light (docs/proposals/lighting.md), computed when it's meshed: the blocks of the chunk and of a margin of
 * LIGHT_MARGIN around it, and the sky tops of their columns, into the light pass (mesh/cpp/light.cpp); near emitters
 * also the blocks of a margin of BLOCK_LIGHT_MARGIN, into the block light pass. The result is the light of the mesher's
 * input, for UIntExtWasmMesher.mesh.
 */
export class Lighting {
    #loader;
    #skyTops;
    #exports;
    /** the light pass's input: the chunk's and its neighbours' blocks (chunks in mesh/cpp/light.cpp) */
    #chunks;
    #skyFrom;
    #out;
    /** the light and then the water's depth per cell (light.cpp's out) */
    #outWithDepth;
    /** chunk key -> whether it has a block giving light (emitters are rare: the block light pass only runs near them)
     * @type {Map<string, boolean>} */
    #emitters = new Map();
    /** chunk key -> whether it has water (its depth goes to the mesher; with Settings.light.water it dims the light:
     * open sky over it isn't all full sky light) @type {Map<string, boolean>} */
    #water = new Map();
    /** whether the last compute found the chunk with its border all solid (it returned null: dark, not full sky light) */
    #dark = false;

    /**
     * @param {ChunkDataLoader} loader
     * @param {SkyTops} skyTops
     * @param {WebAssembly.Exports} exports
     */
    constructor(loader, skyTops, exports) {
        this.#loader = loader;
        this.#skyTops = skyTops;
        this.#exports = exports;
        if (exports.region_size() !== SIZE || exports.block_region_size() !== BLOCK_SIZE || exports.max_block_id() !== MAX_BLOCK_ID)
            throw new Error(`light pass: regions ${exports.region_size()}, ${exports.block_region_size()}, max block id ${exports.max_block_id()}; lighting.js has ${SIZE}, ${BLOCK_SIZE}, ${MAX_BLOCK_ID}`);
        const buffer = exports.memory.buffer;
        this.#chunks = new Uint32Array(buffer, exports.chunks(), 27 * CHUNK_SIZE ** 3);
        new Uint8Array(buffer, exports.block_light(), MAX_BLOCK_ID).set(BLOCK_LIGHT);
        this.#skyFrom = new Uint8Array(buffer, exports.sky_from(), SIZE * SIZE);
        this.#out = new Uint8Array(buffer, exports.out(), OUT_SIZE ** 3);
        this.#outWithDepth = new Uint8Array(buffer, exports.out(), OUT_SIZE ** 3 * 2);
        new Uint8Array(buffer, exports.shape_open(), 256 * 6).set(shapeOpenTable());
        const water = Settings.light.water;
        exports.set_water(Math.min(Math.max(water.levelsPerBlock, 0), 2), water.minLight);
    }

    /**
     * @param {ChunkDataLoader} loader
     * @param {SkyTops} skyTops
     * @returns {Promise<Lighting>}
     */
    static async create(loader, skyTops) {
        const result = await WebAssembly.instantiateStreaming(await fetch(Resources.relativeToRoot("./mesh/light.wasm")));
        return new Lighting(loader, skyTops, result.instance.exports);
    }

    /**
     * @param {Vec3} chunkPos
     * @returns {Uint8Array | null} the light of the mesher's input cells ((h * 34 + y) * 34 + x): bits 0..3 the sky
     *   darkness (15 - sky light), 4..7 the block light; with water around then as many bytes of the water's depth (the
     *   water cells at and below each, at most 15: the water's colour darkens by it, mesh/cpp); null: full sky light
     *   everywhere, no block light, no water. Valid until the next call. Null too when the chunk with its border is all
     *   solid (nothing to light): see {@link dark}.
     */
    compute(chunkPos) {
        this.#dark = false;
        const emitters = this.#emittersAround(chunkPos);
        // every column sees the sky from the region's bottom: no solid block in it, all air under the open sky (water
        // there dims it: computed)
        const open = this.#gatherSkyFrom(chunkPos);
        const water = this.#around(chunkPos, (cx, cy, cz) => this.#hasWater(cx, cy, cz));
        if (open && !emitters && !water)
            return null;
        this.#copyChunks(chunkPos);
        // any light that isn't full sky light; the water's depth written
        let any = false, depth = false;
        const skyPass = !open || water;
        if (skyPass) {
            const gathered = this.#exports.gather_cells();
            // the chunk (with its border) solid: nothing to light
            if (gathered & 2) {
                this.#dark = true;
                return null;
            }
            const computed = this.#exports.compute(gathered);
            any = (computed & 1) !== 0;
            depth = (computed & 2) !== 0;
        }
        if (emitters) {
            const gathered = this.#exports.gather_block_cells();
            any = this.#exports.compute_block(skyPass ? 1 : 0, gathered) !== 0;
        }
        return depth ? this.#outWithDepth : any ? this.#out : null;
    }

    /** whether the last compute's null meant the chunk with its border all solid (dark), not full sky light */
    get dark() {
        return this.#dark;
    }

    /**
     * Keeps track of the emitters for a changed block (the loader has it already).
     * @param {number} value the new block
     */
    onBlockChanged(ix, iy, iz, value) {
        const key = posToKey3(ix >> CHUNK_SIZE_BIT_LEN, iy >> CHUNK_SIZE_BIT_LEN, iz >> CHUNK_SIZE_BIT_LEN);
        if (BLOCK_LIGHT[value & (MAX_BLOCK_ID - 1)] > 0)
            this.#emitters.set(key, true);
        else if (this.#emitters.get(key))
            this.#emitters.delete(key); // maybe the last one removed: looked for again when needed
        if (isLiquid(value))
            this.#water.set(key, true);
        else if (this.#water.get(key))
            this.#water.delete(key);
    }

    /**
     * How far an edit there can change the light: as far as block light travels if an emitter is that close.
     * Chunk space coordinates.
     */
    marginAt(ix, iy, iz) {
        const chunkPos = new Vec3(ix >> CHUNK_SIZE_BIT_LEN, iy >> CHUNK_SIZE_BIT_LEN, iz >> CHUNK_SIZE_BIT_LEN);
        // an emitter whose light can reach a cell the edit's change reaches is within 2 margins (30 < 32): in a
        // neighbour chunk
        return this.#emittersAround(chunkPos) ? BLOCK_LIGHT_MARGIN : LIGHT_MARGIN;
    }

    /** whether the chunk or one of its 26 neighbours has an emitter (its light may reach the chunk) */
    #emittersAround(chunkPos) {
        return this.#around(chunkPos, (cx, cy, cz) => this.#hasEmitters(cx, cy, cz));
    }

    /** whether has(cx, cy, cz) holds for the chunk or one of its 26 neighbours */
    #around(chunkPos, has) {
        for (let dz = -1; dz <= 1; dz++)
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++)
                    if (has(chunkPos.x + dx, chunkPos.y + dy, chunkPos.z + dz))
                        return true;
        return false;
    }

    /** whether a chunk has water (cached, kept by onBlockChanged) */
    #hasWater(cx, cy, cz) {
        const key = posToKey3(cx, cy, cz);
        let has = this.#water.get(key);
        if (has === undefined) {
            const data = this.#loader.blockData(new Vec3(cx, cy, cz)).data;
            has = false;
            for (let i = 0; i < data.length && !has; i++)
                has = isLiquid(data[i]);
            this.#water.set(key, has);
        }
        return has;
    }

    #hasEmitters(cx, cy, cz) {
        const key = posToKey3(cx, cy, cz);
        let has = this.#emitters.get(key);
        if (has === undefined) {
            const data = this.#loader.blockData(new Vec3(cx, cy, cz)).data;
            const idMask = MAX_BLOCK_ID - 1;
            has = false;
            for (let i = 0; i < data.length && !has; i++)
                has = BLOCK_LIGHT[data[i] & idMask] > 0;
            this.#emitters.set(key, has);
        }
        return has;
    }

    /** the chunk's and its 26 neighbours' blocks into the light pass, which makes its regions' cells of them */
    #copyChunks(chunkPos) {
        let k = 0;
        for (let dz = -1; dz <= 1; dz++)
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++, k++)
                    this.#chunks.set(this.#loader.blockData(new Vec3(chunkPos.x + dx, chunkPos.y + dy, chunkPos.z + dz)).data, k * CHUNK_SIZE ** 3);
    }

    /**
     * per region column, the lowest region height that sees the sky straight up (SIZE: none)
     * @returns {boolean} whether every column sees the sky from the region's bottom up
     */
    #gatherSkyFrom(chunkPos) {
        const bottom = chunkPos.z * CHUNK_SIZE - LIGHT_MARGIN;
        let open = true;
        for (const [dy, [cy0, cy1, ry]] of RANGES) {
            for (const [dx, [cx0, cx1, rx]] of RANGES) {
                const tops = this.#skyTops.tops(chunkPos.x + dx, chunkPos.y + dy, bottom);
                for (let y = cy0; y < cy1; y++) {
                    for (let x = cx0; x < cx1; x++) {
                        const top = tops[y * CHUNK_SIZE + x];
                        const from = Math.max(0, Math.min(SIZE, top === NO_TOP ? 0 : top + 1 - bottom));
                        this.#skyFrom[(ry + y - cy0) * SIZE + rx + x - cx0] = from;
                        open &&= from === 0;
                    }
                }
            }
        }
        return open;
    }
}

/**
 * The light pass's table (shape_open in mesh/cpp/light.cpp): by a cell's octants (0: open, all; 0xff: solid, none) and
 * face (-x, +x, -y, +y, -z, +z), the quarters of the face the octants leave open, bit qa | qb << 1 over the face's two
 * other axes in axis order. Light crosses between two cells where their faces have an open quarter in common.
 * @returns {Uint8Array} 256 * 6
 */
function shapeOpenTable() {
    const table = new Uint8Array(256 * 6);
    for (let octants = 0; octants < 256; octants++) {
        for (let face = 0; face < 6; face++) {
            const axis = face >> 1, a = axis === 0 ? 1 : 0, b = axis === 2 ? 1 : 2;
            let open = 0;
            for (let q = 0; q < 4; q++) {
                const octant = (face & 1) << axis | (q & 1) << a | (q >> 1) << b;
                if (!(octants >> octant & 1))
                    open |= 1 << q;
            }
            table[octants * 6 + face] = open;
        }
    }
    return table;
}
