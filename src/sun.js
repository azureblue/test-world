import { rgb, Settings } from "./settings.js";

/** smoothstep(a, b, x) */
function smooth(a, b, x) {
    const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
    return t * t * (3 - 2 * t);
}

/** a to b by t */
const mix = (a, b, t) => a + (b - a) * t;
/** colours a to b by t, into out */
function mixInto(out, a, b, t) {
    for (let i = 0; i < 3; i++)
        out[i] = a[i] + (b[i] - a[i]) * t;
    return out;
}

/** the settings' colours parsed, by their strings (parsed once: set runs every frame) */
const colors = new Map();
function color(value) {
    let c = colors.get(value);
    if (c === undefined)
        colors.set(value, c = rgb(value));
    return c;
}

/** a cosine wrapped round, bright until nearly facing away: 1 facing, 7/8 edge-on, 0.58 half turned away, 0 facing
 * away (1 - ((1 - cos) / 2)³) */
const wrap = (cos) => 1 - ((1 - cos) / 2) ** 3;
/** a × b */
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** towards a height and direction around the horizon (radians, the azimuth like the camera's yaw) */
const direction = (e, a) => [Math.cos(e) * Math.cos(a), -Math.cos(e) * Math.sin(a), Math.sin(e)];

/**
 * The sun's daily path (Settings.sky: sunElevation its noon height, sunAzimuth its direction then, dayShare the share
 * of the day it's above the horizon): a circle about the pole (the axis the sky turns about), as on Earth. With half the
 * day a great circle through noon and the horizon's two points across its direction; longer days lift the circle
 * towards the pole by the declination δ, the sun then up longer (the sky's pole at the latitude φ: cos of half the day
 * above the horizon = -tan φ tan δ, φ = 90° - noon height + δ). Worked out from the settings, for each set (a few dozen
 * steps of halving, again only when they change).
 * @returns {{pole: number[], noon: number[], side: number[], declination: number}} unit vectors: the pole, the path's
 *   noon direction without the declination, the horizontal one across it (where the sun goes from noon)
 */
function sunPath() {
    const sky = Settings.sky;
    if (pathOf.elevation !== sky.sunElevation || pathOf.azimuth !== sky.sunAzimuth || pathOf.share !== sky.dayShare) {
        path = workOutSunPath();
        pathOf = { elevation: sky.sunElevation, azimuth: sky.sunAzimuth, share: sky.dayShare };
    }
    return path;
}
/** sunPath's last result, the settings it's for */
let path = null, pathOf = {};

function workOutSunPath() {
    const sky = Settings.sky, rad = Math.PI / 180;
    const noonHeight = Math.min(sky.sunElevation, 89.9) * rad, azimuth = sky.sunAzimuth * rad;
    // tan φ tan δ for that share (0 at half a day), the declination by halving (it grows with δ, to infinity at the noon
    // height)
    const share = Math.min(Math.max(sky.dayShare, 0.5), 0.95), k = -Math.cos(Math.PI * share);
    let lo = 0, hi = noonHeight;
    for (let i = 0; i < 40 && k > 0; i++) {
        const mid = (lo + hi) / 2;
        if (Math.tan(Math.PI / 2 - noonHeight + mid) * Math.tan(mid) < k)
            lo = mid;
        else
            hi = mid;
    }
    const declination = k > 0 ? (lo + hi) / 2 : 0;
    const noon = direction(noonHeight - declination, azimuth), side = [Math.sin(azimuth), Math.cos(azimuth), 0];
    return { pole: cross(noon, side), noon, side, declination };
}

const SQRT1_2 = Math.SQRT1_2;
/** the faces' normals by direction (the meshers' order: up, front, left, back, right, down, the two diagonals), then the
 * diagonals' other sides (a plant's quad is seen from both: x_quads.vert picks the side facing the camera) */
const NORMALS = [[0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 1, 0], [1, 0, 0], [0, 0, -1], [SQRT1_2, -SQRT1_2, 0], [SQRT1_2, SQRT1_2, 0],
    [-SQRT1_2, SQRT1_2, 0], [-SQRT1_2, -SQRT1_2, 0]];

/**
 * The time of day and all it decides (Settings.sky, Settings.light): where the sun is, the moon on its path, the sky's
 * colours, and the light.
 *
 * The light is three sources added up, what a face shows in open sky (at most 1):
 * - the sky: day.sky by day, night.sky at night; 1 on the up faces, less the more a face looks down (light.faces less
 *   on the down faces, half that on the sides);
 * - the sun: day.sun times the cosine to it, on the faces turned towards it;
 * - the moon: night.moon, the same (by its own height, none by day).
 *
 * Everything changes across one band, sky.twilight degrees either side of the horizon: the sky's light from the
 * night's to the day's, the sun's and the moon's from none at the horizon to all of it twilight degrees up, the sky's
 * colours from the night's to the sunset's (at the horizon) to the day's. Adding light never darkens a face.
 *
 * The shaders get it as the sky light's strength (cam_sun: full sky light as bright as an up face here) and the faces'
 * shading (norm_to_light_map: each face relative to that), see WorldRenderer.setDayCycle.
 */
export class DayCycle {
    /** the sun's height above the horizon and direction around it, degrees (as Settings.sky.sunElevation, sunAzimuth) */
    elevation = 0;
    azimuth = 0;
    /** the sky's colours straight up, at the horizon (the fog's above water); the sun's colour */
    zenith = new Float32Array(3);
    horizon = new Float32Array(3);
    sunColor = new Float32Array(3);
    /** the sun's glow's strength, how much of it reaches down to the horizon (all at sunset, none by day) */
    glow = 0;
    lowGlow = 0;
    /** towards the sun, towards the moon (unit vectors); the moon's height, degrees */
    sunDir = new Float32Array([0, 0, 1]);
    moonDir = new Float32Array([0, 0, -1]);
    moonElevation = 0;
    /** the moon's colour and how much it shows (a), its glow's strength */
    moon = new Float32Array(4);
    moonGlow = 0;
    /** the stars' brightness (none by day); the sky's frame, turning with the sun: the sun's direction, the one along
     * its path, the path's axis (sky.frag's star_frame has them as rows) */
    stars = 0;
    starFrame = new Float32Array(9);
    /** cam_sun: the sky light's strength, 0..1 */
    skyLight = 1;
    /** full sky light's brightness (an up face's in open sky) */
    brightness = 1;
    /** the faces' shading by direction (norm_to_light_map), relative to brightness */
    faceLights = new Float32Array(NORMALS.length);
    /** seconds since the first noon (Settings.sky.dayLength) */
    #time = 0;

    constructor() {
        this.set(Settings.sky.sunElevation, Settings.sky.sunAzimuth);
    }

    /** seconds since the first noon */
    get time() {
        return this.#time;
    }

    /** the time of day in hours, 0..24, noon 12 (the sun at its highest); with no day length always noon */
    get hours() {
        const length = Settings.sky.dayLength;
        return length > 0 ? (12 + 24 * (this.#time % length) / length) % 24 : 12;
    }

    /**
     * Moves the time on, with Settings.sky.dayLength: the sun goes round its daily path (sunPath: its highest at noon,
     * sky.sunElevation, sunAzimuth; above the horizon sky.dayShare of the day).
     * @param {number} seconds
     * @returns {boolean} whether anything changed (a day length set)
     */
    advance(seconds) {
        const sky = Settings.sky, rad = Math.PI / 180;
        if (sky.dayLength <= 0)
            return false;
        this.#time += seconds;
        const t = 2 * Math.PI * (this.#time % sky.dayLength) / sky.dayLength;
        const { pole, noon, side, declination } = sunPath();
        // round the pole: the noon direction turned by the hour angle, lifted towards the pole by the declination
        const lift = Math.sin(declination), round = Math.cos(declination), cos = Math.cos(t), sin = Math.sin(t);
        const at = i => lift * pole[i] + round * (noon[i] * cos + side[i] * sin);
        this.set(Math.asin(Math.max(-1, Math.min(1, at(2)))) / rad, Math.atan2(-at(1), at(0)) / rad);
        return true;
    }

    /**
     * Puts the sun there, works out the rest. The moon is on the sun's path, sky.moonOffset degrees behind it (180:
     * opposite), sky.moonDrift degrees more each day (the real moon about 12: rising later every day), moved
     * sky.moonTilt degrees off the path (the real moon up to 5).
     * @param {number} elevation degrees above the horizon
     * @param {number} azimuth degrees, like the camera's yaw (0 along +x, growing clockwise seen from above)
     */
    set(elevation, azimuth) {
        const sky = Settings.sky, light = Settings.light, twilight = sky.twilight;
        this.elevation = elevation;
        this.azimuth = azimuth;

        // the colours: night, sunset at the horizon, day
        const up = smooth(0, twilight, elevation), down = smooth(-twilight, 0, elevation);
        const blend = (out, day, sunset, night) => elevation >= 0 ? mixInto(out, color(sunset), color(day), up) : mixInto(out, color(night), color(sunset), down);
        blend(this.zenith, sky.zenithColor, sky.sunset.zenithColor, sky.night.zenithColor);
        blend(this.horizon, sky.horizonColor, sky.sunset.horizonColor, sky.night.horizonColor);
        mixInto(this.sunColor, color(sky.sunset.sunColor), color(sky.sunColor), up);
        this.glow = sky.sunGlow * down;
        this.lowGlow = 1 - smooth(0, twilight, Math.abs(elevation));
        this.stars = sky.stars.brightness * (1 - down);

        const e = elevation * Math.PI / 180, a = azimuth * Math.PI / 180, sun = this.sunDir;
        sun[0] = Math.cos(e) * Math.cos(a), sun[1] = -Math.cos(e) * Math.sin(a), sun[2] = Math.sin(e);
        // the sky turns about the pole (sunPath): its frame, the stars in it: towards the sun across the pole, along its
        // path (where it goes), the pole
        const { pole, noon } = sunPath(), frame = this.starFrame;
        const toPole = dot(sun, pole);
        for (let i = 0; i < 3; i++)
            frame[i] = sun[i] - toPole * pole[i];
        const length = Math.hypot(frame[0], frame[1], frame[2]);
        for (let i = 0; i < 3; i++)
            frame[i] = length > 1e-6 ? frame[i] / length : noon[i];
        // along = pole × across
        frame[3] = pole[1] * frame[2] - pole[2] * frame[1];
        frame[4] = pole[2] * frame[0] - pole[0] * frame[2];
        frame[5] = pole[0] * frame[1] - pole[1] * frame[0];
        frame.set(pole, 6);

        // the moon: behind the sun on its path (turned back about the pole), off it towards the pole
        const days = sky.dayLength > 0 ? this.#time / sky.dayLength : 0;
        const behind = (sky.moonOffset + sky.moonDrift * days) * Math.PI / 180, off = sky.moonTilt * Math.PI / 180;
        const moon = this.moonDir, cosBehind = Math.cos(behind), sinBehind = Math.sin(behind), cosOff = Math.cos(off), sinOff = Math.sin(off);
        for (let i = 0; i < 3; i++) {
            const onPath = toPole * pole[i] + cosBehind * (sun[i] - toPole * pole[i]) - sinBehind * length * frame[3 + i];
            moon[i] = onPath * cosOff + pole[i] * sinOff;
        }
        const moonLength = Math.hypot(moon[0], moon[1], moon[2]);
        for (let i = 0; i < 3; i++)
            moon[i] /= moonLength;
        this.moonElevation = Math.asin(Math.max(-1, Math.min(1, moon[2]))) * 180 / Math.PI;
        // pale by day, its glow and light only at night; gone below the horizon
        const moonUp = smooth(-1, 1, this.moonElevation);
        this.moon.set(color(sky.moonColor));
        this.moon[3] = (1 - 0.7 * up) * moonUp;
        this.moonGlow = sky.moonGlow * (1 - up) * moonUp;

        // the light: the sky's, the sun's and the moon's, each face's in open sky
        // the day's sky light dims in the evening, below sky.evening degrees
        const daySky = light.day.sky * mix(light.day.evening, 1, smooth(0, sky.evening, elevation));
        const skyStrength = mix(light.night.sky, daySky, smooth(-twilight, twilight, elevation));
        const sunStrength = light.day.sun * up, moonStrength = light.night.moon * smooth(0, twilight, this.moonElevation) * (1 - up);
        const faces = this.faceLights;
        for (let i = 0; i < 6; i++) {
            const n = NORMALS[i];
            faces[i] = Math.min(skyStrength * (1 - light.faces * (1 - n[2]) / 2) + sunStrength * Math.max(dot(n, sun), 0) + moonStrength * Math.max(dot(n, moon), 0), 1);
        }
        // the plants' sides (the diagonals): softer, wrapped round (wrap: nearly all lit edge-on, dark only facing away),
        // and light.plants of it, the rest the up face's (the ground they grow on)
        for (let i = 6; i < NORMALS.length; i++) {
            const n = NORMALS[i];
            const side = Math.min(skyStrength * (1 - light.faces / 2) + sunStrength * wrap(dot(n, sun)) + moonStrength * wrap(dot(n, moon)), 1);
            faces[i] = mix(faces[0], side, light.plants);
        }
        // cam_sun: full sky light (level 15 at this strength: falloff^(7 (1 - strength))) as bright as an up face; no
        // darker than sky light 0 (a cave)
        const falloff = light.falloff;
        this.skyLight = Math.min(Math.max(1 - Math.log(faces[0]) / (7 * Math.log(falloff)), 0), 1);
        this.brightness = Math.pow(falloff, 7 * (1 - this.skyLight));
        // relative to it
        for (let i = 0; i < NORMALS.length; i++)
            faces[i] /= this.brightness;
    }
}

/** The game's time of day: the renderer draws by it, World.brightnessAt lights by it. */
export const dayCycle = new DayCycle();
