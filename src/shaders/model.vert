#version 300 es

// The model blocks (torches; mesh/modelMesher.js): a.x the position in sixteenths of a block in the chunk; a.y the
// texture coordinates in sixteenths, the texture, the direction (normal), the cell's light (d sky darkness, b block
// light), the shadow (s: AO 0..7 for 0..3, blended across the cell: modelMesher.js)
//   zzzzzzzzzzyyyyyyyyyyxxxxxxxxxx
//   sssbbbbddddnnnttttttttvvvvvuuuuu
//10987654321098765432109876543210
layout (location = 0) in uvec2 a_in;
// Camera block: identical in every vertex shader, see README.md
layout (std140) uniform Camera {
    highp mat4 cam_projection_view;
    highp vec3 cam_pos;
    highp float cam_sun;
};
uniform vec3 m_translation;
// the faces' shading by direction, as on the cubes (cube_solid.vert; sun.js: DayCycle)
uniform float norm_to_light_map[10];

out highp vec2 v_tex_coord;
// the texture's layer: the face's, the same at its every vertex (flat: not interpolated)
flat out uint v_tex_layer;
// vertex to camera; linear across a triangle, so the fragment shader gets the exact distance for the fog
smooth out highp vec3 v_to_cam;
// the face's brightness: the light at the vertex (from the cells around it: modelMesher.js), shaded by its direction
smooth out float v_light;
// its shadow (AO), as on the cubes (cube_solid.vert's values, between them for a blended one): how far towards black
smooth out float v_shadow;
const float[4] shadow_values = float[4](0.0f, 0.3f, 0.4f, 0.5f);

// sky light's falloff per level (Settings.light.falloff, set by WorldRenderer); cam_sun: the sky light's strength (sun.js)
const float LIGHT_FALLOFF = /*@LIGHT_FALLOFF*/ 0.0;
// how much of the shading by direction light from no direction keeps (cube_solid.vert)
const float AMBIENT_FACE_CONTRAST = 0.3f;

// as in cube_solid.vert
float block_brightness(float block) {
    float r = 1.0f - block / 15.0f;
    float dark = pow(LIGHT_FALLOFF, 7.0f);
    return dark + (1.0f - dark) * (1.0f - r) / (r * 3.0f + 1.0f);
}

void main() {
    vec3 pos = vec3(uvec3(a_in.x, a_in.x >> 10, a_in.x >> 20) & 0x3FFu) * (1.0f / 16.0f) + m_translation;
    gl_Position = cam_projection_view * vec4(pos, 1.0f);
    v_to_cam = cam_pos - pos;

    vec2 uv = vec2(uvec2(a_in.y, a_in.y >> 5) & 0x1Fu) * (1.0f / 16.0f);
    v_tex_coord = uv;
    v_tex_layer = a_in.y >> 10 & 0xFFu;

    // as on the cubes: the sky light shaded by direction, block light only a little
    float sky_face = norm_to_light_map[a_in.y >> 18 & 0x7u];
    float ambient_face = 1.0f - AMBIENT_FACE_CONTRAST * (1.0f - min(sky_face, 1.0f));
    float sky = 15.0f - float(a_in.y >> 21 & 0xFu), block = float(a_in.y >> 25 & 0xFu);
    float sky_light = pow(LIGHT_FALLOFF, (15.0f - sky * cam_sun) * (7.0f / 15.0f));
    v_light = max(sky_light * mix(ambient_face, sky_face, sky / 15.0f), block_brightness(block) * ambient_face);
    float ao = float(a_in.y >> 29 & 0x7u) * (3.0f / 7.0f);
    int below = min(int(ao), 2);
    v_shadow = mix(shadow_values[below], shadow_values[below + 1], ao - float(below));
}
