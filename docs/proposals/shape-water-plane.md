# Shaped blocks' water: a second plane of block state

## Problem

A shaped block's water (waterlogging, [shaped-blocks.md](shaped-blocks.md)) has no level of its own. The block value
has room for the octants (bits 20..27), the liquid bit and a flowing bit (29), nothing more: the 32 bits are full (the
id, the meshers' light in bits 10..13 and 16..19, the octants, the model flags). So its water is worked out, every time
it's needed, from the water around it (`shapeWaterLevels` in `src/blocks.js`, `shape_water_levels` in
`mesh/cpp/blocks.hpp`): by the components of its open octants, a source's at the surface, flowing water's one less
than the plain water reaching it.

That can't follow water from one shape into the next: a shape's level would come from the next shape's, which comes
from the next one's, with nothing stored to end it (each full one feeding the next, a row of slabs carrying water on
and on). So **a shape's flowing water doesn't feed another shape**, and that shows:

- a floor of bottom slabs under flowing water: only the slabs next to plain water fill;
- an outer corner (a bottom slab and one upper octant) among waterlogged slabs stays dry, though the water beside it
  is as high as its open quarters;
- every rule about a shape's water is two copies of an inference (JS for the flow, C++ for the meshers) that must
  agree, and reads the cells around it (the meshers' at the edge of their input guess what's beyond).

## Design

**A second 32-bit word per cell, the water of a shaped block's octants**: 4 bits per octant (octant o in bits
4o..4o+3), its water's level 0..8 in 1/8 of a block (0: none), and the flowing bit stays in the block value (bit 29:
the cell's water is flowing, or a source). An octant its shape fills has 0.

- Stored, the levels are what the flow wrote: water goes from octant to octant like from cell to cell (through
  `waterPasses`' open faces, the level one less sideways, full falling), shapes feed shapes, a component's octants
  share a level because the flow gives them one. No inference: the meshers read the levels.
- The plane is **only where it's needed**: a chunk gets it (a `Uint32Array` of 32³) when a shaped block with water
  appears in it, `null` otherwise. Terrain, and every chunk without waterlogged shapes, pays nothing, and the meshers'
  fast path is unchanged for them.
- The block value's meaning doesn't change: liquid and flowing bits as now (`isLiquid`, `isFlowing` keep working
  everywhere), the plane only adds the levels.
- Later uses of the same plane (not in this step): per-octant materials (8 × 4 bits: indices into a per-chunk palette
  of materials, [the mixed-cell idea](shaped-blocks.md)), other per-cell state.

## What it touches

- **Chunk data** (`src/chunk/chunk.js`, `extChunk.js`): `ChunkBlockData` gets an optional second array; `getBlock` /
  `setBlock` stay as they are, `getWater` / `setWater` (or the plane passed along with a block) for shaped blocks'
  cells. The extended data (the meshers' input with its 1-block border) copies the plane's border too
  (`updateAdjChunkData` and friends).
- **Edits and the worker** (`src/worker/worldServer.js`, `world.js`): an edit of a shaped block's cell carries its
  water word; chunk responses carry the plane when there is one. The main thread doesn't need it (collision and the
  ray cast use octants only), so it can stay in the world worker unless something on the main thread draws water.
- **The water flow** (`src/world/waterFlow.js`): a shaped cell's state is its levels; `#flowingState` computes them by
  octant (each open octant's level from the open octants facing it, its own cell's components included) and writes
  the plane; `shapeWaterLevels` and the "shapes don't feed shapes" rule go away.
- **The meshers** (`mesh/cpp`): the input gets the plane (a second buffer, or nothing: all zero); `water_levels_at`
  reads it instead of `shape_water_levels`; the random scenes' checker (`test/unit/waterOctants.test.mjs`) sets the
  plane instead of inferring.
- **The light pass** doesn't need it (octants only).
- **Saving** (`src/save/chunkCodec.js`, `format.js`): the palette's state holds a block value; a shaped block with
  water gets its water word in the palette entry too (`[name, state, water]`), so equal cells still share an entry.
  A format version with a conversion: a saved waterlogged shape gets the levels `shapeWaterLevels` infers now.

## Order of work

1. The plane in chunk data, set and read, saved and loaded (a format version), carried by edits and to the meshers;
   nothing reads it yet.
2. The flow writes it (by octant), the meshers read it; `shapeWaterLevels` / `shape_water_levels` and the inference
   removed; the checker and the water tests on the stored levels (shapes feeding shapes: a slab floor fills, the
   corner among waterlogged slabs fills).
3. Measure: memory (chunks with the plane), meshing time of chunks with shapes.
