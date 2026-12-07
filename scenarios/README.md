# Scenarios

Scenes to look at in a normal browser tab, to check something by eye or try it out: open
`scenarios/index.html?name=pool` from the local server (the same one as for `index.html`); `scenarios/index.html`
alone lists them, with links and their descriptions (the names in `list.json`: add a new one there). A scenario
starts the game small (render distance 3 by default), so it loads in seconds and costs little CPU. Automated tests are
in `test/`.

A scenario module (`scenarios/<name>.js`) exports:

- `description`: what it is, for the list.
- `world(seed)`: the scene, built in the world worker as the world's generator (with the world's seed): a `SceneGenerator`
  (`src/gen/sceneGenerator.js`) with `fill(x0, y0, z0, x1, y1, z1, block)` and `set(x, y, z, block)` in the game's
  coordinates (x, y on the ground, z up), blocks as values or `BLOCK_IDS` names, and `herd(x, y, size, kind, young)`:
  animals appear there (`"sheep"` with `young` lambs, `"cow"`; docs/proposals/entities.md; only where the scene says).
  `new SceneGenerator()` starts from an empty world, `await SceneGenerator.over("flat", seed)` from a generator of the
  registry. The scene is there before the chunks load,
  and like any generator it's the same every time.
- `settings` (optional): setting paths and values for this scenario, e.g. `{ "world.renderDistance": 4,
  "water.flow.enabled": false }`.
- `run(game)` (optional): what happens once the game runs, with a `TestGame` (`testGame.js`): `setPosition(x, y, z)`
  (feet), `lookAt(x, y, z)`, `fly(noclip)`, `walk()`, `set` and `fill` (changes while it runs, like the player's;
  they wake the water flow), `block(x, y, z)`, `await ready()` (chunks loaded, the world worker quiet),
  `await wait(seconds)`, and `world`, `player`, `camera`.

The page keeps the `TestGame` in `window.testGame`, for the console.

| Scenario | What |
|---|---|
| `sheep` | herds of sheep with lambs on flat grass: in the open, in a fenced pen, on a platform a block high next to one two high; a herd of cows; a trench with a dead end, a wall; walk into them |
| `pool` | a pool dug in flat ground, a rock slab over one end, plants in the water |
| `waterfall` | a rock pillar on flat ground, a water source placed on top once loaded |
| `landscape` | the default terrain from above, towards the horizon (fog, sky) |
| `trees` | every tree species (`src/gen/trees/`), a few seeds of each, on flat grass |
| `dig` | flat rock and a whole chunk of solid rock on it, to dig tunnels into (the light in them) |
| `shapesWater` | shaped pieces in a pool (slabs, stairs, corners, octants): waterlogged at the surface, under water, and put in dry (the flow fills them); the water around them by octants |
| `stairs` | stairs on flat grass: a ring around a platform (outer corners), a ring around a pit (inner corners), a staircase up to a landing |
| `stairsRoom` | a closed room lit by a lamp, a row of stairs ending next to a column of stairs: where a stair's L-shaped side meets the tall side of the next (the AO at x 10, y 6, z 1.5) |
| `sea` | water depth: a sea floor sloping from the shore to 24 blocks deep, an overhang over the shallows, a pillar in the deep; the light dims under water (`light.water`) |
| `forest` | a benchmark: a dense forest everywhere (trees 5 blocks apart, species in patches), seen from above the canopy towards the horizon, render distance 8, the view fixed (`&controls.enabled=true` to move); compare the frame rate across settings in the URL, e.g. `&render.cutoutDistance=0`, `&render.cutoutLeaves=false` |
