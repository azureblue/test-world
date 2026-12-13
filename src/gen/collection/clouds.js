import { smoothstep } from "../../functions.js";
import { worley } from "../../noise/cellular.js";
import { FBM } from "../../noise/fbm.js";
import { namedSeed } from "../../noise/hash.js";
import { SimplexNoise } from "../../noise/opensimplex2.js";
import { NodeGraph } from "../graph.js";
import { GenericNode, GenNode } from "../node.js";

/**
 * The clouds' cells (blobCells): a blob around each cellular noise's point (one a cell of their size), apart from its
 * neighbours by the Voronoi border (both in cells of their size): its radius, the gap kept to the border's either side
 * (so two never touch); the value's steepness at its edge, the fbm on it (its edges irregular: weaker than the gap's
 * depth, so it can't bridge it); its space warped by fbm (warpFrequency a cell, shifted up to about warp of one), so
 * they're bent, not round; stretched along x (the wind) by stretch: long rolls (1: not).
 *
 * Cumulus: large puffy clouds well apart. Altocumulus: small round cloudlets, evenly spread, clear sky between them
 * (a mackerel sky). Stratocumulus: a layer of long rolls along the wind (cloud streets), packed close, narrow breaks
 * between them.
 */
const CUMULUS = { radius: 0.4, gap: 0.22, steepness: 2, roughness: 0.25, warp: 0.4, warpFrequency: 1, stretch: 1 };
const ALTOCUMULUS = { radius: 0.35, gap: 0.2, steepness: 2, roughness: 0.15, warp: 0.2, warpFrequency: 1, stretch: 1 };
const STRATOCUMULUS = { radius: 0.5, gap: 0.12, steepness: 2, roughness: 0.2, warp: 0.3, warpFrequency: 1, stretch: 5 };
/** the clouds' fbm (each octave lacunarity times the one before's frequency, gain times its weight) */
const CLOUD_FBM = { octaves: 3, lacunarity: 2, gain: 0.5 };
/** cloud type's values where it goes from cumulus to altocumulus and from altocumulus to stratocumulus, over
 * TYPE_BLEND either side; how far a type is lowered where another one is chosen (so its clouds shrink and vanish there,
 * not melting into the other's) */
const TYPE_BORDERS = [-0.15, 0.15];
const TYPE_BLEND = 0.08;
const TYPE_FADE = 1;
/** the noise sampled at random to find the coverage's threshold */
const THRESHOLD_SAMPLES = 20000;

/**
 * Where the clouds are (render/cloudField.js reads it, the inspector shows it: inspector/index.html?gen=clouds): a
 * graph of nodes over cells (a point: a cell, Settings.clouds.cellSize blocks; in the clouds' own frame, drifting),
 * its output 1 where a cell is cloud, 0 open sky.
 *
 * - **weather**: a much larger fbm (weatherSize): overcast where it's high, clear sky where it's low;
 * - **cumulus**: separate puffy blobs (CUMULUS, cumulusSize), larger where the weather's high (never closing the gaps
 *   between them);
 * - **altocumulus**: small round cloudlets evenly spread (ALTOCUMULUS, altocumulusSize), larger where the weather's high;
 * - **stratocumulus**: a layer of long thin rolls along the wind, packed close (STRATOCUMULUS, stratocumulusSize: their
 *   width), larger where the
 *   weather's high (a narrow break always left between them);
 * - **cloud type**: a large fbm (typeSize) choosing where the sky has cumulus (low), altocumulus (middle) or
 *   stratocumulus (high) (TYPE_BORDERS);
 * - **density**: the highest of the three, each lowered where another is chosen (TYPE_BLEND, TYPE_FADE);
 * - **cloud** (the output): density at least the threshold that makes the coverage of the sky cloud (its quantile in a
 *   fixed sample of the graph: the same every time).
 *
 * @param {number} seed an integer
 * @param {{cumulusSize: number, altocumulusSize: number, stratocumulusSize: number, typeSize: number,
 *   weatherSize: number, weather: number,
 *   coverage: number}} settings Settings.clouds
 * @returns {NodeGraph & {output: import("../node.js").Node}}
 */
