/** how far its head may graze a wall turning (blocks): pixel exact, it'd be cornered next to every wall */
const TURN_GRAZE = 2 / 16;
/** seconds a walk lasts at most */
const WALK_TIME = 10;

/**
 * A walk to a spot (docs/proposals/entities.md, the library: a move), for a behaviour to start and tick: the way
 * (wayTo) straight at it or along a wall, else elsewhere (reroute); walking, not 0.3 nearer for 1.5 s (pushed against
 * something, sliding the wrong way): elsewhere too. Facing its way (#turn) it walks; at a step up it climbs (jumping
 * when its head is about to touch the step's face: at walking speed the feet clear the top before the body reaches
 * it, and it lands on top; the head goes up with it). What it's doing is a phase:
 *
 * - **walk:** as above;
 * - **climb:** jumped onto a step: on forward till it lands; on top: walking again; short: backs off (2 tries a walk);
 * - **back:** backs up a moment (cornered, or for speed before trying a step again); then walking again.
 *
 * Its own data (the target, its progress, its turning) is the walk's: a new one starts afresh.
 */
export class Walk {
    #animal;
    /** @type {"walk" | "climb" | "back"} */
    phase = "walk";
    /** seconds left: of the walk (walking), of a climb or a backing up */
    #left = 0;
    #walkLeft = 0;
    /** the step's top it's climbing onto */
    #climbTo = 0;
    /** @type {{x: number, y: number}} */
    target = { x: 0, y: 0 };
    /** whether the walk takes steps (a block up or down) */
    #steps = false;
    /** its progress: the nearest it's been to the target, seconds since it got nearer */
    #best = Infinity;
    #since = 0;
    /** turning: the way round (-1, 1; 0: to be chosen), turned the other way already, seconds blocked, through walls
     * (cornered), backed up already */
    #turnDir = 0;
    #flipped = false;
    #blocked = 0;
    #forced = false;
    #backedUp = false;
    /** the climbs onto steps that failed */
    #fails = 0;
    /** the walk's time left when it was last bumped and reacted (behaviours: wander), null: not yet */
    bumpedAt = null;

    /** @param {import("./animal.js").Animal} animal */
    constructor(animal) {
        this.#animal = animal;
    }

    /** the walk's seconds left */
    get left() {
        return this.#walkLeft;
    }

    /**
     * A new walk.
     * @param {{target: {x: number, y: number}, steps: boolean}} route a spot (Senses.pickSpot, shore)
     */
    start(route) {
        this.phase = "walk";
        this.#walkLeft = WALK_TIME;
        this.#backedUp = false;
        this.#fails = 0;
        this.bumpedAt = null;
        this.newRoute(route);
    }

    /** the walk on to a new spot, its progress and turning afresh; none: the walk ends */
    newRoute(route) {
        if (route === null) {
            this.#walkLeft = 0;
            return;
        }
        this.target.x = route.target.x;
        this.target.y = route.target.y;
        this.#steps = route.steps;
        this.#best = Infinity;
        this.#since = 0;
        this.#turnDir = 0;
        this.#flipped = false;
        this.#blocked = 0;
        this.#forced = false;
    }

    /** somewhere else (something in the way): a spot away from where it was heading, or the walk ends */
    reroute() {
        const a = this.#animal;
        this.newRoute(a.senses.pickSpot(a.yaw));
    }

