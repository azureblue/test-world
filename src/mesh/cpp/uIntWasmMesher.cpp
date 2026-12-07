#include "quad_encode.hpp"
#include "row_faces.hpp"
#include "specials.hpp"

// A face in a layer, 32 bits: bits 0..7 the AO shadows (2 bits per vertex) or the water's level and bottom, 8..19 the
// texture + 1 (0 is no face, so a face with texture 0 and no shadows is one), then the merge counters: 20..25 the
// width, 26..31 the height (1..32 each). Its vertices' light (12 bits each, layer_vertex_light) is at the same place in
// the light layers, 64 bits: written with every face and read only where there is one, so the scans over empty layers
// don't touch it and it's never cleared. Faces merge when both match.
constexpr uint LAYER_TEXTURE_SHIFT = 8;
constexpr uint LAYER_WIDTH_SHIFT = 20;
constexpr uint LAYER_HEIGHT_SHIFT = 26;
// what merged faces share (besides the light)
constexpr uint LAYER_FACE_BITS = (1u << LAYER_WIDTH_SHIFT) - 1;
// the face and its width: a row merged along x, to merge with the row's run above if both match
constexpr uint LAYER_FACE_WIDTH_BITS = (1u << LAYER_HEIGHT_SHIFT) - 1;

// the face layers: the current height's up and down faces (planes 0, 5), the side faces of the current height and the
// one below (planes 1..4 and 7..10, by turns), whose runs merge upwards; and their faces' light
static uint layers_data[CHUNK_SIZE * CHUNK_SIZE * 12];
static uint64 lights_data[CHUNK_SIZE * CHUNK_SIZE * 12];
typedef array_3d<CHUNK_SIZE, uint64> light_layers;
// per layer, its rows with a face (bit = row): the merges scan only them, and clearing a layer zeroes only them (the
// rows of no bit are 0; kept from one mesh to the next, the layers are cleared at the start)
static uint layer_rows[12];

// zeroes the layer's rows with a face
static inline void clear_layer(array_3d<CHUNK_SIZE>& layers, uint plane) {
    for (uint rows = layer_rows[plane]; rows != 0; rows &= rows - 1) {
        uint* row = layers.data + layers.row_idx(plane, __builtin_ctz(rows));
        for (uint i = 0; i < CHUNK_SIZE; i++)
            row[i] = 0;
    }
    layer_rows[plane] = 0;
}

static inline uint layer_face(uint texture, uint data) {
    return (texture + 1) << LAYER_TEXTURE_SHIFT | data;
}

static inline uint layer_face_texture(uint face) {
    return (face >> LAYER_TEXTURE_SHIFT & 0xfff) - 1;
}

// whether a side face merges with the one above it (the same face): a water face only spanning its cell (the water full
// from its bottom): two that don't, one over the other, are two strips, not one face as high as both
static inline bool merges_up(uint face) {
    return layer_face_texture(face) != block_table.water_texture || (face & 0xff) == water_face_data(BLOCK_HEIGHT_FULL, 0);
}

static inline uint layer_width(uint face) {
    return face >> LAYER_WIDTH_SHIFT & 0x3f;
}

static inline uint layer_height(uint face) {
    return face >> LAYER_HEIGHT_SHIFT;
}

static inline uint with_layer_height(uint face, uint height) {
    return (face & LAYER_FACE_WIDTH_BITS) | height << LAYER_HEIGHT_SHIFT;
}

// a vertex's light (corner_light) in 12 bits: the sums of the sky darkness in bits 0..5, of the block light in 6..11
// (whole: halved sums lost half-steps, and a flat stretch in a gradient shows as a band)
static inline uint64 layer_vertex_light(uint light) {
    return (light >> SKY_DARKNESS_SHIFT & 0x3f) | (light >> BLOCK_LIGHT_SHIFT & 0x3f) << 6;
}

// a face's data (the AO shadows, or the water's level and bottom) and its vertices' light
struct face_shading_t {
    uint data;
    uint64 light;
};

