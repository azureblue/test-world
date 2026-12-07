import { collisionOctants, falls, removed } from "../blocks.js";

/** the falling blocks' kind in the entity updates (entities.js ENTITY_FLOATS: kind; an animal's is its look, >= 0) */
export const FALLING_KIND = -1;

/** blocks per second², the speed it falls at most (blocks per second) */
const GRAVITY = 32;
const MAX_SPEED = 40;
/** seconds a block waits with nothing under it before it falls: a column comes apart one after another, 10 blocks a
 * second (Minecraft's: 2 of its ticks, 20 a second) */
const FALL_DELAY = 0.1;
/** ticks a landed one is still sent, standing where it landed (the clients, drawing a few ticks behind, would go on
 * along its fall into the ground otherwise) */
const LANDED_TICKS = 3;

/**
 * Whether a block holds up a falling block on it: anything one collides with (a cube, a slab, a fence); not air, water,
 * a plant, a torch (it falls through them and lands in their place: they break, the water's pushed aside).
 */
export function holdsUp(block) {
    return collisionOctants(block) !== 0;
}

/**
 * Sand, gravel, snow (blocks.json "falls") with nothing under them fall, in the world worker: a block with nothing to
 * hold it up becomes a falling one (taken out of the world), falls with gravity straight down its column, and is put
 * back as a block in the first cell over something that holds it up (whatever was in that cell, a plant, a torch, the
 * water, gone). A column settles whole: one landing while another is still falling above it in its column waits
 * (settling: landed, not in the world yet, holding up the ones above as a block would), and the column's are put back
 * together once nothing above them falls (in one tick: one chunk update, so the page never shows a landed block's top
 * open, lit, with the next one still falling onto it). Woken by the world's block changes (onBlockChanged: the cell and the one above it), so placing sand in
 * the air drops it, and taking out what's under a column drops the column, one after another. Not generated ground: a
 * cave's sand ceiling stays until something there changes. Sent to the clients with the animals (snapshot: kind
 * FALLING_KIND, the block as its state), drawn as the block (render/fallingBlockRenderer.js).
 */
export class FallingBlocks {
    /** @type {Map<number, {x: number, y: number, z: number, vz: number, block: number}>} id -> falling (x, y: its
     * column, z: its bottom) */
    #falling = new Map();
    /** landed, waiting for the ones falling above them in their column (put back with them): id -> where, which
     * @type {Map<number, {x: number, y: number, z: number, vz: number, block: number}>} */
    #settling = new Map();
    /** the landed ones still sent (LANDED_TICKS: their ticks left as vz)
     * @type {Map<number, {x: number, y: number, z: number, vz: number, block: number}>} */
    #landed = new Map();
    /** cells to look at ("x,y,z" -> seconds left) */
    #waking = new Map();
    /** negative ids: an animal's are positive */
    #nextId = -1;
    #world;

    /**
     * @param {{blockAt: (x: number, y: number, z: number) => number, isLoaded: (x: number, y: number, z: number) => boolean,
     *   setBlock: (x: number, y: number, z: number, value: number) => boolean}} world
     */
    constructor(world) {
        this.#world = world;
    }

    /** how many are falling (and landed: settling, or just put back: still sent) */
    get size() {
        return this.#falling.size + this.#settling.size + this.#landed.size;
    }

