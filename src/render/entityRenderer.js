import { ENTITY_TEXTURE_SIZE, paintPatches, textureSize } from "../entities/entityTexture.js";
import { COLOURINGS, ENTITY_LOOKS } from "../entities/kinds.js";
import { Program } from "../gl.js";
import { Resources } from "../utils.js";

/** floats per instance (a box): its transform's 3 rows, its size and the sky darkness, its texture corner and the
 * block light */
const INSTANCE_FLOATS = 19;
/** each look's boxes as numbers (draw reads them every frame, no arrays made): per box its size (W, L, H), from, pivot
 * (sixteenths), how it turns (0 not, 1 the head, 2 a leg in phase 0, 3 a leg in phase 1), its texture corner (in the
 * texture of all the looks side by side: the look's own moved along by its place), the size its faces are laid out for
 * in the texture (textureSize) */
const BOX_FIELDS = 15;
const LOOK_BOXES = ENTITY_LOOKS.map((look, i) => Float64Array.from(look.model.flatMap(b => [...b.size, ...b.from,
    ...(b.pivot ?? [0, 0, 0]), b.turn === "head" ? 1 : b.turn === "leg" ? 2 + (b.phase ?? 0) : 0, b.uv[0] + i * ENTITY_TEXTURE_SIZE, b.uv[1],
    ...textureSize(b)])));
/** the texture of all the looks, side by side (texels) */
const ATLAS_WIDTH = ENTITY_LOOKS.length * ENTITY_TEXTURE_SIZE;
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
     * The looks' textures (ENTITY_LOOKS' order: images/entities/<texture>.png, the patches painted in the look's
     * colouring: paintPatches), for the constructor.
     * @returns {Promise<ImageData[]>}
     */
    static loadTextures() {
        return Promise.all(ENTITY_LOOKS.map(async look => {
            const src = `./images/entities/${look.texture}.png`;
            // its pixels as they are in the file (the patches' magenta exact: no colour space or alpha conversion)
            const blob = await (await fetch(Resources.relativeToRoot(src))).blob();
            const image = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
            if (image.width !== ENTITY_TEXTURE_SIZE || image.height !== ENTITY_TEXTURE_SIZE)
                throw new Error(`images/${src.slice(9)}: ${image.width} x ${image.height}, not ${ENTITY_TEXTURE_SIZE} square`);
            const canvas = new OffscreenCanvas(ENTITY_TEXTURE_SIZE, ENTITY_TEXTURE_SIZE), g = canvas.getContext("2d");
            g.drawImage(image, 0, 0);
            const pixels = g.getImageData(0, 0, ENTITY_TEXTURE_SIZE, ENTITY_TEXTURE_SIZE);
            if (look.colouring !== null)
                paintPatches(pixels.data, COLOURINGS[look.colouring]);
            return pixels;
        }));
    }

    /**
     * @param {WebGL2RenderingContext} gl
     * @param {Program} program entity.vert / entity.frag
     * @param {ImageData[]} textures the looks' (loadTextures)
     */
    constructor(gl, program, textures) {
        this.#gl = gl;
        this.#program = program;
        program.use();
        gl.uniform1i(program.getUniformLocation("u_entity_texture"), TEXTURE_UNIT);
        gl.uniform2f(program.getUniformLocation("u_texel"), 1 / ATLAS_WIDTH, 1 / ENTITY_TEXTURE_SIZE);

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
        // the looks side by side, each at its place along
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, ATLAS_WIDTH, ENTITY_TEXTURE_SIZE);
        textures.forEach((image, i) => gl.texSubImage2D(gl.TEXTURE_2D, 0, i * ENTITY_TEXTURE_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, image));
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
        let count = 0;
        for (const e of entities.all.values())
            count += LOOK_BOXES[e.kind].length / BOX_FIELDS;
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
            // the animal's frame: its y (forward) along the yaw
            const c = Math.cos(e.yaw - Math.PI / 2), s = Math.sin(e.yaw - Math.PI / 2);
            const swing = Math.sin(e.walkPhase) * 0.6 * e.walkAmount;
            const BOXES = LOOK_BOXES[e.kind];
            for (let b = 0; b < BOXES.length; b += BOX_FIELDS) {
                const w = BOXES[b], l = BOXES[b + 1], h = BOXES[b + 2], fx = BOXES[b + 3], fy = BOXES[b + 4], fz = BOXES[b + 5];
                const py = BOXES[b + 7], pz = BOXES[b + 8], turn = BOXES[b + 9];
                // turned about its pivot, about the x axis: the head down, a leg forward or back
                const angle = turn === 1 ? e.headPitch : turn === 2 ? swing : turn === 3 ? -swing : 0;
                const ca = Math.cos(angle), sa = Math.sin(angle);
                // in sixteenths: the unit cube scaled to the box, moved to its place, turned about the pivot (y, z); the
                // model's matrix has the columns (w, 0, 0), (0, l ca, l sa), (0, -h sa, h ca) and its origin
                const ox = fx, oy = py + (fy - py) * ca - (fz - pz) * sa, oz = pz + (fy - py) * sa + (fz - pz) * ca;
                // to the world: turned by the yaw about z (rows x: c mx - s my, y: s mx + c my, z: mz), in blocks, at the
                // feet
                const k = 1 / 16;
                data[o] = c * w * k;
                data[o + 1] = -s * l * ca * k;
                data[o + 2] = s * h * sa * k;
                data[o + 3] = (c * ox - s * oy) * k + e.x;
                data[o + 4] = s * w * k;
                data[o + 5] = c * l * ca * k;
                data[o + 6] = -c * h * sa * k;
                data[o + 7] = (s * ox + c * oy) * k + e.y;
                data[o + 8] = 0;
                data[o + 9] = l * sa * k;
                data[o + 10] = h * ca * k;
                data[o + 11] = oz * k + e.z;
                data[o + 12] = BOXES[b + 12];
                data[o + 13] = BOXES[b + 13];
                data[o + 14] = BOXES[b + 14];
                data[o + 15] = light.sky;
                data[o + 16] = BOXES[b + 10];
                data[o + 17] = BOXES[b + 11];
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