template <Direction DIR>
static inline face_shading_t face_shading(const array_3d<CHUNK_SIZE_E>& data, uint h, uint x, uint y) {
    const ao_shadows::vertex_data v = face_ao<DIR>(data, h, x, y);
    return {v.v0 | v.v1 << 2 | v.v2 << 4 | v.v3 << 6,
            layer_vertex_light(v.l0) | layer_vertex_light(v.l1) << 12 | layer_vertex_light(v.l2) << 24 | layer_vertex_light(v.l3) << 36};
}

// A face's place in its layer: its block's x, y (in the chunk) turned so a layer's row runs along the face's W edge (the
// merges go along rows, then across them), and back
struct layer_xy {
    uint x, y;
};
template <Direction DIR>
inline_always constexpr static layer_xy to_layer(uint x, uint y) {
    constexpr uint last = CHUNK_SIZE - 1;
    if constexpr (DIR == Direction::Up || DIR == Direction::Front)
        return {x, y};
    else if constexpr (DIR == Direction::Down)
        return {x, last - y};
    else if constexpr (DIR == Direction::Left)
        return {last - y, x};
    else if constexpr (DIR == Direction::Back)
        return {last - x, last - y};
    else
        return {y, last - x};
}
template <Direction DIR>
inline_always constexpr static layer_xy from_layer(uint lx, uint ly) {
    constexpr uint last = CHUNK_SIZE - 1;
    if constexpr (DIR == Direction::Up || DIR == Direction::Front)
        return {lx, ly};
    else if constexpr (DIR == Direction::Down)
        return {lx, last - ly};
    else if constexpr (DIR == Direction::Left)
        return {ly, last - lx};
    else if constexpr (DIR == Direction::Back)
        return {last - lx, last - ly};
    else
        return {last - ly, lx};
}

// a face's layer: the up and down faces' (planes 0, 5), a side face's of the current height (side_offset: 0 or 6, by
// turns with the height below)
template <Direction DIR>
inline_always constexpr static uint layer_plane(uint side_offset) {
    if constexpr (DIR == Direction::Up || DIR == Direction::Down)
        return DIR;
    else
        return side_offset + DIR;
}

// a face into the layers: its plane, its place in it (the block's x, y in the chunk: to_layer)
template <Direction DIR>
inline_always static void set_face(array_3d<CHUNK_SIZE>& layers, light_layers& lights, uint side_offset, uint x, uint y, uint texture, face_shading_t shading) {
    const uint plane = layer_plane<DIR>(side_offset);
    const layer_xy at = to_layer<DIR>(x, y);
    layers.set_hxy(plane, at.x, at.y, layer_face(texture, shading.data));
    lights.set_hxy(plane, at.x, at.y, shading.light);
    layer_rows[plane] |= 1u << at.y;
}

