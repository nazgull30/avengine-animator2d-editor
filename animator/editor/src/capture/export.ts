// Capture-backed editor exports for the PNG sequence and sprite sheet actions.
//
// The Export Video dialog owns the settings; this module maps them onto the
// shared reel and sheet plans, captures every frame through the clean Rust
// capture path and packages the result exactly like the PixiJS adapters: one
// stored ZIP with the shared PNG entry names, or one padded sheet PNG with the
// shared cell geometry. No naming, padding or grid logic lives here.
//
// The capture path is used whenever the studio presents with the Rust renderer,
// which is the default: either browser backend captures through the same crate.
// A PixiJS studio keeps its current export, and a capture that cannot run (no
// package, no adapter, a lost device) reports `captureUnavailable` so the caller
// falls back to the PixiJS adapter, the same recovery the stage offers.

import type { ImageAssets } from "../imageAssets";
import {
  browserRendererStorage,
  selectedRendererChoice,
  type RendererStorage,
} from "../renderer/choice";
import { GpuPackageError } from "../renderer/gpuPackage";
import type { AnimatorSession } from "../session";
import { editorCaptureSource } from "./editor";
import { decodePngBase64, capturePngSequence } from "./png";
import { captureSpriteSheet, type CaptureSheet } from "./sheet";
import type { CaptureSource } from "./frame";
import { CaptureRequestError, type CaptureCamera } from "./request";
import type { PreviewCapture } from "../video/capture/preview";
import { zipPngEntries } from "../video/codec/png";
import type { VideoOptions } from "../video/exportVideo";
import type { EncodedVideo } from "../video/encode";
import type { EncodedSheet, SheetInfo } from "../video/sheet/encode";
import { planSheetLayout, validateSheetOptions, type SheetOptions } from "../video/sheet/plan";
import {
  planReel,
  frameAt,
  resolveSkin,
  validateOptions,
  VideoExportError,
} from "../video/render/plan";

export type { SheetOptions } from "../video/sheet/plan";
export type { VideoOptions } from "../video/exportVideo";

/** Options shared by every capture-backed editor export. */
export type CaptureExportOptions = {
  /** Already loaded WebGPU package; the default loads the built one lazily. */
  readonly module?: unknown;
  /**
   * Explicit presentation camera, in target pixels.
   *
   * The dialog omits it so the capture fits the reel's artwork with the same
   * padding the preview uses; an automation caller may name one instead.
   */
  readonly camera?: CaptureCamera;
  /**
   * Posed Preview plan and mirroring, or omitted for the document text.
   *
   * A PNG archive and a sprite sheet render every frame through the same
   * plan, so an export of the posed preview matches the video formats.
   */
  readonly preview?: PreviewCapture;
};

/** Whether the studio presents with the Rust renderer, which has a capture path. */
export function captureSelected(
  search?: string,
  storage: RendererStorage | undefined = browserRendererStorage(),
): boolean {
  return selectedRendererChoice(search, storage) === "webgpu";
}

/**
 * True when a capture failure should fall back to the PixiJS export.
 *
 * Only transport-level failures qualify: a browser without WebGPU, a package
 * that is not part of this build, a lost device or a failed readback. A request
 * the document cannot honour stays an error so the dialog reports it.
 */
export function captureUnavailable(error: unknown): boolean {
  if (error instanceof GpuPackageError) return true;
  if (!(error instanceof CaptureRequestError)) return false;
  return (
    error.code === "unsupported" ||
    error.code === "device_lost" ||
    error.code === "draw_failed" ||
    error.code === "readback_failed"
  );
}

/** The current document text and assets, from the shared editor seam. */
function captureSource(
  session: AnimatorSession,
  images: ImageAssets,
  clip: string | null,
  skin: string,
): CaptureSource {
  const source = editorCaptureSource({ session, images, clip, skin });
  if (!source) {
    throw new VideoExportError(
      "stale_session",
      "The session cannot export its document",
    );
  }
  return source;
}

function assertExportable(session: AnimatorSession, signal: AbortSignal): void {
  if (!signal || typeof signal.aborted !== "boolean") {
    throw new VideoExportError("invalid_input", "signal must be an AbortSignal");
  }
  if (session.disposed) {
    throw new VideoExportError("stale_session", "The animator session is closed");
  }
  if (!session.loaded) {
    throw new VideoExportError("invalid_input", "The session has no document to export");
  }
  if (signal.aborted) {
    throw new DOMException("Export aborted", "AbortError");
  }
}

/** Every output frame of the reel, so repeats appear in the archive too. */
function reelFrames(
  session: AnimatorSession,
  clip: string | null,
  fps: number,
  repeats: number,
): { clip: string; time_s: number }[] {
  const { document } = session.snapshot();
  const reel = planReel(document, clip, fps, repeats);
  const frames: { clip: string; time_s: number }[] = [];
  for (let index = 0; index < reel.frameCount; index += 1) {
    const frame = frameAt(reel, index);
    if (!frame) {
      throw new VideoExportError("invalid_input", `no reel frame for output index ${index}`);
    }
    frames.push({ clip: frame.clip, time_s: frame.time_s });
  }
  return frames;
}

