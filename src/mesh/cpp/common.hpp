#pragma once
#include "blocks.hpp"
#include "int.h"
#define inline_always __attribute__((always_inline)) inline

enum Direction : uint {
    Up = 0,
    Front = 1,
    Left = 2,
    Back = 3,
    Right = 4,
    Down = 5,
    Diagonal0 = 6,
    Diagonal1 = 7
};

constexpr uint CHUNK_SIZE = 32;
// the vertices a quad is written as (emit_triangles: its 2 triangles by the shared indices)
constexpr uint QUAD_VERTICES = 4;
// the mesher's input: the chunk with a 1 block border
constexpr uint CHUNK_SIZE_E = CHUNK_SIZE + 2;
constexpr uint PLANE_SIZE_E = CHUNK_SIZE_E * CHUNK_SIZE_E;

constexpr uint X = 0;
constexpr uint Y = 1;
constexpr uint Z = 2;

// A face of a box by direction: its first vertex (the box's corner, plus these times the box's size), then the
// vertices along W, along W and H, along H (the encoders' vertex order, and the AO's v0..v3)
namespace quad_encoding {
constexpr int VERTEX_OFFSETS[8][3] = {{0, 0, 1}, {0, 0, 0}, {0, 1, 0}, {1, 1, 0}, {1, 0, 0}, {0, 1, 0}, {0, 0, 0}, {0, 1, 0}};
constexpr int MERGE_VECTOR_W[8][3] = {{1, 0, 0}, {1, 0, 0}, {0, -1, 0}, {-1, 0, 0}, {0, 1, 0}, {1, 0, 0}, {1, 1, 0}, {1, -1, 0}};
constexpr int MERGE_VECTOR_H[8][3] = {{0, 1, 0}, {0, 0, 1}, {0, 0, 1}, {0, 0, 1}, {0, 0, 1}, {0, -1, 0}, {0, 0, 1}, {0, 0, 1}};
}  // namespace quad_encoding

// by direction (up, front, left, back, right, down): the axis of its normal and whether the normal points along it
constexpr uint NORMAL_AXIS[6] = {Z, Y, X, Y, X, Z};
constexpr bool NORMAL_POSITIVE[6] = {true, false, false, true, true, false};

// A turned cube (block_facing: where its top points): by facing, then the face drawn, the face of the block as defined
// it shows and its texture's turn, in quarter turns. The block is turned so that its top points the facing's way (90°
// about x or y, 180° for down); a face's texture runs along its W and H vectors (MERGE_VECTOR_W, _H), which turn with
// the block. All faces' (W, H, normal) have the same handedness, so a turned block's face is its texture turned, never
// mirrored: where the defined face's H lands on the drawn face's H, W, -H or -W, the texture is turned 0..3 quarters
// (cube_solid.vert: the coordinates (u, v) become (v, -u), (-u, -v), (-v, u); textures repeat). Worked out at compile
// time.
struct orientation_t {
    uint source[6];
    uint quarters[6];
};
struct orientation_table {
    orientation_t of[8];
};
constexpr orientation_table make_orientations() {
    // a vector turned with the block for a facing (the top, +z, goes to the facing's direction)
    const auto turn = [](uint facing, const int (&v)[3], int (&out)[3]) {
        const int x = v[0], y = v[1], z = v[2];
        const int turned[6][3] = {{x, y, z}, {x, -z, y}, {-z, y, x}, {x, z, -y}, {z, y, -x}, {x, -y, -z}};
        for (uint a = 0; a < 3; a++)
            out[a] = facing < 6 ? turned[facing][a] : v[a];
    };
    const auto normal = [](uint dir, int (&out)[3]) {
        for (uint a = 0; a < 3; a++)
            out[a] = a == NORMAL_AXIS[dir] ? (NORMAL_POSITIVE[dir] ? 1 : -1) : 0;
    };
    const auto dot = [](const int* a, const int* b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; };
    orientation_table table{};
    for (uint facing = 0; facing < 8; facing++)
        for (uint from = 0; from < 6; from++) {
            int n[3] = {}, turned_n[3] = {}, turned_h[3] = {};
            normal(from, n);
            turn(facing, n, turned_n);
            turn(facing, quad_encoding::MERGE_VECTOR_H[from], turned_h);
            for (uint drawn = 0; drawn < 6; drawn++) {
                int drawn_n[3] = {};
                normal(drawn, drawn_n);
                if (dot(drawn_n, turned_n) != 1)
                    continue;
                const int *w = quad_encoding::MERGE_VECTOR_W[drawn], *h = quad_encoding::MERGE_VECTOR_H[drawn];
                table.of[facing].source[drawn] = from;
                table.of[facing].quarters[drawn] = dot(turned_h, h) == 1 ? 0 : dot(turned_h, w) == -1 ? 1 : dot(turned_h, h) == -1 ? 2 : 3;
            }
        }
    return table;
}
constexpr orientation_table ORIENTATIONS = make_orientations();
static_assert(ORIENTATIONS.of[0].source[1] == 1 && ORIENTATIONS.of[0].quarters[1] == 0);
// along x: the top's texture on the right face, the front's bark a quarter turned; upside down: the back's bark on the
// front, a half turned
static_assert(ORIENTATIONS.of[4].source[4] == 0 && ORIENTATIONS.of[4].source[1] == 1 && ORIENTATIONS.of[4].quarters[1] % 2 == 1);
static_assert(ORIENTATIONS.of[5].source[1] == 3 && ORIENTATIONS.of[5].quarters[1] == 2);

