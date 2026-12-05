import { CHUNK_SIZE } from "../chunk/chunk.js";
import { hash01 } from "../noise/hash.js";

/** the grid herd spots are placed on (blocks): one candidate per cell, at a random place in it */
const HERD_CELL = 40;
/** sheep in a herd, the fewest and the most */
const HERD_MIN = 2;
const HERD_MAX = 5;

/**
 * A place animals are likely to be (docs/proposals/entities.md, spawning): their kind (entities/sheep.js
 * ENTITY_KINDS' names), where (a block column), how many come.
 * @typedef {{kind: string, x: number, y: number, size: number}} HerdSpot
 */

/**
 * The herd spots in a chunk column, from a grid: one candidate per HERD_CELL × HERD_CELL blocks, jittered, kept by
 * chanceAt (0..1, by where it is: a generator's landscape). The same for a seed every time.
 * @param {number} seed the generator's
 * @param {(x: number, y: number) => number} chanceAt
 * @returns {Array<HerdSpot>}
 */
export function herdGrid(seed, cx, cy, chanceAt) {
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
            const size = HERD_MIN + Math.floor(hash01(seed ^ 0x4e4, gx, gy) * (HERD_MAX - HERD_MIN + 1));
            spots.push({ kind: "sheep", x, y, size });
        }
    return spots;
}