/** Report the capture fraction after the share a fitted camera already took. */
function afterFit(progress: (fraction: number) => void): (fraction: number) => void {
  return (fraction) => progress(0.1 + 0.9 * Math.min(1, Math.max(0, fraction)));
}

/**
 * Export the current revision as the PNG sequence archive the dialog downloads.
 *
 * Entry names, one-based padding and stored payloads come from the shared PNG
 * encoder, so a captured archive and a stage archive are the same download. The
 * whole reel is captured through one session, which re-installs its plan only
 * when the reel crosses into another clip.
 */
export async function exportCapturePngZip(
  session: AnimatorSession,
  images: ImageAssets,
  options: VideoOptions,
  signal: AbortSignal,
  progress: (fraction: number) => void,
  exportOptions: CaptureExportOptions = {},
): Promise<EncodedVideo> {
  const settings = validateOptions(options);
  if (settings.format !== "png") {
    throw new VideoExportError("invalid_input", "a captured PNG archive needs the png format");
  }
  if (typeof progress !== "function") {
    throw new VideoExportError("invalid_input", "progress must be a function");
  }
  assertExportable(session, signal);
  const { document, revision } = session.snapshot();
  const skin = resolveSkin(document, options.skin);
  const frames = reelFrames(session, options.clip, settings.fps, settings.repeats);
  const capture = await capturePngSequence(
    captureSource(session, images, options.clip, skin),
    {
      width: settings.size,
      height: settings.size,
      skin,
      frames,
      camera: exportOptions.camera,
      stem: options.stem,
      alpha: settings.transparent ? 0 : 1,
      signal,
      onProgress: afterFit(progress),
      ...(exportOptions.preview
        ? { plan: exportOptions.preview.plan, mirror_x: exportOptions.preview.mirrored }
        : {}),
    },
    exportOptions,
  );
  if (session.revision !== revision) {
    throw new VideoExportError(
      "stale_session",
      "The document changed during the export",
    );
  }
  const files = capture.entries.map((entry) => ({
    path: entry.name,
    bytes: decodePngBase64(entry.png),
  }));
  const archive = zipPngEntries(files);
  progress(1);
  return Object.assign(new Blob([archive as BlobPart], { type: "application/zip" }), {
    png: { frames: capture.frame_count, names: capture.names },
  });
}

/** Sheet geometry the shared sprite sheet plan resolves for a capture. */
function sheetInfo(sheet: CaptureSheet): SheetInfo {
  const { layout } = sheet;
  return {
    frames: layout.frameCount,
    columns: layout.columns,
    rows: layout.rows,
    width: layout.width,
    height: layout.height,
    cellWidth: layout.cellWidth,
    cellHeight: layout.cellHeight,
    padding: layout.padding,
  };
}

/**
 * Export the current revision as the padded sprite sheet the dialog downloads.
 *
 * Cell size, gutter, outer padding and columns come from the shared sheet plan,
 * so a captured sheet addresses the same pixels as a stage sheet. Cells stay
 * row-major in reel order and are captured keyed, with the requested fill
 * composited underneath by the shared compositor.
 */
export async function exportCaptureSheet(
  session: AnimatorSession,
  images: ImageAssets,
  options: SheetOptions,
  signal: AbortSignal,
  progress: (fraction: number) => void,
  exportOptions: CaptureExportOptions = {},
): Promise<EncodedSheet> {
  const settings = validateSheetOptions(options);
  if (typeof progress !== "function") {
    throw new VideoExportError("invalid_input", "progress must be a function");
  }
  assertExportable(session, signal);
  const { document, revision } = session.snapshot();
  const skin = resolveSkin(document, options.skin);
  const frames = reelFrames(session, options.clip, settings.fps, settings.repeats);
  const layout = planSheetLayout(frames.length, settings);
  const sheet = await captureSpriteSheet(
    captureSource(session, images, options.clip, skin),
    {
      width: settings.cellWidth,
      height: settings.cellHeight,
      skin,
      frames,
      camera: exportOptions.camera,
      background: settings.background,
      padding: settings.padding,
      columns: settings.columns,
      signal,
      onProgress: afterFit(progress),
      ...(exportOptions.preview
        ? { plan: exportOptions.preview.plan, mirror_x: exportOptions.preview.mirrored }
        : {}),
    },
    exportOptions,
  );
  if (session.revision !== revision) {
    throw new VideoExportError(
      "stale_session",
      "The document changed during the export",
    );
  }
  const bytes = decodePngBase64(sheet.png);
  if (sheet.layout.width !== layout.width || sheet.layout.height !== layout.height) {
    throw new VideoExportError(
      "invalid_input",
      "The captured sheet does not match the planned grid",
    );
  }
  progress(1);
  return Object.assign(new Blob([bytes as BlobPart], { type: "image/png" }), {
    sheet: sheetInfo(sheet),
  });
}
