import { OPACITY_LEVELS } from "../gen/collection/clouds.js";
import { CloudField } from "../render/cloudField.js";
import { Settings } from "../settings.js";

// The clouds' worker (render/cloudRenderer.js): meshes the clouds in a square window of cells, the cloud cells where
// render/cloudField.js says (a noise: never repeating; overcast in places, clear in others). The cells are in the
// clouds' own frame (the drift taken off: a cloud keeps its shape as it moves), Settings.clouds.cellSize blocks each.
//
// The mesh: the cloud cells' tops and bottoms merged into rectangles of one opacity level (a cloud has one), their sides
// (only towards open sky: touching cells are one cloud) into runs along the edges; indexed, 4 corners a quad. A corner:
// its place in cells from the window's corner, its height (0 the layer's bottom, 1 its top), its face and its cell's
// opacity level (face | level << 3: clouds.vert's a_in).
//
// First out: {ready: true, opacityLevels}, once it's loaded (a message sent before that would be lost: the noise's wasm
// loads in an import, and its handler is set only after; the levels: OPACITY_LEVELS, the main thread not loading the
// generator). In: {id, seed, x0, y0, n} (the window: n × n cells from cell (x0, y0)).
// Out: {id, seed, x0, y0, n, vertices (Uint16Array), indices (Uint32Array)}, the arrays transferred.

/** where the clouds are, for the seed it's for */
let field = null;
let seed = NaN;

/** the window's mesh (the module's comment) */
function mesh(x0, y0, n) {
    // the window and a cell around it (its sides need them)
    const m = n + 2, cells = field.cells(x0 - 1, y0 - 1, m, m);
    const level = (x, y) => cells[(y + 1) * m + x + 1];
    const vertices = [], indices = [];
    const quad = (face, opacity, corners) => {
        const v = vertices.length / 4;
        for (const [x, y, z] of corners)
            vertices.push(x, y, z, face | opacity << 3);
        indices.push(v, v + 1, v + 2, v, v + 2, v + 3);
    };
    // tops and bottoms: rectangles of one opacity, as wide as they go along x, then as long along y
    const used = new Uint8Array(n * n);
    for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
            const o = level(x, y);
            if (o === 0 || used[y * n + x])
                continue;
            let w = 1;
            while (x + w < n && level(x + w, y) === o && !used[y * n + x + w])
                w++;
            let h = 1;
            grow: while (y + h < n) {
                for (let i = 0; i < w; i++)
                    if (level(x + i, y + h) !== o || used[(y + h) * n + x + i])
                        break grow;
                h++;
            }
            for (let j = 0; j < h; j++)
                used.fill(1, (y + j) * n + x, (y + j) * n + x + w);
            const x1 = x + w, y1 = y + h;
            quad(0, o, [[x, y, 1], [x1, y, 1], [x1, y1, 1], [x, y1, 1]]);
            quad(5, o, [[x, y1, 0], [x1, y1, 0], [x1, y, 0], [x, y, 0]]);
        }
    // sides: runs of cells of one opacity with open sky on that side; counter-clockwise seen from outside
    const open = (x, y, dx, dy) => level(x, y) !== 0 && level(x + dx, y + dy) === 0;
    for (let y = 0; y < n; y++) {
        // front (-y) and back (+y): runs along x
        for (const [face, dy] of [[1, -1], [3, 1]])
            for (let x = 0; x < n;) {
                if (!open(x, y, 0, dy)) {
                    x++;
                    continue;
                }
                const start = x, o = level(x, y);
                while (x < n && open(x, y, 0, dy) && level(x, y) === o)
                    x++;
                if (face === 1)
                    quad(1, o, [[start, y, 0], [x, y, 0], [x, y, 1], [start, y, 1]]);
                else
                    quad(3, o, [[x, y + 1, 0], [start, y + 1, 0], [start, y + 1, 1], [x, y + 1, 1]]);
            }
    }
    for (let x = 0; x < n; x++) {
        // left (-x) and right (+x): runs along y
        for (const [face, dx] of [[2, -1], [4, 1]])
            for (let y = 0; y < n;) {
                if (!open(x, y, dx, 0)) {
                    y++;
                    continue;
                }
                const start = y, o = level(x, y);
                while (y < n && open(x, y, dx, 0) && level(x, y) === o)
                    y++;
                if (face === 2)
                    quad(2, o, [[x, y, 0], [x, start, 0], [x, start, 1], [x, y, 1]]);
                else
                    quad(4, o, [[x + 1, start, 0], [x + 1, y, 0], [x + 1, y, 1], [x + 1, start, 1]]);
            }
    }
    return { vertices: new Uint16Array(vertices), indices: new Uint32Array(indices) };
}

self.onmessage = ({ data }) => {
    const { id, x0, y0, n } = data;
    if (data.seed !== seed) {
        seed = data.seed;
        field = new CloudField(seed, Settings.clouds);
    }
    const { vertices, indices } = mesh(x0, y0, n);
    self.postMessage({ id, seed, x0, y0, n, vertices, indices }, [vertices.buffer, indices.buffer]);
};
self.postMessage({ ready: true, opacityLevels: OPACITY_LEVELS });
