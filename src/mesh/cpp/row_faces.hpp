#pragma once
#include "common.hpp"

// The visible faces of a chunk's blocks, found 32 blocks at a time (both meshers).
//
// The input is the chunk with a 1 block border: 34 x 34 x 34 blocks, in rows of 34 along x. For each row, a 64-bit
// mask holds one yes/no per block (bit x for the block at x). A face is visible where the block is a cube and its
// neighbour doesn't hide it, so a whole row's faces of a direction are one AND NOT of two masks:
//
//     the row above: hides       = 1 1 1 0 0 1 1 1 ...
//     this row:      cubes       = 1 1 1 1 1 1 1 1 ...
//     up faces = cubes & ~hides  = 0 0 0 1 1 0 0 0 ...
//
// Down, front and back faces use the rows below, at y - 1 and at y + 1; left and right faces use this row's mask
// shifted by one bit (bit x then holds the block at x - 1, x + 1). Then only the blocks with a face to draw (and the
// x-quads, water and shaped blocks) are visited, from the lowest x up (blocks_to_visit).

// the masks of all rows, bit x for the block at x (bits 0 and 33: the border)
namespace row_masks {
constexpr uint ROWS = CHUNK_SIZE_E * CHUNK_SIZE_E;
// a block value's solid bit, and its bits of the blocks drawn their own way: x-quads, water (liquid), shaped blocks
constexpr uint SOLID_MASK = 1u << SOLID_BIT;
constexpr uint SPECIAL_BITS = 1u << LIQUID_BIT | 1u << X_QUADS_BIT | 1u << SHAPED_BIT;

// hides the faces next to it: solid and not cutout
static uint64 hides[ROWS];
// solid (cutout too)
static uint64 solid[ROWS];
// a cube, drawn with faces (only inside the chunk: bits 1..32)
static uint64 cubes[ROWS];
// x-quads, water or shaped blocks, drawn their own way (only inside the chunk)
static uint64 specials[ROWS];
// shaped blocks (the border too)
static uint64 shaped[ROWS];
// Cutout cubes solid on all 6 sides: drawn opaque (opaque_faces), so looking through the outer leaves of a canopy ends
// at its core instead of going through every leaf layer. Not on the chunk's outer layer (input rows and x 2..31): there
// a neighbour is beyond the input, and both chunks beside a face must agree on what's buried (row_faces: which of the
// two faces between cutout blocks is drawn).
static uint64 buried[ROWS];

inline_always static uint row_index(uint h, uint y) {
    return h * CHUNK_SIZE_E + y;
}

// the 32 blocks inside a row (x 1..32), as 4 masks (bit 0 for x = 1), with WebAssembly SIMD: 4 blocks at a time.
// A comparison of 4 blocks gives all bits set (yes) or 0 (no) per block; i32x4.bitmask takes the top bit of each,
// 4 blocks to 4 bits (the top bit of a block is the solid bit, so the solid ones need no comparison)
typedef uint u32x4 __attribute__((vector_size(16), aligned(4)));
typedef int i32x4 __attribute__((vector_size(16), aligned(4)));

struct inner_masks {
    uint hides, solid, cubes, specials, shaped;
};

inline_always static uint top_bits(u32x4 blocks) {
    return static_cast<uint>(__builtin_wasm_bitmask_i32x4(reinterpret_cast<i32x4>(blocks)));
}

inline_always static inner_masks inner_row(const uint* __restrict row, uint hide_bits) {
    const u32x4 hide_test = hide_bits - u32x4{}, solid_bit = SOLID_MASK - u32x4{}, special_bits = SPECIAL_BITS - u32x4{};
    inner_masks m{0, 0, 0, 0, 0};
    for (uint k = 0; k < CHUNK_SIZE / 4; k++) {
        const u32x4 blocks = *reinterpret_cast<const u32x4*>(row + 1 + k * 4);
        const uint at = k * 4;
        m.hides |= top_bits((blocks & hide_test) == solid_bit) << at;
        m.solid |= top_bits(blocks) << at;
        m.specials |= top_bits((blocks & special_bits) != 0) << at;
        // the shaped bit to the top
        m.shaped |= top_bits(blocks << (31 - SHAPED_BIT)) << at;
    }
    // every cube is solid (the "cube" model, src/blocks.js); not a block value != 0 test: air has light bits
    m.cubes = m.solid & ~m.specials;
    return m;
}

// a row mask from the inner blocks' mask and the border blocks' bits
inline_always static uint64 row_mask(uint inner, bool first, bool last) {
    return static_cast<uint64>(inner) << 1 | static_cast<uint64>(first) | static_cast<uint64>(last) << (CHUNK_SIZE + 1);
}

static inline void compute(const uint* __restrict data) {
    // with cutout textures off cutout_flag is 0: cutout blocks hide faces like any solid one
    const uint hide_bits = SOLID_MASK | block_table.cutout_flag;
    uint64 any_shaped = 0;
    for (uint r = 0; r < ROWS; r++) {
        const uint* __restrict row = data + r * CHUNK_SIZE_E;
        const inner_masks m = inner_row(row, hide_bits);
        const uint first = row[0], last = row[CHUNK_SIZE + 1];
        hides[r] = row_mask(m.hides, (first & hide_bits) == SOLID_MASK, (last & hide_bits) == SOLID_MASK);
        solid[r] = row_mask(m.solid, is_solid(first), is_solid(last));
        // the border isn't drawn
        cubes[r] = row_mask(m.cubes, false, false);
        specials[r] = row_mask(m.specials, false, false);
        row_masks::shaped[r] = row_mask(m.shaped, is_shaped(first), is_shaped(last));
        any_shaped |= row_masks::shaped[r];
    }
    input_has_shaped = any_shaped != 0;
    constexpr uint64 INNER = ((1ull << (CHUNK_SIZE - 2)) - 1) << 2;
    for (uint h = 0; h < CHUNK_SIZE_E; h++) {
        for (uint y = 0; y < CHUNK_SIZE_E; y++) {
            const uint r = row_index(h, y);
            if (h < 2 || h > CHUNK_SIZE - 1 || y < 2 || y > CHUNK_SIZE - 1) {
                buried[r] = 0;
                continue;
            }
            buried[r] = INNER & solid[r] & ~hides[r] & (solid[r] << 1) & (solid[r] >> 1) & solid[row_index(h + 1, y)] &
                        solid[row_index(h - 1, y)] & solid[row_index(h, y - 1)] & solid[row_index(h, y + 1)];
        }
    }
}
}  // namespace row_masks

