#include "int.h"

// The light of a chunk's cells (docs/proposals/lighting.md): sky light and block light, 0..15 each, computed from the
// chunk and a margin around it (its region) as far as it travels: MARGIN blocks for the sky light (compute),
// BLOCK_MARGIN for the block light (compute_block, only near emitters). The result is the light of the mesher's input:
// the chunk with a 1 block border (src/world/lighting.js writes it in).
//
// - Sky light: 15 in the cells that see the sky straight up (from their column's sky_from up), however deep. Then
//   spread, 1 less per block (it reaches 15 blocks), a step sideways into a cell under a block twice that (a low gap
//   darkens faster).
// - Block light: the emitters' level (up to 15) in the open cells next to them (a lamp is solid; its faces are as
//   bright as it), or in its own cell for a model (a torch), then spread, 1 less per block (a lamp reaches 15 blocks).
// - The spread is in thirds of a level (units): a step to an edge neighbour (diagonal, past 2 open cells) costs 4/3
//   of a step to a face neighbour (about sqrt 2), so light spreads round, not in diamonds. The output is the level,
//   rounded up.
// - Water dims both (light.water in settings.js, set_water): a cell under open sky has levels_per_block levels less
//   per block of water above it (in the region), down to min_light; a step into water costs the same more than a step
//   into air (at most as much as a step sideways under a block: the lists' ring). Open air beside water dimmed so
//   spreads into it (a waterfall is lit from the side).
// Solid cells stop both; their own light stays 0 (the mesher counts them as such). A shaped block's cell (a slab) is
// lit, and light crosses a face between two cells where a quarter of it is open on both sides (shape_open: a bottom
// slab's open upper half against a top slab's open lower half is closed); the steps to edge neighbours only go
// between cells without shapes (no corners of shapes to slip past).

#define export_name(name) __attribute__((export_name(name)))
#define inline_always __attribute__((always_inline)) inline

constexpr uint MARGIN = 15;
constexpr uint CHUNK_SIZE = 32;
// the region: the chunk and the margin around it, index (h * SIZE + y) * SIZE + x
constexpr uint SIZE = CHUNK_SIZE + 2 * MARGIN;
constexpr uint PLANE = SIZE * SIZE;
constexpr uint VOLUME = PLANE * SIZE;
// the output: the mesher's input, the chunk with a 1 block border
constexpr uint OUT_SIZE = CHUNK_SIZE + 2;
constexpr uint OUT_VOLUME = OUT_SIZE * OUT_SIZE * OUT_SIZE;
// the output's first cell in the region
constexpr uint OUT_START = MARGIN - 1;

// light in units: a level is UNITS; the steps' costs (a face neighbour, an edge one), 1 level a block
constexpr uint UNITS = 3;
constexpr uint SKY_STEP = 3;
constexpr uint SKY_DIAGONAL_STEP = 4;
constexpr uint BLOCK_STEP = 3;
constexpr uint BLOCK_DIAGONAL_STEP = 4;

// water (set_water): a step into water costs this many units more (at most a diagonal step's: the lists' ring holds
// steps up to twice that), a cell under open sky has water_dim units less per block of water above it, down to
// water_floor units
static uint water_step = 0, water_dim = 0, water_floor = 0;

// a cell (cells, block_cells): the octants of it its block fills (src/blocks.js: blockOctants), bit ox | oy << 1 |
// oz << 2: SOLID all (it stops light), 0 none (open), a shaped block's (a slab) else
constexpr uint SOLID = 0xff;
// faces: -x, +x, -y, +y, -h, +h (a face's opposite: face ^ 1)
constexpr uint FACE_XM = 0, FACE_XP = 1, FACE_YM = 2, FACE_YP = 3, FACE_HM = 4, FACE_HP = 5;

// input, written once by the JS side (Lighting): by a cell's octants and face, the quarters of the face they leave
// open, bit qa | qb << 1 over the face's two other axes (in axis order), the same for a face and its opposite: light
// crosses between two cells where the two faces have an open quarter in common (none for a solid cell's)
static uint8 shape_open[256][6];

