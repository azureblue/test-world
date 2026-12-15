import { canGoFullscreen, enterFullscreen, exitFullscreen, isFullscreen, openedFullscreen } from "./screenMode.js";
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
 * - a joystick: a touch on the left part of the screen puts it there, dragging walks that way, in one of 8 directions
 *   (as the keys do: forward, back, the sides, the diagonals): pushed a little a walk (Settings.touch.walkSpeed), past
 *   Settings.touch.runBeyond of its radius a run (the ring lit); a faint circle on the left shows where it's used;
 * - a touch anywhere else looks around as it's dragged;
 * - a tap anywhere (a touch not dragged): a jump;
 * - a touch pulled in from an edge of the screen (Settings.touch.edgeExit: where the phone's bars are swiped in, which
 *   the system hides again in a moment) leaves fullscreen: the game's menu, the bars staying;
 * - three buttons: break (a pickaxe), use (a pointing finger: place the block, open a door), jump (held: jumping on,
 *   flying up, swimming up; tapped twice quickly: fly on or off);
 *   where there's no fullscreen to leave (an iPhone, an app opened fullscreen) a small menu button too (elsewhere
 *   leaving fullscreen opens the menu).
 *
 * The game reads the movement each tick ({@link forward}, {@link right}, {@link run},
 * {@link jump}) and the looking each frame ({@link takeLook}). Each finger keeps to the control it started on.
 */
export class TouchControls {
    /** the joystick's direction, as the movement keys: forward and right, -1, 0 or 1 (both 0: not pushed) */
    forward = 0;
    right = 0;
    /** the joystick pushed far: running (the walk speed); near its centre: walking slower (Settings.touch.walkSpeed) */
    run = false;

    #root;
    /** the faint circle on the left, where the joystick is used (hidden while it's shown) */
    #hint;
    #stick;
    #knob;
    /** @type {TouchActions} */
    #actions;
    /** the finger on the joystick: its pointer id, where it started (the joystick's centre), whether it was dragged */
    #stickTouch = null;
    /** the finger looking around: its pointer id, where it is and started, whether it was dragged
     * @type {{id: number, x: number, y: number, startX: number, startY: number, moved: boolean} | null} */
    #lookTouch = null;
    /** a finger that went down at an edge of the screen: its pointer id, where it started; null: none
     * @type {{id: number, x: number, y: number} | null} */
    #edgeTouch = null;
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
        // its size for the hint's place too (style.css: level with the jump button)
        root.style.setProperty("--stick-radius", `${radius}px`);
        this.#hint = element("div", "touch-stick-hint");

        const side = element("div", "touch-buttons");
        side.append(
            this.#button("Break", "touch-break", () => actions.breakBlock(), ICONS.break),
            this.#button("Use", "touch-place", () => actions.placeBlock(), ICONS.place),
            this.#jumpButton());
        root.append(this.#hint, this.#stick, side);
        // no fullscreen to leave for the menu: none (an iPhone), or the system's (an app opened fullscreen)
        if (!canGoFullscreen() || openedFullscreen())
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
        this.#edgeTouch = null;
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
    #button(label, className, action, icon = null) {
        const button = icon === null ? element("div", `touch-button ${className}`, label) : iconButton(label, className, icon);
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
        const button = iconButton("Jump", "touch-jump", ICONS.jump);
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
        // at an edge, fullscreen: the phone's bars being swiped in (no joystick, no looking)
        const edge = Settings.touch.edgeExit, w = this.#root.clientWidth, h = this.#root.clientHeight;
        if (edge > 0 && this.#edgeTouch === null && isFullscreen()
            && (e.clientX < edge || e.clientY < edge || e.clientX > w - edge || e.clientY > h - edge)) {
            this.#root.setPointerCapture(e.pointerId);
            this.#edgeTouch = { id: e.pointerId, x: e.clientX, y: e.clientY };
            return;
        }
        const onLeft = e.clientX < w * 0.4;
        if (onLeft && this.#stickTouch === null) {
            this.#root.setPointerCapture(e.pointerId);
            this.#stickTouch = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
            this.#stick.style.left = `${e.clientX}px`;
            this.#stick.style.top = `${e.clientY}px`;
            this.#stick.hidden = false;
            this.#hint.hidden = true;
            this.#moveStick(e.clientX, e.clientY);
        } else if (!onLeft && this.#lookTouch === null) {
            this.#root.setPointerCapture(e.pointerId);
            this.#lookTouch = { id: e.pointerId, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, moved: false };
        }
    }

    /** @param {PointerEvent} e */
    #pointerMove(e) {
        const edge = this.#edgeTouch;
        if (edge?.id === e.pointerId) {
            if (Math.hypot(e.clientX - edge.x, e.clientY - edge.y) > Settings.touch.tapDistance) {
                this.#edgeTouch = null;
                exitFullscreen();
            }
            return;
        }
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
        if (this.#edgeTouch?.id === e.pointerId) {
            this.#edgeTouch = null;
            // cancelled: the system took the swipe (its bars shown)
            if (!lifted)
                exitFullscreen();
            return;
        }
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
        // a dead zone: a resting thumb doesn't creep; beyond it the nearest of 8 directions (45° apart)
        let shownX = 0, shownY = 0;
        if (distance <= radius * 0.25) {
            this.forward = this.right = 0;
        } else {
            const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
            this.right = Math.round(Math.cos(angle));
            this.forward = -Math.round(Math.sin(angle));
            // the knob shows the direction taken, as far as the finger (up to the ring)
            const shown = Math.min(distance, radius);
            shownX = Math.cos(angle) * shown;
            shownY = Math.sin(angle) * shown;
        }
        this.run = distance > radius * s.runBeyond;
        this.#knob.style.transform = `translate(${shownX}px, ${shownY}px)`;
        this.#stick.classList.toggle("run", this.run);
    }

    #endStick() {
        this.#stickTouch = null;
        this.forward = this.right = 0;
        this.run = false;
        this.#stick.hidden = true;
        this.#hint.hidden = false;
        this.#stick.classList.remove("run");
    }
}

/** the buttons' symbols (SVG, 24 x 24, lines in the text colour): a pickaxe (break), a pointing finger (use: place
 * a block, open a door), up (jump) */
const ICONS = {
    break: '<path d="M4.5 19.5 16.5 7.5"/><path d="M10.5 4Q18.5 5.5 20 13.5"/>',
    place: '<path d="M8 13.5V4a1.5 1.5 0 0 1 3 0v7.5M11 10.5a1.5 1.5 0 0 1 3 0v1M14 11a1.5 1.5 0 0 1 3 0v1M17 12a1.5 1.5 0 0 1 ' +
        '3 0v2.5a6.5 6.5 0 0 1-6.5 6.5h-1.5a5 5 0 0 1-4-2L3.2 15.3a1.5 1.5 0 0 1 2.3-1.9L8 16"/>',
    jump: '<path d="M6 14.5 12 8.5l6 6"/>'
};

/**
 * A button showing a symbol (ICONS), its name for screen readers.
 * @param {string} label
 * @param {string} className
 * @param {string} icon
 */
function iconButton(label, className, icon) {
    const button = element("div", `touch-button ${className}`);
    button.setAttribute("role", "button");
    button.setAttribute("aria-label", label);
    button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>`;
    return button;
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
