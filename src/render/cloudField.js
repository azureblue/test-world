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
     * The cloud cells over w × h cells from cell (x0, y0), row by row (the graph at their middles): 0 open sky, a cloud
     * its opacity level, 1..OPACITY_LEVELS (gen/collection/clouds.js), one a cloud (sameLevel).
     * @returns {Uint8Array}
     */
    cells(x0, y0, w, h) {
        const graph = this.#graph, output = graph.output, out = new Uint8Array(w * h);
        for (let y = 0; y < h; y++)
            for (let x = 0; x < w; x++)
                out[y * w + x] = graph.value(output, x0 + x + 0.5, y0 + y + 0.5);
        return sameLevel(out, w, h);
    }
}

/**
 * Each cloud (cloud cells touching by a side: one shape, no faces between them) one opacity level, its cells' most
 * common (the higher on a tie): the graph's can differ within one, where the cloud type chosen changes (another blob's)
 * or the weather crosses a level's step, a seam across its top and bottom. A cloud cut by the window's edge: its part
 * inside it (the worker's window reaches past the clouds' distance, so a cloud's level can change only out there).
 * @param {Uint8Array} cells w × h, row by row, changed in place
 * @returns {Uint8Array} cells
 */
function sameLevel(cells, w, h) {
    const seen = new Uint8Array(w * h), stack = new Int32Array(w * h), members = new Int32Array(w * h);
    const counts = new Int32Array(256);
    for (let start = 0; start < cells.length; start++) {
        if (cells[start] === 0 || seen[start])
            continue;
        // the cloud: flood filled from its first cell, its levels counted
        let top = 0, n = 0;
        stack[top++] = start;
        seen[start] = 1;
        while (top > 0) {
            const i = stack[--top], x = i % w;
            members[n++] = i;
            counts[cells[i]]++;
            for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w])
                if (j >= 0 && j < cells.length && cells[j] !== 0 && !seen[j]) {
                    seen[j] = 1;
                    stack[top++] = j;
                }
        }
        let level = 0;
        for (let k = 0; k < n; k++) {
            const l = cells[members[k]];
            if (counts[l] > counts[level] || (counts[l] === counts[level] && l > level))
                level = l;
        }
        for (let k = 0; k < n; k++) {
            counts[cells[members[k]]] = 0;
            cells[members[k]] = level;
        }
    }
    return cells;
}
