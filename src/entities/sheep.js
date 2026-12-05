import { BLOCK_IDS, blockOctants, collidesAt, getBlockById, isLiquid, isSolid, isXQuads, modelCollisionBoxes, removed, withProperty } from "../blocks.js";
import { Player } from "../player.js";
import { Settings } from "../settings.js";
import { SHEEP_BOXES } from "./sheepModel.js";

const DIRT = BLOCK_IDS.DIRT >>> 0, GRASS = BLOCK_IDS.DIRT_GRASS >>> 0;

/** the kinds of entities, as sent to the clients (EntityUpdate) */
export const ENTITY_KINDS = ["sheep"];
/** what an entity is doing, as sent to the clients (the main thread animates by it) */
export const ENTITY_STATES = ["idle", "wander", "eat"];

/**
 * The sheep's body: the player's physics (player.js) with the sheep's sizes and walking speed (Settings.entities.sheep).
 * @returns {typeof Settings.player}
 */
function sheepBody() {
    const s = Settings.entities.sheep, p = Settings.player;
    return { ...p, mode: "walk", width: s.width, height: s.height, eyeHeight: s.eyeHeight, walk: { ...p.walk, speed: s.speed } };
}

/**
 * The head sticks out of the body's box (a square, the player's physics: it turns with the sheep, the box doesn't), so
 * the brain keeps it out of blocks: points around it (its boxes' front corners, low and high: the wool's and the
 * face's; in blocks from the feet, in the sheep's frame: sideways, forward, up) mustn't be in a block before it turns
 * or walks.
 */
const HEAD = SHEEP_BOXES.filter(b => b.turn === "head");
const HEAD_POINTS = HEAD.flatMap(box => [box.from[0], box.from[0] + box.size[0]].flatMap(side =>
    [box.from[2] + 0.5, box.from[2] + box.size[2] - 0.5].map(up => [side, box.from[1] + box.size[1], up].map(c => c / 16))));
/** how far its head reaches forward (from its middle); how far ahead it looks at the ground walking (#walk): past its
 * head (which would meet a step first) */
const HEAD_REACH = Math.max(...HEAD.map(box => box.from[1] + box.size[1])) / 16;
const AHEAD = HEAD_REACH + 0.15;
/** how far its head may graze a wall turning (blocks): pixel exact, it'd be cornered next to every wall */
const TURN_GRAZE = 2 / 16;
/** ran into something (#bumped): ahead within this of its heading (radians); not again for this long (seconds); the
 * chance it stops, it veers (else it goes on) */
const BUMP_AHEAD = Math.PI * 7 / 18;
const BUMP_CALM = 1.5;
/** how far it looks for the shore swimming (blocks, #shore) */
const SHORE_REACH = 12;
const BUMP_STOP = 0.35;
const BUMP_VEER = 0.4;

/**
 * A sheep (docs/proposals/entities.md), in the world worker: a body (the player's physics) moved by a brain. What it's
 * doing is one state (#doing: its name, the seconds it has left, its own data):
 *
 * - **idle:** stands; time up: a walk (#newWalk), or idle a little more;
 * - **walk:** to a spot it picked (#pickTarget: its way there checked), straight or along a wall (#wayTo), turning with
 *   its head out of blocks (#turn); at a step it takes it climbs; arrived or time up: eats (on grass, by chance) or idles;
 * - **climb:** jumped onto a step: on forward till it lands; on top: the walk again; short: backs off (2 tries a walk);
 * - **back:** backs up a moment (cornered, or for speed before trying a step again); then the walk again;
 * - **eat:** head down; time up: the grass eaten (#ate), idle.
 *
 * A walk's own data (its target, its progress, its turning) lives in it, so a new walk starts afresh; climb and back
 * keep the walk they come from and go back to it.
 */
export class Sheep {
    kind = 0;
    /** which way it faces, radians (0 along +x, growing towards +y) */
    yaw = Math.random() * Math.PI * 2;
    /** its head turned down (eating), radians */
    headPitch = 0;
    #world;
    #body;
    /** @type {{state: "idle" | "walk" | "climb" | "back" | "eat", left: number, [data: string]: any}} */
    #doing = { state: "idle", left: 1 };
    #input = { forward: 0, right: 0, jump: false, down: false, sprint: false };
    #lookXY = { x: 1, y: 0 };
    #look = { x: 1, y: 0, z: 0 };
    #right = { x: 0, y: -1, z: 0 };