constexpr uint MAX_LIGHT = 15;
constexpr uint MAX_BLOCK_LIGHT = 15;
// the block light's region: the chunk and the margin its light can come from (15 next to an emitter, 1 at 15 blocks)
constexpr uint BLOCK_MARGIN = MAX_BLOCK_LIGHT;
constexpr uint BLOCK_SIZE = CHUNK_SIZE + 2 * BLOCK_MARGIN;
constexpr uint BLOCK_OUT_START = BLOCK_MARGIN - 1;
// A light spread over a region of size SZ (index (h * SZ + y) * SZ + x), in units, up to MAX_UNITS; a step to a face
// neighbour costs STEP, to an edge neighbour DIAGONAL. The seeds are set first (seed), then spread, highest first, from
// a list per light value: a step costs at least STEP, so a list gets no more cells while it's spread from; the lists
// are a ring of RING (more than the dearest step), each emptied before its slot is the next value's.
template <uint SZ, uint MAX_UNITS, uint STEP, uint DIAGONAL>
struct light_field {
    // the dearest step: diagonal, under a block
    static constexpr uint RING = 2 * DIAGONAL + 1;
    static constexpr uint PL = SZ * SZ;
    static constexpr uint VOL = PL * SZ;
    uint8 light[VOL];
    uint lists[RING][VOL];
    uint lengths[RING];
    // the cells to spread from first, ordered by their light (seed_start: where each value's start)
    uint seeds[VOL];
    uint n_seeds;
    uint seeds_by_light[VOL];
    uint seed_start[MAX_UNITS + 2];

    inline_always void seed(uint i, uint units) {
        if (light[i] < units) {
            if (light[i] == 0)
                seeds[n_seeds++] = i;
            light[i] = units;
        }
    }

    inline_always void raise(uint j, uint units) {
        if (light[j] < units) {
            light[j] = units;
            const uint slot = units % RING;
            lists[slot][lengths[slot]++] = j;
        }
    }

    // spreads the seeds' light through the cells that aren't solid and their open faces; steps sideways
    // into a cell under a block cost twice as much with under_block. SHAPED: some cells have a shape (without, the
    // steps don't look for them); WATER: some are water (water: 1 per such cell), a step into one costs water_step more
    template <bool SHAPED, bool WATER>
    void spread(const uint8* cells, const uint8* water, bool under_block) {
        for (uint u = 0; u < MAX_UNITS + 2; u++)
            seed_start[u] = 0;
        for (uint s = 0; s < n_seeds; s++)
            seed_start[light[seeds[s]] + 1]++;
        for (uint u = 1; u < MAX_UNITS + 2; u++)
            seed_start[u] += seed_start[u - 1];
        for (uint s = 0; s < n_seeds; s++)
            seeds_by_light[seed_start[light[seeds[s]]]++] = seeds[s];
        // seed_start[u] is now where u + 1's seeds start
        for (uint r = 0; r < RING; r++)
            lengths[r] = 0;

        for (uint level = MAX_UNITS; level > STEP; level--) {
            const uint slot = level % RING;
            for (uint s = level > 0 ? seed_start[level - 1] : 0; s < seed_start[level]; s++)
                lists[slot][lengths[slot]++] = seeds_by_light[s];
            for (uint q = 0; q < lengths[slot]; q++) {
                const uint i = lists[slot][q];
                if (light[i] == level)
                    spread_from<SHAPED, WATER>(cells, water, under_block, i, level);
            }
            lengths[slot] = 0;
        }
    }