// what to draw of a row's blocks, bit x for the block at x
struct row_faces {
    // the visible faces by direction
    uint64 up, down, front, left, back, right;
    // cutout cubes (leaves with holes): drawn alpha tested
    uint64 cutout;
    // cutout cubes solid on all 6 sides: drawn opaque instead (row_masks::buried)
    uint64 buried;
    // x-quads, water and shaped blocks
    uint64 specials;
    // cubes (cutout ones too) with a shaped block among the 3 x 3 cells in front of a face: those faces are drawn by
    // quarters with their AO by half cells (shaped::encode_cube_faces), not in the ones above; by direction
    // (Direction), and all of them
    uint64 by_quarters[6];
    uint64 next_to_shaped;

    inline_always uint64 blocks_to_visit() const {
        return up | down | front | left | back | right | specials | next_to_shaped;
    }

    // the directions of x's faces drawn by quarters, bit by Direction
    inline_always uint quarter_directions(uint x) const {
        uint directions = 0;
        for (uint d = 0; d < 6; d++)
            directions |= static_cast<uint>(by_quarters[d] >> x & 1) << d;
        return directions;
    }
};

inline_always static row_faces faces_of_row(uint h, uint y) {
    using namespace row_masks;
    const uint r = row_index(h, y);
    const uint above = row_index(h + 1, y), below = row_index(h - 1, y);
    const uint in_front = row_index(h, y - 1), behind = row_index(h, y + 1);
    const uint64 cube = cubes[r];
    row_faces f;
    f.up = cube & ~hides[above];
    f.down = cube & ~hides[below];
    f.front = cube & ~hides[in_front];
    f.left = cube & ~(hides[r] << 1);
    f.back = cube & ~hides[behind];
    f.right = cube & ~(hides[r] >> 1);
    // a solid cube that doesn't hide faces is a cutout one
    const auto cutout_of = [&](uint row) { return solid[row] & ~hides[row]; };
    f.cutout = cube & cutout_of(r);
    f.buried = cube & buried[r];
    // Between two cutout blocks one face, not two: cutout faces are drawn from both sides (no culling), two in one
    // plane would fight. An open (not buried) one's face isn't drawn towards a cutout block below, in front of it, on
    // its left (the negative directions: that block's face is there), nor towards a buried one (its opaque face is
    // there); a buried one keeps all (opaque, culled).
    const uint64 open = f.cutout & ~f.buried;
    f.down &= ~(open & cutout_of(below));
    f.front &= ~(open & cutout_of(in_front));
    f.left &= ~(open & (cutout_of(r) << 1));
    f.up &= ~(open & buried[above]);
    f.back &= ~(open & buried[behind]);
    f.right &= ~(open & (buried[r] >> 1));
    f.specials = specials[r];
    f.next_to_shaped = 0;
    // only in the chunks with a shaped block (most have none)
    if (input_has_shaped) {
        // a shaped block in the 3 x 3 cells in front of a face: in the 3 rows of a layer, along x a block either way
        const auto spread = [](uint64 m) { return m | m << 1 | m >> 1; };
        const auto rows3 = [&](uint hh, uint yy) {
            return shaped[row_index(hh, yy - 1)] | shaped[row_index(hh, yy)] | shaped[row_index(hh, yy + 1)];
        };
        const auto across3 = [&](uint yy) {
            return shaped[row_index(h - 1, yy)] | shaped[row_index(h, yy)] | shaped[row_index(h + 1, yy)];
        };
        const uint64 beside = rows3(h - 1, y) | rows3(h, y) | rows3(h + 1, y);
        const uint64 up_s = spread(rows3(h + 1, y)), down_s = spread(rows3(h - 1, y)), front_s = spread(across3(y - 1)),
                     back_s = spread(across3(y + 1)), left_s = beside << 1, right_s = beside >> 1;
        // the visible such faces
        f.by_quarters[Direction::Up] = f.up & up_s;
        f.by_quarters[Direction::Down] = f.down & down_s;
        f.by_quarters[Direction::Front] = f.front & front_s;
        f.by_quarters[Direction::Back] = f.back & back_s;
        f.by_quarters[Direction::Left] = f.left & left_s;
        f.by_quarters[Direction::Right] = f.right & right_s;
        f.next_to_shaped = f.by_quarters[0] | f.by_quarters[1] | f.by_quarters[2] | f.by_quarters[3] | f.by_quarters[4] | f.by_quarters[5];
        f.up &= ~up_s;
        f.down &= ~down_s;
        f.front &= ~front_s;
        f.back &= ~back_s;
        f.left &= ~left_s;
        f.right &= ~right_s;
    }
    return f;
}

inline_always static uint has(uint64 mask, uint x) {
    return (mask >> x) & 1;
}
