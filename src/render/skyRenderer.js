import { Camera } from "../camera.js";
import { FVec3 } from "../geom.js";
import { Program } from "../gl.js";
import { Settings } from "../settings.js";

/**
 * The sky (sky.vert / sky.frag): the colour gradient, the sun's glow and its blocky disc, the moon's opposite it. One triangle covering the
 * screen on the far plane, drawn after the opaque blocks. The sun's size comes from Settings.sky; the sun is moved
 * ({@link SkyRenderer.setSun}) and the colours set for its height ({@link SkyRenderer.setLook}) by WorldRenderer.setDayCycle.
 */
export class SkyRenderer {
    /** @type {WebGL2RenderingContext} */
    #gl;
    /** @type {Program} */
    #program;
    /** the view vectors' uniforms */
    #forward;
    #right;
    #up;
    /** the view direction at the screen's right and top edges minus forward, per unit of the camera's right and up:
     * tan(fov / 2) * aspect, tan(fov / 2) */
    #scaleX;
    #scaleY;
    /** the sun's uniforms: the direction towards it, the two axes across it */
    #sunDir;
    #sunU;
    #sunV;
    /** the size of the sun's pixels: tan(sunSize) / sunPixels */
    #sunCell;
    /** the colours' uniforms (setLook), the glow's exponent */
    #zenith;
    #horizon;
    #sunColor;
    #sunGlow;
    #sunLow;
    #moonColor;
    #moonGlow;
    #moonGlowExponent;
    #glowExponent;
    /** setSun's vectors: towards the sun, the two axes across it */
    #dir = new FVec3(0, 0, 0);
    #u = new FVec3(0, 0, 0);
    #v = new FVec3(0, 0, 0);

    /**
     * @param {WebGL2RenderingContext} gl
     * @param {Program} program sky.vert / sky.frag
     * @param {number} fieldOfView the vertical field of view, radians
     * @param {number} aspect width / height
     */
    constructor(gl, program, fieldOfView, aspect) {
        this.#gl = gl;
        this.#program = program;
        this.#forward = program.getUniformLocation("sky_forward");
        this.#right = program.getUniformLocation("sky_right");
        this.#up = program.getUniformLocation("sky_up");
        this.#scaleX = Math.tan(fieldOfView / 2) * aspect;
        this.#scaleY = Math.tan(fieldOfView / 2);
        this.#sunDir = program.getUniformLocation("sun_dir");
        this.#sunU = program.getUniformLocation("sun_u");
        this.#sunV = program.getUniformLocation("sun_v");

        const s = Settings.sky;
        program.use();
        gl.uniform1f(program.getUniformLocation("sky_height"), s.gradientHeight);
        gl.uniform1f(program.getUniformLocation("sun_radius"), s.sunPixels);
        this.#zenith = program.getUniformLocation("sky_zenith");
        this.#horizon = program.getUniformLocation("sky_horizon");
        this.#sunColor = program.getUniformLocation("sun_color");
        this.#sunGlow = program.getUniformLocation("sun_glow");
        this.#sunLow = program.getUniformLocation("sun_low");
        this.#moonColor = program.getUniformLocation("moon_color");
        this.#moonGlow = program.getUniformLocation("moon_glow");
        this.#moonGlowExponent = tenPercentExponent(s.moonGlowSize);
        // the moon's radius in the sun's pixels (the same grid, seen from the other side)
        gl.uniform1f(program.getUniformLocation("moon_radius"), s.sunPixels * Math.tan(s.moonSize * Math.PI / 180) / Math.tan(s.sunSize * Math.PI / 180));
        this.#glowExponent = tenPercentExponent(s.sunGlowSize);
        this.#sunCell = Math.tan(s.sunSize * Math.PI / 180) / s.sunPixels;
    }

    /**
     * Moves the sun: its direction and the two axes across it (its pixel grid, on the plane facing it; sky.frag draws
     * the disc from them every frame); leaves the sky program in use.
     * @param {number} elevation degrees above the horizon
     * @param {number} azimuth degrees, like the camera's yaw (0 along +x, growing clockwise seen from above)
     */
    setSun(elevation, azimuth) {
        const gl = this.#gl, rad = Math.PI / 180;
        const e = elevation * rad, a = azimuth * rad;
        const dir = this.#dir, u = this.#u, v = this.#v;
        dir.set(Math.cos(e) * Math.cos(a), -Math.cos(e) * Math.sin(a), Math.sin(e));
        // two axes across it (one horizontal, unless the sun is straight up), scaled to the pixel size
        u.set(-dir.y, dir.x, 0);
        if (u.magnitude < 1e-6)
            u.set(1, 0, 0);
        u.normalizeIn();
        dir.crossOut(u, v);
        const scale = 1 / this.#sunCell;
        u.mulByScalarInPlace(scale);
        v.mulByScalarInPlace(scale);
        this.#program.use();
        gl.uniform3fv(this.#sunDir, dir.values);
        gl.uniform3fv(this.#sunU, u.values);
        gl.uniform3fv(this.#sunV, v.values);
    }

    /**
     * The sky's colours, the sun's colour and glow, the moon's for the sun's height; leaves the sky program in use.
     * @param {import("../sun.js").DayCycle} look
     */
    setLook(look) {
        const gl = this.#gl;
        this.#program.use();
        gl.uniform3fv(this.#zenith, look.zenith);
        gl.uniform3fv(this.#horizon, look.horizon);
        gl.uniform3fv(this.#sunColor, look.sunColor);
        gl.uniform2f(this.#sunGlow, look.glow, this.#glowExponent);
        gl.uniform1f(this.#sunLow, look.lowGlow);
        gl.uniform4fv(this.#moonColor, look.moon);
        gl.uniform2f(this.#moonGlow, look.moonGlow, this.#moonGlowExponent);
    }

    /**
     * Draws the sky, after the opaque blocks: on the far plane with depth test LEQUAL, so only the pixels they left
     * empty run its fragment shader.
     * @param {Camera} camera
     */
    draw(camera) {
        const gl = this.#gl;
        const { direction, right, up } = camera;
        const scaleX = this.#scaleX, scaleY = this.#scaleY;
        this.#program.use();
        gl.uniform3f(this.#forward, direction.x, direction.y, direction.z);
        gl.uniform3f(this.#right, right.x * scaleX, right.y * scaleX, right.z * scaleX);
        gl.uniform3f(this.#up, up.x * scaleY, up.y * scaleY, up.z * scaleY);
        gl.depthFunc(gl.LEQUAL);
        gl.depthMask(false);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.depthMask(true);
        gl.depthFunc(gl.LESS);
    }
}

/**
 * The exponent k for which cos(angle)^k is 10% at the given angle: a highlight that size around a direction.
 * @param {number} degrees
 */
function tenPercentExponent(degrees) {
    return Math.log(0.1) / Math.log(Math.cos(degrees * Math.PI / 180));
}