// Solid faces are sorted front-to-back per direction, so early depth test rejects hidden faces inside a chunk.
// A face is visible only from the side its normal points to, so for faces of one direction, a larger coordinate
// along the normal is always closer to any camera that can see them. Groups go in Direction order (Up first).
// Faces are written to a scratch area together with a bucket key, then counting-sorted into the output.
namespace solid_sort {
constexpr uint BUCKETS = SORT_BUCKETS;

// a bucket per face: its key, a covered face's COVERED_BUCKETS more (after all the others)
static uint16 keys[data_size::MAX_FACES];
static uint count;

// x, y, h - block position of the face, normal is +h for Up, -h for Down, -y Front, -x Left, +y Back, +x Right
template <Direction DIR>
inline_always static uint key(uint x, uint y, uint h) {
    constexpr uint base = DIR * CHUNK_SIZE;
    if constexpr (DIR == Direction::Up)
        return base + (CHUNK_SIZE - 1 - h);
    else if constexpr (DIR == Direction::Down)
        return base + h;
    else if constexpr (DIR == Direction::Front)
        return base + y;
    else if constexpr (DIR == Direction::Left)
        return base + x;
    else if constexpr (DIR == Direction::Back)
        return base + (CHUNK_SIZE - 1 - y);
    else
        return base + (CHUNK_SIZE - 1 - x);
}

// key for a direction known at run time
static inline uint key(Direction dir, uint x, uint y, uint h) {
    switch (dir) {
        case Direction::Up: return key<Direction::Up>(x, y, h);
        case Direction::Front: return key<Direction::Front>(x, y, h);
        case Direction::Left: return key<Direction::Left>(x, y, h);
        case Direction::Back: return key<Direction::Back>(x, y, h);
        case Direction::Right: return key<Direction::Right>(x, y, h);
        default: return key<Direction::Down>(x, y, h);
    }
}

static inline uint64* scratch_base(face_buffers& buffers) {
    return buffers.mesh_cutout_x_base + data_size::MAX_CUTOUT_X_UINTS64;
}

static inline void begin(face_buffers& buffers) {
    count = 0;
    buffers.mesh_solid_cur = scratch_base(buffers);
}

template <Direction DIR>
inline_always static void encode_face(face_buffers& buffers, uint x, uint y, uint h, uint width, uint height, uint texture_id, uint shadows, uint64 light, bool covered) {
    keys[count++] = static_cast<uint16>(key<DIR>(x, y, h) + (covered ? COVERED_BUCKETS : 0));
    quad_encoder::encode_face<DIR>(buffers.mesh_solid_cur, x, y, h, width, height, texture_id, shadows, light);
}

static void finish(face_buffers& buffers) {
    uint offsets[BUCKETS + COVERED_BUCKETS];
    for (uint i = 0; i < BUCKETS + COVERED_BUCKETS; i++)
        offsets[i] = 0;
    for (uint i = 0; i < count; i++)
        offsets[keys[i]]++;
    uint sum = 0;
    for (uint i = 0; i < BUCKETS + COVERED_BUCKETS; i++) {
        if (i == BUCKETS)
            buffers.solid_covered_start = buffers.mesh_base + sum * QUAD_VERTICES;
        uint n = offsets[i];
        offsets[i] = sum;
        sum += n;
    }
    const uint64* __restrict src = scratch_base(buffers);
    uint64* __restrict dst = buffers.mesh_base;
    for (uint i = 0; i < count; i++) {
        uint64* __restrict out = dst + offsets[keys[i]]++ * QUAD_VERTICES;
        out[0] = src[0];
        out[1] = src[1];
        out[2] = src[2];
        out[3] = src[3];
        src += QUAD_VERTICES;
    }
    buffers.mesh_solid_cur = dst + count * QUAD_VERTICES;
}
}  // namespace solid_sort

// Cutout faces (leaves with holes) are sorted the same way, so the depth test rejects more of their fragments before
// the alpha tested shader runs: written in place with a bucket key each, ordered by complete_buffers as it packs them.
// Up to twice as many as solid faces (the faces between cutout blocks are drawn too).
namespace cutout_sort {
static uint16 keys[data_size::MAX_FACES * 2];
static uint count;

static inline void begin() {
    count = 0;
}

template <Direction DIR>
inline_always static void encode_face(face_buffers& buffers, uint x, uint y, uint h, uint width, uint height, uint texture_id, uint shadows, uint64 light, bool covered) {
    keys[count++] = static_cast<uint16>(solid_sort::key<DIR>(x, y, h) + (covered ? COVERED_BUCKETS : 0));
    quad_encoder::encode_face<DIR>(buffers.mesh_cutout_cur, x, y, h, width, height, texture_id, shadows, light);
}
}  // namespace cutout_sort

// a merged face to its output: water, cutout or solid; x, y, h the block position of its first corner; covered: a solid
// block in front of it (to the end of its output: not drawn far away, complete_buffers)
template <Direction DIR>
inline_always static void encode_merged(face_buffers& buffers, uint x, uint y, uint h, uint width, uint height, uint face, uint64 light, bool covered = false) {
    const uint texture_id = layer_face_texture(face);
    const uint shadows = face & 0xff;
    if (texture_id == block_table.water_texture) {
        // the light: at the corners (water_top_lights, water_lights_flat), then a top face's depths (water_top_depths)
        water_encoder::encode_face<DIR>(buffers.mesh_water_cur, x, y, h, width, height, shadows & 0b1111, shadows >> 4, texture_id, static_cast<uint>(light),
                                        static_cast<uint>(light >> 32));
    } else if (block_table.cutout_textures[texture_id & (MAX_TEXTURES - 1)]) {
        cutout_sort::encode_face<DIR>(buffers, x, y, h, width, height, texture_id, shadows, light, covered);
    } else {
        solid_sort::encode_face<DIR>(buffers, x, y, h, width, height, texture_id, shadows, light, covered);
    }
}