   private:
    template <bool SHAPED, bool WATER>
    inline_always void spread_from(const uint8* cells, const uint8* water, bool under_block, uint i, uint level) {
        const uint x = i % SZ, y = i / SZ % SZ, h = i / PL;
        const bool xm = x > 0, xp = x < SZ - 1, ym = y > 0, yp = y < SZ - 1, hm = h > 0, hp = h < SZ - 1;
        auto open = [&](uint j) { return cells[j] != SOLID; };
        // no solid block, no shape: what an edge step passes and goes between
        auto clear = [&](uint j) { return cells[j] == 0; };
        auto reach_at = [&](uint j, uint cost) {
            if (level > cost && open(j))
                raise(j, level - cost);
        };
        // into water: dearer
        auto reach = [&](uint j, uint cost) {
            reach_at(j, WATER && water[j] ? cost + water_step : cost);
        };
        // a step with a sideways part: dearer into a cell under a block (nothing above the region's top), or into
        // water (not both: the dearer one, the ring holds no dearer step)
        auto sideways = [&](uint j, uint cost, bool below_top) {
            // something above it covers it: solid or shaped
            const uint covered = under_block && below_top && cells[j + PL] != 0 ? cost * 2 : cost;
            if constexpr (WATER) {
                const uint wet = water[j] ? cost + water_step : cost;
                reach_at(j, covered > wet ? covered : wet);
            } else {
                reach_at(j, covered);
            }
        };
        // through the face of the cell and the neighbour's opposite one: a quarter open in both
        auto through = [&](uint face, uint j) {
            return !SHAPED || (shape_open[cells[i]][face] & shape_open[cells[j]][face ^ 1]) != 0;
        };
        // to an edge neighbour past both cells beside the way (no light through two blocks touching at an edge)
        const bool from_clear = !SHAPED || cells[i] == 0;
        auto diagonal = [&](int a, int b, bool side, bool below_top) {
            const uint j = i + a + b;
            if (SHAPED ? from_clear && clear(i + a) && clear(i + b) && clear(j) : open(i + a) && open(i + b)) {
                if (side)
                    sideways(j, DIAGONAL, below_top);
                else
                    reach(j, DIAGONAL);
            }
        };
        constexpr int X = 1, Y = SZ, H = PL;
        if (xm && through(FACE_XM, i - X))
            sideways(i - X, STEP, hp);
        if (xp && through(FACE_XP, i + X))
            sideways(i + X, STEP, hp);
        if (ym && through(FACE_YM, i - Y))
            sideways(i - Y, STEP, hp);
        if (yp && through(FACE_YP, i + Y))
            sideways(i + Y, STEP, hp);
        if (hm && through(FACE_HM, i - H))
            reach(i - H, STEP);
        if (hp && through(FACE_HP, i + H))
            reach(i + H, STEP);
        if (xm && ym)
            diagonal(-X, -Y, true, hp);
        if (xp && ym)
            diagonal(X, -Y, true, hp);
        if (xm && yp)
            diagonal(-X, Y, true, hp);
        if (xp && yp)
            diagonal(X, Y, true, hp);
        if (xm && hm)
            diagonal(-X, -H, true, true);
        if (xp && hm)
            diagonal(X, -H, true, true);
        if (ym && hm)
            diagonal(-Y, -H, true, true);
        if (yp && hm)
            diagonal(Y, -H, true, true);
        // up and to a side: the cell above the target (2 up) may be past the region's top
        const bool two_below_top = h + 2 < SZ;
        if (xm && hp)
            diagonal(-X, H, true, two_below_top);
        if (xp && hp)
            diagonal(X, H, true, two_below_top);
        if (ym && hp)
            diagonal(-Y, H, true, two_below_top);
        if (yp && hp)
            diagonal(Y, H, true, two_below_top);
    }
};

// input, written by the JS side (Lighting) for each compute: the chunk's and its 26 neighbours' blocks (their values,
// src/blocks.js), chunk (dz * 3 + dy) * 3 + dx for the offsets -1..1 (+ 1), each (h * CHUNK_SIZE + y) * CHUNK_SIZE + x;
// gather_cells turns them into the regions' cells
constexpr uint CHUNK_VOLUME = CHUNK_SIZE * CHUNK_SIZE * CHUNK_SIZE;
static uint chunks[27][CHUNK_VOLUME];
// block ids are below this (MAX_BLOCK_ID in src/blocks.js)
constexpr uint MAX_BLOCK_ID = 1024;
// input, written once by the JS side: by block id, the block light it gives (BLOCK_LIGHT in src/blocks.js)
static uint8 block_light[MAX_BLOCK_ID];
// a block value's bits (src/blocks.js): a solid cube, liquid (water, a plant or a shaped block in water), a shaped
// block, its octants
constexpr uint SOLID_BIT = 31, LIQUID_BIT = 30, SHAPED_BIT = 28, OCTANTS_SHIFT = 20;

