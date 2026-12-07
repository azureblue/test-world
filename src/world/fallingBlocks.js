import { collisionOctants, falls, removed } from "../blocks.js";

/** the falling blocks' kind in the entity updates (entities.js ENTITY_FLOATS: kind; an animal's is its look, >= 0) */
export const FALLING_KIND = -1;

/** blocks per second², the speed it falls at most (blocks per second) */
const GRAVITY = 32;
const MAX_SPEED = 40;
/** seconds a block waits with nothing under it before it falls: a column comes apart one after another, 10 blocks a
 * second (Minecraft's: 2 of its ticks, 20 a second) */
const FALL_DELAY = 0.1;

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
 * FALLING_KIND, the block as its state), drawn as the block (render/fallingBlockRenderer.js). A block becoming a falling
 * one and a falling one becoming a block are changes (takeChanges: the block and the falling one together), for the
 * clients to show both at once, in step with the entities (WorldChange: the block gone as its falling one appears, the
 * falling one gone as its block appears).
 */
export class FallingBlocks {
    /** @type {Map<number, {x: number, y: number, z: number, vz: number, block: number}>} id -> falling (x, y: its
     * column, z: its bottom) */
    #falling = new Map();
    /** landed, waiting for the ones falling above them in their column (put back with them): id -> where, which
     * @type {Map<number, {x: number, y: number, z: number, vz: number, block: number}>} */
    #settling = new Map();
    /** the changes since takeChanges: a block becoming a falling one (start) or the other way round (end)
     * @type {Array<FallingChange>} */
    #changes = [];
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

    /** how many are falling (and landed: settling) */
    get size() {
        return this.#falling.size + this.#settling.size;
    }

    /**
     * The changes since the last call (a block becoming a falling one, a falling one becoming a block), in order.
     * @returns {Array<FallingChange>}
     */
    takeChanges() {
        const changes = this.#changes;
        this.#changes = [];
        return changes;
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
            const id = this.#nextId--, empty = removed(block);
            this.#falling.set(id, { x, y, z, vz: 0, block });
            this.#changes.push({ start: true, id, x, y, z, old: block, value: empty, block });
            // its cell empty: the one above it woken (onBlockChanged), a column falls
            world.setBlock(x, y, z, empty);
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

    /** a landed one into the world, in its cell (whatever was there, a plant, the water, gone) */
    #putBack(id, f) {
        this.#settling.delete(id);
        this.#changes.push({ start: false, id, x: f.x, y: f.y, z: f.z, old: this.#world.blockAt(f.x, f.y, f.z), value: f.block, block: f.block });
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
        for (const [id, f] of this.#settling) {
            out.set([id, FALLING_KIND, f.x + 0.5, f.y + 0.5, f.z, 0, 0, f.block, 0], o);
            o += floats;
        }
        return out;
    }
}

/**
 * A block becoming a falling one (start: the cell's old value the block, value what's left: empty, its water) or a
 * falling one becoming a block (the cell's old value, value the block); its falling one's id, the block.
 * @typedef {{start: boolean, id: number, x: number, y: number, z: number, old: number, value: number, block: number}} FallingChange
 */