// a merged face from its layer (its first corner at layer_x, layer_y: from_layer) to its output
template <Direction DIR>
static inline void merge_encode_face(face_buffers& buffers, uint h, uint layer_x, uint layer_y, uint width, uint height, uint face, uint64 light) {
    const layer_xy at = from_layer<DIR>(layer_x, layer_y);
    encode_merged<DIR>(buffers, at.x, at.y, h, width, height, face, light);
}

// A whole cell face of a shaped block or of a cube near one (shaped::encode_octants) into its layer, to merge as a cube's
// face: its corners' shading in the layers' form. x, y: the block in the chunk.
template <Direction DIR>
inline_always static void set_whole_face(array_3d<CHUNK_SIZE>& layers, light_layers& lights, uint side_offset, uint x, uint y, uint texture, const vertex_shading s[4]) {
    const face_shading_t shading = {s[0].ao | s[1].ao << 2 | s[2].ao << 4 | s[3].ao << 6, layer_vertex_light(s[0].light) | layer_vertex_light(s[1].light) << 12 |
                                                                                           layer_vertex_light(s[2].light) << 24 | layer_vertex_light(s[3].light) << 36};
    set_face<DIR>(layers, lights, side_offset, x, y, texture, shading);
}

// A cube's face in direction DIR (if it's to be drawn: has(faces, x)) into its layer, with its AO and light. One with a
// solid block in front (a cutout one: leaves over the ground) is drawn alone: its AO is by the cells around that block,
// not continuous with its neighbours' (theirs open in front), and merged with one of the same AO it would stretch the
// neighbour's shadow over both.
template <Direction DIR>
inline_always static void layer_cube_face(face_buffers& buffers, array_3d<CHUNK_SIZE>& layers, light_layers& lights, const array_3d<CHUNK_SIZE_E>& data, uint64 faces,
                                          uint side_offset, uint h, uint x, uint y, const uint* textures) {
    if (!has(faces, x))
        return;
    using namespace quad_encoding;
    constexpr int step = NORMAL_POSITIVE[DIR] ? 1 : -1, n = NORMAL_AXIS[DIR];
    const uint front = data.get_hxy(h + (n == Z) * step, x + (n == X) * step, y + (n == Y) * step);
    const face_shading_t shading = face_shading<DIR>(data, h, x, y);
    if (is_solid(front))
        encode_merged<DIR>(buffers, x - 1, y - 1, h - 1, 1, 1, layer_face(textures[DIR], shading.data), shading.light, true);
    else
        set_face<DIR>(layers, lights, side_offset, x - 1, y - 1, textures[DIR], shading);
}

template <Direction DIR>
void merge_side_faces(face_buffers& buffer, array_3d<CHUNK_SIZE>& layers, const light_layers& lights, uint& current_layer_offset, uint& top_layer_offset, uint real_h) {
    uint layer_start_current = layers.plane_idx(DIR + current_layer_offset);
    uint layer_start_top = layers.plane_idx(DIR + top_layer_offset);

    for (uint rows = layer_rows[DIR + current_layer_offset]; rows != 0; rows &= rows - 1) {
        uint row_start = layer_start_current + __builtin_ctz(rows) * CHUNK_SIZE;
        uint row_end = row_start + CHUNK_SIZE;
        for (uint i = row_start; i < row_end;) {
            uint j = i + 1;
            uint data_i = layers.get_idx(i);
            if (data_i == 0) {
                i++;
                continue;
            }
            const uint64 light_i = lights.get_idx(i);
            while (j < row_end) {
                if (data_i != layers.get_idx(j) || light_i != lights.get_idx(j))
                    break;
                j += 1;
            }
            layers.set_idx(i, data_i | 1u << LAYER_HEIGHT_SHIFT | (j - i) << LAYER_WIDTH_SHIFT);
            i = j;
        }
    }
    // the runs of the layer below (top: merged upwards so far) grow by this height's or end; a row's runs end in it,
    // and the rows with none are 0
    for (uint rows = layer_rows[DIR + top_layer_offset]; rows != 0; rows &= rows - 1) {
        uint row_start = __builtin_ctz(rows) * CHUNK_SIZE;
        for (uint i = row_start; i < row_start + CHUNK_SIZE;) {
            uint top = layers.get_idx((layer_start_top + i));
            if (top == 0) {
                i++;
                continue;
            }
            uint top_w = layer_width(top);
            uint top_h = layer_height(top);
            uint cur = layers.get_idx((layer_start_current + i));
            const uint64 top_light = lights.get_idx(layer_start_top + i);
            if ((top & LAYER_FACE_WIDTH_BITS) == (cur & LAYER_FACE_WIDTH_BITS) && top_h < CHUNK_SIZE && top_light == lights.get_idx(layer_start_current + i) &&
                merges_up(top)) {
                layers.set_idx((layer_start_current + i), with_layer_height(cur, top_h + 1));
            } else {
                uint x = i & 31;
                uint y = i >> 5;
                merge_encode_face<DIR>(buffer, real_h - top_h, x, y, top_w, top_h, top & LAYER_FACE_BITS, top_light);
            }
            i += top_w;
        }
    }
}

