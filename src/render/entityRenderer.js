import { SHEEP_BOXES, SHEEP_TEXTURE_SIZE, sheepTexture } from "../entities/sheepModel.js";
import { Program } from "../gl.js";

/** floats per instance (a box): its transform's 3 rows, its size and the sky darkness, its texture corner and the
 * block light */
const INSTANCE_FLOATS = 19;
/** the entity texture's unit (0: the blocks, 1: the scene's depth, 2: the stars) */
const TEXTURE_UNIT = 3;

/**
 * Draws the entities (docs/proposals/entities.md): each box of each animal's model an instance of entity.vert (a box
 * from gl_VertexID), its transform worked out here from the animal's interpolated state and animation (EntityView).
 */
export class EntityRenderer {
    /** @type {WebGL2RenderingContext} */
    #gl;
    #program;
    #va;
    #vb;
    #texture;
    /** the instances, grown as needed */
    #data = new Float32Array(INSTANCE_FLOATS * 64);
    /** the vertex buffer's size (bytes), kept here: asking WebGL for it (getBufferParameter) waits for the GPU */
    #bufferBytes = 0;
    /** the last frame's boxes drawn */
    boxes = 0;
    /** an animal's light (draw) */
    #light = { sky: 0, block: 0 };

    /**
     * @param {WebGL2RenderingContext} gl
     * @param {Program} program entity.vert / entity.frag
     */
    constructor(gl, program) {
        this.#gl = gl;
        this.#program = program;
        program.use();
        gl.uniform1i(program.getUniformLocation("u_entity_texture"), TEXTURE_UNIT);
        gl.uniform2f(program.getUniformLocation("u_texel"), 1 / SHEEP_TEXTURE_SIZE, 1 / SHEEP_TEXTURE_SIZE);

        this.#va = gl.createVertexArray();
        this.#vb = gl.createBuffer();
        gl.bindVertexArray(this.#va);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.#vb);
        gl.bufferData(gl.ARRAY_BUFFER, this.#data.byteLength, gl.DYNAMIC_DRAW);
        this.#bufferBytes = this.#data.byteLength;
        const stride = INSTANCE_FLOATS * 4;
        [[0, 4, 0], [1, 4, 4], [2, 4, 8], [3, 4, 12], [4, 3, 16]].forEach(([location, size, offset]) => {
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset * 4);
            gl.vertexAttribDivisor(location, 1);
        });
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);

        this.#texture = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0 + TEXTURE_UNIT);
        gl.bindTexture(gl.TEXTURE_2D, this.#texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, SHEEP_TEXTURE_SIZE, SHEEP_TEXTURE_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, sheepTexture());
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.activeTexture(gl.TEXTURE0);
    }

    /**
     * @param {import("../entities/entityView.js").EntityView} entities
     * @param {{smoothLightAt: (x: number, y: number, z: number, out: {sky: number, block: number}) => void}} world the
     *   light at the animal's middle (World.smoothLightAt: blended between cells, no steps as it moves)
     */
    draw(entities, world) {
        const count = entities.all.size * SHEEP_BOXES.length;
        this.boxes = count;
        if (count === 0)
            return;
        if (this.#data.length < count * INSTANCE_FLOATS)
            this.#data = new Float32Array(count * INSTANCE_FLOATS * 2);
        const data = this.#data;
        let o = 0;
        for (const e of entities.all.values()) {
            const light = this.#light;
            world.smoothLightAt(e.x, e.y, e.z + 0.5, light);
            // the sheep's frame: its y (forward) along the yaw
            const c = Math.cos(e.yaw - Math.PI / 2), s = Math.sin(e.yaw - Math.PI / 2);
            const swing = Math.sin(e.walkPhase) * 0.6 * e.walkAmount;
            for (const box of SHEEP_BOXES) {
                // turned about its pivot, about the x axis: the head down, a leg forward or back
                const angle = box.turn === "head" ? e.headPitch : box.turn === "leg" ? (box.phase === 0 ? swing : -swing) : 0;
                const ca = Math.cos(angle), sa = Math.sin(angle);
                const [px, py, pz] = box.pivot ?? [0, 0, 0];
                // in sixteenths: the unit cube scaled to the box, moved to its place, turned about the pivot (y, z)
                const [fx, fy, fz] = box.from, [w, l, h] = box.size;
                // the model's matrix (sixteenths): columns for x, y, z of the unit cube, and its origin
                const ox = fx, oy = py + (fy - py) * ca - (fz - pz) * sa, oz = pz + (fy - py) * sa + (fz - pz) * ca;
                const col = [[w, 0, 0], [0, l * ca, l * sa], [0, -h * sa, h * ca], [ox, oy, oz]];
                // to the world: turned by the yaw about z, in blocks, at the feet
                for (let row = 0; row < 3; row++) {
                    for (let k = 0; k < 4; k++) {
                        const [mx, my, mz] = col[k];
                        const v = row === 0 ? c * mx - s * my : row === 1 ? s * mx + c * my : mz;
                        data[o + row * 4 + k] = v / 16 + (k === 3 ? (row === 0 ? e.x : row === 1 ? e.y : e.z) : 0);
                    }
                }
                data[o + 12] = w;
                data[o + 13] = l;
                data[o + 14] = h;
                data[o + 15] = light.sky;
                data[o + 16] = box.uv[0];
                data[o + 17] = box.uv[1];
                data[o + 18] = light.block;
                o += INSTANCE_FLOATS;
            }
        }
        const gl = this.#gl;
        this.#program.use();
        gl.activeTexture(gl.TEXTURE0 + TEXTURE_UNIT);
        gl.bindTexture(gl.TEXTURE_2D, this.#texture);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.#vb);
        if (data.byteLength > this.#bufferBytes) {
            gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
            this.#bufferBytes = data.byteLength;
        }
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * INSTANCE_FLOATS);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        gl.bindVertexArray(this.#va);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, count);
        gl.bindVertexArray(null);
    }
}
