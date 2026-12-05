/**
 * A box that can be pushed (docs/proposals/entities.md, bumping into each other): its feet, sizes, and a push along x
 * (axis 0) or y (1) that returns how far it moved (blocks stop it; one that's never pushed returns 0); told what it ran
 * into, if it cares (a brain: entities.js); its speed (blocks per second), if it moves (who pushes whom: separate).
 * @typedef {{x: number, y: number, z: number, width: number, height: number, push: (axis: number, delta: number) => number,
 *     bumped?: (other: object) => void, vx?: number, vy?: number}} Pushable
 */

/**
 * How two boxes overlap, horizontally along the axis they overlap less on (filled by overlap()): the axis (0: x,
 * 1: y), how deep, and which side b is on (1: + of a, -1: -).
 */
export class Overlap {
    axis = 0;
    depth = 0;
    side = 1;
}

/**
 * Whether two boxes overlap; if so, out says along which axis to push them apart and how far.
 * @param {{x: number, y: number, z: number, width: number, height: number}} a
 * @param {{x: number, y: number, z: number, width: number, height: number}} b
 * @param {Overlap} out
 */
export function overlap(a, b, out) {
    const reach = (a.width + b.width) / 2;
    const dx = b.x - a.x, dy = b.y - a.y;
    const ox = reach - Math.abs(dx), oy = reach - Math.abs(dy);
    if (ox <= 0 || oy <= 0 || b.z >= a.z + a.height || a.z >= b.z + b.height)
        return false;
    if (ox <= oy) {
        out.axis = 0;
        out.depth = ox;
        out.side = dx >= 0 ? 1 : -1;
    } else {
        out.axis = 1;
        out.depth = oy;
        out.side = dy >= 0 ? 1 : -1;
    }
    return true;
}

const pair = new Overlap();

/** the least share of a push a body takes (walked into standing, it still gives a little) */
const LEAST_SHARE = 0.15;

/** how fast a body moves into the other along the axis (side: where the other is), 0 moving away or standing */
function approach(body, axis, side) {
    const v = axis === 0 ? body.vx : body.vy;
    return v === undefined ? 0 : Math.max(0, v * side);
}

/**
 * Pushes two overlapping boxes apart. The one moving into the other takes more of it (by how fast each moves into the
 * other; standing still, half each; walked into standing, the walker most, the other LEAST_SHARE): it's stopped or
 * slides, the other gives a little. A body that can't move (a wall, or never pushed: a player's box) leaves its part
 * to the other; neither is moved more than most. Returns whether they overlapped.
 * @param {Pushable} a
 * @param {Pushable} b
 * @param {number} [most] blocks, at most (a tick's)
 * @returns {boolean}
 */
export function separate(a, b, most = Infinity) {
    if (!overlap(a, b, pair))
        return false;
    const { axis, depth, side } = pair;
    const intoA = approach(a, axis, side), intoB = approach(b, axis, -side);
    const share = intoA + intoB === 0 ? 0.5 : Math.min(1 - LEAST_SHARE, Math.max(LEAST_SHARE, intoA / (intoA + intoB)));
    const movedA = -a.push(axis, -side * Math.min(most, depth * share)) * side;
    const movedB = b.push(axis, side * Math.min(most, depth - movedA)) * side;
    if (movedA + movedB < depth)
        a.push(axis, -side * Math.min(most - movedA, depth - movedA - movedB));
    return true;
}

/**
 * Pushes a box out of others it overlaps, past lean (how far it may be in one); the others don't move.
 * @param {Pushable} body
 * @param {Iterable<{x: number, y: number, z: number, width: number, height: number}>} others
 * @param {number} lean
 */
export function pushOut(body, others, lean) {
    for (const o of others)
        if (overlap(body, o, pair) && pair.depth > lean)
            body.push(pair.axis, -pair.side * (pair.depth - lean));
}

/** a cell's key: its block column (wrapping round every 65536 blocks: two far apart only share a cell, checked again) */
function cellKey(ix, iy) {
    return (ix & 0xffff) * 0x10000 + (iy & 0xffff);
}

/**
 * Boxes by block column, for finding the ones that overlap without checking every pair: rebuilt every tick (cheaper
 * than following them as they move). No box is wider than a block, so the ones that may overlap are in the 3 × 3
 * columns around each other.
 */
export class EntityGrid {
    /** a cell's key -> its first box (an index into #boxes) */
    #cells = new Map();
    /** per box: the next one in its cell, -1 the last; its cell (the column it was in at rebuild) */
    #next = [];
    #cellX = [];
    #cellY = [];
    /** @type {Array<Pushable>} */
    #boxes = [];

    /** @param {Array<Pushable>} boxes */
    rebuild(boxes) {
        this.#cells.clear();
        this.#boxes = boxes;
        this.#next.length = this.#cellX.length = this.#cellY.length = boxes.length;
        for (let i = 0; i < boxes.length; i++) {
            const ix = this.#cellX[i] = Math.floor(boxes[i].x), iy = this.#cellY[i] = Math.floor(boxes[i].y);
            const key = cellKey(ix, iy);
            this.#next[i] = this.#cells.get(key) ?? -1;
            this.#cells.set(key, i);
        }
    }

    /**
     * Calls fn for each pair of boxes in neighbouring columns (once a pair), not checked for overlapping. The boxes as
     * they were at rebuild: moving them in fn doesn't change the pairs.
     * @param {(a: Pushable, b: Pushable) => void} fn
     */
    forEachPair(fn) {
        const boxes = this.#boxes, next = this.#next;
        for (let i = 0; i < boxes.length; i++) {
            const ix = this.#cellX[i], iy = this.#cellY[i];
            for (let cy = iy - 1; cy <= iy + 1; cy++)
                for (let cx = ix - 1; cx <= ix + 1; cx++)
                    for (let j = this.#cells.get(cellKey(cx, cy)) ?? -1; j >= 0; j = next[j])
                        if (j > i)
                            fn(boxes[i], boxes[j]);
        }
    }
}