template <Direction DIR>
void merge_top_down_faces(face_buffers& buffer, array_3d<CHUNK_SIZE>& layers, const light_layers& lights, uint real_h) {
    // the current row and the one before, copied from the layer: the runs merged along x, then upwards (y); a run's
    // light is its first face's in the layer
    // (only rows with a face are copied: a row's half holds its runs only while the next row has top_any)
    uint t_c[CHUNK_SIZE * 2];

    const uint rows = layer_rows[DIR];
    // the row before has faces (its runs in t_c)
    bool top_any = false;
    for (uint y = 0; y < CHUNK_SIZE; y++) {
        const bool cur_any = rows >> y & 1;
        if (!cur_any && !top_any)
            continue;
        uint current_row_idx = (y & 1) * CHUNK_SIZE;
        uint top_row_idx = (CHUNK_SIZE - current_row_idx);
        uint row_idx = layers.row_idx(DIR, y);
        for (uint i = 0; i < CHUNK_SIZE; i++) {
            t_c[(current_row_idx + i)] = cur_any ? layers.get_idx(row_idx + i) : 0;
        }
        for (uint i = 0; cur_any && i < CHUNK_SIZE;) {
            uint idx_i = (current_row_idx + i);
            if (t_c[idx_i] == 0) {
                i += 1;
                continue;
            }
            const uint64 light_i = lights.get_idx(row_idx + i);
            uint j = i + 1;
            for (; j < CHUNK_SIZE; j++) {
                uint idx_j = (current_row_idx + j);
                if (t_c[idx_i] != t_c[idx_j] || light_i != lights.get_idx(row_idx + j)) {
                    break;
                }
            }
            t_c[idx_i] |= 1u << LAYER_HEIGHT_SHIFT | (j - i) << LAYER_WIDTH_SHIFT;
            i = j;
        }
        for (uint i = 0; top_any && i < CHUNK_SIZE;) {
            uint idx_i = (current_row_idx + i);
            uint idx_top = (top_row_idx + i);
            uint top = t_c[idx_top];
            if (top == 0) {
                i++;
                continue;
            }
            uint top_w = layer_width(top);
            uint top_h = layer_height(top);
            uint cur = t_c[idx_i];
            const uint64 top_light = lights.get_idx(row_idx - CHUNK_SIZE + i);
            if ((top & LAYER_FACE_WIDTH_BITS) == (cur & LAYER_FACE_WIDTH_BITS) && top_light == lights.get_idx(row_idx + i)) {
                t_c[idx_i] = with_layer_height(cur, top_h + 1);
            } else {
                merge_encode_face<DIR>(buffer, real_h, i, y - top_h, top_w, top_h, top & LAYER_FACE_BITS, top_light);
            }
            i += top_w;
        }
        top_any = cur_any;
    }

    // the last row's runs (its half: y = 31 is odd)
    for (uint i = 0; top_any && i < CHUNK_SIZE;) {
        uint top = t_c[(CHUNK_SIZE + i)];
        if (top == 0) {
            i++;
            continue;
        }
        uint top_h = layer_height(top);
        uint top_w = layer_width(top);
        uint y = (CHUNK_SIZE - top_h);
        merge_encode_face<DIR>(buffer, real_h, i, y, top_w, top_h, top & LAYER_FACE_BITS, lights.get_idx(layers.row_idx(DIR, CHUNK_SIZE - 1) + i));
        i += top_w;
    }
}

