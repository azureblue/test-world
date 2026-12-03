#version 300 es
// highp: the sun's pixels are fractions of a degree, beyond mediump's precision
precision highp float;
uniform vec3 sky_zenith;   // the colour straight up
uniform vec3 sky_horizon;  // the colour at the horizon and below it, the same as the fog's: terrain fades into it
uniform float sky_height;  // the view direction's height (0 at the horizon, 1 straight up) where it's the zenith colour
uniform vec3 sun_dir;      // towards the sun, unit length
uniform vec3 sun_u;        // two axes across the sun (perpendicular to sun_dir), scaled so that projected onto the
uniform vec3 sun_v;        //   plane facing the sun, one unit is one of the sun's pixels
uniform float sun_radius_sq;  // the sun's radius, in its pixels, squared
uniform vec3 sun_color;
uniform vec3 moon_dir;     // the moon's, as the sun's
uniform vec3 moon_u;
uniform vec3 moon_v;
uniform vec4 moon_color;   // the moon's colour, how much it shows (a)
uniform float moon_radius_sq; // in the sun's pixels, squared
uniform vec2 moon_glow;    // the moon's glow: strength and exponent, as sun_glow
uniform mat3 star_frame;   // the sky turning with the sun, world to sky: its rows the sun's direction, along its path,
                           // the path's axis
uniform float stars;       // the stars' brightness, 0 by day (sun.js)
uniform lowp samplerCube star_map; // the stars (SkyRenderer: a texel each, Settings.sky.stars), in the sky's frame:
                                   // r the brightness, g the twinkle's phase
#ifdef STAR_TWINKLE
// STAR_TWINKLE (Settings.sky.stars.twinkle): the stars' brightness flickering, each in its own phase; seconds
uniform float sky_time;
const float STAR_TWINKLE_AMOUNT = 0.6 /*@STAR_TWINKLE_AMOUNT*/;
const float STAR_TWINKLE_SPEED = 2.0 /*@STAR_TWINKLE_SPEED*/;
#endif
uniform vec2 sun_glow;     // the glow's strength and exponent (cos(angle to the sun) to the exponent)
uniform float sun_low;     // how much of the glow reaches down to the horizon: 1 at sunset, 0 by day (sun.js)
in vec3 v_dir;
out vec4 color_out;

void main() {
    vec3 dir = normalize(v_dir);
    // smoothstep: no edge at the horizon (the colour starts changing slowly), none where it reaches the zenith colour
    vec3 color = mix(sky_horizon, sky_zenith, smoothstep(0.0, sky_height, dir.z));

    // SKY_STARS (Settings.sky.stars.enabled): the stars, turning with the sun, fading towards the horizon (the haze),
    // none below it; by day (stars 0) the whole branch is skipped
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
    float toSun = dot(dir, sun_dir);
    color += sun_color * (sun_glow.x * pow(max(toSun, 0.0), sun_glow.y) * max(smoothstep(0.0, 0.2, dir.z), sun_low));
#endif
#ifdef SKY_MOON
    float toMoon = dot(dir, moon_dir);
    color += moon_color.rgb * (moon_glow.x * pow(max(toMoon, 0.0), moon_glow.y));
#endif
    // the disc of the nearer one (they never overlap): its colour and how much it shows, how much the pixel faces it,
    // its axes, its radius squared
#if defined(SKY_SUN) && defined(SKY_MOON)
    bool sun_side = toSun >= toMoon;
    vec4 body = sun_side ? vec4(sun_color, 1.0) : moon_color;
    float facing = sun_side ? toSun : toMoon;
    vec3 body_u = sun_side ? sun_u : moon_u, body_v = sun_side ? sun_v : moon_v;
    float radius_sq = sun_side ? sun_radius_sq : moon_radius_sq;
#elif defined(SKY_SUN)
    vec4 body = vec4(sun_color, 1.0);
    float facing = toSun;
    vec3 body_u = sun_u, body_v = sun_v;
    float radius_sq = sun_radius_sq;
#else
    vec4 body = moon_color;
    float facing = toMoon;
    vec3 body_u = moon_u, body_v = moon_v;
    float radius_sq = moon_radius_sq;
#endif
    // blocky: the direction projected onto the plane facing it, cut into square pixels; a pixel is in the disc if its
    // centre is
    vec2 pixel = floor(vec2(dot(dir, body_u), dot(dir, body_v)) / max(facing, 1e-3)) + 0.5;
    color = mix(color, body.rgb, body.a * step(dot(pixel, pixel), radius_sq) * step(0.0, facing));
#endif
    color_out = vec4(color, 1.0);
}
