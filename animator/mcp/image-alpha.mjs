// Standalone PNG and static WebP decoding for the asset and atlas tools.
//
// `convert_image_attachment_to_mesh` needs alpha coverage for exactly one
// attachment's source region. The browser extracts it through a canvas; the
// standalone server has no browser, so this module decodes declared PNG bytes
// with `node:zlib` and static WebP bytes through the shared committed WASM
// package, returning only pixels or coverage grids and never paints.
//
// The bounds mirror the browser module `animator/editor/src/imageAlpha.ts` and
// the runtime `AlphaMask`: a side over 8192 pixels, more than 16 777 216
// pixels, a zero dimension, a non-integer or out-of-image region and unreadable
// bytes are rejected before any pixel grid allocates. The effective region is
// additionally capped at 1 048 576 pixels, the bridge's conversion budget, so
// one expanded coverage array cannot grow into hundreds of megabytes.
//
// PNG is decoded with `node:zlib`; static WebP is decoded through the shared
// committed WASM package export `decode_webp`, so the standalone MCP server and
// the editor agree on dimensions, straight-alpha RGBA8 bytes and refusals.

import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

const WASM_JS = new URL("../crates/wasm/pkg/avengine_animator_wasm.js", import.meta.url);
const WASM_BIN = new URL("../crates/wasm/pkg/avengine_animator_wasm_bg.wasm", import.meta.url);

let wasm = null;
try {
  const glue = await import(WASM_JS.href);
  glue.initSync({ module: readFileSync(WASM_BIN) });
  wasm = glue;
} catch {
  // Keep plain imports inert when the optional WASM package is not beside the
  // copied module; WebP decoding then refuses explicitly at call time.
}

/** Longest accepted side of one image, in pixels. */
export const MAX_IMAGE_DIMENSION = 8192;
/** Largest accepted pixel count of one image. */
export const MAX_IMAGE_PIXELS = 16_777_216;
/** Largest effective region a standalone conversion may expand. */
export const MAX_CONVERT_COVERAGE = 1 << 20;

/** One stable alpha or header failure. */
export class ImageAlphaError extends Error {
  /**
   * @param {string} code Stable error code.
   * @param {string} message Human-readable explanation.
   */
  constructor(code, message) {
    super(message);
    this.name = "ImageAlphaError";
    this.code = code;
  }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function invalidImage(message = "Invalid image format or dimensions") {
  return new ImageAlphaError("invalid_image", message);
}

function bytesOf(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  throw invalidImage("image bytes must be a Buffer or Uint8Array");
}

/** True when the leading magic identifies a RIFF WebP container. */
export function isWebp(input) {
  const bytes = bytesOf(input);
  return (
    bytes.length >= 12 &&
    bytes.toString("latin1", 0, 4) === "RIFF" &&
    bytes.toString("latin1", 8, 12) === "WEBP"
  );
}

/**
 * Decode one static WebP with the shared WASM package.
 *
 * Returns straight-alpha RGBA8 pixels in row-major order as one Buffer and
 * preserves the stable decoder error codes (`animated`, `truncated`,
 * `dimensions_too_large`, `input_too_large`, `malformed`, `unsupported`).
 *
 * @param {Buffer|Uint8Array} input WebP bytes.
 * @returns {{width: number, height: number, pixels: Buffer}} Decoded pixels.
 */
export function decodeWebp(input) {
  const bytes = bytesOf(input);
  if (wasm === null) {
    throw new ImageAlphaError("unsupported_format", "the shared WASM WebP decoder is unavailable");
  }
  try {
    const decoded = wasm.decode_webp(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    return { width: decoded.width, height: decoded.height, pixels: Buffer.from(decoded.rgba) };
  } catch (error) {
    throw new ImageAlphaError(
      typeof error?.code === "string" ? error.code : "invalid_image",
      error instanceof Error ? error.message : "WebP decode failed",
    );
  }
}

/**
 * Declared dimensions of one PNG or WebP header.
 *
 * The caller needs only the leading header; 30 bytes cover every supported
 * WebP variant. A declared `mime`, when present, must match the signature.
 * Unknown, truncated or over-limit headers throw `invalid_image`.
 *
 * @param {Buffer|Uint8Array} input Image bytes, at least the header.
 * @param {string} [mime] Declared MIME type, when the caller has one.
 * @returns {{format: 'png'|'webp', width: number, height: number}} Header facts.
 */
export function imageHeader(input, mime) {
  const bytes = bytesOf(input);
  const tag = (index) => bytes.toString("latin1", index, index + 4);
  let format = null;
  let width = 0;
  let height = 0;
  if (
    bytes.length >= 24 &&
    bytes.subarray(0, 8).equals(PNG_SIGNATURE) &&
    bytes.readUInt32BE(8) === 13 &&
    tag(12) === "IHDR"
  ) {
    format = "png";
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
  } else if (bytes.length >= 30 && tag(0) === "RIFF" && tag(8) === "WEBP") {
    format = "webp";
    const chunk = tag(12);
    if (chunk === "VP8X") {
      width = 1 + bytes.readUIntLE(24, 3);
      height = 1 + bytes.readUIntLE(27, 3);
    } else if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const packed = bytes.readUInt32LE(21);
      width = 1 + (packed & 0x3fff);
      height = 1 + ((packed >>> 14) & 0x3fff);
    } else if (chunk === "VP8 ") {
      width = bytes.readUInt16LE(26) & 0x3fff;
      height = bytes.readUInt16LE(28) & 0x3fff;
    }
  }
  if (mime && mime !== `image/${format}`) throw invalidImage();
  if (
    !width ||
    !height ||
    width > MAX_IMAGE_DIMENSION ||
    height > MAX_IMAGE_DIMENSION ||
    width * height > MAX_IMAGE_PIXELS
  )
    throw invalidImage();
  return { format, width, height };
}

/** Validated source pixels of one attachment region. */
function pixelRegion(region) {
  if (
    !Array.isArray(region) ||
    region.length !== 4 ||
    !region.every((value) => Number.isInteger(value) && value >= 0 && value <= 65535)
  )
    throw new ImageAlphaError("invalid_region", "Invalid source region");
  const [x, y, width, height] = region;
  if (width < 1 || height < 1)
    throw new ImageAlphaError("invalid_region", "Invalid source region");
  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION)
    throw new ImageAlphaError(
      "region_too_large",
      `Source region exceeds ${MAX_IMAGE_DIMENSION} pixels per axis`,
    );
  if (width * height > MAX_IMAGE_PIXELS)
    throw new ImageAlphaError(
      "region_too_large",
      `Source region exceeds ${MAX_IMAGE_PIXELS} pixels`,
    );
  return { x, y, width, height };
}

