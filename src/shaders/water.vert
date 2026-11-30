#version 300 es

// 
//         zzzzzzzzzyyyyyyyxxxxxxx    (x, y in half blocks, z in 1/8)
//nnntttt       yyyyyyyyyxxxxxxxxx
//10987654321098765432109876543210
layout (location = 0) in uvec2 a_in;
// Camera block: identical in every vertex shader, see README.md
layout (std140) uniform Camera {
    highp mat4 cam_projection_view;
    highp vec3 cam_pos;
};
uniform vec3 m_translation;

// water_depth.vert computes gl_Position the same way; invariant makes both programs give bit-identical depth, which
// the colour pass after the depth-only pass relies on (depth test LEQUAL)
invariant gl_Position;

const float FRACT_UNIT = 1.0f / 8.0f;

out highp vec3 v_tex_coord;
// vertex to camera; linear across a triangle, so the fragment shader gets the exact distance for the fog
smooth out highp vec3 v_to_cam;
#ifdef FACE_OUTLINES
// FACE_OUTLINES (Settings.debug.faceOutlines): 0 on the quad's outer edges, by the vertex's place among its quad's 6 (two
// triangles; the meshers write the diagonal they share as vertices 0, 2 of the first and 0, 1 of the second: x is 0 on
// the first's edge 0-1 and the second's 1-2, y on the first's 1-2 and the second's 0-2), so merged faces show (as in cube_solid.vert)
smooth out vec2 v_outline;
#endif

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
    v_tex_coord = vec3(m_x, m_y, float(tex));
#ifdef FACE_OUTLINES
    int quad_vertex = gl_VertexID % 6;
    v_outline = vec2(quad_vertex == 2 || quad_vertex == 3, quad_vertex == 0 || quad_vertex == 4);
#endif
}