    /** a block changed: it and the one above it may fall now */
    onBlockChanged(ix, iy, iz) {
        for (const z of [iz, iz + 1]) {
            const key = `${ix},${iy},${z}`;
            if (!this.#waking.has(key))
                this.#waking.set(key, FALL_DELAY);
        }
    }

    /** @param {number} tickTime seconds */
    tick(tickTime) {
        const world = this.#world;
        for (const [id, f] of this.#landed)
            if (--f.vz <= 0)
                this.#landed.delete(id);
        // the ones waiting now (one woken meanwhile, by a block starting to fall, waits from the next tick)
        for (const [key, left] of [...this.#waking]) {
            // its time up this tick (a tick's rounding, 1e-9, not a tick more)
            if (left - tickTime > 1e-9) {
                this.#waking.set(key, left - tickTime);
                continue;
            }
            this.#waking.delete(key);
            const [x, y, z] = key.split(",").map(Number);
            if (!world.isLoaded(x, y, z) || !world.isLoaded(x, y, z - 1))
                continue;
            const block = world.blockAt(x, y, z);
            if (!falls(block) || holdsUp(world.blockAt(x, y, z - 1)))
                continue;
            this.#falling.set(this.#nextId--, { x, y, z, vz: 0, block });
            // its cell empty: the one above it woken (onBlockChanged), a column falls
            world.setBlock(x, y, z, removed(block));
        }
        for (const [id, f] of this.#falling) {
            f.vz = Math.min(MAX_SPEED, f.vz + GRAVITY * tickTime);
            const to = f.z - f.vz * tickTime;
            // down cell by cell: it lands in the first one over something that holds it up (or stays over unloaded ground)
            let landed = false;
            for (let cell = Math.floor(f.z); cell >= Math.floor(to) && !landed; cell--) {
                if (!world.isLoaded(f.x, f.y, cell - 1)) {
                    f.z = cell;
                    f.vz = 0;
                    landed = null;
                    break;
                }
                if ((holdsUp(world.blockAt(f.x, f.y, cell - 1)) || this.#settlingAt(f.x, f.y, cell - 1)) && to <= cell) {
                    this.#falling.delete(id);
                    f.z = cell;
                    f.vz = 0;
                    this.#settling.set(id, f);
                    landed = true;
                }
            }
            if (landed === false)
                f.z = to;
        }
        // the settled ones with nothing falling above them in their column: put back (a column's together)
        for (const [id, f] of this.#settling)
            if (!this.#fallingAbove(f))
                this.#putBack(id, f);
    }

    /** whether a settling one is in cell x, y, z */
    #settlingAt(x, y, z) {
        for (const f of this.#settling.values())
            if (f.x === x && f.y === y && f.z === z)
                return true;
        return false;
    }

    /** whether one is falling above a landed one in its column */
    #fallingAbove(landed) {
        for (const f of this.#falling.values())
            if (f.x === landed.x && f.y === landed.y && f.z > landed.z)
                return true;
        return false;
    }

    /** put back as a block where it is now, each, the settling ones too (the world saved: none lost mid-fall) */
    landAll() {
        for (const [id, f] of this.#falling) {
            this.#falling.delete(id);
            f.z = Math.floor(f.z + 0.5);
            this.#settling.set(id, f);
        }
        for (const [id, f] of this.#settling)
            this.#putBack(id, f);
    }

    /** a landed one into the world, in its cell (still sent a few ticks: LANDED_TICKS) */
    #putBack(id, f) {
        this.#settling.delete(id);
        f.vz = LANDED_TICKS;
        this.#landed.set(id, f);
        this.#world.setBlock(f.x, f.y, f.z, f.block);
    }

    /**
     * Their state for the clients, as the animals' (entities.js ENTITY_FLOATS: id, kind FALLING_KIND, x, y (the
     * column's middle), z (its bottom), yaw, head pitch, state: the block, speed).
     * @param {number} floats ENTITY_FLOATS
     * @returns {Float64Array}
     */
    snapshot(floats) {
        const out = new Float64Array(this.size * floats);
        let o = 0;
        for (const [id, f] of this.#falling) {
            out.set([id, FALLING_KIND, f.x + 0.5, f.y + 0.5, f.z, 0, 0, f.block, f.vz], o);
            o += floats;
        }
        for (const landed of [this.#settling, this.#landed])
            for (const [id, f] of landed) {
                out.set([id, FALLING_KIND, f.x + 0.5, f.y + 0.5, f.z, 0, 0, f.block, 0], o);
                o += floats;
            }
        return out;
    }
}
