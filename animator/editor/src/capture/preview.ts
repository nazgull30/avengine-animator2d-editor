// PNG worker entry point for the clean capture path.
//
// One call opens an offscreen renderer, seeks the requested timestamps through
// the shared Rust sampler, reads every frame back from the colour target and
// returns one PNG. A sheet is row-major by the requested timestamp order with
// exact cells and no labels or padding, so a caller can address each cell.
//
// A video worker that wants one device across many frames should use
// [`openCapture`] directly; this module is the bounded PNG shape.

import { composeSheet, sheetLayout, type SheetLayout } from "./sheet";
import { encodePngBase64 } from "./png";
import { openCapture, type CaptureFrame, type CaptureSource } from "./frame";
import type { CaptureRequestInput } from "./request";

/** Capture settings shared by every frame of one PNG. */
export type PreviewCaptureRequest = Omit<
  CaptureRequestInput,
  "time_s" | "width" | "height"
> & {
  readonly width: number;
  readonly height: number;
  /** Timestamps to capture, in the order the cells appear. */
  readonly times_s: readonly number[];
  /** Columns for a multi-frame sheet; defaults to one row per timestamp. */
  readonly columns?: number;
};

/** One encoded sheet plus the geometry and per-frame receipts it came from. */
export type PreviewCapture = {
  /** Bare base64 PNG bytes. */
  readonly png: string;
  readonly layout: SheetLayout;
  /** Sampler time per cell, in the requested order. */
  readonly times_s: readonly number[];
  /** Pixels the shared pass cleared, per cell. */
  readonly background: readonly number[];
  readonly frames: readonly CaptureFrame[];
  readonly adapter: string;
};

/**
 * Capture one or more timestamps into a single PNG sheet.
 *
 * Every cell uses the same explicit camera and background alpha, so a sheet
 * compares frames at one scale and one backdrop instead of inheriting the
 * editor's viewport.
 */
export async function capturePreviewPng(
  source: CaptureSource,
  request: PreviewCaptureRequest,
  options: { module?: unknown } = {},
): Promise<PreviewCapture> {
  const times = request.times_s;
  if (!Array.isArray(times) || times.length === 0) {
    throw Error("a preview capture needs at least one timestamp");
  }
  const session = await openCapture(source, {
    width: request.width,
    height: request.height,
    module: options.module,
  });
  try {
    const frames: CaptureFrame[] = [];
    for (const time_s of times) {
      frames.push(
        await session.frame({
          width: request.width,
          height: request.height,
          clip: request.clip,
          skin: request.skin,
          pose: request.pose,
          time_s,
          camera: request.camera,
          alpha: request.alpha,
        }),
      );
    }
    const { layout, rgba } = composeSheet(frames, request.columns ?? times.length);
    const png = await encodePngBase64({
      width: layout.width,
      height: layout.height,
      rgba,
    });
    return {
      png,
      layout,
      times_s: frames.map((frame) => frame.time_s),
      background: frames.map((frame) => frame.background),
      frames,
      adapter: session.adapter,
    };
  } finally {
    session.close();
  }
}

/** Cell geometry a preview capture will produce, without rendering it. */
export function previewLayout(
  request: PreviewCaptureRequest,
  frames: number,
): SheetLayout {
  const cell = { width: request.width, height: request.height };
  return sheetLayout(Array.from({ length: Math.max(1, frames) }, () => cell), request.columns ?? Math.max(1, frames));
}
