// Frame-number and timestamp labels painted into a storyboard sheet.
//
// The preview tools keep owning the artwork: `animator_preview` and
// `animator_native_preview` return exactly the cells and the framing they
// always did. This module decorates that returned PNG in one place, so the
// bridge and standalone paths produce the same labelled image and no preview
// schema changes. Each cell becomes taller: the artwork is copied unchanged into
// the top and a caption band below it carries the frame number, the sampled time
// and an explicit irregular-sampling marker, drawn from a bundled 5x7 bitmap
// font at a whole-pixel scale so the label is readable, high contrast and
// reproducible without ever covering the rendered pose.
//
// The PNG reader here accepts what both renderers emit (8-bit truecolour, with
// or without alpha, non-interlaced) and the writer produces 8-bit RGBA, so a
// decoded sheet is pixel-identical to the decorated one. `readLabelText` is the
// inverse of painting for the same geometry, which lets the receipts assert the
// label content from the image itself rather than from the frame map.
// The font covers digits, uppercase and lowercase names and the punctuation a
// project name or a phase label can carry, so a painted row name is legible
// rather than a silent blank.

import { deflateSync, inflateSync } from "node:zlib";

/** Opaque chip colour: near-black, so white or amber ink keeps full contrast. */
const CHIP = [5, 8, 13];
/** Regular label ink. */
const INK = [255, 255, 255];
/** Irregular-sampling ink, warm so the marker reads as a warning. */
const INK_IRREGULAR = [255, 176, 32];

/** Glyph box and advance of the bundled font, in font pixels. */
const GLYPH_WIDTH = 5;
const GLYPH_HEIGHT = 7;
const ADVANCE = 6;
/** Line gap and chip padding, in font pixels. */
const LINE_GAP = 2;
const PADDING = 2;

/** Every character a label may carry: digits, times, uppercase and lowercase
 * names, and the punctuation project names and phase labels use. */
const GLYPHS = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  "#": ["01010", "01010", "11111", "01010", "11111", "01010", "01010"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  s: ["00000", "01110", "10000", "01110", "00001", "00001", "11110"],
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01110"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  J: ["00111", "00010", "00010", "00010", "00010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  a: ["00000", "00000", "01110", "00001", "01111", "10001", "01111"],
  b: ["10000", "10000", "10110", "11001", "10001", "10001", "11110"],
  c: ["00000", "00000", "01110", "10001", "10000", "10001", "01110"],
  d: ["00001", "00001", "01101", "10011", "10001", "10001", "01111"],
  e: ["00000", "00000", "01110", "10001", "11111", "10000", "01110"],
  f: ["00110", "01001", "01000", "11100", "01000", "01000", "01000"],
  g: ["00000", "01111", "10001", "10001", "01111", "00001", "01110"],
  h: ["10000", "10000", "10110", "11001", "10001", "10001", "10001"],
  i: ["00100", "00000", "01100", "00100", "00100", "00100", "01110"],
  j: ["00010", "00000", "00110", "00010", "00010", "10010", "01100"],
  k: ["10000", "10000", "10010", "10100", "11000", "10100", "10010"],
  l: ["01100", "00100", "00100", "00100", "00100", "00100", "01110"],
  m: ["00000", "00000", "11010", "10101", "10101", "10001", "10001"],
  n: ["00000", "00000", "10110", "11001", "10001", "10001", "10001"],
  o: ["00000", "00000", "01110", "10001", "10001", "10001", "01110"],
  p: ["00000", "00000", "11110", "10001", "11110", "10000", "10000"],
  q: ["00000", "00000", "01101", "10011", "01111", "00001", "00001"],
  r: ["00000", "00000", "10110", "11001", "10000", "10000", "10000"],
  t: ["01000", "01000", "11100", "01000", "01000", "01001", "00110"],
  u: ["00000", "00000", "10001", "10001", "10001", "10011", "01101"],
  v: ["00000", "00000", "10001", "10001", "10001", "01010", "00100"],
  w: ["00000", "00000", "10001", "10001", "10101", "10101", "01010"],
  x: ["00000", "00000", "10001", "01010", "00100", "01010", "10001"],
  y: ["00000", "00000", "10001", "10001", "01111", "00001", "01110"],
  z: ["00000", "00000", "11111", "00010", "00100", "01000", "11111"],
  "%": ["11001", "11010", "00010", "00100", "01000", "01011", "10011"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  _: ["00000", "00000", "00000", "00000", "00000", "00000", "11111"],
  ":": ["00000", "00100", "00100", "00000", "00100", "00100", "00000"],
  "(": ["00010", "00100", "01000", "01000", "01000", "00100", "00010"],
  ")": ["01000", "00100", "00010", "00010", "00010", "00100", "01000"],
  "/": ["00001", "00010", "00010", "00100", "01000", "01000", "10000"],
  "?": ["01110", "10001", "00001", "00010", "00100", "00000", "00100"],
  "+": ["00000", "00100", "00100", "11111", "00100", "00100", "00000"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
  "!": ["00100", "00100", "00100", "00100", "00100", "00000", "00100"],
};

/** Font masks kept as row strings, so painting and reading share one table. */
const MASKS = new Map(
  Object.entries(GLYPHS).map(([character, rows]) => [character, rows.join("")]),
);
const MASK_TO_CHARACTER = new Map(
  [...MASKS].map(([character, mask]) => [mask, character]),
);

/** One label failure a caller can report rather than a half-decorated sheet. */
export class LabelError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LabelError";
    this.code = code;
  }
}

