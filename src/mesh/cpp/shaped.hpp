#pragma once
#include "quad_encode.hpp"

// Shaped blocks (slabs; docs/proposals/shaped-blocks.md): a cell's 8 octants (half blocks), octant ox | oy << 1 |
// oz << 2, the ones of its shape filled (shape_octants). Both meshers draw them block by block, as they're few: the
// faces of the octants by quarters of the block's face, into the solid output, and the faces of the cubes with a
// shaped block among the 3 x 3 cells in front of them the same way (encode_cube_faces: only what's open; a cutout
// cube's into the cutout output). An octant's
// face is hidden by an octant next to it, in the cell or in the neighbour (a shaped one), or by a neighbour that hides
// faces.
//
// AO and light per point (shade_face_points): a cell face's 9 points (its quarters' corners) as a whole cell face shows
// them, darker by the half-block cells a shaped block fills in front of them, so every face touching a point in a plane
// has the same shading there. A cell face is one quad where all of it is drawn and no point is darker (it shows exactly
// what its quarters would), else its quarters, not merged: faces near shaped blocks meet corner to corner or show at
// the middle of an edge what the quarters beside them have there, no seam (a T-junction).
namespace shaped {

// the cells' offsets in the input along x, y, z
constexpr uint AXIS_STEP[3] = {1, CHUNK_SIZE_E, PLANE_SIZE_E};

// the cells the shader divides a vertex's light by: the open ones, as its AO tells (cube_solid.vert)
static inline uint open_cells(uint ao) {
    return ao == 3 ? 1 : 4 - ao;
}

// Two corners' shading (a cell face's, by shade_from: one AO level each) averaged, as a whole face shows it half way
// between them: their two AO levels (the shader averages them), the light per open cell, divided by the first level's
// as the shader does: the order of the two with the light rounded the least (a whole number of the open cells)
static inline vertex_shading average(const vertex_shading corners[2]) {
    constexpr uint shifts[2] = {SKY_DARKNESS_SHIFT, BLOCK_LIGHT_SHIFT};
    vertex_shading best{};
    float best_error = 1e9f;
    for (uint first = 0; first < 2; first++) {
        const uint ao = corners[first].ao, open = open_cells(ao);
        uint light = 0;
        float error = 0;
        for (const uint shift : shifts) {
            float per_cell = 0;
            for (uint i = 0; i < 2; i++)
                per_cell += static_cast<float>(corners[i].light >> shift & 0x3f) / static_cast<float>(open_cells(corners[i].ao));
            const float exact = per_cell / 2 * static_cast<float>(open);
            const uint rounded = static_cast<uint>(exact + 0.5f);
            light |= rounded << shift;
            const float off = (static_cast<float>(rounded) - exact) / static_cast<float>(open);
            error += off < 0 ? -off : off;
        }
        if (error < best_error) {
            best_error = error;
            best = {ao, light, corners[1 - first].ao};
        }
    }
    return best;
}

// A face's axes: its normal's and the two across it (the face's plane: after the normal, in axis order), and which
// way the normal points
struct face_axes {
    uint normal, across_a, across_b;
    bool positive;
};
inline_always static face_axes axes_of(uint dir) {
    const uint normal = NORMAL_AXIS[dir];
    return {normal, (normal + 1) % 3, (normal + 2) % 3, NORMAL_POSITIVE[dir]};
}

// an octant's index (bit ox | oy << 1 | oz << 2) from its position in the cell, 0 or 1 along x, y, z
inline_always static uint octant_index(const uint pos[3]) {
    return pos[0] | pos[1] << 1 | pos[2] << 2;
}

// whether a block is a shaped one filling the octant
inline_always static bool fills_octant(uint block, uint octant) {
    return is_shaped(block) && (shape_octants(block) >> octant & 1);
}

// A point's AO and light by the 4 half-block cells in front of it (open: not in a solid block nor a shaped block's
// octant; light: an open one's), whichever face touching it asks (as ao_value and corner_light by cells, the face's own
// cell any open one): AO by the open ones (4: 0, 3: 1, 2 side by side: 2, only diagonally or fewer: 3), the light the
// open ones' (two only diagonally: their average, the point behind a wall's corner). The 4: i bit 0 the side along the
// face's first axis across it, bit 1 along its second.
static inline vertex_shading shade_from(const bool open[4], const uint light[4]) {
    const uint count = open[0] + open[1] + open[2] + open[3];
    // two open only diagonally: 0 and 3, or 1 and 2
    const bool diagonal = count == 2 && open[0] == open[3];
    const uint ao = count == 4 ? 0 : count == 3 ? 1 : count == 2 && !diagonal ? 2 : 3;
    uint sum = light[0] + light[1] + light[2] + light[3];
    if (diagonal) {
        // the average, per field (sky darkness, block light), rounded up
        constexpr uint shifts[2] = {SKY_DARKNESS_SHIFT, BLOCK_LIGHT_SHIFT};
        uint averaged = 0;
        for (const uint shift : shifts)
            averaged |= ((sum >> shift & 0x3f) + 1) / 2 << shift;
        sum = averaged;
    }
    return {ao, sum, ao};
}

// A cell face's points by half blocks (its quarters' corners: grid[ia][ib], ia, ib 0..2 along the face's axes across_a,
// across_b from the cell's corner), each shaded by point, the same for every face in the plane touching it (no seams
// between them): as a whole cell face shows it there (a face drawn by quarters near a shaped block looks the same as
// before away from it): at its corners by the half cells in front of them (shade_from: by cells there), in the middle of
// an edge the edge's two corners averaged, in the middle the two on the diagonal its two triangles share (a whole face
// is two triangles: linear along that diagonal, v1_v3: which, as encode_quad picks it, the quarters split along it too);
// where a shaped block fills one of the half cells in front of a point, by those if that's darker (a shape only adds
// shade: an octant in a corner doesn't lighten it, the half cells by it seeing less of the corner than the cell face
// does) and the shape's outline matters there: a shaped block's cell around it partly open (where all of the shape's
// half cells around it are filled, as at a slab's side flush with the cell's, it's shaded as a cube there: the whole
// face). plane: a point of the face's plane in half blocks in the input (the cell's corner, its normal axis at the
// plane). Returns whether a point between the corners is darker by half cells than the whole face shows it (else the
// whole face, one quad, shows exactly what the quarters would).
static inline bool shade_face_points(const array_3d<CHUNK_SIZE_E>& data, Direction dir, const int plane[3], vertex_shading grid[3][3], bool& v1_v3) {
    const face_axes axes = axes_of(dir);
    // The half-block cells in front of the face's points, read once: 4 x 4 across it (half[ha][hb]: from the half cell
    // before the cell's corner along each axis), one half cell deep (in front of the plane). A point at ia, ib has the 4
    // at ha ia, ia + 1 and hb ib, ib + 1. Open: not in a solid block nor a shaped block's octant; filled_shape: in a
    // shaped block's octant; open_shape: an open one in a shaped block's cell.
    bool open[4][4], filled_shape[4][4], open_shape[4][4];
    uint light[4][4];
    for (int ha = 0; ha < 4; ha++)
        for (int hb = 0; hb < 4; hb++) {
            int half[3];
            half[axes.normal] = axes.positive ? plane[axes.normal] : plane[axes.normal] - 1;
            half[axes.across_a] = plane[axes.across_a] - 1 + ha;
            half[axes.across_b] = plane[axes.across_b] - 1 + hb;
            const uint block = data.get_hxy(half[2] >> 1, half[0] >> 1, half[1] >> 1);
            const uint in_cell[3] = {static_cast<uint>(half[0] & 1), static_cast<uint>(half[1] & 1), static_cast<uint>(half[2] & 1)};
            filled_shape[ha][hb] = fills_octant(block, octant_index(in_cell));

            open[ha][hb] = !is_solid(block) && !filled_shape[ha][hb];
            light[ha][hb] = open[ha][hb] ? block & LIGHT_BITS : 0;
            open_shape[ha][hb] = open[ha][hb] && is_shaped(block);
        }
    bool shaped[3][3];
    for (int ia = 0; ia < 3; ia++)
        for (int ib = 0; ib < 3; ib++) {
            bool point_open[4];
            uint point_light[4];
            bool filled = false, partly_open = false;
            for (int i = 0; i < 4; i++) {
                const int ha = ia + (i & 1), hb = ib + (i >> 1);
                point_open[i] = open[ha][hb];
                point_light[i] = light[ha][hb];
                filled |= filled_shape[ha][hb];
                partly_open |= open_shape[ha][hb];
            }
            grid[ia][ib] = shade_from(point_open, point_light);
            // a shape's octant in front of it, and its outline there (a shaped cell partly open)
            shaped[ia][ib] = filled && partly_open;
        }
    // the face's corners in its vertex order (where in the grid), for its diagonal
    int corner_a[4], corner_b[4];
    int size[3] = {2, 2, 2};
    size[axes.normal] = 0;
    for_face_vertices(dir, plane, size, [&](uint k, const int vertex[3], const int*, const int*) {
        corner_a[k] = vertex[axes.across_a] - plane[axes.across_a];
        corner_b[k] = vertex[axes.across_b] - plane[axes.across_b];
    });
    const auto corner = [&](uint k) __attribute__((always_inline)) { return grid[corner_a[k]][corner_b[k]]; };
    v1_v3 = corner(0).ao + corner(2).ao > corner(1).ao + corner(3).ao;
    // a point between the corners: what the whole face shows there, or by its half cells next to a shape if darker;
    // darker: only where that differs from the whole face (the same shade: one quad shows it as well)
    bool darker = false;
    const auto between = [&](int ia, int ib, const vertex_shading whole) __attribute__((always_inline)) {
        const vertex_shading half = grid[ia][ib];
        const bool by_half = shaped[ia][ib] && half.ao * 2 >= whole.ao + whole.blend;
        grid[ia][ib] = by_half ? half : whole;
        darker |= by_half && (half.ao != whole.ao || half.blend != whole.blend || half.light != whole.light);
    };
    // the middles of the edges (their two ends averaged), then of the face (its diagonal's)
    vertex_shading ends[2];
    ends[0] = grid[0][0], ends[1] = grid[2][0];
    between(1, 0, average(ends));
    ends[0] = grid[0][2], ends[1] = grid[2][2];
    between(1, 2, average(ends));
    ends[0] = grid[0][0], ends[1] = grid[0][2];
    between(0, 1, average(ends));
    ends[0] = grid[2][0], ends[1] = grid[2][2];
    between(2, 1, average(ends));
    ends[0] = corner(v1_v3 ? 1 : 0), ends[1] = corner(v1_v3 ? 3 : 2);
    between(1, 1, average(ends));
    return darker;
}

// the cell's neighbour in direction dir in the input (idx: the cell's index)
inline_always static uint neighbour_index(uint idx, uint dir) {
    const uint step = AXIS_STEP[NORMAL_AXIS[dir]];
    return NORMAL_POSITIVE[dir] ? idx + step : idx - step;
}

// A cell's quarter of a face (q: bit 0 along across_a, bit 1 along across_b) in a layer of its octants (0 or 1 along the
// normal): its octant's position in the cell
inline_always static void quarter_octant(face_axes axes, uint layer, uint q, uint pos[3]) {
    pos[axes.normal] = layer;
    pos[axes.across_a] = q & 1;
    pos[axes.across_b] = q >> 1;
}

// A block's faces by octants into out, in the directions given (bit by Direction), with its faces' textures (by
// Direction); face(dir) is called after each one (the main mesher's sort key). h, x, y: the block in the input (with its
// border). A whole cell face in the cell's boundary plane (all 4 quarters, no point darker, open in front: shaded as a
// cube's face there would be) is offered to whole(dir, texture, shading[4]) first: the main mesher takes it into its
// layers, to merge with the faces beside it (a floor of top slabs); returning false, it's drawn here.
template <typename OnFace, typename OnWhole>
static inline void encode_octants(uint64* __restrict& out, const array_3d<CHUNK_SIZE_E>& data, uint h, uint x, uint y, const uint* textures, uint octants, uint directions,
                                  OnFace face, OnWhole whole) {
    const uint idx = h * PLANE_SIZE_E + y * CHUNK_SIZE_E + x;
    // the cell's corner in half blocks: in the chunk (the vertices), in the input (the shading)
    const uint chunk_corner[3] = {(x - 1) * 2, (y - 1) * 2, (h - 1) * 2};
    const int input_corner[3] = {static_cast<int>(x) * 2, static_cast<int>(y) * 2, static_cast<int>(h) * 2};
    for (uint d = 0; d < 6; d++) {
        if (!(directions >> d & 1))
            continue;
        const Direction dir = static_cast<Direction>(d);
        const face_axes axes = axes_of(d);
        // the octants' layer at the cell's face (the other one inside it)
        const uint outer = axes.positive ? 1 : 0;
        const uint neighbour = data.get_idx(neighbour_index(idx, d));
        const bool neighbour_hides = hides_face(neighbour);
        const uint neighbour_octants = is_shaped(neighbour) ? shape_octants(neighbour) : 0;
        for (uint layer = 0; layer < 2; layer++) {
            // the quarters drawn: an octant's face not hidden by what's in front of it (at the cell's face the
            // neighbour, a shaped one's octant there; inside, the cell's octant in the other layer)
            uint quarters = 0;
            for (uint q = 0; q < 4; q++) {
                uint pos[3];
                quarter_octant(axes, layer, q, pos);
                const uint octant = octant_index(pos), in_front = octant ^ (1u << axes.normal);
                const bool hidden = layer == outer ? neighbour_hides || (neighbour_octants >> in_front & 1) : (octants >> in_front & 1);
                if ((octants >> octant & 1) && !hidden)
                    quarters |= 1u << q;
            }
            if (quarters == 0)
                continue;
            // the cell face in this layer's plane: its points (shade_face_points)
            int plane[3] = {input_corner[0], input_corner[1], input_corner[2]};
            plane[axes.normal] += static_cast<int>(layer) + quad_encoding::VERTEX_OFFSETS[d][axes.normal];
            vertex_shading grid[3][3];
            bool v1_v3;
            const bool darker = shade_face_points(data, dir, plane, grid, v1_v3);
            // A quad of the cell face: at local (half blocks in the cell) of a size, its corners' shading from the grid;
            // its texture coordinates where its first corner is on the cell's face (from the face's first corner), so a
            // quarter shows its quarter of the texture.
            const auto quad_shading = [&](const uint local[3], const uint size[3], vertex_shading shading[4]) __attribute__((always_inline)) {
                const int input_pos[3] = {input_corner[0] + static_cast<int>(local[0]), input_corner[1] + static_cast<int>(local[1]),
                                          input_corner[2] + static_cast<int>(local[2])};
                const int int_size[3] = {static_cast<int>(size[0]), static_cast<int>(size[1]), static_cast<int>(size[2])};
                for_face_vertices(dir, input_pos, int_size, [&](uint k, const int vertex[3], const int*, const int*) {
                    shading[k] = grid[vertex[axes.across_a] - input_corner[axes.across_a]][vertex[axes.across_b] - input_corner[axes.across_b]];
                });
            };
            const auto emit_quad = [&](const uint local[3], const uint size[3]) __attribute__((always_inline)) {
                vertex_shading shading[4];
                quad_shading(local, size, shading);
                uint pos[3];
                int u = 0, v = 0;
                for (uint k = 0; k < 3; k++) {
                    pos[k] = chunk_corner[k] + local[k];
                    const int from_face_corner = static_cast<int>(local[k] + quad_encoding::VERTEX_OFFSETS[d][k] * size[k]) - quad_encoding::VERTEX_OFFSETS[d][k] * 2;
                    u += from_face_corner * quad_encoding::MERGE_VECTOR_W[d][k];
                    v += from_face_corner * quad_encoding::MERGE_VECTOR_H[d][k];
                }
                quad_encoder::encode_shaped_face(out, dir, pos, size, static_cast<uint>(u), static_cast<uint>(v), textures[d], shading, v1_v3 ? 1 : 0);
                face(dir);
            };
            // all of it drawn, no point darker than the whole face shows it: one quad (the same look, its edges'
            // middles what the quarters beside it have there); else its quarters
            if (quarters == 0b1111 && !darker) {
                uint local[3], size[3];
                local[axes.normal] = layer;
                size[axes.normal] = 1;
                local[axes.across_a] = local[axes.across_b] = 0;
                size[axes.across_a] = size[axes.across_b] = 2;
                if (layer == outer && !is_solid(neighbour)) {
                    vertex_shading shading[4];
                    quad_shading(local, size, shading);
                    if (whole(dir, textures[d], shading))
                        continue;
                }
                emit_quad(local, size);
                continue;
            }
            const uint quarter_size[3] = {1, 1, 1};
            for (uint q = 0; q < 4; q++) {
                if (!(quarters >> q & 1))
                    continue;
                uint local[3];
                quarter_octant(axes, layer, q, local);
                emit_quad(local, quarter_size);
            }
        }
    }
}
// a shaped block's faces (see encode_octants)
template <typename OnFace, typename OnWhole>
static inline void encode(uint64* __restrict& out, const array_3d<CHUNK_SIZE_E>& data, uint h, uint x, uint y, uint block, OnFace face, OnWhole whole) {
    encode_octants(out, data, h, x, y, block_table.faces[decode_block_id(block)], shape_octants(block), 0x3f, face, whole);
}

// A cube's faces with a shaped block among the 3 x 3 cells in front of them (row_faces::by_quarters: directions, bit by
// Direction), as a block of 8 octants: by quarters, the ones a shaped neighbour leaves open (no face reaching past
// what's seen: a wall's face half covered by a slab, its corners behind the slab would bring the light from above the
// slab; a leaves face where a slab's face is would flicker with it). textures: the cube's (by Direction).
template <typename OnFace, typename OnWhole>
static inline void encode_cube_faces(uint64* __restrict& out, const array_3d<CHUNK_SIZE_E>& data, uint h, uint x, uint y, const uint* textures, uint directions, OnFace face,
                                     OnWhole whole) {
    encode_octants(out, data, h, x, y, textures, 0xff, directions, face, whole);
}
// Water in and next to shaped blocks, on the octant grid: a cell's water fills the octants its shape doesn't, from
// each octant's bottom up to its level (a shaped block's by the components of its open octants, shape_water_levels:
// some may be dry). Its faces are the water's boundary, octant face by octant face: none against something solid (a
// solid block, a filled octant: its face is there), none against water up to the neighbour's level (above it, where
// the neighbour's water is lower, a face), a face against air. So a water face never lies on a block's face (no
// flicker), and every octant of water that air meets has its face. Inside a cell no face (a component's octants are
// level, two components don't share a face, filled octants are solid): only the cell's outer faces, by quarters,
// merged within the cell.

// whether a water cell's faces are drawn by octants (encode_water_cell): it's a waterlogged shaped block, or one is
// next to it (idx: the cell in the input)
static inline bool water_by_octants(const array_3d<CHUNK_SIZE_E>& data, uint idx, uint block) {
    return is_shaped(block) || is_shaped(data.get_idx(idx - 1)) || is_shaped(data.get_idx(idx + 1)) ||
           is_shaped(data.get_idx(idx - CHUNK_SIZE_E)) || is_shaped(data.get_idx(idx + CHUNK_SIZE_E)) ||
           is_shaped(data.get_idx(idx - PLANE_SIZE_E)) || is_shaped(data.get_idx(idx + PLANE_SIZE_E));
}

// The water of a cell by octant (1/8 of a block up from the cell's bottom; 0 none): a shaped block's by its components
// (shape_water_levels), other water its level in every octant. The input's cells around it read where they're in it
// (the edge's cells: their neighbours outside it taken as empty).
static inline void water_levels_at(const array_3d<CHUNK_SIZE_E>& data, uint h, uint x, uint y, uint levels[8]) {
    const uint block = data.get_hxy(h, x, y);
    if (!is_shaped(block)) {
        const uint level = is_water(block) ? block_height(block) : 0;
        for (uint o = 0; o < 8; o++)
            levels[o] = level;
        return;
    }
    // unsigned: -1 is out of the input too
    const auto at = [&](uint ah, uint ax, uint ay) {
        return ah < CHUNK_SIZE_E && ax < CHUNK_SIZE_E && ay < CHUNK_SIZE_E ? data.get_hxy(ah, ax, ay) : BLOCK_EMPTY;
    };
    const uint sides[4] = {at(h, x, y - 1), at(h, x - 1, y), at(h, x, y + 1), at(h, x + 1, y)};
    shape_water_levels(block, at(h + 1, x, y), sides, levels);
}

// What's in an octant of a cell for the water beside it: solid (a solid block, a filled octant), or water up to `top`
// (1/8 of a block in the cell; at most the octant's bottom: none, air)
struct octant_content {
    bool solid;
    uint top;
};

// A cell for the water beside it: its block and its water's level by octant (water_levels_at), worked out once for all
// the octants asked about. h, x, y: the cell in the input.
struct cell_water {
    uint block;
    uint levels[8];

