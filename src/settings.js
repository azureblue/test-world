/**
 * All tunable settings in one place. Plain data only (JSON-compatible); values derived from them are computed where
 * they're used (for example the fog uniforms in fog.js).
 *
 * Any value can be overridden with a URL parameter named by its path, applied when this module is first imported:
 *   ?world.generator=trees&camera.far=123&debug.overdraw=true&sky.horizonColor=#add9fa
 * The text is read as the type of the default value: a number, true/false, a string (quotes optional), an array
 * (comma separated, or JSON) or a colour (#rrggbb, #rrggbbaa, or numbers). Unknown paths and values that don't fit are
 * reported and ignored. A # in a value works as it is (the app uses no URL fragment, see urlParams).
 */
export const Settings = {
    world: {
        // the saved world to play (save/worldStore.js; the world menu opens one with it); "": a world that isn't
        // saved, made from generator and seed
        id: "",
        // without an id: the world menu first (choose, create a world); false: straight into an unsaved world (tests)
        menu: true,
        // seconds: a saved world's changed chunks and the player are saved this often, and when the page is hidden;
        // 0: only from the menu (Esc: save, save and quit)
        saveInterval: 0,
        // chunk generator, see gen/registry.js; a saved world has its own
        generator: "climate",
        // the world's seed (an integer): every generator and scenario takes it; a saved world has its own
        seed: 1,
        // the client worker (worker/clientWorker.js) meshes with the fast, unoptimized mesher
        fastMesher: false,
        // in chunks; chunks are loaded and drawn within this distance
        renderDistance: 8,
        // loaded chunks are kept until they're this many times the render distance away
        retainDistanceFactor: 2,
        // seconds: a chunk changed in the world worker (edits, flowing water) is sent again at most this often
        chunkUpdateInterval: 0.1,
        // slow changes (docs/proposals/entities.md): each tick the world worker looks at the top of this many random
        // columns within radius blocks of the load center: dirt seeing the sky next to grass grows grass, grass under a
        // solid block turns to dirt
        randomTicks: { enabled: true, radius: 48, columnsPerTick: 8 },
        // workers generating chunks for the world worker (docs/proposals/worker-pipeline.md), in parallel, off its
        // thread (its simulation, the animals smooth meanwhile); -1: the cores less 2 (1..4); 0: none, generated in the
        // world worker
        generatorWorkers: -1
    },

    render: {
        // MSAA, samples per pixel (the GPU's highest count up to it; 0 or 1: off): smoother edges; it costs memory
        // bandwidth, on integrated GPUs a lot, most over leaves (their many edges); 2 costs about half of 4
        antialias: 2,
        // temporary, to compare: the browser's own MSAA (its sample count, 4 in Chrome) instead of the renderer's
        // multisampled framebuffer; antialias is then ignored
        browserMsaa: false,
        // with antialias: the cutout leaves' alpha decides the samples covered instead of the alpha test (meant for
        // softer far leaves; with the nearest filtered textures hardly visible, no faster)
        alphaToCoverage: false,
        // leaves with holes (their "cutout" textures in blocks.json): drawn in their own alpha tested pass, the
        // faces behind and between them too; off: opaque leaves (fewer faces, no alpha test)
        cutoutLeaves: true,
        // with cutoutLeaves: the leaves covered on all sides (inside a canopy) are cutout too; off: they're opaque, so
        // looking through the outer leaves ends at the canopy's core (fewer layers per pixel)
        cutoutBuriedLeaves: false,
        // blocks: chunks whose centre is farther from the camera draw their leaves opaque (no alpha test, the ones
        // behind hidden before shading; a chunk's leaves switch as it crosses it); Infinity: never, e.g. 48 to use it
        cutoutDistance: Infinity,
        // the block textures far away (minified): "nearest" one mipmap level per pixel (its switch to the next is a
        // line across the ground), "blend" the two nearest levels blended by distance (no line; still the nearest texel
        // in each, as crisp; two texture reads), "linear" also the texels blended (softer, the least shimmer; a line
        // where it starts, the near textures nearest filtered: the pixels' look up close)
        mipmaps: "blend"
    },

    // sky and block light, 16 levels (0..15) each (docs/proposals/lighting.md)
    light: {
        // sky light level l's brightness is falloff^(7 (15 - l) / 15): 0.75 makes level 0 (a cave) 0.13 of full light
        falloff: 0.75,
        // the light in open sky, three sources added up (sun.js: DayCycle), changing across sky.twilight: by day the
        // sky's and the sun's (times the cosine to it, on the faces turned towards it); at night the sky's and the
        // moon's (the same); an up face under the sky alone shows sky, at most 1 in all; evening: the share of the
        // day's sky light left with the sun at the horizon (dimming from sky.evening degrees up)
        day: { sky: 0.75, sun: 0.45, evening: 0.7 },
        night: { sky: 0.12, moon: 0.12 },
        // how much darker the sky makes the down faces than the up ones (half that on the sides)
        faces: 0.4,
        // how much a plant's quads are shaded by their side (softly: nearly all lit edge-on, dark facing away); the rest
        // they're lit like the up faces, the ground they grow on (0: no shading)
        plants: 0.7,
        // off: no light computed, full sky light everywhere (the light pass costs time per chunk)
        enabled: true,
        // water dims the light: under open sky levelsPerBlock levels less per block of water above (0: water as air;
        // at most 2), down to minLight; spreading into water costs as much more (mesh/cpp/light.cpp)
        water: { levelsPerBlock: 2, minLight: 4 }
    },

    camera: {
        // world position of the eye: x, y on the ground, z up (the player's feet are eyeHeight below)
        startPosition: [2, 2, 2],
        // degrees; yaw 0 looks along +x, 90 along -y (clockwise seen from above); pitch is up/down, -89..89
        startYaw: 0,
        startPitch: 0,
        // vertical, degrees
        fieldOfView: 64,
        near: 0.1,
        // the far plane: past the terrain (world.renderDistance) and the clouds (clouds.distance), so neither is cut off
        // (the depth's precision is set by near, hardly by far)
        far: 1000,
        // degrees per pixel of mouse movement
        mouseSensitivity: 0.2
    },

    simulation: {
        // ticks per second; everything that changes the world over time (player physics, flowing water, block
        // updates) runs per tick, rendering runs per frame
        tickRate: 60,
        // more ticks due in one frame (after a stall, a hidden tab) are dropped: the simulation slows down instead
        maxTicksPerFrame: 10,
        // draw the camera between the last two ticks; without it movement judders when ticks and frames don't line up
        interpolate: true
    },

    player: {
        // "walk" (gravity, jumping, swimming in water) or "fly" (free movement)
        mode: "walk",
        // the body is a box: width x width x height, the feet at the bottom centre
        width: 0.6,
        height: 1.88,
        // camera height above the feet; at least the near plane's reach (camera.near to its corners: about 0.16 at the
        // default field of view) below the top (height), or against a ceiling the camera sees through it
        eyeHeight: 1.7,
        // the box always stays this far from blocks it touches, in blocks (> 0: no exact contact, no float trouble)
        skin: 0.001,
        // a block can be placed into the body if it lifts the player onto it by at most this much, in blocks: near the top
        // of a jump (one block per jump), floating in water; not when standing
        placeLiftMax: 0.5,
        // how fast such a block pushes the player up onto it, in blocks per second
        placeLiftSpeed: 4,
        // physics steps per second at least: a tick is split into substeps no longer than 1 / physicsRate, so jumps and
        // collisions behave the same at any simulation.tickRate
        physicsRate: 120,
        walk: {
            // blocks per second
            speed: 4.3,
            sprintMultiplier: 1.3,
            // how fast the speed changes, blocks per second², on the ground and in the air (in the air enough to steer a
            // jump: a stop from walking in ~0.3 s, a jump lasting ~0.65 s; landing on a fence's post, a block up)
            groundAcceleration: 50,
            airAcceleration: 15,
            // blocks per second²; with jumpSpeed 8.1 a jump reaches ~1.27 blocks and lasts ~0.65 s (at physicsRate 120)
            gravity: 25,
            jumpSpeed: 8.1,
            // seconds; holding jump, the next jump starts at the earliest this long after the last one (a new press
            // jumps at once)
            jumpCooldown: 0.5,
            // walking on the ground, a step up or down of at most this (a slab's 0.5, with some to spare) is a 45° ramp
            stepHeight: 0.55,
            maxFallSpeed: 78
        },
        swim: {
            // the player swims (swim physics, swim speed) while the point this high above the feet is in water
            enterHeight: 0.1,
            // the floating point, as a fraction of the height: swimming up pushes only while it is under the surface,
            // so the player floats with it at the surface; 0.73 keeps the eye ~0.3 above the water
            depthFraction: 0.73,
            // with jump held the player rises at depth * floatStiffness (1/s; depth of the floating point under the
            // surface, at most upSpeed), so it slows down near the surface and settles there smoothly
            floatStiffness: 4,
            // sinking back while the floating point is above the surface
            floatSinkSpeed: 1,
            // floating at the surface (the floating point within bobRange of it) the view gently rises and sinks:
            // bobHeight up and down (blocks), one wave per bobPeriod (seconds), fading in and out over bobFade
            // (seconds); only the camera moves, not the body
            bobHeight: 0.1,
            bobPeriod: 1.4,
            bobFade: 0.5,
            bobRange: 0.3,
            speed: 2.5,
            sprintMultiplier: 1.5,
            acceleration: 12,
            // sinking without input
            gravity: 5,
            // vertical speed with jump held / the down key held
            upSpeed: 3.5,
            downSpeed: 3,
            maxSinkSpeed: 3,
            // climbing out: with jump held against a wall near the surface (the point exitDepth above the swimming point
            // is out of the water) the player hops onto it if its top is at most exitMaxRise above the feet; the hop
            // lifts the feet exitClearance over the edge. 1.8 lets the player out onto a bank at the water's level
            // (~1.45 above the feet when floating), not one block higher
            exitDepth: 0.5,
            exitMaxRise: 1.8,
            exitClearance: 0.2
        },
        fly: {
            speed: 20,
            sprintMultiplier: 3,
            // collide with blocks (and with chunks that aren't loaded yet, which count as solid); false passes through
            // terrain (noclip), toggled with controls.toggleNoclip
            collide: true
        }
    },

    // animals (docs/proposals/entities.md), simulated in the world worker
    entities: {
        enabled: true,
        // how far the player may be in an animal's box (blocks): pushed out past it; that lean pushes the animal away,
        // at most shoveSpeed (blocks per second): the player pushing one is held back to it (docs/proposals/entities.md,
        // bumping into each other)
        lean: 0.15,
        shoveSpeed: 1,
        // the animals (docs/proposals/saving-animals.md): simulated in the chunk columns within simulationDistance
        // chunks of the load center (at most world.renderDistance), frozen beyond (kept, standing still, drawn within
        // the render distance); a herd at a time at a herd spot within appearRadius blocks (gen/herds.js) while fewer
        // than count are simulated
        count: 10,
        appearRadius: 40,
        simulationDistance: 4,
        // each herd spot brings its herd once; then, every interval seconds while fewer than below are simulated, with
        // a chance, a small herd again at a used spot with no animal within clear blocks, farther than hidden blocks
        // from the player (out of sight): a world emptied doesn't stay empty
        reappear: { interval: 20, below: 8, chance: 0.1, clear: 32, hidden: 24 },
        // each kind (entities/kinds.js): the body (as the player's: width, height, eyeHeight; walking speed, blocks per
        // second); grazing: the chance of starting to when it stops on grass, seconds head down; the chance it takes a
        // step a block up or down when every way it looked at has one (a flat way taken if there's any: it keeps to its
        // level; never a wall or a bigger drop)
        sheep: { width: 0.9, height: 1.3, eyeHeight: 1.1, speed: 1.2, eatChance: 0.3, eatTime: 2, stepChance: 0.1 },
        // a lamb: as near as this (blocks) to a grown sheep, walking to one when farther; grows into a sheep after growUp
        // seconds
        lamb: { width: 0.6, height: 0.95, eyeHeight: 0.8, speed: 1.3, stepChance: 0.1, near: 4, growUp: 1800 },
        cow: { width: 0.9, height: 1.4, eyeHeight: 1.25, speed: 1.0, eatChance: 0.35, eatTime: 3, stepChance: 0.1 },
        // a calf: as a lamb, near a grown cow
        calf: { width: 0.6, height: 1.0, eyeHeight: 0.85, speed: 1.1, stepChance: 0.1, near: 4, growUp: 1800 }
    },

    controls: {
        // false: the mouse doesn't turn the camera, the movement keys and the mouse buttons do nothing (a fixed view, to
        // measure the frame rate: scenarios/forest.js); the other keys (stats, pause, ...) still work
        enabled: true,
        // KeyboardEvent.key values (letters lower case)
        forward: "w",
        back: "s",
        left: "a",
        right: "d",
        // jump; flying: up; swimming: up
        jump: " ",
        // flying: down; swimming: down
        down: "Shift",
        sprint: "Control",
        toggleFly: "f",
        toggleNoclip: "n",
        pause: "p",
        // the inventory: blocks dragged onto the item bar
        inventory: "e",
        // a shaped item's next variant (the piece it places: slab, stairs, corners, an octant); held, the mouse wheel
        // goes through them
        variant: "v",
        // the next level of stats (debug.statsLevel)
        stats: "Tab"
    },

    // on-screen controls for touch screens (touch.js): a joystick (the left part of the screen: pushed a little walk,
    // far run), dragging elsewhere looks around, a tap jumps; buttons: break, use (place, open), jump (twice
    // quickly: fly); played fullscreen, leaving it opens the menu (the inventory is there)
    touch: {
        // "auto": on a phone or tablet (a touch screen with no precise pointer), "on", "off"
        enabled: "auto",
        // degrees the camera turns per CSS pixel dragged
        lookSensitivity: 0.3,
        // CSS pixels: the joystick's radius; pushed further than this share of it: running (player.walk.speed), less:
        // walking at walkSpeed of it
        joystickRadius: 56,
        runBeyond: 0.75,
        walkSpeed: 0.5,
        // flying with the joystick: this share of player.fly.speed (the joystick has no "a little": it's full or none)
        flySpeed: 0.5,
        // a touch not dragged further than this (CSS pixels): a tap, a jump held this many seconds
        tapDistance: 10,
        tapJumpTime: 0.15,
        // CSS pixels: a touch starting this near an edge of the screen (where the phone's bars are swiped in) and
        // pulled inward further than tapDistance, or taken by the system, leaves fullscreen: the menu, the phone's
        // bars staying; 0: off
        edgeExit: 16,
        // seconds: the jump button pressed again within it: fly on or off
        doubleTapTime: 0.3,
        // the canvas drawn at the screen's own pixels (devicePixelRatio: sharp) up to this many per CSS pixel; a phone's
        // GPU at 3 is often too slow; lower (1, 1.5) for speed
        maxPixelRatio: 2
    },

    interaction: {
        // how far blocks can be selected, in blocks
        reach: 5,
        // the blocks in the bar at the bottom at the start (keys of BLOCK_IDS, 10 slots, the ones not given empty; a
        // saved world keeps its own); the selected one (mouse wheel, 1..9, 0) is placed with the right mouse button;
        // changed from the inventory (controls.inventory)
        itemBar: ["DIRT_GRASS", "DIRT", "ROCK", "SAND", "GRAVEL", "TREE_TRUNK", "TREE_LEAVES", "WATER", "GRASS_SHORT_0", "LAMP"]
    },

    // fragments of broken blocks (world/particles.js): small squares of the block's texture, facing the camera
    particles: {
        enabled: true,
        // fragments per broken block
        perBlock: 24,
        // alive at most (more aren't made)
        max: 4096,
        // in blocks (the patch of the texture they show is as big)
        minSize: 0.06,
        maxSize: 0.16,
        // seconds, each one's between
        minLifetime: 0.85,
        maxLifetime: 1.95,
        // blocks per second: out from the block's centre, and up
        speed: 1.5,
        upSpeed: 3,
        // blocks per second squared
        gravity: 20,
        // the speed kept when bouncing off a block
        bounce: 0.3,
        // how fast they stop sliding on the ground, per second
        groundFriction: 8
    },

    sky: {
        // the sky's colour straight up and at the horizon (and below it); terrain fades into the horizon colour (the
        // fog's), so the far world reads as haze, with the sky going on above it
        zenithColor: "#4d8ff2",
        horizonColor: "#add9fa",
        // where the sky is the zenith colour: the view direction's height, 0 at the horizon, 1 straight up
        gradientHeight: 0.5,
        // the sun, in degrees: height above the horizon, direction around it (like the camera's yaw: 0 towards +x, 90
        // towards -y), radius
        sunElevation: 40,
        sunAzimuth: 120,
        sunSize: 2,
        // the sun is blocky: this many square pixels across its radius (more: rounder)
        sunPixels: 4,
        sunColor: "#fff5d6",
        // off: the sun, the moon not drawn (their discs and glows not in the sky's shader); they light the world either
        // way
        drawSun: true,
        drawMoon: true,
        // the moon: colour, radius in degrees (its pixels the sun's size)
        moonColor: "#c4cad6",
        moonSize: 1.6,
        // where the moon is: on the sun's path, moonOffset degrees behind the sun (180: opposite, up at night), moonDrift
        // degrees more each day (the real moon about 12: rising later each day, its phases' cycle), moonTilt degrees
        // off the path (the real moon up to 5); pale by day, its glow and light only at night
        moonOffset: 180,
        moonDrift: 12,
        moonTilt: 0,
        // the glow around the moon: strength and how far it reaches, in degrees (as sunGlow)
        moonGlow: 0.25,
        moonGlowSize: 12,
        // the stars, coming out after sunset (gone twilight degrees before it), turning with the sun: brightness, the
        // share of the sky's cells that are a star, a cell's size in degrees (square, like the sun's pixels); twinkling:
        // each dimmed by up to amount (all of it at the horizon, half overhead), two waves at speed (radians per second)
        // and 1.6 times it, in its own phase; off (enabled, twinkle.enabled): not in the shader (no stars: no texture)
        stars: {
            enabled: true, brightness: 0.5, share: 0.001, size: 0.2,
            twinkle: { enabled: true, amount: 0.6, speed: 2 }
        },
        // seconds of a whole day: the sun goes round from noon (sunElevation, sunAzimuth: its highest) through sunset;
        // 0: it stays
        dayLength: 1000,
        // the share of the day the sun is above the horizon, 0.5..0.95: its path a circle about the sky's pole, raised
        // towards it for longer days (as in summer: sun.js, sunPath); 0.5: as far below the horizon at midnight as up
        // at noon
        dayShare: 0.64,
        // the glow around the sun: strength (added to the sky) and how far it reaches, in degrees (where it's 10%)
        sunGlow: 0.35,
        sunGlowSize: 20,
        // degrees either side of the horizon where day turns to night (sun.js: DayCycle): the sky's colours, the sun's
        // and the moon's light fading in from the horizon, the sky's light (Settings.light.day, night)
        twilight: 10,
        // the evening: below this height (degrees) the day's sky light dims towards the horizon, to
        // Settings.light.day.evening of it at sunset (the morning the same)
        evening: 30,
        // with the sun at the horizon: the sky's colours, the sun's (its glow too, reaching down to the horizon)
        sunset: { zenithColor: "#5b6ea8", horizonColor: "#f2a46e", sunColor: "#ff9040" },
        // with the sun twilight degrees below the horizon and lower: the sky's colours (the glow gone)
        night: { zenithColor: "#03060e", horizonColor: "#0c1426" },
        // in blocks, terrain fades into the sky towards this distance; 0: as far as the loaded chunks reach in every
        // direction (see WorldRenderer), so the world's edge, and chunks dropped there when the camera moves, are
        // always in the fog
        fogDistance: 0,
        // where the fade starts, as a fraction of fogDistance squared (0.5: at about 0.7 of the distance): clear up to
        // there, then hazier towards the edge; 0: haze from close by, higher: crisp closer to the edge, a quicker fade
        fogStart: 0.5
    },

    // a layer of blocky, semi-transparent clouds (render/cloudRenderer.js; meshed by worker/cloudWorker.js where
    // gen/collection/clouds.js says: a node graph, the inspector shows it, gen/inspector/index.html?gen=clouds),
    // drifting with the world's time
    clouds: {
        enabled: true,
        // the layer's bottom (z, blocks; the sea at 0: the highest mountains reach into it; a third of a block off the
        // blocks' faces, so where a mountain reaches into it no face of it is at a block face's height: no z-fighting)
        // and its thickness
        height: 128 + 1 / 3,
        thickness: 5,
        // a cell, blocks across: each a cloud or open sky (their blocky look)
        cellSize: 10,
        // the cells moved along x and y by this (blocks): their sides off the blocks' faces too (no z-fighting where a
        // mountain reaches into the layer; along x the drift moves them anyway, but it can stop on a whole block)
        offset: 1 / 3,
        // the clouds' sizes (cells): cumulus (large puffy clouds, well apart), altocumulus (small round cloudlets,
        // evenly spread), stratocumulus (a layer of long thin rolls along the wind, packed close: their width); the
        // scale of the noise choosing which the sky has where
        cumulusSize: 40,
        altocumulusSize: 8,
        stratocumulusSize: 14,
        typeSize: 160,
        // the weather: a much larger noise (its scale, cells) making the clouds larger where it's high, smaller where
        // it's low (its weight: how much), so the sky is overcast in places, clear in others (0: the same everywhere)
        weatherSize: 300,
        weather: 0.75,
        // how much of the sky is cloud, 0..1
        coverage: 0.3,
        // how fast they drift (along +x), blocks a second
        speed: 0.6,
        // their colour in full daylight (shaded by face and the time of day as the blocks are), how much the most opaque
        // ones hide what's behind them (each cloud a share of it: gen/collection/clouds.js, OPACITY)
        color: "#ffffff",
        opacity: 0.95,
        // how much of the blocks' shading by face they take (0: every face as bright as the top, 1: as a block's: the
        // bottoms dark)
        shading: 0.5,
        // how far they're drawn (blocks, sideways from the camera; within camera.far, or they're cut off), fading out
        // over the last fadeShare of it
        distance: 1000,
        fadeShare: 0.1
    },

    water: {
        // how much the water hides what's behind it, 0..1, looking straight down (the water shader's alpha, see fresnel)
        opacity: 0.76,
        // average colour of the water texture
        textureColor: "#004ab0",
        // pre-pass of the water faces:
        // "depth" - depth-only program, then the colour pass; only the nearest water face is blended into a pixel
        // "full" - the same with the water program in the pre-pass (for comparison)
        // "off" - no pre-pass; overlapping water faces blend depending on the draw order
        prepass: "off",
        // the water gets more opaque the flatter it's seen: the light goes through more of it (1 / cos as much), so
        // alpha = 1 - (1 - opacity)^(1 + fresnelStrength * (1 / cos - 1)), the angle to the vertical on every face (the
        // sides follow the top, so steps and rims of flowing water match the surface); not under water; off: not in the shader at all
        fresnel: true,
        // 0..1; 1: clear looking down, solid looking across; 0: the same opacity from every angle
        fresnelStrength: 0.2,
        // the water's depth seen from above: under its surface (what the surface lets through, see opacity, fresnel)
        // what's behind shows by how much water the view goes through to it (the depth drawn before the water, copied
        // each frame; only with the renderer's own multisampled framebuffer: render.antialias >= 2), half after
        // halfDepth blocks, the rest deep water (the water's colour, deepColorScale of it); not under water
        depth: { enabled: true, halfDepth: 5, deepColorScale: 0.6 },
        // the water's colour darker the deeper the water under it is (straight down, at most 15 blocks counted: the
        // light pass's; the same from any view): towards scale of it, half way after halfDepth blocks
        deepColor: { halfDepth: 6, scale: 0.4 },
        // flowing water (world/waterFlow.js, run by the world worker), no levels yet: water woken by a block change
        // next to it flows down into an empty cell, or sideways into empty cells if it can't flow down
        flow: {
            enabled: true,
            // seconds per flow step (rounded to whole simulation ticks)
            interval: 0.25,
            // cells updated per tick at most, the rest wait for the next tick
            maxUpdatesPerTick: 256
        },
        underwater: {
            // the fog colour is the water colour scaled by this
            colorScale: 0.6,
            // in blocks
            fogDistance: 32,
            // fog amount at the camera, the base tint
            fogMin: 0.45,
            // fog amount at fogDistance and beyond
            fogMax: 0.9,
            // where the fog starts to grow above fogMin, as a fraction of fogDistance squared
            fogStart: 0,
            // the water faces seen from inside (the surface from below, air pockets): colour and alpha scale
            faceColorScale: 0.35,
            faceAlphaScale: 0.6
        }
    },

    debug: {
        // overdraw view: counts fragment shader invocations per pixel
        overdraw: false,
        // the overdraw view is read back every this many frames
        overdrawSampleInterval: 30,
        // each quad's outline (merged faces as the mesher made them): magenta on solid and leaves faces, yellow on water
        faceOutlines: false,
        // the stats are updated every this many frames
        statsInterval: 5,
        showStats: true,
        // the stats shown at the start (controls.stats: the next level): 0 fps, the position, the block looked at; 1 also
        // the direction, the player and where it is; 2 also a line of the draws (calls and triangles per pass, the quick
        // mesher's time)
        statsLevel: 0
    }
};