// per region cell: its octants (SOLID stops light), from chunks (gather_cells)
static uint8 cells[VOLUME];
// per block light region cell: its octants, and the block light it gives (emitters are solid cubes), from chunks
// (gather_block_cells)
static uint8 block_cells[BLOCK_SIZE * BLOCK_SIZE * BLOCK_SIZE];
static uint8 block_emits[BLOCK_SIZE * BLOCK_SIZE * BLOCK_SIZE];
// per region cell, per block light region cell: 1 water (with water in it: liquid), from chunks
static uint8 water[VOLUME];
static uint8 block_water[BLOCK_SIZE * BLOCK_SIZE * BLOCK_SIZE];
// input, per region column (y * SIZE + x): the lowest h of the cells that see the sky straight up (SIZE: none)
static uint8 sky_from[PLANE];
// output, per cell of the mesher's input ((h * OUT_SIZE + y) * OUT_SIZE + x): bits 0..3 the sky darkness (15 - sky
// light), bits 4..7 the block light; 0 for solid cells. Then (with water in the region, compute) the water's depth per
// cell: the water cells at and below it in its column, at most 15 (the region reaches 15 below the chunk)
static uint8 out[OUT_VOLUME * 2];
constexpr uint MAX_WATER_DEPTH = 15;

static light_field<SIZE, MAX_LIGHT * UNITS, SKY_STEP, SKY_DIAGONAL_STEP> sky;
static light_field<BLOCK_SIZE, MAX_BLOCK_LIGHT * UNITS, BLOCK_STEP, BLOCK_DIAGONAL_STEP> block;
extern "C" export_name("shape_open") uint8* get_shape_open() {
    return &shape_open[0][0];
}

extern "C" export_name("chunks") uint* get_chunks() {
    return &chunks[0][0];
}

extern "C" export_name("block_light") uint8* get_block_light() {
    return block_light;
}

extern "C" export_name("max_block_id") uint get_max_block_id() {
    return MAX_BLOCK_ID;
}

extern "C" export_name("block_region_size") uint get_block_region_size() {
    return BLOCK_SIZE;
}

extern "C" export_name("sky_from") uint8* get_sky_from() {
    return sky_from;
}

extern "C" export_name("out") uint8* get_out() {
    return out;
}

extern "C" export_name("region_size") uint get_region_size() {
    return SIZE;
}

// How water dims the light (Settings.light.water): levels less per block of water (0: none, water as air), the least
// it leaves under open sky.
extern "C" export_name("set_water") void set_water(uint levels_per_block, uint min_light) {
    water_dim = levels_per_block * UNITS;
    // a step into water: as much more as it dims a block (one step's worth is the step itself)
    const uint step = levels_per_block > 1 ? (levels_per_block - 1) * UNITS : 0;
    water_step = step < SKY_DIAGONAL_STEP ? step : SKY_DIAGONAL_STEP;
    water_floor = (min_light < MAX_LIGHT ? min_light : MAX_LIGHT) * UNITS;
}

inline_always static bool is_solid(uint i) {
    return cells[i] == SOLID;
}

