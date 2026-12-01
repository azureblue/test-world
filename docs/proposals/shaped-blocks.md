# Shaped blocks: slabs and stairs

## Problem

Every block fills its whole cell (cubes), or isn't solid at all (water, plants). Slabs (half blocks) and stairs need
blocks that fill part of a cell: drawn, collided with, targeted and placed by their shape.

## Design

A stair isn't an entity: it's a block in one cell like any other, with a shape. Slabs and stairs are one feature,
**shaped blocks**.

### Octants

A shape is the cell's 8 octants (half-size cubes) it fills, a mask of 8 bits, octant `ox | oy << 1 | oz << 2`:

| Shape | Octants |
|---|---|
| bottom slab | `0b0000_1111` |
| top slab | `0b1111_0000` |
| stairs | 6 octants (inner corner 7, outer corner 5) |
| vertical slabs, upside-down stairs | follow from the same |

The mesher, collision and the ray cast work with octants, not with each shape. The octants of the full block (`0xFF`)
are its cube: two matching slabs make the full block (`PLANKS_SLAB` + `PLANKS_SLAB` → `PLANKS`).

### Bits

The octants mask is in the block value itself, bits 20..27: every combination of octants is a shape (1..254). The bits
around the id were rearranged for it to be one run:

| bits | stored block | the meshers' input |
|---|---|---|
| 0..9 | block id (below `MAX_BLOCK_ID`) | the same |
| 10..13 | — | sky darkness |
| 14 | cutout (a cube) | the same |
| 15 | — | — |
| 16..19 | — | block light |
| 20..27 | the octants (a shaped block) / water: 24..26 the level, 27 flowing | the same |
| 28..31 | shaped, x-quads (a waterlogged shape's water flowing), liquid, solid | the same |

The light's sums of 4 cells carry into bits 14..15 and 20..21, but only after `LIGHT_BITS` masks the cells, so those
input bits hold block bits. A shaped block has no water level and no cutout textures, so its bits share theirs.

A shape is only its octants: stairs, corners and slabs by name are `SHAPES` (`STAIRS_X1_OUTER_Y0`: rising +x, an outer
corner towards -y; corners of stairs facing different ways can be the same octants). The shape is part of the block's
saved state (`blockState`); saves of format 2 had a shape index (46 shapes, bits 23..27 and 16) and stairs kinds,
converted when read (`save/format.js`: a stairs kind is its material's slab kind).

### Items and variants

A material has two items: its block (a cube, not shaped) and its shaped item, the slab kind (`PLANKS_SLAB`, model
`"slab"`, marked in the item bar and the inventory). A shaped item places a piece of its **variant**: slab, vertical
slab, stairs, outer corner, inner corner, octant (`VARIANTS`), each slot of the item bar its own (saved with the bar:
`"PLANKS_SLAB:stairs"`). Chosen in the inventory (a shaped item clicked shows its variants, each clicked or dragged onto
the bar) or with `controls.variant` (V: the selected slot's next one). Placing chooses only the piece's orientation, by
where it's aimed at, never another variant: stairs don't turn into corners by the stairs around them (a corner is
the corner variant placed).

### What it touches

- **blocks.json**: model `"slab"` (the shaped item), the material's textures, `"full"`: the block all octants make.
- **Mesher**: shaped blocks aren't solid cubes: the greedy mesher and the face culling stay as they are, the faces
  next to a shaped block are drawn. A shaped block's faces are drawn by quarters of a block face (an octant's face),
  merged within their plane (a slab's top is one quad), into the solid output: the same shader. The solid vertex gets
  a half-block bit per axis (bits 61..63) and texture coordinates in half blocks, taken from where the face is in the
  cell, so a half face shows its half of the texture. Faces between octants, and against full solid neighbours or
  neighbours' octants, are left out.
- **Light** (`mesh/cpp/light.cpp`): a cell of the light pass is its octants (0 open, 0xff solid; emitters' light in
  their own array). A shaped block's cell is lit, and light crosses a face between two cells where a quarter of it is
  open on both sides (`shape_open`, by octants and face): a slab roof shades what's under it, light
  passes over a bottom slab and under a top one, a ceiling of bottom and top slabs staggered is closed (their open
  halves don't meet). The steps to edge neighbours only go between cells without shapes. The sky light falls straight down through a shaped block only with its top and bottom open (a
  vertical slab); a bottom slab's own cell sees the sky. Exact for shapes whose empty octants are connected (all of
  slabs and stairs; not, say, two octants diagonally apart: light in one part of the cell is in all of it).
- **AO and light per point**: near shaped blocks a face's corners are shaded by point (`shaped::shade_point`), the
  same for every face in a plane touching the point, whichever cell it belongs to: as a whole cell face shows it there
  (at a cell's corner by the half cells in front of it, `shade_from`; in the middle of an edge its two corners averaged; in
  the middle of the cell face the two on the diagonal its two triangles share), so a face drawn by quarters looks as
  before away from the shape; where a shaped block fills one of the half-block cells in front of the point, by those
  half cells if that's darker (shapes shade like blocks at half-block resolution: a bottom slab against a wall darkens
  it up to its top; a shape never lightens what's near it). A point's shading by half cells counts its open ones,
  whichever is the asking face's (two open only diagonally: AO 3, the light their average). Faces near shaped blocks
  (a shape's own, a block's with a shaped block among the 3 x 3 cells in front of it: `shaped::encode_cube_faces`) are
  drawn by their cell face's 9 points (`shade_face_points`): one quad where all of it is drawn and no point is darker
  by a shape's half cells (a block near a stair the stair doesn't touch: whole, as away from shapes), else by quarters,
  not merged, each split along the diagonal its cell face would use. Either way a face shows at the middle of its edge
  what the face beside it has there: no T-junction seams. Half way along an edge the light is the corners' average in
  whole numbers over the open cells (the order of the two AO levels picked to round it least). `test/unit/aoSeams.test.mjs` checks random scenes (along every
  edge faces in a plane share, the same AO, the light to the rounding of its sums), a wall with an octant in front of
  it, and random scenes with an octant added (the shading unchanged more than a block from it, inside faces too, and
  no lighter near it). A face partly covered by a shape is drawn only where it's open (its corners behind the shape
  would bring light from beyond it, the sky over a slab ceiling). (Before: blends towards a block's whole face's
  corners and merged rectangles, seams wherever partial faces of two cells met.)
