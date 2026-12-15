// Fullscreen (not named so: ad blockers block a script called fullscreen.js), from the game menu; the touch controls'
// "pointer lock" too (touch.js): the game is played fullscreen, leaving it (the phone's back gesture) opens the menu.
// The whole document (the menus over the canvas stay visible), with Safari's prefixed calls. An iPhone
// has no fullscreen for pages: there the page added to the home screen opens without the browser's bars
// (the apple-mobile-web-app meta tags in index.html).
// Installed as an app (manifest.webmanifest) it opens in a window of its own ("standalone"), and goes fullscreen as
// in the browser: an app opened fullscreen ("fullscreen") is the system's, its bars hiding again a moment after
// they're swiped in, and its fullscreen isn't the page's (no fullscreenchange: the menu can't open when it's left).

/** whether the browser can show the page fullscreen */
export function canGoFullscreen() {
    const d = /** @type {any} */ (document);
    return Boolean(d.fullscreenEnabled || d.webkitFullscreenEnabled);
}

/**
 * Whether the page was opened fullscreen by the system: an app installed when the manifest said "fullscreen" (the
 * phone may keep an installed app's old manifest for a while). Its fullscreen can't be left from the page.
 */
export function openedFullscreen() {
    return window.matchMedia("(display-mode: fullscreen)").matches;
}

/** whether the page is fullscreen now */
export function isFullscreen() {
    const d = /** @type {any} */ (document);
    return Boolean(d.fullscreenElement || d.webkitFullscreenElement);
}

/**
 * Shows the page fullscreen, then, where the browser allows it (Android), locks the screen in landscape (a phone
 * played sideways; elsewhere refused). Only from a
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
 * Leaves fullscreen (the screen's orientation unlocked).
 * @returns {Promise<void>}
 */
export async function exitFullscreen() {
    if (!isFullscreen())
        return;
    const d = /** @type {any} */ (document);
    try {
        screen.orientation?.unlock?.();
    } catch {
        // nothing locked
    }
    try {
        if (d.exitFullscreen)
            await d.exitFullscreen();
        else
            await d.webkitExitFullscreen?.();
    } catch {
        // left already
    }
}
