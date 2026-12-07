# Saving animals

Animals (`src/entities/`, docs/proposals/entities.md) aren't saved: they're made again from the generator's herd
spots whenever the player comes near one with no herd alive, and dropped when far away. So a sheep led into a pen is
gone after a reload or a long walk; a herd comes back at its spot, maybe the other colouring; lambs and calves start
young again and the ones that grew up are gone.

## Goal

- Animals stay where they were left, as they were: kind, look, place, facing, age (young ones keep growing up from
  where they were), across reloads and walks away.
- Animals are simulated only near the player; farther away they're frozen (not removed) and saved.
- A world doesn't fill up or empty out over time: herd spots used once, herds slowly reappearing where there are few.

## How Minecraft does it

- **Passive animals** (cows, sheep, pigs, chickens) **appear mostly with the world**: when a chunk is generated, a
  few groups by its biome. They're **persistent**: never removed, however far the player goes.
- **Saved with their chunk**: entities are stored per chunk (since 1.17 in their own files, `entities/r.x.z.mca`,
  next to the blocks' `region/`), with all their state (position, motion, rotation, health, age, colour, a sheep sheared
  or not, a name tag...). An entity belongs to the chunk it's in when that chunk is saved.
- **Only ticked near the player**: chunks within the *simulation distance* (a setting, by default 10 chunks of 16
  blocks) are ticked; beyond it entities stand still, and when their chunk unloads they're saved and removed from
  memory, back as they were when it loads again. An animal can't walk into a chunk that isn't ticked.
- **Babies grow up in 20 minutes** of being ticked (24 000 ticks): the age only runs near the player.
- **New ones are rare**: after generation, animals appear on grass only once in a while (every 400 ticks) and only
  while there are fewer than the cap near the player, so a field emptied by the player fills again slowly.
- **Hostile mobs** are the opposite: appearing in the dark all the time, they're removed at once beyond 128 blocks and at
  random beyond 32, and aren't kept (unless named or holding a picked-up item).

## Where things are now

- **The world worker** (`Entities` in `entities/entities.js`) owns the animals: it brings a herd at a random spot
  within `appearRadius` (40 blocks) of the player with none of its herd alive, up to `Settings.entities.count`, removes
  the ones farther than its removal radius (96 blocks), and forgets far columns' spots. An animal's state: its kind and look
  (`ENTITY_LOOKS` index), its body (`Player`: position, velocity, on ground), yaw, age, brain (the running behaviour and
  its data), its herd.
- **The save** (`save/`, docs/proposals/world-saving.md): an IndexedDB with two stores, `worlds` (the records: the
  player) and `chunks` (the changed chunks, whole, with a block palette), read whole at load (`loadChunks`), written by
  the world worker when the page asks and every `saveInterval`. A format version with conversions (`save/format.js`).

## Design

### 1. Animals saved per chunk column

A third store, **`animals`**, keyed `[world id, cx, cy]`: per chunk column (animals walk up and down; a column's
animals are few), a record:

```js
{ version, herds: [/* the spot indices used (their herds appeared once) */],
  animals: [{ kind: "sheep", look: "sheep", x, y, z, yaw, age, herd /* spot index or -1 */ }] }
```

- **By name**, not by index: the kind (`KINDS`), the look by its texture name, so adding a kind or a look doesn't
  shift saved ones (as the block palette does for blocks). An unknown kind or look is dropped (logged), as an unknown
  block is.
