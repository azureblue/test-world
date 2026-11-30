#pragma once
#include "shaped.hpp"

// The blocks both meshers draw block by block, as they're few (row_faces::specials): shaped blocks, plants (x-quads),
// water (and a plant or a shaped block in water: both). They differ only in where a face goes: the main mesher sorts
// solid faces and merges water faces in its layers, the fast mesher writes each one out.

// a direction known at compile time, as a value: a face callback's argument (decltype(tag)::value)
template <Direction D>
struct direction_tag {
    static constexpr Direction value = D;
};

// The water faces of a cell with water (h, x, y in the input): in or next to a shaped block by octants into water_out
// (shaped::encode_water_cell); else each face not hidden to water_face(direction_tag, level, bottom): its level and,
// for a side face, where it starts (above 0 next to lower water; blocks.hpp's water_side_bottom).
template <typename WaterFace>
inline_always static void encode_water_faces(uint64* __restrict& water_out, const array_3d<CHUNK_SIZE_E>& data, uint h, uint x, uint y, uint block, WaterFace water_face) {
    if (shaped::water_by_octants(data, h * PLANE_SIZE_E + y * CHUNK_SIZE_E + x, block)) {
        shaped::encode_water_cell(water_out, data, h, x, y, block);
        return;
    }
    const uint above = data.get_hxy(h + 1, x, y);
    // the sides in the order of their directions: front (-y), left (-x), back (+y), right (+x)
    const uint sides[4] = {data.get_hxy(h, x, y - 1), data.get_hxy(h, x - 1, y), data.get_hxy(h, x, y + 1), data.get_hxy(h, x + 1, y)};
    const uint level = water_level(block, above, sides);
    if (!water_top_hidden(level, above))
        water_face(direction_tag<Direction::Up>{}, level, 0u);
    if (!water_bottom_hidden(data.get_hxy(h - 1, x, y)))
        water_face(direction_tag<Direction::Down>{}, level, 0u);
    const auto side = [&](auto tag, uint neighbour) __attribute__((always_inline)) {
        const uint bottom = water_side_bottom(level, neighbour);
        if (bottom < level)
            water_face(tag, level, bottom);
    };
    side(direction_tag<Direction::Front>{}, sides[0]);
    side(direction_tag<Direction::Left>{}, sides[1]);
    side(direction_tag<Direction::Back>{}, sides[2]);
    side(direction_tag<Direction::Right>{}, sides[3]);
}

// A special block (h, x, y in the input): a shaped block's faces into the solid output (on_solid_face(dir) after each:
// the main mesher's sort key; whole cell faces offered to on_whole_face first: shaped::encode_octants), a plant's two
// quads, then the water faces of what has water (encode_water_faces).
template <typename OnSolidFace, typename OnWholeFace, typename WaterFace>
inline_always static void encode_special(face_buffers& buffers, const array_3d<CHUNK_SIZE_E>& data, uint h, uint x, uint y, uint block, OnSolidFace on_solid_face,
                                         OnWholeFace on_whole_face, WaterFace water_face) {
    if (is_shaped(block)) {
        shaped::encode(buffers.mesh_solid_cur, data, h, x, y, block, on_solid_face, on_whole_face);
    } else if (is_x_quads(block)) {
        const uint(&textures)[6] = block_table.faces[decode_block_id(block)];
        x_quads_encoder::encode_quad<Direction::Diagonal0>(buffers.mesh_cutout_x_cur, x - 1, y - 1, h - 1, textures[1], block);
        x_quads_encoder::encode_quad<Direction::Diagonal1>(buffers.mesh_cutout_x_cur, x - 1, y - 1, h - 1, textures[2], block);
    }
    if (is_water(block))
        encode_water_faces(buffers.mesh_water_cur, data, h, x, y, block, water_face);
}
