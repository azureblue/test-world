// The texture editor (editor/index.html): images edited pixel by pixel (some with a mask: their pixels over another
// image), blocks (a cube's faces) and plants made of them, shown on dirt-grass in a 3D view of its own (preview.js).
// Its document is one JSON file (Load, Save): the images as PNG data URLs, the blocks and plants by the images'
// names. It starts from the game's textures and blocks (src/blocks.json), each texture an image as the game composes
// it, one made by a mask kept masked. Nothing reaches the game by itself. The animals' textures
// (src/images/entities/*.png) are edited here too, apart from the document: each saved as its PNG, its boxes' faces
// outlined, the animal shown in the view (skinView.js).
import definitions from "../src/blocks.json" with { type: "json" };
import { loadBlockTextures, TEXTURE_SIZE } from "../src/blockTextures.js";
import { boxFaces, paintPatches, textureSize } from "../src/entities/entityTexture.js";
import { COLOURINGS, ENTITY_LOOKS } from "../src/entities/kinds.js";
import { Preview } from "./preview.js";
import { SkinView } from "./skinView.js";

const FORMAT = "texture-editor";
const UNDO_LIMIT = 100;
/** an animal's texture's faces' outlines, by face (boxFaces' order: top, bottom, right, front, left, back) */
const FACE_COLOURS = ["#ff6b6b", "#ffa94d", "#69db7c", "#4dabf7", "#da77f2", "#ffd43b"];
const FACE_NAMES = ["top", "bottom", "right", "front", "left", "back"];
/** the cube faces in the preview's order (up, front, left, back, right, down), as a block's top, sides, bottom */
const FACE_PARTS = ["top", "sides", "sides", "sides", "sides", "bottom"];

/**
 * The document. An image's own pixels; a masked one also has its mask and a base image: it shows its pixels where
 * the mask is white, the base's where it's black, blended between (the mask's red, as the game's mask op). A block's
 * textures: one image for every face, or {top, sides, bottom}, its model: a cube (none given) or a liquid; a cube can
 * have a cutout version too (cutout: textures with holes, as in src/blocks.json: the game's leaves with holes); a
 * plant's: its image.
 * A mask turned off is kept (off): the image shows its own pixels until it's turned on again.
 * @typedef {{mask: ImageData, base: string, off?: boolean}} Mask
 * @typedef {string | {top: string, sides: string, bottom: string}} Textures
 * @type {{images: Map<string, ImageData>, masks: Map<string, Mask>, blocks: {name: string, model?: "liquid",
 *   textures: Textures, cutout?: Textures}[], plants: {name: string, image: string}[]}}
 */
let doc = { images: new Map(), masks: new Map(), blocks: [], plants: [] };
/**
 * the animals' textures (by name: src/images/entities/<name>.png, each once: a pattern's looks share it), not in the
 * document; those changed since loaded or saved; the colouring each is shown in (a pattern's patches: COLOURINGS, null
 * as they are, magenta)
 * @type {Map<string, ImageData>}
 */
const skins = new Map();
const skinsChanged = new Set();
/** @type {Map<string, string | null>} */
const skinColouring = new Map();
/** what every image looks like: a masked one composed (composeAll), the others their own pixels */
let composed = new Map();
/**
 * what's selected: an image, an animal's texture (skin, apart from the document), a block (its texture set: the textures or the cutout ones, and the face part edited) or
 * a plant; and of the image edited, whether its pixels or its mask are painted
 * @type {{kind: "image" | "skin" | "block" | "plant", name: string, set: "textures" | "cutout", part: "top" | "sides" | "bottom",
 *   layer: "image" | "mask"}}
 */
let selection = { kind: "image", name: "", set: "textures", part: "sides", layer: "image" };
/** by what's edited (target().key) */
/** @type {Map<string, {undo: Uint8ClampedArray[], redo: Uint8ClampedArray[]}>} */
const history = new Map();
let tool = "pencil";
let grid = true;
/** the image shown 3 × 3 (tiled, smaller): the seams seen, painted across (a pixel anywhere is the image's, wrapping) */
let tiled = false;
/** the pixels' size on screen chosen (Ctrl+wheel), by the image's size and whether tiled (none: to fit) */
const zooms = new Map();
/**
 * the selection (the select tool): a rectangle of the edited pixels (key: target().key's). Moved, its pixels are lifted
 * (float: base, the pixels without them; pixels, theirs) and drawn over the base where they aren't transparent, cut off
 * at the edges but kept while they float; dropped (another tool's change, Esc, a click outside it), they stay where
 * they are. Lifting is one undo step.
 * @type {{key: string, x: number, y: number, w: number, h: number,
 *   float: {base: Uint8ClampedArray, pixels: Uint8ClampedArray} | null} | null}
 */
let marquee = null;
let color = [0x5a, 0x8a, 0x3c];
/** the main colour: the variations are around it (choosing one of them doesn't move them) */
let mainColor = color;
let dirty = false;

const $ = (id) => document.getElementById(id);
const pixels = /** @type {HTMLCanvasElement} */ ($("pixels"));
const brushCursor = /** @type {HTMLCanvasElement} */ ($("brushCursor"));
const preview = new Preview(/** @type {HTMLCanvasElement} */ ($("preview")));
const skinView = new SkinView(/** @type {HTMLCanvasElement} */ ($("skinView")));

// ---- the document

/**
 * the game's textures (each an image, as composed; one made by a mask alone stays masked: the mask's first image its
 * pixels, its last the mask, its second the base) and its cube blocks and plants
 */
async function fromGame() {
    const layers = await loadBlockTextures();
    const byName = new Map(definitions.textures.map((t, i) => [t.name, layers[i]]));
    const pixelsOf = async (src) => copyOf(src.startsWith("t:") ? byName.get(src.slice(2)) : await loadSourceImage(src));
    const images = new Map(), masks = new Map();
    for (const [i, t] of definitions.textures.entries()) {
        const srcs = Array.isArray(t.src) ? t.src : [t.src];
        if (srcs.length === 3 && t.ops?.length === 1 && t.ops[0].name === "mask" && srcs[1].startsWith("t:") &&
            srcs.every(src => !src.includes(","))) {
            images.set(t.name, await pixelsOf(srcs[0]));
            masks.set(t.name, { mask: await pixelsOf(srcs[2]), base: srcs[1].slice(2) });
        } else {
            images.set(t.name, copyOf(layers[i]));
        }
    }
    const blocks = definitions.blocks.filter(b => b.model === "cube" || b.model === "liquid").map(b =>
        b.model === "liquid" ? { name: b.name, model: "liquid", textures: structuredClone(b.textures) }
            : b.cutout !== undefined ? { name: b.name, textures: structuredClone(b.textures), cutout: structuredClone(b.cutout) }
            : { name: b.name, textures: structuredClone(b.textures) });
    const plants = definitions.blocks.filter(b => b.model === "x_quads").map(b => ({ name: b.name, image: b.textures }));
    return { images, masks, blocks, plants };
}

/** the animals' textures, their pixels as in the files (a patch's magenta exact) */
async function loadSkins() {
    for (const look of ENTITY_LOOKS) {
        if (skins.has(look.texture))
            continue;
        const blob = await (await fetch(`../src/images/entities/${look.texture}.png`, { cache: "no-cache" })).blob();
        const bitmap = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
        const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
        ctx.drawImage(bitmap, 0, 0);
        skins.set(look.texture, ctx.getImageData(0, 0, bitmap.width, bitmap.height));
        skinColouring.set(look.texture, look.colouring);
    }
}

/** an animal's texture's model (its first look's: a texture's looks are of one kind) */
const skinModel = (name) => ENTITY_LOOKS.find(l => l.texture === name).model;

/** a texture's boxes' face rectangles in texels (each box's place once): part, face, x, y, width, height */
function skinFaces(name) {
    const seen = new Set(), out = [];
    for (const box of skinModel(name)) {
        const key = box.uv.join() + "/" + textureSize(box).join();
        if (seen.has(key))
            continue;
        seen.add(key);
        boxFaces(textureSize(box)).forEach(([u, v, w, h], face) =>
            out.push({ part: box.part, face, x: box.uv[0] + u, y: box.uv[1] + v, w, h }));
    }
    return out;
}