// A cube's face textures for its facing (block_facing): each drawn face the texture of the face it shows, with its
// quarter turns times TEXTURE_QUARTER; faces: the block's as defined (block_table). Not turned: faces itself.
inline_always static const uint* oriented_faces(const uint* faces, uint block, uint (&out)[6]) {
    const uint facing = block_facing(block);
    if (facing == 0)
        return faces;
    const orientation_t& o = ORIENTATIONS.of[facing];
    for (uint f = 0; f < 6; f++)
        out[f] = faces[o.source[f]] | o.quarters[f] * TEXTURE_QUARTER;
    return out;
}

namespace data_size {
constexpr uint MAX_FACES = CHUNK_SIZE * CHUNK_SIZE * CHUNK_SIZE * 3;
// room for 6 vertices a face (the layout the JS side mirrors: mesh/uIntWasmMesher.js), QUAD_VERTICES used
constexpr uint MAX_OUTPUT_UINTS64 = MAX_FACES * 6;
// 2 quads per block, a uint64 per vertex (room for 6 vertices each: QUAD_VERTICES fewer)
constexpr uint MAX_CUTOUT_X_UINTS64 = CHUNK_SIZE * CHUNK_SIZE * CHUNK_SIZE * 12;
// the solid faces' sort scratch (the main mesher), after the x-quads
constexpr uint SORT_SCRATCH_UINTS64 = MAX_OUTPUT_UINTS64;
constexpr uint HEADER_SIZE_IN_UINT64 = 4;
}  // namespace data_size

// a cube of SIZE_XY^3 values of type T (the block data, the main mesher's face layers and their 64-bit light)
template <uint SIZE_XY, typename T = uint>
struct array_3d {
    T* __restrict data;
    constexpr static const uint plane_size = SIZE_XY * SIZE_XY;
    constexpr static const uint sy = SIZE_XY;

    array_3d(T* __restrict data) : data(data) {
    }

    inline_always T get_hxy(uint h, uint x, uint y) const {
        return data[h * plane_size + y * sy + x];
    }

    inline_always void set_hxy(uint h, uint x, uint y, T value) {
        data[h * plane_size + y * sy + x] = value;
    }

    inline_always uint plane_idx(uint plane) const {
        return plane * plane_size;
    }

    inline_always uint row_idx(uint plane, uint row) const {
        return plane * plane_size + row * sy;
    }

    inline_always void set_idx(uint idx, T value) {
        data[idx] = value;
    }

    inline_always T get_idx(uint idx) const {
        return data[idx];
    }

    inline_always T* __restrict get_ptr_hxy(uint h, uint x, uint y) const {
        return &data[h * plane_size + y * sy + x];
    }
};

inline_always constexpr static bool is_bit_set(uint value, uint bit) {
    return (value >> bit) & 1;
}