    /**
     * @param {number} id
     * @param {import("../player.js").World & {setBlock: (ix: number, iy: number, iz: number, value: number) => boolean}} world
     * @param {number} x its feet
     * @param {number} y
     * @param {number} z
     */
    constructor(id, world, x, y, z) {
        this.id = id;
        this.#world = world;
        const body = sheepBody();
        this.#body = new Player(world, [x, y, z + body.eyeHeight], body);
    }

    /** what it's doing, for the clients: an index into ENTITY_STATES (walking, climbing, backing: wandering) */
    get state() {
        const s = this.#doing.state;
        return s === "idle" ? 0 : s === "eat" ? 2 : 1;
    }

    /** how fast its body moves on the ground, blocks per second */
    get speed() { return Math.hypot(this.#body.vx, this.#body.vy); }

    get x() { return this.#body.x; }
    get y() { return this.#body.y; }
    get z() { return this.#body.z; }
    /** its body's speed (blocks per second): who pushes whom bumping (entityGrid.js separate) */
    get vx() { return this.#body.vx; }
    get vy() { return this.#body.vy; }
    get width() { return this.#body.width; }
    get height() { return this.#body.height; }

    /** pushed by a body it overlaps (entityGrid.js): see Player.push */
    push(axis, delta) {
        return this.#body.push(axis, delta);
    }

    /**
     * Ran into another body (pushed apart from it: entityGrid.js), a sheep or a player's box; the brain reacts next
     * tick (#bumped).
     * @param {{x: number, y: number, yaw?: number, speed?: number}} other
     */
    bumped(other) {
        this.#bumpedInto = other;
    }

    /** what it ran into since the last tick (bumped) */
    #bumpedInto = null;

    /** @param {number} tickTime seconds */
    tick(tickTime) {
        const input = this.#input;
        input.forward = 0;
        input.jump = this.#body.inWater;  // swims up, floats
        if (this.#bumpedInto !== null && this.#doing.state === "walk")
            this.#bumped(this.#doing, this.#bumpedInto);
        this.#bumpedInto = null;
        const d = this.#doing;
        d.left -= tickTime;
        if (d.left <= 0)
            this.#next();
        else if (d.state === "walk")
            this.#walk(d, tickTime);
        else if (d.state === "climb")
            this.#climb(d);
        else if (d.state === "back")
            input.forward = -1;
        else if (d.state === "eat" && !this.#canEat())
            d.left = 0;  // pushed off its grass
        // the head: down eating, up otherwise
        const pitch = this.#doing.state === "eat" && this.#doing.left > 0.2 ? -1.1 : 0;
        this.headPitch += Math.max(-4 * tickTime, Math.min(4 * tickTime, pitch - this.headPitch));
        const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
        this.#lookXY.x = this.#look.x = c;
        this.#lookXY.y = this.#look.y = s;
        this.#right.x = s;
        this.#right.y = -c;
        this.#body.tick(tickTime, input, this.#lookXY, this.#look, this.#right);
    }

    /** a state's time is up: what's next */
    #next() {
        const d = this.#doing, s = Settings.entities.sheep;
        if (d.state === "climb" || d.state === "back") {
            this.#doing = d.walk;
        } else if (d.state === "walk") {
            this.#doing = this.#canEat() && Math.random() < s.eatChance ? { state: "eat", left: s.eatTime } : idle();
        } else if (d.state === "eat") {
            this.#ate();
            this.#doing = idle();
        } else {
            this.#doing = this.#newWalk() ?? { state: "idle", left: 1 + Math.random() * 2 };
        }
    }

    /** a walk to a spot it can get to (#pickTarget), null if there's none */
    #newWalk() {
        const route = this.#pickTarget();
        return route === null ? null : {
            state: "walk", left: 10, ...route,
            // its progress: the nearest it's been to the target, seconds since it got nearer
            best: Infinity, since: 0,
            // turning: the way round (-1, 1; 0: to be chosen), turned the other way already, seconds blocked, through walls
            // (cornered), backed up already
            turnDir: 0, flipped: false, blocked: 0, forced: false, backedUp: false,
            // the climbs onto steps that failed
            fails: 0,
            // the time left when it last reacted to a bump (#bumped), null: not yet
            bumpedAt: null
        };
    }

    /** the walk somewhere else (something in the way): a spot away from where it was heading, or the walk ends */
    #reroute(w) {
        this.#newRoute(w, this.#pickTarget(this.yaw));
    }

    /** the walk on to a new spot (#pickTarget's), its progress and turning afresh; none: the walk ends */
    #newRoute(w, route) {
        if (route === null)
            w.left = 0;
        else
            Object.assign(w, route, { best: Infinity, since: 0, turnDir: 0, flipped: false, blocked: 0, forced: false });
    }

    /**
     * Walking, it ran into something ahead of it (within 70° of its heading; from behind or the side it's only pushed):
     * once in a while (BUMP_CALM) it reacts, by chance: stops (lets it pass), veers (along the other sheep if that one
     * walks, else away from it: #pickTarget), or goes on (sliding round it).
     */
    #bumped(w, other) {
        const towards = Math.atan2(other.y - this.y, other.x - this.x);
        if (Math.abs(angleTo(this.yaw, towards)) > BUMP_AHEAD || (w.bumpedAt !== null && w.bumpedAt - w.left < BUMP_CALM))
            return;
        w.bumpedAt = w.left;
        const r = Math.random();
        if (r < BUMP_STOP) {
            this.#doing = idle();
        } else if (r < BUMP_STOP + BUMP_VEER) {
            // along the other's way (the one of its two nearer to its own), if it walks; else away
            const along = other.yaw !== undefined && (other.speed ?? 0) > 0.2;
            const parallel = along && Math.abs(angleTo(this.yaw, other.yaw)) > Math.PI / 2 ? other.yaw + Math.PI : other.yaw;
            this.#newRoute(w, along ? this.#pickTarget(parallel, 0, Math.PI / 9) : this.#pickTarget(towards, Math.PI * 5 / 18, Math.PI * 11 / 18));
        }
    }

    /**
     * Walks to the target: the way (#wayTo) straight at it or along a wall, else elsewhere (#reroute); walking, not 0.3
     * nearer for 1.5 s (pushed against something, sliding the wrong way): elsewhere too. Facing its way (#turn) it walks; at a
     * step up it climbs (jumping when its head is about to touch the step's face: at walking speed the feet clear the
     * top before the body reaches it, and it lands on top; the head goes up with it).
     */
    #walk(w, tickTime) {
        const dx = w.target.x - this.x, dy = w.target.y - this.y, distance = Math.hypot(dx, dy);
        if (distance < 0.4) {
            w.left = 0;
            return;
        }
        const way = this.#wayTo(Math.atan2(dy, dx), w.steps);
        if (way === null)
            return this.#reroute(w);
        if (!this.#turn(w, way, tickTime))
            return;
        // walking (not turning: that takes its time): not 0.3 nearer for 1.5 s, elsewhere
        if (distance < w.best - 0.3) {
            w.best = distance;
            w.since = 0;
        } else if ((w.since += tickTime) > 1.5) {
            return this.#reroute(w);
        }
        this.#input.forward = 1;
        const top = this.#body.onGround && !this.#body.inWater ? this.#stepUp() : null;
        if (top !== null) {
            this.#input.jump = true;
            this.#doing = { state: "climb", left: 1.5, to: top, walk: w };
        }
    }

    /** jumped onto a step: on forward till it lands; short of the top: backs off for speed and tries again (twice) */
    #climb(c) {
        if (!this.#body.onGround && !this.#body.inWater) {
            this.#input.forward = 1;
            return;
        }
        this.#doing = c.walk;
        if (this.z < c.to - 0.1) {
            if (++c.walk.fails >= 2)
                this.#reroute(c.walk);
            else
                this.#doing = { state: "back", left: 0.4, walk: c.walk };
        }
    }

    /**
     * Turns towards a way, its head out of blocks (grazing a wall by TURN_GRAZE at most): the short way round, kept
     * till it faces the way (past half a turn the short way swaps sides); blocked, the other way round (once a turn:
     * else it'd sweep to and fro between two walls). Blocked that way too a while (0.3 s: cornered), it backs up once
     * for room (a corner), then turns anyway, through the wall (a dead end too narrow to turn in: no other way).
     * @returns {boolean} whether it faces the way closely enough to walk
     */
    #turn(w, way, tickTime) {
        const turn = angleTo(this.yaw, way), step = 3 * tickTime;
        if (Math.abs(turn) < 0.2) {
            w.turnDir = 0;
            w.flipped = false;
            w.blocked = 0;
            w.forced = false;
        }
        if (Math.abs(turn) <= step) {
            this.yaw = way;
            return true;
        }
        const clear = (dir) => w.forced || this.#headClear(this.yaw + dir * step, this.x, this.y, this.z, TURN_GRAZE);
        if (w.turnDir === 0)
            w.turnDir = Math.sign(turn);
        if (!clear(w.turnDir) && !w.flipped && clear(-w.turnDir)) {
            w.turnDir = -w.turnDir;
            w.flipped = true;
        }
        if (!clear(w.turnDir)) {
            if ((w.blocked += tickTime) > 0.3) {
                if (!w.backedUp) {
                    w.backedUp = true;
                    w.blocked = 0;
                    this.#doing = { state: "back", left: 0.8, walk: w };
                } else {
                    w.forced = true;
                }
            }
            return false;
        }
        this.yaw += w.turnDir * step;
        return Math.abs(angleTo(this.yaw, way)) <= 0.8;
    }

    /**
     * Which way it walks to a target in that direction: straight if it's walkable; else along a wall (one of the
     * axes' directions within 90° of it, the nearer first: it slides along the wall as the player does); null: neither.
     * @param {number} towards the target's direction, yaw
     * @param {boolean} steps whether the walk takes steps
     * @returns {number | null} a yaw
     */
    #wayTo(towards, steps) {
        if (this.#walkable(towards, steps))
            return towards;
        const along = [0, Math.PI / 2, Math.PI, -Math.PI / 2]
            .map(a => ({ a, off: Math.abs(angleTo(towards, a)) }))
            .filter(d => d.off < Math.PI / 2 - 0.05).sort((p, q) => p.off - q.off);
        for (const { a } of along)
            if (this.#walkable(a, steps))
                return a;
        return null;
    }

    /**
     * Whether it can walk on facing yaw: the ground just past its head flat (up or down a slab at most), or a step (a
     * block up or down) on a walk that takes them; its head clear of blocks (but at a step up: it jumps before).
     */
    #walkable(yaw, steps) {
        if (this.#body.inWater)
            return true;
        const c = Math.cos(yaw), s = Math.sin(yaw);
        const top = this.#ground(this.x + c * AHEAD, this.y + s * AHEAD, Math.floor(this.z + 0.01));
        if (top === null)
            return false;
        const rise = top - this.z;
        if (Math.abs(rise) > 1.05 || (Math.abs(rise) > 0.55 && !steps))
            return false;
        return rise > 0.55 || this.#headClear(yaw, this.x + c * 0.1, this.y + s * 0.1, this.z);
    }

    /**
     * A step up it's at, ready to jump onto: the ground ahead a block up and its face within its head's reach (the
     * head just about to touch it); its top, else null.
     */
    #stepUp() {
        const c = Math.cos(this.yaw), s = Math.sin(this.yaw), feet = Math.floor(this.z + 0.01);
        const top = this.#ground(this.x + c * AHEAD, this.y + s * AHEAD, feet);
        if (top === null || top - this.z <= 0.55 || top - this.z > 1.05)
            return null;
        // the face: where the ground first rises, from the body's front out
        for (let d = 0.45; d <= HEAD_REACH + 0.05; d += 0.05) {
            const t = this.#ground(this.x + c * d, this.y + s * d, feet);
            if (t !== null && t - this.z > 0.55)
                return top;
        }
        return null;
    }

    /**
     * The top of the ground at a point (in half blocks: a slab's counts), from a block above the feet down to 3 below;
     * null: none that close (a drop), or water there.
     * @param {number} px
     * @param {number} py
     * @param {number} feet the cell its feet are in
     * @returns {number | null}
     */
    #ground(px, py, feet) {
        const ix = Math.floor(px), iy = Math.floor(py), quarter = (Math.floor(px * 2) & 1) | (Math.floor(py * 2) & 1) << 1;
        if (!this.#world.isLoaded(ix, iy, feet))
            return null;
        for (let z = feet + 1; z >= feet - 3; z--) {
            const block = this.#world.blockAt(ix, iy, z), octants = blockOctants(block);
            // a model's box (a fence's post or arm, a closed gate; exactly: beside it, the ground under it) counts as a
            // block and a half: never a step (the player can jump onto one)
            const fx = px - ix, fy = py - iy;
            if (getBlockById(block)?.shape && modelCollisionBoxes(block, (dx, dy) => this.#world.blockAt(ix + dx, iy + dy, z))
                .some(b => fx >= b[0] && fx < b[3] && fy >= b[1] && fy < b[4]))
                return z + 1.5;
            if (octants >> (quarter | 4) & 1)
                return z + 1;
            if (octants >> quarter & 1)
                return z + 0.5;
            if (isLiquid(block))
                return null;
        }
        return null;
    }

    /**
     * In water, the nearest land it can climb out onto (ring by ring, up to SHORE_REACH blocks; the ground at most 1.5
     * above it: swimming up, a hop over a bank's edge, as the player's), a random one of the nearest; null if none.
     * @returns {{target: {x: number, y: number}, steps: boolean} | null}
     */
    #shore() {
        const ix = Math.floor(this.x), iy = Math.floor(this.y), feet = Math.floor(this.z + 0.01);
        for (let r = 1; r <= SHORE_REACH; r++) {
            const found = [];
            for (let dy = -r; dy <= r; dy++)
                for (let dx = -r; dx <= r; dx++) {
                    if (Math.max(Math.abs(dx), Math.abs(dy)) !== r)
                        continue;
                    const top = this.#ground(ix + dx + 0.5, iy + dy + 0.5, feet);
                    if (top !== null && top - this.z <= 1.5)
                        found.push({ x: ix + dx + 0.5, y: iy + dy + 0.5 });
                }
            if (found.length > 0)
                return { target: found[Math.floor(Math.random() * found.length)], steps: true };
        }
        return null;
    }

    /**
     * A spot 2..7 blocks away it can walk to, the ground on the straight way there (every half block) looked at: no
     * wall, drop of 2 or more or water on it; a step a block up or down on it only now and then
     * (Settings.entities.sheep.stepChance: then the walk takes its steps). Any way, or off a direction by from..to
     * either side (away from it: 60°..180°, the default). In water: the shore (#shore), else any way (it swims).
     * @param {number} [around] the yaw it's measured from
     * @returns {{target: {x: number, y: number}, steps: boolean} | null}
     */
    #pickTarget(around = null, from = Math.PI / 3, to = Math.PI) {
        if (this.#body.inWater) {
            const angle = Math.random() * Math.PI * 2;
            return this.#shore() ?? { target: { x: this.x + Math.cos(angle) * 5, y: this.y + Math.sin(angle) * 5 }, steps: true };
        }
        for (let tries = 0; tries < 8; tries++) {
            const angle = around === null ? Math.random() * Math.PI * 2 :
                around + (Math.random() < 0.5 ? -1 : 1) * (from + Math.random() * (to - from));
            const d = 2 + Math.random() * 5, c = Math.cos(angle), s = Math.sin(angle);
            let height = this.z, steps = false, ok = true;
            for (let t = 0.5; t <= d && ok; t += 0.5) {
                const top = this.#ground(this.x + c * t, this.y + s * t, Math.floor(height + 0.01));
                if (top === null || Math.abs(top - height) > 1.05)
                    ok = false;
                else {
                    steps ||= Math.abs(top - height) > 0.55;
                    height = top;
                }
            }
            if (ok && (!steps || Math.random() < Settings.entities.sheep.stepChance))
                return { target: { x: this.x + c * d, y: this.y + s * d }, steps };
        }
        return null;
    }

    /**
     * Whether its head would be out of blocks facing yaw with its feet at x, y, z (HEAD_POINTS, against what the
     * player's physics collides with: collidesAt, a fence's post exactly); inset: the points that much inside its
     * corners (blocks).
     */
    #headClear(yaw, x, y, z, inset = 0) {
        const c = Math.cos(yaw), s = Math.sin(yaw);
        for (let [side, forward, up] of HEAD_POINTS) {
            // a little inside the head's corners (turning: grazing a wall is fine)
            forward -= inset;
            side -= Math.sign(side) * inset;
            // the sheep's frame: forward along the yaw, its right side (side > 0) clockwise from it
            const px = x + c * forward + s * side, py = y + s * forward - c * side, pz = z + up;
            if (collidesAt(this.#world, px, py, pz))
                return false;
        }
        return true;
    }

    /** standing on a grass block or in a short grass plant */
    #canEat() {
        const ix = Math.floor(this.x), iy = Math.floor(this.y), iz = Math.floor(this.z + 0.01);
        const cell = this.#world.blockAt(ix, iy, iz);
        return this.#body.onGround && ((isXQuads(cell) && !isLiquid(cell)) || this.#world.blockAt(ix, iy, iz - 1) === GRASS);
    }

    /** done eating: the plant in its cell, else the grass block under it (to dirt) */
    #ate() {
        const ix = Math.floor(this.x), iy = Math.floor(this.y), iz = Math.floor(this.z + 0.01);
        const cell = this.#world.blockAt(ix, iy, iz);
        if (isXQuads(cell) && !isLiquid(cell))
            this.#world.setBlock(ix, iy, iz, removed(cell));
        else if (this.#world.blockAt(ix, iy, iz - 1) === GRASS && !isSolid(cell))
            // resting: it grows grass again only after a while (world/randomTicks.js)
            this.#world.setBlock(ix, iy, iz - 1, withProperty(DIRT, "rest", getBlockById(DIRT).property("rest").values - 1));
    }
}

/** a short while standing */
function idle() {
    return { state: "idle", left: 1 + Math.random() * 4 };
}

/** the turn from one yaw to another, -π..π */
function angleTo(from, to) {
    const d = to - from;
    return Math.atan2(Math.sin(d), Math.cos(d));
}
