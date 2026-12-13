import { Resources } from "../utils.js";
import { Generator, NoiseSource } from "./noise.js";

const mem = new WebAssembly.Memory({
    initial: 8,
    maximum: 8
})

const wasmResult = await WebAssembly.instantiateStreaming(
    fetch(Resources.relativeToRoot("./noise/openSimplex2Noise.wasm")),
    {
        env: {
            memory: mem
        }
    }
);
const instance = wasmResult.instance;
const _heap_base = instance.exports.__heap_base;
const open_simplex_2_noise_fbm = instance.exports.open_simplex_2_noise_fbm;
const open_simplex_2_noise = instance.exports.open_simplex_2_noise;
const open_simplex_2_noise_fill = instance.exports.open_simplex_2_noise_fill;
const open_simplex_2_noise3 = instance.exports.open_simplex_2_noise3;
const open_simplex_2_noise3_fill = instance.exports.open_simplex_2_noise3_fill;


export const OPEN_SIMPLEX_NOISE_2D_SOURCE = open_simplex_2_noise;

export class SimplexNoiseGenerator extends Generator {

    static parameters() {
        return [
            { name: "seed", type: "number", increment: 1, default: 0 },
            { name: "octaves", type: "number", increment: 1, default: 1 },
            { name: "frequency", type: "number", increment: 0.001, default: 0.01 },
            { name: "lacunarity", type: "number", increment: 0.1, default: 2 },
            { name: "gain", type: "number", increment: 0.01, default: 0.5 }
        ];
    }

    /**
    * @param {number} seed
    * @param {Object} options
    * @param {number} [options.octaves=1]
    * @param {number} [options.frequency=1.0]
    * @param {number} [options.lacunarity=2.0]
    * @param {number} [options.gain=0.5]
    */
    setParameters({
        seed = this.seed,
        octaves = this.octaves,
        frequency = this.frequency,
        lacunarity = this.lacunarity,
        gain = this.gain
    } = {}) {
        this.seed = seed;
        this.octaves = octaves;
        this.frequency = frequency;
        this.lacunarity = lacunarity;
        this.gain = gain;
    }

    /**
     * @param {Object} options
     * @param {number} [options.seed=0]
     * @param {number} [options.octaves=1]
     * @param {number} [options.frequency=1.0]
     * @param {number} [options.lacunarity=2.0]
     * @param {number} [options.gain=0.5]
     */
    constructor({
        seed = 0,
        octaves = 1,
        frequency = 1.0,
        lacunarity = 2.0,
        gain = 0.5
    } = {}) {
        super();
        this.seed = seed;
        this.octaves = octaves;
        this.frequency = frequency;
        this.lacunarity = lacunarity;
        this.gain = gain;
    }


    gen(x, y) {
        return this.octaveNoise(x, y);
    }

    octaveNoise(x, y) {
        return open_simplex_2_noise_fbm(this.seed, x, y, this.frequency, this.octaves, this.lacunarity, this.gain)
    }

    static rawNoise(seed, x, y) {
        return open_simplex_2_noise(seed, x, y);
    }
}

export class SimplexNoise {
    static seed(seed) {
        return new NoiseSource(OPEN_SIMPLEX_NOISE_2D_SOURCE, seed);
    }

    /**
     * 
     * @param {*} seed 
     * @param {*} x 
     * @param {*} y 
     * @param {*} xs 
     * @param {*} ys 
     * @param {*} step 
     * @param {Float64Array} out 
     */
    static fill(seed, x, y, xs, ys, step, out) {
        const len = xs * ys;
        open_simplex_2_noise_fill(_heap_base, len, seed, x, y, xs, ys, step);
        const wrapped = new Float64Array(mem.buffer, _heap_base, len);
        out.set(wrapped);
    }

    static get(seed, x, y) {
        return open_simplex_2_noise(seed, x, y);
    }
}

/**
 * 3D OpenSimplex2S noise (noise3_ImproveXY: the xy plane's look the best), about -1..1: a 2D field changing in time
 * as noise3(x, y, time).
 */
export class SimplexNoise3 {
    static get(seed, x, y, z) {
        return open_simplex_2_noise3(seed, x, y, z);
    }

    /**
     * The noise over a grid at one z: xs × ys points, step apart from (x, y), row by row.
     * @param {number} seed an integer
     * @param {number} x
     * @param {number} y
     * @param {number} z
     * @param {number} xs
     * @param {number} ys
     * @param {number} step
     * @param {Float64Array} out at least xs × ys long
     */
    static fill(seed, x, y, z, xs, ys, step, out) {
        const len = xs * ys;
        open_simplex_2_noise3_fill(_heap_base, len, seed, x, y, z, xs, ys, step);
        out.set(new Float64Array(mem.buffer, _heap_base, len));
    }
}
