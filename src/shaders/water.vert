#version 300 es

// 
// bbbbddddzzzzzzzzzyyyyyyyxxxxxxx    (x, y in half blocks, z in 1/8; the face's cell's light: d sky darkness, b block light)
//nnntttt DDDDDDyyyyyyyyyxxxxxxxxx    (D a top face's depth: the 4 cells' around the vertex summed)
//10987654321098765432109876543210
layout (location = 0) in uvec2 a_in;
// Camera block: identical in every vertex shader, see README.md
layout (std140) uniform Camera {
    highp mat4 cam_projection_view;
    highp vec3 cam_pos;
    highp float cam_sun;
};
uniform vec3 m_translation;

// water_depth.vert computes gl_Position the same way; invariant makes both programs give bit-identical depth, which
// the colour pass after the depth-only pass relies on (depth test LEQUAL)
invariant gl_Position;

const float FRACT_UNIT = 1.0f / 8.0f;

out highp vec2 v_tex_coord;
// the texture's layer: the face's, the same at its every vertex (flat: not interpolated)
flat out uint v_tex_layer;
// vertex to camera; linear across a triangle, so the fragment shader gets the exact distance for the fog
smooth out highp vec3 v_to_cam;
// the face's brightness by its cell's light (the brighter of the sky light's and the block light's, as on the blocks:
// cube_solid.vert)
flat out float v_light;
// the depth of the water under it (a top face's, else 0), in blocks: its colour darkens by it (water.frag)
smooth out float v_depth;
#ifdef FACE_OUTLINES
// FACE_OUTLINES (Settings.debug.faceOutlines): 0 on the quad's outer edges, by the vertex's place among its quad's 6 (two
// triangles; the meshers write the diagonal they share as vertices 0, 2 of the first and 0, 1 of the second: x is 0 on
// the first's edge 0-1 and the second's 1-2, y on the first's 1-2 and the second's 0-2), so merged faces show (as in cube_solid.vert)
smooth out vec2 v_outline;
#endif

// sky light's falloff per level (Settings.light.falloff, set by WorldRenderer); cam_sun: the sky light's strength (sun.js)
const float LIGHT_FALLOFF = /*@LIGHT_FALLOFF*/ 0.0;

// block light 0..15 to its brightness (cube_solid.vert)
float block_brightness(float block) {
    float r = 1.0f - block / 15.0f;
    float dark = pow(LIGHT_FALLOFF, 7.0f);
    return dark + (1.0f - dark) * (1.0f - r) / (r * 3.0f + 1.0f);
}

void main() {
    uint a_in_bits = a_in.x;
    uint a_in_aux_bits = a_in.y;

    uint x = (a_in_bits >> 0) & 0x7Fu;
    uint y = (a_in_bits >> 7) & 0x7Fu;
    uint z = (a_in_bits >> 14) & 0x1FFu;
    uint dir = (a_in_aux_bits >> 29) & 0x7u;
    uint tex = (a_in_aux_bits >> 25) & 0xFu;

    float m_x = float(a_in_aux_bits & 0x1FFu) * FRACT_UNIT;
    float m_y = float(a_in_aux_bits >> 9 & 0x1FFu) * FRACT_UNIT;
    // x, y in half blocks (faces by quarters next to shaped blocks)
    vec3 pos = vec3(float(x) * 0.5f, float(y) * 0.5f, float(z) * FRACT_UNIT) + m_translation;

    gl_Position = cam_projection_view * vec4(pos, 1.0f);

    v_to_cam = cam_pos - pos;
    v_tex_coord = vec2(m_x, m_y);
    v_tex_layer = tex;
    float sky = 15.0f - float((a_in_bits >> 23) & 0xFu), block = float((a_in_bits >> 27) & 0xFu);
    v_light = max(pow(LIGHT_FALLOFF, (15.0f - sky * cam_sun) * (7.0f / 15.0f)), block_brightness(block));
    v_depth = float((a_in_aux_bits >> 18) & 0x3Fu) * 0.25f;
#ifdef FACE_OUTLINES
    int quad_vertex = gl_VertexID % 6;
    v_outline = vec2(quad_vertex == 2 || quad_vertex == 3, quad_vertex == 0 || quad_vertex == 4);
#endif
}