    cell_water(const array_3d<CHUNK_SIZE_E>& data, uint h, uint x, uint y) : block(data.get_hxy(h, x, y)), levels{} {
        if (!is_solid(block) && is_water(block))
            water_levels_at(data, h, x, y, levels);
    }

    octant_content content(uint octant) const {
        if (is_solid(block) || fills_octant(block, octant))
            return {true, 0};
        if (!is_water(block))
            return {false, 0};
        const uint bottom = (octant >> 2) * 4;
        return {false, levels[octant] < bottom + 4 ? levels[octant] : bottom + 4};
    }
};

// The quarters of a top or bottom face (mask, bit ox | oy << 1) as rectangles: the whole face, rows (along x), single
// quarters; a0..a1 along the face's W (x), b0..b1 along its H (y up for Up, down for Down), 1/8 of a block.
static inline void encode_water_quarters(uint64* __restrict& out, Direction dir, uint x2, uint y2, uint z8, uint mask, uint plane, uint tex, uint light, uint depths) {
    // a quarter's row oy along H: from the face's first corner (Down's at the high y)
    const auto b_of = [&](uint oy) { return dir == Direction::Up ? oy * 4 : (1 - oy) * 4; };
    if (mask == 0xf) {
        water_encoder::encode_part(out, dir, x2, y2, z8, 0, 8, 0, 8, plane, tex, light, depths);
        return;
    }
    for (uint oy = 0; oy < 2; oy++) {
        const uint row = mask >> (oy * 2) & 3;
        if (row == 3)
            water_encoder::encode_part(out, dir, x2, y2, z8, 0, 8, b_of(oy), b_of(oy) + 4, plane, tex, light, depths);
        else if (row != 0)
            water_encoder::encode_part(out, dir, x2, y2, z8, (row >> 1) * 4, (row >> 1) * 4 + 4, b_of(oy), b_of(oy) + 4, plane, tex, light, depths);
    }
}

// A water cell's faces by octants (see above): h, x, y the cell in the input.
static inline void encode_water_cell(uint64* __restrict& out, const array_3d<CHUNK_SIZE_E>& data, uint h, uint x, uint y, uint block) {
    using namespace quad_encoding;
    const uint own = is_shaped(block) ? shape_octants(block) : 0;
    // the light at the corners: the cell's at all (water_lights_flat), a top face's smooth (water_top_lights)
    const uint tex = block_table.water_texture, light = water_lights_flat(water_light(block));
    const uint x2 = (x - 1) * 2, y2 = (y - 1) * 2, z8 = (h - 1) * 8;
    uint levels[8];
    water_levels_at(data, h, x, y, levels);
    // this cell's water in an octant: from its bottom (z0) to z1; none: z1 <= z0
    const auto top_of = [&](uint octant) {
        if (own >> octant & 1)
            return 0u;
        const uint bottom = (octant >> 2) * 4;
        return levels[octant] < bottom + 4 ? levels[octant] : bottom + 4;
    };
    const auto has_water = [&](uint octant) { return top_of(octant) > (octant >> 2) * 4; };

    // top and bottom faces by column (ox, oy): the top of its highest water octant where air is above it (inside the
    // octant below its top, or the octant above), at its height (tops_at: 0 none), the bottom of its lowest one where
    // air is below
    const cell_water above(data, h + 1, x, y), below(data, h - 1, x, y);
    uint tops_at[4] = {0, 0, 0, 0}, bottoms = 0;
    for (uint q = 0; q < 4; q++) {
        const uint upper = q | 4, highest = has_water(upper) ? upper : has_water(q) ? q : 8;
        if (highest != 8) {
            const uint z1 = top_of(highest), octant_top = (highest >> 2) * 4 + 4;
            bool open = z1 < octant_top;
            if (!open) {
                // at the octant's top: the octant above, this cell's upper one or the cell above's lower one
                const octant_content over = highest == q ? octant_content{(own >> upper & 1) != 0, top_of(upper)} : above.content(q);
                open = !over.solid && over.top <= (highest == q ? 4u : 0u);
            }
            if (open)
                tops_at[q] = z1;
        }
        // the lowest water octant: the lower one (a filled lower octant: the upper one's water stands on it)
        if (has_water(q)) {
            const octant_content under = below.content(upper);
            bottoms |= (!under.solid && under.top < BLOCK_HEIGHT_FULL) << q;
        }
    }
    // the tops by height: the columns at each (components of a shape's water can have their own)
    for (uint q = 0; q < 4; q++) {
        const uint z = tops_at[q];
        if (z == 0)
            continue;
        uint mask = 0;
        for (uint r = q; r < 4; r++)
            if (tops_at[r] == z) {
                mask |= 1u << r;
                tops_at[r] = 0;
            }
        encode_water_quarters(out, Direction::Up, x2, y2, z8, mask, z, tex, water_top_lights(data, h, x, y), water_top_depths(h, x, y));
    }
    encode_water_quarters(out, Direction::Down, x2, y2, z8, bottoms, 0, tex, light, 0);

    // the sides by quarters (2 columns along W, 2 rows up): each octant's water from where the neighbour's octant
    // across doesn't cover it; a column's two rows one face where they meet, the two columns one where they're alike
    constexpr Direction sides[4] = {Direction::Front, Direction::Left, Direction::Back, Direction::Right};
    for (const Direction d : sides) {
        // the axis across the side (its normal), the one along it
        const uint normal = NORMAL_AXIS[d], along = normal == X ? Y : X;
        const bool positive = NORMAL_POSITIVE[d];
        const uint neighbour_x = normal == X ? (positive ? x + 1 : x - 1) : x, neighbour_y = normal == Y ? (positive ? y + 1 : y - 1) : y;
        const cell_water neighbour(data, h, neighbour_x, neighbour_y);
        // per column, its water's ranges (z0..z1, 1/8 of a block; up to two, the rows not meeting)
        uint ranges[2][2][2], counts[2] = {0, 0};
        for (uint column = 0; column < 2; column++) {
            // the column's octants along the side: from the face's first corner along W
            const uint column_pos = MERGE_VECTOR_W[d][along] > 0 ? VERTEX_OFFSETS[d][along] * 2 + column : VERTEX_OFFSETS[d][along] * 2 - 1 - column;
            for (uint row = 0; row < 2; row++) {
                uint pos[3];
                pos[normal] = positive ? 1 : 0;
                pos[along] = column_pos;
                pos[Z] = row;
                const uint octant = octant_index(pos);
                uint z0 = row * 4;
                const uint z1 = top_of(octant);
                if (z1 <= z0)
                    continue;
                const octant_content across = neighbour.content(octant ^ (1u << normal));
                if (across.solid)
                    continue;
                if (across.top > z0)
                    z0 = across.top;
                if (z1 <= z0)
                    continue;
                // on the row below's range: one
                uint& count = counts[column];
                if (count > 0 && ranges[column][count - 1][1] == z0) {
                    ranges[column][count - 1][1] = z1;
                } else {
                    ranges[column][count][0] = z0;
                    ranges[column][count][1] = z1;
                    count++;
                }
            }
        }
        const auto same_range = [&](uint i) { return ranges[0][i][0] == ranges[1][i][0] && ranges[0][i][1] == ranges[1][i][1]; };
        const bool alike = counts[0] == counts[1] && (counts[0] == 0 || same_range(0)) && (counts[0] < 2 || same_range(1));
        for (uint column = 0; column < (alike ? 1u : 2u); column++)
            for (uint i = 0; i < counts[column]; i++)
                water_encoder::encode_part(out, d, x2, y2, z8, alike ? 0 : column * 4, alike ? 8 : column * 4 + 4, ranges[column][i][0], ranges[column][i][1], 0, tex, light, 0);
    }
}
}  // namespace shaped
