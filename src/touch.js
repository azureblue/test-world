import { Settings } from "./settings.js";

/**
 * Whether the game uses the touch controls (Settings.touch.enabled): "auto" on a phone or tablet, a touch screen
 * whose main pointer isn't precise (a laptop with a touch screen keeps the mouse and the keys).
 * @returns {boolean}
 */
export function touchControlsWanted() {
    const mode = Settings.touch.enabled;
    if (mode === "on")
        return true;
    if (mode === "off")
        return false;
    return navigator.maxTouchPoints > 0 && window.matchMedia("(pointer: coarse)").matches;
}

// Fullscreen, the touch controls' "pointer lock": the game is played fullscreen, leaving it (the phone's back gesture)
// opens the menu. The whole document (the menus over the canvas stay visible), with Safari's prefixed calls. An iPhone
// has no fullscreen for pages: there the page added to the home screen opens without the browser's bars
// (manifest.webmanifest, the apple-mobile-web-app meta tags in index.html).

/** whether the browser can show the page fullscreen */
export function canGoFullscreen() {
    const d = /** @type {any} */ (document);
    return Boolean(d.fullscreenEnabled || d.webkitFullscreenEnabled);
}

/** whether the page is fullscreen now */
export function isFullscreen() {
    const d = /** @type {any} */ (document);
    return Boolean(d.fullscreenElement || d.webkitFullscreenElement);
}

/**
 * Shows the page fullscreen, then, where the browser allows it (Android), locks the screen in landscape. Only from a
 * user's gesture (a click, a touch's end): otherwise the browser refuses, quietly here.
 * @returns {Promise<void>}
 */
export async function enterFullscreen() {
    if (isFullscreen() || !canGoFullscreen())
        return;
    const element = /** @type {any} */ (document.documentElement);
    try {
        if (element.requestFullscreen)
            await element.requestFullscreen({ navigationUI: "hide" });
        else
            await element.webkitRequestFullscreen?.();
    } catch {
        return;
    }
    try {
        await /** @type {any} */ (screen.orientation)?.lock?.("landscape");
    } catch {
        // not allowed here: the screen as it is
    }
}

/**
 * Calls a listener when the page enters or leaves fullscreen.
 * @param {() => void} listener
 */
export function onFullscreenChange(listener) {
    document.addEventListener("fullscreenchange", listener);
    document.addEventListener("webkitfullscreenchange", listener);
}

/**
 * What the touch controls do in the game, besides the movement, the jumping and the looking it reads from them.
 * @typedef {{
 *   breakBlock: () => void,
 *   placeBlock: () => void,
 *   toggleFly: () => void,
 *   menu: () => void
 * }} TouchActions
 */

/**
 * The on-screen controls for a touch screen (Settings.touch), a layer over the canvas, under the item bar and the
 * menus:
 * - a joystick: a touch on the left part of the screen puts it there, dragging walks that way (as far as it's pushed:
 *   slower near its centre), pushed past Settings.touch.sprintBeyond times its radius: sprint;
 * - a touch anywhere else looks around as it's dragged;
 * - a tap anywhere (a touch not dragged): a jump;
 * - three buttons: break, place, jump (held: jumping on, flying up, swimming up; tapped twice quickly: fly on or off);
 *   where there's no fullscreen (an iPhone) a small menu button too (elsewhere leaving fullscreen opens the menu).
 *
 * The game reads the movement each tick ({@link forward}, {@link right}, {@link amount}, {@link sprint},
 * {@link jump}) and the looking each frame ({@link takeLook}). Each finger keeps to the control it started on.
 */
export class TouchControls {
    /** the joystick's direction: forward and right, -1..1, a unit vector (0, 0: not pushed) */
    forward = 0;
    right = 0;
    /** how far the joystick is pushed, 0..1 */
    amount = 0;
    sprint = false;

