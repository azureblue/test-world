import { loadBlockTextures, TEXTURE_SIZE } from "./blockTextures.js";
import { Camera } from "./camera.js";
import { pushOut } from "./entities/entityGrid.js";
import { FVec3 } from "./geom.js";
import { KeyboardInput, MouseInput } from "./input.js";
import { BlockInteraction } from "./interaction.js";
import { Inventory } from "./inventory.js";
import { ItemBar } from "./itemBar.js";
import { GameMenu } from "./menu/gameMenu.js";
import { FPSCounter } from "./perf.js";
import { Player, PlayerInput } from "./player.js";
import { WorldRenderer } from "./render/worldRenderer.js";
import { WorldInfo } from "./save/worldInfo.js";
import { WorldStore } from "./save/worldStore.js";
import { canGoFullscreen, enterFullscreen, isFullscreen, onFullscreenChange } from "./screenMode.js";
import { Settings } from "./settings.js";
import { StatsOverlay } from "./statsOverlay.js";
import { dayCycle } from "./sun.js";
import { Ticker } from "./ticker.js";
import { TouchControls, touchControlsWanted } from "./touch.js";
import { Particles } from "./world/particles.js";
import { World } from "./world/world.js";

/**
 * A saved world being played: what it is, where it's stored.
 * @typedef {{info: WorldInfo, store: WorldStore}} OpenWorld
 */

/**
 * The game in a page: the world, the player and the camera, the input, and the frame loop (simulation ticks, then
 * the world update and a render per animation frame). A saved world (OpenWorld) starts where the player left it and
 * is saved from the menu (Esc): the world worker saves its chunks, the game its record (the player); with
 * Settings.world.saveInterval also that often and when the page is hidden.
 */
export class Game {
    /** @type {World} */
    world;
    /** @type {Player} */
    player;
    /** @type {Camera} */
    camera;
    /** @type {WorldRenderer} */
    renderer;
    /** @type {Ticker} */
    ticker;
    /** @type {ItemBar} */
    itemBar;
    /** @type {BlockInteraction} */
    interaction;
    /** fragments of broken blocks */
    particles = new Particles();
    #paused = false;
    /** @type {OpenWorld | null} null: the world isn't saved */
    #openWorld = null;
    /** @type {GameMenu} */
    #menu;
    /** @type {Inventory} */
    #inventory;

    #keyboard;
    #mouse;
    /** the on-screen controls (a touch screen, Settings.touch); null: the mouse and the keys only
     * @type {TouchControls | null} */
    #touch = null;
    /** @type {HTMLCanvasElement} */
    #canvas;
    /** controls.variant held, and whether the wheel turned meanwhile (the variants scrolled: no next one on release) */
    #variantKey = { held: false, scrolled: false };
    #playerInput = new PlayerInput();
    #stats;
    #fpsCounter = new FPSCounter();
    #lastFrameTime = performance.now();
    #lastFrame = null;
    /** the world's time, seconds (World.worldTime: the server's; the page's own until it's known) */
    #time = 0;

    /**
     * Starts the game in the page: a canvas filling the window in the container, the item bar, the stats overlay
     * (an element with id "stats", see index.html).
     * @param {HTMLElement} container
     * @param {OpenWorld | null} [openWorld] the saved world to play (the world worker opens the same,
     *   Settings.world.id); null: a world that isn't saved
     * @returns {Promise<Game>}
     */
    static async start(container = document.body, openWorld = null) {
        const game = new Game();
        game.#openWorld = openWorld;
        await game.#init(container);
        game.#fpsCounter.start();
        game.#frame();
        return game;
    }

    async #init(container) {
        container.style.margin = "0";
        container.style.overflow = "hidden";
        const textures = await loadBlockTextures();

        const canvas = this.#canvas = document.createElement("canvas");
        container.appendChild(canvas);
        // a touch screen: the page styled for the touch controls (body.touch), the canvas at the screen's pixels
        const touch = touchControlsWanted();
        if (touch) {
            document.body.classList.add("touch");
            this.#fitCanvas();
        } else {
            canvas.width = window.innerWidth;
            canvas.height = window.innerHeight;
        }
        const gl = canvas.getContext("webgl2", {
            powerPreference: "high-performance",
            desynchronized: false,
            alpha: false,
            // no multisampling of its own (WebGL's default is on, the browser's sample count): the renderer draws into
            // its own multisampled framebuffer (Settings.render.antialias samples), and then the canvas needs no depth;
            // Settings.render.browserMsaa (temporary) compares with the browser's
            antialias: Settings.render.browserMsaa,
            depth: !WorldRenderer.multisampled
        });

