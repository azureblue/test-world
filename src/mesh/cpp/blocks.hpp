#pragma once
#include "int.h"
// block ids are below this (MAX_BLOCK_ID in src/blocks.js)
constexpr uint MAX_BLOCK_ID = 1024;
// texture layers are below this (MAX_TEXTURES in src/blocks.js): 8 bits in the solid vertices
constexpr uint MAX_TEXTURES = 256;
// a face's texture turned by quarter turns (0..3, times this, with the texture layer in the faces' texture values:
// oriented_faces in common.hpp): faces merge only with the same turn
constexpr uint TEXTURE_QUARTER = MAX_TEXTURES;

// the texture layers of the blocks' faces, from src/blocks.json: written by the JS side once after instantiation
// (UIntExtWasmMesher, meshTextureTable in src/blocks.js), at the address the exported block_table() returns
struct block_table_t {
    // the water faces' texture (water, plants in water)
    uint water_texture;
    // the cutout bit of block values (bit 14) when cutout textures are used, 0 when not: a cutout block (leaves with
    // holes) is solid, but it doesn't hide the faces next to it
    uint cutout_flag;
    // by block id, then face (Direction: up, front, left, back, right, down)
    uint faces[MAX_BLOCK_ID][6];
    // the same with the opaque textures: a cutout block covered on all sides is drawn with them (row_masks::buried in
    // row_faces.hpp); with Settings.render.cutoutBuriedLeaves the table has the cutout ones here too
    uint opaque_faces[MAX_BLOCK_ID][6];
    // 1: a cutout texture: its faces go to the cutout output, drawn alpha tested
    uint8 cutout_textures[MAX_TEXTURES];
};
inline block_table_t block_table;

// A block value's bits (src/blocks.js, docs/proposals/block-state.md): 31 a solid cube, 30 liquid (water, a plant, a
// model or a shaped block in water), 29 a plant (x-quads), 28 a shaped block, 20..27 the state (the block's properties
// from 20 up: a cube's facing first; with water its height in 25..27; a shaped block's octants, its water then always
// full), 15 flowing water, 14 cutout, 0..9 the id
constexpr uint SOLID_BIT = 31, LIQUID_BIT = 30, X_QUADS_BIT = 29, SHAPED_BIT = 28, FLOWING_BIT = 15;
constexpr uint BLOCK_HEIGHT_SHIFT = 25, OCTANTS_SHIFT = 20;
// a cube's facing (bits 20..22: the first of its state's properties, src/blocks.js, docs/proposals/block-state.md):
// where its top points, a Direction (0 up: as defined)
constexpr uint FACING_SHIFT = 20;
// a block's height in 1/8 of a block (water levels), 0 in the bits meaning full
constexpr uint BLOCK_HEIGHT_FULL = 8;
// the level of water open to the air above (WATER_SURFACE_LEVEL in src/blocks.js)
constexpr uint WATER_SURFACE_LEVEL = 7;

constexpr uint BLOCK_EMPTY = 0;

static inline bool is_solid(uint block) {
    return (block >> SOLID_BIT) != 0;
}

static inline uint is_solid_01(uint block) {
    return block >> SOLID_BIT;
}

// water, or a plant or a shaped block in water: they have a water level and water faces
static inline bool is_water(uint block) {
    return (block >> LIQUID_BIT) & 1;
}

// a shaped block (slabs, stairs, any octants; docs/proposals/shaped-blocks.md)
static inline bool is_shaped(uint block) {
    return (block >> SHAPED_BIT) & 1;
}

// a plant (the x-quads bit, not a shaped block's)
static inline bool is_x_quads(uint block) {
    return ((block >> X_QUADS_BIT) & 1) && !is_shaped(block);
}

// a cube's facing, a Direction (0: up, as defined)
static inline uint block_facing(uint block) {
    return block >> FACING_SHIFT & 0b111;
}

// a shaped block's octants, bit ox | oy << 1 | oz << 2
static inline uint shape_octants(uint block) {
    return block >> OCTANTS_SHIFT & 0xff;
}

