// Deterministic sheets that pin how a suggestion is evaluated, not how it is
// tuned.
//
// Every sheet is painted from a fixed list of rectangles and single pixels, so
// the pixels, the components and the authored rectangle list are the same on
// every machine and in every run. The authored list is evaluation input only:
// the segmentation never sees it.
//
// `touching` puts two authored parts on one sheet and joins them with a two
// pixel bridge, so the blind pass sees one component where the author declared
// two. That is the merge case: one proposal holding the ink of two authored
// parts, which a `split` correction can cut but which no threshold invented here
// may hide.
//
// `fragmented` puts three related cases on one sheet: an authored part drawn as
// three small dashes (its ink is real, every dash is below the default minimum
// area, and no kept proposal holds any of it), a one pixel sparse stroke that is
// kept but fragmented, and a solid block no authored rectangle declares. That
// separates incidental noise inside a declared part from a genuine region the
// authored list forgot, on one sheet.
//
// `oriented` holds one authored box with a one pixel transparent border and one
// authored box whose declared dimensions are the transpose of the ink, which is
// what a quarter-turned sprite in a packed sheet produces.
//
// `shelf` packs three rows of unequal heights with two pixel gutters, one pair
// of sprites sharing an edge, one declared box the page clips at its right edge
// and one declared box whose ink sits a pixel inside every side. That is the
// dense shelf packing and it is the fixture the merge, clipping, padding and
// filtered-fragment cases share.
//
// `grid` packs the same six squares into a uniform grid with four pixel gutters
// and adds one undeclared block, so an oversegmentation-free baseline is pinned
// beside the shelf: six exact rectangle matches, no drops, one false positive.
//
// `pages` paints two pages with the same authored coordinates: one keeps the
// declared parts apart, the other bridges two of them and adds undeclared ink.
// The same coordinates therefore classify differently per page, and only a
// page-qualified identity keeps the two reports apart.
//
// The sheets are small on purpose: a failure names a rectangle a reader can
// count by hand.

/** Paint filled rectangles, clipped to the sheet, and single pixels. */
function paintSheet(width, height, paint) {
  const alpha = new Uint8Array(width * height);
  const fill = (rect, value) => {
    const x0 = Math.max(0, rect.x);
    const y0 = Math.max(0, rect.y);
    const x1 = Math.min(width, rect.x + rect.width);
    const y1 = Math.min(height, rect.y + rect.height);
    for (let y = y0; y < y1; y += 1)
      for (let x = x0; x < x1; x += 1) alpha[y * width + x] = value;
  };
  const dot = (x, y, value) => {
    if (x < 0 || y < 0 || x >= width || y >= height) throw new Error(`dot ${x},${y} off sheet`);
    alpha[y * width + x] = value;
  };
  paint({ fill, dot });
  return { width, height, alpha };
}

/**
 * Two authored parts joined by a bridge, plus two parts one pixel apart.
 *
 * @returns {{name: string, pixels: object, authored: object[]}} One sheet.
 */
export function touchingSheet() {
  const pixels = paintSheet(32, 24, ({ fill }) => {
    fill({ x: 2, y: 2, width: 10, height: 10 }, 255);
    fill({ x: 14, y: 2, width: 10, height: 10 }, 255);
    fill({ x: 12, y: 6, width: 2, height: 2 }, 255);
    fill({ x: 2, y: 16, width: 6, height: 6 }, 255);
    fill({ x: 9, y: 16, width: 6, height: 6 }, 255);
  });
  return {
    name: "touching",
    pixels,
    authored: [
      { x: 2, y: 2, width: 10, height: 10 },
      { x: 14, y: 2, width: 10, height: 10 },
      { x: 2, y: 16, width: 6, height: 6 },
      { x: 9, y: 16, width: 6, height: 6 },
    ],
  };
}

/**
 * Dashes below the default minimum area, a sparse kept cross and an undeclared
 * solid block.
 *
 * @returns {{name: string, pixels: object, authored: object[]}} One sheet.
 */
export function fragmentedSheet() {
  const pixels = paintSheet(40, 24, ({ fill, dot }) => {
    // Three dashes of one authored part: 8 px each, below the default minArea.
    fill({ x: 2, y: 3, width: 4, height: 2 }, 255);
    fill({ x: 8, y: 3, width: 4, height: 2 }, 255);
    fill({ x: 14, y: 3, width: 4, height: 2 }, 255);
    // One kept cross of two single pixel arms: 29 px in a 15 x 15 box, so its
    // coverage is below sparseCoverage while every arm pixel is edge-connected.
    for (let step = 0; step <= 14; step += 1) {
      dot(13 + step, 12, 255);
      dot(20, 5 + step, 255);
    }
    // A solid block no authored rectangle declares.
    fill({ x: 30, y: 14, width: 8, height: 8 }, 255);
  });
  return {
    name: "fragmented",
    pixels,
    authored: [
      { x: 2, y: 2, width: 18, height: 4 },
      { x: 12, y: 4, width: 16, height: 16 },
    ],
  };
}

/**
 * A padded authored box and a quarter-turned authored box.
 *
 * @returns {{name: string, pixels: object, authored: object[]}} One sheet.
 */
