#pragma once
#include "common.hpp"

template <typename T, int shift, typename V>
inline_always constexpr static T encode_value(V value) {
    return static_cast<T>(value) << shift;
}

// A quad's 4 vertices (QUAD_VERTICES out), drawn as two triangles by the shared quads' indices (0 1 2, 0 2 3: mesh/
// uIntMesh.js): v0 v1 v2 and v0 v2 v3 (sharing the diagonal v0-v2), or with v1_v3 from v1 (v1 v2 v3 v0): v1 v2 v3 and
// v1 v3 v0 (sharing v1-v3)
inline_always static void emit_triangles(uint64* __restrict& out, uint64 v0, uint64 v1, uint64 v2, uint64 v3, bool v1_v3 = false) {
    if (v1_v3) {
        out[0] = v1;
        out[1] = v2;
        out[2] = v3;
        out[3] = v0;
    } else {
        out[0] = v0;
        out[1] = v1;
        out[2] = v2;
        out[3] = v3;
    }
    out += QUAD_VERTICES;
}

// The solid faces' vertices (cube_solid.vert), 64 bits: the position x, y, z in 6 bits each (0..32) from bit 0, half a
// block more per axis in bits 61..63 (shaped blocks' faces); the light (sums of 4 cells) the sky darkness in bits
// 18..23, the block light in 24..29, the texture's quarter turns in 30..31 (a turned cube's: oriented_faces); texture
// coordinates in half blocks in bits 32..38 and 39..45; the second AO level in 46..47, the direction (normal) in
// 48..50, the texture in 51..58, the AO level in 59..60.
class quad_encoder {
   public:
    constexpr static uint POS_Y_SHIFT = 6;
    constexpr static uint POS_Z_SHIFT = 12;
    constexpr static uint POS_HALF_SHIFT = 61;

    // a merged face (the main mesher), w x h blocks at a block's position: ao_shadows 2 bits per vertex, light 12 bits
    // per vertex (encode_layer_light_bits); its triangles share the diagonal with the less AO (encode_quad)
    template <Direction DIR>
    inline_always static void encode_face(uint64* __restrict& out, uint vx_x, uint vx_y, uint vx_z, uint w, uint h, uint tex, uint ao_shadows, uint64 light) {
        uint64 v0, v1, v2, v3;
        const bool v1_v3 = encode_quad<DIR>(v0, v1, v2, v3, vx_x, vx_y, vx_z, w, h, tex, ao_shadows, light);
        emit_triangles(out, v0, v1, v2, v3, v1_v3);
    }

    // a merged face's vertices; returns whether its triangles share the diagonal v1-v3 (v0's and v2's AO together more
    // than v1's and v3's: the diagonal along the smooth way)
    template <Direction DIR>
    inline_always static bool encode_quad(uint64& v0, uint64& v1, uint64& v2, uint64& v3, uint vx_x, uint vx_y, uint vx_z, uint w, uint h, uint tex_id, uint ao_shadow, uint64 light) {
        const uint ao0 = (ao_shadow >> 0) & 0b11;
        const uint ao1 = (ao_shadow >> 2) & 0b11;
        const uint ao2 = (ao_shadow >> 4) & 0b11;
        const uint ao3 = (ao_shadow >> 6) & 0b11;

        const uint64 base_bits = encode_base_bits<DIR>(vx_x, vx_y, vx_z, tex_id);

        v0 = base_bits | encode_ao_bits(ao0) | encode_layer_light_bits(light);
        v1 = base_bits + POS_OFFSET_W<DIR> * w | MERGE_BIT_W * w | encode_ao_bits(ao1) | encode_layer_light_bits(light >> 12);
        v2 = base_bits + POS_OFFSET_W<DIR> * w + POS_OFFSET_H<DIR> * h | MERGE_BIT_W * w | MERGE_BIT_H * h | encode_ao_bits(ao2) | encode_layer_light_bits(light >> 24);
        v3 = base_bits + POS_OFFSET_H<DIR> * h | MERGE_BIT_H * h | encode_ao_bits(ao3) | encode_layer_light_bits(light >> 36);

        return (ao0 + ao2) > (ao1 + ao3);
    }