        const cameraSettings = Settings.camera;
        this.camera = new Camera(new FVec3(...cameraSettings.startPosition));
        this.camera.changeYaw(cameraSettings.startYaw);
        this.camera.changePitch(cameraSettings.startPitch);
        this.renderer = await WorldRenderer.create(gl, textures, this.camera);
        this.renderer.setCloudSeed(this.#openWorld?.info.seed ?? Settings.world.seed);
        this.world = new World(this.renderer.meshHandler);
        this.player = new Player(this.world, cameraSettings.startPosition);
        this.ticker = new Ticker(Settings.simulation.tickRate, Settings.simulation.maxTicksPerFrame);
        this.itemBar = new ItemBar(container, Settings.interaction.itemBar, textures, TEXTURE_SIZE);
        this.#inventory = new Inventory(container, this.itemBar, textures, TEXTURE_SIZE,
            touch ? () => this.#showInventory(false) : null);
        this.interaction = new BlockInteraction(this.world, this.player, this.itemBar, this.particles);
        this.#stats = new StatsOverlay(document.getElementById("stats"));
        this.#menu = new GameMenu(container, this.#openWorld?.info.name ?? null, {
            resume: () => {
                this.paused = false;
                this.#lockMouse();
            },
            save: () => this.save(),
            // the touch controls: the inventory from the menu (no key for it)
            inventory: touch ? () => {
                this.#menu.hide();
                this.paused = false;
                this.#showInventory(true);
            } : null
        });
        this.#initInput(canvas);
        if (touch)
            this.#initTouch(container);
        this.#restorePlayer();
        // Esc releases the mouse (the browser does): the menu, the game paused; not when the window lost its focus
        // (alt-tab: the mouse released too): the game goes on, a click takes the mouse back (MouseInput)
        document.addEventListener("pointerlockchange", () => {
            if (document.pointerLockElement === null && document.hasFocus() && !this.#menu.visible && !this.#inventory.visible) {
                this.paused = true;
                this.#menu.show();
            }
        });
        if (this.#openWorld !== null && Settings.world.saveInterval > 0) {
            setInterval(() => this.#saveRecord().catch(err => console.error(`saving the world failed: ${err}`)),
                Settings.world.saveInterval * 1000);
            // leaving the page: what can be written before it's gone
            window.addEventListener("pagehide", () => this.save());
        }
    }

    /** a saved world: the player where it was left; a new one: where its generator says to start (startPoint) */
    #restorePlayer() {
        const state = this.#openWorld?.info.player;
        if (state == null) {
            this.#placeAtStart();
            return;
        }
        const player = this.player, camera = this.camera;
        player.setEyePosition(state.x, state.y, state.z + Settings.player.eyeHeight);
        player.mode = state.mode;
        player.noclip = state.noclip;
        camera.setAngles(state.yaw, state.pitch);
        camera.update();
        if (state.items !== undefined)
            this.itemBar.names = state.items;
        if (state.slot < this.itemBar.size)
            this.itemBar.select(state.slot);
    }

    /**
     * A new player to where the world's generator says to start (dry, flat, open ground: World.startPoint), unless
     * something put it elsewhere meanwhile (a scenario): only if it's still over the start position (it may have
     * fallen meanwhile, not moved along x, y).
     */
    #placeAtStart() {
        const player = this.player, start = Settings.camera.startPosition;
        this.world.startPoint().then((point) => {
            if (point === null || Math.hypot(player.eyeX - start[0], player.eyeY - start[1]) > 0.5)
                return;
            player.setEyePosition(point.x, point.y, point.z + Settings.player.eyeHeight);
        });
    }

    /**
     * Saves a saved world now: its changed chunks, then its record (the player). Nothing for a world that isn't saved.
     * @returns {Promise<void>}
     */
    async save() {
        if (this.#openWorld === null)
            return;
        await this.world.save();
        await this.#saveRecord();
    }

    async #saveRecord() {
        const { info, store } = this.#openWorld;
        const player = this.player, camera = this.camera;
        info.player = {
            x: player.x, y: player.y, z: player.z, yaw: camera.yaw, pitch: camera.pitch,
            mode: player.mode, noclip: player.noclip, slot: this.itemBar.selected, items: this.itemBar.names
        };
        info.lastPlayed = Date.now();
        await store.putWorld(info);
    }

    #initInput(canvas) {
        const controls = Settings.controls;
        this.#mouse = new MouseInput(canvas, true);
        this.#keyboard = new KeyboardInput(document.body,
            [controls.forward, controls.back, controls.left, controls.right, controls.jump, controls.down, controls.sprint], {
            // not while the menu or the inventory is open: they unpause when they close
            [controls.pause]: (pressed) => pressed && !this.#menu.visible && !this.#inventory.visible &&
                (this.paused = !this.paused),
            [controls.toggleFly]: (pressed) => pressed && this.player.toggleFly(),
            [controls.toggleNoclip]: (pressed) => pressed && this.player.toggleNoclip(),
            [controls.stats]: (pressed) => pressed && this.#stats.nextLevel(),
            // the next variant on release, unless the wheel went through them while it was held
            [controls.variant]: (pressed) => {
                const key = this.#variantKey;
                if (pressed) {
                    key.held = true;
                    key.scrolled = false;
                    this.itemBar.showVariants(true);
                } else if (key.held) {
                    if (!key.scrolled)
                        this.itemBar.scrollVariant(1);
                    this.#releaseVariantKey();
                }
            },
            // 1..9, 0 select a slot of the bar
            ...Object.fromEntries(Array.from({ length: this.itemBar.size },
                (_, i) => [String((i + 1) % 10), (pressed) => pressed && this.itemBar.select(i)]))
        });
        // the inventory: opened by its key (the mouse released, the keys and the mouse ignored by the game, which goes
        // on), closed by it or Esc; not through KeyboardInput, which ignores keys meanwhile
        document.addEventListener("keydown", (e) => {
            const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
            if (e.repeat || !(key === controls.inventory || key === "Escape" && this.#inventory.visible))
                return;
            this.#showInventory(!this.#inventory.visible);
        });
        this.#keyboard.pauseKey = controls.pause;
        // the wheel: the slots, or with controls.variant held the selected item's variants
        this.#mouse.onWheel((direction) => {
            if (this.paused)
                return;
            if (this.#variantKey.held) {
                this.#variantKey.scrolled = true;
                this.itemBar.scrollVariant(direction);
            } else {
                this.itemBar.scroll(direction);
            }
        });
        this.#mouse.onMouseDown((button) => {
            if (this.paused || !Settings.controls.enabled)
                return;
            if (button === 0)
                this.interaction.breakBlock();
            else if (button === 2)
                this.interaction.placeBlock();
        });
    }

    /**
     * Opens the inventory (the mouse released, the keys, the mouse and the touches ignored by the game, which goes on),
     * or closes it (back to the game). Not opened while paused.
     * @param {boolean} open
     */
    #showInventory(open) {
        if (open === this.#inventory.visible || open && this.paused)
            return;
        if (open)
            this.#inventory.show();
        else
            this.#inventory.hide();
        this.#mouse.pause = this.#keyboard.pause = open;
        if (this.#touch !== null)
            this.#touch.pause = open;
        if (open) {
            this.#releaseVariantKey();
            document.exitPointerLock();
        } else {
            this.#lockMouse();
        }
    }

    /** the mouse locked to the canvas (the game's look); with the touch controls: fullscreen instead */
    #lockMouse() {
        if (this.#touch !== null)
            enterFullscreen();
        else
            this.#canvas.requestPointerLock();
    }

    /**
     * The on-screen controls (Settings.touch). Played fullscreen, as the mouse is locked: leaving it (the phone's back
     * gesture) opens the menu, as Esc does; where there's no fullscreen to leave (an iPhone, an app
     * opened fullscreen) a menu button does.
     */
    #initTouch(container) {
        const playing = () => !this.paused && Settings.controls.enabled;
        const openMenu = () => {
            if (this.paused || this.#menu.visible || this.#inventory.visible)
                return;
            this.paused = true;
            this.#menu.show();
        };
        this.#touch = new TouchControls(container, {
            breakBlock: () => playing() && this.interaction.breakBlock(),
            placeBlock: () => playing() && this.interaction.placeBlock(),
            toggleFly: () => playing() && this.player.toggleFly(),
            menu: openMenu
        });
        onFullscreenChange(() => {
            if (!isFullscreen() && canGoFullscreen())
                openMenu();
        });
        // the item bar's slots tapped: selected (the selected one tapped again: its next shape)
        this.itemBar.touchable = true;
    }

    /**
     * The canvas's drawing buffer as many pixels as it shows on the screen: its CSS size times the device's pixels per
     * CSS pixel (up to Settings.touch.maxPixelRatio). With the touch controls, checked each frame: a phone turned,
     * fullscreen entered or left, the browser's bars shown or hidden.
     * @returns {boolean} whether it changed
     */
    #fitCanvas() {
        const canvas = this.#canvas;
        const ratio = Math.min(window.devicePixelRatio || 1, Math.max(0.25, Settings.touch.maxPixelRatio));
        const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
        const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
        if (canvas.width === width && canvas.height === height)
            return false;
        canvas.width = width;
        canvas.height = height;
        return true;
    }

    /** frames and simulation ticks stop while paused, the mouse and the keys (but the pause key) are ignored */
    get paused() {
        return this.#paused;
    }

    set paused(value) {
        this.#paused = value;
        this.#mouse.pause = value;
        this.#keyboard.pause = value;
        if (this.#touch !== null)
            this.#touch.pause = value || this.#inventory.visible;
        // its release isn't seen while the keys are paused
        if (value)
            this.#releaseVariantKey();
    }

    /** controls.variant up: its variant row hidden */
    #releaseVariantKey() {
        this.#variantKey.held = false;
        this.itemBar.showVariants(false);
    }

    /** what the last frame drew */
    get lastFrame() {
        return this.#lastFrame;
    }

    /** one simulation tick: the keys held now, the direction the camera looks now */
    #tick() {
        const controls = Settings.controls;
        const pressed = (key) => this.#keyboard.isKeyPressed(key);
        const input = this.#playerInput;
        const moves = (key) => controls.enabled && pressed(key);
        input.forward = (moves(controls.forward) ? 1 : 0) - (moves(controls.back) ? 1 : 0);
        input.right = (moves(controls.right) ? 1 : 0) - (moves(controls.left) ? 1 : 0);
        input.amount = 1;
        input.jump = moves(controls.jump);
        input.down = moves(controls.down);
        input.sprint = moves(controls.sprint);
        // the joystick, unless a movement key is held too: walking (slower) or running (the walk speed); flying slower
        // (Settings.touch.flySpeed)
        const touch = this.#touch;
        if (touch !== null && controls.enabled) {
            if (input.forward === 0 && input.right === 0 && (touch.forward !== 0 || touch.right !== 0)) {
                input.forward = touch.forward;
                input.right = touch.right;
                input.amount = (touch.run ? 1 : Settings.touch.walkSpeed)
                    * (this.player.mode === "fly" ? Settings.touch.flySpeed : 1);
            }
            input.jump ||= touch.jump;
        }
        const camera = this.camera;
        this.player.tick(this.ticker.tickTime, input, camera.directionXY, camera.direction, camera.right);
        // out of the animals as drawn, but for a lean into them (that pushes them, in the world worker)
        pushOut(this.player, this.world.entities.all.values(), Settings.entities.lean);
    }

    #frame() {
        const now = performance.now();
        const frameTime = (now - this.#lastFrameTime) / 1000;
        this.#lastFrameTime = now;
        requestAnimationFrame(() => this.#frame());
        if (this.paused)
            return;
        if (this.#touch !== null && this.#fitCanvas())
            this.renderer.resize();

        const camera = this.camera, player = this.player, world = this.world;
        const mouseDelta = this.#mouse.getDeltaAndReset();
        if (Settings.controls.enabled) {
            camera.changeYaw(mouseDelta.x * Settings.camera.mouseSensitivity);
            camera.changePitch(-mouseDelta.y * Settings.camera.mouseSensitivity);
        }
        if (this.#touch !== null) {
            const look = this.#touch.takeLook();
            if (Settings.controls.enabled) {
                camera.changeYaw(look.x * Settings.touch.lookSensitivity);
                camera.changePitch(-look.y * Settings.touch.lookSensitivity);
            }
        }
        camera.update();

        this.ticker.advance(frameTime, () => this.#tick());
        if (Settings.simulation.interpolate) {
            player.interpolatedEye(this.ticker.alpha, camera.position);
        } else {
            camera.position.x = player.eyeX;
            camera.position.y = player.eyeY;
            camera.position.z = player.eyeZ;
        }

        const camPos = camera.position;
        world.moveTo(camPos.x, camPos.y, camPos.z);
        world.setPlayer(player);
        // the entities first: a world change they show now (a falling block landing) is quick meshed in this frame's
        // world update, the block there as its falling one goes
        world.entities.update(now, frameTime);
        world.update();
        this.interaction.update(camPos, camera.direction);
        this.particles.update(frameTime, world);
        // the world's time (the world server's: going on while paused, as the world does); its own until it's told
        const worldTime = world.worldTime(now);
        if (dayCycle.advance(worldTime === null ? frameTime : worldTime - dayCycle.time))
            this.renderer.setDayCycle(dayCycle);
        // the clouds drift by it (the page's own until the server's is known)
        this.#time = worldTime ?? this.#time + frameTime;

        const frameNumber = this.#fpsCounter.getCurrentFrame();
        this.#lastFrame = this.renderer.render(world, this.interaction.target,
            frameNumber % Settings.debug.overdrawSampleInterval === 0, this.particles, this.#time);
        this.#stats.update(frameNumber, {
            camera, player, world, renderer: this.renderer, frame: this.#lastFrame,
            fps: this.#fpsCounter.fps(), target: this.interaction.target,
            seed: this.#openWorld?.info.seed ?? Settings.world.seed
        });
        this.#fpsCounter.frame();
    }
}
