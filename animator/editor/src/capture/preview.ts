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
import {
  CaptureRequestError,
  normalizeCaptureRequest,
  type CaptureCamera,
  type CaptureRequestInput,
} from "./request";
import { fitCaptureCamera } from "./fit";
import { HostedCapture, type CaptureHost, type CaptureStats } from "./handler";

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
  /** Camera the frames were captured with; a handler may have fitted it. */
  readonly camera?: CaptureCamera;
  /** Document revision the frames were captured at, from a live handler. */
  readonly revision?: number;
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
      camera: request.camera,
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

/** Request for the stateful preview handler; an omitted camera fits artwork. */
export type PreviewHandlerRequest = {
  readonly width: number;
  readonly height: number;
  readonly times_s: readonly number[];
  readonly columns?: number;
  readonly clip?: string | null;
  readonly skin?: string;
  readonly pose?: string | null;
  readonly alpha?: number;
  /** Explicit camera; omitted measures the artwork and fits it to the cell. */
  readonly camera?: CaptureCamera;
};

/** Long-lived preview capture: one device, fitted camera, exact seeks. */
export type PreviewHandler = {
  /** Capture the requested timestamps into one sheet. */
  preview(request: PreviewHandlerRequest): Promise<PreviewCapture>;
  readonly stats: CaptureStats;
  close(): void;
};

/**
 * Open a preview handler bound to the editor's document.
 *
 * Defaults come from `host.current()` only when a request omits them; an
 * explicit camera bypasses fitting. The document is read, never written, and
 * the device stays open across requests so an immediate seek costs one frame.
 */
export function createPreviewHandler(
  host: CaptureHost,
  options: { module?: unknown } = {},
): PreviewHandler {
  const hosted = new HostedCapture(host, options);
  return {
    get stats() {
      return hosted.stats;
    },
    async preview(request) {
      const times = request.times_s;
      if (!Array.isArray(times) || times.length === 0) {
        throw new CaptureRequestError("invalid_request", "a preview capture needs at least one timestamp");
      }
      const current = host.current();
      const clip = request.clip === undefined ? current.clip : request.clip;
      const skin = request.skin ?? current.skin;
      const pose = request.pose ?? null;
      const alpha = request.alpha ?? 1;
      // Resolve size, plan and alpha before touching the device.
      const normalized = normalizeCaptureRequest({
        width: request.width,
        height: request.height,
        clip,
        skin,
        pose,
        time_s: times[0],
        camera: request.camera ?? { scale: 1, origin_px: [1, 1] },
        alpha,
      });
      const { session, revision } = await hosted.ensure(normalized.width, normalized.height);
      const camera =
        request.camera ??
        (await fitCaptureCamera(session, {
          width: normalized.width,
          height: normalized.height,
          clip: normalized.clip,
          skin: normalized.skin,
          pose: normalized.pose,
          times_s: times,
        }));
      const frames: CaptureFrame[] = [];
      for (const time_s of times) {
        frames.push(await session.frame({ ...normalized, time_s, camera }));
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
        camera,
        revision,
      };
    },
    close() {
      hosted.close();
    },
  };
}