    // A face of a shaped block's box (shaped.hpp), in half blocks: the box's corner and size (pos, size: x, y, z), the
    // texture coordinates of the face's first corner (u, v), its vertices' AO and light. diagonal: the one its two
    // triangles share, 0 v0-v2, 1 v1-v3 (a whole face's by its AO, encode_quad); -1: by its own AO.
    static void encode_shaped_face(uint64* __restrict& out, Direction dir, const uint pos[3], const uint size[3], uint u, uint v, uint tex_id, const vertex_shading shading[4], int diagonal = -1) {
        using namespace quad_encoding;
        uint corner[3], w[3], h[3];
        uint w_len = 0, h_len = 0;
        for (uint a = 0; a < 3; a++) {
            corner[a] = pos[a] + VERTEX_OFFSETS[dir][a] * size[a];
            w[a] = MERGE_VECTOR_W[dir][a] * static_cast<int>(size[a]);
            h[a] = MERGE_VECTOR_H[dir][a] * static_cast<int>(size[a]);
            w_len += size[a] * (MERGE_VECTOR_W[dir][a] != 0);
            h_len += size[a] * (MERGE_VECTOR_H[dir][a] != 0);
        }
        const uint64 base_bits = encode_tex_bits(tex_id) | encode_dir_bits(dir);
        // the vertex at the far end along W (dw), H (dh): its position by half blocks, its texture coordinates
        const auto vertex = [&](uint dw, uint dh) {
            const uint k = dh ? 3 - dw : dw;
            uint64 bits = base_bits | encode_ao_bits(shading[k].ao, shading[k].blend) | encode_light_bits(shading[k].light) |
                          encode_value<uint64, TEX_U_SHIFT>(u + dw * w_len) | encode_value<uint64, TEX_V_SHIFT>(v + dh * h_len);
            for (uint a = 0; a < 3; a++) {
                const uint p = corner[a] + dw * w[a] + dh * h[a];
                bits |= static_cast<uint64>(p >> 1) << (a * POS_Y_SHIFT) | static_cast<uint64>(p & 1) << (POS_HALF_SHIFT + a);
            }
            return bits;
        };
        const bool v1_v3 = diagonal < 0 ? shading[0].ao + shading[2].ao > shading[1].ao + shading[3].ao : diagonal == 1;
        emit_triangles(out, vertex(0, 0), vertex(1, 0), vertex(1, 1), vertex(0, 1), v1_v3);
    }

    // a single block's face (the fast mesher): e_x, e_y, e_z the block in the input, its AO and light (face_ao)
    template <Direction DIR>
    inline_always static void encode_face_q(uint64* __restrict& out, const array_3d<CHUNK_SIZE_E>& data, uint e_x, uint e_y, uint e_z, uint tex) {
        const uint64 pos_bits = encode_pos_bits(e_x - 1, e_y - 1, e_z - 1);
        const ao_shadows::vertex_data& aos = face_ao<DIR>(data, e_z, e_x, e_y);

        const uint64 base_bits = (pos_bits + pos_offset_bits<DIR>) | encode_tex_bits(tex) | encode_dir_bits(DIR);

        const uint64 v0 = base_bits | encode_ao_bits(aos.v0) | encode_light_bits(aos.l0);
        const uint64 v1 = base_bits + POS_OFFSET_W<DIR> | MERGE_BIT_W | encode_ao_bits(aos.v1) | encode_light_bits(aos.l1);
        const uint64 v2 = base_bits + POS_OFFSET_W<DIR> + POS_OFFSET_H<DIR> | MERGE_BIT_W | MERGE_BIT_H | encode_ao_bits(aos.v2) | encode_light_bits(aos.l2);
        const uint64 v3 = base_bits + POS_OFFSET_H<DIR> | MERGE_BIT_H | encode_ao_bits(aos.v3) | encode_light_bits(aos.l3);

        emit_triangles(out, v0, v1, v2, v3, (aos.v0 + aos.v2) > (aos.v1 + aos.v3));
    }

   private:
    constexpr static uint TEX_U_SHIFT = 32, TEX_V_SHIFT = 39, BLEND_SHIFT = 46, DIR_SHIFT = 48, TEX_SHIFT = 51, AO_SHIFT = 59, QUARTERS_SHIFT = 30;
    constexpr static uint SKY_SUM_SHIFT = 18, BLOCK_SUM_SHIFT = 24;
    // a block more along the face's edges: texture coordinates (in half blocks)
    constexpr static uint64 MERGE_BIT_W = 2ull << TEX_U_SHIFT;
    constexpr static uint64 MERGE_BIT_H = 2ull << TEX_V_SHIFT;

