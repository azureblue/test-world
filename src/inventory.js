import { BLOCK_IDS, getBlockById, isShaped, VARIANTS } from "./blocks.js";
import { drawIcon, ItemBar, itemLabel } from "./itemBar.js";

/**
 * Every block that can be placed, over the game (Settings.controls.inventory): dragged onto the item bar's slots, or
 * clicked to put it into the selected slot; a slot dragged off the bar onto it is emptied. A shaped item (marked)
 * clicked goes into the selected slot as a slab and opens its variants (the pieces it places: slab, stairs, corners,
 * an octant) over it, each dragged or clicked the same.
 * The name of the item hovered shows over the bar.
 */
export class Inventory {
    #root;
    #itemBar;
    /** the variants of the shaped item clicked, under it (hidden: none) */
    #variants;

    /**
     * @param {HTMLElement} container
     * @param {ItemBar} itemBar
     * @param {import("./blockTextures.js").Pixels[]} textures the block textures by layer (loadBlockTextures)
     * @param {number} tileSize texture size, in pixels
     * @param {(() => void) | null} [close] with the touch controls (no keys): a button closing it, this called
     */
    constructor(container, itemBar, textures, tileSize, close = null) {
        this.#itemBar = itemBar;
        const grid = document.createElement("div");
        grid.className = "inventory-grid";
        // an item: dragged onto the bar, or clicked (a shaped one without a variant: its variants shown)
        const item = (block, variant, onClick) => {
            const element = document.createElement("div");
            element.className = "item-bar-slot";
            element.classList.toggle("shaped", isShaped(block));
            element.draggable = true;
            element.append(drawIcon(block, textures, tileSize, variant || "slab"));
            element.addEventListener("dragstart", (e) => itemBar.startDrag(e, block, -1, variant || "slab"));
            element.addEventListener("dragend", () => itemBar.endDrag());
            element.addEventListener("click", (e) => {
                e.stopPropagation();
                onClick(element);
            });
            element.addEventListener("mouseenter", () => itemBar.hint(itemLabel(block, variant)));
            element.addEventListener("mouseleave", () => itemBar.hint(null));
            return element;
        };
        this.#variants = document.createElement("div");
        this.#variants.className = "item-variants";
        this.#variants.hidden = true;
        for (const block of Object.values(BLOCK_IDS)) {
            if (getBlockById(block).model === "none")
                continue;
            if (!isShaped(block)) {
                grid.append(item(block, "", () => {
                    itemBar.set(itemBar.selected, block);
                    this.#variants.hidden = true;
                }));
                continue;
            }
            // into the selected slot as a slab, its variants shown to pick another
            grid.append(item(block, "", (element) => {
                itemBar.set(itemBar.selected, block, "slab");
                this.#showVariants(element, VARIANTS.map(v => item(block, v, () => {
                    itemBar.set(itemBar.selected, block, v);
                    this.#variants.hidden = true;
                })));
            }));
        }
        const title = document.createElement("h2");
        title.textContent = "Inventory";
        const hint = document.createElement("p");
        hint.textContent = close === null
            ? "Drag a block onto the bar, or click it for the selected slot; drag a slot off the bar to " +
            "empty it. A marked block is shaped: click it for its pieces (V in the game: the next one, or hold V and " +
            "turn the wheel). E or Esc: back to the game."
            : "Tap a slot of the bar, then a block to put it there. A marked block is shaped: tap it for its pieces " +
            "(in the game: Shape, or tap the selected slot again, for the next one).";
        const panel = document.createElement("div");
        panel.className = "menu-panel inventory-panel";
        panel.append(title, grid, this.#variants, hint);
        if (close !== null) {
            const done = document.createElement("button");
            done.type = "button";
            done.className = "inventory-close";
            done.textContent = "Back to the game";
            done.addEventListener("click", (e) => {
                e.stopPropagation();
                close();
            });
            panel.append(done);
        }
        panel.addEventListener("click", () => this.#variants.hidden = true);
        // another slot selected (the variants were for the one before)
        itemBar.onSelect(() => this.#variants.hidden = true);
        this.#root = document.createElement("div");
        this.#root.className = "menu-screen menu-overlay inventory";
        this.#root.append(panel);
        this.#root.hidden = true;
        // drags over it: onto the bar when near it, a slot dragged off emptied
        this.#root.addEventListener("dragover", (e) => itemBar.dragOver(e));
        this.#root.addEventListener("drop", (e) => itemBar.drop(e));
        container.append(this.#root);
    }

    get visible() {
        return !this.#root.hidden;
    }

    show() {
        this.#root.hidden = false;
        this.#itemBar.editable = true;
    }

    hide() {
        this.#root.hidden = true;
        this.#variants.hidden = true;
        this.#itemBar.editable = false;
    }

    /** a shaped item's variants (items) above it (under it the panel would grow a scroll bar) */
    #showVariants(element, items) {
        const menu = this.#variants;
        menu.replaceChildren(...items);
        menu.hidden = false;
        const panel = menu.offsetParent.getBoundingClientRect(), r = element.getBoundingClientRect();
        // within the panel's width (past it too a scroll bar)
        menu.style.left = `${Math.max(0, Math.min(r.left - panel.left, panel.width - menu.offsetWidth))}px`;
        menu.style.top = `${r.top - panel.top - menu.offsetHeight - 4}px`;
    }
}