- **What isn't saved**: velocity, the brain's running behaviour and the walk (it starts idle: a pause on load isn't
  noticed), the id (given anew on load: ids are the worker's, sent to the clients only to tell animals apart).
- **The column an animal is in when it's frozen** owns it (its x, y); columns with no animals and no used spots aren't
  stored (or are deleted when they had some).
- A separate store, not in the chunk record: animals change all the time, blocks rarely; most columns with animals
  have no changed blocks (generated chunks aren't saved: world-saving.md), and a column's animals stand on several
  chunks' heights.

### 2. Simulated near the player, frozen beyond

- **A simulation distance** (`Settings.entities.simulationDistance`, in chunks, e.g. 4: 128 blocks; not beyond the
  chunks the worker has loaded, the animals need the blocks): the columns within it around the player are **active**,
  their animals ticked.
- **A column leaving it is frozen**: its animals taken out of the simulation (`Entities.#all`, the grid) into the
  column's record in memory, marked to be saved; a column entering it is **thawed**: its record's animals put back
  (from the store, read at load like the chunks, or from memory).
- **The border**: an active animal doesn't walk into a frozen column (`Senses.pickSpot` skips spots there; one pushed
  over it stops at it), so it can't fall off the simulated world; it can walk across active columns freely (its column
  is the one it's in when frozen).
- **No removing** animals far away: the removal radius goes (or stays only for kinds marked not persistent: later, hostile
  ones). `Settings.entities.count` becomes a cap on the active ones (no herds appearing above it), not the world's.
- **Age runs only while active**, as Minecraft's: a lamb left far away is still a lamb when the player comes back.
  (Or, cheaply, the frozen time added on thaw: the world's time is saved. Minecraft doesn't; a choice.)

### 3. Herd spots used once

- A spot's herd appears **the first time its column is active**, and the spot is marked used in the column's record
  (its index in `ChunkGenerator.herds(cx, cy)`, deterministic for the seed). Never again: the herd is now saved
  animals, wherever they go.
- The herds stop being tied to their spot (`#herdOf`, `alive`): what a herd still means is one look for it and its
  young (done as it appears).

### 4. Herds slowly reappearing

So that a world emptied by the player isn't empty for good: once in a while (e.g. every 20 s), if fewer than a cap
(e.g. 8) animals are active, a used spot in an active column with **no animals within 32 blocks** may bring a small
herd again (a chance, e.g. 1 in 10), out of the player's sight (farther than 24 blocks). Minecraft's rule in spirit;
numbers in `Settings.entities`.

### 5. Saving

- With the chunks: on `WorldSave` and every `saveInterval`, the world worker writes the changed columns' records
  (frozen since the last save, and the active columns: their animals as they are now) in the same transaction as the
  chunks, so blocks and animals are saved together (no sheep standing inside a wall saved before it).
- At load: the `animals` store read whole with the chunks (small: a few dozen bytes an animal), kept by column.
- **The store**: `DB_VERSION` 2 (`onupgradeneeded` adds `animals`); the format version stays 1 (an old world has
  no animals saved: its spots bring herds as for a new one).

## Order of work

1. Freezing and thawing by column (no saving yet): the simulation distance, the border, none removed far away, the cap on the
   active ones. Tests: an animal left far away is where it was when the player comes back; none crosses into a frozen
   column.
2. Herd spots used once, per column; herds slowly reappearing.
3. The `animals` store: the records by name, written with the chunks, read at load; unknown kinds and looks dropped.
   Tests: save and load round trip (a world's animals the same after a reload, in place, look, age), a renamed look
   dropped with a warning.
4. Docs: entities.md (appearing, "not saved"), world-saving.md (the third store).

## Open questions

- The simulation distance: the same as the chunks' (`retainDistanceFactor`) or smaller (fewer animals ticked: to be
  measured); Minecraft's is separate from the render distance.
- Age while frozen: run (the world's time) or stop (Minecraft).
- Several players later: active columns are the union around each.
- Leads and pens: a fenced herd should stay; nothing to do (they're saved where they are), but the rule for herds reappearing
  shouldn't refill a pen the player emptied (it doesn't: it needs a used spot with no animals within 32 blocks; a pen
  far from any spot never gets a herd again).

## Done

- **Freezing by column** (`Entities`): the simulated columns are those within `Settings.entities.simulationDistance`
  chunks (4, at most `world.renderDistance`) of the load center, worked out once a second; the animals in other
  columns are taken out of the simulation into a map by column (`Animal.freeze`: the brain back to idle, the body
  stopped), and put back when their column is simulated again and their ground and room are loaded (all of a
  column's, or none yet). None removed far away (the removal radius gone); `count` caps the simulated ones.
- **The border**: `Senses.ground` sees a column that isn't simulated as unloaded (no spot, no step there), and after
  each tick (moves and pushes) one outside is put back where it was (`Animal.stepBack`).
- **Age only while simulated** (Minecraft's way).
- **Drawn while frozen**: the snapshot sends the frozen ones within the render distance, standing still.
- Tests (`entities.test.mjs`): frozen far away, standing still, not ageing, sent within the render distance and not
  beyond, the same ones back; with one column simulated a herd pushed by a player never leaves it (it does without
  the border).
- **Herd spots used once** (step 2): a spot's herd appears the first time the player comes within `appearRadius` of it
  in a simulated column (and something stood there: else tried again), then the spot is used (`Herd.used`); the
  animals are animals like any after that. **Herds reappearing** (`Settings.entities.reappear`: every 20 s, while fewer
  than 8 are simulated, a 1 in 10 chance): a small herd (2 and a young one at most) at a used spot in a simulated
  column with no animal within 32 blocks, farther than 24 from the player.
- **The store** (step 3): `animals` in the IndexedDB (`DB_VERSION` 2), by `[world id, cx, cy]`: `Entities.save()` gives
  a record per column with animals or used spots (`{version, herds, animals: [{kind, look, x, y, z, yaw, age}]}`, the
  look by its texture's name) and the columns saved before that have neither now (deleted); written in the chunks'
  transaction on every save (`WorldStore.putChunks`). At load (`loadAnimals`, `Entities.load`) they're frozen, put back
  as their columns are simulated; the used spots kept for columns not asked about yet. A kind or look that's no more,
  or a record of a newer version, left out with a warning. Deleting a world deletes its animals.
- Tests: spots used once; reappearing (not in sight, at a used spot, not again with animals near); the round trip
  (the same animals in look, place, facing; ages as saved, running only near; the used spots not bringing herds again; a
  renamed look left out, warned; an emptied column deleted). The store checked in a real IndexedDB (headless Chrome):
  written with the chunks, read back, a column deleted, a world's records with the world.