/** a colour in hex: rrggbb or rrggbbaa (alpha), "#" optional */
const HEX_COLOR = /^#?([0-9a-f]{6}(?:[0-9a-f]{2})?)$/i;

/**
 * A colour setting's value as red, green, blue, alpha, 0..1: a "#rrggbb" or "#rrggbbaa" string (the defaults, for an
 * editor's colour picker) or [r, g, b] / [r, g, b, a]; alpha 1 if it has none.
 * @param {string | number[]} color
 * @returns {number[]}
 */
export function rgba(color) {
    if (Array.isArray(color))
        return color.length === 4 ? color : [...color, 1];
    const hex = HEX_COLOR.exec(color)[1];
    const channels = [0, 2, 4, 6].slice(0, hex.length / 2).map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
    return channels.length === 4 ? channels : [...channels, 1];
}

/**
 * A colour setting's value as red, green, blue, 0..1 (alpha, if it has one, left out), see {@link rgba}.
 * @param {string | number[]} color
 * @returns {number[]}
 */
export function rgb(color) {
    return rgba(color).slice(0, 3);
}

/** whether a setting is a colour: its default is a "#rrggbb" or "#rrggbbaa" string */
function isColorSetting(current) {
    return typeof current === "string" && current.startsWith("#") && HEX_COLOR.test(current);
}