function copyOf(image) {
    return new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
}

async function loadSourceImage(name) {
    return imageDataOf(await (await fetch(`../src/${definitions.imageDir}/${name}.png`)).blob());
}

async function imageDataOf(blob) {
    const bitmap = await createImageBitmap(blob);
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
}

async function toFile() {
    const url = async (image) => {
        const canvas = new OffscreenCanvas(image.width, image.height);
        canvas.getContext("2d").putImageData(image, 0, 0);
        return blobToDataUrl(await canvas.convertToBlob({ type: "image/png" }));
    };
    const images = {};
    for (const [name, image] of doc.images) {
        const m = doc.masks.get(name);
        images[name] = m === undefined ? await url(image)
            : { image: await url(image), mask: await url(m.mask), base: m.base, ...(m.off ? { off: true } : {}) };
    }
    return JSON.stringify({ format: FORMAT, version: 1, tileSize: TEXTURE_SIZE, images, blocks: doc.blocks, plants: doc.plants }, null, 2);
}

async function fromFile(text) {
    const file = JSON.parse(text);
    if (file.format !== FORMAT)
        throw new Error("not a texture editor file");
    const images = new Map(), masks = new Map();
    const pixelsOf = async (url) => imageDataOf(await (await fetch(url)).blob());
    for (const [name, entry] of Object.entries(file.images)) {
        if (typeof entry === "object") {
            images.set(name, await pixelsOf(entry.image));
            masks.set(name, { mask: await pixelsOf(entry.mask), base: entry.base, off: entry.off === true });
        } else {
            images.set(name, await pixelsOf(entry));
        }
    }
    return { images, masks, blocks: file.blocks ?? [], plants: file.plants ?? [] };
}

function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

function setDocument(d) {
    doc = d;
    composeAll();
    history.clear();
    dirty = false;
    const first = doc.blocks[0];
    if (first !== undefined)
        select("block", first.name);
    else
        select("image", doc.images.keys().next().value);
}

/** a block's image for each part, of its textures or its cutout ones */
function parts(block, set = "textures") {
    const t = block[set];
    return typeof t === "string" ? { top: t, sides: t, bottom: t } : t;
}

/** the images a block uses (both texture sets) */
function blockImages(block) {
    return [...Object.values(parts(block)), ...(block.cutout !== undefined ? Object.values(parts(block, "cutout")) : [])];
}

/** textures with every image replaced by map(image) */
function mapTextures(t, map) {
    return typeof t === "string" ? map(t) : { top: map(t.top), sides: map(t.sides), bottom: map(t.bottom) };
}

/** whether an image has a mask, turned on */
function hasMask(name) {
    const m = doc.masks.get(name);
    return m !== undefined && !m.off;
}

/** whether image depends on other: is it, or masked over it, also through other masked images */
function dependsOn(image, other) {
    if (image === other)
        return true;
    const m = doc.masks.get(image);
    return m !== undefined && dependsOn(m.base, other);
}

/** what every image looks like: a masked one after its base */
function composeAll() {
    composed = new Map();
    const compose = (name) => {
        if (composed.has(name))
            return composed.get(name);
        const own = doc.images.get(name), m = doc.masks.get(name);
        if (m === undefined || m.off) {
            composed.set(name, own);
            return own;
        }
        // a placeholder first: a base that comes back to it (not offered, see dependsOn) gets it as it is
        composed.set(name, own);
        const base = doc.images.has(m.base) ? compose(m.base) : undefined;
        if (base === undefined || base.width !== own.width || base.height !== own.height || m.mask.width !== own.width) {
            status(`${name}: its base ${m.base} is missing or of another size`, true);
            return own;
        }
        const out = new ImageData(own.width, own.height);
        for (let i = 0; i < out.data.length; i += 4) {
            const w = m.mask.data[i] / 255;
            for (let c = 0; c < 4; c++)
                out.data[i + c] = Math.round(own.data[i + c] * w + base.data[i + c] * (1 - w));
        }
        composed.set(name, out);
        return out;
    };
    for (const name of doc.images.keys())
        compose(name);
}

const findItem = (kind, name) => (kind === "block" ? doc.blocks : doc.plants).find(i => i.name === name);

/** the image being edited: the selected one, or the selected block's part's, or the plant's */
function editedImage() {
    if (selection.kind === "skin")
        return null;
    if (selection.kind === "image")
        return selection.name;
    const item = findItem(selection.kind, selection.name);
    return selection.kind === "block" ? parts(item, selection.set)[selection.part] : item.image;
}

/** the pixels painted: the edited image's own, or its mask; key: its undo history's */
function target() {
    if (selection.kind === "skin")
        return { key: "skin:" + selection.name, image: skins.get(selection.name) };
    const name = editedImage();
    if (selection.layer === "mask" && hasMask(name))
        return { key: name + "#mask", image: doc.masks.get(name).mask };
    return { key: name, image: doc.images.get(name) };
}

/** a name not taken yet: name_copy, name_copy2, ... (_COPY for upper case names; or another suffix) */
function copyName(name, taken, suffix = name === name.toUpperCase() ? "_COPY" : "_copy") {
    for (let n = 1; ; n++) {
        const candidate = name + suffix + (n > 1 ? n : "");
        if (!taken(candidate))
            return candidate;
    }
}

function copyImage(name, suffix = undefined) {
    const copy = copyName(name, n => doc.images.has(n), suffix);
    doc.images.set(copy, copyOf(doc.images.get(name)));
    const mask = doc.masks.get(name);
    if (mask !== undefined)
        doc.masks.set(copy, { mask: copyOf(mask.mask), base: mask.base, off: mask.off });
    composeAll();
    return copy;
}

/** a copy of the selected item of a list; a block's or plant's images are copied too, so the copy is edited apart */
function copySelected(kind) {
    if (kind === "image" && selection.kind === "skin")
        return;
    if (kind === "image") {
        select("image", copyImage(editedImage()));
    } else {
        const list = kind === "block" ? doc.blocks : doc.plants;
        const item = selection.kind === kind ? findItem(kind, selection.name) : list[0];
        if (item === undefined)
            return;
        const name = copyName(item.name, n => list.some(i => i.name === n));
        if (kind === "block") {
            const copies = new Map([...new Set(blockImages(item))].map(image => [image, copyImage(image)]));
            const copy = { ...structuredClone(item), name, textures: mapTextures(item.textures, i => copies.get(i)) };
            if (item.cutout !== undefined)
                copy.cutout = mapTextures(item.cutout, i => copies.get(i));
            list.push(copy);
        } else {
            list.push({ name, image: copyImage(item.image) });
        }
        select(kind, name);
    }
    changed();
}

function deleteSelected() {
    const { kind, name } = selection;
    if (kind === "image") {
        const users = [...doc.blocks.filter(b => blockImages(b).includes(name)), ...doc.plants.filter(p => p.image === name),
            ...[...doc.masks].filter(([, m]) => m.base === name).map(([n]) => ({ name: n }))];
        if (users.length > 0) {
            status(`${name} is used by ${users.map(u => u.name).join(", ")}`, true);
            return;
        }
        doc.images.delete(name);
        doc.masks.delete(name);
        history.delete(name);
        history.delete(name + "#mask");
        composeAll();
        select("image", doc.images.keys().next().value);
    } else {
        const list = kind === "block" ? doc.blocks : doc.plants;
        const image = editedImage();
        list.splice(list.findIndex(i => i.name === name), 1);
        select("image", image);
    }
    changed();
}

