#pragma once
#include "int.h"
// block ids are below this (MAX_BLOCK_ID in src/blocks.js)
constexpr uint MAX_BLOCK_ID = 1024;
// texture layers are below this (MAX_TEXTURES in src/blocks.js): 8 bits in the solid vertices
constexpr uint MAX_TEXTURES = 256;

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
    // the same with the opaque textures: a cutout block covered on all sides is drawn with them (see is_buried); with
    // Settings.render.cutoutBuriedLeaves the table has the cutout ones here too
    uint opaque_faces[MAX_BLOCK_ID][6];
    // 1: a cutout texture: its faces go to the cutout output, drawn alpha tested
    uint8 cutout_textures[MAX_TEXTURES];
};
inline block_table_t block_table;

constexpr uint BLOCK_EMPTY = 0;

static inline bool is_solid(uint block) {
    return (block & 0x8000'0000u) != 0;
}

// a block's height in 1/8 of a block (water levels): bits 24..26 of the block, 0 meaning full (8)
constexpr uint BLOCK_HEIGHT_SHIFT = 24;
constexpr uint BLOCK_HEIGHT_FULL = 8;

// a plant (bit 29; on a shaped block, its water's flowing bit)
static inline bool is_x_quads(uint block) {
    return ((block >> 29) & 1) && !((block >> 28) & 1);
}

// a shaped block (slabs, stairs; docs/proposals/shaped-blocks.md): bit 28, the octants it fills in bits 20..27 (it has
// no water level, the octants share its bits)
static inline bool is_shaped(uint block) {
    return (block >> 28) & 1;
}

// a shaped block's octants, bit ox | oy << 1 | oz << 2
static inline uint shape_octants(uint block) {
    return block >> 20 & 0xff;
}

static inline uint is_solid_01(uint block) {
    return block >> 31;
}

// the id below MAX_BLOCK_ID: the bits above it are free for the light in the mesher's input (LIGHT_BITS in common.hpp)
static_assert((MAX_BLOCK_ID & (MAX_BLOCK_ID - 1)) == 0);
static inline uint decode_block_id(uint id) {
    return id & (MAX_BLOCK_ID - 1);
}

// whether a block hides the face of its neighbour: solid and not cutout (its holes show what's behind)
static inline bool hides_face(uint block) {
    return (block & (0x8000'0000u | block_table.cutout_flag)) == 0x8000'0000u;
}

static inline uint block_height(uint block) {
    // a waterlogged shaped block's water: full (its height bits are the shape's)
    if (is_shaped(block))
        return BLOCK_HEIGHT_FULL;
    uint height = (block >> BLOCK_HEIGHT_SHIFT) & 0b111;
    return height == 0 ? BLOCK_HEIGHT_FULL : height;
}

// the level of water open to the air above (WATER_SURFACE_LEVEL in src/blocks.js)
constexpr uint WATER_SURFACE_LEVEL = 7;

// The level a cell's water is drawn at: its own. A waterlogged shaped block's has no level bits (always full): under
// water or a solid block full; a source's at the surface (as world/waterFlow.js makes a source's); a flowing one's as
// a flowing cell there would have it from the water beside it that isn't a shaped block's (sides: its 4 neighbours;
// waterFlow.js's #shapeLevel): 6/8 beside a source or falling water, else one less than the highest.
static inline uint water_level(uint block, uint above, const uint sides[4]) {
    if (!is_shaped(block))
        return block_height(block);
    if ((above & 0x8000'0000u) || ((above >> 30) & 1))
        return BLOCK_HEIGHT_FULL;
    if (!((block >> 29) & 1))
        return WATER_SURFACE_LEVEL;
    uint level = 1;
    for (uint i = 0; i < 4; i++) {
        const uint side = sides[i];
        // water (the liquid bit), not a shaped block's
        if (!((side >> 30) & 1) || is_shaped(side))
            continue;
        // a source (not flowing, bit 27) or falling water (flowing and full): 6/8
        const bool source = !((side >> 27) & 1), falling = !source && block_height(side) == BLOCK_HEIGHT_FULL;
        const uint from = source || falling ? WATER_SURFACE_LEVEL - 1 : block_height(side) - 1;
        if (from > level)
            level = from;
    }
    return level;
}

// water, or a plant in water (x-quads with the liquid bit): both have a water level and water faces
static inline bool is_water(uint block) {
    return (block >> 30) & 1;
}

// Water faces of a cell with water up to `level` (1/8 of a block). Top and bottom are drawn whole or not at all;
// a side face is drawn from the height the neighbour covers up to the level (from 0 next to air or a plant, from
// the neighbour's level next to lower water, not at all next to a solid block or water at least as high).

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

// by direction (Direction: up, front, left, back, right, down), the octants of a cell at its side: the lower half's,
// the upper half's (sides only)
constexpr uint WATER_SIDE_HALVES[6][2] = {{0, 0}, {0x03, 0x30}, {0x05, 0x50}, {0x0c, 0xc0}, {0x0a, 0xa0}, {0, 0}};

// the halves (WATER_SIDE_HALVES) of a side where a cell's octants fill any quarter: left out of a water face there
// (raising bottom or lowering top), else the water's face and the block's lie in one plane and flicker. A water face
// is a whole block wide, so a half only partly filled (a stair's L) is left out whole.
static inline void leave_out_halves(uint octants, uint dir, uint& bottom, uint& top) {
    if ((octants & WATER_SIDE_HALVES[dir][0]) != 0 && bottom < BLOCK_HEIGHT_FULL / 2)
        bottom = BLOCK_HEIGHT_FULL / 2;
    if ((octants & WATER_SIDE_HALVES[dir][1]) != 0 && top > BLOCK_HEIGHT_FULL / 2)
        top = BLOCK_HEIGHT_FULL / 2;
}

// the opposite side (Direction: front and back, left and right)
constexpr uint OPPOSITE_SIDE[6] = {5, 3, 4, 1, 2, 0};

// A water side face's range in 1/8 of a block: from where the neighbour covers it (water_side_bottom) up to `top`,
// the level; left out the halves a shaped block fills there: a waterlogged block's own on that side, a shaped
// neighbour's (without water) on its side towards it, as a wall's. Returns the bottom; top..bottom empty: nothing to
// draw.
static inline uint water_side(uint block, uint level, uint neighbour, uint dir, uint& top) {
    uint bottom = water_side_bottom(level, neighbour);
    top = level;
    if (is_shaped(block))
        leave_out_halves(shape_octants(block), dir, bottom, top);
    if (is_shaped(neighbour) && !is_water(neighbour))
        leave_out_halves(shape_octants(neighbour), OPPOSITE_SIDE[dir], bottom, top);
    return bottom;
}

// whether the water's bottom face is drawn: not on what hides it, nor where a shape fills any of its plane: a
// waterlogged block's lower half, the upper half of a shaped block below
static inline bool water_bottom_shown(uint block, uint below) {
    return !water_bottom_hidden(below) && !(is_shaped(block) && (shape_octants(block) & 0x0f) != 0) &&
           !(is_shaped(below) && (shape_octants(below) & 0xf0) != 0);
}

// whether the water's top face is drawn: not under what hides it, nor full under a shaped block's lower half (any of
// it), nor in a waterlogged block filling its lower half with the level at most half (all its water inside it)
static inline bool water_top_shown(uint block, uint level, uint above) {
    return !water_top_hidden(level, above) &&
           !(level == BLOCK_HEIGHT_FULL && is_shaped(above) && (shape_octants(above) & 0x0f) != 0) &&
           !(is_shaped(block) && (shape_octants(block) & 0x0f) == 0x0f && level <= BLOCK_HEIGHT_FULL / 2);
}

// a water face's level and bottom in the low byte of the face data (merged faces must match)
static inline uint water_face_data(uint level, uint bottom) {
    return (bottom << 4) | level;
}