- **Collision** (`player.js`): the player's box against half-block cells; walking on the ground, a ledge ahead up to
  `walk.stepHeight` high over the ground at its foot (a step, not a wall beyond a gap) is a 45° ramp up to its top:
  the feet at least its top less the distance to it, lifted at most twice the move (room to make up for gravity's
  pull; pressed against the ledge, up at twice the walking speed). Down the same: off an edge, ground at most
  `walk.stepHeight` under the feet, they follow it down at most as much as the move (deeper: a fall). Stairs, a step
  of 0.5 every 0.5, are one slope either way. A wall stops the move, not the walking speed.
- **Ray cast**: a shaped cell stops the ray where it hits one of its octants (the face hit, its normal).
- **Placement** (`interaction.js`): a piece goes into the cell in front of the face aimed at (the point just past the
  face: a shaped block's own inner face, a slab's top, is its cell), its octants by where it's aimed at, the octant
  o the point is in (`pieceOctants`):
  - slab (horizontal): the lower or upper half, o's (on a top face the lower, on a bottom face the upper, on a side the
    one aimed at);
  - vertical slab: on a side the half against it; on a top or bottom face the half o is in along the horizontal axis
    the point is further off the face's middle;
  - octant: o;
  - stairs: rising away from the player, along the horizontal axis it looks along the most;
  - outer corner: the upper step's quarter o's (horizontally: on a side, against it at the aimed side along it); inner
    corner: the three quarters around it;
  - stairs and corners upright on a top face, upside down on a bottom face, on a side by the half aimed at.

  Into a shaped block of the same kind the piece's octants are added (all 8: the full block; nothing new: nothing
  placed). Nothing else goes into a shaped block's cell (a cube, even of its material, a piece of another kind): aimed
  at its inner face, or past it through its open part, it goes into the cell beyond it, next to it. So a slab on a
  slab's top makes the block, stairs on it add their step, octants build any shape; a cube on a slab's top sits above
  it.
