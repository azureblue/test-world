# Water depth: how deep the water looks

Status: done. Three effects, each simple; `scenarios/sea.js` shows them (a sloped floor to 24 deep, an overhang, a
pillar).

1. **Things under water get darker with depth:** the light dims (`Settings.light.water`, see
   [Lighting](lighting.md#water-dimmed-by-depth-done)). The floor, the pillar's sides, plants.
2. **The sea's surface colour shows how deep it is:** the same from every view, also where nothing behind it is
   loaded (the horizon).
3. **Shallow water is clear to look into, deep water opaque:** by how much water the view goes through.

## 2. The surface's colour by the depth below

The light pass counts the water cells at and below each water cell in its column (at most 15: the region reaches 15
below the chunk) and writes them after the light (`water_depths`, `out`'s second half; `lighting.js` hands that bigger
array to the mesher only when there is water). The main mesher sums the 4 cells' depths around each corner of a top
face (0..60, `water_top_depths`) into bits 50..55 of the water vertex. Faces merge only where those match, like the light.

`water.frag` multiplies the colour by `mix(scale, 1, exp2(-depth / halfDepth))` (`Settings.water.deepColor`, defaults
halfDepth 6, scale 0.4): half way to `scale` after 6 blocks. One `exp2` per pixel.

## 3. Seeing into the water

Before the water is drawn, the scene's depth is copied to a texture (`MultisampleTarget.copyDepth`, a blit). Per
pixel the water shader turns both depths into eye distances and finds the water the view goes through to what's behind:

```
through = max(behind - here, 0) * distance / here      // along the view ray, not just eye depth
clear   = exp2(-through / halfDepth)                    // what's behind still showing
rgb    += (1 - a) * (1 - clear) * deepColorScale * rgb  // the rest is deep water's colour
a       = 1 - (1 - a) * clear
```

So the surface's own share (its alpha, Fresnel) doesn't change; only what it lets through fades into deep water. A
pillar standing up to the surface is clear near it, the floor beside it far down is not: no lit column through deep
water. The sky behind (depth 1, far) counts as very deep.

`Settings.water.depth` (defaults halfDepth 5, deepColorScale 0.6). Compiled in as `WATER_DEPTH`.

- **Only with MSAA** (`render.antialias` >= 2): the depth copy needs the renderer's own framebuffer. Without it, 1 and
  2 still work; the water looks as before.
- **Not under water** (`u_water_depth` 0): the underwater fog does it there.
- **Cost:** one depth blit per frame and a texel fetch, two divisions and an `exp2` per water pixel.

## Known issue

Merging by depth makes more, smaller water faces (68 → 354 quads in the sea scene), so more T-junctions, and deep water
is darker: the single sky-coloured pixels between faces stand out more. See [Water seams](water-seams.md).