function conversion(width, height, maxPixels) {
  if (width * height > maxPixels)
    throw new ImageAlphaError(
      "conversion_too_large",
      `Conversion coverage exceeds ${maxPixels} pixels`,
    );
  return { width, height };
}

function paeth(left, above, upperLeft) {
  const estimate = left + above - upperLeft;
  const dLeft = Math.abs(estimate - left);
  const dAbove = Math.abs(estimate - above);
  const dUpperLeft = Math.abs(estimate - upperLeft);
  if (dLeft <= dAbove && dLeft <= dUpperLeft) return left;
  if (dAbove <= dUpperLeft) return above;
  return upperLeft;
}

/** Unfilter one PNG scanline in place. */
function unfilterRow(row, previous, filter, bpp) {
  switch (filter) {
    case 0:
      return;
    case 1:
      for (let index = bpp; index < row.length; index += 1)
        row[index] = (row[index] + row[index - bpp]) & 0xff;
      return;
    case 2:
      for (let index = 0; index < row.length; index += 1)
        row[index] = (row[index] + previous[index]) & 0xff;
      return;
    case 3:
      for (let index = 0; index < row.length; index += 1) {
        const left = index >= bpp ? row[index - bpp] : 0;
        row[index] = (row[index] + ((left + previous[index]) >> 1)) & 0xff;
      }
      return;
    case 4:
      for (let index = 0; index < row.length; index += 1) {
        const left = index >= bpp ? row[index - bpp] : 0;
        const upperLeft = index >= bpp ? previous[index - bpp] : 0;
        row[index] = (row[index] + paeth(left, previous[index], upperLeft)) & 0xff;
      }
      return;
    default:
      throw invalidImage(`unsupported PNG filter ${filter}`);
  }
}

/** Concatenate the IDAT chunks of one PNG and inflate them. */
function pngPixels(bytes) {
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette = null;
  let transparency = null;
  const data = [];
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    const start = offset + 8;
    const end = start + length;
    if (end + 4 > bytes.length) throw invalidImage("truncated PNG chunk");
    const chunk = bytes.subarray(start, end);
    if (type === "IHDR") {
      if (length !== 13) throw invalidImage("invalid PNG header");
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      bitDepth = chunk[8];
      colorType = chunk[9];
      if (chunk[10] !== 0 || chunk[11] !== 0)
        throw invalidImage("unsupported PNG compression or filter method");
      interlace = chunk[12];
    } else if (type === "PLTE") {
      palette = chunk;
    } else if (type === "tRNS") {
      transparency = chunk;
    } else if (type === "IDAT") {
      data.push(chunk);
    } else if (type === "IEND") {
      break;
    }
    offset = end + 4;
  }
  if (width === 0 || height === 0) throw invalidImage("PNG has no header");
  if (bitDepth !== 8) throw invalidImage("only 8-bit PNG images are supported");
  if (interlace !== 0) throw invalidImage("interlaced PNG images are not supported");
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (channels === undefined) throw invalidImage(`unsupported PNG color type ${colorType}`);
  if (colorType === 3 && palette === null) throw invalidImage("palette PNG has no PLTE chunk");
  if (data.length === 0) throw invalidImage("PNG has no image data");
  const stride = width * channels;
  let inflated;
  try {
    inflated = inflateSync(Buffer.concat(data), {
      maxOutputLength: (stride + 1) * height,
    });
  } catch (error) {
    throw invalidImage(`PNG image data is unreadable: ${error.message}`);
  }
  if (inflated.length < (stride + 1) * height) throw invalidImage("truncated PNG image data");
  return {
    width,
    height,
    colorType,
    channels,
    stride,
    inflated,
    palette,
    transparency,
  };
}

