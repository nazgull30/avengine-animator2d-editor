// Background alpha for one captured frame.
//
// The shared Rust pass clears its offscreen target with one fixed opaque colour,
// so every readback is fully opaque. A capture request may ask for the
// background to be transparent instead, which is what a PNG sheet with
// transparent cells needs; only pixels that are exactly that clear colour are
// treated as background, and the count is returned so a caller can see what it
// lost. Artwork painted in the same colour is suppressed too, which the capture
// guide records as a known limit of the shared pass.

import { CAPTURE_CLEAR_RGBA8 } from "./request";

/** One alpha pass over a readback. */
export type AlphaResult = {
  /** Top-down RGBA8, `width * height * 4` bytes. */
  rgba: Uint8Array;
  /** Pixels that matched the shared clear colour. */
  background: number;
};

function isClear(rgba: Uint8Array, at: number): boolean {
  return (
    rgba[at] === CAPTURE_CLEAR_RGBA8[0] &&
    rgba[at + 1] === CAPTURE_CLEAR_RGBA8[1] &&
    rgba[at + 2] === CAPTURE_CLEAR_RGBA8[2] &&
    rgba[at + 3] === CAPTURE_CLEAR_RGBA8[3]
  );
}

/**
 * Apply a requested background alpha in place and count the background pixels.
 *
 * `alpha` 1 leaves every byte untouched, so an opaque capture is exactly the
 * readback. `alpha` 0 clears both colour and alpha of background pixels, which
 * is a transparent PNG cell. A value in between keeps the clear colour and
 * scales its alpha, so a caller can fade a backdrop without touching artwork.
 */
export function applyBackgroundAlpha(rgba: Uint8Array, alpha: number): AlphaResult {
  let background = 0;
  const faded = alpha < 1 ? Math.round(alpha * 255) : 255;
  for (let at = 0; at < rgba.length; at += 4) {
    if (!isClear(rgba, at)) continue;
    background += 1;
    if (alpha >= 1) continue;
    rgba[at + 3] = faded;
    if (faded === 0) {
      rgba[at] = 0;
      rgba[at + 1] = 0;
      rgba[at + 2] = 0;
    }
  }
  return { rgba, background };
}
