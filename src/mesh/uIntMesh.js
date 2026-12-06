import { CHUNK_SIZE } from "../chunk/chunk.js";
import { ChunkDataExt } from "../chunk/extChunk.js";
import { FVec3, IVec3, Vec3, vec3 } from "../geom.js";
import { TransferObject } from "../transfer.js";
import { perfDiff } from "../utils.js";
import { ChunkMesh, ChunkMesher, MeshData, MeshDataTransfer, MeshHandler } from "./mesh.js";

export class UIntMeshData extends MeshData {

    /**
    * @param {Vec3} mTranslation 
    * @param {Uint32Array} data 
    * @param {number} solidEnd
    * @param {number} liquidEnd
    * @param {number} xQuadEnd
    * @param {number} cutoutEnd the cutout cube faces (the solid faces' format) are from xQuadEnd to here
    * @param {number} [solidOpenEnd] the solid faces up to here have no solid block in front, the rest are covered by a
    *   cutout one (drawn opaque far away, it hides them: not drawn there); all by default
    * @param {number} [cutoutOpenEnd] the same for the cutout faces (from xQuadEnd)
    * @param {number} [modelEnd] the model blocks' vertices (mesh/modelMesher.js) are from cutoutEnd to here
    * @param {number} [models] how many model blocks those are (the stats)
    */
    constructor(mTranslation, data, solidEnd, liquidEnd, xQuadEnd, cutoutEnd, solidOpenEnd = solidEnd, cutoutOpenEnd = cutoutEnd, modelEnd = cutoutEnd, models = 0) {
        super();
        this.mTranslation = mTranslation;        
        this.data = data;
        this.solidEnd = solidEnd;
        this.liquidEnd = liquidEnd;
        this.xQuadEnd = xQuadEnd;
        this.cutoutEnd = cutoutEnd;
        this.solidOpenEnd = solidOpenEnd;
        this.cutoutOpenEnd = cutoutOpenEnd;
        this.modelEnd = modelEnd;
        this.models = models;
    }

    isEmpty() {
        return this.data.length === 0;
    }
}

export class UIntMeshDataTransfer extends MeshDataTransfer {

    /**
     * @param {MeshData} meshData
     * @returns {TransferObject}
     */
    transfer(meshData) {
        const uintMeshData = /** @type {UIntMeshData} */ (meshData);
        const transferData = {
            solidEnd: uintMeshData.solidEnd,
            liquidEnd: uintMeshData.liquidEnd,
            xQuadEnd: uintMeshData.xQuadEnd,
            cutoutEnd: uintMeshData.cutoutEnd,
            solidOpenEnd: uintMeshData.solidOpenEnd,
            cutoutOpenEnd: uintMeshData.cutoutOpenEnd,
            modelEnd: uintMeshData.modelEnd,
            models: uintMeshData.models,
            mTranslation: uintMeshData.mTranslation,
            data: uintMeshData.data.buffer
        };
        return new TransferObject(transferData, [uintMeshData.data.buffer]);
    }

    createFrom(data) {
        return new UIntMeshData(vec3(data.mTranslation.x, data.mTranslation.y, data.mTranslation.z), new Uint32Array(data.data), data.solidEnd, data.liquidEnd, data.xQuadEnd, data.cutoutEnd,
            data.solidOpenEnd, data.cutoutOpenEnd, data.modelEnd, data.models);
    }
}


/** the quads the 16-bit indices are for: as many as their vertices can be numbered (65536, 4 a quad) */
const QUADS_16 = 65536 / 4;

