import { CHUNK_SIZE } from "../chunk/chunk.js";
import { hash01 } from "../noise/hash.js";

/** the grid herd spots are placed on (blocks): candidates per cell (CANDIDATES), at random places in it */
const HERD_CELL = 40;
/** candidates tried per grid cell (the first on flat ground kept: groundAt) */
const CANDIDATES = 2;
/** a spot's ground, this far round it (blocks, along x and y), steps a block at most between neighbours (groundAt) */
const FLAT_RADIUS = 3;
/** by kind: how many grown ones a herd has (the fewest, the most), how many young ones (a sheep's lambs, a cow's calves) */
const HERD_SIZES = { sheep: [2, 5], cow: [2, 4] };
const HERD_YOUNG = { sheep: [0, 2], cow: [0, 2] };

/**
 * A place animals are likely to be (docs/proposals/entities.md, appearing): their kind (entities/kinds.js KINDS' names),
 * where (a block column), how many grown ones come, how many young ones (the kind's young: a sheep's lambs).
 * @typedef {{kind: string, x: number, y: number, size: number, young?: number}} HerdSpot
 */

/**
 * The herd spots in a chunk column, from a grid: a spot per HERD_CELL × HERD_CELL blocks at most, jittered, kept by
 * chanceAt (0..1, by where it is: a generator's landscape), of a kind by cowsAt (the share of the cows' herds there,
 * 0..1; else sheep). With groundAt (a block column's ground height) only on flat ground: up to CANDIDATES places tried
 * per cell, the first whose ground round it (FLAT_RADIUS) steps a block at most between neighbours kept (not on a
 * cliff or a steep slope: the world worker brings a herd only where it has room to walk about, Entities). The same for a seed
 * every time.
 * @param {number} seed the generator's
 * @param {(x: number, y: number) => number} chanceAt
 * @param {(x: number, y: number) => number} [cowsAt] half by default
 * @param {((x: number, y: number) => number) | null} [groundAt] none: any ground
 * @returns {Array<HerdSpot>}
 */
export function herdGrid(seed, cx, cy, chanceAt, cowsAt = () => 0.5, groundAt = null) {
    const spots = [];
    const x0 = cx * CHUNK_SIZE, y0 = cy * CHUNK_SIZE;
    for (let gy = Math.floor(y0 / HERD_CELL); gy <= Math.floor((y0 + CHUNK_SIZE - 1) / HERD_CELL); gy++)
        for (let gx = Math.floor(x0 / HERD_CELL); gx <= Math.floor((x0 + CHUNK_SIZE - 1) / HERD_CELL); gx++) {
            // the candidates in turn (the first one where the first always was: a grid without groundAt as before); the
            // ground looked at only while one of those left is in this column (a cell spans several)
            const count = groundAt === null ? 1 : CANDIDATES;
            const xAt = (k) => gx * HERD_CELL + Math.floor(hash01(seed ^ 0x4e1 ^ k * 0x9e37, gx, gy) * HERD_CELL);
            const yAt = (k) => gy * HERD_CELL + Math.floor(hash01(seed ^ 0x4e2 ^ k * 0x9e37, gx, gy) * HERD_CELL);
            const inColumn = (k) => xAt(k) >= x0 && xAt(k) < x0 + CHUNK_SIZE && yAt(k) >= y0 && yAt(k) < y0 + CHUNK_SIZE;
            let x = 0, y = 0, found = false;
            for (let k = 0; k < count && !found; k++) {
                let ahead = false;
                for (let l = k; l < count; l++)
                    ahead ||= inColumn(l);
                if (!ahead)
                    break;
                x = xAt(k);
                y = yAt(k);
                found = groundAt === null || flatAround(groundAt, x, y);
            }
            // the column's own (a cell spans two)
            if (!found || x < x0 || x >= x0 + CHUNK_SIZE || y < y0 || y >= y0 + CHUNK_SIZE)
                continue;
            if (hash01(seed ^ 0x4e3, gx, gy) >= chanceAt(x, y))
                continue;
            const kind = hash01(seed ^ 0x4e5, gx, gy) < cowsAt(x, y) ? "cow" : "sheep";
            const [min, max] = HERD_SIZES[kind], [youngMin, youngMax] = HERD_YOUNG[kind];
            const size = min + Math.floor(hash01(seed ^ 0x4e4, gx, gy) * (max - min + 1));
            const young = youngMin + Math.floor(hash01(seed ^ 0x4e6, gx, gy) * (youngMax - youngMin + 1));
            spots.push({ kind, x, y, size, young });
        }
    return spots;
}

/** whether the ground round x, y (FLAT_RADIUS) steps a block at most between neighbours along x and y (each height
 * read once, against the ones before it along x and y: steep ground given up on at its first step) */
function flatAround(groundAt, x, y) {
    const n = 2 * FLAT_RADIUS + 1, heights = new Float64Array(n * n);
    for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
            const h = heights[j * n + i] = groundAt(x - FLAT_RADIUS + i, y - FLAT_RADIUS + j);
            if ((i > 0 && Math.abs(heights[j * n + i - 1] - h) > 1) || (j > 0 && Math.abs(heights[(j - 1) * n + i] - h) > 1))
                return false;
        }
    return true;
}
