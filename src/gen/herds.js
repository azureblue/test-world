import { CHUNK_SIZE } from "../chunk/chunk.js";
import { hash01 } from "../noise/hash.js";

/** the grid herd spots are placed on (blocks): one candidate per cell, at a random place in it */
const HERD_CELL = 40;
/** by kind: how many grown ones a herd has (the fewest, the most), how many young ones (a sheep's lambs, a cow's calves) */
const HERD_SIZES = { sheep: [2, 5], cow: [2, 4] };
const HERD_YOUNG = { sheep: [0, 2], cow: [0, 2] };

/**
 * A place animals are likely to be (docs/proposals/entities.md, spawning): their kind (entities/kinds.js KINDS' names),
 * where (a block column), how many grown ones come, how many young ones (the kind's young: a sheep's lambs).
 * @typedef {{kind: string, x: number, y: number, size: number, young?: number}} HerdSpot
 */

/**
 * The herd spots in a chunk column, from a grid: one candidate per HERD_CELL × HERD_CELL blocks, jittered, kept by
 * chanceAt (0..1, by where it is: a generator's landscape), of a kind by cowsAt (the share of the cows' herds there,
 * 0..1; else sheep). The same for a seed every time.
 * @param {number} seed the generator's
 * @param {(x: number, y: number) => number} chanceAt
 * @param {(x: number, y: number) => number} [cowsAt] half by default
 * @returns {Array<HerdSpot>}
 */
export function herdGrid(seed, cx, cy, chanceAt, cowsAt = () => 0.5) {
    const spots = [];
    const x0 = cx * CHUNK_SIZE, y0 = cy * CHUNK_SIZE;
    for (let gy = Math.floor(y0 / HERD_CELL); gy <= Math.floor((y0 + CHUNK_SIZE - 1) / HERD_CELL); gy++)
        for (let gx = Math.floor(x0 / HERD_CELL); gx <= Math.floor((x0 + CHUNK_SIZE - 1) / HERD_CELL); gx++) {
            const x = gx * HERD_CELL + Math.floor(hash01(seed ^ 0x4e1, gx, gy) * HERD_CELL);
            const y = gy * HERD_CELL + Math.floor(hash01(seed ^ 0x4e2, gx, gy) * HERD_CELL);
            // the column's own (a cell spans two)
            if (x < x0 || x >= x0 + CHUNK_SIZE || y < y0 || y >= y0 + CHUNK_SIZE)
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
