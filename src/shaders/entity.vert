#version 300 es

// Entities (render/entityRenderer.js, docs/proposals/entities.md): an instance per box of an animal's model, its 36
// corners from gl_VertexID (6 faces of 2 triangles, no vertex buffer). a_m0..a_m2: the rows of its transform (the unit
// cube to the world: its size, turn, place); a_box: the size its faces are laid out for in the texture (texels: W, L, H;
// entityTexture.js textureSize: stretched over the box, whatever its size), the sky darkness at the animal (0..15,
// smooth: World.smoothLightAt); a_uv: its unwrapped faces' corner in the texture (texels), the block light at the
// animal (0..15, smooth).
layout (location = 0) in vec4 a_m0;
layout (location = 1) in vec4 a_m1;
layout (location = 2) in vec4 a_m2;
layout (location = 3) in vec4 a_box;
layout (location = 4) in vec3 a_uv;
// Camera block: identical in every vertex shader, see README.md
layout (std140) uniform Camera {
    highp mat4 cam_projection_view;
    highp vec3 cam_pos;
    highp float cam_sun;
};
// the faces' shading by direction, as on the cubes (cube_solid.vert; sun.js: DayCycle): up, front -y, left -x, back
// +y, right +x, down used, blended by the turned face's normal
uniform float norm_to_light_map[10];
// 1 / the texture's size
uniform vec2 u_texel;

// centroid: with MSAA a pixel on a face's edge runs the fragment shader at its centre, maybe outside the face, the
// texture coordinate carried on past the face's rectangle into the next one in the texture (another face, or none:
// a dark line along the edges, far away most); centroid keeps it inside the part of the pixel the face covers
centroid out highp vec2 v_uv;
smooth out highp vec3 v_to_cam;
flat out float v_light;

const float LIGHT_FALLOFF = /*@LIGHT_FALLOFF*/ 0.0;
// how much of the shading by direction light from no direction keeps (cube_solid.vert)
const float AMBIENT_FACE_CONTRAST = 0.3f;

// the faces: up, down, right +x, front +y, left -x, back -y (sheepModel.js boxFaces: their places in the texture)
const vec3 NORMALS[6] = vec3[6](vec3(0, 0, 1), vec3(0, 0, -1), vec3(1, 0, 0), vec3(0, 1, 0), vec3(-1, 0, 0), vec3(0, -1, 0));
// a face's two triangles: its corners (s, t), t from the texture's top, counter-clockwise seen from outside (the front
// faces: the back faces are culled; drawn, their edges would show through the front ones' as dark lines, far away
// most). The up face's order; the others (t down the side, not along an axis) reversed.
const vec2 CORNERS[6] = vec2[6](vec2(0, 0), vec2(1, 0), vec2(1, 1), vec2(0, 0), vec2(1, 1), vec2(0, 1));
const vec2 CORNERS_REVERSED[6] = vec2[6](vec2(0, 0), vec2(1, 1), vec2(1, 0), vec2(0, 0), vec2(0, 1), vec2(1, 1));

// as in cube_solid.vert
float block_brightness(float block) {
    float r = 1.0f - block / 15.0f;
    float dark = pow(LIGHT_FALLOFF, 7.0f);
    return dark + (1.0f - dark) * (1.0f - r) / (r * 3.0f + 1.0f);
}

void main() {
    int face = gl_VertexID / 6;
    vec2 st = face == 0 ? CORNERS[gl_VertexID % 6] : CORNERS_REVERSED[gl_VertexID % 6];
    float s = st.x, t = st.y;
    // the corner in the unit cube (each face seen from outside: s to the right, t down), its place in the texture
    vec3 w = vec3(a_box.xyz);
    vec3 p;
    vec4 rect;
    if (face == 0) { p = vec3(s, t, 1); rect = vec4(w.y, 0, w.x, w.y); }
    else if (face == 1) { p = vec3(s, t, 0); rect = vec4(w.y + w.x, 0, w.x, w.y); }
    else if (face == 2) { p = vec3(1, s, 1.0f - t); rect = vec4(0, w.y, w.y, w.z); }
    else if (face == 3) { p = vec3(1.0f - s, 1, 1.0f - t); rect = vec4(w.y, w.y, w.x, w.z); }
    else if (face == 4) { p = vec3(0, 1.0f - s, 1.0f - t); rect = vec4(w.y + w.x, w.y, w.y, w.z); }
    else { p = vec3(s, 0, 1.0f - t); rect = vec4(2.0f * w.y + w.x, w.y, w.x, w.z); }
    v_uv = (a_uv.xy + rect.xy + st * rect.zw) * u_texel;

    vec4 local = vec4(p, 1.0f);
    vec3 pos = vec3(dot(a_m0, local), dot(a_m1, local), dot(a_m2, local));
    gl_Position = cam_projection_view * vec4(pos, 1.0f);
    v_to_cam = cam_pos - pos;

    // the face's normal turned with the box (its size only scales along it), its shading blended from the six
    // directions' by its components squared
    vec3 n0 = NORMALS[face];
    vec3 n = normalize(vec3(dot(a_m0.xyz, n0), dot(a_m1.xyz, n0), dot(a_m2.xyz, n0)));
    vec3 n2 = n * n;
    float sky_face = n2.z * (n.z > 0.0f ? norm_to_light_map[0] : norm_to_light_map[5])
        + n2.x * (n.x > 0.0f ? norm_to_light_map[4] : norm_to_light_map[2])
        + n2.y * (n.y > 0.0f ? norm_to_light_map[3] : norm_to_light_map[1]);
    // as in model.vert: the sky light shaded by direction, block light only a little
    float ambient_face = 1.0f - AMBIENT_FACE_CONTRAST * (1.0f - min(sky_face, 1.0f));
    float sky = 15.0f - a_box.w, block = a_uv.z;
    float sky_light = pow(LIGHT_FALLOFF, (15.0f - sky * cam_sun) * (7.0f / 15.0f));
    v_light = max(sky_light * mix(ambient_face, sky_face, sky / 15.0f), block_brightness(block) * ambient_face);
}
