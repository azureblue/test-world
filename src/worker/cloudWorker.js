import { CloudField } from "../render/cloudField.js";
import { Settings } from "../settings.js";

// The clouds' worker (render/cloudRenderer.js): meshes the clouds in a square window of cells, the cloud cells where
// render/cloudField.js says (a noise: never repeating; overcast in places, clear in others). The cells are in the
// clouds' own frame (the drift taken off: a cloud keeps its shape as it moves), Settings.clouds.cellSize blocks each.
//
// The mesh: the cloud cells' tops and bottoms merged into rectangles, their sides (only towards open sky: touching
// cells are one cloud) into runs along the edges; indexed, 4 corners a quad. A corner: its place in cells from the
// window's corner, its height (0 the layer's bottom, 1 its top), its face (clouds.vert's a_in).
//
// First out: {ready: true}, once it's loaded (a message sent before that would be lost: the noise's wasm loads in an
// import, and its handler is set only after). In: {id, seed, x0, y0, n} (the window: n × n cells from cell (x0, y0)).
// Out: {id, seed, x0, y0, n, vertices (Uint16Array), indices (Uint32Array)}, the arrays transferred.

/** where the clouds are, for the seed it's for */
let field = null;
let seed = NaN;

/** the window's mesh (the module's comment) */
function mesh(x0, y0, n) {
    // the window and a cell around it (its sides need them)
    const m = n + 2, cells = field.cells(x0 - 1, y0 - 1, m, m);
    const cloud = (x, y) => cells[(y + 1) * m + x + 1] === 1;
    const vertices = [], indices = [];
    const quad = (face, corners) => {
        const v = vertices.length / 4;
        for (const [x, y, z] of corners)
            vertices.push(x, y, z, face);
        indices.push(v, v + 1, v + 2, v, v + 2, v + 3);
    };
    // tops and bottoms: rectangles, as wide as they go along x, then as long along y
    const used = new Uint8Array(n * n);
    for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
            if (!cloud(x, y) || used[y * n + x])
                continue;
            let w = 1;
            while (x + w < n && cloud(x + w, y) && !used[y * n + x + w])
                w++;
            let h = 1;
            grow: while (y + h < n) {
                for (let i = 0; i < w; i++)
                    if (!cloud(x + i, y + h) || used[(y + h) * n + x + i])
                        break grow;
                h++;
            }
            for (let j = 0; j < h; j++)
                used.fill(1, (y + j) * n + x, (y + j) * n + x + w);
            const x1 = x + w, y1 = y + h;
            quad(0, [[x, y, 1], [x1, y, 1], [x1, y1, 1], [x, y1, 1]]);
            quad(5, [[x, y1, 0], [x1, y1, 0], [x1, y, 0], [x, y, 0]]);
        }
    // sides: runs of cells with open sky on that side; counter-clockwise seen from outside
    for (let y = 0; y < n; y++) {
        // front (-y) and back (+y): runs along x
        for (const [face, dy] of [[1, -1], [3, 1]])
            for (let x = 0; x < n;) {
                if (!cloud(x, y) || cloud(x, y + dy)) {
                    x++;
                    continue;
                }
                const start = x;
                while (x < n && cloud(x, y) && !cloud(x, y + dy))
                    x++;
                if (face === 1)
                    quad(1, [[start, y, 0], [x, y, 0], [x, y, 1], [start, y, 1]]);
                else
                    quad(3, [[x, y + 1, 0], [start, y + 1, 0], [start, y + 1, 1], [x, y + 1, 1]]);
            }
    }
    for (let x = 0; x < n; x++) {
        // left (-x) and right (+x): runs along y
        for (const [face, dx] of [[2, -1], [4, 1]])
            for (let y = 0; y < n;) {
                if (!cloud(x, y) || cloud(x + dx, y)) {
                    y++;
                    continue;
                }
                const start = y;
                while (y < n && cloud(x, y) && !cloud(x + dx, y))
                    y++;
                if (face === 2)
                    quad(2, [[x, y, 0], [x, start, 0], [x, start, 1], [x, y, 1]]);
                else
                    quad(4, [[x + 1, start, 0], [x + 1, y, 0], [x + 1, y, 1], [x + 1, start, 1]]);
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
self.postMessage({ ready: true });