template <Direction DIR>
void merge_side_faces_finish(face_buffers& buffer, array_3d<CHUNK_SIZE>& layers, const light_layers& lights, uint& current_layer_offset) {
    const uint layer_start_current = layers.plane_idx(DIR + current_layer_offset);

    for (uint rows = layer_rows[DIR + current_layer_offset]; rows != 0; rows &= rows - 1) {
        uint row_start = __builtin_ctz(rows) * CHUNK_SIZE;
        for (uint i = row_start; i < row_start + CHUNK_SIZE;) {
            uint top = layers.get_idx((layer_start_current + i));
            if (top == 0) {
                i++;
                continue;
            }
            uint top_w = layer_width(top);
            uint top_h = layer_height(top);
            uint x = i & 31;
            uint y = i >> 5;
            merge_encode_face<DIR>(buffer, CHUNK_SIZE - top_h, x, y, top_w, top_h, top & LAYER_FACE_BITS, lights.get_idx(layer_start_current + i));
            i += top_w;
        }
    }
}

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

extern "C"
    __attribute__((export_name("create_mesh"))) uint
    create_mesh(uint* __restrict in_chunk_data_ptr, uint64* __restrict out_data_ptr, const uint8* __restrict light_ptr) {
    // the cells' light (null: full sky light everywhere, no block light)
    if (light_ptr != nullptr)
        apply_light(in_chunk_data_ptr, light_ptr);
    // after the light: the water's depth (zeros without water)
    water_depth_data = light_ptr != nullptr ? light_ptr + CHUNK_SIZE_E * CHUNK_SIZE_E * CHUNK_SIZE_E : nullptr;
    face_buffers buffers(out_data_ptr);
    row_masks::compute(in_chunk_data_ptr);
    solid_sort::begin(buffers);
    cutout_sort::begin();

    array_3d<CHUNK_SIZE_E> data(in_chunk_data_ptr);
    array_3d<CHUNK_SIZE> layers(layers_data);
    light_layers lights(lights_data);
    for (uint plane = 0; plane < 12; plane++)
        clear_layer(layers, plane);

    uint current_layer_offset = 0;
    uint top_layer_offset = 0;

    for (uint h = 1; h < CHUNK_SIZE + 1; h++) {
        uint real_h = h - 1;
        current_layer_offset = (real_h & 1) * 6;
        top_layer_offset = 6 - current_layer_offset;
        clear_layer(layers, Direction::Up);
        clear_layer(layers, Direction::Down);
        for (uint dir = Direction::Front; dir <= Direction::Right; dir++)
            clear_layer(layers, current_layer_offset + dir);

        for (uint y = 1; y < CHUNK_SIZE + 1; y++) {
            const row_faces f = faces_of_row(h, y);
            const uint real_y = y - 1;
            // the blocks with something to draw, x up: the lowest bit left each time
            for (uint64 todo = f.blocks_to_visit(); todo != 0; todo &= todo - 1) {
                const uint x = static_cast<uint>(__builtin_ctzll(todo));
                const uint real_x = x - 1;
                const uint block_data = data.get_hxy(h, x, y);
                // a solid face drawn by the shaped blocks' code: its sort key
                const auto sort_key = [&](Direction dir) {
                    solid_sort::keys[solid_sort::count++] = static_cast<uint16>(solid_sort::key(dir, real_x, real_y, real_h));
                };
                // a whole cell face from it: into the layers (its shading as a whole face, the same form as a cube's)
                const auto whole_face = [&](Direction dir, uint texture, const vertex_shading* shading) {
                    switch (dir) {
                        case Direction::Up: set_whole_face<Direction::Up>(layers, lights, current_layer_offset, real_x, real_y, texture, shading); break;
                        case Direction::Down: set_whole_face<Direction::Down>(layers, lights, current_layer_offset, real_x, real_y, texture, shading); break;
                        case Direction::Front: set_whole_face<Direction::Front>(layers, lights, current_layer_offset, real_x, real_y, texture, shading); break;
                        case Direction::Left: set_whole_face<Direction::Left>(layers, lights, current_layer_offset, real_x, real_y, texture, shading); break;
                        case Direction::Back: set_whole_face<Direction::Back>(layers, lights, current_layer_offset, real_x, real_y, texture, shading); break;
                        default: set_whole_face<Direction::Right>(layers, lights, current_layer_offset, real_x, real_y, texture, shading); break;
                    }
                    return true;
                };

                if (has(f.specials, x)) {
                    // no AO on water, the low byte of the face data holds the water level and the side face bottom
                    encode_special(buffers, data, h, x, y, block_data, sort_key, whole_face, [&](auto tag, uint level, uint bottom) {
                        constexpr Direction DIR = decltype(tag)::value;
                        // its light at its corners (a top face's smooth), a top face's depths (faces that merge: the same)
                        const uint corners = DIR == Direction::Up ? water_top_lights(data, h, x, y) : water_lights_flat(water_light(block_data));
                        const uint64 light = corners | static_cast<uint64>(DIR == Direction::Up ? water_top_depths(h, x, y) : 0) << 32;
                        set_face<DIR>(layers, lights, current_layer_offset, real_x, real_y, block_table.water_texture, {water_face_data(level, bottom), light});
                    });
                    continue;
                }

                const uint block_id = decode_block_id(block_data);
                uint turned_textures[6];
                const uint* block_textures =
                    oriented_faces(has(f.buried, x) ? block_table.opaque_faces[block_id] : block_table.faces[block_id], block_data, turned_textures);
                layer_cube_face<Direction::Up>(buffers, layers, lights, data, f.up, current_layer_offset, h, x, y, block_textures);
                layer_cube_face<Direction::Down>(buffers, layers, lights, data, f.down, current_layer_offset, h, x, y, block_textures);
                layer_cube_face<Direction::Front>(buffers, layers, lights, data, f.front, current_layer_offset, h, x, y, block_textures);
                layer_cube_face<Direction::Left>(buffers, layers, lights, data, f.left, current_layer_offset, h, x, y, block_textures);
                layer_cube_face<Direction::Back>(buffers, layers, lights, data, f.back, current_layer_offset, h, x, y, block_textures);
                layer_cube_face<Direction::Right>(buffers, layers, lights, data, f.right, current_layer_offset, h, x, y, block_textures);
                // the faces by quarters (a shaped block near them): a cutout cube's into the cutout output, sorted the same way
                if (has(f.next_to_shaped, x)) {
                    if (block_table.cutout_textures[block_textures[0] & (MAX_TEXTURES - 1)])
                        shaped::encode_cube_faces(
                            buffers.mesh_cutout_cur, data, h, x, y, block_textures, f.quarter_directions(x),
                            [&](Direction dir) { cutout_sort::keys[cutout_sort::count++] = static_cast<uint16>(solid_sort::key(dir, real_x, real_y, real_h)); }, whole_face);
                    else
                        shaped::encode_cube_faces(buffers.mesh_solid_cur, data, h, x, y, block_textures, f.quarter_directions(x), sort_key, whole_face);
                }
            }
        }

        merge_top_down_faces<Direction::Up>(buffers, layers, lights, real_h);
        merge_top_down_faces<Direction::Down>(buffers, layers, lights, real_h);
        merge_side_faces<Direction::Front>(buffers, layers, lights, current_layer_offset, top_layer_offset, real_h);
        merge_side_faces<Direction::Left>(buffers, layers, lights, current_layer_offset, top_layer_offset, real_h);
        merge_side_faces<Direction::Back>(buffers, layers, lights, current_layer_offset, top_layer_offset, real_h);
        merge_side_faces<Direction::Right>(buffers, layers, lights, current_layer_offset, top_layer_offset, real_h);
    }

    merge_side_faces_finish<Direction::Front>(buffers, layers, lights, current_layer_offset);
    merge_side_faces_finish<Direction::Left>(buffers, layers, lights, current_layer_offset);
    merge_side_faces_finish<Direction::Back>(buffers, layers, lights, current_layer_offset);
    merge_side_faces_finish<Direction::Right>(buffers, layers, lights, current_layer_offset);

    solid_sort::finish(buffers);
    return complete_buffers(buffers, cutout_sort::keys);
}
