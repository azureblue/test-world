import { enterFullscreen, fullscreenAvailable, isFullscreen, onFullscreenChange, toggleFullscreen } from "./fullscreen.js";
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
 * What the touch controls do in the game, besides the movement and the looking it reads from them.
 * @typedef {{
 *   breakBlock: () => void,
 *   placeBlock: () => void,
 *   toggleFly: () => void,
 *   inventory: () => void,
 *   menu: () => void,
 *   variant: () => void,
 *   stats: () => void
 * }} TouchActions
 */

/**
 * The on-screen controls for a touch screen (Settings.touch), a layer over the canvas, under the item bar and the
 * menus:
 * - a joystick: a touch on the left part of the screen puts it there, dragging walks that way (as far as it's pushed:
 *   slower near its centre), pushed past Settings.touch.sprintBeyond times its radius: sprint;
 * - a touch anywhere else looks around as it's dragged; a short tap places the selected block, held still breaks the
 *   one aimed at (again every Settings.touch.breakRepeat seconds while held, also while dragged on: digging along);
 * - buttons: jump and down (held: flying up and down, swimming), fly, break, place; at the top the inventory, the
 *   selected item's next shape (variant), the stats, fullscreen and the menu.
 *
 * The game reads the movement each tick ({@link forward}, {@link right}, {@link amount}, {@link sprint}, {@link jump},
 * {@link down}) and the looking each frame ({@link takeLook}). Pointer events with their own pointer capture: each
 * finger keeps to the control it started on.
 */
export class TouchControls {
    /** the joystick's direction: forward and right, -1..1, a unit vector (0, 0: not pushed) */
    forward = 0;
    right = 0;
    /** how far the joystick is pushed, 0..1 */
    amount = 0;
    sprint = false;
    jump = false;
    down = false;

    #root;
    #stick;
    #knob;
    #flyButton;
    #fullscreenButton;
    /** @type {TouchActions} */
    #actions;
    /** the finger on the joystick: its pointer id and where it started (the joystick's centre); null: none */
    #stickTouch = null;
    /** the finger looking around; null: none
     * @type {{id: number, x: number, y: number, startX: number, startY: number, moved: boolean, breaking: boolean,
     *   timer: number}} */
    #lookTouch = null;
    /** CSS pixels dragged since the last takeLook */
    #look = { x: 0, y: 0 };
    #pause = false;
    #fullscreenAsked = false;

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

        const top = element("div", "touch-buttons touch-top");
        top.append(
            this.#button("Items", "touch-small", () => actions.inventory()),
            this.#button("Shape", "touch-small", () => actions.variant()),
            this.#button("Info", "touch-small", () => actions.stats()));
        if (fullscreenAvailable()) {
            this.#fullscreenButton = this.#button("Full", "touch-small", () => toggleFullscreen());
            top.append(this.#fullscreenButton);
            onFullscreenChange(() => this.#fullscreenButton.classList.toggle("active", isFullscreen()));
        }
        top.append(this.#button("Menu", "touch-small", () => actions.menu()));

        const side = element("div", "touch-buttons touch-side");
        this.#flyButton = this.#button("Fly", "", () => actions.toggleFly());
        side.append(
            this.#button("Break", "touch-break", () => actions.breakBlock()),
            this.#button("Place", "touch-place", () => actions.placeBlock()),
            this.#flyButton,
            this.#holdButton("Down", "touch-down", (held) => this.down = held),
            this.#holdButton("Jump", "touch-jump", (held) => this.jump = held));

        root.append(this.#stick, top, side);
        root.addEventListener("pointerdown", (e) => this.#pointerDown(e));
        root.addEventListener("pointermove", (e) => this.#pointerMove(e));
        for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
            root.addEventListener(type, (e) => this.#pointerUp(/** @type {PointerEvent} */ (e), type === "pointerup"));
        // no long-press menu, no text selection, no double-tap zoom over the game
        root.addEventListener("contextmenu", (e) => e.preventDefault());
        // the page hidden or left: no finger is held any more
        window.addEventListener("blur", () => this.release());
        document.addEventListener("visibilitychange", () => document.hidden && this.release());
        container.append(root);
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

    /** the fly button lit while flying */
    set flying(value) {
        if (this.#flyButton.classList.contains("active") !== value)
            this.#flyButton.classList.toggle("active", value);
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

    /** lets go of everything held: the joystick, looking, breaking, the held buttons */
    release() {
        this.#endStick();
        this.#endLook();
        this.jump = this.down = false;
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

    /**
     * A button held: on while a finger is on it (even slid off it, the finger captured), off when it's lifted.
     * @param {string} label
     * @param {string} className
     * @param {(held: boolean) => void} onChange
     */
    #holdButton(label, className, onChange) {
        const button = element("div", `touch-button ${className}`, label);
        button.addEventListener("pointerdown", (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (this.#pause)
                return;
            button.setPointerCapture(e.pointerId);
            button.classList.add("held");
            onChange(true);
        });
        const up = (e) => {
            e.stopPropagation();
            button.classList.remove("held");
            onChange(false);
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
        const s = Settings.touch;
        const onLeft = e.clientX < this.#root.clientWidth * 0.4;
        if (onLeft && this.#stickTouch === null) {
            this.#root.setPointerCapture(e.pointerId);
            this.#stickTouch = { id: e.pointerId, x: e.clientX, y: e.clientY };
            this.#stick.style.left = `${e.clientX}px`;
            this.#stick.style.top = `${e.clientY}px`;
            this.#stick.hidden = false;
            this.#moveStick(e.clientX, e.clientY);
        } else if (!onLeft && this.#lookTouch === null) {
            this.#root.setPointerCapture(e.pointerId);
            const touch = this.#lookTouch = {
                id: e.pointerId, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY,
                moved: false, breaking: false, timer: 0
            };
            // held: breaking, and again while it's held
            touch.timer = setTimeout(() => {
                if (this.#lookTouch !== touch || touch.moved)
                    return;
                touch.breaking = true;
                this.#actions.breakBlock();
                touch.timer = setInterval(() => this.#actions.breakBlock(), s.breakRepeat * 1000);
            }, s.holdTime * 1000);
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
        if (this.#stickTouch?.id === e.pointerId) {
            this.#endStick();
        } else if (this.#lookTouch?.id === e.pointerId) {
            const touch = this.#lookTouch;
            this.#endLook();
            // a tap: placing
            if (lifted && !touch.moved && !touch.breaking && !this.#pause)
                this.#actions.placeBlock();
        }
        // fullscreen needs a gesture: a touch's end is one (its start isn't)
        if (lifted && !this.#fullscreenAsked && Settings.touch.autoFullscreen) {
            this.#fullscreenAsked = true;
            enterFullscreen();
        }
    }

    /** the joystick towards a point: its direction and how far it's pushed, the knob drawn there (up to the ring) */
    #moveStick(x, y) {
        const s = Settings.touch, start = /** @type {{x: number, y: number}} */ (this.#stickTouch);
        const radius = s.joystickRadius;
        const dx = x - start.x, dy = y - start.y;
        const distance = Math.hypot(dx, dy);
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

    #endLook() {
        const touch = this.#lookTouch;
        if (touch === null)
            return;
        // a timeout or, once breaking, an interval: either is cleared by both
        clearTimeout(touch.timer);
        clearInterval(touch.timer);
        this.#lookTouch = null;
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
