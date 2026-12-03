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
uniform mediump sampler2DArray u_array_sampler;
in highp vec3 v_tex_coord;
flat in uint o_norm;
smooth in highp vec3 v_to_cam;
smooth in float v_shadow;
smooth in vec3 v_light;
#ifdef FACE_OUTLINES
// 0 on the quad's outer edges (cube_solid.vert)
smooth in vec2 v_outline;
#endif
out vec4 color_out;
// the faces' shading by direction (up, front, left, back, right, down, the two diagonals): the sky's, the sun's and the
// moon's light on each, relative to full sky light (sun.js: DayCycle); above 1 on a face brighter than an up one (the
// sun or the moon low)
uniform float norm_to_light_map[8];
// how much of it light from no direction keeps (block light, the sky light deep in caves): enough to tell faces apart
const float AMBIENT_FACE_CONTRAST = 0.3f;

void main() {

    vec4 tex = texture(u_array_sampler, v_tex_coord);
#if defined(CUTOUT) && !defined(ALPHA_TO_COVERAGE)
    // the cutout pass (leaves with holes): only this variant discards, the opaque blocks keep early depth testing
    if (tex.a < 0.5)
        discard;
#endif
    float sun_face = norm_to_light_map[o_norm];
    float ambient_face = 1.0f - AMBIENT_FACE_CONTRAST * (1.0f - min(sun_face, 1.0f));
    float light = max(v_light.x * mix(ambient_face, sun_face, v_light.z), v_light.y * ambient_face);
    vec4 tex_lighted = vec4(tex.xyz * light, tex.a);
    vec4 tex_shadowed = mix(tex_lighted, vec4(0.0, 0.0, 0.0, 1.0), smoothstep(0.0, 1.0, v_shadow));
    // highp: distances squared go far beyond the mediump range
    highp float fading = min(dot(v_to_cam, v_to_cam) * fog_inv_dist_sq, 1.0);
    float fog_t = clamp(fading * fog_scale + fog_bias, 0.0, 1.0);
    float fog = fog_min + fog_range * fog_t * fog_t * (3.0 - 2.0 * fog_t);
    color_out = mix(tex_shadowed, vec4(fog_color, 1.0), fog);
#ifdef ALPHA_TO_COVERAGE
    // the cutout pass with MSAA: the alpha is the share of the pixel's samples covered (the mipmaps' averaged alpha
    // gives the holes' edges in between values), instead of the discard
    color_out.a = tex.a;
#endif
    // color_out.a = alpha;
#ifdef FACE_OUTLINES
    // the quad's outer edges, about a pixel wide
    vec2 to_edge = v_outline / fwidth(v_outline);
    if (min(to_edge.x, to_edge.y) < 1.0)
        color_out = vec4(vec3(1.0, 0.0, 1.0), 1.0);
#endif
}
