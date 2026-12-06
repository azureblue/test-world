# Block models and orientations: torches, fences, rotated trunks

Status: done: cubes turned (trunks along x and y), the torch (a model of plain boxes: definitions, its own mesh and
pass, light, placing; see "Done: the torch"), fences (parts by connection, exact collision boxes with arms, one model
for every wood; see "Done: fences"), doors (two cells high, opening to a hinge; see "Done: doors").

## The problem

Blocks come in fixed kinds: cubes, liquids, plants (two crossed quads), shaped blocks (octants). Anything else, a
torch, a fence, a lantern, can't be made without new code in the meshers. Blocks also have one way round: a tree trunk
can't lie on its side. And the torch needs a block that gives light without being a solid cube.

## Orientations

Any block that isn't shaped or liquid can be turned. **Bits 20..22** of the block value (the octant bits, free for
those blocks) hold its **facing**, in the meshers' direction order: 0 up (the default), 1 front (−y), 2 left (−x),
3 back (+y), 4 right (+x), 5 down. A block says which it allows (`"orient"` in `blocks.json`):

- **`axis`** (trunks): which way its top points, up, along x or along y (facing 0, 4, 3: `axisFacing` in
  `blocks.js`). Placed along the axis of the face clicked.
- **`face`** (torches): the face it's attached to: the floor (0), a wall (1..4), the ceiling (5). Placed against the
  face clicked.
- **`horizontal`** (later: stairs as models, furnaces): 1..4 by the player's look.

**Cubes turned (done):** a cube's face takes the texture of the face it came from: a trunk along x shows its top
texture on ±x, its bark on the rest. A face's texture runs along its W and H vectors, which turn with the block, so a
face's texture turns too, by quarter turns: the bark's grain along x, a trunk upside down with its bark upside down.
All faces' (W, H, normal) have the same handedness, so it's always a turn, never a mirror image. The **quarter turns
(0..3)** are bits 30..31 of the solid vertex (61..63 are the shaped faces' half blocks); `cube_solid.vert` turns the
texture coordinates by them, (u, v) to (v, −u), (−u, −v), (−v, u) (the textures repeat, so negative coordinates are
the same texture).

- `ORIENTATIONS` (`mesh/cpp/common.hpp`, worked out at compile time from the faces' normals and W, H vectors): by
  facing and drawn face, the face it shows and its quarter turns; `oriented_faces` gives a turned cube's six
  textures, the turns as multiples of `TEXTURE_QUARTER` (256) in the texture value. So faces merge only with the same
  texture and turn, with no other change to the merging; the vertex encoder makes it the bits.
- Both meshers, and the faces by quarters next to shaped blocks; `blockFacing`, `withFacing`, `axisFacing` in
  `blocks.js`; `"orient": "axis"` on the three trunks.

**Models turned:** the model's boxes are turned with it (90° steps), see below.

## Models

A model is boxes in sixteenths of a block (like Minecraft's block models), each face with a texture and the part of
it to use; z is up, as in the world. Defined in `blocks.json`:

```json
"models": {
    "torch": {
        "elements": [
            { "from": [7, 7, 0], "to": [9, 9, 10],
              "faces": { "sides": { "texture": "torch", "uv": [7, 6, 9, 16] },
                         "top": { "texture": "torch", "uv": [7, 6, 9, 8] },
                         "bottom": { "texture": "torch", "uv": [7, 14, 9, 16] } } }
        ],
        "box": [[6, 6, 0, 10, 10, 10]],
        "wall": [0, 7, 3]
    },
    "fence": {
        "parts": [
            { "elements": [{ "from": [6, 6, 0], "to": [10, 10, 16], "faces": { "all": { "texture": "planks" } } }] },
            { "when": "front", "elements": [
                { "from": [7, 0, 12], "to": [9, 6, 15], "faces": { "all": { "texture": "planks" } } },
                { "from": [7, 0, 6], "to": [9, 6, 9], "faces": { "all": { "texture": "planks" } } }] }
        ],
        "turnParts": true,
        "connects": "fence",
        "collision": [[6, 6, 0, 10, 10, 24]]
    }
},
"blocks": [
    { "id": 130, "name": "TORCH", "model": "torch", "light": 14, "orient": "face", "solid": false },
    { "id": 131, "name": "OAK_FENCE", "model": "fence" }
]
```

- **`elements`:** boxes `from`–`to`, faces by name (`top`, `bottom`, `sides`, `all`, or one side); a face left out
  isn't drawn; `uv` in sixteenths (by default the box's own extent, so a plank fence takes its part of the planks).
  Textures with holes are alpha tested, as the leaves are.
- **`parts`** with **`when`:** a part is drawn only when the block connects that way (`front`, `left`, `back`,
  `right`, and `up`, `down` if ever needed). **`turnParts`:** the part given for one side is turned for the other
  three, so the fence above is the post and one arm, and all 16 combinations follow.
- **`parts`** with **`if`:** a part drawn only in some states, by its block's properties (`{"open": 1, "half": 0}`;
  `"state": "open"` / `"closed"` is short for `{"open": 1}` / `{"open": 0}`). The model's state is the properties it
  reads (`reads`: open first, if it toggles, then those named in `if`s; two values each, 3 at most): a bit each,
  `modelState` in `blocks.js`, what the meshers, the ray cast and the collision go by.
- **`connects`:** a group name: the block connects to blocks of the same group and to solid cubes (a fence to fences
  and walls). The connections come from the neighbours when meshing; nothing is stored.
- **`box`:** the outline and what the ray cast hits (the cell if left out); turned and connected like the parts
  (later: a box per part).
- **`collision`:** what bodies bump into (the boxes if left out; `"solid": false`: nothing, the torch): boxes, and
  boxes there only when connected (`{"when": "front", "box": [...]}`: an arm, turned to each side it connects to as a
  part with `turnParts`), or in some states (`{"if": {"hinge": 1}, "box": [...]}`); `openCollision` the open ones
  (a model that toggles: `collision` is closed).
- **`wall`:** where an `orient: face` model sits on a wall, in sixteenths (the torch upright, moved to touch it).

A model block isn't a solid cube: it doesn't hide its neighbours' faces (a model's own box face lying on the cell's
side against a solid cube is left out), light passes through its cell, AO counts it as open.

