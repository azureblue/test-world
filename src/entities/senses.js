import { BLOCK_IDS, blockOctants, collidesAt, getBlockById, isLiquid, isSolid, isXQuads, modelCollisionBoxes, removed, withProperty } from "../blocks.js";

const DIRT = BLOCK_IDS.DIRT >>> 0, GRASS = BLOCK_IDS.DIRT_GRASS >>> 0;
/** how far it looks for the shore swimming (blocks, shore) */
const SHORE_REACH = 12;

/**
 * Where an animal's head is (docs/proposals/entities.md, the head out of walls), from its model's head boxes: points
 * around it (their front corners, low and high; in blocks from the feet, in its frame: sideways, forward, up) that
 * mustn't be in a block before it turns or walks; how far it reaches forward (from its middle); how far ahead it looks
 * at the ground walking: past the head (which would meet a step first).
 * @param {Array<import("./sheepModel.js").EntityBox>} boxes the model's
 * @returns {{points: number[][], reach: number, ahead: number}}
 */
export function headOf(boxes) {
    const head = boxes.filter(b => b.turn === "head");
    const points = head.flatMap(box => [box.from[0], box.from[0] + box.size[0]].flatMap(side =>
        [box.from[2] + 0.5, box.from[2] + box.size[2] - 0.5].map(up => [side, box.from[1] + box.size[1], up].map(c => c / 16))));
    const reach = Math.max(...head.map(box => box.from[1] + box.size[1])) / 16;
    return { points, reach, ahead: reach + 0.15 };
}

/**
 * What an animal can tell about the world around it (docs/proposals/entities.md, the library): questions only, its
 * model's head counted; and eating where it stands.
 */
export class Senses {
    #animal;
    #world;
    #head;

    /**
     * @param {import("./animal.js").Animal} animal
     * @param {import("../player.js").World & {setBlock: (ix: number, iy: number, iz: number, value: number) => boolean}} world
     * @param {{points: number[][], reach: number, ahead: number}} head headOf its model
     */
    constructor(animal, world, head) {
        this.#animal = animal;
        this.#world = world;
        this.#head = head;
    }

