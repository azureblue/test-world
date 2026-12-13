# Entities: animals, the sheep first

Status: in progress (the sheep: body, brain, eating grass; grass growing back; drawing).

## The problem

The world has blocks and the player, nothing that moves by itself. Animals need: a body that walks and collides like the
player's, a brain, a way to be drawn and animated, appearing and disappearing, and somewhere to run. The first one is the
sheep: it wanders, and sometimes eats grass (the grass block under it turns to dirt), which then grows back.

## Where they run: the world worker

The world worker owns the world (`worker/worldServer.js`): the blocks with every edit, the water's simulation on its
ticker. Entities run there too, on the same ticks: they read the authoritative blocks, change them (eating grass) like
any edit, and later, with other players, every client sees the same animals. The main thread only draws them.

- **Updates:** after each tick the worker sends a group of the entities' state (`EntityUpdate`: per entity its id,
  kind, position, yaw, head pitch, what it's doing, its speed on the ground) with the tick; the groups (by id:
  `ENTITY_GROUPS`, 2) in turn, so each entity is in every other update, the messages half as big. A client takes one
  missing from `ENTITY_GONE_AFTER` (4) updates in a row as gone. The worker runs the simulation on
  a timer and before each chunk it loads (its loading steps would otherwise keep the timer waiting), but a chunk takes
  up to ~100 ms (generating a climate chunk, its light), so updates still come irregularly. A client keeps the states
  per entity by tick and draws them a delay behind the worker's newest tick (estimated from its clock: the earliest an
  update has come for its tick), between the two states around that time; the delay follows how late updates have come
  lately (twice the groups, 4 ticks, when on time: an entity's states are 2 ticks apart; up to 24 while the worker
  stalls), changed gradually (the animals slow down or speed up
  a little, never jump); an update later than that: on along the last move for up to 4 ticks (`entityView.js`).
