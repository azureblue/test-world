import { BLOCK_IDS, blockOctants, getBlockById, isLiquid, isShaped, isXQuads, VARIANT_ICONS, VARIANT_LABELS, VARIANTS, withShape } from "./blocks.js";

const ICON_SIZE = 48;
/** a drag this close to the bar (pixels) drops onto its nearest slot */
const DROP_DISTANCE = 64;
/** the bar's slots: keys 1..9 and 0 */
export const ITEM_BAR_SLOTS = 10;

/**
 * The bar of blocks at the bottom of the screen: one slot is selected (mouse wheel, number keys) and its block is the
 * one placed; a slot can be empty. A shaped item (a slab kind: marked) has a variant, the piece it places (VARIANTS:
 * slab, stairs, corners, an octant), changed with controls.variant (the next one; held, the mouse wheel goes through
 * them) or in the inventory. Icons are drawn from the block
 * textures: a small isometric cube from the top and side textures (a shaped item's variant by its octants), a flat
 * tile for plants.
 *
 * While editable (the inventory open) a slot is selected by a click, and the slots take blocks dragged onto them or
 * near (the nearest slot, lit): from the inventory, or another slot (the two swap); a slot dragged away from the bar
 * is emptied. The inventory passes on the drags over it ({@link ItemBar#dragOver}, {@link ItemBar#drop}).
 */
export class ItemBar {
    /** @type {number[]} by slot, EMPTY for an empty one */
    #blocks = new Array(ITEM_BAR_SLOTS).fill(BLOCK_IDS.EMPTY);
    /** @type {string[]} by slot, a shaped item's variant (VARIANTS), "" for others */
    #variants = new Array(ITEM_BAR_SLOTS).fill("");
    /** @type {HTMLElement[]} */
    #slots = [];
    #bar;
    #label;
    #selected = 0;
    #textures;
    #tileSize;
    /** what's being dragged: a block, its variant, and the slot it's dragged from (-1: from the inventory) */
    #dragged = null;
    /** the slot a drag would drop onto (lit), -1: none */
    #target = -1;
    /** @type {Array<(index: number) => void>} called when another slot is selected */
    #selectListeners = [];
    /** the selected item's variants over the bar (controls.variant held), the current one lit */
    #variantRow;
    #variantsShown = false;
    #editable = false;
    /** the slots take taps in the game too (the touch controls), not only while editable (the inventory open) */
    #touchable = false;

