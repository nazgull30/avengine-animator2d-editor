// PNG sequence entry naming, shared by the stage and capture encoders.
//
// A sequence is one file per frame whose stem is already file-system safe and
// whose index padding grows with the frame count. Both encoders import this
// module, so a captured archive and a stage archive carry the same entry names
// without a second implementation of the sanitizing or padding rules.

import { VideoEncodeError } from "./errors";

/** Stem used when the caller names none. */
export const DEFAULT_STEM = "sequence";

/** A file-system-safe stem shared by the ZIP name and every entry. */
export function safeStem(stem: string | undefined): string {
  const cleaned = (stem ?? DEFAULT_STEM)
    .replace(/[^\p{L}\p{N}_.-]+/gu, "_")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 100);
  return cleaned || DEFAULT_STEM;
}

/**
 * Frame entry names, one-based. Padding is at least four digits and expands
 * with the real frame count, so a 10,000-frame reel keeps a sortable order.
 */
export function pngFrameNames(stem: string | undefined, frameCount: number): string[] {
  if (!Number.isInteger(frameCount) || frameCount < 1) {
    throw new VideoEncodeError("invalid_input", "frameCount must be a positive integer");
  }
  const base = safeStem(stem);
  const width = Math.max(4, String(frameCount).length);
  return Array.from(
    { length: frameCount },
    (_, index) => `${base}_${String(index + 1).padStart(width, "0")}.png`,
  );
}