function rename(newName) {
    const { kind, name } = selection;
    if (newName === name)
        return;
    if (!/^\w+$/.test(newName)) {
        status("names: letters, digits and _", true);
        return renderDetails();
    }
    if (kind === "image") {
        if (doc.images.has(newName)) {
            status(`${newName} is taken`, true);
            return renderDetails();
        }
        // in the document's order, under the new name
        doc.images = new Map([...doc.images].map(([n, image]) => [n === name ? newName : n, image]));
        for (const suffix of ["", "#mask"])
            if (history.has(name + suffix)) {
                history.set(newName + suffix, history.get(name + suffix));
                history.delete(name + suffix);
            }
        const renamed = (image) => image === name ? newName : image;
        for (const b of doc.blocks) {
            b.textures = mapTextures(b.textures, renamed);
            if (b.cutout !== undefined)
                b.cutout = mapTextures(b.cutout, renamed);
        }
        for (const p of doc.plants)
            if (p.image === name)
                p.image = newName;
        doc.masks = new Map([...doc.masks].map(([n, m]) => [n === name ? newName : n,
            { ...m, base: m.base === name ? newName : m.base }]));
        composeAll();
    } else {
        const list = kind === "block" ? doc.blocks : doc.plants;
        if (list.some(i => i.name === newName)) {
            status(`${newName} is taken`, true);
            return renderDetails();
        }
        findItem(kind, name).name = newName;
    }
    selection.name = newName;
    changed();
    renderAll();
}

// ---- selection and the views

function select(kind, name, part = "sides") {
    selection = { kind, name, set: "textures", part, layer: "image" };
    status("");
    renderAll();
}

function renderAll() {
    renderLists();
    renderDetails();
    renderPixels();
    renderColors();
    updatePreview();
}

/** an image's (by name) or these pixels' */
function thumbnail(imageName) {
    const canvas = document.createElement("canvas");
    const image = typeof imageName === "string" ? composed.get(imageName) : imageName;
    if (image !== undefined) {
        canvas.width = image.width;
        canvas.height = image.height;
        canvas.getContext("2d").putImageData(image, 0, 0);
    }
    return canvas;
}

function renderLists() {
    const edited = editedImage();
    const item = (kind, name, imageName, note = "") => {
        const li = document.createElement("li");
        const label = document.createElement("span");
        label.textContent = (kind === "image" && hasMask(name) ? `${name} (mask)` : name) + note;
        li.append(thumbnail(imageName), label);
        // a block's or plant's image is marked in the images too
        li.classList.toggle("selected", selection.kind === kind ? selection.name === name : kind === "image" && name === edited);
        li.onclick = () => select(kind, name);
        return li;
    };
    $("images").replaceChildren(...[...doc.images.keys()].map(n => item("image", n, n)));
    $("blocks").replaceChildren(...doc.blocks.map(b => item("block", b.name, parts(b).sides,
        b.model === "liquid" ? " (liquid)" : b.cutout !== undefined ? " (cutout)" : "")));
    $("plants").replaceChildren(...doc.plants.map(p => item("plant", p.name, p.image)));
    $("skins").replaceChildren(...[...skins].map(([n, image]) => item("skin", n, image, skinsChanged.has(n) ? " *" : "")));
}

function imageSelect(value, onChange) {
    const s = document.createElement("select");
    s.append(...[...doc.images.keys()].map(n => new Option(n, n)));
    s.value = value;
    s.onchange = () => onChange(s.value);
    return s;
}

/** the selected item: its name, and a block's faces or a plant's image */
function renderDetails() {
    const { kind, name } = selection;
    const nameInput = Object.assign(document.createElement("input"), { type: "text", value: name, size: 18 });
    nameInput.onchange = () => rename(nameInput.value.trim());
    const del = Object.assign(document.createElement("button"), { textContent: "Delete" });
    del.onclick = deleteSelected;
    if (kind === "skin")
        return $("details").replaceChildren(...skinDetails(name));
    const rows = [row(Object.assign(document.createElement("b"), { textContent: kind }), nameInput, del)];
    if (kind === "block") {
        const block = findItem(kind, name);
        // the texture set edited: the textures or the cutout ones
        const set = selection.set;
        const same = typeof block[set] === "string";
        const sameBox = Object.assign(document.createElement("input"), { type: "checkbox", checked: same });
        sameBox.onchange = () => {
            const p = parts(block, set);
            // all faces take the one edited
            block[set] = sameBox.checked ? p[selection.part] : { top: p.top, sides: p.sides, bottom: p.bottom };
            selection.part = "sides";
            changed();
            renderAll();
        };
        const sameLabel = document.createElement("label");
        sameLabel.append(sameBox, " same on all faces");
        const model = document.createElement("select");
        model.title = "A solid cube, or a liquid (7/8 high, see-through: water)";
        model.append(new Option("cube", "cube"), new Option("liquid", "liquid"));
        model.value = block.model ?? "cube";
        model.onchange = () => {
            if (model.value === "liquid") {
                // a liquid has no cutout version (its images stay)
                block.model = "liquid";
                delete block.cutout;
                selection.set = "textures";
            } else {
                delete block.model;
            }
            changed();
            renderAll();
        };
        rows.push(row(" model ", model, ...(block.model === "liquid" ? [] : cutoutDetails(block))));
        rows.push(row(sameLabel));
        // the face edited, and its image
        const faces = row();
        if (!same) {
            const group = document.createElement("span");
            group.className = "segmented";
            for (const part of ["top", "sides", "bottom"]) {
                const b = Object.assign(document.createElement("button"), { textContent: part, title: "Edit this face" });
                b.classList.toggle("active", selection.part === part);
                b.onclick = () => { selection.part = part; selection.layer = "image"; renderAll(); };
                group.append(b);
            }
            faces.append(group);
        }
        const choose = imageSelect(parts(block, set)[selection.part], (image) => {
            if (same)
                block[set] = image;
            else
                block[set][selection.part] = image;
            changed();
            renderAll();
        });
        choose.title = same ? "The image on every face" : `The image on the ${selection.part}`;
        faces.append(same ? "image " : "", choose);
        rows.push(faces);
        rows.push(...maskDetails(editedImage()));
    } else if (kind === "image") {
        rows.push(...maskDetails(name));
    } else if (kind === "plant") {
        const plant = findItem(kind, name);
        rows.push(row("image ", imageSelect(plant.image, (image) => { plant.image = image; changed(); renderAll(); })));
        rows.push(...maskDetails(plant.image));
    }
    $("details").replaceChildren(...rows);
}

/**
 * an animal's texture: its name and kinds, Save (its PNG, to put in src/images/entities), the colouring it's shown in
 * (a pattern's)
 */
function skinDetails(name) {
    const looks = ENTITY_LOOKS.filter(l => l.texture === name);
    const save = Object.assign(document.createElement("button"), { textContent: "Save PNG", title: `Download ${name}.png (to put in src/images/entities)` });
    save.onclick = () => savePng(false);
    const rows = [row(Object.assign(document.createElement("b"), { textContent: "animal" }), ` ${name}.png (${[...new Set(looks.map(l => l.kind))].join(", ")}) `, save)];
    const colourings = [...new Set(looks.map(l => l.colouring))];
    if (colourings.some(c => c !== null)) {
        const choose = document.createElement("select");
        choose.title = "The colouring its patches (pure magenta) are shown in, in the view";
        choose.append(new Option("none (magenta)", ""), ...colourings.filter(c => c !== null).map(c => new Option(c, c)));
        choose.value = skinColouring.get(name) ?? "";
        choose.onchange = () => {
            skinColouring.set(name, choose.value || null);
            updatePreview();
        };
        rows.push(row("shown ", choose));
    }
    rows.push(row(Object.assign(document.createElement("span"), { className: "hint",
        textContent: "Each box's faces outlined (top red, bottom orange, right green, front blue, left violet, back yellow); point at a pixel to see whose it is. A pattern's patches: pure magenta (v, 0, v), v their shade." })));
    return rows;
}

/**
 * a cube's cutout version (leaves with holes: the game uses it with Settings.render.cutoutLeaves): on or off; on,
 * which texture set is edited and shown. A new one: copies of the block's images (name_cutout), to paint holes into
 */