export class UIntMeshHandler extends MeshHandler {
     /** @type {WebGL2RenderingContext} */
    #gl;
    /** @type {number} */
    #aIn;
    /** @type {number} */
    #aInXQuads;
    /** @type {number} */
    #aInWater;
    /** @type {number} */
    #aInModels;
    /** the model meshes' quads' indices (each quad's 4 vertices as its 2 triangles, 0 1 2, 0 2 3), shared: 16-bit for a
     * mesh of up to QUADS_16 quads (most: half the bytes the GPU reads), made once; 32-bit for a bigger one, grown as a
     * mesh needs more (how many quads they're for)
     * @type {WebGLBuffer | null} */
    #quadIndices16 = null;
    /** @type {WebGLBuffer | null} */
    #quadIndices32 = null;
    #quadIndex32Capacity = 0;
    /** the chunk meshes uploaded (not freed): how many, their vertex buffers' bytes (the stats) */
    meshes = 0;
    meshBytes = 0;

    /** the shared quads' index buffers' bytes (the stats) */
    get indexBytes() {
        return (this.#quadIndices16 === null ? 0 : QUADS_16 * 6 * 2) + this.#quadIndex32Capacity * 6 * 4;
    }

    /**
     * @param {WebGL2RenderingContext} gl 
     * @param {number} aIn 
     * @param {number} aInXQuads
     * @param {number} aInWater
     * @param {number} aInModels
     */
    constructor(gl, aIn, aInXQuads, aInWater, aInModels) {
        super();
        this.#gl = gl;
        this.#aIn = aIn;
        this.#aInXQuads = aInXQuads;
        this.#aInWater = aInWater;
        this.#aInModels = aInModels;
    }

    /**
     * @param {UIntMeshData} meshData 
     * @return {UIntMesh}
     */
    upload(meshData) {
        const solidLen = meshData.solidEnd >> 1;
        const liquidLen = (meshData.liquidEnd - meshData.solidEnd) >> 1;
        const xQuadLen = (meshData.xQuadEnd - meshData.liquidEnd) >> 1;
        const cutoutLen = (meshData.cutoutEnd - meshData.xQuadEnd) >> 1;
        // drawn far away (the leaves opaque): without the faces covered by a cutout block
        const solidOpenLen = meshData.solidOpenEnd >> 1;
        const cutoutOpenLen = (meshData.cutoutOpenEnd - meshData.xQuadEnd) >> 1;
        const gl = this.#gl;
        const va = gl.createVertexArray();
        const vb = gl.createBuffer();
        gl.bindVertexArray(va);
        gl.enableVertexAttribArray(this.#aIn);
        gl.bindBuffer(gl.ARRAY_BUFFER, vb);
        gl.bufferData(gl.ARRAY_BUFFER, meshData.data, gl.STATIC_DRAW, 0, meshData.solidEnd);
        gl.vertexAttribIPointer(this.#aIn, 2, gl.UNSIGNED_INT, false, 0, 0);
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);

        const vaWater = gl.createVertexArray();
        const vbWater = gl.createBuffer();
        gl.bindVertexArray(vaWater);
        gl.enableVertexAttribArray(this.#aInWater);
        gl.bindBuffer(gl.ARRAY_BUFFER, vbWater);
        gl.bufferData(gl.ARRAY_BUFFER, meshData.data, gl.STATIC_DRAW, meshData.solidEnd, meshData.liquidEnd - meshData.solidEnd);
        gl.vertexAttribIPointer(this.#aInWater, 2, gl.UNSIGNED_INT, false, 0, 0);
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);


        const vaXQuads = gl.createVertexArray();
        const vbXQuads = gl.createBuffer();
        gl.bindVertexArray(vaXQuads);
        gl.enableVertexAttribArray(this.#aInXQuads);
        gl.bindBuffer(gl.ARRAY_BUFFER, vbXQuads);
        gl.bufferData(gl.ARRAY_BUFFER, meshData.data, gl.STATIC_DRAW, meshData.liquidEnd, meshData.xQuadEnd - meshData.liquidEnd);
        gl.vertexAttribIPointer(this.#aInXQuads, 2, gl.UNSIGNED_INT, false, 0, 0);
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);

        // cutout cube faces: the solid faces' format, the cube program's attribute (the cutout program is its variant)
        let vaCutout = null, vbCutout = null;
        if (cutoutLen > 0) {
            vaCutout = gl.createVertexArray();
            vbCutout = gl.createBuffer();
            gl.bindVertexArray(vaCutout);
            gl.enableVertexAttribArray(this.#aIn);
            gl.bindBuffer(gl.ARRAY_BUFFER, vbCutout);
            gl.bufferData(gl.ARRAY_BUFFER, meshData.data, gl.STATIC_DRAW, meshData.xQuadEnd, meshData.cutoutEnd - meshData.xQuadEnd);
            gl.vertexAttribIPointer(this.#aIn, 2, gl.UNSIGNED_INT, false, 0, 0);
            gl.bindVertexArray(null);
            gl.bindBuffer(gl.ARRAY_BUFFER, null);
        }

        // model blocks (mesh/modelMesher.js), the model program's attribute: 4 vertices a quad, drawn by the shared
        // quads' indices
        const modelLen = (meshData.modelEnd - meshData.cutoutEnd) >> 1;
        let vaModels = null, vbModels = null;
        let modelIndexType = gl.UNSIGNED_SHORT;
        if (modelLen > 0) {
            const indices = this.#quadIndices(modelLen >> 2);
            modelIndexType = modelLen >> 2 <= QUADS_16 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;
            vaModels = gl.createVertexArray();
            vbModels = gl.createBuffer();
            gl.bindVertexArray(vaModels);
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
            gl.enableVertexAttribArray(this.#aInModels);
            gl.bindBuffer(gl.ARRAY_BUFFER, vbModels);
            gl.bufferData(gl.ARRAY_BUFFER, meshData.data, gl.STATIC_DRAW, meshData.cutoutEnd, meshData.modelEnd - meshData.cutoutEnd);
            gl.vertexAttribIPointer(this.#aInModels, 2, gl.UNSIGNED_INT, false, 0, 0);
            gl.bindVertexArray(null);
            gl.bindBuffer(gl.ARRAY_BUFFER, null);
        }

        const mesh = new UIntMesh(va, vb, vaWater, vbWater, vaXQuads, vbXQuads, vaCutout, vbCutout, meshData.mTranslation,
            solidLen, liquidLen, xQuadLen, cutoutLen, solidOpenLen, cutoutOpenLen);
        mesh.vaModels = vaModels;
        mesh.vbModels = vbModels;
        mesh.modelLen = modelLen;
        mesh.modelIndexType = modelIndexType;
        mesh.models = meshData.models;
        // every pass's vertices are a part of its data (uploaded each to its buffer): their bytes all of it
        mesh.bytes = meshData.data.byteLength;
        this.meshes++;
        this.meshBytes += mesh.bytes;
        return mesh;
    }

    /**
     * The shared quads' indices for a mesh of this many quads: the 16-bit ones (made once, QUADS_16) if it fits, else the
     * 32-bit ones (grown by half again over what's asked: refilled, the same buffer, so the vertex arrays bound to it
     * before keep it).
     * @returns {WebGLBuffer}
     */
    #quadIndices(quads) {
        const gl = this.#gl;
        if (quads <= QUADS_16) {
            if (this.#quadIndices16 === null)
                this.#fill(this.#quadIndices16 = gl.createBuffer(), new Uint16Array(QUADS_16 * 6));
            return this.#quadIndices16;
        }
        if (quads > this.#quadIndex32Capacity) {
            const capacity = Math.ceil(quads * 1.5);
            this.#fill(this.#quadIndices32 ??= gl.createBuffer(), new Uint32Array(capacity * 6));
            this.#quadIndex32Capacity = capacity;
        }
        return this.#quadIndices32;
    }

    /** an index buffer filled with quads' indices (0 1 2, 0 2 3 a quad), as many as the array given holds */
    #fill(buffer, indices) {
        for (let q = 0, v = 0; q < indices.length / 6; q++, v += 4)
            indices.set([v, v + 1, v + 2, v, v + 2, v + 3], q * 6);
        const gl = this.#gl;
        // outside any vertex array (binding the element buffer would change the one bound)
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    }

    /**
     * @param {UIntMesh} mesh 
     */
    dispose(mesh) {
        const gl = this.#gl;
        this.meshes--;
        this.meshBytes -= mesh.bytes;
        gl.deleteBuffer(mesh.vb);
        gl.deleteVertexArray(mesh.va);
        gl.deleteBuffer(mesh.vbWater);
        gl.deleteVertexArray(mesh.vaWater);
        gl.deleteBuffer(mesh.vbXQuads);
        gl.deleteVertexArray(mesh.vaXQuads);
        gl.deleteBuffer(mesh.vbCutout);
        gl.deleteVertexArray(mesh.vaCutout);
        gl.deleteBuffer(mesh.vbModels);
        gl.deleteVertexArray(mesh.vaModels);
    }

    static unbind(gl) {
        gl.bindVertexArray(null);
    }
}

export class UIntMesh extends ChunkMesh {
    /** @type {WebGLVertexArrayObject} */
    va;
    /** @type {WebGLVertexArrayObject} */
    vaWater;
    /** @type {WebGLBuffer} */
    vaXQuads;
        /** @type {WebGLVertexArrayObject} */
    vb;
    /** @type {WebGLBuffer} */
    vbWater;
    /** @type {WebGLBuffer} */
    vbXQuads;
    /** @type {WebGLVertexArrayObject | null} null: no cutout faces */
    vaCutout;
    /** @type {WebGLBuffer | null} */
    vbCutout;
    /** @type {WebGLVertexArrayObject | null} null: no model blocks */
    vaModels = null;
    /** @type {WebGLBuffer | null} */
    vbModels = null;
    /** the model blocks' vertices */
    modelLen = 0;
    /** the model blocks in it (the stats) */
    models = 0;
    /** its model quads' indices' type (UIntMeshHandler: 16-bit for most meshes, 32-bit for a big one) */
    modelIndexType = 0;
    /** its vertex buffers' bytes, all its passes' (the stats) */
    bytes = 0;
    mTranslation;

    /**
     * @param {WebGLVertexArrayObject} va 
     * @param {WebGLBuffer} vb 
     * @param {WebGLVertexArrayObject} vaWater
     * @param {WebGLBuffer} vbWater
     * @param {WebGLVertexArrayObject} vaXQuads
     * @param {WebGLBuffer} vbXQuads
     * @param {WebGLVertexArrayObject | null} vaCutout
     * @param {WebGLBuffer | null} vbCutout
     * @param {FVec3} translation 
     * @param {number} solidLen
     * @param {number} liquidLen
     * @param {number} xQuadLen
     * @param {number} cutoutLen
     * @param {number} solidOpenLen the solid vertices drawn far away: the first ones, without the faces a cutout block
     *   covers (it's drawn opaque there)
     * @param {number} cutoutOpenLen the same for the cutout vertices
     */
    constructor(va, vb, vaWater, vbWater, vaXQuads, vbXQuads, vaCutout, vbCutout, translation, solidLen, liquidLen, xQuadLen, cutoutLen,
                solidOpenLen, cutoutOpenLen) {
        super();
        this.va = va;
        this.vb = vb;
        this.vaWater = vaWater;
        this.vbWater = vbWater;
        this.vaXQuads = vaXQuads;
        this.vbXQuads = vbXQuads;
        this.vaCutout = vaCutout;
        this.vbCutout = vbCutout;
        this.mTranslation = translation;
        this.solidLen = solidLen;
        this.liquidLen = liquidLen;
        this.xQuadLen = xQuadLen;
        this.cutoutLen = cutoutLen;
        this.solidOpenLen = solidOpenLen;
        this.cutoutOpenLen = cutoutOpenLen;
    }

    get modelTranslation() {
        return this.mTranslation;
    }
}


export class UIntMesher extends ChunkMesher {
    #lastMeshTime = 0;

    /**
      * @param {ChunkDataExt} chunkData
      * @param {Uint8Array | null} [light] the light of its cells (world/lighting.js); none: full sky light
      * @return {{data: Uint32Array, solidEnd: number, liquidEnd: number, xQuadEnd: number, cutoutEnd: number}}
      */
    mesh(chunkData, light = null) {
        throw new Error("Not implemented");
    }

    /**
     * @param {IVec3} position 
     * @param {ChunkDataExt} chunkData
     * @param {Uint8Array | null} [light] the light of its cells (world/lighting.js); none: full sky light
     * 
     * @returns {UIntMeshData}
     */
    createMesh(position, chunkData, light = null) {
        const meshStart = performance.now();
        const meshData = this.mesh(chunkData, light);
        this.#lastMeshTime = perfDiff(meshStart);
        return new UIntMeshData(vec3(position.x * CHUNK_SIZE, position.y * CHUNK_SIZE, position.z * CHUNK_SIZE),
            meshData.data, meshData.solidEnd, meshData.liquidEnd, meshData.xQuadEnd, meshData.cutoutEnd, meshData.solidOpenEnd, meshData.cutoutOpenEnd,
            meshData.modelEnd, meshData.models ?? 0);
    }

    lastMeshTime() {
        return this.#lastMeshTime;
    }
}

export class DrawStats {
    solidDraws = 0;
    solidTris = 0;
    waterDraws = 0;
    waterTris = 0;
    xQuadDraws = 0;
    xQuadTris = 0;
    /** model blocks (torches, fences, doors): draws, triangles, the blocks drawn */
    modelDraws = 0;
    modelTris = 0;
    models = 0;
    cutoutDraws = 0;
    cutoutTris = 0;
    /** the far leaves, drawn opaque (Settings.render.cutoutDistance): the cutout faces without the alpha test */
    opaqueCutoutDraws = 0;
    opaqueCutoutTris = 0;
    /** particles drawn (one instanced draw) */
    particles = 0;
    /** the animals drawn, and their draw calls (one instanced) and triangles (12 a box, before culling) */
    entities = 0;
    entityDraws = 0;
    entityTris = 0;

    reset() {
        this.solidDraws = 0;
        this.solidTris = 0;
        this.waterDraws = 0;
        this.waterTris = 0;
        this.xQuadDraws = 0;
        this.xQuadTris = 0;
        this.modelDraws = 0;
        this.modelTris = 0;
        this.models = 0;
        this.cutoutDraws = 0;
        this.cutoutTris = 0;
        this.opaqueCutoutDraws = 0;
        this.opaqueCutoutTris = 0;
        this.particles = 0;
        this.entities = 0;
        this.entityDraws = 0;
        this.entityTris = 0;
    }
}

export class UIntMeshDrawer {
    #gl;
    #uTranslation;
    #uXQuadsTranslation;
    #uWaterTranslation;
    #uCutoutTranslation;
    #uModelsTranslation;
    stats = new DrawStats();
    /**
     * @param {WebGL2RenderingContext} gl
     * @param {WebGLUniformLocation} uTranslation
     * @param {WebGLUniformLocation} uXQuadsTranslation
     * @param {WebGLUniformLocation} uWaterTranslation
     * @param {WebGLUniformLocation} uCutoutTranslation
     * @param {WebGLUniformLocation} uModelsTranslation
     */
    constructor(gl, uTranslation, uXQuadsTranslation, uWaterTranslation, uCutoutTranslation, uModelsTranslation) {
        this.#gl = gl;
        this.#uTranslation = uTranslation;
        this.#uXQuadsTranslation = uXQuadsTranslation;
        this.#uWaterTranslation = uWaterTranslation;
        this.#uCutoutTranslation = uCutoutTranslation;
        this.#uModelsTranslation = uModelsTranslation;
    }
    
    /**
     * @param {UIntMesh} mesh 
     * @param {boolean} [far] the chunk's leaves drawn opaque (Settings.render.cutoutDistance): without the faces they
     *   cover
     */
    draw(mesh, far = false) {
        const len = far ? mesh.solidOpenLen : mesh.solidLen;
        if (len === 0)
            return;
        const gl = this.#gl;
        gl.bindVertexArray(mesh.va);
        const modelTranslation = mesh.modelTranslation;
        gl.uniform3f(this.#uTranslation, modelTranslation.x, modelTranslation.y, modelTranslation.z);
        gl.drawArrays(gl.TRIANGLES, 0, len);
        this.stats.solidDraws++;
        this.stats.solidTris += len / 3;
    }

    /**
     * @param {UIntMesh} mesh 
     * @param {WebGLUniformLocation} [uTranslation] the translation uniform of the program in use, when it's not the
     *   water program (the water depth-only pre-pass)
     */
    drawNonSolids(mesh, uTranslation = this.#uWaterTranslation) {
        if (mesh.liquidLen === 0)
            return;
        const gl = this.#gl;
        gl.bindVertexArray(mesh.vaWater);
        const modelTranslation = mesh.modelTranslation;
        gl.uniform3f(uTranslation, modelTranslation.x, modelTranslation.y, modelTranslation.z);
        gl.drawArrays(gl.TRIANGLES, 0, mesh.liquidLen);
        this.stats.waterDraws++;
        this.stats.waterTris += mesh.liquidLen / 3;
    }

    /**
     * The cutout cube faces (leaves with holes), with the cutout program.
     * @param {UIntMesh} mesh
     * @param {WebGLUniformLocation} [uTranslation] the translation uniform of the program in use, when it's not the
     *   cutout program (the far leaves, drawn opaque: counted as such)
     */
    drawCutout(mesh, uTranslation = this.#uCutoutTranslation) {
        // drawn opaque (far away): without the faces between leaves (covered by a leaves block: hidden)
        const far = uTranslation !== this.#uCutoutTranslation, len = far ? mesh.cutoutOpenLen : mesh.cutoutLen;
        if (len === 0)
            return;
        const gl = this.#gl;
        gl.bindVertexArray(mesh.vaCutout);
        const modelTranslation = mesh.modelTranslation;
        gl.uniform3f(uTranslation, modelTranslation.x, modelTranslation.y, modelTranslation.z);
        gl.drawArrays(gl.TRIANGLES, 0, len);
        if (far) {
            this.stats.opaqueCutoutDraws++;
            this.stats.opaqueCutoutTris += len / 3;
        } else {
            this.stats.cutoutDraws++;
            this.stats.cutoutTris += len / 3;
        }
    }

    /**
     * @param {UIntMesh} mesh 
     */
    drawXQuads(mesh) {
        if (mesh.xQuadLen === 0)
            return;
        const gl = this.#gl;
        gl.bindVertexArray(mesh.vaXQuads);
        const modelTranslation = mesh.modelTranslation;
        gl.uniform3f(this.#uXQuadsTranslation, modelTranslation.x, modelTranslation.y, modelTranslation.z);
        gl.drawArrays(gl.TRIANGLES, 0, mesh.xQuadLen);
        this.stats.xQuadDraws++;
        this.stats.xQuadTris += mesh.xQuadLen / 3;
    }

    /**
     * The model blocks (torches), with the model program.
     * @param {UIntMesh} mesh
     */
    drawModels(mesh) {
        if (mesh.modelLen === 0)
            return;
        const gl = this.#gl;
        gl.bindVertexArray(mesh.vaModels);
        const modelTranslation = mesh.modelTranslation;
        gl.uniform3f(this.#uModelsTranslation, modelTranslation.x, modelTranslation.y, modelTranslation.z);
        // 4 vertices a quad, its 2 triangles by the shared quads' indices
        gl.drawElements(gl.TRIANGLES, mesh.modelLen / 4 * 6, mesh.modelIndexType, 0);
        this.stats.modelDraws++;
        this.stats.models += mesh.models;
        this.stats.modelTris += mesh.modelLen / 2;
    }
}

