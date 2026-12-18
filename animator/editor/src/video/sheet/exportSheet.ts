/**
 * Sprite sheet adapter: the shared capture path's padded grid.
 *
 * Cell size, gutter, outer padding, columns and the transparent or opaque
 * backdrop come from the shared sheet plan (`./plan`), and every cell is a real
 * frame of the shared Rust renderer, captured through one offscreen session and
 * composited row-major by `../../capture/sheet`. Nothing here opens an offscreen
 * Pixi stage, reads the editor canvas or keeps a frame buffer after it returns,
 * so a captured sheet addresses exactly the pixels the video path renders.
 */
import type { ImageAssets } from "../../imageAssets";
import type { AnimatorSession } from "../../session";
import type { EncodedSheet } from "./encode";
import type { SheetOptions } from "./plan";
import type { PreviewCapture } from "../capture/preview";

export type { SheetInfo } from "./encode";
export type { SheetOptions } from "./plan";
export { MAX_PADDING, MAX_SHEET_CELLS, MAX_SHEET_SIDE, MIN_CELL, MAX_CELL } from "./plan";

/**
 * Export the current document revision as one sprite sheet PNG.
 *
 * `progress` receives monotonic fractions in `[0, 1]`; `signal` aborts at the
 * next frame boundary. Rejects with `VideoExportError` for an unusable request,
 * a stale revision or an oversized sheet, so the dialog reports the same stable
 * codes as the video path.
 */
export async function exportSpriteSheet(
  session: AnimatorSession,
  images: ImageAssets,
  options: SheetOptions,
  signal: AbortSignal,
  progress: (fraction: number) => void,
  preview?: PreviewCapture,
): Promise<EncodedSheet> {
  const { exportCaptureSheet } = await import("../../capture/export");
  return exportCaptureSheet(session, images, options, signal, progress, preview ? { preview } : {});
}
