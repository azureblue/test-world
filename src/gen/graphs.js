import { Settings } from "../settings.js";
import { cloudGraph } from "./collection/clouds.js";

/**
 * Node graphs the inspector (inspector/index.html?gen=<name>) shows besides the registry's generators (registry.js):
 * a name, and a function making it from a seed (a NodeGraph, graph.js, or anything with layers and evaluate). To
 * inspect a graph of your own, add it here; or open ?gen=<path of a module>.js whose graph(seed) makes it.
 * @type {Record<string, (seed: number) => import("./graph.js").NodeGraph | Promise<import("./graph.js").NodeGraph>>}
 */
export const GRAPHS = {
    // Settings.clouds: the game's (URL parameters too: ?gen=clouds&clouds.cumulusSize=24)
    clouds: (seed) => cloudGraph(seed, Settings.clouds)
};
