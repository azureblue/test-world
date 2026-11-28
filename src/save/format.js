/**
 * The version of the saved form (world records and chunks, docs/proposals/world-saving.md). It goes up with every
 * change to what's saved (a block renamed, a state bit moved, a new field), with a conversion from the version before
 * in {@link CONVERSIONS}; changes that don't touch the saved form (new blocks, new rules, a different generator) need
 * none. Data newer than this isn't loaded.
 */
export const FORMAT_VERSION = 3;

/**
 * A conversion from one version to the next, of a world record and of a chunk's palette, in place.
 * @typedef {object} Conversion
 * @property {(world: object) => void} world
 * @property {(palette: Array<[string, number]>) => void} palette the chunk's palette: block names and states
 */

/**
 * CONVERSIONS[v - 1] converts version v to v + 1; FORMAT_VERSION - 1 of them. For example a block renamed:
 * { world: () => {}, palette: p => p.forEach(e => { if (e[0] === "OLD") e[0] = "NEW"; }) }
 * @type {Conversion[]}
 */
const CONVERSIONS = [
    // 1 -> 2: the generator "default" renamed "noise" (climate became the default)
    { world: w => { if (w.generator === "default") w.generator = "noise"; }, palette: () => {} },
    // 2 -> 3: a shaped block's shape an index (bits 23..27, its 6th bit 16) -> its octants (bits 20..27); the stairs
    // kinds (PLANKS_STAIRS, ...) the slab ones (any shape)
    { world: () => {}, palette: p => p.forEach(e => {
        if (!/_(SLAB|STAIRS)$/.test(e[0]))
            return;
        e[0] = e[0].replace(/_STAIRS$/, "_SLAB");
        e[1] = shapeState2(e[1]);
    }) },
];

/** version 2's shapes by index: their octants */
const OCTANTS_2 = [15, 240, 85, 170, 51, 204, 95, 175, 63, 207, 245, 250, 243, 252, 31, 127, 79, 223, 47, 191, 143, 239, 31,
    127, 47, 191, 79, 223, 143, 239, 241, 247, 244, 253, 242, 251, 248, 254, 241, 247, 242, 251, 244, 253, 248, 254];

/** a version 2 shaped block's state (its shape, its water: bits 29, 30) in version 3 */
function shapeState2(state) {
    const shape = (state >>> 23 & 31) | (state >>> 16 & 1) << 5;
    return ((state & (3 << 29)) | (OCTANTS_2[shape] ?? 0) << 20) >>> 0;
}

if (CONVERSIONS.length !== FORMAT_VERSION - 1)
    throw new Error(`save/format.js: ${CONVERSIONS.length} conversions for format version ${FORMAT_VERSION}`);

/**
 * Brings saved data of an older version to the current one, in place.
 * @param {number} version the data's version
 * @param {"world" | "palette"} kind
 * @param {any} data
 * @throws if the data is newer than this game
 */
export function upgrade(version, kind, data) {
    if (version > FORMAT_VERSION)
        throw new Error(`saved with a newer version of the game (format ${version}, this one reads up to ${FORMAT_VERSION})`);
    for (let v = version; v < FORMAT_VERSION; v++)
        CONVERSIONS[v - 1][kind](data);
}
