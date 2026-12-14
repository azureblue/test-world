import { Program } from "../gl.js";
import { rgb, Settings, settingsParams } from "../settings.js";
import { Resources } from "../utils.js";

/** a tile's size, blocks (whatever the cells'): the window is meshed again when the camera crosses into another tile */
const TILE_BLOCKS = 192;

/**
 * The clouds (Settings.clouds): a layer of boxes, one per cloud cell, a cell cloud where their node graph says
 * (gen/collection/clouds.js: never repeating), drifting along +x with the world's time. Meshed by their worker
 * (worker/cloudWorker.js: the graph, the cells' tops and bottoms merged into rectangles, their sides into runs) in a
 * window around the camera, in the clouds' own frame (the drift taken off), reaching Settings.clouds.distance: a window
 * of tiles, a tile more than it reaches each way, meshed again when the camera crosses into another tile (the one meshed
 * drawn meanwhile: it still reaches), sliding with the drift (u_origin).
 *
 * Semi-transparent, drawn last (over the water too) with a depth pre-pass, as the water: their depth first, then their
 * colour where they're the nearest, so a pixel blends only the nearest cloud face (no box's top seen through its own
 * side, no darker seams). Shaded by face as the blocks (the day's face lights); each cloud its own opacity (a share of
 * Settings.clouds.opacity: the generator's, in the vertices); fading out at the far end.
 */
export class CloudRenderer {
    /** @type {WebGL2RenderingContext} */
    #gl;
    #program;
    #origin;
    #size;
    #faceLight;
    #faceLights = new Float32Array(6);
    #worker;
    /** whether it's loaded (it says so: asked before, the request would be lost) */
    #workerReady = false;
    #seed = 0;
    #vao;
    #vertexBuffer;
    #indexBuffer;
    #indices = 0;
    /** a tile, cells; tiles from the middle one to the window's edge */
    #tile;
    #radius;
    /** the window drawn: its corner (cells, the clouds' frame), its seed */
    #meshed = { x0: NaN, y0: NaN, seed: NaN };
    /** the one asked for (null: none) */
    #asked = null;
    #requests = 0;