// --- PNG --------------------------------------------------------------------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** One CRC-32 table, built once for the writer. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/**
 * Decode an 8-bit, non-interlaced truecolour PNG into RGBA8 pixels.
 *
 * The two renderers in this repository emit colour types 2 and 6 only, so
 * anything else is reported instead of averaged into a wrong-looking sheet.
 */
export function decodePng(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new LabelError("png_invalid", "the preview image is not a PNG");
  }
  let at = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let type = 0;
  let interlace = 0;
  const chunks = [];
  while (at + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(at);
    const kind = buffer.toString("ascii", at + 4, at + 8);
    const data = buffer.subarray(at + 8, at + 8 + length);
    at += length + 12;
    if (kind === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8];
      type = data[9];
      interlace = data[12];
    } else if (kind === "IDAT") chunks.push(data);
    else if (kind === "IEND") break;
  }
  if (depth !== 8) throw new LabelError("png_unsupported", `only 8-bit PNG sheets are labelled, got ${depth}`);
  if (interlace !== 0) throw new LabelError("png_unsupported", "interlaced PNG sheets are not labelled");
  const channels = type === 6 ? 4 : type === 2 ? 3 : 0;
  if (!channels) throw new LabelError("png_unsupported", `unsupported PNG colour type ${type}`);
  if (!width || !height) throw new LabelError("png_invalid", "the PNG sheet has no size");
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) {
    throw new LabelError("png_invalid", "the PNG pixel data is shorter than its header promises");
  }
  const pixels = Buffer.alloc(width * height * 4);
  const previous = Buffer.alloc(stride);
  const current = Buffer.alloc(stride);
  let read = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[read++];
    const line = raw.subarray(read, read + stride);
    read += stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? current[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;
      const value = line[x];
      let decoded;
      if (filter === 0) decoded = value;
      else if (filter === 1) decoded = value + left;
      else if (filter === 2) decoded = value + up;
      else if (filter === 3) decoded = value + ((left + up) >> 1);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        decoded = value + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
      } else throw new LabelError("png_invalid", `unknown PNG filter ${filter}`);
      current[x] = decoded & 255;
    }
    for (let x = 0; x < width; x += 1) {
      const to = (y * width + x) * 4;
      const from = x * channels;
      pixels[to] = current[from];
      pixels[to + 1] = current[from + 1];
      pixels[to + 2] = current[from + 2];
      pixels[to + 3] = channels === 4 ? current[from + 3] : 255;
    }
    current.copy(previous);
  }
  return { width, height, pixels };
}

