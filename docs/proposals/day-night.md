# Day and night: the sun, the moon, the stars

Status: done. The time of day decides the sky, the light and the faces' shading; with `sky.dayLength` the sun goes
round. All of it lives in one class, `DayCycle` (`src/sun.js`); the renderer only uploads what it works out.

## The time of day

- **The sun's path.** `sky.sunElevation`, `sunAzimuth` are the sun's noon position, its highest. With `sky.dayLength`
  (seconds of a whole day; 0: the sun stays there) it goes round a circle about the sky's pole, as on Earth
  (`sunPath` in `sun.js`). `sky.dayShare` is the share of the day it's above the horizon: 0.5 a great circle through
  noon and the horizon's two points across it (as far below at midnight as up at noon); longer days raise the circle
  towards the pole by the declination δ (cos of half the day above the horizon = −tan φ tan δ, the pole at the
  latitude φ = 90° − the noon height + δ), the noon height staying. The default 0.6, the sun at 40° at noon: up 60% of
  the day, full daylight 49%, full night 27% (the sun down to −20° at midnight); 0.7: no full night (white nights).
- **The moon** is on the same path (turned back about the pole), `sky.moonOffset` degrees behind the sun (180: opposite, up at night),
  `sky.moonDrift` more each day (12, about the real moon's: it moves among the stars and rises later each day, the
  cycle of its phases) and `sky.moonTilt` degrees off the path (the real moon up to 5).
- **The stars** turn about the pole with the sun (the sky's frame: towards the sun across the pole, along its path, the
  pole), so they rise and set like the sun; the sun stays put among them, the moon drifts.

`DayCycle.advance(seconds)` (the game loop, per frame) moves the time on; `set(elevation, azimuth)` places the sun and
works out everything else. `WorldRenderer.setDayCycle(day)` uploads it; `World.brightnessAt` (particles) reads its sky
light. Without a day length it runs once, at load.

## One band for every change

Everything changes across `sky.twilight` degrees (10) either side of the horizon:

- the sky's colours: the night's (`sky.night`) below it, the sunset's (`sky.sunset`) at the horizon, the day's
  (`zenithColor`, `horizonColor`) above it; the fog (and the clear colour) takes the horizon's;
- the sun's colour from the sunset's to the day's; its glow reaching down to the horizon at sunset (terrain against it),
  fading out towards the horizon by day (where the sky has to stay the fog's colour), gone at night;
- the sky's light from `light.night.sky` to `light.day.sky`; the day's dimmed in the evening (and the morning): from
  `sky.evening` degrees up (30) to `light.day.evening` of it (0.7) at the horizon;
- the sun's light from none at the horizon to all of it `twilight` degrees up, the moon's the same by its own height
  (and only at night);
- the stars coming out after sunset (all of them `twilight` degrees below).

The moon by day is pale (30%), without glow or light; below the horizon it's gone.

## The light: three sources added up

What a face shows in open sky, by its direction, at most 1:

```
sky  × (1 − light.faces × (1 − n.z) / 2)     up 1, sides 1 − faces / 2, down 1 − faces
+ sun  × max(cos to the sun, 0)               light.day.sun
+ moon × max(cos to the moon, 0)              light.night.moon
```

(ten directions: the six, the two diagonals and their other sides: a plant's quad shows the side facing the camera,
`x_quads.vert`, bit 31 of its vertex telling which diagonal; lit from behind it's the shaded side; softer: the sun's
and the moon's cosine wrapped round, 1 − ((1 − cos) / 2)³: nearly all lit edge-on, dark only facing away, and only
`light.plants` (0.7) of it, the rest the up face's, the ground they grow on). Adding light never
darkens a face: no scaling afterwards.

The shaders get it in two parts, so caves and water stay consistent:

- **`cam_sun`** (in the Camera block): the sky light's strength, chosen so that full sky light (level 15) is as bright
  as an up face here, `falloff^(7 (1 − cam_sun))`; no darker than sky light 0 (a cave). Every sky-lit thing scales
  by it: the cubes, plants, water, particles (`World.brightnessAt`), the water fog.
- **`norm_to_light_map`** (the cubes' vertex shader): each face relative to that. Above 1 on a face brighter than an up
  one (the sun or the moon low). Looked up per vertex, passed on flat.

Defaults: `light.day: { sky: 0.75, sun: 0.45, evening: 0.7 }`, `light.night: { sky: 0.12, moon: 0.12 }`, `light.faces: 0.4`.
Seen (top, front, left, back, right, bottom) over a day (the sun at 40° at noon, azimuth 120, `dayShare` 0.6, the moon
opposite):

| | |
|---|---|
| noon | 1, 0.90, 0.77, 0.60, 0.60, 0.45 |
| afternoon (the sun 16° up) | 0.78, 0.79, 0.52, 0.52, 0.86, 0.39 |
| evening (the sun 9° up) | 0.63, 0.63, 0.46, 0.46, 0.84, 0.34 |
| sunset (the sun 1° up) | 0.40, 0.30, 0.39, 0.33, 0.32, 0.22 |
| the moon low (the sun −11°) | 0.18, 0.11, 0.20, 0.10, 0.10, 0.07 |
| midnight (the sun −20°) | 0.20, 0.18, 0.14, 0.10, 0.10, 0.07 |

Block light (lamps) doesn't change with the time of day: they stand out at night.

## The sky shader

`sky.frag`, only on the pixels no block covers:

- **The gradient**, horizon to zenith.
- **The stars:** a cube map made once (`SkyRenderer`: `sky.stars.size` degrees a texel, `share` of them a star, most
  faint, each with a twinkle phase), looked up in the sky's frame; one fetch, skipped by day. Twinkling
  (`stars.twinkle`): two sine waves in each star's phase, more low in the sky (the light through more air).
- **The sun and the moon:** both glows (`pow` each), and the disc of the nearer one (they never overlap): the
  direction projected onto the plane facing it, cut into square pixels the sun's size, blocky like the blocks.

Each part is compiled in only when on: `sky.drawSun`, `drawMoon` (they light the world either way),
`stars.enabled` (no texture either), `stars.twinkle.enabled`. With all off the shader is the gradient alone.

## Cost

- GPU: one multiply per vertex for `cam_sun`; the face shading per vertex, as cheap as the constant table was. The sky:
  two `pow`, one disc, a texture fetch and two `sin` at night, per sky pixel; less with parts switched off.
- CPU: with a day length, `DayCycle.set` and a few small uniform and buffer updates per frame: under 1 µs, no garbage
  (the colours parsed once, the sun's path worked out only when its settings change, the results in arrays reused).
  Nothing is remeshed: the light pass's levels don't depend on the time of day.

## Later

- Moon phases: the lit part of the disc by the angle between the sun and the moon (`moonDrift` already gives the
  cycle).
- A coloured light at sunset and at night (warm, blue): the faces' shading would need a colour, not one number.
