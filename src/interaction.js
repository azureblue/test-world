import {
    axisFacing, BLOCK_HEIGHT_FULL, BLOCK_IDS, blockFacing, blockHeight, blockOctants, blockProperty, faceFacing, FULL_OCTANTS, flooded, getBlockById,
    HALF_SHAPES, isFlowing, isLiquid, isShaped, isSolid, isXQuads, modelState, octantsBox, removed, SHAPES, SIDE_STEPS, standsInWater, WATER_SURFACE_LEVEL,
    withFacing, withHeight, withProperty, withShape
} from "./blocks.js";
import { ItemBar } from "./itemBar.js";
import { Player } from "./player.js";
import { Settings } from "./settings.js";
import { Particles } from "./world/particles.js";
import { World } from "./world/world.js";

/**
 * Breaking and placing blocks: the block the camera looks at ({@link target}, updated every frame), removed with the
 * left mouse button, the item bar's block placed on the face looked at with the right one.
 *
 * A block goes into the cell in front of the face aimed at. A shaped item (a slab kind) places the piece of its variant
 * (the item bar's), its octants by where it's aimed at (pieceOctants); into a shaped block of the same kind there it
 * adds them (all filled: the full block). Nothing else goes into a shaped block's cell (a cube, even of its material, a
 * piece of another kind): past one there (its own inner face aimed at, or one the ray went into through its open part)
 * the cell beyond it, next to it (#destination). Water used on a shaped block waterlogs it, as does placing one into
 * water; broken, it leaves the water.
 */
export class BlockInteraction {
    #world;
    #player;
    #itemBar;
    #particles;
    /** @type {ReturnType<World["raycasti"]>} */
    #target = null;
    /** where the target was looked at from, and the direction */
    #eye = { x: 0, y: 0, z: 0 };
    #direction = { x: 0, y: 0, z: 0 };

    /**
     * @param {World} world
     * @param {Player} player
     * @param {ItemBar} itemBar
     * @param {Particles} [particles] the broken blocks' fragments go here
     */
    constructor(world, player, itemBar, particles = null) {
        this.#world = world;
        this.#player = player;
        this.#itemBar = itemBar;
        this.#particles = particles;
    }

    /** the block looked at (and the face hit), or null */
    get target() {
        return this.#target;
    }

    /**
     * @param {{x: number, y: number, z: number}} eye
     * @param {{x: number, y: number, z: number}} direction unit length
     */
    update(eye, direction) {
        // copied: the camera's vectors change
        this.#eye.x = eye.x; this.#eye.y = eye.y; this.#eye.z = eye.z;
        this.#direction.x = direction.x; this.#direction.y = direction.y; this.#direction.z = direction.z;
        this.#target = this.#world.raycasti(eye, direction, Settings.interaction.reach);
    }