// the id below MAX_BLOCK_ID: the bits above it are free for the light in the mesher's input (LIGHT_BITS in common.hpp)
static_assert((MAX_BLOCK_ID & (MAX_BLOCK_ID - 1)) == 0);
static inline uint decode_block_id(uint id) {
    return id & (MAX_BLOCK_ID - 1);
}

// whether a block hides the face of its neighbour: solid and not cutout (its holes show what's behind)
static inline bool hides_face(uint block) {
    return (block & (1u << SOLID_BIT | block_table.cutout_flag)) == 1u << SOLID_BIT;
}

// a block's height in 1/8 of a block (its water's level), 1..8; a waterlogged shaped block's water full
static inline uint block_height(uint block) {
    if (is_shaped(block))
        return BLOCK_HEIGHT_FULL;
    const uint height = (block >> BLOCK_HEIGHT_SHIFT) & 0b111;
    return height == 0 ? BLOCK_HEIGHT_FULL : height;
}

// whether a block's water is flowing (not a source)
static inline bool is_flowing_water(uint block) {
    return (block >> FLOWING_BIT) & 1;
}

// the octants a block fills: a solid one all, a shaped one its shape's, others none
static inline uint block_octants(uint block) {
    return is_solid(block) ? 0xffu : is_shaped(block) ? shape_octants(block) : 0u;
}

// the octants a block leaves open
static inline uint open_octants(uint block) {
    return ~block_octants(block) & 0xffu;
}

// faces of a cell: 0 -x, 1 +x, 2 -y, 3 +y, 4 -z (down), 5 +z (up); a face's opposite: face ^ 1
constexpr uint FACE_DOWN = 4;
// by face, the octants of a cell at it
constexpr uint FACE_OCTANTS[6] = {0x55, 0xaa, 0x33, 0xcc, 0x0f, 0xf0};

// Whether water flows from a cell to its neighbour through the face between them (the source's face), by the open
// octants on each side (the source's that hold its water): where an octant of both is open facing each other,
// sideways water at most half a block deep (level) only through the lower half's (src/blocks.js: waterPassesOctants)
static inline bool water_passes_octants(uint from, uint to, uint face, uint level) {
    const uint out = from & FACE_OCTANTS[face], into = to & FACE_OCTANTS[face ^ 1];
    // the neighbour's octants moved onto the source's side, along the face's axis: the pairs facing each other
    const uint step = 1u << (face >> 1), facing = (face & 1) ? into << step : into >> step;
    const uint reached = face < FACE_DOWN && level <= BLOCK_HEIGHT_FULL / 2 ? 0x0fu : 0xffu;
    return (out & facing & reached) != 0;
}

// The components of a cell's open octants (connected through faces; two touching only at an edge are apart), each a
// mask, at most 4 (src/blocks.js: OPEN_COMPONENTS): by the cell's filled octants, worked out once (at compile time)
struct open_components_t {
    uint count;
    uint masks[4];
};
struct open_components_table {
    open_components_t of[256];
};
constexpr open_components_table make_open_components() {
    open_components_table table{};
    for (uint octants = 0; octants < 256; octants++) {
        open_components_t& components = table.of[octants];
        for (uint left = ~octants & 0xffu; left != 0;) {
            // from the lowest open octant left, grown through faces (an octant's neighbours: one bit of it flipped)
            uint component = left & (0u - left);
            for (uint grown = 0; grown != component;) {
                grown = component;
                for (uint o = 0; o < 8; o++)
                    if (grown >> o & 1)
                        component |= ((1u << (o ^ 1)) | (1u << (o ^ 2)) | (1u << (o ^ 4))) & left;
            }
            components.masks[components.count++] = component;
            left &= ~component;
        }
    }
    return table;
}
constexpr open_components_table OPEN_COMPONENTS = make_open_components();

// the face of each side (sides: -y, -x, +y, +x) towards the cell
constexpr uint SIDE_FACES[4] = {3, 1, 2, 0};