    /**
     * @param {number} tickTime seconds
     * @returns {boolean} whether it's still walking (arrived, out of time or nowhere to go: done)
     */
    tick(tickTime) {
        const a = this.#animal;
        if (this.phase !== "walk") {
            if ((this.#left -= tickTime) <= 0)
                this.phase = "walk";
            else if (this.phase === "climb")
                this.#climb();
            else
                a.input.forward = -1;
            return true;
        }
        if ((this.#walkLeft -= tickTime) <= 0)
            return false;
        const dx = this.target.x - a.x, dy = this.target.y - a.y, distance = Math.hypot(dx, dy);
        if (distance < 0.4)
            return false;
        const way = this.#wayTo(Math.atan2(dy, dx));
        if (way === null) {
            this.reroute();
            return this.#walkLeft > 0;
        }
        if (!this.#turn(way, tickTime))
            return true;
        // walking (not turning: that takes its time): not 0.3 nearer for 1.5 s, elsewhere
        if (distance < this.#best - 0.3) {
            this.#best = distance;
            this.#since = 0;
        } else if ((this.#since += tickTime) > 1.5) {
            this.reroute();
            return this.#walkLeft > 0;
        }
        a.input.forward = 1;
        const top = a.body.onGround && !a.body.inWater ? a.senses.stepUp() : null;
        if (top !== null) {
            a.input.jump = true;
            this.phase = "climb";
            this.#left = 1.5;
            this.#climbTo = top;
        }
        return true;
    }

    /** jumped onto a step: on forward till it lands; short of the top: backs off for speed and tries again (twice) */
    #climb() {
        const a = this.#animal;
        if (!a.body.onGround && !a.body.inWater) {
            a.input.forward = 1;
            return;
        }
        this.phase = "walk";
        if (a.z < this.#climbTo - 0.1) {
            if (++this.#fails >= 2)
                this.reroute();
            else
                this.#back(0.4);
        }
    }

    /** backs up a moment, then walks on */
    #back(seconds) {
        this.phase = "back";
        this.#left = seconds;
    }

    /**
     * Turns towards a way, its head out of blocks (grazing a wall by TURN_GRAZE at most): the short way round, kept
     * till it faces the way (past half a turn the short way swaps sides); blocked, the other way round (once a turn:
     * else it'd sweep to and fro between two walls). Blocked that way too a while (0.3 s: cornered), it backs up once
     * for room (a corner), then turns anyway, through the wall (a dead end too narrow to turn in: no other way).
     * @returns {boolean} whether it faces the way closely enough to walk
     */
    #turn(way, tickTime) {
        const a = this.#animal, turn = angleTo(a.yaw, way), step = 3 * tickTime;
        if (Math.abs(turn) < 0.2) {
            this.#turnDir = 0;
            this.#flipped = false;
            this.#blocked = 0;
            this.#forced = false;
        }
        if (Math.abs(turn) <= step) {
            a.yaw = way;
            return true;
        }
        const clear = (dir) => this.#forced || a.senses.headClear(a.yaw + dir * step, a.x, a.y, a.z, TURN_GRAZE);
        if (this.#turnDir === 0)
            this.#turnDir = Math.sign(turn);
        if (!clear(this.#turnDir) && !this.#flipped && clear(-this.#turnDir)) {
            this.#turnDir = -this.#turnDir;
            this.#flipped = true;
        }
        if (!clear(this.#turnDir)) {
            if ((this.#blocked += tickTime) > 0.3) {
                if (!this.#backedUp) {
                    this.#backedUp = true;
                    this.#blocked = 0;
                    this.#back(0.8);
                } else {
                    this.#forced = true;
                }
            }
            return false;
        }
        a.yaw += this.#turnDir * step;
        return Math.abs(angleTo(a.yaw, way)) <= 0.8;
    }

    /**
     * Which way it walks to a target in that direction: straight if it's walkable; else along a wall (one of the
     * axes' directions within 90° of it, the nearer first: it slides along the wall as the player does); null: neither.
     * @param {number} towards the target's direction, yaw
     * @returns {number | null} a yaw
     */
    #wayTo(towards) {
        const senses = this.#animal.senses;
        if (senses.walkable(towards, this.#steps))
            return towards;
        const along = [0, Math.PI / 2, Math.PI, -Math.PI / 2]
            .map(a => ({ a, off: Math.abs(angleTo(towards, a)) }))
            .filter(d => d.off < Math.PI / 2 - 0.05).sort((p, q) => p.off - q.off);
        for (const { a } of along)
            if (senses.walkable(a, this.#steps))
                return a;
        return null;
    }
}

/** the turn from one yaw to another, -π..π */
export function angleTo(from, to) {
    const d = to - from;
    return Math.atan2(Math.sin(d), Math.cos(d));
}
