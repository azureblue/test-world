import { getOutOfWater, graze, idle, wander } from "./behaviours.js";
import { SHEEP_BOXES } from "./sheepModel.js";

/** the kinds of entities, as sent to the clients (EntityUpdate: an index into it) */
export const ENTITY_KINDS = ["sheep"];
/** what an entity is doing, as sent to the clients (the main thread animates by it: Behaviour.state) */
export const ENTITY_STATES = ["idle", "wander", "eat"];

/**
 * An animal's kind (docs/proposals/entities.md, the library): its name (its settings: Settings.entities.<name>), its
 * model's boxes (the head's points for the senses), its behaviours (the brain's, by priority: behaviours.js).
 * @typedef {{name: string, model: Array<import("./sheepModel.js").EntityBox>, behaviours: Array<import("./behaviours.js").Behaviour>}} AnimalKind
 */

/** @type {Record<string, AnimalKind>} */
export const KINDS = {
    sheep: { name: "sheep", model: SHEEP_BOXES, behaviours: [getOutOfWater, wander, graze({ eats: true }), idle] }
};