- **The range:** entities live within the simulated range (the client's load center); outside it they're dropped.
  Not saved yet (later: with their chunk).

## The body: the player's physics

`Player` (`player.js`) is a box with walking, steps (a slab's 0.5 as a ramp), jumping, gravity and swimming, against
half-block cells. It reads the world only through `blockAt`, `isLoaded`, `isInWater`, and its sizes and speeds from
its settings: given as a parameter (default `Settings.player`), a sheep is a `Player` with the sheep's (`Settings.
entities.sheep.body`: 0.9 wide, 1.3 high, slower) and an input from its brain instead of the keyboard. In the worker the
world is `WorldState` (with `isInWater`).

## The head out of walls

The body is the player's box: a square on the ground that doesn't turn, 0.9 wide (`Settings.entities.sheep`); the sheep
is longer, its head sticking out in front. A box round all of it at any yaw would be 1.35 wide (no 1-wide gaps), so the
brain keeps the head out of blocks instead: before turning or stepping forward it checks points around the head (its
front corners, low and high: `headOf` in `senses.js`, from the model) against what the physics collides with
(`collidesAt`: half blocks, a fence's post and arms exactly); blocked, it doesn't turn that way or walk on (it gives up the walk), unless the head would be clear a block higher
on a step it jumps onto (with the player's jump, ~1.27 blocks: out of a hole a block deep).

## The brain

A sheep's brain is made of the library's parts (see the library): the behaviours idle, wander, graze (eating the grass
to dirt) and getOutOfWater, and the walk they move by (`moves.js`), whose phases are walk, climb and back; a walk's
data (its target, progress, turning) is its own, so a new one starts afresh.

| part | it | ends |
|---|---|---|
| idle | stands 1..5 s | a walk (wander), or idle again: nowhere to go |
| wander | walks to a spot (below), turning towards its way, a step up climbed | arrived or time up: graze (on grass, by chance) or idle |
| walk: climb | jumped onto a step: on forward till it lands | on top: walking again; short: back, then walking (2 tries) |
| walk: back | backs up a moment (cornered; for speed before trying a step again) | walking again |
| graze | head down | the grass eaten (a plant in its cell first, else the block to dirt), idle |
| getOutOfWater | in water (taking over from anything): swims to the shore | out on land: idle |

- **The spot:** 2..7 blocks away, the ground on the straight way there looked at (every half block): no wall (2 up or
  more), drop of 2 or more or water on it; a step a block up or down on it only now and then
  (`Settings.entities.sheep.stepChance`, 0.25: that walk takes its steps); a fence or a closed gate is never a step
  (where its post or arm is, exactly: a block and a half to it, as Minecraft's: the player can jump onto one, a sheep
  can't, so a pen keeps them).
- **The way:** straight at the spot if that's walkable (the ground just past its head flat, up or down a slab at most,
  or a step on a walk that takes them; its head clear of blocks), else along a wall (an axis direction within 90° of
  the spot, the nearer first: it slides along the wall as the player does), else a new spot away from where it was
  heading; walking, not 0.3 nearer for 1.5 s, the same.
- **Climbing a step:** walking on at full speed, it jumps when its head is about to touch the step's face: the feet
  clear its top before the body reaches it and it lands on top, the head going up with it.
- **Turning:** its head kept out of blocks (grazing a wall by 2/16 at most): the short way round, kept till it faces
  its way (past half a turn the short way swaps sides); blocked, the other way (once a turn); blocked that way too for
  0.3 s (cornered), it backs up once for room, then turns anyway, through the wall (a dead end too narrow to turn in:
  the head in it for a moment, no other way).
- **Bumping into something** (another sheep, the player: pushed apart, see below): walking, with it ahead (within
  70° of its heading; from behind or the side it's only pushed), at most once in 1.5 s, by chance: it stops (35%: idle,
  letting it pass), veers (40%: a new spot along the other sheep's way if that one walks, the one of its two ways
  nearer its own, else 50°..110° away from what it ran into), or goes on (25%: pushed, it slides round it).
- **In water:** a spot on land, the nearest it can climb out onto (ring by ring, up to 12 blocks; at most 1.5 above
  it), else any way; it swims with jump held, so at a low bank it hops out as the player does. On land it never walks
  into water (a spot's way with water on it is thrown away).
- Fleeing (later) would take bigger drops.

## The library: animals from parts

The sheep was one class; more kinds (lambs, cows) are made of shared parts, each kind a definition of which parts and
with what settings (`entities/`):

- **Body** (`animal.js`): the player's physics (`Player`) with the kind's sizes and speeds: walking, steps, jumping,
  swimming, exact model collision, being pushed (`push`) and told what it ran into (`bumped`).
- **Senses** (`senses.js`): questions about the world around it, its model's head counted: the ground at a point,
  whether a way is walkable (no wall, big drop or water), the head clear, a step up ahead, the nearest shore, a spot
  to walk to (`pickSpot`), standing on grass, eating there; later who's near (the bumping grid).
- **Moves** (`moves.js`): motor skills a behaviour starts and ticks: `Walk` to a spot (the way straight or along a
  wall, turning with the head out of blocks, climbing a step with a timed jump, backing up when cornered, a new spot
  when stuck; done when arrived or out of time).
- **Behaviours** (`behaviours.js`): small units, each saying how much it wants to act (a priority, by what just ended)
  and then running till done: `idle`, `wander` (a walk to a spot; bumping into something ahead: stops, veers or goes
  on), `graze` (head down; eating grass to dirt, or not: a cow), `getOutOfWater` (swims to the shore; it interrupts
  anything), `stayNear` (a lamb near a grown sheep), later `flee`.
- **Brain** (`brain.js`): runs one behaviour at a time; when it ends, the one that wants most next starts (one that
  can't, say no spot to walk to, passes it on); one marked `interrupts` takes over as soon as it wants more than the
  running one. What it's doing for the clients (idle, wandering, eating) is the behaviour's.
- **Kinds** (`kinds.js`): a kind's name, settings (`Settings.entities.<name>`), model (`*Model.js`: its boxes, each
  with its place in the texture: `entityTexture.js`; the head's points for the senses from its head boxes), its looks'
  textures (`images/entities/<name>.png`), looks, behaviours, its
  young and what it grows into:

  ```js
  sheep: { model: SHEEP_BOXES, looks: looksOf("sheep"), young: "lamb", behaviours: [getOutOfWater, wander, graze({ eats: true }), idle] }
  lamb:  { model: LAMB_BOXES, looks: looksOf("lamb"), growsInto: "sheep", behaviours: [getOutOfWater, stayNear("sheep"), wander, idle] }
  cow:   { model: COW_BOXES, looks: looksOf("cow"), young: "calf", behaviours: [getOutOfWater, wander, graze({ eats: true }), idle] }
  calf:  { model: CALF_BOXES, looks: looksOf("calf"), growsInto: "cow", behaviours: [getOutOfWater, stayNear("cow"), wander, idle] }
  ```

The kinds (`kinds.js` KINDS; each animal sends its look, an index into `ENTITY_LOOKS`: a kind's model and texture):

- **sheep:** as before; a herd of 2..5 with 0..2 lambs.
- **lamb** (`lambModel.js`): a small body on short legs, the head big for it (not a sheep scaled), painted as a sheep;
  keeps near any grown sheep (`stayNear`: farther than `near`, 4 blocks, it walks to one when done with something;
  farther than twice that, it takes over from anything but swimming); grows into a sheep after `growUp` seconds (the
  same animal: its id, place, herd).
- **cow** (`cowModel.js`): a long body high on long legs, a long head with a muzzle and small horns, a tail; white with
  patches, black or brown (one colouring per herd), each animal one of 4 patterns (`cow_1.png`..`cow_4.png`: the patches
  pure magenta, (v, 0, v), v their shade; painted in the colouring's pigment as the textures load, with a little noise:
  `COLOURINGS`, `paintPatches`; a look per pattern and colouring, saved by its name, `cow_2:brown`); grazes, eating the
  grass as the sheep do; a herd of 2..4 with 0..2 calves.
- **calf** (`calfModel.js`): a cow's young as a lamb is a sheep's: a small body high on long legs, the head big for it,
  no horns; its herd's colouring, a pattern of its own (`calf_1.png`..`calf_4.png`), the colouring kept when it grows
  into a cow (a cow's pattern at random); keeps near any grown cow.
- **Herds:** the generator picks the kind per spot (`herdGrid`'s cowsAt: the climate generator by the biome's `cows`,
  more in plains and meadows; flat and noise half and half), a scene by `herd(x, y, size, kind, young)`.
- **Drawing:** the looks' textures side by side in one (256 x 64): still one draw call.

## Bumping into each other

Entities and the player don't pass through each other: overlapping boxes push each other apart (a soft push, as in
Minecraft), not a hard collision. Two moving boxes blocking each other depend on which moves first, lock up walking
into each other and trap the player between an animal and a wall; and the player and the animals are on different
threads, each seeing the other a little late: a solid animal a few ticks old would be an invisible wall where it was.

- **The push:** two boxes overlapping (the body boxes: the sheep's head is the brain's, see above) are pushed apart
  horizontally along the axis they overlap less on (x or y): walking into an animal's side slides along it. It moves
  the body (`Player.push`: through the block collision, so never into a wall), not its speed; a body that can't move
  (a wall behind it) leaves the rest to the other one.
- **Finding the pairs** (`entityGrid.js`): rebuilt every tick, each box in its block column (no box is wider than a
  block); each one checks the 3 × 3 columns around it, so it's about n, not n² (rebuilding is cheaper than keeping it
  up to date while they move, and simpler).
- **The worker:** the animals push each other, by who moves into whom: by how fast each moves into the other (both
  standing: half each); a sheep walking into a standing one takes most (85%), so it's stopped or slides, and the other
  gives only a little. Each client sends its player's box when it moves (`PlayerBox`: feet, width, height; the load
  center is only a chunk); in the grid it pushes the animals, at most `Settings.entities.shoveSpeed` (1 block per
  second), and isn't pushed (the player isn't the worker's). Each pass twice (a pile settles).
- **The main thread:** the player against the animals as drawn (`EntityView`, a plain loop: a few near it): pushed out
  of them past `Settings.entities.lean` (how far it leans into one). The animal sees that lean (the player's box,
  a tick or so later) and is pushed away by it, slowly: the player pushing one is held back to about that speed
  (heavy, they slow the player down); against a wall it doesn't give.
- **Not yet:** standing on an animal (vertical: against drawn positions, jittery); animals avoiding each other (the
  brain treating another's box as a wall).

## Grass growing back: random ticks

Minecraft ticks random blocks (3 per 16³ section per tick) for slow changes: grass spreading, crops growing. Here grass
only matters at the surface, and the worker knows every column's sky top (`SkyTops`: the highest cell the sky light
doesn't pass), so each tick it picks a few random columns around the load center and looks only at their top:

- **dirt seeing the sky** (the top cell is dirt, nothing above it) becomes grass if a grass block is within 1 block
  sideways, 3 down or 1 up (it spreads from grass);
- **grass under a solid block** (the top is a solid block, grass under it) becomes dirt.
- **eaten grass rests:** the dirt a sheep leaves has its `rest` property at 3 (`"state": { "rest": 4 }` on `DIRT`, a
  cube's bits 23..24); each look counts it down instead of growing grass, so it comes back after 4 looks at the
  earliest (about a minute on average, rarely under 20 s) rather than at the first one. Generated and placed dirt has
  none. A step down changes the block (its chunk remeshed): a few times per eaten block.

`Settings.world.randomTicks`: the radius (blocks around the load center) and the columns per tick. With the defaults a
column is looked at every few seconds on average, so eaten grass comes back within about a minute next to grass.
Daylight is the sky seen straight up (the worker doesn't follow the time of day; later it could).

## Drawing

- **The model:** boxes in sixteenths with pivots, like the block models but each part can turn: the sheep's body,
  head (a bush of wool and the face sticking out of it in front, turned down together eating), a short tail, four
  legs (swinging walking). In JS (`entities/sheepModel.js`), with its texture painted once there (no image file
  yet): each part's faces by what it is (wool, the face's eyes and nose, the legs' hooves).
- **The pass:** `entity.vert` / `entity.frag`, an instance per box part (its transform, size, texture coordinates,
  light), the box's 36 corners from `gl_VertexID`; drawn after the opaque blocks.
- **Light:** the world's light at the entity's feet (`World.brightnessAt`, as the particles), each face shaded by its
  direction (the day cycle's face lights, blended by the turned normal), with fog.
- **Animation:** on the main thread, by what the worker says (not by the drawn position, which a late update would
  stall): the legs' phase goes on with the body's speed (a step per 0.8 blocks), their swing eased in and out with it;
  the head follows the pitch sent.

## Appearing: herds where the generator puts them

The generator decides where animals are likely to be, the worker when they appear. Animals come in herds, not spread
evenly over the grass.

- **Herd spots** (`ChunkGenerator.herds(cx, cy)`: the spots in a chunk column, `{kind, x, y, size}`): deterministic
  like everything a generator makes. A generator with a landscape puts them on a grid (`gen/herds.js`: one candidate
  per 40 × 40 blocks, jittered, kept by a chance; with the ground's height, `groundAt`, only on flat ground: of 2
  candidates per cell the first whose ground within 3 blocks steps a block at most): the climate generator by the biome (`BIOME_LOOKS[...].herds`: plains,
  meadows, steppe often, forests rarely, none in water or on sand), the flat one by a fixed chance; a scene
  (`SceneGenerator.herd(x, y, size)`) only where it says. The base generator has none (no animals).
- **The worker** (`Entities`): asks the generator for the spots of the chunk columns around the load center (its own
  copy of the generator, cheap: one climate lookup per grid cell; kept per column, dropped with the far ones). Once a
  second, while there are fewer than `Settings.entities.count` animals, it picks a random spot within
  `appearRadius` that has no herd alive and puts its herd there: `size` sheep on grass blocks with room above, within
  3 blocks of it that they can walk to (the spot's ground checked as it is now, edits included: no grass there,
  nothing appears), and only with room to walk about: at least 40 cells reachable from the spot within 8 blocks
  (stepping a block up or down at most, on ground that fills a cell's lower half, the two cells above open and dry);
  else the spot's tried again 30 s later (not a herd on a ledge, a pillar, in a pit). A spot's
  herd is alive while any of its sheep is. Animals are simulated only in the chunk columns within
  `simulationDistance` chunks of the player and frozen beyond (saving-animals.md, step 1): kept where they are, so a
  spot left behind has its herd as it was when the player comes back.
- **Saved** (saving-animals.md): per chunk column with the chunks; each spot brings its herd once, then herds slowly reappear.

## Later

- Saving them with their chunk (saving-animals.md); more kinds (a shared brain with parameters); hitting them (knockback, a red flash),
  drops when there are items; shearing (wool regrowing when it eats).
- Many entities: the worker sends only the ones near each client, and less often far away.
- Drawing many: now each box is an instance of 19 floats (`entityRenderer.js`: its 3 × 4 transform, worked out on the
  CPU every frame from the animal's yaw, head pitch and legs' swing; its texture's size and corner, which never
  change; the light), about 76 KB and a loop over ~1000 boxes a frame for 100 animals: well under a millisecond, so
  not yet. With thousands (or players as entities: multiplayer.md) the boxes go to the GPU once (a uniform buffer or
  a small texture: each look's boxes' size, from, pivot, turn, uv, texture size) and each frame only the animals are
  sent, ~8 floats each (place, yaw, head pitch, swing, light): `entity.vert` finds its box (`gl_InstanceID` within its
  look, a draw per look or the look's first box sent along) and turns it itself, as the draw loop does now. About 20
  times less sent, the per-box trigonometry off the CPU. (The faces' `if` chain in `entity.vert` stays: a few
  assignments per vertex, 36 a box, too few to matter; a table of the faces' axes would be no faster and harder to
  read.)
- Spreading out: in a closed space (a pen) the sheep crowd in the middle. A spot (`Senses.pickSpot`) is kept only with
  the whole straight way there clear, so from near a wall most spots are thrown away and the ones kept lie towards
  the middle (random waypoints' bias); and nothing keeps them apart but bumping. So: a blocked way stops short (the
  last clear point, at least 2 blocks off) instead of being thrown away, so spots along a wall are reached (grazing
  along the fence); and of 3..4 candidate spots the one with the most room (farthest from the nearest other sheep
  within ~4 blocks, the grid asked: it's rebuilt every tick for bumping), with some chance: they spread evenly, not
  held apart. Maybe a herd's weak pull (within ~8 blocks of its middle) in the open. Checked by how evenly sheep in a
  pen spread over time (in the middle against near the walls, like the pen's areas).
