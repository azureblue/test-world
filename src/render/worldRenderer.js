import { blockOctants, isShaped, octantsBox, opaqueTextureTable } from "../blocks.js";
import { TEXTURE_SIZE } from "../blockTextures.js";
import { Camera, FrustumCuller } from "../camera.js";
import { Chunk, CHUNK_SIZE } from "../chunk/chunk.js";
import { Fog } from "../fog.js";
import { FVec3, mat4, Projection } from "../geom.js";
import { Program, withDefines } from "../gl.js";
import { UIntMeshDrawer, UIntMeshHandler } from "../mesh/uIntMesh.js";
import { Settings } from "../settings.js";
import { DayCycle, dayCycle } from "../sun.js";
import { TextureArray } from "../textures.js";
import { GenericBuffer, Resources, writeVoxelWireframe } from "../utils.js";
import { PARTICLE_FLOATS, PARTICLE_INSTANCE, Particles } from "../world/particles.js";
import { World } from "../world/world.js";
import { MultisampleTarget } from "./multisampleTarget.js";
import { CloudRenderer } from "./cloudRenderer.js";
import { EntityRenderer } from "./entityRenderer.js";
import { FallingBlockRenderer } from "./fallingBlockRenderer.js";
import { SkyRenderer } from "./skyRenderer.js";

/**
 * Reads back the overdraw view and counts fragment shader invocations per covered pixel
 * (red channel, see shaders/overdraw.frag).
 */
class OverdrawStats {
    avg = 0;
    max = 0;
    #pixels = null;

    /** @param {WebGL2RenderingContext} gl */
    sample(gl) {
        const width = gl.drawingBufferWidth;
        const height = gl.drawingBufferHeight;
        if (this.#pixels === null || this.#pixels.length !== width * height * 4) {
            this.#pixels = new Uint8Array(width * height * 4);
        }
        const pixels = this.#pixels;
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        let sum = 0;
        let covered = 0;
        let max = 0;
        for (let i = 0; i < pixels.length; i += 4) {
            const shades = pixels[i];
            if (shades !== 0) {
                sum += shades;
                covered++;
                if (shades > max)
                    max = shades;
            }
        }
        this.avg = covered === 0 ? 0 : sum / covered;
        this.max = max;
    }
}

/**
 * The water program's variant: the optional effect (Settings.water) as a #define, compiled in only when on.
 */
function waterDefines() {
    const deep = Settings.water.deepColor;
    return { FRESNEL: Settings.water.fresnel ? true : undefined, WATER_COLOR_HALF_DEPTH: deep.halfDepth, WATER_COLOR_DEEP_SCALE: deep.scale };
}

/**
 * The water's depth seen from above (Settings.water.depth): only with the renderer's multisampled framebuffer (the
 * depth copied from it each frame, MultisampleTarget.copyDepth). Its values given either way (every tag needs one).
 * @param {boolean} multisampled
 */
function waterDepthDefines(multisampled) {
    const depth = Settings.water.depth;
    return {
        WATER_DEPTH: depth.enabled && multisampled || undefined,
        CAM_NEAR: Settings.camera.near, CAM_FAR: Settings.camera.far, WATER_HALF_DEPTH: depth.halfDepth, WATER_DEEP_SCALE: depth.deepColorScale
    };
}

/**
 * What the water program gets for one camera state (above or under water).
 * @param {number} colorScale the texture colour's scale
 * @param {number} alpha the water's alpha
 * @param {number} fresnelStrength
 */
function waterState(colorScale, alpha, fresnelStrength) {
    return {
        // water_color: multiplies vec4(texture.rgb, 1)
        color: new Float32Array([colorScale, colorScale, colorScale, alpha]),
        // fresnel: the strength and log2(1 - alpha), see water.frag
        fresnel: new Float32Array([fresnelStrength, Math.log2(Math.max(1 - alpha, 1e-6))])
    };
}

