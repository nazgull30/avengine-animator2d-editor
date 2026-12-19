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
// The sheets are small on purpose: a failure names a rectangle a reader can
// count by hand.

/** Paint filled rectangles and single pixels into a packed alpha plane. */
function paintSheet(width, height, paint) {
  const alpha = new Uint8Array(width * height);
  const fill = (rect, value) => {
    for (let y = rect.y; y < rect.y + rect.height; y += 1)
      for (let x = rect.x; x < rect.x + rect.width; x += 1) alpha[y * width + x] = value;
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

/** Every fixture, in one order, for a receipt script. */
export function regionFixtures() {
  return [touchingSheet(), fragmentedSheet(), orientedSheet()];
}