    /**
     * @param {WebGL2RenderingContext} gl
     * @param {Program} program clouds.vert / clouds.frag
     * @param {number} seed the world's
     */
    constructor(gl, program, seed) {
        this.#gl = gl;
        this.#program = program;
        const c = Settings.clouds;
        program.use();
        this.#origin = program.getUniformLocation("u_origin");
        this.#size = program.getUniformLocation("u_size");
        this.#faceLight = program.getUniformLocation("u_face_light");
        gl.uniform4f(program.getUniformLocation("u_color"), ...rgb(c.color), c.opacity);
        const fadeStart = c.distance * (1 - c.fadeShare);
        gl.uniform2f(program.getUniformLocation("u_fade"), fadeStart, 1 / Math.max(1e-3, c.distance - fadeStart));

        // the window: reaching the distance from anywhere in the middle tile, and a tile more (the camera in the next
        // one while it's meshed again); a corner's place is 16 bits (65535 cells across)
        this.#tile = Math.max(1, Math.round(TILE_BLOCKS / c.cellSize));
        this.#radius = Math.ceil(c.distance / c.cellSize / this.#tile) + 1;
        this.#vao = gl.createVertexArray();
        this.#vertexBuffer = gl.createBuffer();
        this.#indexBuffer = gl.createBuffer();
        gl.bindVertexArray(this.#vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.#vertexBuffer);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribIPointer(0, 4, gl.UNSIGNED_SHORT, 0, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.#indexBuffer);
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);

        // the settings changed from their defaults (URL parameters), so the worker has the same
        this.#worker = new Worker(Resources.relativeToRoot(`./worker/cloudWorker.js?${settingsParams()}`), { type: "module" });
        this.#worker.onmessage = ({ data }) => {
            if (data.ready) {
                this.#workerReady = true;
                program.use();
                gl.uniform1f(program.getUniformLocation("u_opacity_step"), 1 / data.opacityLevels);
            }
            else
                this.#onMesh(data);
        };
        this.setSeed(seed);
    }

    /** the clouds of another seed (a world's own) */
    setSeed(seed) {
        this.#seed = seed | 0;
    }

    /**
     * Shaded as the blocks by the time of day: full sky light's brightness, by each face's direction (Settings.clouds.shading
     * of it).
     * @param {import("../sun.js").DayCycle} day
     */
    setDayCycle(day) {
        const s = Settings.clouds.shading;
        for (let i = 0; i < 6; i++)
            this.#faceLights[i] = day.brightness * (1 - s + s * day.faceLights[i]);
        this.#program.use();
        this.#gl.uniform1fv(this.#faceLight, this.#faceLights);
    }

    /** a window meshed by the worker: drawn from now on (unless another was asked for since) */
    #onMesh({ id, seed, x0, y0, vertices, indices }) {
        if (this.#asked === null || this.#asked.id !== id)
            return;
        this.#asked = null;
        const gl = this.#gl;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.#vertexBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        // the index buffer's binding is the vertex array's
        gl.bindVertexArray(this.#vao);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
        gl.bindVertexArray(null);
        this.#indices = indices.length;
        this.#meshed = { x0, y0, seed };
    }

    /**
     * Draws them (after everything else; blending's function the renderer's: premultiplied).
     * @param {{x: number, y: number, z: number}} camPos
     * @param {number} time the world's, seconds (their drift)
     * @returns {number} the triangles drawn (in each of the two passes)
     */
    draw(camPos, time) {
        const gl = this.#gl, c = Settings.clouds, cell = c.cellSize, tile = this.#tile, r = this.#radius;
        // the clouds' x at the world's x: moved back by the drift
        const drift = time * c.speed + c.offset;
        const tx = Math.floor((camPos.x - drift) / cell / tile), ty = Math.floor((camPos.y - c.offset) / cell / tile);
        const x0 = (tx - r) * tile, y0 = (ty - r) * tile, m = this.#meshed, asked = this.#asked;
        // another window: asked for once (the newest when the one asked for comes back)
        if (this.#workerReady && (x0 !== m.x0 || y0 !== m.y0 || this.#seed !== m.seed) &&
            (asked === null || asked.x0 !== x0 || asked.y0 !== y0 || asked.seed !== this.#seed)) {
            this.#asked = { id: ++this.#requests, x0, y0, seed: this.#seed };
            this.#worker.postMessage({ ...this.#asked, n: (2 * r + 1) * tile });
        }
        if (this.#indices === 0)
            return 0;
        this.#program.use();
        gl.uniform3f(this.#origin, m.x0 * cell + drift, m.y0 * cell + c.offset, c.height);
        gl.uniform2f(this.#size, cell, c.thickness);
        // inside the layer the faces around are seen from inside too
        const inside = camPos.z > c.height && camPos.z < c.height + c.thickness;
        if (inside)
            gl.disable(gl.CULL_FACE);
        gl.bindVertexArray(this.#vao);
        // their depth, then their colour where they're the nearest (as the water's pre-pass)
        gl.colorMask(false, false, false, false);
        gl.drawElements(gl.TRIANGLES, this.#indices, gl.UNSIGNED_INT, 0);
        gl.colorMask(true, true, true, true);
        gl.depthMask(false);
        gl.depthFunc(gl.LEQUAL);
        gl.enable(gl.BLEND);
        gl.drawElements(gl.TRIANGLES, this.#indices, gl.UNSIGNED_INT, 0);
        gl.disable(gl.BLEND);
        gl.depthFunc(gl.LESS);
        gl.depthMask(true);
        if (inside)
            gl.enable(gl.CULL_FACE);
        gl.bindVertexArray(null);
        return this.#indices / 3;
    }
}
