# Entities: animals, the sheep first

Status: in progress (the sheep: body, brain, eating grass; grass growing back; drawing).

## The problem

The world has blocks and the player, nothing that moves by itself. Animals need: a body that walks and collides like the
player's, a brain, a way to be drawn and animated, spawning and despawning, and somewhere to run. The first one is the
sheep: it wanders, and sometimes eats grass (the grass block under it turns to dirt), which then grows back.

## Where they run: the world worker

The world worker owns the world (`worker/worldWorker.js`): the blocks with every edit, the water's simulation on its
ticker. Entities run there too, on the same ticks: they read the authoritative blocks, change them (eating grass) like
any edit, and later, with other players, every client sees the same animals. The main thread only draws them.

- **Updates:** after each tick the worker sends the entities' state (`EntityUpdate`: per entity its id, kind,
  position, yaw, head pitch, what it's doing, its speed on the ground) with the tick. The worker runs the simulation on
  a timer and before each chunk it loads (its loading steps would otherwise keep the timer waiting), but a chunk takes
  up to ~100 ms (generating a climate chunk, its light), so updates still come irregularly. A client keeps the states
  per entity by tick and draws them a delay behind the worker's newest tick (estimated from its clock: the earliest an
  update has come for its tick), between the two states around that time; the delay follows how late updates have come
  lately (2 ticks when on time, up to 24 while the worker stalls), changed gradually (the animals slow down or speed up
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
front corners, low and high: `HEAD_POINTS` in `sheep.js`, from the model) against the half blocks the physics collides
with; blocked, it doesn't turn that way or walk on (it gives up the walk), unless the head would be clear a block higher
on a step it jumps onto (with the player's jump, ~1.27 blocks: out of a hole a block deep).

## The brain

What a sheep does is one state (`#doing` in `sheep.js`: its name, the seconds it has left, its own data); a walk's
data (its target, progress, turning) lives in the walk, so a new one starts afresh; climb and back keep the walk they
came from and return to it.

| state | it | ends |
|---|---|---|
| idle | stands | time up: a walk (or idle a little more: nowhere to go) |
| walk | to a spot (below), turning towards its way, a step up climbed | arrived or time up: eat (on grass, by chance) or idle |
| climb | jumped onto a step: on forward till it lands | on top: the walk again; short: back, then the walk (2 tries) |
| back | backs up a moment (cornered; for speed before trying a step again) | the walk again |
| eat | head down | the grass eaten (a plant in its cell first, else the block to dirt), idle |

- **The spot:** 2..7 blocks away, the ground on the straight way there looked at (every half block): no wall (2 up or
  more), drop of 2 or more or water on it; a step a block up or down on it only now and then
  (`Settings.entities.sheep.stepChance`, 0.25: that walk takes its steps).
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
- Fleeing (later) would take bigger drops.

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
  head (turned down eating), four legs (swinging walking). In JS (`entities/sheepModel.js`), with a texture made
  once (`entities/sheepTexture.js`: drawn on a canvas, no image file yet).
- **The pass:** `entity.vert` / `entity.frag`, an instance per box part (its transform, size, texture coordinates,
  light), the box's 36 corners from `gl_VertexID`; drawn after the opaque blocks.
- **Light:** the world's light at the entity's feet (`World.brightnessAt`, as the particles), each face shaded by its
  direction (the day cycle's face lights, blended by the turned normal), with fog.
- **Animation:** on the main thread, by what the worker says (not by the drawn position, which a late update would
  stall): the legs' phase goes on with the body's speed (a step per 0.8 blocks), their swing eased in and out with it;
  the head follows the pitch sent.

## Spawning

The worker keeps `Settings.entities.sheep.count` sheep within the range: when there are fewer, it tries a random
column `spawnRadius` around the load center whose top is a grass block with room above, and puts one there; one
farther than `despawnRadius` is removed.

## Later

- Saving them with their chunk; more kinds (a shared brain with parameters); hitting them (knockback, a red flash),
  drops when there are items; shearing (wool regrowing when it eats).
- Many entities: the worker sends only the ones near each client, and less often far away.