    /**
     * @param {HTMLElement} container
     * @param {string[]} blockNames keys of BLOCK_IDS, one per slot from the first (unknown ones and "": empty slots)
     * @param {import("./blockTextures.js").Pixels[]} textures the block textures by layer (loadBlockTextures)
     * @param {number} tileSize texture size, in pixels
     */
    constructor(container, blockNames, textures, tileSize) {
        this.#textures = textures;
        this.#tileSize = tileSize;
        this.#bar = document.createElement("div");
        this.#bar.className = "item-bar";
        this.#label = document.createElement("div");
        this.#label.className = "item-bar-label";
        for (let i = 0; i < ITEM_BAR_SLOTS; i++) {
            const slot = document.createElement("div");
            slot.className = "item-bar-slot";
            slot.addEventListener("dragstart", (e) => {
                if (this.#blocks[i] === BLOCK_IDS.EMPTY)
                    return e.preventDefault();
                this.startDrag(e, this.#blocks[i], i, this.#variants[i]);
            });
            slot.addEventListener("dragend", () => this.endDrag());
            slot.addEventListener("click", () => {
                // tapped in the game (touchable): the selected one again goes to its next shape
                if (this.touchable && !this.#editable && i === this.#selected)
                    this.scrollVariant(1);
                else
                    this.select(i);
            });
            slot.addEventListener("mouseenter", () => this.hint(slot.title || null));
            slot.addEventListener("mouseleave", () => this.hint(null));
            this.#bar.appendChild(slot);
            this.#slots.push(slot);
        }
        this.#bar.addEventListener("dragover", (e) => this.dragOver(e));
        this.#bar.addEventListener("drop", (e) => this.drop(e));
        this.#variantRow = document.createElement("div");
        this.#variantRow.className = "item-variants";
        this.#variantRow.hidden = true;
        this.#bar.append(this.#variantRow);
        container.append(this.#label, this.#bar);
        this.names = blockNames;
        this.select(0);
    }

    /** the selected slot's block, as placed (unsigned); EMPTY for an empty slot */
    get block() {
        return this.#blocks[this.#selected];
    }

    /** the selected slot's variant (VARIANTS), "" if it isn't a shaped item */
    get variant() {
        return this.#variants[this.#selected];
    }

    /**
     * Moves the selected slot's variant, if it's a shaped item, wrapping around.
     * @param {number} steps
     */
    scrollVariant(steps) {
        const i = this.#selected, v = this.#variants[i], n = VARIANTS.length;
        if (v !== "")
            this.set(i, this.#blocks[i], VARIANTS[((VARIANTS.indexOf(v) + steps) % n + n) % n]);
    }

    get size() {
        return ITEM_BAR_SLOTS;
    }

    /** the selected slot's index */
    get selected() {
        return this.#selected;
    }

    /** the blocks' names by slot ("NAME:variant" for a shaped item), "" for an empty one */
    get names() {
        return this.#blocks.map((b, i) => b === BLOCK_IDS.EMPTY ? "" : getBlockById(b).name + (this.#variants[i] ? `:${this.#variants[i]}` : ""));
    }

    /**
     * @param {string[]} blockNames keys of BLOCK_IDS by slot, a shaped item's with its variant ("NAME:variant", a slab
     *   without); unknown ones and "" empty
     */
    set names(blockNames) {
        for (let i = 0; i < ITEM_BAR_SLOTS; i++) {
            const [name, variant] = (blockNames[i] ?? "").split(":");
            this.set(i, Object.hasOwn(BLOCK_IDS, name) ? BLOCK_IDS[name] >>> 0 : BLOCK_IDS.EMPTY, variant);
        }
    }

    /** @param {number} index */
    select(index) {
        if (index < 0 || index >= ITEM_BAR_SLOTS)
            return;
        const changed = index !== this.#selected;
        this.#slots[this.#selected].classList.remove("selected");
        this.#selected = index;
        this.#slots[index].classList.add("selected");
        this.#label.textContent = this.#slots[index].title;
        this.#showVariantRow();
        if (changed)
            this.#selectListeners.forEach(listener => listener(index));
    }

    /**
     * Calls a listener whenever another slot is selected.
     * @param {(index: number) => void} listener
     */
    onSelect(listener) {
        this.#selectListeners.push(listener);
    }

    /**
     * Shows the selected item's variants over the bar (while controls.variant is held), the current one lit; hides them.
     * @param {boolean} show
     */
    showVariants(show) {
        this.#variantsShown = show;
        this.#showVariantRow();
    }

    /** the variant row as it is now: the selected slot's variants centred over it, if shown and it's a shaped item */
    #showVariantRow() {
        const row = this.#variantRow, block = this.#blocks[this.#selected], current = this.#variants[this.#selected];
        row.hidden = !this.#variantsShown || current === "";
        if (row.hidden)
            return;
        row.replaceChildren(...VARIANTS.map(variant => {
            const item = document.createElement("div");
            item.className = "item-bar-slot";
            item.classList.toggle("selected", variant === current);
            item.append(drawIcon(block, this.#textures, this.#tileSize, variant));
            return item;
        }));
        const slot = this.#slots[this.#selected];
        row.style.left = `${slot.offsetLeft + (slot.offsetWidth - row.offsetWidth) / 2}px`;
    }

    /**
     * Moves the selection, wrapping around.
     * @param {number} steps
     */
    scroll(steps) {
        const n = ITEM_BAR_SLOTS;
        this.select(((this.#selected + steps) % n + n) % n);
    }

    /**
     * Puts a block into a slot.
     * @param {number} index
     * @param {number} block as placed (unsigned), EMPTY to empty the slot
     * @param {string} [variant] a shaped item's (VARIANTS; a slab if not one of them)
     */
    set(index, block, variant) {
        variant = !isShaped(block) ? "" : VARIANTS.includes(variant) ? variant : "slab";
        this.#blocks[index] = block;
        this.#variants[index] = variant;
        const slot = this.#slots[index];
        const key = document.createElement("span");
        key.className = "item-bar-key";
        key.textContent = String((index + 1) % 10);
        const empty = block === BLOCK_IDS.EMPTY;
        slot.replaceChildren(...(empty ? [] : [drawIcon(block, this.#textures, this.#tileSize, variant)]), key);
        slot.classList.toggle("shaped", variant !== "");
        slot.title = empty ? "" : itemLabel(block, variant);
        slot.draggable = !empty;
        if (index === this.#selected) {
            this.#label.textContent = slot.title;
            this.#showVariantRow();
        }
    }

    get touchable() {
        return this.#touchable;
    }

    /** the slots take taps in the game too: one selected, the selected one again its next shape */
    set touchable(value) {
        this.#touchable = value;
        this.#bar.classList.toggle("touchable", value);
    }

    /** whether blocks can be dragged onto and off its slots (the inventory open) */
    set editable(value) {
        this.#editable = value;
        this.#bar.classList.toggle("editable", value);
        this.#label.classList.toggle("editable", value);
        this.hint(null);
    }

    /**
     * Shows a name over the bar (a block hovered), or again the selected slot's.
     * @param {string | null} text
     */
    hint(text) {
        this.#label.textContent = text ?? this.#slots[this.#selected].title;
    }

    /**
     * A drag of a block starts (dragstart): onto a slot it's put there.
     * @param {DragEvent} e
     * @param {number} block
     * @param {number} [fromSlot] the slot it's dragged from, -1: not from the bar
     * @param {string} [variant] a shaped item's (VARIANTS)
     */
    startDrag(e, block, fromSlot = -1, variant = "") {
        this.#dragged = { block, fromSlot, variant };
        // some browsers start a drag only with data
        e.dataTransfer.setData("text/plain", getBlockById(block).name);
        e.dataTransfer.effectAllowed = "move";
    }

    /** a drag ended (dragend): nothing lit */
    endDrag() {
        this.#dragged = null;
        this.#light(-1);
    }

    /**
     * A drag over the bar or the inventory (dragover): the slot nearest to it lit, if it's near the bar.
     * @param {DragEvent} e
     */
    dragOver(e) {
        if (this.#dragged === null)
            return;
        e.preventDefault();
        this.#light(this.#slotNear(e.clientX, e.clientY));
    }

    /**
     * A drag dropped over the bar or the inventory (drop): near the bar the block put into the nearest slot (from
     * another slot the two swap); away from it, a slot dragged off is emptied.
     * @param {DragEvent} e
     */
    drop(e) {
        if (this.#dragged === null)
            return;
        e.preventDefault();
        const { block, fromSlot, variant } = this.#dragged;
        const index = this.#slotNear(e.clientX, e.clientY);
        if (index >= 0) {
            if (fromSlot >= 0)
                this.set(fromSlot, this.#blocks[index], this.#variants[index]);
            this.set(index, block, variant);
        } else if (fromSlot >= 0) {
            this.set(fromSlot, BLOCK_IDS.EMPTY);
        }
        this.endDrag();
    }

    /** the slot nearest to a point (along the bar) if the point is within DROP_DISTANCE of the bar, else -1 */
    #slotNear(x, y) {
        const r = this.#bar.getBoundingClientRect();
        if (x < r.left - DROP_DISTANCE || x > r.right + DROP_DISTANCE || y < r.top - DROP_DISTANCE || y > r.bottom + DROP_DISTANCE)
            return -1;
        let best = -1, bestDistance = Infinity;
        for (const [i, slot] of this.#slots.entries()) {
            const s = slot.getBoundingClientRect(), d = Math.abs(x - (s.left + s.right) / 2);
            if (d < bestDistance)
                best = i, bestDistance = d;
        }
        return best;
    }

    #light(index) {
        if (index === this.#target)
            return;
        this.#slots[this.#target]?.classList.remove("drop-target");
        this.#target = index;
        this.#slots[index]?.classList.add("drop-target");
    }
}

/**
 * An item's name: the block's, a shaped item's its full block's and its variant ("Planks stairs")
 * @param {number} block
 * @param {string} [variant] a shaped item's (VARIANTS)
 */
export function itemLabel(block, variant = "") {
    const { name, full } = getBlockById(block);
    return variant === "" ? blockLabel(name) : `${blockLabel(full ?? name)} ${VARIANT_LABELS[variant]}`;
}

/** "DIRT_GRASS" -> "Dirt grass" */
export function blockLabel(name) {
    const words = name.toLowerCase().replace(/_\d+$/, "").split("_");
    words[0] = words[0][0].toUpperCase() + words[0].slice(1);
    return words.join(" ");
}

/**
 * @param {number} block
 * @param {import("./blockTextures.js").Pixels[]} layers
 * @param {number} tileSize
 * @param {string} [variant] a shaped item's (VARIANTS): its piece drawn
 * @returns {HTMLCanvasElement}
 */
export function drawIcon(block, layers, tileSize, variant = "slab") {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = ICON_SIZE;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    const textures = getBlockById(block).textureIds;
    // a texture as something drawImage takes
    const image = (texId) => {
        const layer = layers[texId];
        const canvas = new OffscreenCanvas(tileSize, tileSize);
        canvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(layer.data), tileSize, tileSize), 0, 0);
        return canvas;
    };
    // a parallelogram from (ox, oy) along u and v showing the part of the texture from (s0, t0) to (s1, t1) (0..1)
    const face = (texId, ox, oy, ux, uy, vx, vy, shade, [s0, t0, s1, t1] = [0, 0, 1, 1]) => {
        ctx.setTransform(ux / tileSize, uy / tileSize, vx / tileSize, vy / tileSize, ox, oy);
        ctx.drawImage(image(texId), s0 * tileSize, t0 * tileSize, (s1 - s0) * tileSize, (t1 - t0) * tileSize, 0, 0, tileSize, tileSize);
        if (shade > 0) {
            ctx.fillStyle = `rgba(0, 0, 0, ${shade})`;
            ctx.fillRect(0, 0, tileSize, tileSize);
        }
    };

    const model = getBlockById(block).shape;
    if (isXQuads(block) || model?.icon === "flat") {
        // plants, flat models (a torch): the flat sprite, standing (a model's main texture)
        const pad = ICON_SIZE * 0.1, size = ICON_SIZE - 2 * pad;
        face(model?.mainTexture ?? textures[1], pad, pad, size, 0, 0, size, 0);
        return canvas;
    }
    // an isometric cube: half width h, the top a rhombus h/2 high, the sides h high; a point of it (x towards the back
    // corner, y towards the front one, z up; 0..1) on the canvas
    const h = ICON_SIZE * 0.45, q = h / 2, cx = ICON_SIZE / 2, top = (ICON_SIZE - 2 * q - h) / 2;
    const at = (x, y, z) => [cx - h + (x + y) * h, top + q + (y - x) * q + (1 - z) * h];
    if (isLiquid(block))
        ctx.globalAlpha = 0.85;
    // a box of the cube from (x, y, z), size s: the top (u along x, v along y), the left side (u along y, v down), the
    // right side (u along x, v down), each showing its part of its texture
    const box = (x, y, z, s) => {
        face(textures[0], ...at(x, y, z + s), s * h, -s * q, s * h, s * q, 0, [x, y, x + s, y + s]);
        face(textures[1], ...at(x, y, z + s), s * h, s * q, 0, s * h, 0.25, [y, 1 - z - s, y + s, 1 - z]);
        face(textures[4], ...at(x, y + s, z + s), s * h, -s * q, 0, s * h, 0.45, [x, 1 - z - s, x + s, 1 - z]);
    };
    if (model !== null) {
        // a model's boxes (a fence connected front and back: a post and its arms), the far ones first, each face with
        // its own texture (the box's part of it)
        const elements = model.elementsFor(0b0101).map(e => ({ ...e, lo: e.from.map(c => c / 16), hi: e.to.map(c => c / 16) }))
            .sort((a, b) => (a.lo[1] + a.hi[1] + a.lo[2] + a.hi[2] - a.lo[0] - a.hi[0]) - (b.lo[1] + b.hi[1] + b.lo[2] + b.hi[2] - b.lo[0] - b.hi[0]));
        for (const { lo: [x0, y0, z0], hi: [x1, y1, z1], faces } of elements) {
            const tex = (dir) => faces.find(f => f.dir === dir)?.texture;
            const [sx, sy, sz] = [x1 - x0, y1 - y0, z1 - z0];
            if (tex(0) !== undefined)
                face(tex(0), ...at(x0, y0, z1), sx * h, -sx * q, sy * h, sy * q, 0, [x0, y0, x1, y1]);
            if (tex(2) !== undefined)
                face(tex(2), ...at(x0, y0, z1), sy * h, sy * q, 0, sz * h, 0.25, [y0, 1 - z1, y1, 1 - z0]);
            if (tex(3) !== undefined)
                face(tex(3), ...at(x0, y1, z1), sx * h, -sx * q, 0, sz * h, 0.45, [x0, 1 - z1, x1, 1 - z0]);
        }
        return canvas;
    }
    if (!isShaped(block)) {
        box(0, 0, 0, 1);
        return canvas;
    }
    // a shaped item's piece by its octants, the far ones first (the back, high x; the front, high y, and the top nearer);
    // stairs rising towards the back
    const shape = withShape(block, VARIANT_ICONS[variant] ?? VARIANT_ICONS.slab);
    const octants = [0, 1, 2, 3, 4, 5, 6, 7].filter(o => blockOctants(shape) >> o & 1)
        .map(o => [(o & 1) / 2, (o >> 1 & 1) / 2, (o >> 2 & 1) / 2])
        .sort((a, b) => (a[1] + a[2] - a[0]) - (b[1] + b[2] - b[0]));
    for (const [x, y, z] of octants)
        box(x, y, z, 0.5);
    return canvas;
}
