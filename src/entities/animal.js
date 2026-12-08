import { Player } from "../player.js";
import { Settings } from "../settings.js";
import { Brain } from "./brain.js";
import { Walk } from "./moves.js";
import { headOf, Senses } from "./senses.js";

/** radians its head turns down grazing (about its model's head hinge: the mouth near the grass, the head still joined
 * to the body) */
const GRAZING_TILT = 0.9;

/**
 * An animal (docs/proposals/entities.md, the library), in the world worker: a body (the player's physics, with its
 * kind's sizes and speed: Settings.entities.<kind>) moved by a brain running its kind's behaviours, which see the world
 * by its senses and move by its moves (a walk).
 */
export class Animal {
    /** how it looks, as sent to the clients (an index into ENTITY_LOOKS: its kind's, a herd's) */
    kind;
    /** seconds it's lived (a young one grows up: entities.js) */
    age = 0;
    /** the other animals, to ask who's near (Entities.nearest; none: alone) */
    others;
    /** which way it faces, radians (0 along +x, growing towards +y) */
    yaw = Math.random() * Math.PI * 2;
    /** its head turned down (grazing), radians, and whether it's to be (a behaviour sets it: it turns there) */
    headPitch = 0;
    headDown = false;
    /** what it does with its body this tick (a behaviour's, its move's): as the player's keys */
    input = { forward: 0, right: 0, jump: false, down: false, sprint: false };
    /** @type {Player} */
    body;
    /** @type {Senses} */
    senses;
    /** @type {Walk} */
    walk;
    /** @type {Brain} */
    brain;
    #type;
    #lookXY = { x: 1, y: 0 };
    #look = { x: 1, y: 0, z: 0 };
    #right = { x: 0, y: -1, z: 0 };
    /** what it ran into since the last tick (bumped) */
    #bumpedInto = null;
    /** where it was before its tick (entities.js: put back if it's moved out of the simulated columns) */
    lastX = 0;
    lastY = 0;

    /**
     * @param {number} id
     * @param {import("./kinds.js").AnimalKind} type its kind
     * @param {import("../player.js").World & {setBlock: (ix: number, iy: number, iz: number, value: number) => boolean}} world
     * @param {number} x its feet
     * @param {number} y
     * @param {number} z
     * @param {number} [look] how it looks (an index into ENTITY_LOOKS, one of its kind's)
     * @param {{nearest: (kind: string, x: number, y: number, reach: number) => {x: number, y: number} | null} | null} [others]
     */
    constructor(id, type, world, x, y, z, look = type.looks[0], others = null) {
        this.id = id;
        this.#type = type;
        this.kind = look;
        this.others = others;
        const s = this.settings, p = Settings.player;
        const body = { ...p, mode: "walk", width: s.width, height: s.height, eyeHeight: s.eyeHeight, walk: { ...p.walk, speed: s.speed } };
        this.body = new Player(world, [x, y, z + body.eyeHeight], body);
        this.senses = new Senses(this, world, headOf(type.model));
        this.walk = new Walk(this);
        this.brain = new Brain(this, type.behaviours, type.behaviours.find(b => b.name === "idle"));
    }

    /** its kind */
    get type() {
        return this.#type;
    }

    /** its kind's settings (Settings.entities.<kind>: read each time, so a change applies at once) */
    get settings() {
        return Settings.entities[this.#type.name];
    }

    /** what it's doing, for the clients: an index into ENTITY_STATES (the running behaviour's) */
    get state() { return this.brain.state; }

    /** how fast its body moves on the ground, blocks per second */
    get speed() { return Math.hypot(this.body.vx, this.body.vy); }

    get x() { return this.body.x; }
    get y() { return this.body.y; }
    get z() { return this.body.z; }
    /** its body's speed (blocks per second): who pushes whom bumping (entityGrid.js separate) */
    get vx() { return this.body.vx; }
    get vy() { return this.body.vy; }
    get width() { return this.body.width; }
    get height() { return this.body.height; }

    /** pushed by a body it overlaps (entityGrid.js): see Player.push */
    push(axis, delta) {
        return this.body.push(axis, delta);
    }

    /**
     * Ran into another body (pushed apart from it: entityGrid.js), an animal or a player's box; its running behaviour
     * reacts next tick (Behaviour.bumped).
     * @param {{x: number, y: number, yaw?: number, speed?: number}} other
     */
    bumped(other) {
        this.#bumpedInto = other;
    }

    /** frozen (its chunk column out of the simulated ones: entities.js): stopped, idle (its head up) when it's on again */
    freeze() {
        this.brain.rest();
        this.headDown = false;
        this.body.vx = this.body.vy = this.body.vz = 0;
    }

    /** put back where it was before its tick (it moved into a column not simulated), stopped there */
    stepBack() {
        this.body.x = this.lastX;
        this.body.y = this.lastY;
        this.body.vx = this.body.vy = 0;
    }

    /** @param {number} tickTime seconds */
    tick(tickTime) {
        this.lastX = this.body.x;
        this.lastY = this.body.y;
        this.age += tickTime;
        const input = this.input;
        input.forward = 0;
        input.jump = this.body.inWater;  // swims up, floats
        if (this.#bumpedInto !== null)
            this.brain.bumped(this.#bumpedInto);
        this.#bumpedInto = null;
        this.brain.tick(tickTime);
        // the head: down grazing, up otherwise
        const pitch = this.headDown ? -GRAZING_TILT : 0;
        this.headPitch += Math.max(-4 * tickTime, Math.min(4 * tickTime, pitch - this.headPitch));
        const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
        this.#lookXY.x = this.#look.x = c;
        this.#lookXY.y = this.#look.y = s;
        this.#right.x = s;
        this.#right.y = -c;
        this.body.tick(tickTime, input, this.#lookXY, this.#look, this.#right);
    }
}