    #root;
    #stick;
    #knob;
    /** @type {TouchActions} */
    #actions;
    /** the finger on the joystick: its pointer id, where it started (the joystick's centre), whether it was dragged */
    #stickTouch = null;
    /** the finger looking around: its pointer id, where it is and started, whether it was dragged
     * @type {{id: number, x: number, y: number, startX: number, startY: number, moved: boolean} | null} */
    #lookTouch = null;
    /** CSS pixels dragged since the last takeLook */
    #look = { x: 0, y: 0 };
    /** the jump button held */
    #jumpHeld = false;
    /** until when (performance.now()) a tap's jump is held: long enough for a simulation tick to see it */
    #tapJumpUntil = 0;
    /** when the jump button was last pressed (its second press soon after: fly) */
    #lastJumpPress = -Infinity;
    #pause = false;

    /**
     * @param {HTMLElement} container
     * @param {TouchActions} actions
     */
    constructor(container, actions) {
        this.#actions = actions;
        const root = this.#root = element("div", "touch-controls");
        this.#stick = element("div", "touch-stick");
        this.#knob = element("div", "touch-stick-knob");
        this.#stick.append(this.#knob);
        this.#stick.hidden = true;
        const radius = Settings.touch.joystickRadius;
        Object.assign(this.#stick.style, {
            width: `${2 * radius}px`, height: `${2 * radius}px`, margin: `${-radius}px 0 0 ${-radius}px`
        });