function cutoutDetails(block) {
    const box = Object.assign(document.createElement("input"), { type: "checkbox", checked: block.cutout !== undefined });
    box.onchange = () => {
        if (box.checked) {
            const copies = new Map([...new Set(Object.values(parts(block)))].map(image => [image, copyImage(image, "_cutout")]));
            block.cutout = mapTextures(block.textures, i => copies.get(i));
            selection.set = "cutout";
        } else {
            // its images stay
            delete block.cutout;
            selection.set = "textures";
        }
        selection.layer = "image";
        changed();
        renderAll();
    };
    const label = document.createElement("label");
    label.title = "Textures with holes (transparent pixels), used instead when the game draws leaves with holes";
    label.append(box, " cutout version");
    if (block.cutout === undefined)
        return [label];
    const group = document.createElement("span");
    group.className = "segmented";
    for (const [set, text, title] of [["textures", "normal", "Edit and show its textures"], ["cutout", "cutout", "Edit and show its cutout textures"]]) {
        const b = Object.assign(document.createElement("button"), { textContent: text, title });
        b.classList.toggle("active", selection.set === set);
        b.onclick = () => { selection.set = set; selection.layer = "image"; renderAll(); };
        group.append(b);
    }
    return [label, group];
}

/** a row of the details */
function row(...children) {
    const r = document.createElement("div");
    r.className = "row";
    r.append(...children);
    return r;
}

/**
 * an image's mask: on or off (kept: turned on again, it's back as it was); on, which is painted (its pixels or its
 * mask) and the base under it
 */
function maskDetails(name) {
    const m = doc.masks.get(name);
    const box = Object.assign(document.createElement("input"), { type: "checkbox", checked: hasMask(name) });
    box.onchange = () => {
        if (box.checked && m !== undefined && !dependsOn(m.base, name)) {
            // the one turned off
            m.off = false;
            selection.layer = "mask";
        } else if (box.checked) {
            const base = [...doc.images.keys()].find(n => !dependsOn(n, name));
            if (base === undefined) {
                box.checked = false;
                return status("no other image to put it over", true);
            }
            // a new one (or the old one over another base, if its base is over this image now); a new one all white:
            // its pixels everywhere, until the mask is painted
            if (m !== undefined) {
                m.base = base;
                m.off = false;
            } else {
                const own = doc.images.get(name);
                const mask = new ImageData(own.width, own.height);
                mask.data.fill(255);
                doc.masks.set(name, { mask, base });
            }
            selection.layer = "mask";
        } else {
            // kept, off: the image shows its own pixels
            m.off = true;
            selection.layer = "image";
        }
        composeAll();
        changed();
        renderAll();
    };
    const label = document.createElement("label");
    label.append(box, ` ${name} has a mask`);
    const maskRow = row(label);
    if (hasMask(name)) {
        const group = document.createElement("span");
        group.className = "segmented";
        for (const [layer, title] of [["image", "Paint its pixels (where the mask is white)"], ["mask", "Paint the mask: white its pixels, black (or erased) the base"]]) {
            const b = Object.assign(document.createElement("button"), { textContent: layer, title });
            b.classList.toggle("active", selection.layer === layer);
            b.onclick = () => { selection.layer = layer; renderAll(); };
            group.append(b);
        }
        maskRow.append(group);
        const base = document.createElement("select");
        base.title = "The image under it, where the mask is black";
        base.append(...[...doc.images.keys()].filter(n => !dependsOn(n, name)).map(n => new Option(n, n)));
        base.value = m.base;
        base.onchange = () => {
            m.base = base.value;
            composeAll();
            changed();
            renderAll();
        };
        maskRow.append(" over ", base);
    }
    return [maskRow];
}

/** the pixels' size on screen: chosen (Ctrl+wheel), or the image (tiled: 3 × 3 of it) fitting its window */
function zoom() {
    const { image } = target();
    const chosen = zooms.get(zoomKey());
    if (chosen !== undefined)
        return chosen;
    const view = $("pixelView"), room = Math.min(view.clientWidth, view.clientHeight) - 2;
    return Math.max(2, Math.floor(room / (Math.max(image.width, image.height) * (tiled ? 3 : 1))));
}

/** what a chosen zoom is kept for: the image's size, tiled or not */
function zoomKey() {
    const { image } = target();
    return `${image.width}x${image.height}${tiled ? " tiled" : ""}`;
}

function renderPixels() {
    const { image } = target(), z = zoom(), copies = tiled ? 3 : 1;
    const w = image.width, h = image.height;
    if (pixels.width !== w * z * copies || pixels.height !== h * z * copies) {
        pixels.width = brushCursor.width = w * z * copies;
        pixels.height = brushCursor.height = h * z * copies;
    }
    const ctx = pixels.getContext("2d");
    // a checkerboard under the erased pixels: a pattern of 2 × 2 half pixels
    const cell = new OffscreenCanvas(z, z), cg = cell.getContext("2d");
    cg.fillStyle = "#2a2a2a";
    cg.fillRect(0, 0, z, z);
    cg.fillStyle = "#3a3a3a";
    cg.fillRect(z / 2, 0, z / 2, z / 2);
    cg.fillRect(0, z / 2, z / 2, z / 2);
    ctx.fillStyle = ctx.createPattern(cell, "repeat");
    ctx.fillRect(0, 0, pixels.width, pixels.height);
    // the pixels scaled up at once (any not erased drawn solid)
    const solid = new ImageData(w, h), d = image.data, s = solid.data;
    for (let i = 0; i < d.length; i += 4)
        if (d[i + 3] !== 0) {
            s[i] = d[i];
            s[i + 1] = d[i + 1];
            s[i + 2] = d[i + 2];
            s[i + 3] = 255;
        }
    const small = new OffscreenCanvas(w, h);
    small.getContext("2d").putImageData(solid, 0, 0);
    ctx.imageSmoothingEnabled = false;
    for (let ty = 0; ty < copies; ty++)
        for (let tx = 0; tx < copies; tx++)
            ctx.drawImage(small, tx * w * z, ty * h * z, w * z, h * z);
    // (too dense to see the pixels through below 4 screen pixels a pixel)
    if (grid && z >= 4) {
        ctx.strokeStyle = "rgba(0,0,0,0.25)";
        ctx.beginPath();
        for (let x = 1; x < w * copies; x++) {
            ctx.moveTo(x * z + 0.5, 0);
            ctx.lineTo(x * z + 0.5, pixels.height);
        }
        for (let y = 1; y < h * copies; y++) {
            ctx.moveTo(0, y * z + 0.5);
            ctx.lineTo(pixels.width, y * z + 0.5);
        }
        ctx.stroke();
    }
    if (tiled) {
        // the middle copy outlined: the image itself (the others are it again)
        ctx.strokeStyle = "rgba(255,255,255,0.5)";
        ctx.strokeRect(w * z + 0.5, h * z + 0.5, w * z - 1, h * z - 1);
    }
    if (selection.kind === "skin") {
        // its boxes' faces outlined, tiled on the middle copy
        const o = tiled ? 1 : 0;
        ctx.lineWidth = 1;
        for (const q of skinFaces(selection.name)) {
            ctx.strokeStyle = FACE_COLOURS[q.face];
            ctx.strokeRect((q.x + o * w) * z + 0.5, (q.y + o * h) * z + 0.5, q.w * z - 1, q.h * z - 1);
        }
    }
    if (marquee !== null && marquee.key !== target().key)
        marquee = null;
    if (marquee !== null) {
        // dashed, white over black (seen on any colour); tiled, on the middle copy
        const o = tiled ? 1 : 0, m = marquee;
        const rect = [(m.x + o * w) * z + 0.5, (m.y + o * h) * z + 0.5, m.w * z - 1, m.h * z - 1];
        ctx.lineWidth = 1;
        ctx.setLineDash([]);
        ctx.strokeStyle = "#000";
        ctx.strokeRect(...rect);
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = "#fff";
        ctx.strokeRect(...rect);
        ctx.setLineDash([]);
    }
}

