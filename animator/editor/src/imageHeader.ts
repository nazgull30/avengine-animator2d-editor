// Header-only PNG/WebP dimension validation.
//
// Untrusted compressed bytes must be bounded before they reach a browser
// decoder. This module reads the declared dimensions and never decodes, so an
// oversized header cannot allocate a bitmap. The same limits apply to the MCP
// asset bridge, editor image binding and motion-library ZIP previews.

/** Longest allowed side of one image, in pixels. */
export const MAX_IMAGE_DIMENSION = 8192;
/** Largest allowed pixel count of one image. */
export const MAX_IMAGE_PIXELS = 16777216;

const FAILURE = "Invalid image format or dimensions";

/**
 * Parse the declared dimensions of a PNG or WebP header.
 *
 * `bytes` only needs to contain the leading header (30 bytes is enough for all
 * supported WebP variants). A declared `mime`, when present, must match the
 * signature; empty labels are allowed and detected from the bytes. Unknown,
 * truncated or over-limit headers throw the same stable error; callers treat
 * that as an invalid image, and may bound a sub-region from these dimensions
 * before the decoder allocates anything.
 */
export function imageHeaderDimensions(
  bytes: Uint8Array,
  mime?: string,
): { width: number; height: number } {
  try {
    const view = new DataView(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength,
    );
    const tag = (i: number) => String.fromCharCode(...bytes.subarray(i, i + 4));
    let width = 0;
    let height = 0;
    let kind: "png" | "webp" | null = null;
    if (
      bytes.length >= 24 &&
      tag(0) === "\x89PNG" &&
      tag(4) === "\r\n\x1a\n" &&
      view.getUint32(8) === 13 &&
      tag(12) === "IHDR"
    ) {
      kind = "png";
      width = view.getUint32(16);
      height = view.getUint32(20);
    } else if (
      bytes.length >= 12 &&
      tag(0) === "RIFF" &&
      tag(8) === "WEBP"
    ) {
      kind = "webp";
      const chunk = tag(12);
      if (chunk === "VP8X") {
        if (bytes.length < 30 || view.getUint32(16, true) !== 10)
          throw Error(FAILURE);
        width = 1 + (view.getUint32(24, true) & 0xffffff);
        height = 1 + (view.getUint32(26, true) >>> 8);
      } else if (chunk === "VP8L") {
        if (bytes.length < 25 || view.getUint32(16, true) < 5 || bytes[20] !== 0x2f)
          throw Error(FAILURE);
        const packed = view.getUint32(21, true);
        if (packed >>> 29 !== 0) throw Error(FAILURE);
        width = 1 + (packed & 0x3fff);
        height = 1 + ((packed >>> 14) & 0x3fff);
      } else if (chunk === "VP8 ") {
        if (
          bytes.length < 30 ||
          view.getUint32(16, true) < 10 ||
          bytes[23] !== 0x9d ||
          bytes[24] !== 0x01 ||
          bytes[25] !== 0x2a ||
          (bytes[20] & 1) !== 0
        )
          throw Error(FAILURE);
        width = view.getUint16(26, true) & 0x3fff;
        height = view.getUint16(28, true) & 0x3fff;
      }
    }
    if (mime && mime !== `image/${kind}`) throw Error(FAILURE);
    if (
      !width ||
      !height ||
      width > MAX_IMAGE_DIMENSION ||
      height > MAX_IMAGE_DIMENSION ||
      width * height > MAX_IMAGE_PIXELS
    )
      throw Error(FAILURE);
    return { width, height };
  } catch (error) {
    throw error instanceof Error && error.message === FAILURE
      ? error
      : Error(FAILURE, { cause: error });
  }
}

/** Return the validated declared pixel count of a PNG or WebP header. */
export function imageHeaderPixels(bytes: Uint8Array, mime?: string): number {
  const { width, height } = imageHeaderDimensions(bytes, mime);
  return width * height;
}