        const side = element("div", "touch-buttons");
        side.append(
            this.#button("Break", "touch-break", () => actions.breakBlock()),
            this.#button("Place", "touch-place", () => actions.placeBlock()),
            this.#jumpButton());
        root.append(this.#stick, side);
        if (!canGoFullscreen())
            root.append(this.#button("Menu", "touch-menu", () => actions.menu()));

        root.addEventListener("pointerdown", (e) => this.#pointerDown(e));
        root.addEventListener("pointermove", (e) => this.#pointerMove(e));
        for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
            root.addEventListener(type, (e) => this.#pointerUp(/** @type {PointerEvent} */ (e), type === "pointerup"));
        // no long-press menu over the game
        root.addEventListener("contextmenu", (e) => e.preventDefault());
        // the page hidden or left: no finger is held any more
        window.addEventListener("blur", () => this.release());
        document.addEventListener("visibilitychange", () => document.hidden && this.release());
        container.append(root);
    }

    /** jump held: the button, or a tap a moment ago */
    get jump() {
        return this.#jumpHeld || performance.now() < this.#tapJumpUntil;
    }

    /** while paused (the game's menu, the inventory) the touches are ignored, and the ones held let go */
    get pause() {
        return this.#pause;
    }

    set pause(value) {
        this.#pause = value;
        if (value)
            this.release();
    }

    /**
     * How far the view was dragged since the last call, in CSS pixels (x right, y down).
     * @returns {{x: number, y: number}}
     */
    takeLook() {
        const look = { x: this.#look.x, y: this.#look.y };
        this.#look.x = this.#look.y = 0;
        return look;
    }

    /** lets go of everything held: the joystick, looking, jumping */
    release() {
        this.#endStick();
        this.#lookTouch = null;
        this.#jumpHeld = false;
        this.#tapJumpUntil = 0;
        for (const button of this.#root.querySelectorAll(".touch-button.held"))
            button.classList.remove("held");
        this.#look.x = this.#look.y = 0;
    }

    /**
     * A button acting on its touch's start (no wait for the click).
     * @param {string} label
     * @param {string} className
     * @param {() => void} action
     */
    #button(label, className, action) {
        const button = element("div", `touch-button ${className}`, label);
        button.addEventListener("pointerdown", (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!this.#pause)
                action();
        });
        return button;
    }

    /** the jump button: held while a finger is on it (even slid off it); pressed twice quickly: fly on or off */
    #jumpButton() {
        const button = element("div", "touch-button touch-jump", "Jump");
        button.addEventListener("pointerdown", (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (this.#pause)
                return;
            button.setPointerCapture(e.pointerId);
            button.classList.add("held");
            this.#jumpHeld = true;
            const now = performance.now();
            if (now - this.#lastJumpPress < Settings.touch.doubleTapTime * 1000) {
                this.#actions.toggleFly();
                this.#lastJumpPress = -Infinity;
            } else {
                this.#lastJumpPress = now;
            }
        });
        const up = (e) => {
            e.stopPropagation();
            button.classList.remove("held");
            this.#jumpHeld = false;
        };
        button.addEventListener("pointerup", up);
        button.addEventListener("pointercancel", up);
        button.addEventListener("lostpointercapture", up);
        return button;
    }

    /** @param {PointerEvent} e */
    #pointerDown(e) {
        e.preventDefault();
        if (this.#pause)
            return;
        const onLeft = e.clientX < this.#root.clientWidth * 0.4;
        if (onLeft && this.#stickTouch === null) {
            this.#root.setPointerCapture(e.pointerId);
            this.#stickTouch = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
            this.#stick.style.left = `${e.clientX}px`;
            this.#stick.style.top = `${e.clientY}px`;
            this.#stick.hidden = false;
            this.#moveStick(e.clientX, e.clientY);
        } else if (!onLeft && this.#lookTouch === null) {
            this.#root.setPointerCapture(e.pointerId);
            this.#lookTouch = { id: e.pointerId, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, moved: false };
        }
    }

    /** @param {PointerEvent} e */
    #pointerMove(e) {
        if (this.#stickTouch?.id === e.pointerId) {
            this.#moveStick(e.clientX, e.clientY);
            return;
        }
        const touch = this.#lookTouch;
        if (touch?.id !== e.pointerId)
            return;
        // the movements in between (a fast drag) as well: getCoalescedEvents where there are any
        for (const event of e.getCoalescedEvents?.() ?? [e]) {
            this.#look.x += event.clientX - touch.x;
            this.#look.y += event.clientY - touch.y;
            touch.x = event.clientX;
            touch.y = event.clientY;
        }
        if (!touch.moved && Math.hypot(touch.x - touch.startX, touch.y - touch.startY) > Settings.touch.tapDistance)
            touch.moved = true;
    }

    /**
     * @param {PointerEvent} e
     * @param {boolean} lifted the finger lifted (not cancelled by the browser)
     */
    #pointerUp(e, lifted) {
        let tapped = false;
        if (this.#stickTouch?.id === e.pointerId) {
            tapped = !this.#stickTouch.moved;
            this.#endStick();
        } else if (this.#lookTouch?.id === e.pointerId) {
            tapped = !this.#lookTouch.moved;
            this.#lookTouch = null;
        }
        // a tap: a jump
        if (lifted && tapped && !this.#pause)
            this.#tapJumpUntil = performance.now() + Settings.touch.tapJumpTime * 1000;
        // played fullscreen: a touch's end is a gesture the browser takes it from (a touch's start isn't)
        if (lifted && !this.#pause)
            enterFullscreen();
    }

    /** the joystick towards a point: its direction and how far it's pushed, the knob drawn there (up to the ring) */
    #moveStick(x, y) {
        const s = Settings.touch, start = /** @type {{x: number, y: number, moved: boolean}} */ (this.#stickTouch);
        const radius = s.joystickRadius;
        const dx = x - start.x, dy = y - start.y;
        const distance = Math.hypot(dx, dy);
        if (distance > s.tapDistance)
            start.moved = true;
        // a dead zone: a resting thumb doesn't creep
        const dead = radius * 0.12;
        if (distance <= dead) {
            this.forward = this.right = this.amount = 0;
        } else {
            this.right = dx / distance;
            this.forward = -dy / distance;
            this.amount = Math.min(1, (distance - dead) / (radius - dead));
        }
        this.sprint = distance > radius * s.sprintBeyond;
        const shown = Math.min(distance, radius) / (distance || 1);
        this.#knob.style.transform = `translate(${dx * shown}px, ${dy * shown}px)`;
        this.#stick.classList.toggle("sprint", this.sprint);
    }

    #endStick() {
        this.#stickTouch = null;
        this.forward = this.right = this.amount = 0;
        this.sprint = false;
        this.#stick.hidden = true;
        this.#stick.classList.remove("sprint");
    }
}

/**
 * @param {string} tag
 * @param {string} className
 * @param {string} [text]
 */
function element(tag, className, text = "") {
    const e = document.createElement(tag);
    e.className = className;
    e.textContent = text;
    return e;
}