    inline_always static uint64 encode_pos_bits(uint x, uint y, uint z) {
        return encode_value<uint64, 0>(x) | encode_value<uint64, POS_Y_SHIFT>(y) | encode_value<uint64, POS_Z_SHIFT>(z);
    }

    // a position's step along a vector (VERTEX_OFFSETS, MERGE_VECTOR_W, MERGE_VECTOR_H), in the position's bits
    constexpr static uint64 pos_step(const int v[3]) {
        return encode_value<uint64, 0>(v[0]) + encode_value<uint64, POS_Y_SHIFT>(v[1]) + encode_value<uint64, POS_Z_SHIFT>(v[2]);
    }

    template <Direction DIR>
    constexpr static uint64 pos_offset_bits =
        encode_value<uint64, 0>(quad_encoding::VERTEX_OFFSETS[DIR][X]) | encode_value<uint64, POS_Y_SHIFT>(quad_encoding::VERTEX_OFFSETS[DIR][Y]) | encode_value<uint64, POS_Z_SHIFT>(quad_encoding::VERTEX_OFFSETS[DIR][Z]);

    template <Direction DIR>
    inline constexpr static uint64 POS_OFFSET_W = pos_step(quad_encoding::MERGE_VECTOR_W[DIR]);

    template <Direction DIR>
    inline constexpr static uint64 POS_OFFSET_H = pos_step(quad_encoding::MERGE_VECTOR_H[DIR]);

    template <Direction DIR>
    inline_always static uint64 encode_base_bits(uint vx_x, uint vx_y, uint vx_z, uint tex_id) {
        return encode_pos_bits(vx_x, vx_y, vx_z) + pos_offset_bits<DIR> | encode_tex_bits(tex_id) | encode_dir_bits(DIR);
    }

    // the AO level (the shadow, and the open cells the light is divided by), the one the shadow is blended with (the
    // same, or half way between two corners: vertex_shading)
    inline_always static uint64 encode_ao_bits(uint ao, uint blend) {
        return encode_value<uint64, AO_SHIFT>(ao) | encode_value<uint64, BLEND_SHIFT>(blend);
    }

    inline_always static uint64 encode_ao_bits(uint ao) {
        return encode_ao_bits(ao, ao);
    }

    // the texture layer, and its quarter turns (TEXTURE_QUARTER) in the bits the shader turns the coordinates by
    inline_always static uint64 encode_tex_bits(uint tex_id) {
        return encode_value<uint64, TEX_SHIFT>(tex_id & (MAX_TEXTURES - 1)) | encode_value<uint64, QUARTERS_SHIFT>(tex_id / TEXTURE_QUARTER & 0b11);
    }

    inline_always static uint64 encode_dir_bits(Direction dir) {
        return encode_value<uint64, DIR_SHIFT>(dir);
    }

    // a vertex's light (corner_light in common.hpp: the sums of 4 cells, the sky darkness in bits 10..15, the block
    // light in 16..21) to its bits; without it (no light) 0: full sky light
    inline_always static uint64 encode_light_bits(uint light) {
        return static_cast<uint64>((light & SKY_DARKNESS_SUM_BITS) << (SKY_SUM_SHIFT - SKY_DARKNESS_SHIFT) |
                                   (light & BLOCK_LIGHT_SUM_BITS) << (BLOCK_SUM_SHIFT - BLOCK_LIGHT_SHIFT));
    }

    // a vertex's light from the main mesher's layers (the low 12 bits: corner_light's sums, the sky darkness in bits
    // 0..5, the block light in 6..11) to the same vertex bits as encode_light_bits
    inline_always static uint64 encode_layer_light_bits(uint64 light) {
        return (light & 0x3f) << SKY_SUM_SHIFT | (light >> 6 & 0x3f) << BLOCK_SUM_SHIFT;
    }
};