// A cell's light, only in the mesher's input (docs/proposals/lighting.md), in bits the block values leave 0 (ids are
// below MAX_BLOCK_ID): bits 10..13 the sky light's darkness (15 - sky light), bits 16..19 the block light; solid cells
// 0. 0, data without light, is full sky light and no block light. The lights of 4 cells (masked with LIGHT_BITS) add
// up without carrying into the next field: the sums in bits 10..15 and 16..21 (60 at most). Bits 14..15 and 20..21 of
// the input are block bits (the cutout and the flowing bit, the state's), not light.
constexpr uint SKY_DARKNESS_SHIFT = 10;
constexpr uint BLOCK_LIGHT_SHIFT = 16;
constexpr uint LIGHT_BITS = 15u << SKY_DARKNESS_SHIFT | 15u << BLOCK_LIGHT_SHIFT;
static_assert(MAX_BLOCK_ID <= 1u << SKY_DARKNESS_SHIFT);
// a water cell's light, the sky darkness in bits 0..3, the block light in 4..7
inline_always static uint water_light(uint block) {
    return (block >> SKY_DARKNESS_SHIFT & 15) | (block >> BLOCK_LIGHT_SHIFT & 15) << 4;
}

// A water face's light at its 4 corners (water_encoder; the Up face's vertex order, as water_top_depths), 8 bits apart
// from bit 0, each as water_light's: here one light at all of them (a side, a bottom face: its cell's).
inline_always static uint water_lights_flat(uint light) {
    return light * 0x01010101u;
}

// A water top face's light at its corners (the Up face's vertex order), each the average of the open (not solid) cells
// of the 4 around it in its layer, rounded (water_light's sky darkness and block light, 4 bits each), 8 bits apart from
// bit 0: smooth across the water's surface, the same for every top face touching a corner. h, x, y: the cell in the
// input (its light in it: apply_light).
inline_always static uint water_top_lights(const array_3d<CHUNK_SIZE_E>& data, uint h, uint x, uint y) {
    uint lights = 0;
    for (uint k = 0; k < 4; k++) {
        const uint dw = k == 1 || k == 2, dh = k >= 2;
        uint sky = 0, block = 0, n = 0;
        for (uint c = 0; c < 4; c++) {
            const uint cell = data.get_hxy(h, x + dw - 1 + (c & 1), y + dh - 1 + (c >> 1));
            if (is_solid(cell))
                continue;
            sky += cell >> SKY_DARKNESS_SHIFT & 15;
            block += cell >> BLOCK_LIGHT_SHIFT & 15;
            n++;
        }
        // n is at least 1: the face's own cell (water)
        const uint light = (sky * 2 + n) / (2 * n) | (block * 2 + n) / (2 * n) << 4;
        lights |= light << (k * 8);
    }
    return lights;
}

// the water's depth per cell of the input (the light pass's, after the light: the water cells at and below each, at
// most 15); nullptr: none (no water around, no light)
inline const uint8* water_depth_data = nullptr;

// A water top face's depth at its corners (in the Up face's vertex order: (x, y), (x + 1, y), (x + 1, y + 1), (x, y + 1)
// from the cell's corner), each the depths of the 4 cells around it summed (0..60: the same for every face touching
// it), 6 bits each from bit 0. h, x, y: the cell in the input.
inline_always static uint water_top_depths(uint h, uint x, uint y) {
    if (water_depth_data == nullptr)
        return 0;
    const uint8* plane = water_depth_data + h * CHUNK_SIZE_E * CHUNK_SIZE_E;
    const auto depth = [&](uint cx, uint cy) { return static_cast<uint>(plane[cy * CHUNK_SIZE_E + cx]); };
    uint depths = 0;
    for (uint k = 0; k < 4; k++) {
        const uint dw = k == 1 || k == 2, dh = k >= 2;
        const uint sum = depth(x + dw - 1, y + dh - 1) + depth(x + dw, y + dh - 1) + depth(x + dw - 1, y + dh) + depth(x + dw, y + dh);
        depths |= sum << (k * 6);
    }
    return depths;
}

// the sums' fields
constexpr uint SKY_DARKNESS_SUM_BITS = 0x3fu << SKY_DARKNESS_SHIFT;
constexpr uint BLOCK_LIGHT_SUM_BITS = 0x3fu << BLOCK_LIGHT_SHIFT;
static_assert(MAX_BLOCK_ID <= 1u << SKY_DARKNESS_SHIFT);