// Each cell of a region (its margin: MG blocks of each neighbour) from its block in chunks: cell(block, index).
template <uint MG, typename Cell>
inline_always static void for_region_blocks(Cell cell) {
    constexpr uint SZ = CHUNK_SIZE + 2 * MG;
    // along an axis, a neighbour's part of the region (offset d - 1): its cells [from, to) and where they start in it
    struct part {
        uint from, to, at;
    };
    constexpr part PARTS[3] = {{CHUNK_SIZE - MG, CHUNK_SIZE, 0}, {0, CHUNK_SIZE, MG}, {0, MG, MG + CHUNK_SIZE}};
    for (uint dz = 0; dz < 3; dz++) {
        for (uint dy = 0; dy < 3; dy++) {
            for (uint dx = 0; dx < 3; dx++) {
                const uint* __restrict chunk = chunks[(dz * 3 + dy) * 3 + dx];
                const part ph = PARTS[dz], py = PARTS[dy], px = PARTS[dx];
                for (uint h = ph.from; h < ph.to; h++) {
                    for (uint y = py.from; y < py.to; y++) {
                        const uint* __restrict row = chunk + (h * CHUNK_SIZE + y) * CHUNK_SIZE;
                        const uint r = ((ph.at + h - ph.from) * SZ + py.at + y - py.from) * SZ + px.at - px.from;
                        for (uint x = px.from; x < px.to; x++)
                            cell(row[x], r + x);
                    }
                }
            }
        }
    }
}

// A region's cells from chunks (its margin: MG blocks of each neighbour): the octants each block fills (SOLID a solid
// one, 0 an open one; src/blocks.js: blockOctants), and with EMITS the block light each gives; where water dims the
// light and there's some, which are water (wet: only then, a second pass). Returns bit 0: a shaped block among them,
// bit 2: water.
template <uint MG, bool EMITS>
static uint gather(uint8* __restrict region, uint8* __restrict wet, uint8* __restrict emits) {
    // the shaped and the liquid bit, or-ed over all
    uint any = 0;
    for_region_blocks<MG>([&](uint block, uint i) __attribute__((always_inline)) {
        const uint is_shaped = block >> SHAPED_BIT & 1;
        region[i] = block >> SOLID_BIT ? SOLID : is_shaped ? block >> OCTANTS_SHIFT & 0xff : 0;
        any |= block;
        if constexpr (EMITS)
            emits[i] = block_light[block & (MAX_BLOCK_ID - 1)];
    });
    const uint shaped = any >> SHAPED_BIT & 1, any_water = any >> LIQUID_BIT & 1;
    if (any_water == 0)
        return shaped;
    for_region_blocks<MG>([&](uint block, uint i) __attribute__((always_inline)) { wet[i] = block >> LIQUID_BIT & 1; });
    return shaped | 4;
}

// The sky light's region cells from chunks (gather). Returns bit 0: a shaped block among them; bit 1: the mesher's input
// cells (the chunk with a 1 block border) all solid (nothing to light); bit 2: water among them.
extern "C" export_name("gather_cells") uint gather_cells() {
    const uint shaped = gather<MARGIN, false>(cells, water, nullptr);
    for (uint h = 0; h < OUT_SIZE; h++)
        for (uint y = 0; y < OUT_SIZE; y++)
            for (uint x = 0, i = ((h + OUT_START) * SIZE + y + OUT_START) * SIZE + OUT_START; x < OUT_SIZE; x++, i++)
                if (!is_solid(i))
                    return shaped;
    return shaped | 2;
}

// The block light's region cells and emitters from chunks (gather). Returns bit 0: a shaped block among them; bit 2: water.
extern "C" export_name("gather_block_cells") uint gather_block_cells() {
    return gather<BLOCK_MARGIN, true>(block_cells, block_water, block_emits);
}

// whether a column beside (x, y) doesn't see the sky straight up at height h
inline_always static bool covered_beside(uint x, uint y, uint h) {
    const uint c = y * SIZE + x;
    return (x > 0 && sky_from[c - 1] > h) || (x < SIZE - 1 && sky_from[c + 1] > h) ||
           (y > 0 && sky_from[c - SIZE] > h) || (y < SIZE - 1 && sky_from[c + SIZE] > h);
}

