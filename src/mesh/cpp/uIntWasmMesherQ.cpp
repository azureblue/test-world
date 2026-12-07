#include "quad_encode.hpp"
#include "row_faces.hpp"
#include "specials.hpp"

extern "C"
    __attribute__((export_name("block_table"))) block_table_t*
    get_block_table() {
    return &block_table;
}

extern "C"
    __attribute__((export_name("max_block_id"))) uint
    get_max_block_id() {
    return MAX_BLOCK_ID;
}

// The fast mesher: a quad per visible face (row_faces.hpp: the faces found 32 blocks at a time), each encoded as a
// block-by-block loop would.

// whole cell faces of shaped blocks and of cubes near them: drawn where they are (no merging here)
constexpr auto no_whole_faces = [](Direction, uint, const vertex_shading*) { return false; };

// a cube's face in direction DIR, if it's to be drawn (has(faces, x)): h, x, y the block in the input
template <Direction DIR>
inline_always static void cube_face(uint64* __restrict& out, const array_3d<CHUNK_SIZE_E>& data, uint64 faces, uint h, uint x, uint y, const uint* textures) {
    if (has(faces, x))
        quad_encoder::encode_face_q<DIR>(out, data, x, y, h, textures[DIR]);
}

// A cube's visible faces (f's at x). Faces with cutout textures (leaves with holes) to their own output, drawn alpha
// tested, as in the main mesher; buried ones get the opaque textures, unless the table gives them the cutout ones too (a
// block's faces are all cutout or none).
inline_always static void encode_cube(face_buffers& buffers, const array_3d<CHUNK_SIZE_E>& data, const row_faces& f, uint h, uint x, uint y) {
    const uint block = data.get_hxy(h, x, y), block_id = decode_block_id(block);
    uint turned_textures[6];
    const uint* textures = oriented_faces(has(f.buried, x) ? block_table.opaque_faces[block_id] : block_table.faces[block_id], block, turned_textures);
    uint64* __restrict& out = block_table.cutout_textures[textures[0] & (MAX_TEXTURES - 1)] ? buffers.mesh_cutout_cur : buffers.mesh_solid_cur;
    cube_face<Direction::Up>(out, data, f.up, h, x, y, textures);
    cube_face<Direction::Down>(out, data, f.down, h, x, y, textures);
    cube_face<Direction::Front>(out, data, f.front, h, x, y, textures);
    cube_face<Direction::Left>(out, data, f.left, h, x, y, textures);
    cube_face<Direction::Back>(out, data, f.back, h, x, y, textures);
    cube_face<Direction::Right>(out, data, f.right, h, x, y, textures);
    // the faces by quarters (a shaped block near them)
    if (has(f.next_to_shaped, x))
        shaped::encode_cube_faces(out, data, h, x, y, textures, f.quarter_directions(x), [](Direction) {}, no_whole_faces);
}

// a special block (specials.hpp), each water face written out: not inlined into the loop over the blocks (most are
// cubes, the loop stays small)
__attribute__((noinline)) static void special(face_buffers& buffers, const array_3d<CHUNK_SIZE_E>& data, uint h, uint x, uint y) {
    encode_special(buffers, data, h, x, y, data.get_hxy(h, x, y), [](Direction) {}, no_whole_faces, [&](auto tag, uint level, uint bottom) {
        constexpr Direction DIR = decltype(tag)::value;
        water_encoder::encode_face_q<DIR>(buffers.mesh_water_cur, x - 1, y - 1, h - 1, level, bottom, block_table.water_texture,
                                          DIR == Direction::Up ? water_top_lights(data, h, x, y) : water_lights_flat(water_light(data.get_hxy(h, x, y))),
                                          DIR == Direction::Up ? water_top_depths(h, x, y) : 0);
    });
}

extern "C"
    __attribute__((export_name("create_mesh")))
    uint
    create_mesh(uint* __restrict in_chunk_data_ptr, uint64* __restrict out_data_ptr, const uint8* __restrict light_ptr) {
    // the cells' light (null: full sky light everywhere, no block light)
    if (light_ptr != nullptr)
        apply_light(in_chunk_data_ptr, light_ptr);
    // after the light: the water's depth (zeros without water)
    water_depth_data = light_ptr != nullptr ? light_ptr + CHUNK_SIZE_E * CHUNK_SIZE_E * CHUNK_SIZE_E : nullptr;
    face_buffers buffers(out_data_ptr);
    array_3d<CHUNK_SIZE_E> data(in_chunk_data_ptr);
    row_masks::compute(in_chunk_data_ptr);

    for (uint h = 1; h < CHUNK_SIZE + 1; h++) {
        for (uint y = 1; y < CHUNK_SIZE + 1; y++) {
            const row_faces f = faces_of_row(h, y);
            // the blocks with something to draw, x up: the lowest bit left each time
            for (uint64 todo = f.blocks_to_visit(); todo != 0; todo &= todo - 1) {
                const uint x = static_cast<uint>(__builtin_ctzll(todo));
                if (has(f.specials, x)) {
                    special(buffers, data, h, x, y);
                    continue;
                }
                encode_cube(buffers, data, f, h, x, y);
            }
        }
    }

    return complete_buffers(buffers);
}
