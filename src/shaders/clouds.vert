#version 300 es
// The clouds (render/cloudRenderer.js, meshed by worker/cloudWorker.js: the cloud cells around the camera, their tops,
// bottoms and sides merged). a_in: the corner's place in cells along x and y from the meshed window's corner, its
// height (0 the layer's bottom, 1 its top), its face (norm_to_light_map's order: 0 up, 1 front -y, 2 left -x, 3 back +y,
// 4 right +x, 5 down) and its cloud's opacity level (face | level << 3; the level 1..OPACITY_LEVELS)
layout (location = 0) in uvec4 a_in;
// Camera block: identical in every vertex shader, see README.md
layout (std140) uniform Camera {
    highp mat4 cam_projection_view;
    highp vec3 cam_pos;
    highp float cam_sun;
};
// the window's corner in the world (x drifting with the clouds; z the layer's bottom); a cell's size, the layer's
// thickness (blocks)
uniform highp vec3 u_origin;
uniform highp vec2 u_size;
// each face's brightness (CloudRenderer.setDayCycle: full sky light's, shaded by the face's direction)
uniform float u_face_light[6];
// 1 / OPACITY_LEVELS (gen/collection/clouds.js): a level's share of the opacity
uniform float u_opacity_step;

out float v_light;
flat out float v_opacity;
// from the camera, sideways (the fade by distance)
smooth out highp vec2 v_from_cam;

void main() {
    vec3 pos = u_origin + vec3(vec2(a_in.xy) * u_size.x, float(a_in.z) * u_size.y);
    gl_Position = cam_projection_view * vec4(pos, 1.0f);
    v_light = u_face_light[a_in.w & 7u];
    v_opacity = float(a_in.w >> 3) * u_opacity_step;
    v_from_cam = pos.xy - cam_pos.xy;
}