/**
 * What a frame drew.
 * @typedef {object} FrameStats
 * @property {number} chunksInRange loaded chunks in the render range
 * @property {number} chunksDrawn the ones in the view frustum
 * @property {boolean} inWater whether the camera counted as under water (fog, water faces from inside)
 */

/**
 * Draws the world from the camera: the opaque blocks, the cutout blocks (leaves with holes, alpha tested, their own
 * program so only they discard), the particles (block fragments, one instanced draw), the sky, the selected block's outline, plants, then water (blended, with an optional
 * depth pre-pass), then the clouds (blended, with their depth pre-pass). Owns the shader programs, the block textures and the Camera and Fog uniform
 * blocks (shaders/README.md) shared by them.
 */
export class WorldRenderer {
    /** @type {WebGL2RenderingContext} */
    #gl;
    #camera;
    #programs;
    #locations;
    #texArray;
    #cameraBuffer;
    #cameraOffsets;
    #fogBuffer;
    /** the fog state (Fog.get) the Fog buffer holds: it's written only when that changes */
    #fogInBuffer = null;
    #highlightBuffer;
    #highlightVertices = new Float32Array(72);
    // the automatic fog distance: as far as the loaded chunks reach from the camera in every direction. Chunks are
    // kept by their chunk distance from the camera's chunk (at most renderDistance), so in some directions the last
    // one is missing and the world ends half a chunk sooner; and the camera can be half a chunk off its chunk's centre
    #fog = new Fog(Settings.sky, Settings.water, Math.max(1, Settings.world.renderDistance - 1.5) * CHUNK_SIZE);
    // the water faces above water: the opacity; from inside water (the surface from below, air pockets) darker and
    // fainter, and no Fresnel (it would only get dark at a slant)
    #water = {
        above: waterState(1, Settings.water.opacity, Settings.water.fresnelStrength),
        under: waterState(Settings.water.underwater.faceColorScale,
            Settings.water.underwater.faceAlphaScale * Settings.water.opacity, 0)
    };
    #frustumCuller;
    #nearPlaneReach;
    /** @type {Projection} */
    #projection;
    #mProjection = mat4();
    #mView = mat4();
    #mProjectionView = mat4();
    #meshHandler;
    #meshDrawer;
    #visibleChunks = new GenericBuffer(2000);
    #overdraw = Settings.debug.overdraw;
    #overdrawStats;
    /** the frames are drawn into it and resolved to the canvas; null: drawn into the canvas (create)
     * @type {MultisampleTarget | null} */
    #msaa;
    /** whether the water shows its depth (Settings.water.depth, with msaa): the scene's depth copied before the water
     * @type {boolean} */
    #waterDepth;
    /** whether the cutout pass uses alpha to coverage (create)
     * @type {boolean} */
    #alphaToCoverage;
    /** chunks with their centre farther draw their leaves opaque (Settings.render.cutoutDistance), squared
     * @type {number} */
    #cutoutDistanceSq = Settings.render.cutoutDistance ** 2;
    /** @type {SkyRenderer} */
    #sky;
    /** @type {EntityRenderer} */
    #entities;
    /** @type {FallingBlockRenderer} */
    #falling;
    /** the particles' vertex array and instance buffer (room for Settings.particles.max), the camera vectors */
    #particles;

    /**
     * Whether the frames are drawn into a multisampled framebuffer of the renderer's (Settings.render.antialias
     * samples, WebGL 2 has at least 4), not into the canvas: then the canvas needs no depth buffer. Not in the
     * overdraw view: it reads the pixels back, a multisampled framebuffer can't be read.
     */
    static get multisampled() {
        return Settings.render.antialias >= 2 && !Settings.debug.overdraw && !Settings.render.browserMsaa;
    }

    /**
     * @param {WebGL2RenderingContext} gl
     * @param {import("../blockTextures.js").Pixels[]} textures the block textures by layer (loadBlockTextures)
     * @param {Camera} camera
     * @returns {Promise<WorldRenderer>}
     */
    static async create(gl, textures, camera) {
        const program = async (vert, frag, defines = {}) => {
            const replaced = new Set();
            const source = async (file) => {
                try {
                    return withDefines(await Resources.loadText(`shaders/${file}`), defines, replaced);
                } catch (e) {
                    throw new Error(`${file}: ${e.message}`);
                }
            };
            const vertSource = await source(vert), fragSource = await source(frag);
            // a value no shader has a default for would be silently left out
            for (const [name, value] of Object.entries(defines))
                if (value !== undefined && value !== true && !replaced.has(name))
                    throw new Error(`${vert} / ${frag}: no default value tagged /*@${name}*/`);
            return new Program(gl, vertSource, fragSource);
        };
        const cubeFrag = Settings.debug.overdraw ? "overdraw.frag" : "cube_solid.frag";
        // the quads' outlines (Settings.debug.faceOutlines): solid and leaves faces, water
        const light = { LIGHT_FALLOFF: Settings.light.falloff, FACE_OUTLINES: Settings.debug.faceOutlines || undefined };
        const msaa = WorldRenderer.multisampled ? MultisampleTarget.create(gl, Settings.render.antialias) : null;
        // alpha to coverage (Settings.render.alphaToCoverage) only with MSAA: with one sample per pixel it's no better
        // than the discard
        const alphaToCoverage = Settings.render.alphaToCoverage && msaa !== null;
        const programs = {
            cubeSolid: await program("cube_solid.vert", cubeFrag, light),
            // the cube program with the alpha test (cube_solid.frag, CUTOUT), for the cutout faces
            // with MSAA its alpha decides the samples covered (alpha to coverage) instead of the discard
            cubeCutout: await program("cube_solid.vert", cubeFrag, { ...light, CUTOUT: true, ALPHA_TO_COVERAGE: alphaToCoverage || undefined }),
            // the cube program with the cutout faces' opaque textures, for the far leaves (Settings.render.cutoutDistance)
            cubeCutoutFar: await program("cube_solid.vert", cubeFrag, { ...light, OPAQUE_CUTOUT: true }),
            xQuads: await program("x_quads.vert", "x_quads.frag", light),
            // model blocks (torches; mesh/modelMesher.js)
            models: await program("model.vert", "model.frag", { LIGHT_FALLOFF: Settings.light.falloff }),
            water: await program("water.vert", "water.frag", { ...light, ...waterDefines(), ...waterDepthDefines(msaa !== null) }),
            waterDepth: await program("water_depth.vert", "water_depth.frag"),
            blockHighlight: await program("blockhighlight.vert", "blockhighlight.frag"),
            particles: await program("particles.vert", "particles.frag"),
            sky: await program("sky.vert", "sky.frag", SkyRenderer.defines()),
            // the animals (docs/proposals/entities.md)
            entities: await program("entity.vert", "entity.frag", { LIGHT_FALLOFF: Settings.light.falloff }),
            clouds: await program("clouds.vert", "clouds.frag")
        };
        return new WorldRenderer(gl, programs, textures, camera, msaa, alphaToCoverage, await EntityRenderer.loadTextures());
    }

    /**
     * Use {@link WorldRenderer.create}.
     * @param {WebGL2RenderingContext} gl
     * @param {Record<string, Program>} programs the shader programs by name (create)
     * @param {import("../blockTextures.js").Pixels[]} textures the block textures by layer (loadBlockTextures)
     * @param {Camera} camera
     * @param {MultisampleTarget | null} msaa the frames are drawn into it, null: into the canvas
     * @param {boolean} alphaToCoverage whether the cutout program is its alpha to coverage variant
     * @param {ImageData[]} entityTextures the animals' looks' textures (EntityRenderer.loadTextures)
     */
    constructor(gl, programs, textures, camera, msaa, alphaToCoverage, entityTextures) {
        this.#gl = gl;
        this.#camera = camera;
        this.#programs = programs;
        const { cubeSolid, xQuads, water, waterDepth, blockHighlight, models } = programs;
        this.#faceLightsAt = [cubeSolid, programs.cubeCutout, programs.cubeCutoutFar, xQuads, models, programs.entities]
            .map(program => [program, program.getUniformLocation("norm_to_light_map")]);

        gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
        gl.lineWidth(5);
        if (this.#overdraw)
            gl.clearColor(0, 0, 0, 1);
        gl.enable(gl.DEPTH_TEST);
        gl.frontFace(gl.CCW);
        gl.enable(gl.CULL_FACE);
        gl.cullFace(gl.BACK);
        // blending is enabled only for the water pass, opaque passes skip the framebuffer read
        gl.disable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

        const aIn = cubeSolid.getAttribLocation("a_in");
        const aInXQuads = xQuads.getAttribLocation("a_in");
        const aInWater = water.getAttribLocation("a_in");
        const aInModels = models.getAttribLocation("a_in");
        const aInHighlight = blockHighlight.getAttribLocation("a_in");
        this.#highlightBuffer = gl.createBuffer();
        gl.useProgram(blockHighlight.program);
        gl.enableVertexAttribArray(aInHighlight);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.#highlightBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, this.#highlightVertices, gl.DYNAMIC_DRAW);
        gl.vertexAttribPointer(aInHighlight, 3, gl.FLOAT, false, 0, 0);
        this.#locations = { aInHighlight };

        gl.useProgram(cubeSolid.program);
        this.#texArray = TextureArray.create(gl, textures, TEXTURE_SIZE);

        // the Camera and Fog blocks (shaders/README.md): one buffer each, Camera bound to binding 0, Fog to 1, for all
        // programs that declare them (Camera the vertex shaders, Fog the fragment shaders)
        const blockBuffer = (program, name, binding) => {
            const size = gl.getActiveUniformBlockParameter(program.program, gl.getUniformBlockIndex(program.program, name), gl.UNIFORM_BLOCK_DATA_SIZE);
            const buffer = gl.createBuffer();
            gl.bindBuffer(gl.UNIFORM_BUFFER, buffer);
            gl.bufferData(gl.UNIFORM_BUFFER, size, gl.DYNAMIC_DRAW);
            gl.bindBuffer(gl.UNIFORM_BUFFER, null);
            gl.bindBufferBase(gl.UNIFORM_BUFFER, binding, buffer);
            for (const p of Object.values(programs)) {
                const index = gl.getUniformBlockIndex(p.program, name);
                if (index !== gl.INVALID_INDEX)
                    gl.uniformBlockBinding(p.program, index, binding);
            }
            return buffer;
        };
        this.#cameraBuffer = blockBuffer(cubeSolid, "Camera", 0);
        const cameraBlockIndices = gl.getUniformIndices(cubeSolid.program, ["cam_projection_view", "cam_pos", "cam_sun"]);
        const [projectionView, cameraPos, sun] = gl.getActiveUniforms(cubeSolid.program, cameraBlockIndices, gl.UNIFORM_OFFSET);
        this.#cameraOffsets = { projectionView, cameraPos, sun };
        // x_quads.frag: cube_solid's fragment shader is overdraw.frag in the overdraw view, without fog
        this.#fogBuffer = blockBuffer(xQuads, "Fog", 1);

        const cameraSettings = Settings.camera;
        const aspect = gl.drawingBufferWidth / gl.drawingBufferHeight;
        const fieldOfView = cameraSettings.fieldOfView * Math.PI / 180;
        this.#projection = new Projection(fieldOfView, aspect, cameraSettings.near, cameraSettings.far);
        this.#frustumCuller = new FrustumCuller(this.#projection.frustum, camera);
        this.#sky = new SkyRenderer(gl, programs.sky, fieldOfView, aspect);
        this.#setView(aspect);
        this.#entities = new EntityRenderer(gl, programs.entities, entityTextures);
        this.#clouds = Settings.clouds.enabled ? new CloudRenderer(gl, programs.clouds, Settings.world.seed) : null;
        this.setDayCycle(dayCycle);

        this.#locations.waterColor = water.getUniformLocation("water_color");
        // null without FRESNEL: setting it does nothing
        this.#locations.fresnel = water.getUniformLocation("fresnel");
        this.#locations.waterTranslation = water.getUniformLocation("m_translation");
        this.#locations.waterDepthTranslation = waterDepth.getUniformLocation("m_translation");
        this.#meshHandler = new UIntMeshHandler(gl, aIn, aInXQuads, aInWater, aInModels);
        this.#falling = new FallingBlockRenderer(this.#meshHandler);
        this.#meshDrawer = new UIntMeshDrawer(gl, cubeSolid.getUniformLocation("m_translation"),
            xQuads.getUniformLocation("m_translation"), this.#locations.waterTranslation,
            programs.cubeCutout.getUniformLocation("m_translation"), models.getUniformLocation("m_translation"));
        this.#overdrawStats = this.#overdraw ? new OverdrawStats() : null;
        this.#msaa = msaa;
        this.#alphaToCoverage = alphaToCoverage;
        // the water's depth: the scene's depth copied for the water shader (texture unit 1)
        this.#waterDepth = msaa !== null && Settings.water.depth.enabled;
        if (this.#waterDepth) {
            msaa.enableDepthCopy();
            water.use();
            gl.uniform1i(water.getUniformLocation("u_scene_depth"), 1);
            this.#locations.waterDepthOn = water.getUniformLocation("u_water_depth");
        }
        const cutoutFar = programs.cubeCutoutFar;
        cutoutFar.use();
        gl.uniform4uiv(cutoutFar.getUniformLocation("u_opaque_texture"), opaqueTextureTable());
        this.#locations.cutoutFarTranslation = cutoutFar.getUniformLocation("m_translation");

        // the particles: their array uploaded as it is (Particles.data), per instance the fields the shader takes
        // (position and size, texture patch, light; particles.vert); the corners come from gl_VertexID, so no vertex
        // buffer
        const particleVa = gl.createVertexArray(), particleVb = gl.createBuffer();
        gl.bindVertexArray(particleVa);
        gl.bindBuffer(gl.ARRAY_BUFFER, particleVb);
        gl.bufferData(gl.ARRAY_BUFFER, Settings.particles.max * PARTICLE_FLOATS * 4, gl.DYNAMIC_DRAW);
        const stride = PARTICLE_FLOATS * 4;
        const fields = PARTICLE_INSTANCE;
        for (const [location, size, field] of [[0, 4, fields.position], [1, 4, fields.texture], [2, 1, fields.light]]) {
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, field * 4);
            gl.vertexAttribDivisor(location, 1);
        }
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        const particleProgram = programs.particles;
        this.#particles = {
            va: particleVa, vb: particleVb,
            right: particleProgram.getUniformLocation("u_right"), up: particleProgram.getUniformLocation("u_up")
        };
    }

    /**
     * The particles: their instances uploaded, a camera-facing square each, alpha tested like the cutout blocks.
     * @param {Particles} particles
     */
    #drawParticles(particles) {
        const count = particles.count;
        if (count === 0)
            return;
        const gl = this.#gl, p = this.#particles, camera = this.#camera;
        this.#programs.particles.use();
        gl.uniform3f(p.right, camera.right.x, camera.right.y, camera.right.z);
        gl.uniform3f(p.up, camera.up.x, camera.up.y, camera.up.z);
        gl.bindBuffer(gl.ARRAY_BUFFER, p.vb);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, particles.data, 0, count * PARTICLE_FLOATS);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        gl.bindVertexArray(p.va);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
        gl.bindVertexArray(null);
        this.#meshDrawer.stats.particles = count;
    }

    /** uploads and frees the chunk meshes (for the world) */
    get meshHandler() {
        return this.#meshHandler;
    }

    /** draw calls and triangles of the last frame */
    get drawStats() {
        return this.#meshDrawer.stats;
    }

    /** with Settings.debug.overdraw: shader invocations per covered pixel, sampled every overdrawSampleInterval frames */
    get overdrawStats() {
        return this.#overdrawStats;
    }

    /**
     * Whether a chunk's leaves are drawn with their holes: its centre within the cutout distance of the camera.
     * @param {Chunk} chunk
     * @param {FVec3} camPos
     */
    #isNear(chunk, camPos) {
        return chunk.worldCenterPosition.dist2(camPos) <= this.#cutoutDistanceSq;
    }

    /**
     * The view's shape from the screen's aspect (width / height): the projection (the frustum culler has its frustum,
     * changed with it), the sky's.
     * @param {number} aspect
     */
    #setView(aspect) {
        const cameraSettings = Settings.camera;
        const fieldOfView = cameraSettings.fieldOfView * Math.PI / 180;
        this.#projection.set(fieldOfView, aspect, cameraSettings.near, cameraSettings.far);
        this.#projection.apply(this.#mProjection);
        // the farthest the near plane reaches from the eye (its corners); while any of it can be below the water surface
        // the camera counts as in water, otherwise the clipped surface leaves the lower part of the view without water
        this.#nearPlaneReach = cameraSettings.near * Math.hypot(1, Math.tan(fieldOfView / 2), Math.tan(fieldOfView / 2) * aspect);
        this.#sky.setView(fieldOfView, aspect);
    }

    /**
     * After the canvas's size changed (canvas.width, canvas.height): the viewport, the projection and the multisampled
     * framebuffer follow its drawing buffer.
     */
    resize() {
        const gl = this.#gl;
        const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
        gl.viewport(0, 0, width, height);
        this.#setView(width / height);
        this.#msaa?.resize();
    }

    /**
     * Draws by the time of day (sun.js): the sun and the moon, the sky's colours and the fog's, the sky light's strength
     * (cam_sun), the faces' shading (norm_to_light_map).
     * @param {DayCycle} day
     */
    setDayCycle(day) {
        const gl = this.#gl;
        this.#sky.setLook(day);
        this.#clouds?.setDayCycle(day);
        this.#skyLight[0] = day.skyLight;
        gl.bindBuffer(gl.UNIFORM_BUFFER, this.#cameraBuffer);
        gl.bufferSubData(gl.UNIFORM_BUFFER, this.#cameraOffsets.sun, this.#skyLight);
        // the fog under water: the water's colour as bright as full sky light
        this.#fog.setSky(day.horizon, day.brightness);
        this.#fogInBuffer = null;
        for (const [program, location] of this.#faceLightsAt) {
            program.use();
            gl.uniform1fv(location, day.faceLights);
        }
    }

    /** the programs shading faces by direction, with norm_to_light_map's location (null in the overdraw view,
     * overdraw.frag: setting it does nothing) */
    #faceLightsAt;

    /** the clouds (Settings.clouds.enabled), or none */
    #clouds;

    /**
     * The clouds' map from the world's seed (a saved world has its own).
     * @param {number} seed
     */
    setCloudSeed(seed) {
        this.#clouds?.setSeed(seed);
    }

    /** setDayCycle's cam_sun, written into the Camera buffer */
    #skyLight = new Float32Array(1);

    /**
     * Draws a frame. The camera's position and direction are the frame's (camera.update() done).
     * @param {World} world
     * @param {{x: number, y: number, z: number, block: number, box?: number[]} | null} highlight the block to outline (a
     *   model's box: World.raycasti's)
     * @param {boolean} sampleOverdraw with Settings.debug.overdraw: read back this frame's overdraw
     * @param {Particles} [particles] the block fragments to draw (updated for this frame)
     * @param {number} [time] the world's time, seconds (the clouds' drift)
     * @returns {FrameStats}
     */
    render(world, highlight, sampleOverdraw, particles = null, time = 0) {
        const gl = this.#gl;
        const { cubeSolid, cubeCutout, cubeCutoutFar, xQuads, water, waterDepth, blockHighlight, models } = this.#programs;
        const camera = this.#camera;
        const overdraw = this.#overdraw;
        const meshDrawer = this.#meshDrawer;
        const visibleChunks = this.#visibleChunks;

        camera.calculateViewMatrix(this.#mView);
        this.#mProjection.mulOut(this.#mView, this.#mProjectionView);
        const camPos = camera.position;
        const inWater = world.isInWater(camPos.x, camPos.y, camPos.z - this.#nearPlaneReach);
        const fogState = this.#fog.get(inWater);
        if (!overdraw) {
            const clearColor = fogState.clearColor;
            gl.clearColor(clearColor[0], clearColor[1], clearColor[2], 1);
        }

        this.#msaa?.bind();
        cubeSolid.use();
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.bindBuffer(gl.UNIFORM_BUFFER, this.#cameraBuffer);
        gl.bufferSubData(gl.UNIFORM_BUFFER, this.#cameraOffsets.projectionView, this.#mProjectionView._values, 0);
        gl.bufferSubData(gl.UNIFORM_BUFFER, this.#cameraOffsets.cameraPos, camPos._values, 0);
        if (this.#fogInBuffer !== fogState) {
            gl.bindBuffer(gl.UNIFORM_BUFFER, this.#fogBuffer);
            gl.bufferSubData(gl.UNIFORM_BUFFER, 0, fogState.uniformData, 0);
            this.#fogInBuffer = fogState;
        }
        gl.bindBuffer(gl.UNIFORM_BUFFER, null);

        this.#frustumCuller.updatePlanes();
        this.#texArray.bind(gl);
        let chunksInRange = 0;
        let chunksDrawn = 0;
        visibleChunks.reset();
        meshDrawer.stats.reset();
        if (overdraw) {
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE);
        }
        world.forEachChunkInRangeNearToFar(chunk => {
            chunksInRange++;
            if (!this.#frustumCuller.shouldDraw(chunk))
                return;
            chunksDrawn++;
            visibleChunks.put(chunk);
        });
        let farChunks = 0;
        for (const chunk of visibleChunks)
            if (!this.#isNear(chunk, camPos))
                farChunks++;
        // the far leaves opaque, without the discard, before the opaque blocks: what's under the canopy (the ground,
        // the trunks, the faces between the leaves) is then hidden before shading; the far program only when there are
        // far chunks (none with the default distance). Culled like the opaque blocks: without holes nothing shows a
        // face's back (the near ones below are drawn from both sides)
        if (farChunks > 0) {
            cubeCutoutFar.use();
            for (const chunk of visibleChunks)
                if (!this.#isNear(chunk, camPos))
                    meshDrawer.drawCutout(chunk.mesh, this.#locations.cutoutFarTranslation);
            cubeSolid.use();
        }
        // a far chunk without the faces its opaque leaves cover
        for (const chunk of visibleChunks)
            meshDrawer.draw(chunk.mesh, !this.#isNear(chunk, camPos));
        // the falling blocks (sand, gravel, snow), as blocks
        this.#falling.draw(world.entities, world, meshDrawer);
        // the near leaves after all opaque blocks, so they hide most of it before its fragment shader (with its
        // discard) runs. Drawn from both sides (no culling): a lone block shows its far faces through its holes, a
        // tree's outer leaves their insides; the meshers draw one face between two leaves blocks (row_faces.hpp)
        cubeCutout.use();
        const alphaToCoverage = this.#alphaToCoverage;
        if (alphaToCoverage)
            gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
        gl.disable(gl.CULL_FACE);
        for (const chunk of visibleChunks)
            if (this.#isNear(chunk, camPos))
                meshDrawer.drawCutout(chunk.mesh);
        gl.enable(gl.CULL_FACE);
        if (alphaToCoverage)
            gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
        gl.bindVertexArray(null);
        if (overdraw) {
            gl.disable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            if (sampleOverdraw)
                this.#overdrawStats.sample(gl);
            return { chunksInRange, chunksDrawn, inWater };
        }

        if (particles !== null)
            this.#drawParticles(particles);

        // under water there's no sky to see: the clear colour (the water fog) stays
        if (!inWater)
            this.#sky.draw(this.#camera);

        if (highlight !== null) {
            gl.useProgram(blockHighlight.program);
            gl.bindBuffer(gl.ARRAY_BUFFER, this.#highlightBuffer);
            // a shaped block's box (a slab's half), a model block's (the ray cast's: turned with it, round its parts)
            const box = isShaped(highlight.block) ? octantsBox(blockOctants(highlight.block)) : highlight.box;
            writeVoxelWireframe(this.#highlightVertices, highlight.x, highlight.y, highlight.z, box);
            gl.bufferData(gl.ARRAY_BUFFER, this.#highlightVertices, gl.DYNAMIC_DRAW);
            gl.vertexAttribPointer(this.#locations.aInHighlight, 3, gl.FLOAT, false, 0, 0);
            gl.drawArrays(gl.LINES, 0, 24);
        }

        gl.disable(gl.CULL_FACE);
        // plants and models: their textures clamped, not repeating
        this.#texArray.bindClamped(gl);
        xQuads.use();
        for (const chunk of visibleChunks)
            meshDrawer.drawXQuads(chunk.mesh);
        models.use();
        for (const chunk of visibleChunks)
            meshDrawer.drawModels(chunk.mesh);
        this.#texArray.unbindClamped(gl);
        // the animals: closed boxes, their back faces culled
        gl.enable(gl.CULL_FACE);
        this.#entities.draw(world.entities, world);
        gl.disable(gl.CULL_FACE);
        meshDrawer.stats.entities = world.entities.all.size;
        meshDrawer.stats.entityDraws = this.#entities.boxes > 0 ? 1 : 0;
        meshDrawer.stats.entityTris = this.#entities.boxes * 12;

        // the depth of what's behind the water, for its shader (copied before the water's own depth is drawn)
        if (this.#waterDepth && !inWater) {
            const depth = this.#msaa.copyDepth();
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D, depth);
            gl.activeTexture(gl.TEXTURE0);
        }

        // water: with the pre-pass only the nearest water face is blended into a pixel, whatever the draw order:
        // depth first, then colour with depth writes off, so a farther face can't blend under a nearer one.
        // From outside we see the outer sides of the water; from inside the fog does the tinting and only the
        // inner sides are drawn (darker and fainter, water_color), so the surface is visible from below.
        gl.enable(gl.CULL_FACE);
        gl.cullFace(inWater ? gl.FRONT : gl.BACK);
        const prepass = Settings.water.prepass;
        if (prepass !== "off") {
            const depthOnly = prepass === "depth";
            (depthOnly ? waterDepth : water).use();
            const translation = depthOnly ? this.#locations.waterDepthTranslation : this.#locations.waterTranslation;
            gl.colorMask(false, false, false, false);
            for (const chunk of visibleChunks)
                meshDrawer.drawNonSolids(chunk.mesh, translation);
            gl.colorMask(true, true, true, true);
            gl.depthMask(false);
            gl.depthFunc(gl.LEQUAL);
        }
        water.use();
        if (this.#waterDepth)
            gl.uniform1f(this.#locations.waterDepthOn, inWater ? 0 : 1);
        const waterState = inWater ? this.#water.under : this.#water.above;
        gl.uniform4fv(this.#locations.waterColor, waterState.color);
        gl.uniform2fv(this.#locations.fresnel, waterState.fresnel);
        gl.enable(gl.BLEND);
        for (const chunk of visibleChunks)
            meshDrawer.drawNonSolids(chunk.mesh);
        gl.disable(gl.BLEND);
        gl.depthFunc(gl.LESS);
        gl.depthMask(true);
        gl.cullFace(gl.BACK);
        // the clouds last, over the water too (seen from above them it's behind them); under water no sky
        if (this.#clouds !== null && !inWater) {
            const cloudTris = this.#clouds.draw(camPos, time);
            meshDrawer.stats.cloudDraws = cloudTris > 0 ? 2 : 0;
            meshDrawer.stats.cloudTris = cloudTris * 2;
        }
        this.#msaa?.resolve();
        return { chunksInRange, chunksDrawn, inWater };
    }
}