/** Encode RGBA8 pixels as one 8-bit, non-interlaced PNG. */
export function encodePng({ width, height, pixels }) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = width * 4;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const to = y * (stride + 1);
    rows[to] = 0;
    pixels.copy(rows, to + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// --- geometry ---------------------------------------------------------------

/**
 * Whole-pixel label geometry for one sheet.
 *
 * The caption lives in its own band below the artwork, so the scale only has
 * to stay compact and legible rather than cover the pose. Two font pixels per
 * cell pixel is the ceiling, one is the floor, and the widest label steps the
 * scale down until it fits the cell width. Every value is an integer, which
 * keeps painting and `readLabelText` aligned to the same pixels.
 *
 * `line_count` reserves vertical room for every caption line a caller paints.
 * Two is the storyboard default; the atlas preview asks for three so its
 * source line never spills into the next row or past the sheet edge.
 */
export function labelGeometry({
  cell_width: cellWidth,
  cell_height: cellHeight,
  max_chars: maxChars,
  line_count: lineCount = 2,
}) {
  const lines = Number.isSafeInteger(lineCount) && lineCount >= 1 ? lineCount : 2;
  let scale = Math.min(cellWidth, cellHeight) >= 128 ? 2 : 1;
  let inset = 2 * scale;
  const textWidth = () => maxChars * ADVANCE * scale - scale + 2 * PADDING * scale;
  while (scale > 1 && textWidth() > cellWidth - 2 * inset) {
    scale -= 1;
    inset = 2 * scale;
  }
  const textHeight = (lines * GLYPH_HEIGHT + (lines - 1) * LINE_GAP) * scale;
  return {
    scale,
    inset,
    line_count: lines,
    advance: ADVANCE * scale,
    glyph_width: GLYPH_WIDTH * scale,
    glyph_height: GLYPH_HEIGHT * scale,
    line_gap: LINE_GAP * scale,
    padding: PADDING * scale,
    text_width: textWidth(),
    chip_width: textWidth(),
    chip_height: textHeight + 2 * PADDING * scale,
    band_height: textHeight + 2 * PADDING * scale,
    ink: INK,
    ink_irregular: INK_IRREGULAR,
    chip: CHIP,
  };
}

/**
 * The caption band of one row-major cell inside the composed sheet.
 *
 * The band starts where the preview's artwork cell ends, so no label pixel can
 * reach the pose even when the renderer draws the feet on the last cell row.
 */
export function labelChip(layout, geometry, index) {
  const column = index % layout.columns;
  const row = Math.floor(index / layout.columns);
  return {
    x: column * layout.cell_width,
    y: row * (layout.cell_height + geometry.band_height) + layout.cell_height,
    width: layout.cell_width,
    height: geometry.band_height,
  };
}

/** The text a cell carries: the frame number line and the timestamp line. */
export function labelLines(frame, timeS, irregular, decimals = 3) {
  return [`#${frame}${irregular ? "!" : ""}`, `${timeS.toFixed(decimals)}s`];
}

/** Pixel x of one glyph inside a line, on the shared 6-pixel advance. */
const glyphX = (originX, geometry, index) => originX + index * geometry.advance;

function fillRect(pixels, width, rect, color) {
  const x0 = Math.max(0, rect.x);
  const y0 = Math.max(0, rect.y);
  const x1 = Math.min(width, rect.x + rect.width);
  for (let y = y0; y < rect.y + rect.height; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const at = (y * width + x) * 4;
      pixels[at] = color[0];
      pixels[at + 1] = color[1];
      pixels[at + 2] = color[2];
      pixels[at + 3] = 255;
    }
  }
}

