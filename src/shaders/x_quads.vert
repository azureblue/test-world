#version 300 es
#define b1 1u
#define b11 3u
#define b111 7u
#define b1111 15u
#define b1_1111 31u
#define b11_1111 63u
#define b111_1111 127u
#define b_1111_1111 255u
#define b_1_1111_1111 511u
#define b_11_1111_1111 1023u
#define b_111_1111_1111 2047u
#define b_1111_1111_1111 4095u

// a_in.x: position, texture coordinates (h, w), texture, which diagonal (g); a_in.y: the light of the plant's cell, as in
//   the mesher's input: d sky darkness (15 - sky light), b block light
// gttttTTTThwzzzzzzzyyyyyyyxxxxxxx
//            bbbb  dddd
//10987654321098765432109876543210
layout (location = 0) in uvec2 a_in;
// Camera block: identical in every vertex shader, see README.md
layout (std140) uniform Camera {
    highp mat4 cam_projection_view;
    highp vec3 cam_pos;
    highp float cam_sun;
};
uniform vec3 m_translation;
// the faces' shading by direction, as in cube_solid.vert (the plants': the two diagonals, 6 and 7, their other sides 8
// and 9)
uniform float norm_to_light_map[10];
// as in cube_solid.vert: how much less the light from no direction (block light) is shaded by direction than sky light
const float AMBIENT_FACE_CONTRAST = 0.3f;

out highp vec2 v_tex_coord;
// the texture's layer: the face's, the same at its every vertex (flat: not interpolated)
flat out uint v_tex_layer;
// vertex to camera; linear across a triangle, so the fragment shader gets the exact distance for the fog
smooth out highp vec3 v_to_cam;
// the light's brightness: the cell's light, shaded by the quad's direction (as the cubes' faces)
flat out float v_light;

// sky light's falloff per level (Settings.light.falloff, set by WorldRenderer); cam_sun: the sky light's strength (sun.js)
const float LIGHT_FALLOFF = /*@LIGHT_FALLOFF*/ 0.0;

// as in cube_solid.vert
float block_brightness(float block) {
    float r = 1.0f - block / 15.0f;
    float dark = pow(LIGHT_FALLOFF, 7.0f);
    return dark + (1.0f - dark) * (1.0f - r) / (r * 3.0f + 1.0f);
}

void main() {
    uint x = (a_in.x >> 0) & b111_1111;
    uint y = (a_in.x >> 7) & b111_1111;
    uint z = (a_in.x >> 14) & b111_1111;

    float m_x = float(a_in.x >> 21 & 1u);
    float m_y = float(a_in.x >> 22 & 1u);
    uint tex_idx = (a_in.x >> 23) & b_1111_1111;

    vec3 pos = vec3(float(x), float(y), float(z)) + m_translation;

    // as in model.vert: the sky light shaded by direction, block light only a little. The side seen: the quad's (its
    // normal: diagonal 0 (1, -1, 0), 1 (1, 1, 0), sun.js) if the camera's in front of it, else the other one's; the same
    // for the quad's 4 vertices (they're all on its plane)
    uint diagonal = a_in.x >> 31;
    vec2 normal = diagonal == 0u ? vec2(1.0f, -1.0f) : vec2(1.0f, 1.0f);
    float sky_face = norm_to_light_map[(dot(cam_pos.xy - pos.xy, normal) >= 0.0f ? 6u : 8u) + diagonal];
    float ambient_face = 1.0f - AMBIENT_FACE_CONTRAST * (1.0f - min(sky_face, 1.0f));
    float sky = 15.0f - float(a_in.y >> 10 & b1111);
    float block = float(a_in.y >> 16 & b1111);
    float sky_light = pow(LIGHT_FALLOFF, (15.0f - sky * cam_sun) * (7.0f / 15.0f));
    v_light = max(sky_light * mix(ambient_face, sky_face, sky / 15.0f), block_brightness(block) * ambient_face);

    gl_Position = cam_projection_view * vec4(pos, 1.0f);

    v_to_cam = cam_pos - pos;
    v_tex_coord = vec2(m_x, m_y);
    v_tex_layer = tex_idx;
}
