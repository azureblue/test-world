import {
    BLOCK_HEIGHT_FULL, BLOCK_IDS, blockHeight, canFlood, closedFaces, drained, flooded, holdsWater, isFlowing, isLiquid,
    isShaped, isSource, WATER_SURFACE_LEVEL
} from "../blocks.js";
import { CHUNK_SIZE_BIT_LEN } from "../chunk/chunk.js";
import { pos3ToKey } from "./chunkEntry.js";

/**
 * What the water flow needs from the world, chunk space coordinates (iz is the height). The world worker's world
 * implements it (worker/worldWorker.js); a server's world could too.
 * @typedef {object} BlockAccess
 * @property {(ix: number, iy: number, iz: number) => number} blockAt
 * @property {(ix: number, iy: number, iz: number, value: number) => boolean} setBlock
 * @property {(ix: number, iy: number, iz: number) => boolean} isLoaded whether the chunk holding the block is
 *   simulated (blocks outside aren't read or changed)
 */

/** horizontal neighbours, and the face of each towards the cell (closedFaces: 0 -x, 1 +x, 2 -y, 3 +y) */
const SIDES = [[1, 0, 0], [-1, 0, 1], [0, 1, 2], [0, -1, 3]];
/** the face of the block above towards the cell (closedFaces' -z), the cell's towards it (+z) */
const FACE_DOWN = 4, FACE_UP = 5;

/** the level flowing water gets next to a source or a falling column; each further block one less */
const SPREAD_LEVEL = WATER_SURFACE_LEVEL - 1;

/** what a block in a chunk that isn't loaded reads as: no water, holds water up */
const UNLOADED = BLOCK_IDS.ROCK >>> 0;

/**
 * Flowing water with levels (the block height, 1/8 of a block, see blocks.js), like Minecraft's:
 *
 * - Source water (generated, placed) never drains. Its level is 7/8 under air or a plant (the surface) and full under
 *   anything else (water, a block), so water under a ceiling or a placed block touches it.
 * - A shaped block (a slab, stairs) takes water through the faces its shape leaves open: waterlogged, its water always
 *   full, a source (water used on it, it placed into flowing water keeping it flowing) or flowing (fed like flowing
 *   water, it dries up when nothing feeds it). Its water reaches the cells beside and under it only through those faces
 *   too. Flowing, its level is the water's feeding it (#shapeLevel: the highest beside it that isn't a shape's), so
 *   a stream passes a slab one level less, and a row of slabs doesn't carry water on and on.
 * - "Solid ground" is anything that holds water up (holdsWater): a solid block, a shaped one (water spreads over a
 *   slab or a stair as over a block).
 * - Flowing water (the flowing bit) is what a cell gets from its neighbours, worked out again whenever they change:
 *   - under water (falling): full;
 *   - beside water that spreads sideways: the highest level they give, a source or a falling column 6/8, flowing
 *     water one less than its own; flowing water spreads sideways only resting on solid ground, so a falling column
 *     doesn't spread before it lands, nor over a lake it falls into (sources spread anywhere);
 *   - nothing feeding it: it drains (a plant in it stays).
 *   So water reaches 6 blocks from a source, falls, and drains step by step when its source is gone.
 * - A cell between two or more sources, on solid ground or on a source, becomes a source itself: a hole dug in a
 *   lake fills up for good. A hole dug next to a lake gets a curtain of falling water along the lake and flowing
 *   water on its floor, as in Minecraft.
 * - Pressure (not in Minecraft): a covered cell (a block or a source above it) next to a full source (one under the
 *   surface), resting on solid ground, a source or water lying on solid ground, becomes a full source itself, so a
 *   tunnel dug under a lake fills up all the way, not just 6 blocks deep with air above the flowing water. It goes on
 *   cell by cell, the new sources being full and covered too; it can't rise above the surface (surface sources are
 *   7/8, not full) nor fill anything open to the sky (a hole beside a lake keeps its curtain), nor spread along a
 *   ceiling over air: a tunnel coming out in a cave's wall pours into it as a waterfall, it doesn't flood the cave.
 *   Like any source, the water stays when the tunnel is sealed off later.
 *   Also from above: a cell under a full source becomes a full source, so a shaft dug down through the floor of a lake
 *   fills with sources (not falling water, which doesn't spread sideways before it lands and gives tunnels from the
 *   shaft only flowing 6/8 water), and tunnels from it fill by the rule above. Under a lake only the 7/8 surface deep
 *   (a beach) a shaft keeps falling water, as in Minecraft.
 * Plants don't stop water: it flows into their cells and they stay in it ({@link flooded}).
 *
 * Generated water stays still until a block changes next to it: a change wakes the cells whose water can depend on
 * it, and each woken cell is updated {@link flowTicks} ticks later. Changes from updates wake cells too, so the flow
 * goes on from them.
 *
 * Built to run on a server later: it works on simulation ticks and the {@link BlockAccess} interface only, is
 * deterministic (cells are updated in the order they were woken, no randomness, no frame time), and what it does are
 * ordinary block edits, which a client would just apply.
 *
 * A block in a chunk that isn't loaded reads as solid, and the cell reading it waits for that chunk: when it's
 * loaded ({@link resumeWaiting}), the cell and its neighbours are updated again.
 */