    /**
     * The top of the ground at a point (in half blocks: a slab's counts), from a block above the feet down to 3 below;
     * null: none that close (a drop), or water there. A model's box (a fence's post or arm, a closed gate; exactly:
     * beside it, the ground under it) counts as a block and a half: never a step (the player can jump onto one).
     * @param {number} feet the cell its feet are in
     * @returns {number | null}
     */
    ground(px, py, feet) {
        const world = this.#world;
        const ix = Math.floor(px), iy = Math.floor(py), quarter = (Math.floor(px * 2) & 1) | (Math.floor(py * 2) & 1) << 1;
        // a column not simulated (entities.js) as one not loaded: nowhere to step
        if (!world.isLoaded(ix, iy, feet) || this.#animal.others?.simulated(ix, iy) === false)
            return null;
        for (let z = feet + 1; z >= feet - 3; z--) {
            const block = world.blockAt(ix, iy, z), octants = blockOctants(block);
            const fx = px - ix, fy = py - iy;
            if (getBlockById(block)?.shape && modelCollisionBoxes(block, (dx, dy) => world.blockAt(ix + dx, iy + dy, z))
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
     * Whether it can walk on facing yaw: the ground just past its head flat (up or down a slab at most), or a step (a
     * block up or down) on a walk that takes them; its head clear of blocks (but at a step up: it jumps before). In
     * water anywhere (it swims).
     */
    walkable(yaw, steps) {
        const a = this.#animal;
        if (a.body.inWater)
            return true;
        const c = Math.cos(yaw), s = Math.sin(yaw), ahead = this.#head.ahead;
        const top = this.ground(a.x + c * ahead, a.y + s * ahead, Math.floor(a.z + 0.01));
        if (top === null)
            return false;
        const rise = top - a.z;
        if (Math.abs(rise) > 1.05 || (Math.abs(rise) > 0.55 && !steps))
            return false;
        return rise > 0.55 || this.headClear(yaw, a.x + c * 0.1, a.y + s * 0.1, a.z);
    }

    /**
     * A step up it's at, ready to jump onto: the ground ahead a block up and its face within its head's reach (the
     * head just about to touch it); its top, else null.
     */
    stepUp() {
        const a = this.#animal, c = Math.cos(a.yaw), s = Math.sin(a.yaw), feet = Math.floor(a.z + 0.01);
        const top = this.ground(a.x + c * this.#head.ahead, a.y + s * this.#head.ahead, feet);
        if (top === null || top - a.z <= 0.55 || top - a.z > 1.05)
            return null;
        // the face: where the ground first rises, from the body's front out
        for (let d = 0.45; d <= this.#head.reach + 0.05; d += 0.05) {
            const t = this.ground(a.x + c * d, a.y + s * d, feet);
            if (t !== null && t - a.z > 0.55)
                return top;
        }
        return null;
    }

    /**
     * Whether its head would be out of blocks facing yaw with its feet at x, y, z (the head's points, against what
     * the player's physics collides with: collidesAt, a fence's post exactly); inset: the points that much inside its
     * corners (blocks).
     */
    headClear(yaw, x, y, z, inset = 0) {
        const c = Math.cos(yaw), s = Math.sin(yaw);
        for (let [side, forward, up] of this.#head.points) {
            // a little inside the head's corners (turning: grazing a wall is fine)
            forward -= inset;
            side -= Math.sign(side) * inset;
            // its frame: forward along the yaw, its right side (side > 0) clockwise from it
            const px = x + c * forward + s * side, py = y + s * forward - c * side, pz = z + up;
            if (collidesAt(this.#world, px, py, pz))
                return false;
        }
        return true;
    }

    /**
     * In water, the nearest land it can climb out onto (ring by ring, up to SHORE_REACH blocks; the ground at most 1.5
     * above it: swimming up, a hop over a bank's edge, as the player's), a random one of the nearest; null if none.
     * @returns {{target: {x: number, y: number}, steps: boolean} | null}
     */
    shore() {
        const a = this.#animal, ix = Math.floor(a.x), iy = Math.floor(a.y), feet = Math.floor(a.z + 0.01);
        for (let r = 1; r <= SHORE_REACH; r++) {
            const found = [];
            for (let dy = -r; dy <= r; dy++)
                for (let dx = -r; dx <= r; dx++) {
                    if (Math.max(Math.abs(dx), Math.abs(dy)) !== r)
                        continue;
                    const top = this.ground(ix + dx + 0.5, iy + dy + 0.5, feet);
                    if (top !== null && top - a.z <= 1.5)
                        found.push({ x: ix + dx + 0.5, y: iy + dy + 0.5 });
                }
            if (found.length > 0)
                return { target: found[Math.floor(Math.random() * found.length)], steps: true };
        }
        return null;
    }

    /**
     * A spot 2..7 blocks away it can walk to, the ground on the straight way there (every half block) looked at: no
     * wall, drop of 2 or more or water on it. A flat way if any of the ways tried is (it keeps to its level); only with
     * a step on every one (a block up or down: hemmed in) one with a step, now and then (its kind's stepChance: then the
     * walk takes its steps). Any way, or off a direction by from..to either side (away from it: 60°..180°, the default).
     * @param {number} [around] the yaw it's measured from
     * @returns {{target: {x: number, y: number}, steps: boolean} | null}
     */
    pickSpot(around = null, from = Math.PI / 3, to = Math.PI) {
        const a = this.#animal;
        let stepped = null;
        for (let tries = 0; tries < 8; tries++) {
            const angle = around === null ? Math.random() * Math.PI * 2 :
                around + (Math.random() < 0.5 ? -1 : 1) * (from + Math.random() * (to - from));
            const d = 2 + Math.random() * 5, c = Math.cos(angle), s = Math.sin(angle);
            let height = a.z, steps = false, ok = true;
            for (let t = 0.5; t <= d && ok; t += 0.5) {
                const top = this.ground(a.x + c * t, a.y + s * t, Math.floor(height + 0.01));
                if (top === null || Math.abs(top - height) > 1.05)
                    ok = false;
                else {
                    steps ||= Math.abs(top - height) > 0.55;
                    height = top;
                }
            }
            if (ok && !steps)
                return { target: { x: a.x + c * d, y: a.y + s * d }, steps };
            if (ok && stepped === null)
                stepped = { target: { x: a.x + c * d, y: a.y + s * d }, steps };
        }
        return stepped !== null && Math.random() < a.settings.stepChance ? stepped : null;
    }

    /** standing on a grass block or in a short grass plant */
    onGrass() {
        const a = this.#animal, world = this.#world;
        const ix = Math.floor(a.x), iy = Math.floor(a.y), iz = Math.floor(a.z + 0.01);
        const cell = world.blockAt(ix, iy, iz);
        return a.body.onGround && ((isXQuads(cell) && !isLiquid(cell)) || world.blockAt(ix, iy, iz - 1) === GRASS);
    }

    /** eats where it stands: the plant in its cell, else the grass block under it (to dirt) */
    eat() {
        const a = this.#animal, world = this.#world;
        const ix = Math.floor(a.x), iy = Math.floor(a.y), iz = Math.floor(a.z + 0.01);
        const cell = world.blockAt(ix, iy, iz);
        if (isXQuads(cell) && !isLiquid(cell))
            world.setBlock(ix, iy, iz, removed(cell));
        else if (world.blockAt(ix, iy, iz - 1) === GRASS && !isSolid(cell))
            // resting: it grows grass again only after a while (world/randomTicks.js)
            world.setBlock(ix, iy, iz - 1, withProperty(DIRT, "rest", getBlockById(DIRT).property("rest").values - 1));
    }
}