function drawText(pixels, width, geometry, text, originX, originY, color) {
  for (let index = 0; index < text.length; index += 1) {
    const mask = MASKS.get(text[index]);
    if (!mask) continue;
    const x = glyphX(originX, geometry, index);
    for (let row = 0; row < GLYPH_HEIGHT; row += 1) {
      for (let column = 0; column < GLYPH_WIDTH; column += 1) {
        if (mask[row * GLYPH_WIDTH + column] !== "1") continue;
        fillRect(
          pixels,
          width,
          {
            x: x + column * geometry.scale,
            y: originY + row * geometry.scale,
            width: geometry.scale,
            height: geometry.scale,
          },
          color,
        );
      }
    }
  }
}

/**
 * Compose one captioned sheet from the preview's artwork sheet.
 *
 * Every preview cell is copied pixel-for-pixel into the top of a taller cell
 * and the rows below it become the caption band. The pose keeps the shared
 * preview camera and is never scaled or cropped by this step, so feet stay
 * visible and the label cannot overlap them. Trailing empty cells get a band
 * too, keeping the grid uniform.
 *
 * @returns {{image: object, geometry: object, chips: object[], texts: string[][]}}
 */
export function paintLabels(image, { layout, frames }) {
  const linesOf = (decimals) =>
    frames.map((frame) => labelLines(frame.frame, frame.time_s, frame.irregular === true, decimals));
  const widest = (lines) =>
    lines.reduce((longest, pair) => Math.max(longest, ...pair.map((line) => line.length)), 1);
  const geometryOf = (lines) =>
    labelGeometry({
      cell_width: layout.cell_width,
      cell_height: layout.cell_height,
      max_chars: widest(lines),
    });
  // A narrow cell that cannot hold three decimals drops to two and then one, so
  // a long clip still carries a complete label inside its own caption band.
  let lines = linesOf(3);
  let geometry = geometryOf(lines);
  for (const decimals of [2, 1]) {
    if (geometry.text_width + 2 * geometry.inset <= layout.cell_width) break;
    lines = linesOf(decimals);
    geometry = geometryOf(lines);
  }
  const cellHeight = layout.cell_height;
  const band = geometry.band_height;
  const rowBytes = image.width * 4;
  const composed = {
    width: image.width,
    height: layout.rows * (cellHeight + band),
    pixels: Buffer.alloc(image.width * layout.rows * (cellHeight + band) * 4),
  };
  for (let row = 0; row < layout.rows; row += 1) {
    image.pixels.copy(
      composed.pixels,
      row * (cellHeight + band) * rowBytes,
      row * cellHeight * rowBytes,
      (row + 1) * cellHeight * rowBytes,
    );
    for (let column = 0; column < layout.columns; column += 1) {
      fillRect(composed.pixels, composed.width, labelChip(layout, geometry, row * layout.columns + column), CHIP);
    }
  }
  const chips = [];
  lines.forEach((pair, index) => {
    const chip = labelChip(layout, geometry, index);
    const originX = chip.x + geometry.padding;
    const originY = chip.y + geometry.padding;
    drawText(
      composed.pixels,
      composed.width,
      geometry,
      pair[0],
      originX,
      originY,
      frames[index].irregular === true ? INK_IRREGULAR : INK,
    );
    drawText(
      composed.pixels,
      composed.width,
      geometry,
      pair[1],
      originX,
      originY + geometry.glyph_height + geometry.line_gap,
      INK,
    );
    chips.push(chip);
  });
  return { image: composed, geometry, chips, texts: lines };
}

/**
 * Paint labelled chips at explicit rectangles on a decoded image.
 *
 * A comparison sheet places a column header above the artwork and one row
 * label below each side, rather than a band below every cell. Every chip
 * carries its own geometry, so a narrow row label can use a smaller font than
 * the column header without moving a glyph off its chip.
 *
 * @param {{width: number, pixels: Buffer}} image Decoded or composed image.
 * @param {ReadonlyArray<{rect: object, geometry: object, lines: string[], ink?: number[]}>} chips
 *   Chips to fill and label, in paint order.
 * @returns {{image: object, geometry: object, chips: object[], texts: string[][]}}
 *   The same image, one chip rectangle per label and the painted lines.
 */
