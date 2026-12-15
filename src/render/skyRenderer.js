import { Camera } from "../camera.js";
import { FVec3 } from "../geom.js";
import { Program } from "../gl.js";
import { Settings } from "../settings.js";

/**
 * The sky (sky.vert / sky.frag): the colour gradient, the sun's and the moon's glows and blocky discs, the stars. One
 * triangle covering the screen on the far plane, drawn after the opaque blocks. The sizes come from Settings.sky,
 * compiled in ({@link SkyRenderer.defines}); the rest from the time of day, in the Sky block ({@link SkyRenderer.setLook},
 * by WorldRenderer.setDayCycle).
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
    /** the size of the sun's pixels: tan(sunSize) / sunPixels */
    #sunCell;
    /** the Sky block's buffer (binding SKY_BINDING) and its contents (sky.frag, std140): the sun and the moon (dir,
     * glow, u, shows, v, color: 16 floats each), sky_zenith and stars, sky_horizon and sun_low (4 each), star_frame (3
     * rows, 4 each) */
    #skyBuffer;
    #skyData = new Float32Array(SKY_FLOATS);
    /** the stars' cube map (texture unit STAR_UNIT); the twinkle's time uniform */
    #starMap;
    #time;
    /** #setBody's vectors: towards it, the two axes across it */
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
        this.setView(fieldOfView, aspect);
        const s = Settings.sky;
        this.#sunCell = Math.tan(s.sunSize * Math.PI / 180) / s.sunPixels;

        // the Sky block: its layout checked against the shader's (std140: what setLook writes)
        const block = gl.getUniformBlockIndex(program.program, "Sky");
        const size = gl.getActiveUniformBlockParameter(program.program, block, gl.UNIFORM_BLOCK_DATA_SIZE);
        const layout = { "sun.glow": 3, "sun.shows": 7, "sun.v": 8, "sun.color": 12, "moon.dir": 16, sky_zenith: 32, stars: 35, sky_horizon: 36, sun_low: 39, star_frame: 40 };
        const names = Object.keys(layout), expected = Object.values(layout);
        const indices = gl.getUniformIndices(program.program, names);
        const active = indices.filter(i => i !== gl.INVALID_INDEX);
        const offsets = active.length > 0 ? gl.getActiveUniforms(program.program, active, gl.UNIFORM_OFFSET) : [];
        let k = 0;
        indices.forEach((index, i) => {
            if (index !== gl.INVALID_INDEX && offsets[k++] !== expected[i] * 4)
                throw new Error(`sky.frag: the Sky block's ${names[i]} at ${offsets[k - 1]}, not ${expected[i] * 4}`);
        });
        if (size !== SKY_FLOATS * 4)
            throw new Error(`sky.frag: the Sky block is ${size} bytes, not ${SKY_FLOATS * 4}`);
        gl.uniformBlockBinding(program.program, block, SKY_BINDING);
        this.#skyBuffer = gl.createBuffer();
        gl.bindBuffer(gl.UNIFORM_BUFFER, this.#skyBuffer);
        gl.bufferData(gl.UNIFORM_BUFFER, this.#skyData.byteLength, gl.DYNAMIC_DRAW);
        gl.bindBufferBase(gl.UNIFORM_BUFFER, SKY_BINDING, this.#skyBuffer);

        program.use();
        // the stars' texture only with them (Settings.sky.stars.enabled)
        gl.uniform1i(program.getUniformLocation("star_map"), STAR_UNIT);
        // null without STAR_TWINKLE: setting it does nothing
        this.#time = program.getUniformLocation("sky_time");
        this.#starMap = s.stars.enabled ? starMap(gl, s.stars) : null;
    }

    /**
     * The sky program's variant and values (withDefines): the sun, the moon (Settings.sky.drawSun, drawMoon), the stars
     * and their twinkle (Settings.sky.stars: enabled, twinkle.enabled) compiled in only when on; the sizes: the
     * gradient's height, the discs' radii, the glows' exponents, the twinkle's (given either way: every tag needs one).
     */
    static defines() {
        const sky = Settings.sky, stars = sky.stars, twinkle = stars.twinkle;
        // the moon's radius in the sun's pixels
        const moonRadius = sky.sunPixels * Math.tan(sky.moonSize * Math.PI / 180) / Math.tan(sky.sunSize * Math.PI / 180);
        return {
            SKY_SUN: sky.drawSun || undefined, SKY_MOON: sky.drawMoon || undefined, SKY_STARS: stars.enabled || undefined,
            SKY_HEIGHT: sky.gradientHeight, SUN_RADIUS_SQ: sky.sunPixels * sky.sunPixels, MOON_RADIUS_SQ: moonRadius * moonRadius,
            SUN_GLOW_EXPONENT: tenPercentExponent(sky.sunGlowSize), MOON_GLOW_EXPONENT: tenPercentExponent(sky.moonGlowSize),
            STAR_TWINKLE: stars.enabled && twinkle.enabled || undefined, STAR_TWINKLE_AMOUNT: twinkle.amount, STAR_TWINKLE_SPEED: twinkle.speed
        };
    }

    /**
     * A body into the Sky block's data at float `at`: its direction, its glow's strength, the two axes across it (its
     * pixel grid, on the plane facing it, scaled to the sun's pixel size: sky.frag draws the discs from them), how much
     * its disc shows, its colour.
     * @param {number} at
     * @param {ArrayLike<number>} dir towards it, unit length
     * @param {ArrayLike<number>} color rgb
     * @param {number} glow
     * @param {number} shows
     */
    #setBody(at, dir, color, glow, shows) {
        const data = this.#skyData, u = this.#u, v = this.#v, d = this.#dir;
        d.set(dir[0], dir[1], dir[2]);
        // one axis horizontal, unless it's straight up or down
        u.set(-d.y, d.x, 0);
        if (u.magnitude < 1e-6)
            u.set(1, 0, 0);
        u.normalizeIn();
        d.crossOut(u, v);
        const scale = 1 / this.#sunCell;
        u.mulByScalarInPlace(scale);
        v.mulByScalarInPlace(scale);
        data.set(d.values, at);
        data[at + 3] = glow;
        data.set(u.values, at + 4);
        data[at + 7] = shows;
        data.set(v.values, at + 8);
        data.set(color, at + 12);
    }

    /**
     * The sun and the moon, the sky's colours, their colours and glows, the stars: the Sky block, in one upload.
     * Leaves the Sky buffer bound to UNIFORM_BUFFER.
     * @param {import("../sun.js").DayCycle} look
     */
    setLook(look) {
        const gl = this.#gl, data = this.#skyData;
        this.#setBody(0, look.sunDir, look.sunColor, look.glow, 1);
        this.#setBody(16, look.moonDir, look.moon.subarray(0, 3), look.moonGlow, look.moon[3]);
        data.set(look.zenith, 32);
        data[35] = look.stars;
        data.set(look.horizon, 36);
        data[39] = look.lowGlow;
        // row_major: the three directions as rows, star_frame * dir in the shader
        const frame = look.starFrame;
        for (let row = 0; row < 3; row++)
            data.set(frame.subarray(row * 3, row * 3 + 3), 40 + row * 4);
        gl.bindBuffer(gl.UNIFORM_BUFFER, this.#skyBuffer);
        gl.bufferSubData(gl.UNIFORM_BUFFER, 0, data);
    }

    /**
     * The view's shape (the screen resized).
     * @param {number} fieldOfView the vertical field of view, radians
     * @param {number} aspect width / height
     */
    setView(fieldOfView, aspect) {
        this.#scaleX = Math.tan(fieldOfView / 2) * aspect;
        this.#scaleY = Math.tan(fieldOfView / 2);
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
        // seconds, wrapped (an hour: the float keeps its precision; a tiny jump in the twinkle then)
        gl.uniform1f(this.#time, (performance.now() / 1000) % 3600);
        if (this.#starMap !== null) {
            gl.activeTexture(gl.TEXTURE0 + STAR_UNIT);
            gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.#starMap);
            gl.activeTexture(gl.TEXTURE0);
        }
        gl.depthFunc(gl.LEQUAL);
        gl.depthMask(false);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.depthMask(true);
        gl.depthFunc(gl.LESS);
    }
}

/** the stars' texture unit (0: the blocks, 1: the scene's depth for the water) */
const STAR_UNIT = 2;
/** the Sky block's binding (0: Camera, 1: Fog), its size in floats */
const SKY_BINDING = 2;
const SKY_FLOATS = 52;

/**
 * The stars: a cube map, a texel each (square, size degrees across at a face's centre), share of the texels a star:
 * r its brightness, most faint (0.15 .. 1, cubed), g its twinkle's phase; the rest black. Made once, the same every
 * time (a fixed seed).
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
    const face = new Uint8Array(cells * cells * 2);
    for (let f = 0; f < 6; f++) {
        face.fill(0);
        for (let n = Math.round(share * cells * cells); n > 0; n--) {
            const b = random(), i = Math.floor(random() * cells * cells) * 2;
            face[i] = Math.round(255 * (0.15 + 0.85 * b * b * b));
            face[i + 1] = Math.floor(random() * 256);
        }
        gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, 0, gl.RG8, cells, cells, 0, gl.RG, gl.UNSIGNED_BYTE, face);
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