// The water faces' vertices (water.vert), 64 bits: the position x, y in half blocks (7 bits each: 0..64, faces by
// quarters next to shaped blocks), z in 1/8 of a block (9 bits) from bit 0; the light of the face's cell (water_light:
// the sky darkness, the block light) in bits 23..30; texture coordinates in 1/8 of a block in bits 32..40 and 41..49;
// a top face's depth (water_top_depths: the depths of the 4 cells around the vertex summed, 0..60) in bits 50..55; the
// texture in bits 57..60, the direction in 61..63. The light per vertex (a top face's: water_top_lights, smooth).
class water_encoder {
   public:
    // level: water height in the cell in 1/8 of a block, where the top face is; bottom: where side faces start
    // (above 0 next to lower water); a side face spans (level - bottom) * h, so merged side faces must share both
    // (the mesher keeps them in the face data, faces that differ don't merge)
    // lights: at its corners (water_top_lights, water_lights_flat); depths: a top face's at its corners
    // (water_top_depths, 0 for the others)
    template <Direction DIR>
    inline_always static void encode_face(uint64* __restrict& out, uint vx_x, uint vx_y, uint vx_z, uint w, uint h, uint level, uint bottom, uint tex, uint lights,
                                          uint depths) {
        uint64 v0, v1, v2, v3;
        encode_water_quad<DIR>(v0, v1, v2, v3, vx_x, vx_y, vx_z, w, h, level, bottom, tex);
        emit_triangles(out, v0 | encode_depth_bits(depths) | encode_light_bits(lights & 0xff),
                       v1 | encode_depth_bits(depths >> 6) | encode_light_bits(lights >> 8 & 0xff),
                       v2 | encode_depth_bits(depths >> 12) | encode_light_bits(lights >> 16 & 0xff),
                       v3 | encode_depth_bits(depths >> 18) | encode_light_bits(lights >> 24));
    }

    // a single cell's face (the fast mesher)
    template <Direction DIR>
    inline_always static void encode_face_q(uint64* __restrict& out, uint vx_x, uint vx_y, uint vx_z, uint level, uint bottom, uint tex, uint lights, uint depths) {
        encode_face<DIR>(out, vx_x, vx_y, vx_z, 1, 1, level, bottom, tex, lights, depths);
    }

    template <Direction DIR>
    inline_always static void encode_water_quad(uint64& v0, uint64& v1, uint64& v2, uint64& v3, uint vx_x, uint vx_y, uint vx_z, uint w, uint h, uint level, uint bottom,
                                                uint tex_id) {
        const uint64 base_bits = encode_base_bits<DIR>(vx_x, vx_y, vx_z, level, bottom, tex_id);
        // texture coordinates follow the face size, a side face is (level - bottom)/8 of a block high
        const uint span = level - bottom;
        const uint64 merge_w = MERGE_BIT_W * 8 * w;
        const uint64 merge_h = MERGE_BIT_H * (quad_encoding::MERGE_VECTOR_H[DIR][Z] != 0 ? span : 8) * h;
        v0 = base_bits;
        v1 = base_bits + pos_offset_w<DIR>(span) * w | merge_w;
        v2 = base_bits + pos_offset_w<DIR>(span) * w + pos_offset_h<DIR>(span) * h | merge_w | merge_h;
        v3 = base_bits + pos_offset_h<DIR>(span) * h | merge_h;
    }

