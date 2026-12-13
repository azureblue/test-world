/**
 * A graph of nodes (node.js) that the inspector (inspector/index.html?gen=<name>, inspector/README.md) shows layer by
 * layer: a node is shown by show(node, view, about), in the order shown (the curve nodes' curves plotted too). Every
 * shown node is evaluated per point (evaluate: an iteration, under which the nodes' gen reads their cached values), so
 * the inspector reads them all under the mouse.
 *
 * A generator builds one (climate.js), or a module makes one alone (collection/clouds.js): the inspector finds it in
 * gen/graphs.js by name.
 */
export class NodeGraph {
    /** @type {import("./inspector/layerView.js").Layer[]} in the order the inspector shows them */
    layers = [];
    /** heights below are the sea (the "height" view's colours, the 3D view's water) */
    seaLevel = 0;
    /** what the page says about the graph and its units (a point: a block, a cell...) */
    about = "";
    /** the inspector's starting view: units a pixel */
    scale = 4;
    // iteration ids for the nodes' caches: one per point evaluated, never repeated
    #iteration = 0;

    /**
     * Shows a node in the inspector (in the order shown).
     * @template {import("./node.js").Node} N
     * @param {N} node
     * @param {"grey" | "height" | "temperature" | "humidity" | "categories" | number[]} view how its values are shown;
     *   [min, max]: grey, min black, max white
     * @param {string} about what it means
     * @param {{names?: string[], colors?: number[][]}} [more] "categories": the names and [r, g, b] colours by value
     * @returns {N} the node
     */
    show(node, view, about, more = {}) {
        this.layers.push(Array.isArray(view) ? { node, view: "grey", range: view, about } : { node, view, about, ...more });
        return node;
    }

    /** a new iteration (a node read under it is worked out again, once) */
    nextIteration() {
        return ++this.#iteration;
    }

    /**
     * Evaluates every shown node at a point; their gen(x, y, iteration) then read the values from their caches.
     * @returns {number} the iteration to read them with
     */
    evaluate(x, y) {
        const iteration = this.nextIteration();
        for (const layer of this.layers)
            layer.node.gen(x, y, iteration);
        return iteration;
    }

    /**
     * A node's value at a point (only what it's made from worked out).
     * @param {import("./node.js").Node} node
     */
    value(node, x, y) {
        return node.gen(x, y, this.nextIteration());
    }
}
