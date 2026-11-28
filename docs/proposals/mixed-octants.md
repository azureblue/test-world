# Mixed materials: a block per octant

## Problem

A shaped block is one block kind (its id) and the octants it fills ([shaped-blocks.md](shaped-blocks.md)): every octant
is the same material. A piece of another kind can't go into it (placing refuses), so a planks stair can't sit on a rock
slab in one cell, nor a floor of octants be patterned. A cell can't hold more ids: the block value's 32 bits are full
(the id, the meshers' light, the octants, the model flags), and 8 ids of 10 bits are 80 bits anyway.

## Design

**Materials by octant in a second plane of block state, as indices into a per-chunk palette.** It builds on the plane
of [shape-water-plane.md](shape-water-plane.md) (a second `Uint32Array` a chunk gets only when it needs it), its own
plane beside the water's:

- per cell, 8 × 4 bits: octant o's material in bits 4o..4o+3: **0 the cell's own block** (its id), 1..15 an entry of
  the chunk's **material palette** (up to 15 other shaped kinds: their ids);
- a cell whose octants are all its own block has 0: chunks without mixed cells keep no plane at all, cells of one
  material (all of them now) don't change;
- the block value stays as it is: its id is the cell's main material (the one its first octant, or most, has), its
  octants the union of all materials' (collision, the ray cast, light, water, AO read only them, unchanged);
- the palette: per chunk, ids by index, entries added when a placement needs one; a chunk with 15 other kinds in mixed
  cells already refuses a 16th (rare: a palette per chunk, not per cell).

Why not 8 ids in a table per chunk (mixed cells pointing at a row of 8 ids by an index in their bits): the block value
has no bits for an index either (the octants take bits 20..27), and the plane is the same mechanism the water needs.

## What it touches

- **Placement** (`interaction.js`): a piece of another shaped kind merges into a cell (instead of refusing): its
  octants added to the block's, its material for them (an entry of the chunk's palette, added if needed). All octants
  filled with one material: the full block as now; with several: stays a shaped block (a full cell of octants).
- **Breaking**: by octant? Now a block is broken whole. With materials it can stay so (the cell and all its pieces), or
  break the octant hit (`World.raycasti` knows it): a choice to make; breaking the octant needs the ray cast's octant
  and leaves smaller shapes behind.
- **Meshers** (`mesh/cpp/shaped.hpp`): a shaped block's faces are drawn by quarters already; the texture becomes the
  quarter's octant's material (the plane's index, the palette's id, the block table's faces). Quarters of different
  materials don't merge (the merge already goes by quarter). The input gets the plane and the palette (a small table
  per chunk).
- **Item icons, particles, the outline**: particles of the broken octants' materials; the outline as now (the box).
- **Saving** (`save/chunkCodec.js`): the palette of a saved chunk holds block names and states; a mixed cell's entry
  gets its materials word and the chunk's material palette by names (ids change between versions; names don't).
- **Edits and the worker**: an edit carries the cell's materials word (and a palette entry when it adds one); the main
  thread doesn't need materials unless it draws something by octant (particles do: the edit can carry the ids).

## Order of work

1. The plane infrastructure ([shape-water-plane.md](shape-water-plane.md) step 1), shared.
2. The materials plane and palette in chunk data, saved, carried by edits and to the meshers.
3. The meshers' textures by octant; placement merging other kinds; particles.
4. Breaking by octant, if wanted.
