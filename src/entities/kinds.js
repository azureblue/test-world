import { getOutOfWater, graze, idle, stayNear, wander } from "./behaviours.js";
import { CALF_BOXES } from "./calfModel.js";
import { COW_BOXES } from "./cowModel.js";
import { LAMB_BOXES } from "./lambModel.js";
import { SHEEP_BOXES } from "./sheepModel.js";

/**
 * How an animal looks, as sent to the clients (EntityUpdate: an index into ENTITY_LOOKS): its kind (its body's sizes:
 * Settings.entities.<kind>), its model's boxes, its texture (images/entities/<texture>.png, ENTITY_TEXTURE_SIZE square,
 * the boxes' faces where their uv puts them: entityTexture.js; loaded on the main thread, the textures side by side in
 * one: entityRenderer.js). A kind can have several (a cow black and white, or brown and white).
 * @type {Array<{kind: string, model: Array<import("./entityTexture.js").EntityBox>, texture: string}>}
 */
export const ENTITY_LOOKS = [
    { kind: "sheep", model: SHEEP_BOXES, texture: "sheep" },
    { kind: "lamb", model: LAMB_BOXES, texture: "lamb" },
    { kind: "cow", model: COW_BOXES, texture: "cow_black" },
    { kind: "cow", model: COW_BOXES, texture: "cow_brown" },
    { kind: "calf", model: CALF_BOXES, texture: "calf_black" },
    { kind: "calf", model: CALF_BOXES, texture: "calf_brown" }
];
/** what an entity is doing, as sent to the clients (the main thread animates by it: Behaviour.state) */
export const ENTITY_STATES = ["idle", "wander", "eat"];

/**
 * An animal's kind (docs/proposals/entities.md, the library): its name (its settings: Settings.entities.<name>), its
 * model's boxes (the head's points for the senses), its looks (indices into ENTITY_LOOKS: a herd takes one; a young
 * kind's matching its grown kind's by place: a black cow's calf black), its
 * behaviours (the brain's, by priority: behaviours.js); the kind its young are (a herd's young: a lamb), the kind it
 * grows into (after its settings' growUp seconds).
 * @typedef {{name: string, model: Array<import("./entityTexture.js").EntityBox>, looks: number[],
 *     behaviours: Array<import("./behaviours.js").Behaviour>, young?: string, growsInto?: string}} AnimalKind
 */

/** @type {Record<string, AnimalKind>} */
export const KINDS = {
    sheep: { name: "sheep", model: SHEEP_BOXES, looks: [0], young: "lamb", behaviours: [getOutOfWater, wander, graze({ eats: true }), idle] },
    lamb: { name: "lamb", model: LAMB_BOXES, looks: [1], growsInto: "sheep", behaviours: [getOutOfWater, stayNear("sheep"), wander, idle] },
    cow: { name: "cow", model: COW_BOXES, looks: [2, 3], young: "calf", behaviours: [getOutOfWater, wander, graze({ eats: false }), idle] },
    calf: { name: "calf", model: CALF_BOXES, looks: [4, 5], growsInto: "cow", behaviours: [getOutOfWater, stayNear("cow"), wander, idle] }
};