/** Alpha in `0..=255` of one unfiltered pixel row. */
function alphaAt(image, row, offset) {
  switch (image.colorType) {
    case 4:
      return row[offset + 1];
    case 6:
      return row[offset + 3];
    case 3: {
      const index = row[offset];
      if (image.transparency !== null && index < image.transparency.length)
        return image.transparency[index];
      return 255;
    }
    default:
      return 255;
  }
}

/**
 * Alpha coverage of one PNG or static WebP, or of one region of it.
 *
 * `region` is the attachment's document source region
 * (`[x, y, width, height]`), or `null` for the whole image. Shared header
 * limits and the effective conversion cap are checked before any coverage
 * grid allocates, and the region is checked against the decoded size again,
 * so an oversized region never allocates a grid. `check` runs before and
 * after the decode so a caller can abort a stale conversion; it may throw.
 *
 * @param {Buffer|Uint8Array} input Image bytes.
 * @param {number[]|null} region Source region in pixels, or null.
 * @param {() => void} [check] Staleness callback; may throw.
 * @param {number} [maxPixels] Effective-region cap, defaulting to the bridge budget.
 * @returns {{width: number, height: number, coverage: Float32Array}} Alpha coverage.
 */
export function readAlphaMask(input, region, check = () => {}, maxPixels = MAX_CONVERT_COVERAGE) {
  const bytes = bytesOf(input);
  const target = region === null ? null : pixelRegion(region);
  if (isWebp(bytes)) {
    const image = decodeWebp(bytes);
    conversion(target?.width ?? image.width, target?.height ?? image.height, maxPixels);
    check();
    const area = target ?? { x: 0, y: 0, width: image.width, height: image.height };
    if (area.x + area.width > image.width || area.y + area.height > image.height)
      throw new ImageAlphaError("region_out_of_bounds", "Source region is outside the image");
    conversion(area.width, area.height, maxPixels);
    const coverage = new Float32Array(area.width * area.height);
    for (let y = 0; y < area.height; y += 1) {
      const sourceY = area.y + y;
      for (let x = 0; x < area.width; x += 1) {
        const offset = (sourceY * image.width + area.x + x) * 4;
        coverage[y * area.width + x] = image.pixels[offset + 3] / 255;
      }
    }
    check();
    return { width: area.width, height: area.height, coverage };
  }
  const header = imageHeader(bytes.subarray(0, 30));
  if (header.format !== "png")
    throw new ImageAlphaError("unsupported_format", "alpha extraction supports PNG or static WebP bytes");
  conversion(target?.width ?? header.width, target?.height ?? header.height, maxPixels);
  check();
  const image = pngPixels(bytes);
  if (header.width !== image.width || header.height !== image.height)
    throw invalidImage("PNG header does not match its image data");
  const area = target ?? { x: 0, y: 0, width: image.width, height: image.height };
  if (area.x + area.width > image.width || area.y + area.height > image.height)
    throw new ImageAlphaError("region_out_of_bounds", "Source region is outside the image");
  conversion(area.width, area.height, maxPixels);
  const coverage = new Float32Array(area.width * area.height);
  const rowBytes = image.stride + 1;
  let previous = Buffer.alloc(image.stride);
  let row = Buffer.alloc(image.stride);
  for (let y = 0; y < image.height; y += 1) {
    const start = y * rowBytes;
    const filter = image.inflated[start];
    image.inflated.copy(row, 0, start + 1, start + rowBytes);
    unfilterRow(row, previous, filter, image.channels);
    if (y >= area.y && y < area.y + area.height) {
      const targetRow = y - area.y;
      for (let x = 0; x < area.width; x += 1) {
        const sourceX = area.x + x;
        const offset = sourceX * image.channels;
        coverage[targetRow * area.width + x] = alphaAt(image, row, offset) / 255;
      }
    }
    const swap = previous;
    previous = row;
    row = swap;
  }
  check();
  return { width: area.width, height: area.height, coverage };
}