    // A water face of part of a cell (in or next to shaped blocks: shaped.hpp): dir's face of the cell at (x2, y2 in half
    // blocks, z8 in 1/8 of a block, in the chunk), from a0 to a1 along the face's W and b0 to b1 along its H (1/8 of a
    // block from the face's first corner; along x, y multiples of 4); a top or bottom face at `plane` (1/8 of a block up
    // from the cell's bottom). The same vertices, winding and texture coordinates (1/8 of a block) as encode_face's.
    // lights: the cell's corners' (water_top_lights, water_lights_flat), depths: a top face's, the cell's corners'
    // (water_top_depths, 0 for the other faces); both between them interpolated.
    static void encode_part(uint64* __restrict& out, Direction dir, uint x2, uint y2, uint z8, uint a0, uint a1, uint b0, uint b1, uint plane, uint tex, uint lights,
                            uint depths) {
        using namespace quad_encoding;
        const bool horizontal = NORMAL_AXIS[dir] == Z;
        const int cx = static_cast<int>(x2) * 4 + VERTEX_OFFSETS[dir][X] * 8, cy = static_cast<int>(y2) * 4 + VERTEX_OFFSETS[dir][Y] * 8;
        const int cz = static_cast<int>(z8 + (horizontal ? plane : 0));
        const auto vertex = [&](uint a, uint b) {
            const int ia = static_cast<int>(a), ib = static_cast<int>(b);
            // x, y in 1/8 of a block here, half blocks in the vertex
            const uint vx = static_cast<uint>(cx + MERGE_VECTOR_W[dir][X] * ia + MERGE_VECTOR_H[dir][X] * ib) / 4;
            const uint vy = static_cast<uint>(cy + MERGE_VECTOR_W[dir][Y] * ia + MERGE_VECTOR_H[dir][Y] * ib) / 4;
            const uint vz = static_cast<uint>(cz + MERGE_VECTOR_W[dir][Z] * ia + MERGE_VECTOR_H[dir][Z] * ib);
            // the depth at (a, b): the corners' (Up's order: along W a, along H b) bilinearly, rounded
            const auto between = [&](uint c0, uint c1, uint c2, uint c3) { return (c0 * (8 - a) * (8 - b) + c1 * a * (8 - b) + c2 * a * b + c3 * (8 - a) * b + 32) / 64; };
            const uint depth = between(depths & 63, depths >> 6 & 63, depths >> 12 & 63, depths >> 18 & 63);
            // the light's two fields each (4 bits apart in a corner's 8)
            const uint sky = between(lights & 15, lights >> 8 & 15, lights >> 16 & 15, lights >> 24 & 15);
            const uint block = between(lights >> 4 & 15, lights >> 12 & 15, lights >> 20 & 15, lights >> 28 & 15);
            return encode_pos_bits(vx, vy, vz) | encode_tex_bits(tex) | encode_light_bits(sky | block << 4) | encode_value<uint64, TEX_U_SHIFT>(a) |
                   encode_value<uint64, TEX_V_SHIFT>(b) | encode_depth_bits(depth);
        };
        emit_triangles(out, vertex(a0, b0), vertex(a1, b0), vertex(a1, b1), vertex(a0, b1));
    }

   private:
    constexpr static uint POS_Y_SHIFT = 7, POS_Z_SHIFT = 14, LIGHT_SHIFT = 23, TEX_U_SHIFT = 32, TEX_V_SHIFT = 41, DEPTH_SHIFT = 50, TEX_SHIFT = 57;
    // texture coordinates are in 1/8 of a block
    constexpr static uint64 MERGE_BIT_W = 1ull << TEX_U_SHIFT;
    constexpr static uint64 MERGE_BIT_H = 1ull << TEX_V_SHIFT;

    template <Direction DIR>
    inline_always static uint64 encode_base_bits(uint vx_x, uint vx_y, uint vx_z, uint level, uint bottom, uint tex_id) {
        // x, y in half blocks
        const int x = (vx_x + quad_encoding::VERTEX_OFFSETS[DIR][X]) * 2;
        const int y = (vx_y + quad_encoding::VERTEX_OFFSETS[DIR][Y]) * 2;
        // the top face at the level, side faces from their bottom (0 for the bottom face)
        const int z = vx_z * 8 + (quad_encoding::VERTEX_OFFSETS[DIR][Z] != 0 ? level : bottom);
        return encode_pos_bits(x, y, z) | encode_tex_bits(tex_id);
    }

    inline_always static uint64 encode_pos_bits(uint x, uint y, uint z) {
        return encode_value<uint64, 0>(x) | encode_value<uint64, POS_Y_SHIFT>(y) | encode_value<uint64, POS_Z_SHIFT>(z);
    }

    inline_always static uint64 encode_tex_bits(uint tex_id) {
        return encode_value<uint64, TEX_SHIFT>(tex_id);
    }

    inline_always static uint64 encode_light_bits(uint light) {
        return encode_value<uint64, LIGHT_SHIFT>(light);
    }

    // a vertex's depth (6 bits of it)
    inline_always static uint64 encode_depth_bits(uint depth) {
        return encode_value<uint64, DEPTH_SHIFT>(depth & 63);
    }

