// Bounded alpha coverage for one image attachment.
//
// The document command `convert_image_attachment_to_mesh` needs alpha coverage
// for exactly the attachment's source region. This module extracts it from the
// bound artwork in the browser, checks the runtime `AlphaMask` dimension and
// pixel bounds and the bridge's conversion cap on the effective region before
// any pixel allocation, and returns only the coverage grid the command needs,
// never decoded pixels.

import type { ImageRegion } from "./imageAssets";
import {
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS,
  imageHeaderDimensions,
} from "./imageHeader";

/** Coverage accepted by `ImageAlphaInput`; `Float32Array` in row-major order. */
export type AlphaMaskInput = {
  width: number;
  height: number;
  /** `alpha / 255` per pixel, `width * height` values. */
  coverage: Float32Array;
};

/** Resolved source pixels of one attachment region. */
export type PixelRegion = {
  x: number;
  y: number;
  width: number;
  height: number;
};

// The runtime AlphaMask rejects these exact bounds before tracing contours, so
// the browser enforces them before it allocates a canvas, ImageData or cover.
export const ALPHA_MASK_MAX_DIMENSION = MAX_IMAGE_DIMENSION;
export const ALPHA_MASK_MAX_PIXELS = MAX_IMAGE_PIXELS;

// The runtime alpha mask accepts 16 777 216 pixels, but expanding a grid that
// large into a JSON coverage array would allocate hundreds of megabytes before
// the command is rejected. Keep the expanded conversion payload near the
// bridge's 8 MiB message budget instead, so an excessive effective region
// fails before the decoder, canvas, ImageData or coverage grid allocates.
export const MAX_CONVERT_COVERAGE = 1 << 20;

function bounded(width: unknown, height: unknown) {
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1
  )
    throw Error("Source region must have positive integer dimensions");
  if (width > ALPHA_MASK_MAX_DIMENSION || height > ALPHA_MASK_MAX_DIMENSION)
    throw Error(
      `Source region exceeds ${ALPHA_MASK_MAX_DIMENSION} pixels per axis`,
    );
  if (width * height > ALPHA_MASK_MAX_PIXELS)
    throw Error(`Source region exceeds ${ALPHA_MASK_MAX_PIXELS} pixels`);
  return { width, height };
}

function conversion(width: number, height: number, maxPixels: number) {
  if (width * height > maxPixels)
    throw Error(`Conversion coverage exceeds ${maxPixels} pixels`);
  return { width, height };
}

/**
 * Validate an `[x, y, width, height]` document region before any allocation.
 *
 * The region is source pixels, so `x` and `y` stay within the document's `u16`
 * region bounds. The width and height are checked against the runtime alpha
 * mask limits here, so an over-limit region never reaches the decoder.
 */
export function pixelRegion(region: ImageRegion): PixelRegion {
  if (
    !Array.isArray(region) ||
    region.length !== 4 ||
    !Array.from(region).every(
      (value) => Number.isInteger(value) && value >= 0 && value <= 65535,
    )
  )
    throw Error("Invalid source region");
  const [x, y, width, height] = region as [number, number, number, number];
  bounded(width, height);
  return { x, y, width, height };
}

/**
 * Extract the alpha coverage of one image, or of one region of it.
 *
 * `region` is the attachment's document source region, or `null` for the whole
 * image. Limits are checked before the bitmap decode and again before the
 * pixel allocation, so an oversized effective region never reaches the
 * decoder, canvas, ImageData or coverage grid. `maxPixels` bounds that
 * effective region; it defaults to the runtime alpha mask limit. `check` runs
 * after every await so a caller can abort a stale conversion; it may throw.
 */
export async function readAlphaMask(
  input: Blob,
  region: ImageRegion | null,
  check: () => void = () => {},
  maxPixels: number = ALPHA_MASK_MAX_PIXELS,
): Promise<AlphaMaskInput> {
  // An explicit region is bounded without touching the bytes at all.
  const target = region === null ? null : pixelRegion(region);
  // The declared header bounds the whole source before the decoder allocates.
  const header = new Uint8Array(await input.slice(0, 30).arrayBuffer());
  check();
  const declared = imageHeaderDimensions(header);
  // The effective region is the explicit crop or the validated whole image, so
  // the conversion cap applies to exactly the dimensions that will allocate.
  conversion(
    target?.width ?? declared.width,
    target?.height ?? declared.height,
    maxPixels,
  );
  const bitmap = await createImageBitmap(input);
  try {
    check();
    const full = bounded(bitmap.width, bitmap.height);
    const area = target ?? { x: 0, y: 0, ...full };
    if (
      area.x + area.width > bitmap.width ||
      area.y + area.height > bitmap.height
    )
      throw Error("Source region is outside the image");
    bounded(area.width, area.height);
    // A header that understates the decoded size is still bounded here.
    conversion(area.width, area.height, maxPixels);
    const canvas = new OffscreenCanvas(area.width, area.height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw Error("No 2D context for alpha extraction");
    context.drawImage(
      bitmap,
      area.x,
      area.y,
      area.width,
      area.height,
      0,
      0,
      area.width,
      area.height,
    );
    const { data } = context.getImageData(0, 0, area.width, area.height);
    const coverage = new Float32Array(area.width * area.height);
    for (let index = 0, alpha = 3; index < coverage.length; index += 1, alpha += 4)
      coverage[index] = data[alpha] / 255;
    check();
    return { width: area.width, height: area.height, coverage };
  } finally {
    bitmap.close();
  }
}
