/**
 * A multisampled framebuffer (colour and depth) the size of the canvas: the frame is drawn into it ({@link bind}) and
 * its samples averaged into the canvas ({@link resolve}). The sample count is ours to choose: the context's own
 * multisampling (antialias: true) is the browser's choice, usually 4.
 */
export class MultisampleTarget {
    /** @type {WebGL2RenderingContext} */
    #gl;
    /** @type {WebGLFramebuffer} */
    #framebuffer;
    #width = 0;
    #height = 0;
    /** the colour and depth renderbuffers, with their formats
     * @type {{buffer: WebGLRenderbuffer, format: GLenum}[]} */
    #buffers = [];
    /** the samples per pixel
     * @type {number} */
    samples;
    /** a single-sample copy of the depth (copyDepth): a framebuffer with a depth texture; null until enableDepthCopy
     * @type {{framebuffer: WebGLFramebuffer, texture: WebGLTexture | null} | null} */
    #depthCopy = null;

    /**
     * @param {WebGL2RenderingContext} gl
     * @param {number} samples the samples per pixel asked for, at least 2: the GPU's highest count up to it is used
     *   (WebGL 2 has at least 4), its lowest if it has none up to it
     * @returns {MultisampleTarget}
     */
    static create(gl, samples) {
        // the canvas's colour format: resolving into it needs the same (RGB8 for a context without alpha)
        const format = gl.getContextAttributes().alpha ? gl.RGBA8 : gl.RGB8;
        // the counts the GPU has for the colour format, highest first
        const supported = gl.getInternalformatParameter(gl.RENDERBUFFER, format, gl.SAMPLES);
        // none that few (some phones' GPUs have only 4): the fewest it has
        const count = Array.from(supported).find(s => s <= samples) ?? Math.min(...supported);
        if (count === undefined || count < 2)
            throw new Error(`no multisampling with up to ${samples} samples, the GPU has ${Array.from(supported)}`);
        return new MultisampleTarget(gl, count, format);
    }

    /**
     * Use {@link MultisampleTarget.create}.
     * @param {WebGL2RenderingContext} gl
     * @param {number} samples
     * @param {GLenum} format the colour format
     */
    constructor(gl, samples, format) {
        this.#gl = gl;
        this.samples = samples;
        this.#framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.#framebuffer);
        for (const [bufferFormat, attachment] of [[format, gl.COLOR_ATTACHMENT0], [gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT]]) {
            const buffer = gl.createRenderbuffer();
            gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
            gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, buffer);
            this.#buffers.push({ buffer, format: bufferFormat });
        }
        gl.bindRenderbuffer(gl.RENDERBUFFER, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        this.resize();
    }

    /**
     * Sizes the buffers as the canvas's drawing buffer (after the canvas is resized): their contents are lost, as the
     * canvas's are.
     */
    resize() {
        const gl = this.#gl;
        const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
        if (width === this.#width && height === this.#height)
            return;
        this.#width = width;
        this.#height = height;
        for (const { buffer, format } of this.#buffers) {
            gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
            gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, format, width, height);
        }
        gl.bindRenderbuffer(gl.RENDERBUFFER, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.#framebuffer);
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        if (status !== gl.FRAMEBUFFER_COMPLETE)
            throw new Error(`multisampled framebuffer (${this.samples} samples, ${width}x${height}) incomplete: 0x${status.toString(16)}`);
        if (this.#depthCopy !== null)
            this.#sizeDepthCopy();
    }

    /**
     * Makes {@link copyDepth} possible: a depth texture the size of the framebuffer (its format: blitting needs the same).
     */
    enableDepthCopy() {
        const gl = this.#gl;
        this.#depthCopy = { framebuffer: gl.createFramebuffer(), texture: null };
        this.#sizeDepthCopy();
    }

    /** the depth copy's texture (a new one: its storage is immutable) the size of the framebuffer */
    #sizeDepthCopy() {
        const gl = this.#gl, copy = /** @type {NonNullable<typeof this.#depthCopy>} */ (this.#depthCopy);
        if (copy.texture !== null)
            gl.deleteTexture(copy.texture);
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, this.#width, this.#height);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, copy.framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        if (status !== gl.FRAMEBUFFER_COMPLETE)
            throw new Error(`depth copy framebuffer incomplete: 0x${status.toString(16)}`);
        copy.texture = texture;
    }

    /**
     * Copies the depth drawn so far into the depth texture (a sample per pixel; enableDepthCopy first), during a frame:
     * draws go on to the multisampled framebuffer.
     * @returns {WebGLTexture} the depth texture (DEPTH_COMPONENT24, nearest filtered)
     */
    copyDepth() {
        const gl = this.#gl, width = this.#width, height = this.#height, copy = /** @type {NonNullable<typeof this.#depthCopy>} */ (this.#depthCopy);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.#framebuffer);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, copy.framebuffer);
        gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.#framebuffer);
        return /** @type {WebGLTexture} */ (copy.texture);
    }

    /** draws go to it from now: before the frame's clear */
    bind() {
        this.#gl.bindFramebuffer(this.#gl.FRAMEBUFFER, this.#framebuffer);
    }

    /** averages the samples into the canvas, at the frame's end; draws go to the canvas after it */
    resolve() {
        const gl = this.#gl, width = this.#width, height = this.#height;
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.#framebuffer);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
        gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
}