export class WaterFlow {
    #blocks;
    #flowTicks;
    #maxUpdatesPerTick;
    #tick = 0;
    /** tick -> cells to update in it, in the order they were woken
     * @type {Map<number, Map<string, number[]>>} */
    #scheduled = new Map();
    /** chunk key ({@link pos3ToKey}) -> the chunk's position and the cells waiting for it to load
     * @type {Map<string, {cx: number, cy: number, cz: number, cells: Map<string, number[]>}>} */
    #waiting = new Map();

    /**
     * @param {BlockAccess} blocks
     * @param {number} flowTicks ticks per flow step
     * @param {number} maxUpdatesPerTick cells updated in one tick at most, the rest move to the next tick in order
     */
    constructor(blocks, flowTicks, maxUpdatesPerTick) {
        this.#blocks = blocks;
        this.#flowTicks = flowTicks;
        this.#maxUpdatesPerTick = maxUpdatesPerTick;
    }

    /** the number of cells scheduled for an update, for stats */
    get activeCells() {
        let count = 0;
        for (const cells of this.#scheduled.values())
            count += cells.size;
        return count;
    }

    /** the number of cells waiting for chunks to load, for stats */
    get waitingCells() {
        let count = 0;
        for (const chunk of this.#waiting.values())
            count += chunk.cells.size;
        return count;
    }

    /**
     * A block changed: wakes the cells whose water can depend on it: the cell, above, below, beside, and beside the
     * cell above (whether water above it spreads sideways depends on it).
     */
    onBlockChanged(ix, iy, iz) {
        this.#wake(ix, iy, iz);
        this.#wake(ix, iy, iz + 1);
        this.#wake(ix, iy, iz - 1);
        for (const [dx, dy] of SIDES) {
            this.#wake(ix + dx, iy + dy, iz);
            this.#wake(ix + dx, iy + dy, iz + 1);
            // a shape's flowing water beside it has its level from here (#shapeLevel), the cells beside that depend on
            // it, though the shape doesn't change
            const blocks = this.#blocks;
            if (blocks.isLoaded(ix + dx, iy + dy, iz) && isShapeFlowing(blocks.blockAt(ix + dx, iy + dy, iz)))
                for (const [ex, ey] of SIDES)
                    this.#wake(ix + dx + ex, iy + dy + ey, iz);
        }
    }

    /**
     * Water waiting for chunks that are loaded now goes on. Call when chunks got loaded.
     */
    resumeWaiting() {
        for (const [key, chunk] of this.#waiting) {
            if (!this.#blocks.isLoaded(chunk.cx << CHUNK_SIZE_BIT_LEN, chunk.cy << CHUNK_SIZE_BIT_LEN, chunk.cz << CHUNK_SIZE_BIT_LEN))
                continue;
            this.#waiting.delete(key);
            for (const cell of chunk.cells.values())
                this.onBlockChanged(cell[0], cell[1], cell[2]);
        }
    }

    /**
     * Runs one simulation tick.
     * @param {number} tick the tick number, one more than in the last call
     */
    tick(tick) {
        this.#tick = tick;
        const cells = this.#scheduled.get(tick);
        if (cells === undefined)
            return;
        this.#scheduled.delete(tick);
        // new cells are scheduled flowTicks (>= 1) later, never into this tick
        let updated = 0;
        /** @type {Map<string, number[]>} */
        let rest = null;
        for (const [key, cell] of cells) {
            if (updated === this.#maxUpdatesPerTick) {
                rest ??= new Map();
                rest.set(key, cell);
                continue;
            }
            this.#update(cell[0], cell[1], cell[2]);
            updated++;
        }
        if (rest !== null) {
            // the rest goes first in the next tick
            const next = this.#scheduled.get(tick + 1);
            if (next !== undefined)
                for (const [key, cell] of next)
                    if (!rest.has(key))
                        rest.set(key, cell);
            this.#scheduled.set(tick + 1, rest);
        }
    }

    #update(ix, iy, iz) {
        if (!this.#blocks.isLoaded(ix, iy, iz)) {
            this.#wait(ix, iy, iz, ix, iy, iz);
            return;
        }
        const cell = this.#blocks.blockAt(ix, iy, iz);
        if (!takesWater(cell))
            return;
        const above = this.#read(ix, iy, iz + 1, ix, iy, iz);
        const below = this.#read(ix, iy, iz - 1, ix, iy, iz);
        let next;
        if (isSource(cell)) {
            next = flooded(cell, this.#sourceLevel(ix, iy, iz, cell, above));
        } else {
            next = this.#flowingState(ix, iy, iz, cell, above, below);
        }
        if (next !== cell)
            this.#blocks.setBlock(ix, iy, iz, next);
    }

    /**
     * What a cell that isn't a source gets from its neighbours (see the class description).
     * @returns {number} the new block
     */
    #flowingState(ix, iy, iz, cell, above, below) {
        let sources = 0;
        let level = 0;
        // next to a full source: under water pressure
        let pressure = false;
        for (const [dx, dy, face] of SIDES) {
            const side = this.#read(ix + dx, iy + dy, iz, ix, iy, iz);
            // through the side's face and the cell's own (a shaped cell's)
            if (!reaches(side, face) || closedFaces(cell) >> (face ^ 1) & 1)
                continue;
            if (isSource(side)) {
                sources++;
                level = Math.max(level, SPREAD_LEVEL);
                pressure ||= blockHeight(side) === BLOCK_HEIGHT_FULL;
                continue;
            }
            // flowing water spreads sideways only resting on solid ground (not over a lake it fell into)
            if (!holdsWater(this.#read(ix + dx, iy + dy, iz - 1, ix, iy, iz)))
                continue;
            // a shape's flowing water: one less than the water feeding it
            const sideLevel = isShapeFlowing(side) ? this.#shapeLevel(ix + dx, iy + dy, iz, ix, iy, iz) : blockHeight(side);
            level = Math.max(level, isFalling(side) && !isShaped(side) ? SPREAD_LEVEL : sideLevel - 1);
        }
        // water above reaching down (not through a waterlogged shape's closed bottom, nor a shaped cell's closed top)
        const waterAbove = reaches(above, FACE_DOWN) && !(closedFaces(cell) >> FACE_UP & 1);
        // under a full source (below the surface): under water pressure from above
        if (waterAbove && isSource(above) && blockHeight(above) === BLOCK_HEIGHT_FULL)
            return flooded(cell, BLOCK_HEIGHT_FULL);
        // covered: a block or a source above; a block above that isn't loaded only reads as solid (the cell waits for it),
        // and a source is for good, so it doesn't count
        const covered = isSource(above) || holdsWater(above) && this.#blocks.isLoaded(ix, iy, iz + 1);
        // resting, so pressure doesn't spread along a cave's ceiling over the air (a hanging layer of sources, the water
        // below filling the whole cave): on solid ground (a tunnel's floor), on a source (a tunnel's top row once its
        // bottom row is sources), or on water lying on solid ground (a tunnel's top row while its bottom row is still
        // flowing water on the floor: without it neither row fills, the top one not resting, the bottom one not
        // covered). Not on any water: water spreads beside a source into the air too, so under a cave's ceiling there
        // is water below that only hangs or falls. It reads two blocks down; a change there that matters (the floor
        // dug out) changes the water between, which wakes this cell. Without this, such a cave floods completely.
        const resting = holdsWater(below) || isSource(below) || isLiquid(below) && holdsWater(this.#read(ix, iy, iz - 2, ix, iy, iz));
        if (pressure && covered && resting)
            return flooded(cell, BLOCK_HEIGHT_FULL);
        if (sources >= 2 && (holdsWater(below) || isSource(below)))
            return flooded(cell, this.#sourceLevel(ix, iy, iz, cell, above));
        if (waterAbove)
            return flooded(cell, BLOCK_HEIGHT_FULL, true);
        if (level >= 1)
            return flooded(cell, level, true);
        return isLiquid(cell) ? drained(cell) : cell;
    }

    /**
     * The level of a shape's flowing water (it has no level bits: always full), as a flowing cell there would have it
     * from the water beside it that isn't a shape's (so a row of slabs doesn't carry water on and on, each full one
     * feeding the next): 6/8 beside a source or falling water, else one less than the highest; under water reaching it
     * from above, full. The meshers draw it the same (water_level in mesh/cpp/blocks.hpp). (ix, iy, iz) reads it.
     * @returns {number} 0..8
     */
    #shapeLevel(x, y, z, ix, iy, iz) {
        const shape = this.#read(x, y, z, ix, iy, iz);
        if (reaches(this.#read(x, y, z + 1, ix, iy, iz), FACE_DOWN) && !(closedFaces(shape) >> FACE_UP & 1))
            return BLOCK_HEIGHT_FULL;
        let level = 0;
        for (const [dx, dy, face] of SIDES) {
            const side = this.#read(x + dx, y + dy, z, ix, iy, iz);
            if (reaches(side, face) && !isShaped(side) && !(closedFaces(shape) >> (face ^ 1) & 1))
                level = Math.max(level, isSource(side) || isFalling(side) ? SPREAD_LEVEL : blockHeight(side) - 1);
        }
        return level;
    }

    /**
     * A source's level from what's above it: the surface (7/8) under air or a plant, full under anything else (water,
     * a block). A block above that isn't loaded only reads as solid (the cell waits for it): the level stays.
     * @returns {number}
     */
    #sourceLevel(ix, iy, iz, cell, above) {
        if (canFlood(above))
            return WATER_SURFACE_LEVEL;
        return isLiquid(above) || this.#blocks.isLoaded(ix, iy, iz + 1) ? BLOCK_HEIGHT_FULL : blockHeight(cell);
    }

    /**
     * Reads a block; one in a chunk that isn't loaded reads as UNLOADED, and the cell (ix, iy, iz) waits for it.
     * @returns {number}
     */
    #read(x, y, z, ix, iy, iz) {
        if (!this.#blocks.isLoaded(x, y, z)) {
            this.#wait(ix, iy, iz, x, y, z);
            return UNLOADED;
        }
        return this.#blocks.blockAt(x, y, z);
    }

    #wake(ix, iy, iz) {
        const blocks = this.#blocks;
        if (!blocks.isLoaded(ix, iy, iz))
            return;
        const block = blocks.blockAt(ix, iy, iz);
        if (takesWater(block))
            this.#schedule(cellKey(ix, iy, iz), [ix, iy, iz], this.#tick + this.#flowTicks);
    }

    /**
     * @param {string} key
     * @param {number[]} cell
     * @param {number} tick
     */
    #schedule(key, cell, tick) {
        let cells = this.#scheduled.get(tick);
        if (cells === undefined) {
            cells = new Map();
            this.#scheduled.set(tick, cells);
        }
        cells.set(key, cell);
    }

    /** the cell (ix, iy, iz) waits for the chunk holding (wx, wy, wz) */
    #wait(ix, iy, iz, wx, wy, wz) {
        const cx = wx >> CHUNK_SIZE_BIT_LEN, cy = wy >> CHUNK_SIZE_BIT_LEN, cz = wz >> CHUNK_SIZE_BIT_LEN;
        const chunkKey = pos3ToKey(cx, cy, cz);
        let chunk = this.#waiting.get(chunkKey);
        if (chunk === undefined) {
            chunk = { cx, cy, cz, cells: new Map() };
            this.#waiting.set(chunkKey, chunk);
        }
        chunk.cells.set(cellKey(ix, iy, iz), [ix, iy, iz]);
    }
}

/** a shaped block with flowing water in it (its level not in it: #shapeLevel) */
function isShapeFlowing(block) {
    return isShaped(block) && isFlowing(block);
}

/** whether a cell can hold water: water, what water can flow into, a shaped block (through its open faces) */
function takesWater(block) {
    return isLiquid(block) || canFlood(block) || isShaped(block);
}

/** whether a block's water reaches the cell next to it through its face towards it (a waterlogged shape's not closed) */
function reaches(block, face) {
    return isLiquid(block) && !(closedFaces(block) >> face & 1);
}

function cellKey(ix, iy, iz) {
    return ix + "," + iy + "," + iz;
}

/** flowing water under water: full, doesn't spread sideways until it lands */
function isFalling(block) {
    return isFlowing(block) && blockHeight(block) === BLOCK_HEIGHT_FULL;
}
