# Block state: properties in the block value

Status: done: the layout, properties, the fence gate (its first user).

## The problem

A block needs state of its own beyond its kind: which way it faces (done ad hoc: bits 20..22), a gate open or closed, a
crop's age. The bits for it were scattered (the water's level at 24..26, flowing at 27, a waterlogged shape's flowing
at 29, a free bit at 23), so how much a block could hold depended on which bits happened to be free.

## The block value

One 32-bit value per cell (chunk data, saves, the meshers' input):

| bits | what |
|---|---|
| 0..9 | the block id: 1024 kinds |
| 10..13 | 0 in storage; the meshers' input: the sky light's darkness (`apply_light`, `mesh/cpp/common.hpp`) |
| 14 | cutout (a cube with cutout textures: leaves), from the kind |
| 15 | flowing water (not a source; for anything with water: water, a plant or a model in it, a waterlogged shape) |
| 16..19 | 0 in storage; the meshers' input: the block light |
| **20..27** | **the state**: the block's properties, from bit 20 up; with water (the liquid bit) its level in 25..27; a shaped block's octants (all 8) |
| 28 | a shaped block |
| 29 | a plant (x-quads) |
| 30 | liquid: water, or something standing in it |
| 31 | a solid cube |

The light stays where it is: the meshers add up 4 cells' light in place (6 bits per sum, carrying into 14..15 and
20..21 of the sum, never of the cell), the fastest way they have. The kind bits stay at the top (the meshers test the
solid bit as the sign).

### The state field, 20..27

- **Properties** (below) are packed from bit 20 up, in the order the block declares them; the facing, if the block
  turns, first (20..22). A cube's bits 20..22 are always its facing (the meshers read it for every cube: 0 for one that
  doesn't turn), so a cube's other properties start at 23 (5 bits).
- **Water's level** (1..8, 0 meaning full) is in 25..27 when the liquid bit is set: on water, and on what stands in it
  (a plant, a fence). So a block that can stand in water has 5 bits for its properties (20..24), others all 8.
- **A shaped block's** state is its octants (20..27); waterlogged it's always full (no level); its flowing bit is 15
  like everything else's.

So every block's own state is one run of bits from 20, and saving it (`blockState`) is the whole field with the liquid
and flowing bits.

## Properties

Declared per block in `blocks.json`, by name and number of values:

```json
{ "id": 134, "name": "FENCE_GATE", "model": "fence_gate", "textures": "planks", "orient": "horizontal",
  "state": { "open": 2 } },
{ "id": 150, "name": "WHEAT", "model": "x_quads", "state": { "age": 8 } }
```

- Each takes the bits its values need (2: 1 bit, 8: 3 bits), after the facing (an `orient` is a 3-bit `facing`
  property). Checked when `blocks.json` loads: at most 8 bits, 5 for blocks that can stand in water (plants, models with
  `waterlogs`).
- `blockProperty(block, "open")`, `withProperty(block, "open", 1)` (`blocks.js`); `blockFacing`, `withFacing` stay
  (the facing property).
- Saved as part of the state; a value change is an ordinary `setBlock` (remeshing, the light pass as for any change).
- Values are numbers; a property means what its block's code makes of it (the gate's `open` its parts and collision).

## Saving

The format started again at version 1 with this layout (no conversion: saves from before aren't read). A palette
entry's state is `blockState`: the state field, the liquid and the flowing bit.

## The fence gate

- `fence_gate` model: two posts, and parts by state (`"state": "closed"` / `"open"`: the two halves across, or swung
  out); `toggles: true` (its block needs `"state": { "open": 2 }`); `collision` closed, `openCollision` (none) open.
  Given once, for facing 1 (opening towards -y), turned a quarter per side (a model without a wall turns by its
  facing).
- `FENCE_GATE`, `BIRCH_FENCE_GATE`, `SPRUCE_FENCE_GATE` (140..142): `orient: "horizontal"`, facing (bits 20..22) the
  way the player looked placing it, so it opens away; open in bit 23. Standing in water too (`waterlogs`).
- Using it (the right button, `placeBlock`): opens or closes it instead of placing; opening from the side it opens
  to, it's turned round first (swings away from the player).
- Fences connect to its ends only (`modelConnections`: a model of the group with an orient connects on the sides
  across its facing), with their half arm (a bar is shared only between two models with arms). Faces on a connected
  side are left out only for arms (an arm's end meets the neighbour's; a gate's post is bigger than the rails meeting
  it).
- The ray cast hits each element's box (a part without `box`), so through an open gate's gap the ray goes on.

## Later

- State too big for the value (a sign's text, a chest's contents): a separate store per chunk (cells to records), like
  Minecraft's block entities, alongside.
- More than 8 bits for a block's properties: the light bits (10..13, 16..19) could hold state too if the meshers'
  input cleared them before adding the light (the wasm meshers wouldn't see it there: only for state that JS reads).