/** a colour value: "#rrggbb", "#rrggbbaa", or 3 or 4 numbers */
function isColor(value) {
    return (typeof value === "string" && value.startsWith("#") && HEX_COLOR.test(value)) ||
        (Array.isArray(value) && (value.length === 3 || value.length === 4) &&
            value.every(v => typeof v === "number" && !Number.isNaN(v)));
}

/**
 * Reads a URL parameter value as the type of the current (default) value.
 * @param {string} text
 * @param {any} current
 * @returns {any} the value, or undefined if the text doesn't fit the type
 */
function parseAs(text, current) {
    if (isColorSetting(current)) {
        // rrggbb[aa] or #rrggbb[aa] (# is %23 in a URL), or r,g,b[,a] / [r,g,b[,a]]
        const hex = HEX_COLOR.exec(text.trim());
        if (hex !== null)
            return "#" + hex[1].toLowerCase();
        let value;
        try {
            value = JSON.parse(text.startsWith("[") ? text : `[${text}]`);
        } catch {
            return undefined;
        }
        return isColor(value) ? value : undefined;
    }
    if (typeof current === "boolean")
        return text === "true" ? true : text === "false" ? false : undefined;
    if (typeof current === "number") {
        const value = Number(text);
        return text.trim() === "" || Number.isNaN(value) ? undefined : value;
    }
    if (typeof current === "string")
        return /^(["']).*\1$/.test(text) ? text.slice(1, -1) : text;
    if (Array.isArray(current) && current.length > 0 && current.every(v => typeof v === "string")) {
        // a list of names: comma separated (quotes optional) or a JSON array, any length
        let value;
        try {
            value = text.startsWith("[") ? JSON.parse(text) : text.split(",").map(v => parseAs(v.trim(), ""));
        } catch {
            return undefined;
        }
        return Array.isArray(value) && value.length > 0 && value.every(v => typeof v === "string" && v !== "") ? value : undefined;
    }
    if (Array.isArray(current)) {
        // a vector (a colour, a position): the same length and types
        let value;
        try {
            value = JSON.parse(text.startsWith("[") ? text : `[${text}]`);
        } catch {
            return undefined;
        }
        const fits = Array.isArray(value) && value.length === current.length &&
            value.every((v, i) => typeof v === typeof current[i]);
        return fits ? value : undefined;
    }
    return undefined;
}

/** every setting changed from its default (URL parameters, overrideSettings): path -> value */
const overrides = new Map();

/**
 * The parent object and current value of a setting path, or null if there's no such setting (a group isn't one).
 * @param {string} path
 * @returns {{parent: object, key: string, current: any} | null}
 */
function findSetting(path) {
    const keys = path.split(".");
    const key = keys.pop();
    let parent = Settings;
    for (const k of keys) {
        parent = Object.hasOwn(parent, k) ? parent[k] : undefined;
        if (typeof parent !== "object" || parent === null || Array.isArray(parent))
            return null;
    }
    if (!Object.hasOwn(parent, key))
        return null;
    const current = parent[key];
    return typeof current === "object" && !Array.isArray(current) ? null : { parent, key, current };
}

/**
 * Whether a value fits a setting: the default's type; a list of names any length, a vector (colour, position) the
 * same length and types.
 */
function fits(value, current) {
    if (isColorSetting(current))
        return isColor(value);
    if (!Array.isArray(current))
        return typeof value === typeof current && !(typeof value === "number" && Number.isNaN(value));
    if (!Array.isArray(value))
        return false;
    if (current.length > 0 && current.every(v => typeof v === "string"))
        return value.length > 0 && value.every(v => typeof v === "string" && v !== "");
    return value.length === current.length && value.every((v, i) => typeof v === typeof current[i]);
}

/**
 * Applies the parameters whose names are setting paths (contain a dot); other parameters are left alone.
 * @param {Iterable<[string, string]>} params
 */
function applyUrlParams(params) {
    for (const [path, text] of params) {
        if (!path.includes("."))
            continue;
        const setting = findSetting(path);
        if (setting === null) {
            console.warn(`Settings: no setting "${path}", URL parameter ignored`);
            continue;
        }
        const value = parseAs(text, setting.current);
        if (value === undefined) {
            console.warn(`Settings: "${text}" doesn't fit ${path} (default ${JSON.stringify(setting.current)}), URL parameter ignored`);
            continue;
        }
        setting.parent[setting.key] = value;
        overrides.set(path, value);
    }
}

/**
 * Changes settings from code, like URL parameters do (tests). Call it before the modules that read settings when
 * they're loaded (world/chunkManager.js, game.js) are imported. The world worker gets the overrides too
 * ({@link settingsParams}).
 * @param {{[path: string]: any}} values setting path (as in URL parameters) -> value of the setting's type
 * @throws if a path isn't a setting or a value doesn't fit it
 */
export function overrideSettings(values) {
    for (const [path, value] of Object.entries(values)) {
        const setting = findSetting(path);
        if (setting === null)
            throw new Error(`Settings: no setting "${path}"`);
        if (!fits(value, setting.current))
            throw new Error(`Settings: ${JSON.stringify(value)} doesn't fit ${path} (default ${JSON.stringify(setting.current)})`);
        setting.parent[setting.key] = value;
        overrides.set(path, value);
    }
}

/**
 * The settings changed from their defaults, as URL parameters (for the world worker, which reads its settings from
 * its URL).
 * @returns {URLSearchParams}
 */
export function settingsParams() {
    const params = new URLSearchParams();
    for (const [path, value] of overrides)
        params.set(path, typeof value === "object" ? JSON.stringify(value) : String(value));
    return params;
}

/**
 * The parameters of a URL, also after a "#": a colour like sky.zenithColor=#4d8ff2 would otherwise end the query
 * there (the browser takes the rest as the fragment), so the query and the fragment are read as one.
 * @param {string} href
 * @returns {Array<[string, string]>}
 */
function urlParams(href) {
    const start = href.indexOf("?");
    if (start < 0)
        return [];
    const params = [];
    for (const pair of href.slice(start + 1).split("&")) {
        if (pair === "")
            continue;
        const eq = pair.indexOf("=");
        const decode = (text) => decodeURIComponent(text.replace(/\+/g, " "));
        params.push(eq < 0 ? [decode(pair), ""] : [decode(pair.slice(0, eq)), decode(pair.slice(eq + 1))]);
    }
    return params;
}

applyUrlParams(urlParams(self.location.href));