export function orientedSheet() {
  const pixels = paintSheet(40, 24, ({ fill }) => {
    fill({ x: 3, y: 3, width: 6, height: 6 }, 255);
    fill({ x: 20, y: 4, width: 10, height: 4 }, 255);
  });
  return {
    name: "oriented",
    pixels,
    authored: [
      { x: 2, y: 2, width: 8, height: 8 },
      { x: 20, y: 4, width: 4, height: 10 },
    ],
  };
}

/**
 * Dense shelves: unequal heights, an edge-sharing pair, a page-clipped declared
 * box, a padded declared box and one small fragment inside a declared part.
 *
 * @returns {{name: string, pixels: object, authored: object[]}} One sheet.
 */
export function shelfSheet() {
  const pixels = paintSheet(46, 30, ({ fill }) => {
    // Shelf one: a wide sprite, a tall sprite and a pair that shares an edge.
    fill({ x: 2, y: 2, width: 10, height: 6 }, 255);
    fill({ x: 14, y: 2, width: 6, height: 10 }, 255);
    fill({ x: 22, y: 2, width: 4, height: 4 }, 255);
    fill({ x: 26, y: 2, width: 4, height: 4 }, 255);
    // Shelf two: an eight pixel block and a sprite the page clips at x = 45.
    fill({ x: 18, y: 13, width: 8, height: 8 }, 255);
    fill({ x: 40, y: 14, width: 10, height: 6 }, 255);
    // Shelf three: a padded sprite and a sprite with a 2 x 2 speck beside it.
    fill({ x: 4, y: 23, width: 6, height: 6 }, 255);
    fill({ x: 30, y: 22, width: 6, height: 6 }, 255);
    fill({ x: 38, y: 26, width: 2, height: 2 }, 255);
  });
  return {
    name: "shelf",
    pixels,
    authored: [
      { x: 2, y: 2, width: 10, height: 6 },
      { x: 14, y: 2, width: 6, height: 10 },
      { x: 22, y: 2, width: 4, height: 4 },
      { x: 26, y: 2, width: 4, height: 4 },
      { x: 18, y: 13, width: 8, height: 8 },
      { x: 40, y: 14, width: 10, height: 6 },
      { x: 3, y: 22, width: 8, height: 8 },
      { x: 30, y: 22, width: 12, height: 8 },
    ],
  };
}

/**
 * A uniform grid of six identical squares and one undeclared block.
 *
 * @returns {{name: string, pixels: object, authored: object[]}} One sheet.
 */
export function gridSheet() {
  const pixels = paintSheet(40, 26, ({ fill }) => {
    for (const y of [3, 15])
      for (const x of [2, 12, 22]) fill({ x, y, width: 6, height: 6 }, 255);
    // A five pixel block no authored rectangle declares: a false positive.
    fill({ x: 32, y: 15, width: 5, height: 5 }, 255);
  });
  const authored = [];
  for (const y of [3, 15]) for (const x of [2, 12, 22]) authored.push({ x, y, width: 6, height: 6 });
  return { name: "grid", pixels, authored };
}

/**
 * Two pages with repeated authored coordinates and different packing.
 *
 * Both pages declare the same three rectangles. `left` keeps the two small
 * parts apart, so three parts match and the wide part splits in two; `right`
 * bridges the two small parts into one proposal and adds undeclared ink, so the
 * same coordinates report a merge and a false positive.
 *
 * @returns {{name: string, pages: Array<{id: string, pixels: object, authored: object[]}>}} Two pages.
 */
export function pagesSheet() {
  const authored = [
    { x: 2, y: 4, width: 6, height: 6 },
    { x: 11, y: 4, width: 6, height: 6 },
    { x: 20, y: 4, width: 20, height: 8 },
  ];
  const shared = ({ fill }) => {
    fill({ x: 2, y: 4, width: 6, height: 6 }, 255);
    fill({ x: 11, y: 4, width: 6, height: 6 }, 255);
    // One wide part painted as two blocks with a three pixel transparent gap,
    // so the blind pass can only see two proposals where one part is declared.
    fill({ x: 20, y: 4, width: 9, height: 8 }, 255);
    fill({ x: 33, y: 4, width: 7, height: 8 }, 255);
    // A 2 x 2 speck in the gap inside the declared wide part, below minArea and
    // clear of both blocks so it cannot bridge them.
    fill({ x: 30, y: 6, width: 2, height: 2 }, 255);
  };
  const left = paintSheet(46, 26, (paint) => shared(paint));
  const right = paintSheet(46, 26, (paint) => {
    shared(paint);
    // A two pixel bridge joins the two small parts into one component.
    paint.fill({ x: 8, y: 6, width: 3, height: 2 }, 255);
    // Undeclared ink below the declared parts: a false positive on this page.
    paint.fill({ x: 30, y: 20, width: 5, height: 5 }, 255);
  });
  return {
    name: "pages",
    pages: [
      { id: "left", pixels: left, authored: authored.map((rect) => ({ ...rect })) },
      { id: "right", pixels: right, authored: authored.map((rect) => ({ ...rect })) },
    ],
  };
}

/** Every single-page fixture, in one order, for a receipt script. */
export function regionFixtures() {
  return [touchingSheet(), fragmentedSheet(), orientedSheet(), shelfSheet(), gridSheet()];
}