    // a step along the face's W or H edge (MERGE_VECTOR_W, _H): a block along x, y (2 half blocks), `level` along z
    inline_always constexpr static uint64 pos_step(const int v[3], uint level) {
        return encode_value<uint64, 0>(v[0] * 2) + encode_value<uint64, POS_Y_SHIFT>(v[1] * 2) + encode_value<uint64, POS_Z_SHIFT>(v[Z] * level);
    }

    template <Direction DIR>
    inline_always constexpr static uint64 pos_offset_w(uint level) {
        return pos_step(quad_encoding::MERGE_VECTOR_W[DIR], level);
    }

    template <Direction DIR>
    inline_always constexpr static uint64 pos_offset_h(uint level) {
        return pos_step(quad_encoding::MERGE_VECTOR_H[DIR], level);
    }
};

// The plants' vertices (x_quads.vert), 2 uint32: the position x, y, z in 7 bits each from bit 0, a block more along the
// quad's edges in bits 21, 22 (texture coordinates), the texture in bits 23..30, which diagonal in bit 31 (its shading
// by direction); then the light of the plant's cell (its block value's LIGHT_BITS, the same for the 4 vertices).
class x_quads_encoder {
   public:
    template <Direction DIR>
    inline_always static void encode_quad(uint64* __restrict& out, uint x, uint y, uint z, uint tex, uint block_data) {
        uint v0, v1, v2, v3;
        encode_x_quad<DIR>(v0, v1, v2, v3, x, y, z, tex);
        const uint64 light = static_cast<uint64>(block_data & LIGHT_BITS) << 32;
        emit_triangles(out, v0 | light, v1 | light, v2 | light, v3 | light);
    }

    template <Direction DIR>
    inline_always static void encode_x_quad(uint& v0, uint& v1, uint& v2, uint& v3, uint vx_x, uint vx_y, uint vx_z, uint tex_id) {
        const uint base_bits = encode_base_bits<DIR>(vx_x, vx_y, vx_z, tex_id) | (DIR == Direction::Diagonal1 ? DIAGONAL_BIT : 0u);
        v0 = base_bits;
        v1 = base_bits + POS_OFFSET_W<DIR> | MERGE_BIT_W;
        v2 = base_bits + POS_OFFSET_W<DIR> + POS_OFFSET_H<DIR> | MERGE_BIT_W | MERGE_BIT_H;
        v3 = base_bits + POS_OFFSET_H<DIR> | MERGE_BIT_H;
    }

   private:
    constexpr static uint POS_Y_SHIFT = 7, POS_Z_SHIFT = 14, TEX_SHIFT = 23;
    constexpr static uint MERGE_BIT_W = 1u << 21;
    constexpr static uint MERGE_BIT_H = 1u << 22;
    constexpr static uint DIAGONAL_BIT = 1u << 31;

    constexpr static uint pos_step(const int v[3]) {
        return encode_value<uint, 0>(v[0]) + encode_value<uint, POS_Y_SHIFT>(v[1]) + encode_value<uint, POS_Z_SHIFT>(v[2]);
    }

    template <Direction DIR>
    inline constexpr static uint POS_OFFSET_W = pos_step(quad_encoding::MERGE_VECTOR_W[DIR]);

    template <Direction DIR>
    inline constexpr static uint POS_OFFSET_H = pos_step(quad_encoding::MERGE_VECTOR_H[DIR]);

    inline_always static uint encode_pos_bits(uint x, uint y, uint z) {
        return encode_value<uint, 0>(x) | encode_value<uint, POS_Y_SHIFT>(y) | encode_value<uint, POS_Z_SHIFT>(z);
    }

    inline_always static uint encode_tex_bits(uint tex_id) {
        return encode_value<uint, TEX_SHIFT>(tex_id);
    }

    template <Direction DIR>
    inline_always static uint encode_base_bits(uint vx_x, uint vx_y, uint vx_z, uint tex_id) {
        const int x = vx_x + quad_encoding::VERTEX_OFFSETS[DIR][X];
        const int y = vx_y + quad_encoding::VERTEX_OFFSETS[DIR][Y];
        const int z = vx_z + quad_encoding::VERTEX_OFFSETS[DIR][Z];
        return encode_pos_bits(x, y, z) | encode_tex_bits(tex_id);
    }
};