/** the current colour, the main one's variations, the image's colours; none while a mask is painted (black, white) */
function renderColors() {
    const mask = target().key.endsWith("#mask");
    $("colors").hidden = mask;
    $("maskHint").hidden = !mask;
    $("paintHint").hidden = mask;
    $("current").style.background = hex(color);
    $("color").value = hex(color);
    const variations = $("variations");
    variations.style.gridTemplateColumns = `repeat(${variationSize().cols}, 22px)`;
    variations.replaceChildren(...variationColors().map(c => {
        const cell = document.createElement("div");
        cell.style.background = hex(c);
        cell.classList.toggle("current", hex(c) === hex(color));
        cell.title = hex(c);
        cell.onclick = () => setColor(c, false);
        return cell;
    }));
    const d = target().image.data;
    const counts = new Map();
    for (let i = 0; i < d.length; i += 4)
        if (d[i + 3] !== 0) {
            const key = d[i] << 16 | d[i + 1] << 8 | d[i + 2];
            counts.set(key, (counts.get(key) ?? 0) + 1);
        }
    $("palette").replaceChildren(...[...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 96).map(([key]) => {
        const c = [key >> 16, key >> 8 & 255, key & 255];
        const swatch = document.createElement("div");
        swatch.style.background = hex(c);
        swatch.title = hex(c);
        swatch.onclick = () => setColor(c);
        return swatch;
    }));
}

function variationSize() {
    const clamp = (v, max) => Math.min(max, Math.max(1, Math.round(Number(v)) || 1));
    return { rows: clamp($("rows").value, 9), cols: clamp($("cols").value, 11) };
}

/**
 * the main colour's variations, by rows (lighter at the top) and columns (the hue turned): the controls' steps around
 * it, in the middle (or just past it, for an even count)
 */
function variationColors() {
    const { rows, cols } = variationSize();
    const hueStep = Number($("hueStep").value), lightStep = Number($("lightStep").value) / 100;
    const [h, s, l] = rgbToHsl(mainColor);
    const colors = [];
    for (let r = 0; r < rows; r++)
        for (let c = 0; c < cols; c++) {
            const dl = ((rows - 1) / 2 - r) * lightStep, dh = (c - (cols - 1) / 2) * hueStep;
            colors.push(hslToRgb(h + dh / 360, s, Math.min(1, Math.max(0, l + dl))));
        }
    return colors;
}

/** the colour a pixel is painted: the current one, or with random on one of the variations */
function paintColor() {
    if (!$("random").checked)
        return color;
    const colors = variationColors();
    return colors[Math.floor(Math.random() * colors.length)];
}

/** main: the variations move around it */
function setColor(c, main = true) {
    color = c.map(v => Math.round(v));
    if (main)
        mainColor = color;
    renderColors();
}

/** the preview: the selected block or plant; an image upright on its own */
function updatePreview() {
    const skin = selection.kind === "skin";
    $("preview").hidden = skin;
    $("skinView").hidden = !skin;
    $("patchLabel").hidden = $("groundLabel").hidden = $("spinLabel").hidden = skin;
    if (skin) {
        // the animal, its patches in the colouring chosen
        const image = copyOf(skins.get(selection.name)), colouring = skinColouring.get(selection.name);
        if (colouring !== null)
            paintPatches(image.data, COLOURINGS[colouring]);
        $("shown").textContent = selection.name;
        return skinView.show(skinModel(selection.name), image);
    }
    const names = [...doc.images.keys()];
    preview.setTextures(names.map(n => composed.get(n)));
    const layer = (image) => Math.max(0, names.indexOf(image));
    const ground = findItem("block", "DIRT_GRASS");
    const g = ground !== undefined ? parts(ground) : null;
    const groundLayers = !$("ground").checked ? null : g !== null ? [layer(g.top), layer(g.sides), layer(g.bottom)] : [0, 0, 0];
    let object;
    if (selection.kind === "block") {
        const block = findItem("block", selection.name);
        const p = parts(block, selection.set);
        // cutout: the faces between the blocks of a patch drawn, as in the game
        object = { model: block.model ?? "cube", layers: FACE_PARTS.map(part => layer(p[part])), cutout: selection.set === "cutout" };
    } else if (selection.kind === "plant") {
        object = { model: "x_quads", layers: [0, layer(findItem("plant", selection.name).image)] };
    } else {
        object = { model: "panel", layers: [0, layer(selection.name)] };
    }
    object.patch = $("patch").checked;
    $("shown").textContent = selection.name;
    preview.setScene(groundLayers, object);
}

function status(text, error = false) {
    $("status").textContent = text;
    $("status").classList.toggle("error", error);
}

function changed() {
    dirty = true;
}

// ---- painting

function snapshot({ key, image }) {
    // another change to them: floating pixels stay where they are (placing them again would undo it)
    if (marquee?.float && marquee.key === key)
        dropFloat();
    if (!history.has(key))
        history.set(key, { undo: [], redo: [] });
    const h = history.get(key);
    h.undo.push(image.data.slice());
    if (h.undo.length > UNDO_LIMIT)
        h.undo.shift();
    h.redo.length = 0;
}

function undoRedo(from, to) {
    const { key, image } = target();
    const h = history.get(key);
    const data = h?.[from].pop();
    if (data === undefined)
        return;
    marquee = null;
    h[to].push(image.data.slice());
    image.data.set(data);
    afterPaint();
}

/** a stroke or a drag going on (the button held): only the pixels redrawn, the rest when it's let go (deferred) */
let holding = false, deferred = false;

function afterPaint() {
    if (selection.kind === "skin")
        skinsChanged.add(selection.name);
    if (holding) {
        renderPixels();
        deferred = true;
        return;
    }
    deferred = false;
    composeAll();
    changed();
    renderPixels();
    renderColors();
    renderLists();
    updatePreview();
}

/** a tool on a pixel, painting (or erasing: transparent); whether the image changed */
function apply(x, y, toolName, erase) {
    const { image } = target();
    if (x < 0 || y < 0 || x >= image.width || y >= image.height)
        return false;
    const d = image.data, i = (y * image.width + x) * 4;
    if (toolName === "picker") {
        if (d[i + 3] !== 0)
            setColor([d[i], d[i + 1], d[i + 2]]);
        return false;
    }
    // a mask: white (the image) or black (the base); an image: the colour (with random, one for each pixel) or erased
    const mask = target().key.endsWith("#mask");
    const randomize = !mask && !erase && $("random").checked;
    const paint = mask ? (erase ? [0, 0, 0, 255] : [255, 255, 255, 255]) : erase ? [0, 0, 0, 0] : [...paintColor(), 255];
    // erased pixels are one colour whatever their rgb
    const same = (j, c) => c[3] === 0 ? d[j + 3] === 0 : d[j] === c[0] && d[j + 1] === c[1] && d[j + 2] === c[2] && d[j + 3] === c[3];
    if (same(i, paint) && !(toolName === "fillAll" && (randomize || !d.every((v, k) => v === paint[k % 4]))))
        return false;
    if (toolName === "fillAll") {
        // the whole image
        for (let j = 0; j < d.length; j += 4)
            d.set(randomize ? [...paintColor(), 255] : paint, j);
    } else if (toolName === "fill") {
        // the pixels of this one's colour connected to it (4 ways)
        const target = [d[i], d[i + 1], d[i + 2], d[i + 3]];
        const stack = [[x, y]];
        while (stack.length > 0) {
            const [px, py] = stack.pop();
            if (px < 0 || py < 0 || px >= image.width || py >= image.height)
                continue;
            const j = (py * image.width + px) * 4;
            if (!same(j, target) || same(j, paint))
                continue;
            // random: a colour for each pixel, but never the target's (the fill would come back to it); paint isn't
            const p = randomize ? [...paintColor(), 255] : paint;
            d.set(same(j, target) && p.every((v, k) => v === d[j + k]) ? paint : p, j);
            stack.push([px + 1, py], [px - 1, py], [px, py + 1], [px, py - 1]);
        }
    } else {
        d.set(paint, i);
    }
    return true;
}