    /**
     * Removes the block looked at, throwing out its fragments; a plant in water leaves its water. What stood on it goes
     * too: a plant on top, a torch on it or on its side (#supportedBy).
     */
    breakBlock() {
        const t = this.#target;
        if (t === null || !this.#remove(t.x, t.y, t.z, t.block))
            return;
        for (const [dx, dy, dz] of NEIGHBOURS) {
            const x = t.x + dx, y = t.y + dy, z = t.z + dz, block = this.#world.blockAt(x, y, z);
            if (supportedFrom(block, -dx, -dy, -dz))
                this.#remove(x, y, z, block);
        }
    }

    /** removes a block, throwing out its fragments, and a door's other half with it; whether it changed anything */
    #remove(x, y, z, block) {
        if (!this.#world.setBlock(x, y, z, removed(block)))
            return false;
        this.#particles?.spawnBlockBreak(x, y, z, block, this.#world);
        const other = otherHalf(this.#world, x, y, z, block);
        if (other !== null)
            this.#remove(x, y, other.z, other.block);
        return true;
    }

    /** Uses the block looked at if it can be used (a gate: opens or closes), else places the item bar's block on it. */
    placeBlock() {
        const t = this.#target;
        if (t === null || (t.nx === 0 && t.ny === 0 && t.nz === 0))
            return; // nothing looked at, or the camera is inside the block (no face was hit)
        const world = this.#world;
        if (getBlockById(t.block)?.shape?.toggles) {
            if (isTall(t.block)) {
                // a door: both halves, turned as they are (it opens to its hinge's side)
                const open = 1 - blockProperty(t.block, "open"), other = otherHalf(world, t.x, t.y, t.z, t.block);
                world.setBlock(t.x, t.y, t.z, withProperty(t.block, "open", open));
                if (other !== null)
                    world.setBlock(t.x, t.y, other.z, withProperty(other.block, "open", open));
            } else {
                world.setBlock(t.x, t.y, t.z, this.#toggled(t));
            }
            return;
        }
        const placed = this.#itemBar.block;
        if (placed === BLOCK_IDS.EMPTY)
            return; // an empty slot
        if (isLiquid(placed) && (isShaped(t.block) || standsInWater(t.block) && !isXQuads(t.block)) && !isLiquid(t.block)) {
            // water on a slab or stairs, a fence: waterlogged
            world.setBlock(t.x, t.y, t.z, flooded(t.block, BLOCK_HEIGHT_FULL));
            return;
        }
        // a plant aimed at is replaced (its cell taken, as in Minecraft), not built on or next to; a piece merges into a
        // shaped block of its kind; anything else goes next to one
        const to = isXQuads(t.block) && !isLiquid(placed) ? this.#inTarget(t)
            : this.#destination(t, cell => isShaped(placed) && getBlockById(cell) === getBlockById(placed));
        if (to === null)
            return;
        // a plant only on solid ground (not on another plant, a slab, a fence, air)
        if (isXQuads(placed) && !isSolid(world.blockAt(to.cell[0], to.cell[1], to.cell[2] - 1)))
            return;
        if (isShaped(placed)) {
            this.#placePiece(to, placed, this.#itemBar.variant);
            return;
        }
        const [px, py, pz] = to.cell;
        const cell = world.blockAt(px, py, pz);
        if (getBlockById(placed).orient === "face") {
            // a torch: on the floor or a wall of a solid block (not under one), on top of a model that supports it (a
            // fence post), into an empty cell; nothing to bump into. A plant aimed at: in its place, on the floor
            const plant = isXQuads(t.block);
            const facing = plant ? 0 : faceFacing(to.normal);
            const onto = plant ? isSolid(world.blockAt(px, py, pz - 1))
                : isSolid(t.block) || (facing === 0 && getBlockById(t.block)?.shape?.supports === true);
            if (facing !== null && onto && (cell === BLOCK_IDS.EMPTY || plant))
                world.setBlock(px, py, pz, withFacing(placed, facing));
            return;
        }
        if (isTall(placed)) {
            this.#placeDoor(px, py, pz, placed, to.local);
            return;
        }
        if (!this.#fitsPlayer(px, py, pz))
            return;
        let block = placed;
        const orient = getBlockById(placed).orient;
        if (orient === "axis") {
            // a trunk lies along the axis of the face it's placed on
            block = withFacing(placed, axisFacing(to.normal));
        } else if (orient === "horizontal") {
            // a gate across the way the player looks, opening away from them
            const d = this.#direction;
            block = withFacing(placed, Math.abs(d.x) > Math.abs(d.y) ? (d.x > 0 ? 4 : 2) : (d.y > 0 ? 3 : 1));
        }
        if (isLiquid(placed)) {
            // placed water gets the level water has there: full under other water, the surface level otherwise
            block = withHeight(placed, isLiquid(world.blockAt(px, py, pz + 1)) ? BLOCK_HEIGHT_FULL : WATER_SURFACE_LEVEL);
        } else if (standsInWater(placed) && isLiquid(cell)) {
            // a plant, a fence placed into water stays in it
            block = flooded(block, blockHeight(cell), isFlowing(cell));
        }
        world.setBlock(px, py, pz, block);
    }

    /**
     * A door placed with its lower half at a cell: on solid ground, both cells free (or a plant there, replaced), not
     * into the player; across the way the player looks, hinged (its hinge property) on the side nearer the point aimed
     * at (the side it opens to: where the open door stands, its open collision box).
     * @param {number[]} local the point aimed at in the cell (0..1 per axis)
     */
    #placeDoor(px, py, pz, placed, local) {
        const world = this.#world;
        const free = (b) => b === BLOCK_IDS.EMPTY || (isXQuads(b) && !isLiquid(b));
        if (!isSolid(world.blockAt(px, py, pz - 1)) || !free(world.blockAt(px, py, pz)) || !free(world.blockAt(px, py, pz + 1)))
            return;
        if (!this.#fitsPlayer(px, py, pz) || !this.#fitsPlayer(px, py, pz + 1))
            return;
        const d = this.#direction;
        const facing = Math.abs(d.x) > Math.abs(d.y) ? (d.x > 0 ? 4 : 2) : (d.y > 0 ? 3 : 1);
        const turned = withFacing(placed, facing), model = getBlockById(placed).shape;
        // how far the point aimed at is from where the door stands open with a hinge (on the ground)
        const away = (hinge) => {
            const open = withProperty(withProperty(turned, "open", 1), "hinge", hinge);
            const [x0, y0, , x1, y1] = model.collisionBoxes(facing, 0, modelState(open))[0];
            return Math.hypot(local[0] - (x0 + x1) / 2, local[1] - (y0 + y1) / 2);
        };
        const hinged = withProperty(turned, "hinge", away(1) < away(0) ? 1 : 0);
        world.setBlock(px, py, pz, withProperty(hinged, "half", 0));
        world.setBlock(px, py, pz + 1, withProperty(hinged, "half", 1));
    }

    /**
     * A gate (Model.toggles) opened or closed: opening, it swings away from the player (turned round if they're on the
     * side it opens to).
     * @param {{x: number, y: number, z: number, block: number}} t the target
     */
    #toggled(t) {
        const open = blockProperty(t.block, "open");
        let block = withProperty(t.block, "open", 1 - open);
        const facing = blockFacing(t.block);
        if (open === 0 && facing >= 1 && facing <= 4) {
            const [dx, dy] = SIDE_STEPS[facing - 1];
            if ((this.#eye.x - t.x - 0.5) * dx + (this.#eye.y - t.y - 0.5) * dy > 0)
                block = withFacing(block, (facing + 1) % 4 + 1);
        }
        return block;
    }

    /** a shaped block placed into a cell: waterlogged if there's water in it, flowing if that was flowing water */
    #intoWater(x, y, z, block) {
        const cell = this.#world.blockAt(x, y, z);
        return isLiquid(cell) ? flooded(block, BLOCK_HEIGHT_FULL, isFlowing(cell)) : block;
    }

    /**
     * The target's own cell as the destination (a plant replaced): the point aimed at in it (in the cell, 0..1 per
     * axis: a piece's octants by it).
     */
    #inTarget(t) {
        const normal = [t.nx, t.ny, t.nz], cell = [t.x, t.y, t.z];
        const local = ["x", "y", "z"].map((k, i) => Math.min(Math.max(this.#eye[k] + this.#direction[k] * t.t - normal[i] * 1e-4 - cell[i], 0), 1 - 1e-4));
        return { cell, local, normal };
    }

    /**
     * Where a block placed on the face hit goes: the cell just in front of it and the point aimed at there (in the
     * cell, 0..1 per axis). A shaped block there (the hit block itself, its inner face hit, or one the ray went into
     * through its open part) that it doesn't go into (mergesInto): the cell beyond it along the face's normal, the
     * point on its face towards the shaped block. Null where that's solid, or shaped and not merged into.
     * @param {(block: number) => boolean} mergesInto whether the block goes into a shaped block there
     * @returns {{cell: number[], local: number[], normal: number[]} | null}
     */
    #destination(t, mergesInto) {
        const normal = [t.nx, t.ny, t.nz];
        const point = ["x", "y", "z"].map((k, i) => this.#eye[k] + this.#direction[k] * t.t + normal[i] * 1e-4);
        let cell = point.map(Math.floor);
        let local = point.map((v, i) => v - cell[i]);
        const first = this.#world.blockAt(cell[0], cell[1], cell[2]);
        if (isShaped(first) && !mergesInto(first)) {
            cell = cell.map((c, i) => c + normal[i]);
            local = local.map((v, i) => normal[i] > 0 ? 1e-4 : normal[i] < 0 ? 1 - 1e-4 : v);
        }
        const block = this.#world.blockAt(cell[0], cell[1], cell[2]);
        // a model block (a torch) isn't replaced
        return isSolid(block) || (isShaped(block) && !mergesInto(block)) || getBlockById(block)?.shape ? null : { cell, local, normal };
    }

    /**
     * A shaped item's piece placed (see the class) at the destination, its octants by where it's aimed at; added to a
     * shaped block (of its kind) there.
     * @param {{cell: number[], local: number[], normal: number[]}} to #destination
     * @param {number} placed the item's block (a slab kind)
     * @param {string} variant VARIANTS
     */
    #placePiece(to, placed, variant) {
        const [x, y, z] = to.cell;
        const octants = pieceOctants(variant, to.normal, to.local, this.#direction);
        const cell = this.#world.blockAt(x, y, z);
        let block;
        if (isShaped(cell)) {
            const merged = blockOctants(cell) | octants;
            if (merged === blockOctants(cell))
                return;
            block = merged === FULL_OCTANTS ? BLOCK_IDS[getBlockById(placed).full] >>> 0 : withShape(cell, merged);
        } else {
            block = this.#intoWater(x, y, z, withShape(placed, octants));
        }
        if (this.#fitsPlayer(x, y, z, octantsBox(octants & ~blockOctants(cell))))
            this.#world.setBlock(x, y, z, block);
    }

    /**
     * Whether a block can be placed there: not into the player, unless it can lift the player onto it (swimming,
     * jumping, a slab under the feet).
     * @param {number[]} [box] the part of the cell the block fills (octantsBox), the whole by default
     */
    #fitsPlayer(px, py, pz, box = [0, 0, 0, 1, 1, 1]) {
        const player = this.#player;
        const intoPlayer = player.intersectsBlock(px, py, pz, box) && !(player.mode === "fly" && player.noclip);
        return !intoPlayer || player.canStepOnto(pz, box[5]);
    }
}

/**
 * The octants of a piece placed into a cell, by where it's aimed at: the point just in front of the face (in the cell),
 * in the octant o.
 * - slab: the lower or the upper half, o's (on a top face the lower, on a bottom face the upper, on a side the one
 *   aimed at);
 * - vertical slab: on a side the half against it (o's along its axis); on a top or bottom face the half o is in along
 *   the horizontal axis the point is further off the face's middle;
 * - octant: o;
 * - stairs: rising away from the player, along the horizontal axis it looks along the most;
 * - outer corner: the upper step's quarter o's (horizontally: on a side, against it at the aimed side along it); inner:
 *   the three quarters around it;
 * - stairs and corners upright on a top face, upside down on a bottom face; on a side by the half aimed at (o's).
 * @param {string} variant VARIANTS
 * @param {number[]} normal the face's normal (x, y, z), out of the block hit
 * @param {number[]} at the point in the cell (x, y, z, 0..1)
 * @param {{x: number, y: number}} direction the look direction
 * @returns {number} the octants
 */
export function pieceOctants(variant, normal, at, direction) {
    const o = at.map(v => v >= 0.5 ? 1 : 0), [ox, oy, oz] = o;
    if (variant === "octant")
        return 1 << (ox | oy << 1 | oz << 2);
    if (variant === "slab")
        return HALF_SHAPES[2][oz];
    if (variant === "vertical") {
        const axis = normal[2] === 0 ? normal.findIndex(n => n !== 0) : Math.abs(at[0] - 0.5) >= Math.abs(at[1] - 0.5) ? 0 : 1;
        return HALF_SHAPES[axis][o[axis]];
    }
    const down = normal[2] !== 0 ? normal[2] < 0 : oz === 1;
    const [base, step] = down ? [SHAPES.SLAB_TOP, SHAPES.SLAB_BOTTOM] : [SHAPES.SLAB_BOTTOM, SHAPES.SLAB_TOP];
    // the quarters of the step's half: a vertical column of octants (ox, oy) of the cell
    const column = (qx, qy) => 0b0001_0001 << (qx | qy << 1);
    if (variant === "outer")
        return base | (step & column(ox, oy));
    if (variant === "inner")
        return base | (step & ~column(1 - ox, 1 - oy));
    const axis = Math.abs(direction.x) >= Math.abs(direction.y) ? 0 : 1;
    const high = (axis === 0 ? direction.x : direction.y) > 0 ? 1 : 0;
    return base | (step & HALF_SHAPES[axis][high]);
}

/** a broken block's neighbours that may stand on it: above, and the four sides (a torch on a wall) */
const NEIGHBOURS = [[0, 0, 1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]];
/** where an orient "face" block's support is, by its facing (blocks.js, faceFacing): the floor, the wall's side */
const SUPPORT = [[0, 0, -1], [0, -1, 0], [-1, 0, 0], [0, 1, 0], [1, 0, 0]];

/** a block two cells high (a door): its state has a half, 0 the lower, 1 the upper */
function isTall(block) {
    return getBlockById(block)?.properties.includes("half") ?? false;
}

/** a door's other half (the same kind, the other half, above or below it), null if it isn't one or it's not there */
function otherHalf(world, x, y, z, block) {
    if (!isTall(block))
        return null;
    const half = blockProperty(block, "half"), oz = z + (half === 0 ? 1 : -1), other = world.blockAt(x, y, oz);
    return getBlockById(other) === getBlockById(block) && blockProperty(other, "half") !== half ? { z: oz, block: other } : null;
}

/**
 * Whether a block stands on its neighbour in the direction (dx, dy, dz), going when that's broken: a plant on the block
 * below it, a torch on the floor or the wall it's on, a door's lower half on the ground (its upper one goes with it).
 */
function supportedFrom(block, dx, dy, dz) {
    if (isXQuads(block))
        return dx === 0 && dy === 0 && dz === -1;
    if (isTall(block))
        return dx === 0 && dy === 0 && dz === -1 && blockProperty(block, "half") === 0;
    if (getBlockById(block)?.orient !== "face")
        return false;
    const support = SUPPORT[blockFacing(block)];
    return support !== undefined && support[0] === dx && support[1] === dy && support[2] === dz;
}