// The input's cells (the chunk, not its border) that may hold a model block (a torch, a fence: meshed in JS after the
// wasm, src/mesh/modelMesher.js): no solid cube, shaped block or plant, and neither empty nor water (a model in water
// has the liquid bit, its own id). Never misses one; anything else like that (a new kind of liquid) is only looked at
// for nothing. Writes their indices into out (cap + 1 entries: every cell is written, the next one only kept if it's a
// candidate) and returns how many there are; more than cap: the list is cut short (the JS scans the whole chunk then).
extern "C" __attribute__((export_name("find_models"))) uint find_models(const uint* __restrict data, uint water_id, uint* __restrict out, uint cap) {
    constexpr uint KIND_BITS = 1u << SOLID_BIT | 1u << SHAPED_BIT | 1u << X_QUADS_BIT;
    uint n = 0;
    for (uint h = 1; h <= CHUNK_SIZE; h++)
        for (uint y = 1; y <= CHUNK_SIZE; y++) {
            uint i = (h * CHUNK_SIZE_E + y) * CHUNK_SIZE_E + 1;
            for (uint x = 0; x < CHUNK_SIZE; x++, i++) {
                const uint block = data[i], id = decode_block_id(block);
                out[n < cap ? n : cap] = i;
                n += (block & KIND_BITS) == 0 && id != 0 && id != water_id;
            }
        }
    return n;
}

// the light of the input's cells (Lighting.compute: a byte per cell, bits 0..3 the sky darkness, 4..7 the block light)
// into their LIGHT_BITS; a plain loop, vectorized
inline void apply_light(uint* __restrict data, const uint8* __restrict light) {
    for (uint i = 0; i < CHUNK_SIZE_E * CHUNK_SIZE_E * CHUNK_SIZE_E; i++) {
        const uint l = light[i];
        data[i] |= (l & 15) << SKY_DARKNESS_SHIFT | (l >> 4) << BLOCK_LIGHT_SHIFT;
    }
}

// A vertex's light: the sum of the face's front cell and the 3 cells around the vertex (sides a, b, diagonal c), still
// in LIGHT_BITS' fields. Solid cells add 0: the shader divides by the open cells, which the vertex's AO tells. With
// both sides solid the diagonal is behind a wall corner (its light would leak through): left out, the front alone.
inline_always static uint corner_light(uint front, uint a, uint b, uint c) {
    const uint diagonal_mask = LIGHT_BITS & (((a & b) >> 31) - 1);
    return (front & LIGHT_BITS) + (a & LIGHT_BITS) + (b & LIGHT_BITS) + (c & diagonal_mask);
}

// A face vertex's AO by the cells around it in front of the face, beside the face's front cell: sides a, b (across the
// face's two edges), diagonal c: 0..3, the solid ones, 3 with both sides solid (the corner's shadow full)
inline_always static uint ao_value(uint a, uint b, uint c) {
    const uint sides = is_solid_01(a) + is_solid_01(b);
    return sides == 2 ? 3 : sides + is_solid_01(c);
}

// A vertex of a face with a solid block in front (only a cutout one leaves such a face visible): the 4 cells around it
// in front with that block solid, the AO their solid ones (at most 3), the light the sum of the open ones (all solid:
// dark, not the full sky light of a sum of 0). The same cells as a neighbouring face's vertex there (its front open,
// this block beside it), so the shading is continuous with it.
inline_always static void covered_vertex(uint a, uint b, uint c, uint& ao, uint& light) {
    const uint solid = 1 + is_solid_01(a) + is_solid_01(b) + is_solid_01(c);
    ao = solid > 3 ? 3 : solid;
    light = solid > 3 ? 15u << SKY_DARKNESS_SHIFT : (a & LIGHT_BITS) + (b & LIGHT_BITS) + (c & LIGHT_BITS);
}

// a face's AO shadows (v) and light (l, see corner_light) per vertex, in the face's vertex order
class ao_shadows {
   public:
    struct vertex_data {
        uint v0;
        uint v1;
        uint v2;
        uint v3;
        uint l0;
        uint l1;
        uint l2;
        uint l3;
    };