// The level a component of a shaped block's open octants holds water to (1/8 of a block, 0 none): a waterlogged
// source's at the surface (full under a solid block or water reaching it from above); flowing water's where it's fed:
// full where water above reaches it, else 6/8 beside a source or falling water reaching it, or one less than the
// highest reaching it (a shaped block's flowing water beside it doesn't feed it, its source does), and only with an open
// octant below its level. sides: the cell's 4 neighbours (src/blocks.js: shapeWaterLevels).
static inline uint component_water_level(uint block, uint component, uint above, const uint sides[4]) {
    const bool from_above = is_water(above) && water_passes_octants(open_octants(above), component, FACE_DOWN, BLOCK_HEIGHT_FULL);
    if (!is_flowing_water(block))
        return is_solid(above) || from_above ? BLOCK_HEIGHT_FULL : WATER_SURFACE_LEVEL;
    if (from_above)
        return BLOCK_HEIGHT_FULL;
    uint level = 0;
    for (uint i = 0; i < 4; i++) {
        const uint side = sides[i];
        const bool feeds = is_water(side) && !(is_shaped(side) && is_flowing_water(side)) &&
                           water_passes_octants(open_octants(side), component, SIDE_FACES[i], block_height(side));
        if (!feeds)
            continue;
        // a source or falling water (flowing and full): 6/8, else one less
        const bool spreads_full = !is_flowing_water(side) || block_height(side) == BLOCK_HEIGHT_FULL;
        const uint from = spreads_full ? WATER_SURFACE_LEVEL - 1 : block_height(side) - 1;
        if (from > level)
            level = from;
    }
    // room for it: an open octant below the level
    return level <= BLOCK_HEIGHT_FULL / 2 && (component & 0x0f) == 0 ? 0 : level;
}

// The water in a shaped block's cell by octant (levels: 1/8 of a block, 0 none), by the components of its open octants
// (component_water_level); none without water
static inline void shape_water_levels(uint block, uint above, const uint sides[4], uint levels[8]) {
    for (uint o = 0; o < 8; o++)
        levels[o] = 0;
    if (!is_water(block))
        return;
    const open_components_t& components = OPEN_COMPONENTS.of[shape_octants(block)];
    for (uint c = 0; c < components.count; c++) {
        const uint component = components.masks[c], level = component_water_level(block, component, above, sides);
        for (uint o = 0; o < 8; o++)
            if (component >> o & 1)
                levels[o] = level;
    }
}

// The level a cell's water is drawn at: its own; a waterlogged shaped block's the highest of its octants'
// (shape_water_levels; in or next to shaped blocks the meshers draw by octants, shaped.hpp)
static inline uint water_level(uint block, uint above, const uint sides[4]) {
    if (!is_shaped(block))
        return block_height(block);
    uint levels[8], level = 0;
    shape_water_levels(block, above, sides, levels);
    for (uint o = 0; o < 8; o++)
        if (levels[o] > level)
            level = levels[o];
    return level;
}

// Water faces of a cell with water up to `level` (1/8 of a block), away from shaped blocks (in or next to them:
// shaped.hpp, by octants). Top and bottom are drawn whole or not at all; a side face is drawn from the height the
// neighbour covers up to the level (from 0 next to air or a plant, from the neighbour's level next to lower water, not
// at all next to a solid block or water at least as high).

static inline bool water_top_hidden(uint level, uint above) {
    return level == BLOCK_HEIGHT_FULL && (is_solid(above) || is_water(above));
}

static inline bool water_bottom_hidden(uint below) {
    return is_solid(below) || (is_water(below) && block_height(below) == BLOCK_HEIGHT_FULL);
}

// the height a side face starts at; level or more: nothing to draw
static inline uint water_side_bottom(uint level, uint neighbour) {
    if (is_solid(neighbour))
        return level;
    if (is_water(neighbour))
        return block_height(neighbour) < level ? block_height(neighbour) : level;
    return 0;
}

// a water face's level and bottom in the low byte of the face data (merged faces must match)
static inline uint water_face_data(uint level, uint bottom) {
    return (bottom << 4) | level;
}
