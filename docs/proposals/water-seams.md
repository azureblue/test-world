# Water seams: no pixel between water faces

## Problem

Far away, looking over open water, single pixels of the sky flicker on the water's surface. The main mesher merges
water faces into rectangles; where one rectangle's edge meets the corners of smaller ones beside it (a T-junction), the
GPU rounds the vertices of the two sides differently, and a pixel (a sample, with MSAA) can fall between them. Through
it the view goes under the surface at a flat angle, often past the loaded sea floor: the sky shows.

It happened before the water's depth too, rarely. Now it's easier to see: the water faces merge only where their light
and the depth at their corners match (more strips, more T-junctions: near shores, on slopes, under overhangs), and deep
water is darker, so a sky-coloured pixel stands out. More MSAA samples hide it partly (`render.antialias`).

## Tried

Every water quad a little larger, by a share of its distance (a tenth of a pixel; its corner from `gl_VertexID % 6`,
water quads written v0 v1 v2, v0 v2 v3, pushed out along its edges by direction: two small tables in the vertex
shaders, `water.vert` and `water_depth.vert` alike). 0.0001 of the distance closed most gaps, not all; 0.0005 closed
them, but where two quads overlap the water is blended twice: faint darker lines along the faces' edges. Left out until
B (which needs the overlap).

## Options

**A. The overlap alone** (0.0002–0.0003) with antialiasing on: rarer gaps, the lines barely visible. A compromise.

**B. Blend each pixel once (stencil). Proposed.** The water's colour pass marks the pixels (samples) it draws in the
stencil buffer and skips marked ones, so overlapping quads don't blend twice and the overlap can close every gap.

- The depth pre-pass on (`water.prepass: "depth"`): the nearest water face is the one a pixel gets (depth `LEQUAL`),
  then the stencil drops the overlap's second one at the same depth. Without it the first water face drawn would win,
  even a farther one.
- A stencil buffer: the multisampled framebuffer's depth as `DEPTH24_STENCIL8` (and its depth copy for the water's
  depth, `MultisampleTarget.copyDepth`: a blit needs the same format), the canvas's (`stencil: true`) without it;
  cleared with the depth each frame.
- The colour pass: `stencilFunc(EQUAL, 0, 0xff)`, `stencilOp(KEEP, KEEP, INCR)`; the overlap (see Tried), about 0.0005.

Cost: the water drawn twice (the pre-pass, depth only), the stencil's clear and test. Water is a small part of a frame.

**C. No T-junctions in the mesher.** Where a merged face's edge touches the corners of smaller ones, split the edge at
them (the face as a fan of triangles through those points): watertight without any overlap, no cost when drawing. The
most correct, and the most work: the main mesher's merging would have to know the neighbouring rectangles' corners.

## Order

1. B: the overlap, the stencil buffer, the colour pass's stencil test, the pre-pass on with water.
2. If the pre-pass costs too much: C for the water's top faces (most of the gaps).