// WATER: some cells are water: under open sky the ones below water less (water_dim per block of it above, down to
// water_floor); one spreads only where it can raise a cell beside it: a column beside covered at its height, or dimmed
// more there (a step in the surface). In open water the cells beside have the same light, the one below as much less as
// the step down costs: a seed each would only cost time.
template <bool WATER>
static void seed_sky() {
    sky.n_seeds = 0;
    // per column, how much the water above dims the cell at the height being seeded (dimmed: by the cells above, the
    // next height's)
    static uint dim_here[PLANE], dimmed[PLANE];
    if constexpr (WATER)
        for (uint c = 0; c < PLANE; c++)
            dimmed[c] = 0;
    constexpr uint FULL = MAX_LIGHT * UNITS;
    // with water from the top down (the dimming adds up), else up (in memory order)
    for (uint k = 0; k < SIZE; k++) {
        const uint h = WATER ? SIZE - 1 - k : k;
        if constexpr (WATER)
            for (uint c = 0, i = h * PLANE; c < PLANE; c++, i++) {
                dim_here[c] = dimmed[c];
                if (water[i] && h >= sky_from[c] && dimmed[c] < FULL - water_floor)
                    dimmed[c] = dimmed[c] + water_dim < FULL - water_floor ? dimmed[c] + water_dim : FULL - water_floor;
            }
        for (uint y = 0; y < SIZE; y++) {
            for (uint x = 0; x < SIZE; x++) {
                const uint i = (h * SIZE + y) * SIZE + x, c = y * SIZE + x;
                sky.light[i] = 0;
                if (is_solid(i) || h < sky_from[c])
                    continue;
                if constexpr (WATER) {
                    const uint dim = dim_here[c];
                    if (dim > 0) {
                        const bool dimmer_beside = (x > 0 && dim_here[c - 1] > dim) || (x < SIZE - 1 && dim_here[c + 1] > dim) ||
                                                   (y > 0 && dim_here[c - SIZE] > dim) || (y < SIZE - 1 && dim_here[c + SIZE] > dim);
                        if (dimmer_beside || covered_beside(x, y, h))
                            sky.seed(i, FULL - dim);
                        else
                            sky.light[i] = FULL - dim;
                        continue;
                    }
                }
                // open sky: spread from it only where a column beside is covered at this height (its other neighbours
                // are open sky too, or solid; a diagonal one is reached as well from the face neighbours between), or
                // has water dimmed at this height beside it (a waterfall, a column of water in the open: lit from the
                // side, not only from above)
                bool seed = covered_beside(x, y, h);
                if constexpr (WATER)
                    seed = seed || (x > 0 && dim_here[c - 1] > 0) || (x < SIZE - 1 && dim_here[c + 1] > 0) ||
                           (y > 0 && dim_here[c - SIZE] > 0) || (y < SIZE - 1 && dim_here[c + SIZE] > 0);
                if (seed)
                    sky.seed(i, FULL);
                else
                    sky.light[i] = FULL;
            }
        }
    }
}

// a light in units to its level, rounded up
inline_always static uint level_of(uint units) {
    return (units + UNITS - 1) / UNITS;
}

// the water's depth per cell into out's second part (see out), from water
static void water_depths() {
    uint8* depths = out + OUT_VOLUME;
    for (uint y = 0; y < OUT_SIZE; y++)
        for (uint x = 0; x < OUT_SIZE; x++) {
            uint run = 0;
            for (uint h = 0; h < SIZE; h++) {
                const uint i = (h * SIZE + y + OUT_START) * SIZE + x + OUT_START;
                run = water[i] ? (run < MAX_WATER_DEPTH ? run + 1 : run) : 0;
                if (h >= OUT_START && h < OUT_START + OUT_SIZE)
                    depths[((h - OUT_START) * OUT_SIZE + y) * OUT_SIZE + x] = static_cast<uint8>(run);
            }
        }
}

