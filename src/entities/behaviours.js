import { angleTo } from "./moves.js";

/**
 * A behaviour (docs/proposals/entities.md, the library): how much it wants to act now (by what just ended: null when
 * asked whether to interrupt), then started and ticked till done. Its data while it runs is the brain's (d, fresh
 * each start). state: what it's doing for the clients (sheep.js ENTITY_STATES: 0 idle, 1 wandering, 2 eating).
 * @typedef {object} Behaviour
 * @property {string} name
 * @property {number} state
 * @property {boolean} [interrupts] it takes over the running one as soon as it wants more
 * @property {(a: import("./animal.js").Animal, ended: Behaviour | null) => number} wants 0: not
 * @property {(a: import("./animal.js").Animal, d: object) => boolean | void} start false: it can't (the next one is tried)
 * @property {(a: import("./animal.js").Animal, d: object, tickTime: number) => boolean} tick false: done
 * @property {(a: import("./animal.js").Animal, d: object) => void} [end] stopped (done or taken over)
 * @property {(a: import("./animal.js").Animal, d: object, other: {x: number, y: number, yaw?: number, speed?: number}) => void} [bumped]
 *   it ran into something (entityGrid.js), running
 */

/**
 * Stands a while (1..5 s); what comes after anything else when nothing wants more.
 * @type {Behaviour}
 */
export const idle = {
    name: "idle", state: 0,
    wants: () => 1,
    start(a, d) { d.left = 1 + Math.random() * 4; },
    tick(a, d, tickTime) { return (d.left -= tickTime) > 0; }
};

/** ran into something ahead (within this of its heading, radians); not again for this long (seconds); the chance it
 * stops, it veers (else it goes on) */
const BUMP_AHEAD = Math.PI * 7 / 18;
const BUMP_CALM = 1.5;
const BUMP_STOP = 0.35;
const BUMP_VEER = 0.4;

/**
 * Walks to a spot (Senses.pickSpot, Walk), after standing. Walking, it runs into something ahead of it (within 70° of
 * its heading; from behind or the side it's only pushed): once in a while (BUMP_CALM) it reacts, by chance: stops
 * (stands: lets it pass), veers (along the other one's way if that one walks, else away from it), or goes on (sliding
 * round it).
 * @type {Behaviour}
 */
export const wander = {
    name: "wander", state: 1,
    wants: (a, ended) => ended === idle ? 20 : 0,
    start(a) {
        const route = a.senses.pickSpot();
        if (route === null)
            return false;
        a.walk.start(route);
    },
    tick(a, d, tickTime) { return a.walk.tick(tickTime); },
    bumped(a, d, other) {
        const walk = a.walk;
        const towards = Math.atan2(other.y - a.y, other.x - a.x);
        if (walk.phase !== "walk" || Math.abs(angleTo(a.yaw, towards)) > BUMP_AHEAD || (walk.bumpedAt !== null && walk.bumpedAt - walk.left < BUMP_CALM))
            return;
        walk.bumpedAt = walk.left;
        const r = Math.random();
        if (r < BUMP_STOP) {
            a.brain.switchTo(idle);
        } else if (r < BUMP_STOP + BUMP_VEER) {
            // along the other's way (the one of its two nearer to its own), if it walks; else away
            const along = other.yaw !== undefined && (other.speed ?? 0) > 0.2;
            const parallel = along && Math.abs(angleTo(a.yaw, other.yaw)) > Math.PI / 2 ? other.yaw + Math.PI : other.yaw;
            walk.newRoute(along ? a.senses.pickSpot(parallel, 0, Math.PI / 9) : a.senses.pickSpot(towards, Math.PI * 5 / 18, Math.PI * 11 / 18));
        }
    }
};

/**
 * Head down a while (its kind's eatTime) on grass, after a walk ended there, by chance (eatChance); pushed off the
 * grass it stops. Eating (a sheep), the grass is eaten when done (Senses.eat: to dirt); grazing only (a cow), it isn't.
 * @param {{eats: boolean}} options
 * @returns {Behaviour}
 */
export function graze({ eats }) {
    return {
        name: "graze", state: 2,
        wants: (a, ended) => ended === wander && a.senses.onGrass() && Math.random() < a.settings.eatChance ? 30 : 0,
        start(a, d) { d.left = a.settings.eatTime; },
        tick(a, d, tickTime) {
            if (!a.senses.onGrass())
                return false;
            // the head comes up a little before it's done
            a.headDown = d.left > 0.2;
            if ((d.left -= tickTime) > 0)
                return true;
            if (eats)
                a.senses.eat();
            return false;
        },
        end(a) { a.headDown = false; }
    };
}

/**
 * Keeps near one of a kind (a lamb near a grown sheep, any of them): the nearest within reach (16 blocks; none: it
 * doesn't care) farther than near (its kind's settings, 4 blocks), it walks to it when done with something; farther
 * than twice that, it takes over from anything but swimming. It walks to a spot beside the one it keeps near, done
 * there (or near enough) or when the walk is.
 * @param {string} kind the kind it keeps near
 * @returns {Behaviour}
 */
export function stayNear(kind) {
    const REACH = 16;
    const distance = (a, o) => Math.hypot(o.x - a.x, o.y - a.y);
    return {
        name: "stayNear", state: 1, interrupts: true,
        wants(a, ended) {
            const o = a.others?.nearest(kind, a.x, a.y, REACH);
            if (!o)
                return 0;
            const d = distance(a, o), near = a.settings.near;
            return d > 2 * near ? 40 : ended !== null && d > near ? 25 : 0;
        },
        start(a, d) {
            const o = a.others?.nearest(kind, a.x, a.y, REACH);
            if (!o)
                return false;
            d.other = o;
            // steps (a block up or down) only to one on another level: else it keeps to its own, as the grown ones do
            const angle = Math.random() * Math.PI * 2, r = 1 + Math.random();
            a.walk.start({ target: { x: o.x + Math.cos(angle) * r, y: o.y + Math.sin(angle) * r }, steps: Math.abs(o.z - a.z) > 0.55 });
        },
        tick(a, d, tickTime) {
            if (distance(a, d.other) < a.settings.near / 2)
                return false;
            return a.walk.tick(tickTime);
        }
    };
}

/**
 * In water: swims to the nearest shore it can climb out onto (Senses.shore; none in reach: any way), and out; it takes
 * over from anything.
 * @type {Behaviour}
 */
export const getOutOfWater = {
    name: "getOutOfWater", state: 1, interrupts: true,
    wants: (a) => a.body.inWater ? 100 : 0,
    start(a) { swimOn(a); },
    tick(a, d, tickTime) {
        if (!a.body.inWater && a.body.onGround)
            return false;
        if (!a.walk.tick(tickTime))
            swimOn(a);
        return true;
    }
};

/** a walk to the shore, or any way */
function swimOn(a) {
    const angle = Math.random() * Math.PI * 2;
    a.walk.start(a.senses.shore() ?? { target: { x: a.x + Math.cos(angle) * 5, y: a.y + Math.sin(angle) * 5 }, steps: true });
}
