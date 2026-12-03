#version 300 es
// highp: the sun's pixels are fractions of a degree, beyond mediump's precision
precision highp float;
uniform vec3 sky_zenith;   // the colour straight up
uniform vec3 sky_horizon;  // the colour at the horizon and below it, the same as the fog's: terrain fades into it
uniform float sky_height;  // the view direction's height (0 at the horizon, 1 straight up) where it's the zenith colour
uniform vec3 sun_dir;      // towards the sun, unit length
uniform vec3 sun_u;        // two axes across the sun (perpendicular to sun_dir), scaled so that projected onto the
uniform vec3 sun_v;        //   plane facing the sun, one unit is one of the sun's pixels
uniform float sun_radius;  // the sun's radius, in its pixels
uniform vec3 sun_color;
uniform vec4 moon_color;   // the moon's colour, how much it shows (a)
uniform float moon_radius; // in the sun's pixels
uniform vec2 moon_glow;    // the moon's glow: strength and exponent, as sun_glow
uniform mat3 star_frame;   // the sky turning with the sun: its columns the sun's direction, along its path, the path's axis
uniform float stars;       // the stars' brightness, 0 by day (sun.js)
uniform lowp samplerCube star_map; // the stars (SkyRenderer: a texel each, Settings.sky.stars), in the sky's frame
uniform vec2 sun_glow;     // the glow's strength and exponent (cos(angle to the sun) to the exponent)
uniform float sun_low;     // how much of the glow reaches down to the horizon: 1 at sunset, 0 by day (sun.js)
in vec3 v_dir;
out vec4 color_out;

void main() {
    vec3 dir = normalize(v_dir);
    // smoothstep: no edge at the horizon (the colour starts changing slowly), none where it reaches the zenith colour
    vec3 color = mix(sky_horizon, sky_zenith, smoothstep(0.0, sky_height, dir.z));

    // the stars, turning with the sun, fading towards the horizon (the haze)
    if (stars > 0.0)
        color += texture(star_map, dir * star_frame).r * (stars * smoothstep(0.0, 0.15, dir.z));

    // the sun, or the moon opposite it: only one is on the side the pixel looks at, so they share the glow and the disc
    float toSun = dot(dir, sun_dir);
    bool sun_side = toSun >= 0.0;
    // the body's colour and how much it shows (the moon's from dusk on), the glow's strength and exponent, the disc's
    // radius in the sun's pixels
    vec4 body = sun_side ? vec4(sun_color, 1.0) : moon_color;
    vec2 glow = sun_side ? sun_glow : moon_glow;
    float radius = sun_side ? sun_radius : moon_radius;
    // the glow is smooth. The sun's fades out towards the horizon by day: there the sky stays the fog's colour, so far
    // terrain fading into the fog doesn't stand out against a glowing sky; at sunset it reaches down (terrain against
    // it). The moon's reaches the horizon (at night the fog is dark too).
    float reach = sun_side ? max(smoothstep(0.0, 0.2, dir.z), sun_low) : 1.0;
    float facing = abs(toSun);
    color += body.rgb * (glow.x * pow(facing, glow.y) * reach);
    // the disc is blocky: the direction projected onto the plane facing the body, cut into square pixels; a pixel is in
    // the disc if its centre is
    vec2 pixel = floor(vec2(dot(dir, sun_u), dot(dir, sun_v)) / max(facing, 1e-3)) + 0.5;
    color = mix(color, body.rgb, body.a * step(length(pixel), radius));
    color_out = vec4(color, 1.0);
}
