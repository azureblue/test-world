import { rgb, Settings } from "./settings.js";

/** smoothstep(a, b, x) */
function smooth(a, b, x) {
    const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
    return t * t * (3 - 2 * t);
}

/** colours (or numbers) a to b by t */
const mix = (a, b, t) => Array.isArray(a) ? a.map((v, i) => v + (b[i] - v) * t) : a + (b - a) * t;

/** a × b */
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

const SQRT1_2 = Math.SQRT1_2;
/** the faces' normals by direction (the meshers' order: up, front, left, back, right, down, the two diagonals) */
const NORMALS = [[0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 1, 0], [1, 0, 0], [0, 0, -1], [SQRT1_2, -SQRT1_2, 0], [SQRT1_2, SQRT1_2, 0]];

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
    zenith = [0, 0, 0];
    horizon = [0, 0, 0];
    sunColor = [0, 0, 0];
    /** the sun's glow's strength, how much of it reaches down to the horizon (all at sunset, none by day) */
    glow = 0;
    lowGlow = 0;
    /** towards the sun, towards the moon (unit vectors); the moon's height, degrees */
    sunDir = [0, 0, 1];
    moonDir = [0, 0, -1];
    moonElevation = 0;
    /** the moon's colour and how much it shows (a), its glow's strength */
    moon = [0, 0, 0, 0];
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
    faceLights = new Float32Array(8);
    /** seconds since the first noon (Settings.sky.dayLength) */
    #time = 0;

    constructor() {
        this.set(Settings.sky.sunElevation, Settings.sky.sunAzimuth);
    }

    /** the time of day in hours, 0..24, noon 12 (the sun at its highest); with no day length always noon */
    get hours() {
        const length = Settings.sky.dayLength;
        return length > 0 ? (12 + 24 * (this.#time % length) / length) % 24 : 12;
    }

    /**
     * Moves the time on, with Settings.sky.dayLength: the sun goes round on the circle through its noon position
     * (sky.sunElevation, sunAzimuth: its highest) and the horizon's two points across that direction, as far below the
     * horizon at midnight.
     * @param {number} seconds
     * @returns {boolean} whether anything changed (a day length set)
     */
    advance(seconds) {
        const sky = Settings.sky, rad = Math.PI / 180;
        if (sky.dayLength <= 0)
            return false;
        this.#time += seconds;
        const t = 2 * Math.PI * (this.#time % sky.dayLength) / sky.dayLength, e = sky.sunElevation * rad, a = sky.sunAzimuth * rad;
        // noon's direction, and the horizontal one across it where it sets (a quarter of a day later)
        const c = Math.cos(t), s = Math.sin(t);
        const x = Math.cos(e) * Math.cos(a) * c + Math.sin(a) * s;
        const y = -Math.cos(e) * Math.sin(a) * c + Math.cos(a) * s;
        const z = Math.sin(e) * c;
        this.set(Math.asin(Math.max(-1, Math.min(1, z))) / rad, Math.atan2(-y, x) / rad);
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
        const color = (day, sunset, night) => elevation >= 0 ? mix(rgb(sunset), rgb(day), up) : mix(rgb(night), rgb(sunset), down);
        this.zenith = color(sky.zenithColor, sky.sunset.zenithColor, sky.night.zenithColor);
        this.horizon = color(sky.horizonColor, sky.sunset.horizonColor, sky.night.horizonColor);
        this.sunColor = mix(rgb(sky.sunset.sunColor), rgb(sky.sunColor), up);
        this.glow = sky.sunGlow * down;
        this.lowGlow = 1 - smooth(0, twilight, Math.abs(elevation));
        this.stars = sky.stars.brightness * (1 - down);

        const e = elevation * Math.PI / 180, a = azimuth * Math.PI / 180;
        const sun = [Math.cos(e) * Math.cos(a), -Math.cos(e) * Math.sin(a), Math.sin(e)];
        // the sun's path's axis (advance: noon's direction across the horizontal one where it sets), the direction along
        // the path (where the sun goes); the stars turn with them
        const ne = sky.sunElevation * Math.PI / 180, na = sky.sunAzimuth * Math.PI / 180;
        const noon = [Math.cos(ne) * Math.cos(na), -Math.cos(ne) * Math.sin(na), Math.sin(ne)], side = [Math.sin(na), Math.cos(na), 0];
        const axis = cross(noon, side), along = cross(axis, sun);
        this.starFrame.set([...sun, ...along, ...axis]);
        this.sunDir = sun;

        // the moon: behind the sun on its path, off it towards the axis
        const days = sky.dayLength > 0 ? this.#time / sky.dayLength : 0;
        const behind = (sky.moonOffset + sky.moonDrift * days) * Math.PI / 180, off = sky.moonTilt * Math.PI / 180;
        const onPath = sun.map((v, i) => v * Math.cos(behind) - along[i] * Math.sin(behind));
        const moon = onPath.map((v, i) => v * Math.cos(off) + axis[i] * Math.sin(off));
        this.moonDir = moon;
        this.moonElevation = Math.asin(Math.max(-1, Math.min(1, moon[2]))) * 180 / Math.PI;
        // pale by day, its glow and light only at night; gone below the horizon
        const moonUp = smooth(-1, 1, this.moonElevation);
        this.moon = [...rgb(sky.moonColor), (1 - 0.7 * up) * moonUp];
        this.moonGlow = sky.moonGlow * (1 - up) * moonUp;

        // the light: the sky's, the sun's and the moon's, each face's in open sky
        const skyStrength = mix(light.night.sky, light.day.sky, smooth(-twilight, twilight, elevation));
        const sunStrength = light.day.sun * up, moonStrength = light.night.moon * smooth(0, twilight, this.moonElevation) * (1 - up);
        const faces = NORMALS.map((n, i) => {
            const toSun = n[0] * sun[0] + n[1] * sun[1] + n[2] * sun[2], toMoon = n[0] * moon[0] + n[1] * moon[1] + n[2] * moon[2];
            // both sides of a diagonal face whichever it is
            const sunLit = i >= 6 ? Math.abs(toSun) : Math.max(toSun, 0), moonLit = i >= 6 ? Math.abs(toMoon) : Math.max(toMoon, 0);
            return Math.min(skyStrength * (1 - light.faces * (1 - n[2]) / 2) + sunStrength * sunLit + moonStrength * moonLit, 1);
        });
        // cam_sun: full sky light (level 15 at this strength: falloff^(7 (1 - strength))) as bright as an up face; no
        // darker than sky light 0 (a cave)
        const falloff = light.falloff;
        this.skyLight = Math.min(Math.max(1 - Math.log(faces[0]) / (7 * Math.log(falloff)), 0), 1);
        this.brightness = Math.pow(falloff, 7 * (1 - this.skyLight));
        for (let i = 0; i < 8; i++)
            this.faceLights[i] = faces[i] / this.brightness;
    }
}

/** The game's time of day: the renderer draws by it, World.brightnessAt lights by it. */
export const dayCycle = new DayCycle();
