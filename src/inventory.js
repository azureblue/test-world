import { BLOCK_IDS, getBlockById, isShaped, VARIANTS } from "./blocks.js";
import { drawIcon, ItemBar, itemLabel } from "./itemBar.js";

/**
 * Every block that can be placed, over the game (Settings.controls.inventory): dragged onto the item bar's slots, or
 * clicked to put it into the selected slot; a slot dragged off the bar onto it is emptied. A shaped item (marked)
 * clicked opens its variants (the pieces it places: slab, stairs, corners, an octant), each dragged or clicked the same.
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
     */
    constructor(container, itemBar, textures, tileSize) {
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
        this.#variants.className = "inventory-variants";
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
            grid.append(item(block, "", (element) => this.#showVariants(element, VARIANTS.map(v => item(block, v, () => {
                itemBar.set(itemBar.selected, block, v);
                this.#variants.hidden = true;
            })))));
        }
        const title = document.createElement("h2");
        title.textContent = "Inventory";
        const hint = document.createElement("p");
        hint.textContent = "Drag a block onto the bar, or click it for the selected slot; drag a slot off the bar to " +
            "empty it. A marked block is shaped: click it for its pieces (V in the game: the next one). E or Esc: back " +
            "to the game.";
        const panel = document.createElement("div");
        panel.className = "menu-panel inventory-panel";
        panel.append(title, grid, this.#variants, hint);
        panel.addEventListener("click", () => this.#variants.hidden = true);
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

    /** a shaped item's variants (items) under it */
    #showVariants(element, items) {
        const menu = this.#variants;
        menu.replaceChildren(...items);
        menu.hidden = false;
        const panel = menu.offsetParent.getBoundingClientRect(), r = element.getBoundingClientRect();
        menu.style.left = `${r.left - panel.left}px`;
        menu.style.top = `${r.bottom - panel.top + 4}px`;
    }
}