// Computes the sky light from cells and sky_from into out (no block light), with water the water's depth too.
// gathered: gather_cells' bits (0: some cells have a shape, 2: water among them). Returns bit 0: any light that isn't
// full sky light; bit 1: the water's depth written (out's second part).
extern "C" export_name("compute") uint compute(uint gathered) {
    const bool shaped = gathered & 1, any_water = gathered >> 2 & 1, wet = any_water && water_dim != 0;
    if (wet)
        seed_sky<true>();
    else
        seed_sky<false>();
    if (shaped && wet)
        sky.spread<true, true>(cells, water, true);
    else if (shaped)
        sky.spread<true, false>(cells, water, true);
    else if (wet)
        sky.spread<false, true>(cells, water, true);
    else
        sky.spread<false, false>(cells, water, true);

    uint any = 0;
    for (uint h = 0; h < OUT_SIZE; h++) {
        for (uint y = 0; y < OUT_SIZE; y++) {
            uint i = ((h + OUT_START) * SIZE + y + OUT_START) * SIZE + OUT_START;
            uint o = (h * OUT_SIZE + y) * OUT_SIZE;
            for (uint x = 0; x < OUT_SIZE; x++, i++, o++) {
                const uint light = is_solid(i) ? 0 : MAX_LIGHT - level_of(sky.light[i]);
                out[o] = light;
                any |= light;
            }
        }
    }
    if (any_water)
        water_depths();
    return (any != 0) | (any_water ? 2u : 0u);
}

// Adds the block light from block_cells to out: to the sky light compute wrote (with_sky), or to full sky light.
// Returns whether out has any light that isn't full sky light. gathered: gather_block_cells' bits (0: some cells have a
// shape, 2: water among them).
extern "C" export_name("compute_block") uint compute_block(uint with_sky, uint gathered) {
    const bool shaped = gathered & 1, wet = (gathered >> 2 & 1) && water_dim != 0;
    constexpr uint B = BLOCK_SIZE, BP = B * B, BV = BP * B;
    block.n_seeds = 0;
    for (uint i = 0; i < BV; i++)
        block.light[i] = 0;
    // the emitters' level in the open cells next to them (their face toward it open)
    for (uint i = 0; i < BV; i++) {
        const uint emits = block_emits[i];
        if (emits == 0)
            continue;
        // a model (a torch: not a solid cube) lights its own cell, and the light spreads from there
        if (block_cells[i] != SOLID) {
            block.seed(i, emits * UNITS);
            continue;
        }
        const uint x = i % B, y = i / B % B, h = i / BP;
        // j: at the emitter's face (its own face toward the emitter is the opposite)
        auto seed = [&](uint j, uint face) {
            if (shape_open[block_cells[j]][face ^ 1] != 0)
                block.seed(j, emits * UNITS);
        };
        if (x > 0)
            seed(i - 1, FACE_XM);
        if (x < B - 1)
            seed(i + 1, FACE_XP);
        if (y > 0)
            seed(i - B, FACE_YM);
        if (y < B - 1)
            seed(i + B, FACE_YP);
        if (h > 0)
            seed(i - BP, FACE_HM);
        if (h < B - 1)
            seed(i + BP, FACE_HP);
    }
    if (shaped && wet)
        block.spread<true, true>(block_cells, block_water, false);
    else if (shaped)
        block.spread<true, false>(block_cells, block_water, false);
    else if (wet)
        block.spread<false, true>(block_cells, block_water, false);
    else
        block.spread<false, false>(block_cells, block_water, false);

    uint any = 0;
    for (uint h = 0; h < OUT_SIZE; h++) {
        for (uint y = 0; y < OUT_SIZE; y++) {
            uint i = ((h + BLOCK_OUT_START) * B + y + BLOCK_OUT_START) * B + BLOCK_OUT_START;
            uint o = (h * OUT_SIZE + y) * OUT_SIZE;
            for (uint x = 0; x < OUT_SIZE; x++, i++, o++) {
                // solid cells stay 0, as in compute
                const uint light = (with_sky ? out[o] : 0) | level_of(block.light[i]) << 4;
                out[o] = light;
                any |= light;
            }
        }
    }
    return any != 0;
}
