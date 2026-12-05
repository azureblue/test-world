import { Animal } from "./animal.js";
import { KINDS } from "./kinds.js";

export { ENTITY_KINDS, ENTITY_STATES } from "./kinds.js";

/**
 * A sheep (docs/proposals/entities.md): an animal of the sheep's kind (kinds.js: its model, its behaviours: out of
 * water, wandering, grazing the grass to dirt, standing).
 */
export class Sheep extends Animal {
    /**
     * @param {number} id
     * @param {import("../player.js").World & {setBlock: (ix: number, iy: number, iz: number, value: number) => boolean}} world
     * @param {number} x its feet
     * @param {number} y
     * @param {number} z
     */
    constructor(id, world, x, y, z) {
        super(id, KINDS.sheep, world, x, y, z);
    }
}
