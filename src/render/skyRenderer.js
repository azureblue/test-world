import { Camera } from "../camera.js";
import { FVec3 } from "../geom.js";
import { Program } from "../gl.js";
import { Settings } from "../settings.js";

/**
 * The sky (sky.vert / sky.frag): the colour gradient, the sun's glow and its blocky disc, the moon's opposite it, the
 * stars. One triangle covering the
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
    /** the stars' cube map (texture unit STAR_UNIT) */
    #starMap;
    #starFrame;
    #stars;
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
        this.#starFrame = program.getUniformLocation("star_frame");
        this.#stars = program.getUniformLocation("stars");
        this.#moonGlow = program.getUniformLocation("moon_glow");
        this.#moonGlowExponent = tenPercentExponent(s.moonGlowSize);
        // the moon's radius in the sun's pixels (the same grid, seen from the other side)
        gl.uniform1f(program.getUniformLocation("moon_radius"), s.sunPixels * Math.tan(s.moonSize * Math.PI / 180) / Math.tan(s.sunSize * Math.PI / 180));
        this.#glowExponent = tenPercentExponent(s.sunGlowSize);
        this.#sunCell = Math.tan(s.sunSize * Math.PI / 180) / s.sunPixels;
        gl.uniform1i(program.getUniformLocation("star_map"), STAR_UNIT);
        this.#starMap = starMap(gl, s.stars);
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
     * The sky's colours, the sun's colour and glow, the moon's, the stars for the sun's height; leaves the sky program in
     * use.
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
        gl.uniformMatrix3fv(this.#starFrame, false, look.starFrame);
        gl.uniform1f(this.#stars, look.stars);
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
        gl.activeTexture(gl.TEXTURE0 + STAR_UNIT);
        gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.#starMap);
        gl.activeTexture(gl.TEXTURE0);
        gl.depthFunc(gl.LEQUAL);
        gl.depthMask(false);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.depthMask(true);
        gl.depthFunc(gl.LESS);
    }
}

/** the stars' texture unit (0: the blocks, 1: the scene's depth for the water) */
const STAR_UNIT = 2;

/**
 * The stars: a cube map, a texel each (square, size degrees across at a face's centre), share of the texels a star,
 * most faint (0.15 .. 1, cubed); the rest black. Made once, the same every time (a fixed seed).
 * @param {WebGL2RenderingContext} gl
 * @param {{share: number, size: number}} stars Settings.sky.stars
 */
function starMap(gl, { share, size }) {
    const cells = Math.max(1, Math.round(90 / size));
    let seed = 0x2545f491;
    // mulberry32
    const random = () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const face = new Uint8Array(cells * cells);
    for (let f = 0; f < 6; f++) {
        face.fill(0);
        for (let n = Math.round(share * cells * cells); n > 0; n--) {
            const b = random();
            face[Math.floor(random() * cells * cells)] = Math.round(255 * (0.15 + 0.85 * b * b * b));
        }
        gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, 0, gl.R8, cells, cells, 0, gl.RED, gl.UNSIGNED_BYTE, face);
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, null);
    return texture;
}

/**
 * The exponent k for which cos(angle)^k is 10% at the given angle: a highlight that size around a direction.
 * @param {number} degrees
 */
function tenPercentExponent(degrees) {
    return Math.log(0.1) / Math.log(Math.cos(degrees * Math.PI / 180));
}
