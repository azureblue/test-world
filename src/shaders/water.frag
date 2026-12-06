#version 300 es
precision mediump float;
// Fog block: identical in every fragment shader, see README.md
layout (std140) uniform Fog {
    highp vec3 fog_color;
    highp float fog_inv_dist_sq;
    highp float fog_scale;
    highp float fog_bias;
    highp float fog_min;
    highp float fog_range;
};
// multiplies vec4(texture.rgb, 1): rgb 1 and alpha the opacity (Settings.water.opacity) above water; from inside water
// darker and fainter (Settings.water.underwater.faceColorScale, faceAlphaScale)
uniform vec4 water_color;
// the water's colour darker by the depth below (Settings.water.deepColor: halfDepth, scale)
const float WATER_COLOR_HALF_DEPTH = /*@WATER_COLOR_HALF_DEPTH*/ 0.0;
const float WATER_COLOR_DEEP_SCALE = /*@WATER_COLOR_DEEP_SCALE*/ 0.0;
uniform mediump sampler2DArray u_array_sampler;
in highp vec2 v_tex_coord;
flat in uint v_tex_layer;
smooth in highp vec3 v_to_cam;
flat in float v_light;
smooth in float v_depth;
#ifdef FRESNEL
// x: the strength, Settings.water.fresnelStrength above water, 0 under water; y: log2(1 - water_color.a), computed once
// on the CPU
uniform vec2 fresnel;
#endif
#ifdef FACE_OUTLINES
// the place in its quad, 0..1 along its two sides (water.vert)
smooth in vec2 v_outline;
#endif
#ifdef WATER_DEPTH
// WATER_DEPTH (Settings.water.depth): the depth of what's behind the water (drawn before it, copied: WorldRenderer), to
// find how much water the view goes through; u_water_depth 1 above water, 0 under it (then the fog does it)
uniform highp sampler2D u_scene_depth;
uniform float u_water_depth;
// Settings.water.depth: halfDepth, deepColorScale; Settings.camera: near, far
const float WATER_HALF_DEPTH = /*@WATER_HALF_DEPTH*/ 0.0;
const float WATER_DEEP_SCALE = /*@WATER_DEEP_SCALE*/ 0.0;
const highp float CAM_NEAR = /*@CAM_NEAR*/ 0.0;
const highp float CAM_FAR = /*@CAM_FAR*/ 0.0;

// a depth buffer value to the distance from the eye along the view direction (CAM_NEAR, CAM_FAR: Settings.camera)
highp float eye_depth(highp float depth) {
    highp float z = depth * 2.0 - 1.0;
    return 2.0 * CAM_NEAR * CAM_FAR / (CAM_FAR + CAM_NEAR - z * (CAM_FAR - CAM_NEAR));
}
#endif
out vec4 color_out;
// FRESNEL (optional, Settings.water.fresnel): the water gets more opaque the flatter it's seen, the light going
// through more water (1 / cos as much): 1 - (1 - alpha)^(1 + strength * (1 / cos - 1)). The angle is to the vertical on every face, as if all
// water were a horizontal sheet: the side faces follow the top, so the steps and rims of flowing water match the
// surface around them (a waterfall seen from the side gets nearly opaque; see docs/proposals/water-fresnel.md). Compiled in by #define, see WorldRenderer.

void main() {
    // the texture's colour, the water's opacity, not premultiplied: blended with ONE, ONE_MINUS_SRC_ALPHA, see Fog
    // the water's colour darker the deeper it is below (v_depth, the same whatever is seen through it): towards
    // WATER_COLOR_DEEP_SCALE of it, half way after WATER_COLOR_HALF_DEPTH blocks (Settings.water.deepColor)
    float deep = mix(WATER_COLOR_DEEP_SCALE, 1.0, exp2(-v_depth / WATER_COLOR_HALF_DEPTH));
    vec4 color = vec4(texture(u_array_sampler, vec3(v_tex_coord, float(v_tex_layer))).rgb * (v_light * deep), 1.0) * water_color;
    // highp: distances squared go far beyond the mediump range
    highp float dist_sq = dot(v_to_cam, v_to_cam);
#ifdef FRESNEL
    // 1 / cos of the angle to the vertical: the cosine is |v_to_cam.z| / |v_to_cam|, so this is distance / height
    // difference; from above or below alike (no seam at eye level on a waterfall), at most 20 (a cosine of 0.05)
    highp float inv_cos = min(sqrt(dist_sq) / max(abs(v_to_cam.z), 1e-4), 20.0);
    // 1 - (1 - alpha)^exponent as 1 - exp2(log2(1 - alpha) * exponent)
    color.a = 1.0 - exp2(fresnel.y * (1.0 + fresnel.x * (inv_cos - 1.0)));
#endif
#ifdef WATER_DEPTH
    if (u_water_depth > 0.0) {
        // the water the view goes through to what's behind it (the sky: far): the eye depths' difference, along the
        // view ray (its distance per eye depth: here's distance over its eye depth)
        highp float here = eye_depth(gl_FragCoord.z);
        highp float behind = eye_depth(texelFetch(u_scene_depth, ivec2(gl_FragCoord.xy), 0).r);
        highp float through = max(behind - here, 0.0) * sqrt(dist_sq) / here;
        // Under the surface (what its alpha lets through) what's behind shows as much as comes through it (half after
        // WATER_HALF_DEPTH blocks), the rest is deep water (the water's colour, WATER_DEEP_SCALE of it): blended over
        // what's behind (ONE, ONE_MINUS_SRC_ALPHA), the deep water's part is added, what's behind kept by the new alpha.
        // The surface's own colour doesn't change: where it hides what's behind (looking across) nothing behind matters.
        float clear = exp2(-through / WATER_HALF_DEPTH);
        color.rgb += (1.0 - color.a) * (1.0 - clear) * WATER_DEEP_SCALE * color.rgb;
        color.a = 1.0 - (1.0 - color.a) * clear;
    }
#endif

    highp float fading = min(dist_sq * fog_inv_dist_sq, 1.0);
    float fog_t = clamp(fading * fog_scale + fog_bias, 0.0, 1.0);
    float fog = fog_min + fog_range * fog_t * fog_t * (3.0 - 2.0 * fog_t);
    color_out = mix(color, vec4(fog_color, 1.0), fog);
#ifdef FACE_OUTLINES
    // the quad's outer edges, about a pixel wide: the distance to its nearest side, in pixels
    vec2 to_edge = min(v_outline, 1.0 - v_outline) / fwidth(v_outline);
    if (min(to_edge.x, to_edge.y) < 1.0)
        color_out = vec4(vec3(1.0, 1.0, 0.0), 1.0);
#endif
}