export function paintChips(image, chips) {
  const geometry = chips[0]?.geometry ?? labelGeometry({ cell_width: 64, cell_height: 64, max_chars: 1 });
  const painted = [];
  const texts = [];
  for (const chip of chips) {
    const { rect, lines, ink = INK } = chip;
    fillRect(image.pixels, image.width, rect, CHIP);
    lines.forEach((line, index) => {
      drawText(
        image.pixels,
        image.width,
        chip.geometry,
        line,
        rect.x + chip.geometry.padding,
        rect.y + chip.geometry.padding + index * (chip.geometry.glyph_height + chip.geometry.line_gap),
        ink,
      );
    });
    painted.push(rect);
    texts.push(lines);
  }
  return { image, geometry, chips: painted, texts };
}

/**
 * Every character the bundled font paints, as one set.
 *
 * A caller can check a label before painting it: text outside this set would
 * otherwise leave a blank stretch the sheet's receipt still claimed to carry.
 */
export const PAINTABLE_CHARACTERS = Object.freeze(new Set(Object.keys(GLYPHS)));

/** The characters of one label the bundled font cannot paint, in order. */
export function unpaintableText(text) {
  const missing = [];
  for (const character of text) {
    if (!PAINTABLE_CHARACTERS.has(character) && !missing.includes(character)) {
      missing.push(character);
    }
  }
  return missing;
}

/**
 * Read the label text back out of one sheet, cell by cell.
 *
 * Every glyph pixel is sampled at the centre of its scaled cell, so a label read
 * from a returned PNG is the assertion that the image really carries the frame
 * number and timestamp, not just that the frame map says so.
 */
export function readLabelText(image, { layout, geometry, chips }) {
  const ink = (x, y) => {
    if (x < 0 || y < 0 || x >= image.width || y >= image.height) return false;
    const at = (y * image.width + x) * 4;
    return image.pixels[at] + image.pixels[at + 1] + image.pixels[at + 2] > 240;
  };
  const readLine = (chip, lineY) => {
    let text = "";
    const right = chip.x + geometry.padding;
    for (let index = 0; glyphX(right, geometry, index) + geometry.glyph_width <= chip.x + chip.width; index += 1) {
      const x = glyphX(chip.x + geometry.padding, geometry, index);
      let mask = "";
      for (let row = 0; row < GLYPH_HEIGHT; row += 1) {
        for (let column = 0; column < GLYPH_WIDTH; column += 1) {
          const half = Math.floor(geometry.scale / 2);
          mask += ink(x + column * geometry.scale + half, lineY + row * geometry.scale + half)
            ? "1"
            : "0";
        }
      }
      const blank = "0".repeat(GLYPH_WIDTH * GLYPH_HEIGHT);
      if (mask === blank) {
        // A blank cell is the space glyph; further blank cells are the chip's
        // own padding, so the trailing run is trimmed below.
        text += " ";
        continue;
      }
      text += MASK_TO_CHARACTER.get(mask) ?? "?";
    }
    return text.trimEnd();
  };
  return chips.map((chip) => [
    readLine(chip, chip.y + geometry.padding),
    readLine(chip, chip.y + geometry.padding + geometry.glyph_height + geometry.line_gap),
  ]);
}

/** WCAG contrast ratio of two RGB colours, rounded for a text receipt. */
export function contrastRatio(foreground, background) {
  const luminance = (color) => {
    const channel = (value) => {
      const scaled = value / 255;
      return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(color[0]) + 0.7152 * channel(color[1]) + 0.0722 * channel(color[2]);
  };
  const a = luminance(foreground);
  const b = luminance(background);
  return Number(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toFixed(2));
}