// ---- the selection (marquee)

/** what a selection leaves behind: transparent, black on a mask (the base) */
function hole() {
    return target().key.endsWith("#mask") ? [0, 0, 0, 255] : [0, 0, 0, 0];
}

/** the selection's pixels lifted (copy: they stay where they were too); one undo step */
function lift(copy) {
    const t = target(), m = marquee, W = t.image.width, d = t.image.data;
    snapshot(t);
    const base = d.slice(), pixels = new Uint8ClampedArray(m.w * m.h * 4), empty = hole();
    for (let y = 0; y < m.h; y++)
        for (let x = 0; x < m.w; x++) {
            const j = ((m.y + y) * W + m.x + x) * 4;
            pixels.set(d.subarray(j, j + 4), (y * m.w + x) * 4);
            if (!copy)
                base.set(empty, j);
        }
    m.float = { base, pixels };
}

/** the floating pixels over the base, at the selection's place (those off the image cut off) */
function place() {
    const { image } = target(), m = marquee, W = image.width, H = image.height, d = image.data;
    const { base, pixels } = m.float;
    d.set(base);
    for (let y = 0; y < m.h; y++)
        for (let x = 0; x < m.w; x++) {
            const X = m.x + x, Y = m.y + y, k = (y * m.w + x) * 4;
            if (X >= 0 && Y >= 0 && X < W && Y < H && pixels[k + 3] !== 0)
                d.set(pixels.subarray(k, k + 4), (Y * W + X) * 4);
        }
    afterPaint();
}

/** the selection moved by dx, dy; its pixels lifted first (copy: a copy of them) */
function moveMarquee(dx, dy, copy = false) {
    if (dx === 0 && dy === 0)
        return;
    if (marquee.float === null)
        lift(copy);
    marquee.x += dx;
    marquee.y += dy;
    place();
}

/** the floating pixels left where they are; the selection what of it is on the image (none: no selection) */
function dropFloat() {
    const m = marquee, { image } = target();
    m.float = null;
    const x0 = Math.max(0, m.x), y0 = Math.max(0, m.y);
    const x1 = Math.min(image.width, m.x + m.w), y1 = Math.min(image.height, m.y + m.h);
    marquee = x1 > x0 && y1 > y0 ? { ...m, x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/** the selection's pixels erased (floating: they're gone) */
function eraseMarquee() {
    const m = marquee;
    if (m.float !== null) {
        m.float.pixels.fill(0);
        place();
        return;
    }
    const t = target(), W = t.image.width, empty = hole();
    snapshot(t);
    for (let y = 0; y < m.h; y++)
        for (let x = 0; x < m.w; x++)
            t.image.data.set(empty, ((m.y + y) * W + m.x + x) * 4);
    afterPaint();
}

/** no selection (floating pixels stay where they are) */
function deselect() {
    marquee = null;
    renderPixels();
}

/** the pencil's size: pixels across */
function brushSize() {
    return Math.max(1, Math.min(16, Math.round(Number($("brush").value)) || 1));
}

/**
 * the pencil's pixels around the one pointed at (offsets): a circle size across, round as pixels go (3: a plus, 2: a
 * square), an even one's middle at the pixel's lower right corner
 */
function brushOffsets(size) {
    const c = (size - 1) / 2, k = Math.floor(c), r2 = Math.max(0, size * size / 4 - 0.5), out = [];
    for (let j = 0; j < size; j++)
        for (let i = 0; i < size; i++)
            if ((i - c) ** 2 + (j - c) ** 2 <= r2)
                out.push([i - k, j - k]);
    return out;
}

/**
 * the pencil at a pixel of the shown pixels (tiled: any copy's; its pixels wrapping round to the image's, otherwise
 * those off it left out); whether the image changed
 */
function paintBrush(px, py, erase) {
    const { image } = target(), w = image.width, h = image.height;
    let painted = false;
    for (const [dx, dy] of brushOffsets(brushSize())) {
        const x = px + dx, y = py + dy;
        painted = apply(tiled ? (x % w + w) % w : x, tiled ? (y % h + h) % h : y, "pencil", erase) || painted;
    }
    return painted;
}

/** the pencil's pixels at the pointer (on the pixels shown), over them; none (null) */
function showBrush(px, py) {
    const ctx = brushCursor.getContext("2d"), z = zoom();
    ctx.clearRect(0, 0, brushCursor.width, brushCursor.height);
    if (px === null)
        return;
    ctx.fillStyle = "rgba(255, 255, 255, 0.35)";
    for (const [dx, dy] of brushOffsets(brushSize()))
        ctx.fillRect((px + dx) * z, (py + dy) * z, z, z);
}

/** the image shown 3 × 3 or once */
function toggleTiled() {
    tiled = !tiled;
    $("tiled").classList.toggle("active", tiled);
    renderPixels();
}

/** the axes seamless works along (the seam axes choice): x, y, or both */
function seamAxes() {
    const v = $("seamAxes").value;
    return { x: v !== "y", y: v !== "x" };
}

/**
 * The edited pixels (the image, or its mask while it's painted) shifted by half their size along the seam axes (both:
 * both ways), wrapping round: the edges, where the image meets its neighbours when tiled, come to the middle (a cross,
 * or a line) to be painted over; again, and it's back. Undoable.
 */
function offsetHalf() {
    const t = target(), { image } = t, w = image.width, h = image.height, d = image.data, from = d.slice();
    const axes = seamAxes(), dx = axes.x ? w >> 1 : 0, dy = axes.y ? h >> 1 : 0;
    snapshot(t);
    for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
            const j = ((y + dy) % h * w + (x + dx) % w) * 4;
            d.set(from.subarray(j, j + 4), (y * w + x) * 4);
        }
    afterPaint();
    status("offset by half: the edges are in the middle now (again: back)");
}

/**
 * The edited pixels made to tile without seams along the seam axes (both, or only x: left and right edges, a texture
 * tiling sideways, its top and bottom kept; or only y): each blended with the pixel half the size away along them
 * (wrapping), by how near it is to their edges: at the edges mostly the shifted one (whose edges are the image's middle:
 * they meet when tiled), from the seam's width in (the seam input, pixels) all its own, smoothly between. Colours in
 * between near the edges (touch them up with the offset); transparency stays all or nothing (a texture's holes).
 * Undoable.
 */
function makeSeamless() {
    const t = target(), { image } = t, w = image.width, h = image.height, d = image.data, from = d.slice();
    const axes = seamAxes(), dx = axes.x ? w >> 1 : 0, dy = axes.y ? h >> 1 : 0;
    snapshot(t);
    const band = Math.max(1, Math.min(Number($("seamBand").value) || 2, Math.min(axes.x ? w : h, axes.y ? h : w) / 2));
    for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
            // how far in from the nearest edge along the axes (pixel centres), 0..1 over the band, smoothed
            const edge = Math.min(axes.x ? Math.min(x + 0.5, w - x - 0.5) : Infinity, axes.y ? Math.min(y + 0.5, h - y - 0.5) : Infinity);
            const s = Math.min(1, edge / band), own = s * s * (3 - 2 * s);
            const i = (y * w + x) * 4, j = ((y + dy) % h * w + (x + dx) % w) * 4;
            for (let k = 0; k < 3; k++)
                d[i + k] = Math.round(from[i + k] * own + from[j + k] * (1 - own));
            d[i + 3] = from[i + 3] * own + from[j + 3] * (1 - own) >= 128 ? 255 : 0;
        }
    afterPaint();
    const along = axes.x && axes.y ? "" : axes.x ? " (along x)" : " (along y)";
    status(`made seamless${along}: the edges blended with the middle (offset to touch them up)`);
}

