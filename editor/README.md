# Texture editor

Images edited pixel by pixel, blocks and plants made of them, shown on dirt-grass in a 3D view of its own (not the
game). Open `editor/index.html` from the local server (the same one as for `index.html`). Nothing reaches the game by
itself.

- **Start:** the game's textures, each one an image as the game composes it (`src/blockTextures.js`: a texture made
  from another one with ops is an image of its own here, but one made by a mask stays masked: `dirt_grass_side` is
  `grass_side`'s pixels with `grass_side_mask` over `dirt`), its cube and liquid blocks (water; leaves with their cutout versions) and its plants
  (x_quads). From game
  starts again from them.
- **Masks:** an image can have a mask, part of it (not in the list): it shows its pixels where the mask is white and
  its base image (another one) where it's black, blended between (the mask's red, as the game's `mask` op). Its image
  and mask buttons choose which is painted; on the mask the left button paints white, the right one black (no
  colours). A new mask is all white. Turned off, the mask is kept
  but not used: the image shows its own pixels; turned on again, it's back as it was (saved with `"off": true`).
- **Lists:** images, blocks, plants. Copy copies the selected one as `name_copy` (`NAME_COPY`); a block's or plant's
  images are copied with it, so the copy is edited apart.
- **Single images:** the images list's Load takes PNG files by their names: `name.png` replaces the pixels of the
  image of that name (undoable) or is a new image, `name_mask.png` the mask of a masked image `name`; of the image's
  size (a new one 16 × 16, `TEXTURE_SIZE`). Its Save downloads the edited image's own pixels (`name.png`; its mask
  while the mask is painted, `name_mask.png`), so it loads back the same; the tools' save PNG is the image as it
  looks.
- **Animals:** the animals' textures (`src/images/entities/*.png`, each once: a pattern's looks share it), painted
  with the same tools, apart from the document (not in its JSON). Each box's faces are outlined (top red, bottom
  orange, right green, front blue, left violet, back yellow), pointing at a pixel says whose it is; the view shows the
  animal standing, its texture as it's painted, its patches (pure magenta) in the colouring chosen (shown), drag to
  turn around it, the wheel to zoom. Save PNG downloads `name.png` (its own pixels, the patches magenta) to put in
  `src/images/entities`; changed ones since are marked `*`. The images list's Load takes `name.png` of an animal's
  texture too (undoable).
- **The selected one:** its name (editable: an image's users follow), Delete (an image only when nothing uses it). An
  image: its mask, on or off, and the base under it. A block: one image on all faces, or top, sides and bottom apart, its model
  (cube or liquid); the face edited and its image. A cube can have a cutout version: textures with holes (transparent
  pixels), which the game uses instead when it draws leaves with holes (`Settings.render.cutoutLeaves`). Turned on, it
  starts as copies of the block's images (`name_cutout`) to paint the holes into; normal and cutout choose which texture
  set is edited and shown (in 3 × 3 the faces between cutout blocks are drawn, as in the game). Turned off, the images
  stay. A plant: its image. The edited image's mask (a block's face's, a plant's) is under them.
- **Tools** (left strip): pencil (B; each tool's settings under the pixels, the pencil's size: pixels across, round, [ and ] change it; a stroke leaves no gaps, the pixels it covers shown under the pointer), fill (G, the connected pixels of one colour), fill all (A, the whole image), pick a colour (I, or Ctrl+click with any tool); the left button paints, the right one erases
  (transparent; the tip under the image says so). Select (M): drag a rectangle; dragging inside it moves its pixels
  (Alt: a copy of them), leaving transparent behind (black on a mask); they float over the image while selected (moved
  off the edge, they come back), their transparent pixels showing what's under them; the arrows move it a pixel,
  Delete erases it, Esc or Enter (a click outside it, another tool, any other change) drops it. Moving is one undo step. The pixels are in a window of a fixed size (no scroll bars), the image fitting it; Ctrl+wheel over them zooms in or out around the pointer, the middle button dragged moves around, the zoom kept for
  images of that size (16 × 16, an animal's 64 × 64; tiled apart). Undo and redo (Ctrl+Z, Ctrl+Y), a stroke at a time, per image; the grid; save the edited image as a PNG (`name.png`, as it
  looks: a masked one composed; while its mask is painted, the mask: `name_mask.png`).
- **Tiled** (T): the edited image shown 3 × 3 (smaller), the middle copy outlined; any copy can be painted (the pixel
  wraps round to the image's), so a seam is seen and painted across.
- **Seams** (the seams button: their settings under the pixels, where the tool's are; a tool chosen, its own again):
  along x and y, or only along x (the left and right edges: a texture that tiles sideways, its top and
  bottom kept, a strip of grass over dirt), or only y (along). Offset (O) shifts the edited pixels
  (the image, or its mask while it's painted) by half its size along them, wrapping round: the edges, where it meets
  its neighbours when tiled, come to the middle (a cross, or a line), to paint over; again, and it's back (no colour
  changes). Make seamless (S) blends each pixel with the one half the size away along them, by how near it is to
  those edges: at them mostly the shifted one (it tiles without seams), from the seam's width in (width:
  pixels, 2 by default) all its own, smoothly between; it makes in-between colours near the edges (touch them
  up with the offset), transparency stays all or nothing. Both undoable.
- **Colours:** the current one (click it for the system picker); the main colour's variations, lighter and darker
  (rows) with the hue a little turned (columns); under them the image's own colours, most used first. Choosing a
  variation keeps them where they are; the system picker, the image's colours and the picker choose a main colour,
  and the variations move around it. Under them: how many rows and columns (5 × 5), how far the hue turns a column (2°)
  and the lightness changes a row (2%), each changed by the wheel over it too; and random: every new pixel the pencil
  touches (or a fill reaches) takes one of them at random.
- **View:** the selected block or plant on 11 × 11 dirt-grass, or 3 × 3 of it; a selected image upright on its own,
  through the middle (like one of a plant's quads, facing you), its holes see-through. Drag to turn around it, the wheel to zoom; it circles slowly when left
  alone (unless turn is off; ground off: the block or plant alone, its bottom seen; both remembered in the browser). The faces have the game's shading by the sun's direction, plants none; a liquid is 7/8 high and see-through (the
  game's water opacity), drawn last.
- **Load, Save:** the whole document, one JSON file (`textures.json`):

  ```json
  { "format": "texture-editor", "version": 1, "tileSize": 16,
    "images": { "grass": "data:image/png;base64,…",
                "dirt_grass_side": { "image": "data:image/png;base64,…", "mask": "data:image/png;base64,…", "base": "dirt" } },
    "blocks": [{ "name": "DIRT_GRASS", "textures": { "top": "grass", "sides": "dirt_grass_side", "bottom": "dirt" } }],
    "plants": [{ "name": "GRASS_SHORT_0", "image": "grass_short_0" }] }
  ```

  A block's `textures` is one image's name or `{top, sides, bottom}`, as in `src/blocks.json`; a liquid one has
  `"model": "liquid"`; a cube with a cutout version has `cutout`, given the same way (as in `src/blocks.json`).
