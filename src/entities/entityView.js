import { Settings } from "../settings.js";
import { ENTITY_FLOATS, ENTITY_GONE_AFTER, ENTITY_GROUPS } from "./entities.js";
import { ENTITY_LOOKS } from "./kinds.js";
import { FALLING_KIND } from "../world/fallingBlocks.js";
import { WORLD_CHANGE_FLOATS } from "../worker/common.js";

/** states kept per entity: enough for the longest delay */
const HISTORY = 32;
/** how far behind the worker's newest tick the entities are drawn, ticks: at least this (an entity has a state every
 * ENTITY_GROUPS ticks: two of its gaps, so with an update late there's still a state after the time drawn to move
 * towards); more while updates come late (the worker busy loading chunks: a stall of up to ~100 ms) */
const MIN_DELAY_TICKS = 2 * ENTITY_GROUPS;
const MAX_DELAY_TICKS = 24;
/** updates later than that: it goes on along its last move for at most this many ticks more (then it waits) */
const EXTRAPOLATE_TICKS = 4;

/**
 * An entity as drawn: its last states from the world worker by tick (a ring), where it is now between them, and its
 * animation, which the main thread runs by what the worker says it's doing and how fast it moves (not by the drawn
 * position: that doesn't stall the legs when an update is late).
 */
export class EntityState {
    kind = 0;
    /** its body's box (its kind's: Settings.entities), the player bumps into it */
    width = 0;
    height = 0;
    /** the states: tick, feet position, yaw, head pitch; HISTORY of them, the newest at newest */
    ticks = new Float64Array(HISTORY).fill(-Infinity);
    states = new Float64Array(HISTORY * 5);
    newest = -1;
    /** drawn now */
    x = 0; y = 0; z = 0; yaw = 0; headPitch = 0;
    /** the newest update's: what it's doing (sheep.js ENTITY_STATES), its speed on the ground (blocks per second) */
    state = 0;
    speed = 0;
    /** the walk: its phase (radians, on with the speed), how much the legs swing (0..1, with the speed) */
    walkPhase = 0;
    walkAmount = 0;
    /** the update it was last in */
    seen = 0;
    /** a falling block whose start isn't shown yet (EntityView.schedule): not drawn */
    waiting = false;
}

/**
 * The main thread's entities (docs/proposals/entities.md): the world worker's updates (EntityUpdate), each with its
 * tick. They're drawn a delay behind the worker's newest tick (estimated from the local clock: the updates come
 * irregularly, sometimes two ticks at once, sometimes none for a while: the worker busy loading a chunk), between the
 * two states around that time, so they move evenly whatever the updates' timing. The delay follows how late updates
 * have come lately (MIN_DELAY_TICKS when they're on time, more while the worker stalls), changed gradually.
 */
export class EntityView {
    /** the animals by id
     * @type {Map<number, EntityState>} */
    all = new Map();
    /** the falling blocks by id (world/fallingBlocks.js: kind FALLING_KIND, the block as their state; moved as the
     * animals, not animated, nothing bumps into them)
     * @type {Map<number, EntityState>} */
    falling = new Map();
    /** the world worker's changes (WorldChange) waiting for the time drawn to reach their tick, in order
     * @type {Array<{tick: number, start: boolean, id: number, x: number, y: number, z: number, old: number, value: number, block: number}>} */
    #changes = [];
    /** the falling ones whose start isn't shown yet (their updates kept, not drawn) */
    #waiting = new Set();
    /** a change shown (its tick reached): its block's new value (World: the chunk editor's showChange)
     * @type {((change: {start: boolean, id: number, x: number, y: number, z: number, old: number, value: number}) => void) | null} */
    onChange = null;

    /**
     * The world worker's changes from a tick (WorldChange): shown when the time drawn reaches it, each block's change
     * with its falling one (onChange; a start: the falling one drawn from then, an end: gone then), so the page shows
     * both at once.
     * @param {Float64Array} data WORLD_CHANGE_FLOATS each
     * @param {number} tick
     */
    schedule(data, tick) {
        for (let o = 0; o < data.length; o += WORLD_CHANGE_FLOATS) {
            const [start, id, x, y, z, old, value, block] = data.subarray(o, o + WORLD_CHANGE_FLOATS);
            this.#changes.push({ tick, start: start === 1, id, x, y, z, old, value, block });
            if (start === 1)
                this.#waiting.add(id);
        }
    }
    #updates = 0;
    #tickMs = 1000 / Settings.simulation.tickRate;
    /** local time minus the worker's tick time (ms): the earliest an update has come for its tick, slowly let go of */
    #offset = null;
    /** how late updates have come lately (ms after the earliest: the stalls), decaying; the delay drawn (ms), eased
     * towards it plus a tick (slower than real time: the entities slow down a little, never go back) */
    #lateness = 0;
    #delay = MIN_DELAY_TICKS * 1000 / Settings.simulation.tickRate;
    #lastFrame = null;

