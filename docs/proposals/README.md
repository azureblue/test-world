# Proposals

Design notes for work that is planned but not started (or only partly done).
Each file describes the problem, the proposed design and a suggested order of work.

| Proposal | Status |
|---|---|
| [Tree placement and world features](tree-placement.md) | proposed, tree builder and climate placement done |
| [Rendering performance](rendering-performance.md) | partly done |
| [Worker pipeline: world worker as coordinator](worker-pipeline.md) | partly done: protocol, scheduler, world worker owning edits and simulation, generator pool; next: light and meshing in workers |
| [Water flow](water-flow.md) | done: levels, source and flowing water; slopes and cost later |
| [Block models and orientations](block-models.md) | turned cubes (trunks along x, y), models of boxes in sixteenths with their own mesh and pass, light from models: the torch, fences (connecting parts, every wood, exact collision boxes), doors (two cells high, a hinge) done |
| [Block state: properties in the block value](block-state.md) | done: the value's bits rearranged (one state field), properties (`state` in blocks.json), the fence gate |
| [Entities: animals, the sheep first](entities.md) | in progress: the sheep in the world worker (the player's body, a brain, eating grass), grass growing back (random ticks), drawing |
| [Saving animals](saving-animals.md) | done: simulated near the player and frozen beyond, herd spots used once, herds slowly reappearing, saved per chunk column with the chunks |
| [Multiplayer: a second player in the same world](multiplayer.md) | step 1 done: the world server and a client worker (meshing); next: binary messages, a Node server by address, binary messages, chunks without meshes, a load center per player, players as entities |
| [Day and night: the sun, the moon, the stars](day-night.md) | done: the time of day (sky.dayLength), one twilight band, the light as three sources added up, the moon on the sun's path, stars, each sky part switchable |
| [Water depth: how deep the water looks](water-depth.md) | done: the light dims, the surface's colour by the depth below, seeing into it (MSAA) |
| [Water Fresnel: real face normals](water-fresnel.md) | proposed; now the sides follow the top |
| [Water seams: no pixel between water faces](water-seams.md) | proposed: water quads a little larger, a stencil so they don't blend twice |
| [Block definitions and climate tints](block-definitions.md) | steps 1, 2 done: `blocks.json`, run-time mesher table, textures composed at load (colour ops, spruce); climate tints and the layer budget proposed |
| [World saving and multiple worlds](world-saving.md) | steps 1..4 done: whole chunks with a block palette, IndexedDB, world record, format versions, menus; water state and the generator snapshot next |
| [Lighting: sky light (8 levels), block light (16)](lighting.md) | done: light bits, vertex light, shader, the light pass, edits; particles, plants; water: dims the light with depth, its faces lit; day and night |
| [Shaped blocks: slabs and stairs](shaped-blocks.md) | done: any octants (slabs, stairs, corners, octants as a shaped item's variants, merged), bits, meshers, collision with 45° ramps, ray cast, placement, outline, icon, AO, light by open quarters, waterlogging |
| [Shaped blocks' water: a second plane of block state](shape-water-plane.md) | proposed: per-octant water levels stored, shapes feeding shapes |
| [Mixed materials: a block per octant](mixed-octants.md) | proposed: materials by octant in a second plane, a per-chunk palette |
