#version 300 es
precision mediump float;
// the clouds' colour in full light and their opacity (Settings.clouds: color, opacity)
uniform vec4 u_color;
// the fade at the far end (Settings.clouds.distance): where it starts, 1 / its length
uniform highp vec2 u_fade;

in float v_light;
smooth in highp vec2 v_from_cam;
out vec4 color_out;

void main() {
    vec3 color = u_color.rgb * min(v_light, 1.0f);
    float t = clamp((length(v_from_cam) - u_fade.x) * u_fade.y, 0.0f, 1.0f);
    float alpha = u_color.a * (1.0f - t * t * (3.0f - 2.0f * t));
    // premultiplied (the blend: ONE, ONE_MINUS_SRC_ALPHA)
    color_out = vec4(color * alpha, alpha);
}
