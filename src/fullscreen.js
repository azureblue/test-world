// Fullscreen for the game's page (the whole document: the menus over the canvas stay visible), with the vendor
// prefixed calls for Safari. An iPhone has no fullscreen for pages: there the page added to the home screen opens
// without the browser's bars (manifest.webmanifest, the apple-mobile-web-app meta tags in index.html).

const root = () => /** @type {any} */ (document.documentElement);

/** whether the browser can show the page fullscreen */
export function fullscreenAvailable() {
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
 * user's gesture (a click, a touch's end, a key): otherwise the browser refuses, quietly here.
 * @returns {Promise<void>}
 */
export async function enterFullscreen() {
    if (isFullscreen() || !fullscreenAvailable())
        return;
    const element = root();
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
        // not allowed here (a desktop, a tablet that doesn't lock): the screen as it is
    }
}

/** @returns {Promise<void>} */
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

/** @returns {Promise<void>} */
export function toggleFullscreen() {
    return isFullscreen() ? exitFullscreen() : enterFullscreen();
}

/**
 * Calls a listener when the page enters or leaves fullscreen.
 * @param {() => void} listener
 */
export function onFullscreenChange(listener) {
    document.addEventListener("fullscreenchange", listener);
    document.addEventListener("webkitfullscreenchange", listener);
}