### The model mesh, separate

Models are meshed into **their own output per chunk**, drawn in **their own pass** (like plants and water): not part
of the cube mesh, so the cube mesher and its merging don't change, and a chunk without models costs nothing.

- **Finding them:** the main mesher already reads every cell; model blocks go into a list (the cell, the block). Its
  block table by id gets the model number (0: not a model).
- **Building the vertices:** in the mesher worker, in JS: for each listed block, the model's geometry for its facing
  and connections (built once per combination, cached: a fence has 16, a torch 6), moved to the cell. Thousands of
  fence blocks in a chunk are still a few milliseconds; the wasm stays as it is apart from the list. (If it gets
  slow: the same in C++, the geometry in a table like the block table.)
- **The vertex**, 64 bits: x, y, z in sixteenths within the chunk (9 bits each), the texture coordinates in
  sixteenths (5 bits each), the texture (8), the face's direction (3: the boxes are axis-aligned and turned by 90°, so
  six directions), the cell's light (sky darkness 4, block light 4). 56 bits.
- **Light:** each vertex the light of the 8 cells around it (trilinear, the solid ones left out: smooth across a part
  and across cells), with the faces' shading by direction (the cubes' `norm_to_light_map`).
- **Shadows (AO):** as the cubes' corners (`shadow_values`, 0..3: how many of the 4 cells around a corner just in
  front of a face, in its plane, fill the octant the point is in: a solid block, a shaped block's octant, a slab's
  half), worked out at the 4 corners of the cell's square in each face's plane, at
  the face's depth, and blended to each vertex by where it is in the square (0..7 in the vertex): a shadow across the
  cell, so a door's handle and window frame are as dark as the leaf around them and a window's two sides alike, and a
  face on its cell's side (a door's outer face) is shaded by the row in front of it, not the blocks beside it. Which
  cells is the shape's (worked out once with it); a shape's shadows by the cells around it are kept (neighbourhoods
  repeat; not among shaped blocks: too many ways). A model with `"ao": false` has none (the fence: a thin post's foot
  looked darker than a block's).

### Light from models

Today an emitter has to be a solid cube: the light pass seeds its light in the open cells next to it. A model emitter
(the torch) is seeded **in its own cell**, and spreads from there. Its own faces take its light (full bright).

### Interaction

- **Placing:** by the block's `orient` and the face clicked; the cell must be empty. A torch can't go on a bottom
  face unless allowed (`"ceiling": true`).
- **Ray cast, outline:** the model's `box`, turned and connected.
- **Collision:** the `collision` boxes (axis-aligned boxes in the cell, in the player's collision like the shaped
  blocks' octants).
- **Breaking:** particles from the model's main texture. What stands on a broken block goes with it: a plant on top,
  a torch on it or on its wall (`interaction.js`).
- **The item bar:** the model's main texture as the icon, flat (as a plant's).

## Done: the torch

- **Definitions:** `models` in `blocks.json` (`src/models.js`: `Model`, checked when `blocks.js` loads): `elements`
  (boxes in sixteenths, faces `all`, `sides`, `top`, `bottom` or one side, `uv` in sixteenths from the image's top,
  else the box's part of the texture as on a cube), `box` (the outline, the ray cast), `wall` (the offset on the front
  wall, -y, turned for the others: moved, not turned). A block's `model` names it; it has no kind bits, its
  `textureIds` are the model's first texture (the icon, particles). `"orient": "face"`, `light` on models.
- **The torch:** `images/blocks/torch.png` (a 2-pixel stick, a 3-pixel flame), `TORCH` (130): a box 2×2×11, light
  14, on the floor (facing 0) or a wall (1..4: the wall's side, `faceFacing` in `blocks.js`), not under a block.
- **The mesh:** `mesh/modelMesher.js`, in JS after the wasm mesher (every mesher, the quick one too): the input's model
  blocks (a table by id), their quads for their facing (built once per facing), moved to the cell, with the cell's
  light; a quad on the cell's side against a solid block left out. Appended after the cutout range (`modelEnd` in
  the mesh data, its own vertex array). The vertex: x, y, z in sixteenths in the chunk (10 bits each); u, v (5 each),
  the texture, the direction, the cell's sky darkness and block light.
- **Drawing:** `model.vert` / `model.frag`, after the plants (no culling), alpha tested; the light as on the cubes,
  shaded by direction (`norm_to_light_map` from the day cycle), the light per vertex: interpolated from the 8 cells
  around it (trilinear between their centres, solid ones left out: `vertexLight` in `modelMesher.js`), so it changes
  smoothly along a part and across cells (a bar between two fences, one of them under a block); a model giving light
  (the torch) its own cell's at every vertex. Draw stats: `models`.
- **Light:** `light.cpp` seeds a non-solid emitter in its own cell (14 there, 13 next to it), a cube in its neighbours.
- **Interaction:** the ray cast hits a model block's box (`rayBox` in `world/world.js`, shared with the octants), the
  outline is its box; placing on a top face stands it up, on a side face against that wall, into an empty cell only;
  other blocks don't replace it. No collision (not solid: the player walks through it).
- **Not yet:** water doesn't flow into a torch's cell or rest on it (in Minecraft it washes torches away); far away the thin stick's mipmaps fade (mostly transparent texels around it).

## Done: fences

- **One model, every wood:** a face's texture `"#"` is the block's own (`"textures": "planks"` on the block, a name):
  `FENCE`, `BIRCH_FENCE`, `SPRUCE_FENCE` (131..133) share the `fence` model; a new wood's fence is one line. A model
  with `#` is made once per texture (`loadModels`).
- **Parts:** `parts` with `when` (front, left, back, right) and `turnParts`: the post and one arm (two rails) give all
  16 shapes; quads and boxes cached per facing and connections (`Model.quads`, `boxesAt`).
- **Connections:** `connects: "fence"`: to blocks of a model in the same group (any wood) and to solid cubes, from the
  neighbours when meshing (`modelMesher.js`), ray casting (`modelConnections` in `blocks.js`); nothing stored. An
  arm's end where it meets a solid face is left out.
- **A bar between two fences drawn once:** by the fence on the −x or −y side, across both cells, post to post (the
  part stretched, its far end left out); the other fence draws nothing there (`bridges` in `Model.quads`; the ray
  cast's boxes stay each fence's own half). Faces lying on another box of the model are left out too (a rail's end
  on its post). Two fences: 2 posts × 5 quads + 2 rails × 4 = 18 quads, 36 triangles.
- **Ray cast, outline:** each part's box (`box`, or round its elements), the nearest hit; the outline round all of
  them (the hit's `box`).
- **Collision, exact:** bodies (the player, the animals) collide with blocks by half-block cells (octants), but with a
  model's `collision` boxes exactly (`Model.collisionBoxes`, by facing, connections and state; player.js: a move stops
  skin short of the nearest box ahead too): the fence's post `[6, 6, 0, 10, 10, 16]`, a block high (it can be stood
  on; Minecraft's 1.5 can't), and an arm `[6, 0, 0, 10, 6, 16]` to each side it connects to, so a fence line is closed
  but a path a block wide between two fence rows is nearly 2 wide. A post is narrow: a jump lands on it with the
  forward speed let go above it (the air's control, `walk.airAcceleration`), held on it carries over. `collidesAt` (blocks.js) answers the same for a point (the sheep's brain looks with it).
