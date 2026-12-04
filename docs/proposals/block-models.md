# Block models and orientations: torches, fences, rotated trunks

Status: step 1 done (cubes turned: trunks along x and y); the models proposed.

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
- **`connects`:** a group name: the block connects to blocks of the same group and to solid cubes (a fence to fences
  and walls). The connections come from the neighbours when meshing; nothing is stored.
- **`box`:** the outline and what the ray cast hits (the cell if left out); turned and connected like the parts
  (later: a box per part).
- **`collision`:** what the player bumps into (the boxes if left out; `"solid": false`: nothing, the torch). A fence
  is 1.5 blocks high to collide with, as in Minecraft, so it can't be jumped over.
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
- **Light:** each block's faces take its cell's light, as plants do, with the faces' shading by direction (the cubes'
  `norm_to_light_map`). No AO.

### Light from models

Today an emitter has to be a solid cube: the light pass seeds its light in the open cells next to it. A model emitter
(the torch) is seeded **in its own cell**, and spreads from there. Its own faces take its light (full bright).

### Interaction

- **Placing:** by the block's `orient` and the face clicked; the cell must be empty. A torch can't go on a bottom
  face unless allowed (`"ceiling": true`).
- **Ray cast, outline:** the model's `box`, turned and connected.
- **Collision:** the `collision` boxes (axis-aligned boxes in the cell, in the player's collision like the shaped
  blocks' octants).
- **Breaking:** particles from the model's main texture. Things on a broken block stay (later: torches drop).
- **The item bar:** the model's main texture as the icon.

## Order of work

1. **Orientations for cubes (done):** the facing bits, the orientation table and the turned-texture bit in the meshers
   and the shader, `orient: axis` placement; trunks along x and y.
2. **Model definitions:** `models` in `blocks.json`, the checks, the geometry per facing and connections (JS, tested),
   the torch and fence textures and blocks.
3. **The model mesh:** the main mesher's list, the model mesher in the worker, the vertex, the upload, the model pass
   (light, fog, alpha test).
4. **Light from models:** non-solid emitters seeded in their own cell.
5. **Interaction:** placing by `orient`, the box for the ray cast and outline, collision boxes, particles, icons.

Each step works on its own: step 1 gives rotated trunks without any models.
