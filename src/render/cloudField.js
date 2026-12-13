import { cloudGraph } from "../gen/collection/clouds.js";

/**
 * Where the clouds are (Settings.clouds; worker/cloudWorker.js meshes them, editor/clouds.html shows them from above):
 * the cloud graph's output (gen/collection/clouds.js: a node graph, the inspector shows its every node:
 * gen/inspector/index.html?gen=clouds) at each cell's middle.
 */
export class CloudField {
    #graph;

    /**
     * @param {number} seed an integer
     * @param {object} settings Settings.clouds
     */
    constructor(seed, settings) {
        this.#graph = cloudGraph(seed, settings);
    }

    /**
     * The cloud cells over w × h cells from cell (x0, y0), row by row: 1 a cloud (the graph at their middles).
     * @returns {Uint8Array}
     */
    cells(x0, y0, w, h) {
        const graph = this.#graph, output = graph.output, out = new Uint8Array(w * h);
        for (let y = 0; y < h; y++)
            for (let x = 0; x < w; x++)
                out[y * w + x] = graph.value(output, x0 + x + 0.5, y0 + y + 0.5) >= 0.5 ? 1 : 0;
        return out;
    }
}