export function cloudGraph(seed, settings) {
    const c = settings, graph = new NodeGraph();
    graph.about = "the clouds from above, a point a cell (Settings.clouds.cellSize blocks), a pixel scale cells";
    graph.scale = 4;
    const fbm = (name, options) => FBM.generator(SimplexNoise.seed(namedSeed(seed, name)), options);

    const weather = graph.show(new GenNode(fbm("weather", { octaves: 3, frequency: 1 / c.weatherSize }), "weather"),
        [-0.7, 0.7], "overcast where it's high, clear sky where it's low");

    /** a cloud type's cells (cells across; its shape: CUMULUS...), larger where the weather's high */
    const blobCells = (name, size, shape) => {
        const blobSeed = namedSeed(seed, name);
        const warpX = fbm(`${name} warp x`, { octaves: 2, frequency: shape.warpFrequency / size });
        const warpY = fbm(`${name} warp y`, { octaves: 2, frequency: shape.warpFrequency / size });
        const edges = fbm(`${name} edges`, { ...CLOUD_FBM, frequency: 3 / size, differentSeedPerOctave: true });
        return new GenericNode([weather], null, ([w], _, x, y) => {
            // the weather only the radius, never the gap: however overcast, two blobs don't touch
            const radius = shape.radius * (1 + c.weather * w);
            const blob = worley(blobSeed, x / (size * shape.stretch) + shape.warp * warpX.gen(x, y), y / size + shape.warp * warpY.gen(x, y),
                (f1, f2) => {
                    const d1 = Math.sqrt(f1), d2 = Math.sqrt(f2);
                    return Math.min(radius - d1, d2 - d1 - shape.gap);
                });
            return shape.steepness * blob + shape.roughness * edges.gen(x, y);
        }, name);
    };
    const cumulus = graph.show(blobCells("cumulus", c.cumulusSize, CUMULUS),
        [-0.7, 0.7], "separate puffy blobs, larger where the weather's high");
    const altocumulus = graph.show(blobCells("altocumulus", c.altocumulusSize, ALTOCUMULUS),
        [-0.7, 0.7], "small round cloudlets evenly spread, clear sky between them");
    const stratocumulus = graph.show(blobCells("stratocumulus", c.stratocumulusSize, STRATOCUMULUS),
        [-0.7, 0.7], "long thin rolls along the wind, packed close, narrow breaks between them");

    const cloudType = graph.show(new GenNode(fbm("cloud type", { octaves: 2, frequency: 1 / c.typeSize }), "cloud type"),
        [-0.7, 0.7], "where the sky has cumulus (low), altocumulus (middle) or stratocumulus (high)");
    const density = graph.show(new GenericNode([cumulus, altocumulus, stratocumulus, cloudType], null, ([cu, ac, sc, type]) => {
        // how much each type is chosen here: 1 inside its band, 0 outside, blended at the borders
        const above = (border) => smoothstep(border - TYPE_BLEND, border + TYPE_BLEND, type);
        const a = above(TYPE_BORDERS[0]), b = above(TYPE_BORDERS[1]);
        return Math.max(cu - TYPE_FADE * a, ac - TYPE_FADE * (1 - a + b), sc - TYPE_FADE * (1 - b));
    }, "density"), [-0.7, 0.7], "the highest of the three, each lowered where another is chosen");

    // the threshold: density's quantile in a fixed sample
    const level = { threshold: 0 };
    const samples = new Float64Array(THRESHOLD_SAMPLES);
    let h = 0x2545f491;
    const random = () => {
        h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) + 0x6d2b79f5 | 0;
        return (h >>> 0) / 0xffffffff;
    };
    for (let i = 0; i < samples.length; i++)
        samples[i] = graph.value(density, (random() - 0.5) * 1e6, (random() - 0.5) * 1e6);
    samples.sort();
    const k = Math.round((1 - Math.max(0, Math.min(1, c.coverage))) * samples.length);
    level.threshold = k >= samples.length ? Infinity : samples[k];

    const cloud = graph.show(new GenericNode([density], level, ([d], { threshold }) => d >= threshold ? 1 : 0, "cloud"),
        "categories", `density at least ${level.threshold.toFixed(3)}: ${Math.round(c.coverage * 100)}% of the sky`,
        { names: ["sky", "cloud"], colors: [[77, 143, 242], [245, 245, 245]] });
    return Object.assign(graph, { output: cloud });
}
