import { getOutOfWater, graze, idle, stayNear, wander } from "./behaviours.js";
import { CALF_BOXES } from "./calfModel.js";
import { COW_BOXES } from "./cowModel.js";
import { LAMB_BOXES } from "./lambModel.js";
import { SHEEP_BOXES } from "./sheepModel.js";

/**
 * The colourings of the patterned kinds' patches (a pattern's magenta pixels: entityTexture.js paintPatches): the
 * pigment (a patch pixel at full shade), how much each texel's shade varies (a fraction, up or down).
 * @type {Record<string, {pigment: number[], noise: number}>}
 */
export const COLOURINGS = {
    black: { pigment: [47, 43, 40], noise: 0.05 },
    brown: { pigment: [135, 79, 46], noise: 0.05 }
};
/** the patterns of each patterned kind (images/entities/<kind>_<n>.png, n from 1) */
const PATTERNS = { cow: 4, calf: 4 };

/**
 * How an animal looks, as sent to the clients (EntityUpdate: an index into ENTITY_LOOKS): its kind (its body's sizes:
 * Settings.entities.<kind>), its model's boxes, its texture (images/entities/<texture>.png, ENTITY_TEXTURE_SIZE square,
 * the boxes' faces where their uv puts them: entityTexture.js; loaded on the main thread, the textures side by side in
 * one: entityRenderer.js), its patches' colouring (COLOURINGS; null: none), its name (saved animals' looks: the
 * texture, and the colouring after a colon). A patterned kind has a look per pattern and colouring (a herd one
 * colouring, each animal a pattern).
 * @type {Array<{kind: string, model: Array<import("./entityTexture.js").EntityBox>, texture: string, colouring: string | null, name: string}>}
 */
export const ENTITY_LOOKS = [
    { kind: "sheep", model: SHEEP_BOXES, texture: "sheep", colouring: null, name: "sheep" },
    { kind: "lamb", model: LAMB_BOXES, texture: "lamb", colouring: null, name: "lamb" },
    ...[["cow", COW_BOXES], ["calf", CALF_BOXES]].flatMap(([kind, model]) => Object.keys(COLOURINGS).flatMap(colouring =>
        Array.from({ length: PATTERNS[kind] }, (_, i) => ({ kind, model, texture: `${kind}_${i + 1}`, colouring, name: `${kind}_${i + 1}:${colouring}` }))))
];
/** looks saved under names that are no more: their new names (saved animals keep their colours) */
export const LOOK_RENAMES = { cow_black: "cow_1:black", cow_brown: "cow_2:brown", calf_black: "calf_1:black", calf_brown: "calf_2:brown" };
/** a kind's looks (indices into ENTITY_LOOKS) */
const looksOf = (kind) => ENTITY_LOOKS.flatMap((look, i) => look.kind === kind ? [i] : []);
/** what an entity is doing, as sent to the clients (the main thread animates by it: Behaviour.state) */
export const ENTITY_STATES = ["idle", "wander", "eat"];

/**
 * An animal's kind (docs/proposals/entities.md, the library): its name (its settings: Settings.entities.<name>), its
 * model's boxes (the head's points for the senses), its looks (indices into ENTITY_LOOKS: a herd takes one colouring,
 * its animals and their young looks of it: a black cow's calf black), its
 * behaviours (the brain's, by priority: behaviours.js); the kind its young are (a herd's young: a lamb), the kind it
 * grows into (after its settings' growUp seconds).
 * @typedef {{name: string, model: Array<import("./entityTexture.js").EntityBox>, looks: number[],
 *     behaviours: Array<import("./behaviours.js").Behaviour>, young?: string, growsInto?: string}} AnimalKind
 */

/** @type {Record<string, AnimalKind>} */
export const KINDS = {
    sheep: { name: "sheep", model: SHEEP_BOXES, looks: looksOf("sheep"), young: "lamb", behaviours: [getOutOfWater, wander, graze({ eats: true }), idle] },
    lamb: { name: "lamb", model: LAMB_BOXES, looks: looksOf("lamb"), growsInto: "sheep", behaviours: [getOutOfWater, stayNear("sheep"), wander, idle] },
    cow: { name: "cow", model: COW_BOXES, looks: looksOf("cow"), young: "calf", behaviours: [getOutOfWater, wander, graze({ eats: true }), idle] },
    calf: { name: "calf", model: CALF_BOXES, looks: looksOf("calf"), growsInto: "cow", behaviours: [getOutOfWater, stayNear("cow"), wander, idle] }
};