function initPixelInput() {
    /** the pencil's stroke: erasing or painting, one undo step; the pixel it's on (a new one is painted, once) */
    let stroke = null;
    // the image's pixel under the pointer (tiled: any copy's, wrapping round to the image)
    const at = (e) => {
        const { image } = target(), [x, y] = shownAt(e);
        return tiled ? [x % image.width, y % image.height] : [x, y];
    };
    // the shown pixel under the pointer (tiled: of the 3 × 3)
    const shownAt = (e) => {
        const z = zoom();
        return [Math.floor(e.offsetX / z), Math.floor(e.offsetY / z)];
    };
    /**
     * the select tool's drag: a new rectangle from a pixel, or the selection moved (copy: Alt, a copy of its pixels);
     * the pixel it's at
     */
    let drag = null;
    // the image's pixel under the pointer, not wrapped (tiled: the middle copy's, off it outside the image), and kept
    // on the image
    const point = (e) => {
        const { image } = target(), z = zoom();
        const x = Math.floor(e.offsetX / z) - (tiled ? image.width : 0), y = Math.floor(e.offsetY / z) - (tiled ? image.height : 0);
        return { x, y, cx: Math.min(image.width - 1, Math.max(0, x)), cy: Math.min(image.height - 1, Math.max(0, y)) };
    };
    const inMarquee = ({ x, y }) => marquee !== null && x >= marquee.x && y >= marquee.y && x < marquee.x + marquee.w && y < marquee.y + marquee.h;
    pixels.addEventListener("contextmenu", (e) => e.preventDefault());
    // Ctrl+wheel: zoom in or out (2 to 64 screen pixels a pixel), the pixel under the pointer kept under it (the column
    // scrolled)
    pixels.addEventListener("wheel", (e) => {
        if (!e.ctrlKey)
            return;
        e.preventDefault();
        const before = zoom(), next = Math.max(2, Math.min(64, e.deltaY < 0 ? Math.ceil(before * 1.25) : Math.floor(before / 1.25)));
        if (next === before)
            return;
        zooms.set(zoomKey(), next);
        const r = pixels.getBoundingClientRect(), fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
        const width = pixels.width, height = pixels.height;
        renderPixels();
        const view = $("pixelView");
        view.scrollLeft += fx * (pixels.width - width);
        view.scrollTop += fy * (pixels.height - height);
        showBrush(...(tool === "pencil" ? shownAt(e) : [null, null]));
    }, { passive: false });
    /** the middle button held: the pixels' window scrolled with the pointer (where it was) */
    let pan = null;
    // not the browser's own scrolling (autoscroll) on the middle button
    pixels.addEventListener("mousedown", (e) => {
        if (e.button === 1)
            e.preventDefault();
    });
    pixels.addEventListener("pointerdown", (e) => {
        if (e.button === 1) {
            pan = { x: e.clientX, y: e.clientY };
            pixels.setPointerCapture(e.pointerId);
            pixels.style.cursor = "grabbing";
            return;
        }
        holding = true;
        if (tool === "select" && !e.ctrlKey) {
            const p = point(e);
            pixels.setPointerCapture(e.pointerId);
            if (e.button === 0 && inMarquee(p)) {
                drag = { move: true, x: p.x, y: p.y, copy: e.altKey };
            } else {
                // a click outside it drops it; dragged, a new one
                drag = e.button === 0 ? { move: false, x: p.cx, y: p.cy } : null;
                deselect();
            }
            return;
        }
        const erase = e.button === 2;
        const [x, y] = at(e);
        const painted = target();
        // Ctrl: the picker, whatever the tool
        const used = e.ctrlKey ? "picker" : tool;
        if (used !== "picker")
            snapshot(painted);
        // the pencil: its pixels around the shown one (a stroke follows the shown pixels: tiled, across the copies)
        const [sx, sy] = shownAt(e);
        if (used === "pencil" ? paintBrush(sx, sy, erase) : apply(x, y, used, erase))
            afterPaint();
        else if (used !== "picker")
            history.get(painted.key).undo.pop();
        stroke = used === "pencil" ? { erase, x: sx, y: sy } : null;
        pixels.setPointerCapture(e.pointerId);
    });
    pixels.addEventListener("pointermove", (e) => {
        if (pan !== null) {
            const view = $("pixelView");
            view.scrollLeft -= e.clientX - pan.x;
            view.scrollTop -= e.clientY - pan.y;
            pan = { x: e.clientX, y: e.clientY };
            return;
        }
        if (drag !== null) {
            const p = point(e);
            if (drag.move) {
                moveMarquee(p.x - drag.x, p.y - drag.y, drag.copy);
                drag.x = p.x;
                drag.y = p.y;
            } else if (p.cx !== drag.x || p.cy !== drag.y || marquee !== null) {
                marquee = { key: target().key, x: Math.min(drag.x, p.cx), y: Math.min(drag.y, p.cy),
                    w: Math.abs(p.cx - drag.x) + 1, h: Math.abs(p.cy - drag.y) + 1, float: null };
                renderPixels();
            }
            return;
        }
        const [x, y] = shownAt(e);
        showBrush(...(tool === "pencil" && !e.ctrlKey ? [x, y] : [null, null]));
        if (stroke === null || (x === stroke.x && y === stroke.y))
            return;
        // every pixel from the last one to this one (a fast stroke leaves no gaps)
        const steps = Math.max(Math.abs(x - stroke.x), Math.abs(y - stroke.y));
        let painted = false;
        for (let k = 1; k <= steps; k++)
            painted = paintBrush(Math.round(stroke.x + (x - stroke.x) * k / steps), Math.round(stroke.y + (y - stroke.y) * k / steps), stroke.erase) || painted;
        stroke.x = x;
        stroke.y = y;
        if (painted)
            afterPaint();
    });
    pixels.addEventListener("pointerleave", () => showBrush(null, null));
    // an animal's texture: whose face the pixel pointed at is
    pixels.addEventListener("mousemove", (e) => {
        if (selection.kind !== "skin")
            return;
        const { cx: x, cy: y } = point(e);
        const hit = skinFaces(selection.name).find(q => x >= q.x && x < q.x + q.w && y >= q.y && y < q.y + q.h);
        status(`${x}, ${y}` + (hit ? `: ${hit.part} ${FACE_NAMES[hit.face]} (${x - hit.x}, ${y - hit.y} of ${hit.w} × ${hit.h})` : ""));
    });
    const release = () => {
        if (pan !== null) {
            pan = null;
            pixels.style.cursor = "";
            return;
        }
        stroke = null;
        drag = null;
        holding = false;
        if (deferred)
            afterPaint();
    };
    pixels.addEventListener("pointerup", release);
    pixels.addEventListener("pointercancel", release);
}

// ---- colours

function hex(c) {
    return "#" + c.map(v => Math.round(v).toString(16).padStart(2, "0")).join("");
}

/** [r, g, b] 0..255 -> [h 0..1, s, l] */
function rgbToHsl([r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
    if (d === 0)
        return [0, 0, l];
    const s = d / (1 - Math.abs(2 * l - 1));
    const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h / 6, s, l];
}

/** h (any, wraps), s, l 0..1 -> [r, g, b] 0..255 */
function hslToRgb(h, s, l) {
    const c = (1 - Math.abs(2 * l - 1)) * s, hh = ((h % 1 + 1) % 1) * 6, x = c * (1 - Math.abs(hh % 2 - 1)), m = l - c / 2;
    const [r, g, b] = hh < 1 ? [c, x, 0] : hh < 2 ? [x, c, 0] : hh < 3 ? [0, c, x] : hh < 4 ? [0, x, c] : hh < 5 ? [x, 0, c] : [c, 0, x];
    return [r + m, g + m, b + m].map(v => Math.round(Math.min(1, Math.max(0, v)) * 255));
}

// ---- controls

/** the settings shown under the pixels: a tool's, or the seams' (the seams button) */
function showOptions(name) {
    for (const span of document.querySelectorAll("#toolOptions [data-for]"))
        span.hidden = span.dataset.for !== name;
    $("seams").classList.toggle("active", name === "seams");
}

