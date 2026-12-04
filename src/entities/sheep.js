import { BLOCK_IDS, collisionOctants, getBlockById, isLiquid, isSolid, isXQuads, removed, withProperty } from "../blocks.js";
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
 * the brain keeps it out of blocks: points around it (its front corners, low and high; in blocks from the feet, in the
 * sheep's frame: sideways, forward, up) mustn't be in a block before it turns or walks.
 */
const HEAD = SHEEP_BOXES.find(b => b.turn === "head");
const HEAD_POINTS = [HEAD.from[0], HEAD.from[0] + HEAD.size[0]].flatMap(side =>
    [HEAD.from[2] + 0.5, HEAD.from[2] + HEAD.size[2] - 0.5].map(up => [side, HEAD.from[1] + HEAD.size[1], up].map(c => c / 16)));

/**
 * A sheep (docs/proposals/entities.md), in the world worker: a body moved by a brain. It stands (idle), walks to a spot
 * a few blocks away (wander: turning towards it, jumping onto a step it's stuck at, not to a drop or into deep water),
 * or eats (head down on a grass block, which then turns to dirt; a short grass plant in its cell is eaten first).
 */
export class Sheep {
    kind = 0;
    /** which way it faces, radians (0 along +x, growing towards +y) */
    yaw = Math.random() * Math.PI * 2;
    /** its head turned down (eating), radians */
    headPitch = 0;
    #world;
    #body;
    /** @type {"idle" | "wander" | "eat"} */
    #state = "idle";
    /** seconds left in the state */
    #left = 1;
    /** where it walks to */
    #target = { x: 0, y: 0 };
    /** stuck walking: seconds without getting closer, the distance then */
    #stuck = 0;
    #lastDistance = Infinity;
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

    /** what it's doing: an index into ENTITY_STATES */
    get state() { return ENTITY_STATES.indexOf(this.#state); }
    /** how fast its body moves on the ground, blocks per second */
    get speed() { return Math.hypot(this.#body.vx, this.#body.vy); }

    get x() { return this.#body.x; }
    get y() { return this.#body.y; }
    get z() { return this.#body.z; }

    /** @param {number} tickTime seconds */
    tick(tickTime) {
        this.#left -= tickTime;
        const input = this.#input;
        input.forward = 0;
        input.jump = this.#body.inWater;  // swims up, floats
        if (this.#state === "wander")
            this.#walk(tickTime);
        else if (this.#state === "eat")
            this.#eat();
        if (this.#left <= 0)
            this.#next();
        // the head: down eating, up otherwise
        const pitch = this.#state === "eat" && this.#left > 0.2 ? -1.1 : 0;
        this.headPitch += Math.max(-4 * tickTime, Math.min(4 * tickTime, pitch - this.headPitch));
        const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
        this.#lookXY.x = this.#look.x = c;
        this.#lookXY.y = this.#look.y = s;
        this.#right.x = s;
        this.#right.y = -c;
        this.#body.tick(tickTime, input, this.#lookXY, this.#look, this.#right);
    }

    /** the next state, when this one's time is up */
    #next() {
        const s = Settings.entities.sheep;
        if (this.#state === "eat")
            this.#ate();
        if (this.#state === "wander" && this.#canEat() && Math.random() < s.eatChance) {
            this.#state = "eat";
            this.#left = s.eatTime;
        } else if (this.#state !== "idle") {
            this.#state = "idle";
            this.#left = 1 + Math.random() * 4;
        } else if (this.#pickTarget()) {
            this.#state = "wander";
            this.#left = 10;
            this.#stuck = 0;
            this.#lastDistance = Infinity;
        } else {
            this.#left = 1 + Math.random() * 2;
        }
    }

    /** turns towards the target and walks; arrived or stuck: the state ends */
    #walk(tickTime) {
        const dx = this.#target.x - this.x, dy = this.#target.y - this.y, distance = Math.hypot(dx, dy);
        if (distance < 0.4) {
            this.#left = 0;
            return;
        }
        let turn = Math.atan2(dy, dx) - this.yaw;
        turn = Math.atan2(Math.sin(turn), Math.cos(turn));
        // turning: not with the head into a block (then it gives up after a while: stuck)
        const yaw = this.yaw + Math.max(-3 * tickTime, Math.min(3 * tickTime, turn));
        if (this.#headClear(yaw, this.x, this.y, this.z))
            this.yaw = yaw;
        else
            this.#stuck += tickTime;
        if (Math.abs(turn) > 0.8) {
            if (this.#stuck > 2)
                this.#left = 0;
            return;
        }
        // walking: not with the head into a block, unless it's a step it climbs: clear with its feet on top of the step
        // (the next block up; on the ground it jumps, in the air it keeps going onto it)
        const c = Math.cos(this.yaw) * 0.1, s = Math.sin(this.yaw) * 0.1;
        if (!this.#headClear(this.yaw, this.x + c, this.y + s, this.z)) {
            if (!this.#headClear(this.yaw, this.x + c, this.y + s, Math.floor(this.z + 0.01) + 1.01)) {
                this.#left = 0;
                return;
            }
            if (this.#body.onGround)
                this.#input.jump = true;
        }
        this.#input.forward = 1;
        // not getting closer: jump (a step up); still stuck after a while: give up
        if (distance > this.#lastDistance - 0.5 * tickTime) {
            this.#stuck += tickTime;
            if (this.#stuck > 0.3 && this.#body.onGround)
                this.#input.jump = true;
            if (this.#stuck > 2)
                this.#left = 0;
        } else {
            this.#stuck = 0;
        }
        this.#lastDistance = Math.min(this.#lastDistance, distance);
    }

    /**
     * A spot 2..7 blocks away with ground under it (not more than 2 blocks below its feet, no deep water).
     * @returns {boolean} whether one was found
     */
    #pickTarget() {
        for (let tries = 0; tries < 4; tries++) {
            const angle = Math.random() * Math.PI * 2, d = 2 + Math.random() * 5;
            const tx = this.x + Math.cos(angle) * d, ty = this.y + Math.sin(angle) * d;
            const ix = Math.floor(tx), iy = Math.floor(ty), feet = Math.floor(this.z + 0.01);
            if (!this.#world.isLoaded(ix, iy, feet))
                continue;
            // the ground: the first cell that stops it, from a step up down to a drop of 2
            let ground = null;
            for (let z = feet + 1; z >= feet - 3 && ground === null; z--)
                if (collisionOctants(this.#world.blockAt(ix, iy, z)) !== 0 || isLiquid(this.#world.blockAt(ix, iy, z)))
                    ground = z;
            if (ground === null || isLiquid(this.#world.blockAt(ix, iy, ground)))
                continue;
            this.#target.x = tx;
            this.#target.y = ty;
            return true;
        }
        return false;
    }

    /**
     * Whether its head would be out of blocks facing yaw with its feet at x, y, z (HEAD_POINTS: the half blocks the
     * player's physics collides with).
     */
    #headClear(yaw, x, y, z) {
        const c = Math.cos(yaw), s = Math.sin(yaw);
        for (const [side, forward, up] of HEAD_POINTS) {
            // the sheep's frame: forward along the yaw, its right side (side > 0) clockwise from it
            const px = x + c * forward + s * side, py = y + s * forward - c * side, pz = z + up;
            const block = this.#world.blockAt(Math.floor(px), Math.floor(py), Math.floor(pz));
            const octant = (Math.floor(px * 2) & 1) | (Math.floor(py * 2) & 1) << 1 | (Math.floor(pz * 2) & 1) << 2;
            if ((collisionOctants(block) >> octant & 1) !== 0)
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

    #eat() {
        // pushed off its grass: stops
        if (!this.#canEat())
            this.#left = Math.min(this.#left, 0);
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