    // a block's face in direction DIR (h, x, y: the block in the input): each vertex by the face's front cell and the
    // cells around the vertex beside it (ao_value, corner_light)
    template <Direction DIR>
    inline_always static vertex_data compute(const array_3d<CHUNK_SIZE_E>& data, uint h, uint x, uint y) {
        using namespace quad_encoding;
        // steps in the input: to the front cell (along the normal), along the face's edges W and H
        constexpr int STEP[3] = {1, static_cast<int>(CHUNK_SIZE_E), static_cast<int>(PLANE_SIZE_E)};
        constexpr int to_front = NORMAL_POSITIVE[DIR] ? STEP[NORMAL_AXIS[DIR]] : -STEP[NORMAL_AXIS[DIR]];
        constexpr int along_w = MERGE_VECTOR_W[DIR][0] * STEP[0] + MERGE_VECTOR_W[DIR][1] * STEP[1] + MERGE_VECTOR_W[DIR][2] * STEP[2];
        constexpr int along_h = MERGE_VECTOR_H[DIR][0] * STEP[0] + MERGE_VECTOR_H[DIR][1] * STEP[1] + MERGE_VECTOR_H[DIR][2] * STEP[2];
        const uint* __restrict front = data.get_ptr_hxy(h, x, y) + to_front;
        // a solid block in front (a cutout one: leaves over the ground): the face is covered (covered_vertex)
        const bool covered = is_solid(*front);
        // vertex k at its end of the edges (dw, dh: the far end along W, H): the cells beyond it along them
        uint ao[4], light[4];
        const auto vertex = [&](uint k, int w, int hh) __attribute__((always_inline)) {
            const uint a = front[w], b = front[hh], c = front[w + hh];
            if (covered) {
                covered_vertex(a, b, c, ao[k], light[k]);
            } else {
                ao[k] = ao_value(a, b, c);
                light[k] = corner_light(*front, a, b, c);
            }
        };
        vertex(0, -along_w, -along_h);
        vertex(1, along_w, -along_h);
        vertex(2, along_w, along_h);
        vertex(3, -along_w, along_h);
        return {ao[0], ao[1], ao[2], ao[3], light[0], light[1], light[2], light[3]};
    }
};

// Whether the mesher's input has a shaped block (row_masks::compute): only then do faces look for shaped blocks next to
// them (row_faces::by_quarters).
inline bool input_has_shaped = false;

// a face vertex's AO (ao_value) and light (corner_light); blend: a second AO level, the shadow the average of the two
// (half way between two corners: shaped.hpp's average), else ao
struct vertex_shading {
    uint ao, light, blend;
};

// A face vertex's AO and light by half-block cells, as ao_shadows by cells: a half cell is filled in a solid block or
// in a shaped block's octant, and a filled one has no light. vertex: in half blocks, in the input; n, n_positive: the
// normal's axis and side; w, h: unit steps (-1, 0, 1 per axis) from the vertex along the face's two edges into it.
// The 4 half cells in front of the vertex: in the face's corner (front), across the edge along h (a), across the
// one along w (b), diagonal (c).
static inline vertex_shading shade_vertex(const array_3d<CHUNK_SIZE_E>& data, const int vertex[3], uint n, bool n_positive, const int w[3], const int h[3]) {
    uint filled[4], light[4];
    for (uint i = 0; i < 4; i++) {
        const int sw = (i & 1) ? -1 : 1, sh = (i & 2) ? -1 : 1;
        int half[3];
        for (uint k = 0; k < 3; k++) {
            // a point inside the half cell, in quarter blocks: a quarter off the vertex along the normal and the edges
            const int quarter = vertex[k] * 2 + (k == n ? (n_positive ? 1 : -1) : 0) + sw * w[k] + sh * h[k];
            half[k] = quarter >> 1;
        }
        const uint block = data.get_hxy(half[2] >> 1, half[0] >> 1, half[1] >> 1);
        const uint octant = (half[0] & 1) | (half[1] & 1) << 1 | (half[2] & 1) << 2;
        filled[i] = is_solid_01(block) | (static_cast<uint>(is_shaped(block)) & (shape_octants(block) >> octant & 1));
        // the front one in a shaped block's octant (a face half covered by a slab beside it): the shader takes it as
        // open, a 0 would be full sky light; the shaped block's cell's light (its open part's) instead
        light[i] = filled[i] ? (i == 0 && !is_solid(block) ? block & LIGHT_BITS : 0) : block & LIGHT_BITS;
    }
    // as ao_value and corner_light: both sides filled, the diagonal is behind a wall corner
    const uint sides = filled[1] + filled[2];
    const uint ao = sides == 2 ? 3 : sides + filled[3];
    return {ao, light[0] + light[1] + light[2] + (sides == 2 ? 0 : light[3]), ao};
}