    /**
     * An update from the world worker: the entities in it get its state. It carries a group of them (entities.js
     * ENTITY_GROUPS, in turn): one missing from ENTITY_GONE_AFTER updates in a row is gone.
     * @param {Float64Array} data ENTITY_FLOATS each
     * @param {number} tick the worker's tick it's from
     * @param {number} now performance.now()
     */
    onUpdate(data, tick, now) {
        // the clock: an update comes after its tick, never before; the earliest seen is the best estimate (it drifts a
        // little, so it's let go of slowly)
        const offset = now - tick * this.#tickMs;
        this.#offset = this.#offset === null ? offset : Math.min(this.#offset + 0.02, offset);
        // its lateness (how long the worker held it up), the largest of late, slowly forgotten (half in ~3 s)
        this.#lateness = Math.max(now - this.#offset - tick * this.#tickMs, this.#lateness);
        const seen = ++this.#updates;
        for (let o = 0; o < data.length; o += ENTITY_FLOATS) {
            const id = data[o], kind = data[o + 1], into = kind === FALLING_KIND ? this.falling : this.all;
            let e = into.get(id);
            if (e === undefined) {
                e = new EntityState();
                into.set(id, e);
            }
            e.newest = (e.newest + 1) % HISTORY;
            e.ticks[e.newest] = tick;
            e.states.set(data.subarray(o + 2, o + 7), e.newest * 5);
            e.kind = kind;
            e.waiting = this.#waiting.has(id);
            if (kind !== FALLING_KIND) {
                const body = Settings.entities[ENTITY_LOOKS[kind].kind];
                e.width = body.width;
                e.height = body.height;
            }
            e.state = data[o + 7];
            e.speed = data[o + 8];
            e.seen = seen;
        }
        // a falling one goes with its end (schedule), not by missing from updates (they stop as it lands, its end shown
        // a few ticks later)
        for (const [id, e] of this.all)
            if (seen - e.seen >= ENTITY_GONE_AFTER)
                this.all.delete(id);
    }

    /**
     * Moves them to where they are now (the delay behind the worker) and on with their animation.
     * @param {number} now performance.now()
     * @param {number} frameTime seconds
     */
    update(now, frameTime) {
        if (this.#offset === null)
            return;
        // the delay: towards the lateness seen plus a tick, at most a quarter of the time passing (a gentle slow down or
        // speed up, never a jump)
        const passed = this.#lastFrame === null ? 0 : now - this.#lastFrame;
        this.#lastFrame = now;
        this.#lateness *= Math.pow(0.5, passed / 3000);
        const target = Math.min(MAX_DELAY_TICKS, Math.max(MIN_DELAY_TICKS, this.#lateness / this.#tickMs + 1)) * this.#tickMs;
        this.#delay += Math.max(-passed / 4, Math.min(passed / 4, target - this.#delay));
        const at = (now - this.#offset - this.#delay) / this.#tickMs;
        // the worker's changes up to the time drawn: blocks and falling ones together
        while (this.#changes.length > 0 && this.#changes[0].tick <= at)
            this.#show(this.#changes.shift());
        for (const e of this.falling.values())
            this.#place(e, at);
        for (const e of this.all.values()) {
            this.#place(e, at);
            // the legs: a step's swing per 0.8 blocks at its speed; the swing fades in and out with it (eased: no snap
            // when it starts or stops)
            e.walkPhase = (e.walkPhase + frameTime * e.speed / 0.8 * Math.PI) % (Math.PI * 2);
            e.walkAmount += (Math.min(1, e.speed / Settings.entities[ENTITY_LOOKS[e.kind].kind].speed) - e.walkAmount) * Math.min(1, frameTime * 6);
        }
    }

    /** a change shown: its block's value (onChange), its falling one drawn from now (a start) or gone (an end) */
    #show(c) {
        this.onChange?.(c);
        if (!c.start) {
            this.falling.delete(c.id);
            return;
        }
        this.#waiting.delete(c.id);
        let e = this.falling.get(c.id);
        if (e === undefined) {
            // no update of it yet: from where it starts
            e = new EntityState();
            e.kind = FALLING_KIND;
            e.state = c.block;
            e.newest = 0;
            e.ticks[0] = c.tick;
            e.states.set([c.x + 0.5, c.y + 0.5, c.z, 0, 0]);
            this.falling.set(c.id, e);
        }
        e.waiting = false;
    }

    /**
     * Puts one where it is at a time (ticks, fractional): between its two states around it.
     * @param {EntityState} e
     * @param {number} at
     */
    #place(e, at) {
        // the newest state at or before the time drawn, and the next one
        let before = -1, after = -1;
        for (let k = 0; k < HISTORY; k++) {
            const t = e.ticks[k];
            // a slot not filled yet (-Infinity) isn't a state
            if (t === -Infinity)
                continue;
            if (t <= at && (before < 0 || t > e.ticks[before]))
                before = k;
            if (t > at && (after < 0 || t < e.ticks[after]))
                after = k;
        }
        // none before (new, or far behind): its oldest; none after (updates late): on along its last move from the
        // state before that, a little
        let a = before >= 0 ? before : after, b = after >= 0 ? after : before, f = 0;
        if (after < 0 && before >= 0) {
            let previous = -1;
            for (let k = 0; k < HISTORY; k++)
                if (e.ticks[k] !== -Infinity && e.ticks[k] < e.ticks[before] && (previous < 0 || e.ticks[k] > e.ticks[previous]))
                    previous = k;
            if (previous >= 0) {
                a = previous;
                b = before;
                f = Math.min(at, e.ticks[before] + EXTRAPOLATE_TICKS) - e.ticks[a];
                f /= e.ticks[b] - e.ticks[a];
            }
        } else if (a !== b) {
            f = (at - e.ticks[a]) / (e.ticks[b] - e.ticks[a]);
        }
        const s = e.states, ia = a * 5, ib = b * 5;
        e.x = s[ia] + (s[ib] - s[ia]) * f;
        e.y = s[ia + 1] + (s[ib + 1] - s[ia + 1]) * f;
        e.z = s[ia + 2] + (s[ib + 2] - s[ia + 2]) * f;
        let turn = s[ib + 3] - s[ia + 3];
        turn = Math.atan2(Math.sin(turn), Math.cos(turn));
        e.yaw = s[ia + 3] + turn * f;
        e.headPitch = s[ia + 4] + (s[ib + 4] - s[ia + 4]) * f;
    }
}
