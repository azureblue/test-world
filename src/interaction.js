import {
    BLOCK_HEIGHT_FULL, BLOCK_IDS, blockHeight, blockOctants, FULL_OCTANTS, flooded, getBlockById, HALF_SHAPES, isFlowing,
    isLiquid, isShaped, isSolid, isXQuads, octantsBox, removed, SHAPES, WATER_SURFACE_LEVEL, withHeight, withShape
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
 * A shaped item (a slab kind) places the piece of its variant (the item bar's): into the cell in front of the face
 * aimed at (a shaped block's own inner face: its cell), its octants by where it's aimed at (pieceOctants). Into a
 * shaped block of the same kind it adds them (all filled: the full block); into another block nothing. Water used on a
 * shaped block waterlogs it, as does placing one into water; broken, it leaves the water.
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

    /** Removes the block looked at, throwing out its fragments; a plant in water leaves its water. */
    breakBlock() {
        const t = this.#target;
        if (t !== null && this.#world.setBlock(t.x, t.y, t.z, removed(t.block)))
            this.#particles?.spawnBlockBreak(t.x, t.y, t.z, t.block, this.#world);
    }

    /** Places the item bar's block on the face looked at. */
    placeBlock() {
        const t = this.#target;
        if (t === null || (t.nx === 0 && t.ny === 0 && t.nz === 0))
            return; // nothing looked at, or the camera is inside the block (no face was hit)
        const world = this.#world;
        const px = t.x + t.nx, py = t.y + t.ny, pz = t.z + t.nz;
        const placed = this.#itemBar.block;
        if (placed === BLOCK_IDS.EMPTY)
            return; // an empty slot
        if (isLiquid(placed) && isShaped(t.block) && !isLiquid(t.block)) {
            // water on a slab or stairs: waterlogged
            world.setBlock(t.x, t.y, t.z, flooded(t.block, BLOCK_HEIGHT_FULL));
            return;
        }
        if (isShaped(placed)) {
            this.#placePiece(t, placed, this.#itemBar.variant);
            return;
        }
        if (!this.#fitsPlayer(px, py, pz))
            return;
        const cell = world.blockAt(px, py, pz);
        let block = placed;
        if (isLiquid(placed)) {
            // placed water gets the level water has there: full under other water, the surface level otherwise
            block = withHeight(placed, isLiquid(world.blockAt(px, py, pz + 1)) ? BLOCK_HEIGHT_FULL : WATER_SURFACE_LEVEL);
        } else if (isXQuads(placed) && isLiquid(cell)) {
            // a plant placed into water stays in it
            block = flooded(placed, blockHeight(cell), isFlowing(cell));
        }
        world.setBlock(px, py, pz, block);
    }

    /** a shaped block placed into a cell: waterlogged if there's water in it, flowing if that was flowing water */
    #intoWater(x, y, z, block) {
        const cell = this.#world.blockAt(x, y, z);
        return isLiquid(cell) ? flooded(block, BLOCK_HEIGHT_FULL, isFlowing(cell)) : block;
    }

    /**
     * A shaped item's piece placed (see the class): into the cell in front of the face hit, its octants by where it's
     * aimed at; added to a shaped block of the same kind there.
     * @param {number} placed the item's block (a slab kind)
     * @param {string} variant VARIANTS
     */
    #placePiece(t, placed, variant) {
        const world = this.#world;
        // just in front of the face hit: in the cell the piece goes to (the hit block's own, past its octant's face)
        const normal = [t.nx, t.ny, t.nz];
        const point = ["x", "y", "z"].map((k, i) => this.#eye[k] + this.#direction[k] * t.t + normal[i] * 1e-4);
        const [x, y, z] = point.map(Math.floor);
        const octants = pieceOctants(variant, normal, point.map(v => v - Math.floor(v)), this.#direction);
        const cell = world.blockAt(x, y, z);
        let block;
        if (isShaped(cell)) {
            if (getBlockById(cell) !== getBlockById(placed))
                return;
            const merged = blockOctants(cell) | octants;
            if (merged === blockOctants(cell))
                return;
            block = merged === FULL_OCTANTS ? BLOCK_IDS[getBlockById(placed).full] >>> 0 : withShape(cell, merged);
        } else if (isSolid(cell)) {
            return;
        } else {
            block = this.#intoWater(x, y, z, withShape(placed, octants));
        }
        if (this.#fitsPlayer(x, y, z, octantsBox(octants & ~blockOctants(cell))))
            world.setBlock(x, y, z, block);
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