// the 4 vertices of a box's face (a cell's: pos its corner, size 2): vertex k's position and steps into the face
// (shade_vertex), in half blocks
template <typename Shade>
static inline void for_face_vertices(Direction dir, const int pos[3], const int size[3], Shade shade) {
    using namespace quad_encoding;
    for (uint k = 0; k < 4; k++) {
        const int dw = k == 1 || k == 2, dh = k >= 2;
        int vertex[3], w[3], h[3];
        for (uint a = 0; a < 3; a++) {
            vertex[a] = pos[a] + VERTEX_OFFSETS[dir][a] * size[a] + dw * MERGE_VECTOR_W[dir][a] * size[a] + dh * MERGE_VECTOR_H[dir][a] * size[a];
            w[a] = (dw ? -1 : 1) * MERGE_VECTOR_W[dir][a];
            h[a] = (dh ? -1 : 1) * MERGE_VECTOR_H[dir][a];
        }
        shade(k, vertex, w, h);
    }
}

// a block's face AO by half cells at its corners: h, x, y the block in the input
template <Direction DIR>
static inline ao_shadows::vertex_data ao_by_half_cells(const array_3d<CHUNK_SIZE_E>& data, uint h, uint x, uint y) {
    const int pos[3] = {static_cast<int>(x) * 2, static_cast<int>(y) * 2, static_cast<int>(h) * 2}, size[3] = {2, 2, 2};
    uint ao[4], light[4];
    for_face_vertices(DIR, pos, size, [&](uint k, const int vertex[3], const int w[3], const int hh[3]) {
        const vertex_shading s = shade_vertex(data, vertex, NORMAL_AXIS[DIR], NORMAL_POSITIVE[DIR], w, hh);
        ao[k] = s.ao;
        light[k] = s.light;
    });
    return {ao[0], ao[1], ao[2], ao[3], light[0], light[1], light[2], light[3]};
}

// A cube face's AO and light (ao_shadows::compute): one with a shaped block among the 3 x 3 cells in front of it is
// drawn by quarters instead (row_faces::by_quarters, shaped.hpp). AO_BY_HALF_CELLS: by half cells (ao_by_half_cells),
// to test the two against each other.
template <Direction DIR>
inline_always static ao_shadows::vertex_data face_ao(const array_3d<CHUNK_SIZE_E>& data, uint h, uint x, uint y) {
#ifdef AO_BY_HALF_CELLS
    return ao_by_half_cells<DIR>(data, h, x, y);
#else
    return ao_shadows::compute<DIR>(data, h, x, y);
#endif
}

// The output areas: solid faces, water faces, x-quads, the main mesher's sort scratch, cutout cube faces (the solid
// faces' format; up to twice as many as solid faces can be, the faces between cutout blocks are drawn too).
// complete_buffers packs them after the solid faces, each copied to before where it is: solid, water, x-quads, cutout.
struct face_buffers {
    uint64* output_base;
    uint64* mesh_base;
    uint64* mesh_water_base;
    uint64* mesh_cutout_x_base;
    uint64* mesh_cutout_base;

    uint64* __restrict mesh_solid_cur;
    uint64* __restrict mesh_water_cur;
    uint64* __restrict mesh_cutout_x_cur;
    uint64* __restrict mesh_cutout_cur;
    // the solid faces not covered (complete_buffers: the header's solid open end): after them the covered ones (a solid
    // block in front: a cutout one, drawn opaque far away, hides them; uIntWasmMesher.cpp's solid_sort); nullptr: all
    uint64* solid_covered_start = nullptr;

    face_buffers(uint64* output_data_ptr) {
        output_base = output_data_ptr;
        mesh_base = output_data_ptr + data_size::HEADER_SIZE_IN_UINT64;
        mesh_water_base = mesh_base + data_size::MAX_OUTPUT_UINTS64;
        mesh_cutout_x_base = mesh_water_base + data_size::MAX_OUTPUT_UINTS64;
        mesh_cutout_base = mesh_cutout_x_base + data_size::MAX_CUTOUT_X_UINTS64 + data_size::SORT_SCRATCH_UINTS64;
        mesh_solid_cur = mesh_base;
        mesh_water_cur = mesh_water_base;
        mesh_cutout_x_cur = mesh_cutout_x_base;
        mesh_cutout_cur = mesh_cutout_base;
    }
};