- **In water:** `waterlogs: true`: water flows through a fence's cell as through a plant's, the fence kept (its id
  with the water's bits: `standsInWater`, `flooded`, `drained`, `removed` in `blocks.js`); placed into water it stands
  in it, water placed on it fills it, broken it leaves the water. The meshers draw the water as for a plant in water.
- **Washed away:** `washesAway: true` (the torch): water flowing into its cell takes it (replaced by the water,
  `canFlood`), instead of being stopped by it.
- **A torch on top:** `supports: true`: a torch can stand on its top (the post's), as on a solid block; breaking the
  fence takes it. Not on its sides.
- **Icon:** `icon: "model"` (the default) draws the model's boxes isometric (a fence connected front and back), `"flat"`
  its main texture (the torch).
- **Not yet:** fences don't connect up or down, nor to other groups (walls, gates).

## Done: doors

- **The model** (`door` in blocks.json, its parts generated: a closed and an open leaf for each half and hinge): the
  leaf 2 thick, flush with the cell's side; open, flush with the side of its hinge, the whole cell deep. The upper half
  a frame of stiles and rails round 4 windows (2 x 2, 4 x 4 pixels: open holes, no glass: the ray goes through them);
  the lower half a handle on its inner side (the outer one would stick out of the cell) at the end away from the
  hinge, near its top. The block's own texture (`#`: the planks), as is. Its shadows (AO) blended across the cell
  (see Models: shadows): the inner face shaded by the doorway's jambs, the floor and a lintel, as the recess round it;
  the outer face (on the cell's side) by the row in front of it.
- **One block, two cells high** (`DOOR`, `BIRCH_DOOR`, `SPRUCE_DOOR`: the planks of each wood): its state's `half`
  (0 the lower, 1 the upper), `hinge` (0 left, 1 right: the side it opens to), `open`, the facing; the model's parts
  and collision by them (`if`); the inventory has it once.
- **Placing** (interaction.js): on solid ground, both cells free (or a plant there, replaced), not into the player;
  across the way the player looks, hinged on the side nearer the point clicked (its half of the cell).
- **Using, breaking:** either half opens or closes both, the facing kept (unlike a gate it doesn't turn to swing away:
  that would move its hinge); either half broken takes the other, as does the ground under it (it stands on it).
- **Bumping into it:** its collision boxes exactly (closed across the cell, open at its hinge's side; the windows
  don't count); not in water (water stops at it), light goes through.

## Order of work

1. **Orientations for cubes (done):** the facing bits, the orientation table and the turned-texture bit in the meshers
   and the shader, `orient: axis` placement; trunks along x and y.
2. **Model definitions (done):** `models` in `blocks.json`, the checks, the geometry per facing and connections (JS,
   tested), the torch, the fences.
3. **The model mesh (done):** the model mesher in JS after the wasm mesher, over the cells the wasm lists
   (`find_models` in `mesh/cpp/common.hpp`: a plain loop over the chunk, the cells with no kind bits and neither empty
   nor water; none: nothing to do), each model's shapes encoded once (vertices relative to the cell, the light's
   weights per corner), the vertex, the upload, the model pass (light, fog, alpha test).
4. **Light from models (done):** non-solid emitters seeded in their own cell.
5. **Interaction (done):** placing by `orient`, the boxes for the ray cast and outline, particles, icons, collision
   (as half blocks).

Each step works on its own: step 1 gives rotated trunks without any models.
