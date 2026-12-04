#version 300 es
// highp: the sun's pixels are fractions of a degree, beyond mediump's precision
precision highp float;
// the time of day (sun.js: DayCycle, SkyRenderer.setLook): one buffer, written in one go when it changes
// (std140: a float right after a vec3 fills its fourth slot; a struct starts on 16 bytes)
struct Body {
    vec3 dir;      // towards it, unit length
    float glow;    // its glow's strength
    vec3 u;        // u, v: two axes across it (perpendicular to dir), scaled so that projected onto the plane facing
    float shows;   //   it, one unit is one of the sun's pixels; how much its disc shows (the sun 1)
    vec3 v;
    vec3 color;
};

layout(std140) uniform Sky {
    Body sun;
    Body moon;
    vec3 sky_zenith;       // the colour straight up
    float stars;           // the stars' brightness, 0 by day
    vec3 sky_horizon;      // the colour at the horizon and below it, the same as the fog's: terrain fades into it
    float sun_low;         // how much of the sun's glow reaches down to the horizon: 1 at sunset, 0 by day
    layout(row_major) mat3 star_frame; // the sky turning with the sun, world to sky: its rows the sun's direction,
                                       // along its path, the path's axis
};
// from the settings (SkyRenderer.defines): the view direction's height (0 at the horizon, 1 straight up) where it's
// the zenith colour; the discs' radii in the sun's pixels, squared; the glows' exponents (cos(angle to it) to it)
const float SKY_HEIGHT = 0.5 /*@SKY_HEIGHT*/;
const float SUN_RADIUS_SQ = 16.0 /*@SUN_RADIUS_SQ*/;
const float MOON_RADIUS_SQ = 10.0 /*@MOON_RADIUS_SQ*/;
const float SUN_GLOW_EXPONENT = 30.0 /*@SUN_GLOW_EXPONENT*/;
const float MOON_GLOW_EXPONENT = 100.0 /*@MOON_GLOW_EXPONENT*/;
uniform lowp samplerCube star_map; // the stars (SkyRenderer: a texel each, Settings.sky.stars), in the sky's frame:
                                   // r the brightness, g the twinkle's phase
#ifdef STAR_TWINKLE
// STAR_TWINKLE (Settings.sky.stars.twinkle): the stars' brightness flickering, each in its own phase; seconds
uniform float sky_time;
const float STAR_TWINKLE_AMOUNT = 0.6 /*@STAR_TWINKLE_AMOUNT*/;
const float STAR_TWINKLE_SPEED = 2.0 /*@STAR_TWINKLE_SPEED*/;
#endif
in vec3 v_dir;
out vec4 color_out;

void main() {
    vec3 dir = normalize(v_dir);
    // smoothstep: no edge at the horizon (the colour starts changing slowly), none where it reaches the zenith colour
    vec3 color = mix(sky_horizon, sky_zenith, smoothstep(0.0, SKY_HEIGHT, dir.z));

    // SKY_STARS (Settings.sky.stars.enabled): the stars, turning with the sun, fading towards the horizon (the haze),
    // none below it; by day (their brightness 0) the whole branch is skipped
#ifdef SKY_STARS
    if (stars > 0.0 && dir.z > 0.0) {
        vec2 star = texture(star_map, star_frame * dir).rg;
        float brightness = star.r;
#ifdef STAR_TWINKLE
        // two waves at unrelated speeds (irregular), by the star's phase; twinkling more low in the sky (the light
        // through more air): all of the amount at the horizon, half overhead
        float phase = star.g * 6.2831853;
        float wave = sin(sky_time * STAR_TWINKLE_SPEED + phase) * sin(sky_time * STAR_TWINKLE_SPEED * 1.618 + phase * 3.0);
        brightness *= 1.0 - STAR_TWINKLE_AMOUNT * (1.0 - 0.5 * dir.z) * (0.5 + 0.5 * wave);
#endif
        color += brightness * (stars * smoothstep(0.0, 0.15, dir.z));
    }
#endif

    // SKY_SUN, SKY_MOON (Settings.sky.drawSun, drawMoon): each drawn only when on (they light the world either way)
#if defined(SKY_SUN) || defined(SKY_MOON)
    // the glows are smooth. The sun's fades out towards the horizon by day: there the sky stays the fog's colour, so
    // far terrain fading into the fog doesn't stand out against a glowing sky; at sunset it reaches down (terrain
    // against it). The moon's reaches the horizon (at night the fog is dark too).
#ifdef SKY_SUN
    float toSun = dot(dir, sun.dir);
    color += sun.color * (sun.glow * pow(max(toSun, 0.0), SUN_GLOW_EXPONENT) * max(smoothstep(0.0, 0.2, dir.z), sun_low));
#endif
#ifdef SKY_MOON
    float toMoon = dot(dir, moon.dir);
    color += moon.color * (moon.glow * pow(max(toMoon, 0.0), MOON_GLOW_EXPONENT));
#endif
    // the disc of the nearer one (they never overlap): how much the pixel faces it, its radius squared
#if defined(SKY_SUN) && defined(SKY_MOON)
    bool sun_side = toSun >= toMoon;
    // (WebGL allows no ?: on structs)
    Body body = moon;
    if (sun_side)
        body = sun;
    float facing = sun_side ? toSun : toMoon;
    float radius_sq = sun_side ? SUN_RADIUS_SQ : MOON_RADIUS_SQ;
#elif defined(SKY_SUN)
    Body body = sun;
    float facing = toSun;
    float radius_sq = SUN_RADIUS_SQ;
#else
    Body body = moon;
    float facing = toMoon;
    float radius_sq = MOON_RADIUS_SQ;
#endif
    // blocky: the direction projected onto the plane facing it, cut into square pixels; a pixel is in the disc if its
    // centre is
    vec2 pixel = floor(vec2(dot(dir, body.u), dot(dir, body.v)) / max(facing, 1e-3)) + 0.5;
    color = mix(color, body.color, body.shows * step(dot(pixel, pixel), radius_sq) * step(0.0, facing));
#endif
    color_out = vec4(color, 1.0);
}
