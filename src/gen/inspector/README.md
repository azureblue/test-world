# Node graph inspector

`index.html?gen=<name>&seed=` shows a node graph (`src/gen/node.js`) layer by layer: a graph of `src/gen/graphs.js`
(`clouds`), a generator of the registry (`src/gen/registry.js`: `climate`), or a module's path (`?gen=/src/my.js`,
its `graph(seed)` making one):

- the **curves** of its curve nodes, with a histogram of their inputs over the view and the mouse's column marked;
- every **layer** over the same area (height layers hill shaded), the values of all of them under the mouse, a
  click recentres;
- a **legend** of the categories layers (biomes);
- the last height layer in **3D**.

The settings (graph, seed, centre, units per pixel, size) are kept in the URL; the game's settings too
(`?gen=clouds&clouds.cumulusSize=24`).

## Making a graph

Build the nodes, and show the ones to see on a `NodeGraph` (`src/gen/graph.js`), in the order the page shows them:

```js
import { NodeGraph } from "../graph.js";

export function graph(seed) {
    const graph = new NodeGraph();
    graph.about = "what it is, what a point is";
    const continentalness = graph.show(noiseNode, [-1, 1], "oceans (low) and continents (high)");
    const height = graph.show(new CurveNode(continentalness, curve, "height"), "height", "the surface height");
    graph.show(biomeNode, "categories", "...", { names: BIOME_NAMES, colors: BIOME_COLORS });
    return graph;
}
```

then add it to `GRAPHS` in `src/gen/graphs.js` (or open `?gen=` with the module's path). `show` returns the node, so
a graph is written as its nodes are made. Views: a `[min, max]` range (grey, black to white), `height`, `temperature`
and `humidity` (-1..1), `categories` (`names` and `[r, g, b]` `colors` by value). A `CurveNode` among the layers gets
its curve plotted; curves with control points (`LinearCurve`, `SmoothCurve`) show them. Optional: `seaLevel` (the
height colours and the 3D water; 0 by default), `scale` (the starting units per pixel).

`graph.evaluate(x, y)` works out every shown node at a point and returns the iteration under which their
`gen(x, y, iteration)` read the cached values; `graph.value(node, x, y)` one node (only what it's made from).
`src/gen/collection/clouds.js` (the clouds: its output read by the game) and `src/gen/collection/climate.js` (a
generator keeping its graph, its own `evaluate` offsetting the point) are the examples.

`layerView.js` (colours, `renderLayers`) works in Node too, for scripts rendering layers to images.