// sort buckets of faces (front-to-back per direction, see solid_sort in uIntWasmMesher.cpp); the covered faces' (a
// solid block in front) are as many after them, so they're last
constexpr uint SORT_BUCKETS = 6 * CHUNK_SIZE;
constexpr uint COVERED_BUCKETS = SORT_BUCKETS;

// header (uint32): solid end, water end, x-quads end, cutout end, solid open end, cutout open end (in uint32 of the
// output after the header). The open ends: where the solid and the cutout faces with a solid block in front (covered:
// a cutout one, which drawn opaque far away hides them) start, after the others; without them the faces drawn far away.
// cutout_keys: a sort bucket per cutout face, to order them (a counting sort, as they're copied); nullptr: as written,
// none covered. The cutout faces are copied to before their area (at most twice as many faces as solid faces can be,
// solid and cutout together; see face_buffers), so writing them in any order doesn't overwrite one not copied yet.
static uint complete_buffers(face_buffers& buffers, const uint16* cutout_keys = nullptr) {
    uint n_cutout_x = static_cast<uint>(buffers.mesh_cutout_x_cur - buffers.mesh_cutout_x_base);
    uint n_water = static_cast<uint>(buffers.mesh_water_cur - buffers.mesh_water_base);
    uint n_solid = static_cast<uint>(buffers.mesh_solid_cur - buffers.mesh_base);
    uint n_cutout = static_cast<uint>(buffers.mesh_cutout_cur - buffers.mesh_cutout_base);

    uint64* __restrict out = buffers.mesh_base + n_solid;

    for (uint i = 0; i < n_water; i++)
        *out++ = buffers.mesh_water_base[i];

    for (uint i = 0; i < n_cutout_x; i++)
        *out++ = buffers.mesh_cutout_x_base[i];

    uint n_cutout_open = n_cutout;
    if (cutout_keys == nullptr) {
        for (uint i = 0; i < n_cutout; i++)
            *out++ = buffers.mesh_cutout_base[i];
    } else {
        uint offsets[SORT_BUCKETS + COVERED_BUCKETS];
        for (uint i = 0; i < SORT_BUCKETS + COVERED_BUCKETS; i++)
            offsets[i] = 0;
        uint faces = n_cutout / QUAD_VERTICES;
        for (uint i = 0; i < faces; i++)
            offsets[cutout_keys[i]]++;
        uint sum = 0;
        for (uint i = 0; i < SORT_BUCKETS + COVERED_BUCKETS; i++) {
            if (i == SORT_BUCKETS)
                n_cutout_open = sum * QUAD_VERTICES;
            uint n = offsets[i];
            offsets[i] = sum;
            sum += n;
        }
        const uint64* __restrict src = buffers.mesh_cutout_base;
        for (uint i = 0; i < faces; i++, src += QUAD_VERTICES) {
            uint64* __restrict dst = out + offsets[cutout_keys[i]]++ * QUAD_VERTICES;
            for (uint k = 0; k < QUAD_VERTICES; k++)
                dst[k] = src[k];
        }
    }

    uint solid_end = n_solid * 2;
    uint water_end = (n_solid + n_water) * 2;
    uint cutout_x_end = (n_solid + n_water + n_cutout_x) * 2;
    uint cutout_end = (n_solid + n_water + n_cutout_x + n_cutout) * 2;
    const uint n_solid_open = buffers.solid_covered_start == nullptr ? n_solid : static_cast<uint>(buffers.solid_covered_start - buffers.mesh_base);
    uint solid_open_end = n_solid_open * 2;
    uint cutout_open_end = (n_solid + n_water + n_cutout_x + n_cutout_open) * 2;

    buffers.output_base[0] = (static_cast<uint64>(water_end) << 32) | solid_end;
    buffers.output_base[1] = (static_cast<uint64>(cutout_end) << 32) | cutout_x_end;
    buffers.output_base[2] = (static_cast<uint64>(cutout_open_end) << 32) | solid_open_end;

    return cutout_end;
}