function setTool(name) {
    tool = name;
    showOptions(name);
    if (name !== "select" && marquee !== null)
        deselect();
    for (const b of document.querySelectorAll("#tools [data-tool]"))
        b.classList.toggle("active", b.dataset.tool === name);
}

function download(name, blob) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/**
 * the edited image as a PNG: as it looks (masked, composed; or its own pixels), or its mask while the mask is painted
 */
async function savePng(asItLooks = true) {
    const { key, image } = target();
    const skin = selection.kind === "skin";
    // an animal's: its own pixels (its patches magenta)
    const shown = key.endsWith("#mask") || !asItLooks || skin ? image : composed.get(key);
    const canvas = new OffscreenCanvas(shown.width, shown.height);
    canvas.getContext("2d").putImageData(shown, 0, 0);
    const name = (skin ? selection.name : key.replace("#mask", "_mask")) + ".png";
    download(name, await canvas.convertToBlob({ type: "image/png" }));
    if (skin) {
        skinsChanged.delete(selection.name);
        renderLists();
    }
    status(skin ? `saved ${name}: put it in src/images/entities` : `saved ${name}`);
}

/**
 * PNG files as images, by their names: name.png an image's own pixels (the image of that name replaced, undoable, or
 * a new one), name_mask.png the mask of a masked image name (otherwise an image of that name)
 * @param {File[]} files
 */
async function loadImages(files) {
    const loaded = [], failed = [];
    for (const file of files) {
        const name = file.name.replace(/\.png$/i, "");
        try {
            if (!/^\w+$/.test(name))
                throw new Error("names: letters, digits and _");
            const image = await imageDataOf(file);
            if (skins.has(name)) {
                // an animal's texture
                const old = skins.get(name);
                if (image.width !== old.width || image.height !== old.height)
                    throw new Error(`${image.width} × ${image.height}, not ${old.width} × ${old.height}`);
                snapshot({ key: "skin:" + name, image: old });
                old.data.set(image.data);
                skinsChanged.add(name);
                loaded.push("skin:" + name);
                continue;
            }
            const maskOf = name.replace(/_mask$/, "");
            const key = maskOf !== name && doc.masks.has(maskOf) ? maskOf + "#mask" : name;
            const old = key === name ? doc.images.get(name) : doc.masks.get(maskOf).mask;
            const [w, h] = old === undefined ? [TEXTURE_SIZE, TEXTURE_SIZE] : [old.width, old.height];
            if (image.width !== w || image.height !== h)
                throw new Error(`${image.width} × ${image.height}, not ${w} × ${h}`);
            if (old === undefined) {
                doc.images.set(name, image);
            } else {
                snapshot({ key, image: old });
                old.data.set(image.data);
            }
            loaded.push(key);
        } catch (e) {
            failed.push(`${file.name}: ${e.message}`);
        }
    }
    if (loaded.length > 0) {
        composeAll();
        changed();
        // the last one loaded is edited: an image, or its mask
        const key = loaded.at(-1);
        select(key.startsWith("skin:") ? "skin" : "image", key.replace("#mask", "").replace("skin:", ""));
        if (key.endsWith("#mask")) {
            selection.layer = "mask";
            renderAll();
        }
    }
    status(failed.length > 0 ? failed.join("; ") : `loaded ${loaded.map(k => k.replace("#mask", "_mask").replace("skin:", "")).join(", ")}`,
        failed.length > 0);
}

function initControls() {
    initPixelInput();
    setTool("pencil");
    for (const b of document.querySelectorAll("#tools [data-tool]"))
        b.onclick = () => setTool(b.dataset.tool);
    for (const b of document.querySelectorAll("[data-copy]"))
        b.onclick = () => copySelected(b.dataset.copy);
    $("undo").onclick = () => undoRedo("undo", "redo");
    $("redo").onclick = () => undoRedo("redo", "undo");
    $("grid").onclick = () => {
        grid = !grid;
        $("grid").classList.toggle("active", grid);
        renderPixels();
    };
    $("current").onclick = () => $("color").click();
    $("color").oninput = () => {
        const n = parseInt($("color").value.slice(1), 16);
        setColor([n >> 16, n >> 8 & 255, n & 255]);
    };
    $("patch").onchange = updatePreview;
    // the view's ground and turning, remembered in this browser
    for (const id of ["ground", "spin"]) {
        try {
            const kept = localStorage.getItem("editor." + id);
            if (kept !== null)
                $(id).checked = kept === "true";
        } catch { /* no storage: the defaults */ }
        $(id).addEventListener("change", () => {
            try {
                localStorage.setItem("editor." + id, String($(id).checked));
            } catch { /* not kept */ }
        });
    }
    preview.spin = $("spin").checked;
    $("spin").addEventListener("change", () => preview.spin = $("spin").checked);
    $("ground").addEventListener("change", updatePreview);
    for (const id of ["rows", "cols", "hueStep", "lightStep", "seamBand", "brush"]) {
        const input = /** @type {HTMLInputElement} */ ($(id));
        input.oninput = renderColors;        
        input.addEventListener("wheel", (e) => {
            e.preventDefault();
            if (e.deltaY < 0)
                input.stepUp();
            else if (e.deltaY > 0)
                input.stepDown();
            renderColors();
        }, { passive: false });
    }
    $("tiled").onclick = toggleTiled;
    $("offset").onclick = offsetHalf;
    $("seamless").onclick = makeSeamless;
    // the seams' settings, or the tool's again
    $("seams").onclick = () => showOptions($("seams").classList.contains("active") ? tool : "seams");
    $("savePng").onclick = () => savePng();
    $("saveImage").onclick = () => savePng(false);
    $("loadImages").onclick = () => $("imageFiles").click();
    $("imageFiles").onchange = async () => {
        const files = [...$("imageFiles").files];
        $("imageFiles").value = "";
        await loadImages(files);
    };
    $("save").onclick = async () => {
        download("textures.json", new Blob([await toFile()], { type: "application/json" }));
        dirty = false;
        status("saved textures.json");
    };
    $("load").onclick = () => $("file").click();
    $("file").onchange = async () => {
        const file = $("file").files[0];
        $("file").value = "";
        if (file === undefined || (dirty && !confirm("Drop the unsaved changes?")))
            return;
        try {
            setDocument(await fromFile(await file.text()));
            status(`loaded ${file.name}`);
        } catch (e) {
            status(`${file.name}: ${e.message}`, true);
        }
    };
    $("import").onclick = async () => {
        if (dirty && !confirm("Drop the unsaved changes?"))
            return;
        setDocument(await fromGame());
        status("the game's textures and blocks");
    };
    window.addEventListener("keydown", (e) => {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)
            return;
        const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
        if (marquee !== null && arrows[e.key]) {
            e.preventDefault();
            moveMarquee(...arrows[e.key]);
        } else if (marquee !== null && (e.key === "Delete" || e.key === "Backspace")) {
            eraseMarquee();
        } else if (marquee !== null && (e.key === "Escape" || e.key === "Enter")) {
            deselect();
        } else if ((e.ctrlKey || e.metaKey) && e.key === "z")
            undoRedo("undo", "redo");
        else if ((e.ctrlKey || e.metaKey) && (e.key === "y" || e.key === "Z"))
            undoRedo("redo", "undo");
        else if (!e.ctrlKey && !e.metaKey) {
            const keys = { b: "pencil", g: "fill", a: "fillAll", m: "select", i: "picker" };
            if (keys[e.key])
                setTool(keys[e.key]);
            else if (e.key === "[")
                $("brush").stepDown();
            else if (e.key === "]")
                $("brush").stepUp();
            else if (e.key === "o")
                offsetHalf();
            else if (e.key === "t")
                toggleTiled();
            else if (e.key === "s")
                makeSeamless();
        }
    });
    window.addEventListener("beforeunload", (e) => {
        if (dirty)
            e.preventDefault();
    });
}

// ---- start: last, after every declaration above (the consts among them aren't there before their line runs)

initControls();
await loadSkins();
setDocument(await fromGame());