- **Water** (waterlogging): a shaped block with the liquid bit holds full water in the rest of its cell (its level
  bits are the shape's: `blockHeight` reads it as full), a source, or flowing with bit 29 (a shaped block is never a
  plant: `isXQuads` leaves it out); its state, saved, has both bits. Water used on a slab or stairs waterlogs them
  (a source); placing them into water does too, keeping the water's kind (flowing stays flowing: no new source);
  broken they leave the water. The water flow fills a shaped block like any cell: water goes from a cell to its
  neighbour where an octant of both is open at the face between them and the water reaches it (`waterPasses`, one
  bitmask: the source's open octants at the face, the neighbour's facing them moved onto its side, and for sideways
  water at most half a block deep only the lower row), so a bottom slab holds back a shallow stream and deeper water
  goes over it. A shaped cell's water is by the components of its open octants (connected through faces: two touching
  only at an edge, a diagonal wall's sides, are apart), each with its own level (`shapeWaterLevels`, the same in the
  meshers): a source's all, flowing water's where it's fed (by plain water beside it or water above; shapes don't
  feed shapes sideways), and only with an open octant below the level; it goes on only through a wet component's
  faces, and the meshers draw only wet components. A shape's flowing water doesn't feed another shape (its level isn't
  stored, so it can't be followed from shape to shape): a slab floor under flowing water fills only next to plain water;
  storing it is [shape-water-plane.md](shape-water-plane.md). Flowing water fills a submerged staircase, and dries up when
  nothing feeds it. A shape's
  flowing water has the level a flowing cell there would have from the water beside it that isn't a shape's
  (`#shapeLevel`; the meshers draw it at that level, `water_level`): a stream passes a slab as an ordinary cell, a row
  of slabs doesn't carry water on and on. Shaped blocks are ground, wet or dry (`holdsWater`: water on a slab or
  stairs spreads as on a block, down a staircase, filling them). The
  meshers draw its water at its level (`water_level`). Water in or next to a shaped block is drawn on the octant
  grid (`shaped::encode_water_cell`): a cell's water fills the octants its shape doesn't, up to its level, and its
  faces are that water's boundary octant face by octant face: none against something solid (a block, a filled
  octant), none against water up to the neighbour's level, a face against air (by quarters, merged within the cell).
  So no water face lies on a block's face (no flicker) and no water that meets air goes without one (no holes);
  `test/unit/waterOctants.test.mjs` checks it against random scenes on a grid of half-block columns 1/8 high. Water
  away from shaped blocks is drawn as before (the meshes of worlds without them unchanged). Side faces merge upward
  only spanning their cell (stacked partial water: separate strips). Water vertices have x, y in half blocks. (A
  depth offset for the water instead cracked its silhouettes, the offset huge at grazing angles; insetting the water
  faces cracked their edges; leaving out halves where a shape filled any of them left holes.)
- **Smaller**: the block outline (the shape's box), particles collide with octants, the icons draw a variant by its
  octants (`VARIANT_ICONS`: stairs rising to the back).

Vertical slabs (`SLAB_X0`, `SLAB_X1`, `SLAB_Y0`, `SLAB_Y1`) and stairs (`STAIRS_X0` .. `STAIRS_Y1_DOWN`) needed only
their octants and the placement: the meshers, collision, light and the ray cast take any shape.

## Order of work

1. Slabs: the bits, the meshers, collision with step up, the ray cast, placement and merging, outline, icon; vertical
   slabs.
2. Stairs: the shapes, placement by facing; the meshers, collision and the ray cast need nothing new. Done.
3. Corner stairs. Done; a staircase's turn can show a small AO seam where its corner meets the stairs beside it.
4. Any octants: the mask in the block, a shaped item's variants (slab, stairs, corners, octant), pieces merged. Done.

AO and light with shaped blocks are done (after step 1).
