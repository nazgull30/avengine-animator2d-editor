/**
 * Sprite sheet adapter: samples the real editor session, renders every reel
 * frame on the same offscreen stage and with the same fixed camera the video
 * and PNG sequence exports use, and lays the frames out on a padded grid.
 *
 * It never edits the document, never captures the editor canvas and keeps no
 * frame buffers after it returns. Layout lives in `./plan`, compositing in
 * `./encode`; both are browser-free or Canvas-only and unit-testable.
 */
import { toStageSample, type AnimatorSession } from "../../session";
import { sampleForStage } from "../../sampleForStage";
import type { ImageAssets } from "../../imageAssets";
import type { PreviewPose } from "../exportVideo";
import { fitCameraIn, unionBounds, unionPoint, type BoundsRect } from "../render/fit";
import { frameAt, planReel, reelSamples, resolveSkin, VideoExportError } from "../render/plan";
import { encodeSheet, type EncodedSheet } from "./encode";
import { planSheetLayout, validateSheetOptions, type SheetOptions } from "./plan";

export type { SheetInfo } from "./encode";
export type { SheetOptions } from "./plan";
export { MAX_PADDING, MAX_SHEET_CELLS, MAX_SHEET_SIDE, MIN_CELL, MAX_CELL } from "./plan";

/** Share of the reported progress spent measuring frames before compositing. */
const MEASURE_SHARE = 0.15;
/** Yield to the event loop this often while measuring, to stay interruptible. */
const MEASURE_YIELD = 64;

function abortError(): Error {
  return new DOMException("Sprite sheet export aborted", "AbortError");
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

/**
 * Export the current document revision as one sprite sheet PNG.
 *
 * `progress` receives monotonic fractions in `[0, 1]`; `signal` aborts at the
 * next frame boundary. Rejects with `VideoExportError` for an unusable request,
 * a missing texture, a stale revision or an oversized sheet, so the dialog can
 * report the same stable codes as the video path.
 */
export async function exportSpriteSheet(
  session: AnimatorSession,
  images: ImageAssets,
  options: SheetOptions,
  signal: AbortSignal,
  progress: (fraction: number) => void,
  previewPose?: PreviewPose,
): Promise<EncodedSheet> {
  const settings = validateSheetOptions(options);
  if (!signal || typeof signal.aborted !== "boolean") {
    throw new VideoExportError("invalid_input", "signal must be an AbortSignal");
  }
  if (typeof progress !== "function") {
    throw new VideoExportError("invalid_input", "progress must be a function");
  }
  throwIfAborted(signal);
  if (session.disposed) {
    throw new VideoExportError("stale_session", "The animator session is closed");
  }
  if (!session.loaded) {
    throw new VideoExportError("invalid_input", "The session has no document to export");
  }

  const { document, revision } = session.snapshot();
  const skin = resolveSkin(document, options.skin);
  const reel = planReel(document, options.clip, settings.fps, settings.repeats);
  const layout = planSheetLayout(reel.frameCount, settings);
  const samples = reelSamples(reel);

  let reported = 0;
  const report = (fraction: number) => {
    const value = Math.min(1, Math.max(0, fraction));
    if (value <= reported) return;
    reported = value;
    progress(value);
  };

  const preview = previewPose?.clip === options.clip ? previewPose : undefined;
  const { sample: evaluate, mirrored } = preview ?? {};
  const sampleOf = (clip: string, time_s: number) =>
    toStageSample(evaluate
      ? evaluate(skin, time_s)
      : sampleForStage(session, { clip, skin, pose: null, time_s }));

  const { openStage } = await import("../render/stage");
  const stage = await openStage(
    { width: layout.cellWidth, height: layout.cellHeight },
    images,
  );
  let failure: unknown = null;

  try {
    // One fixed camera for the whole sheet, fitted over the visible artwork and
    // joint origins of every distinct sample, exactly like the video export.
    let union: BoundsRect | null = null;
    for (let index = 0; index < samples.length; index += 1) {
      throwIfAborted(signal);
      if (session.revision !== revision) {
        throw new VideoExportError(
          "stale_session",
          "The document changed while the export measured frames",
        );
      }
      const { clip, time_s } = samples[index];
      const sample = sampleOf(clip, time_s);
      const measured = stage.measure(sample);
      if (measured.diagnostics.length > 0) {
        throw new VideoExportError(
          "missing_asset",
          `Cannot export: ${measured.diagnostics.join("; ")}`,
        );
      }
      union = unionBounds(union, measured.bounds);
      for (const { world } of sample.nodes) {
        union = unionPoint(union, world.tx, -world.ty);
      }
      report(MEASURE_SHARE * ((index + 1) / samples.length));
      if ((index + 1) % MEASURE_YIELD === 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
    if (!union) {
      throw new VideoExportError(
        "missing_asset",
        "Cannot export: the selected clips draw nothing visible",
      );
    }
    const fit = fitCameraIn(union, layout.cellWidth, layout.cellHeight);
    stage.setCamera({ x: 0, y: 0, zoom: fit.zoom, center: fit.center });

    const draw = (cell: HTMLCanvasElement, index: number) => {
      if (session.revision !== revision) {
        failure ??= new VideoExportError(
          "stale_session",
          "The document changed during the export",
        );
        throw failure;
      }
      const frame = frameAt(reel, index);
      if (!frame) {
        failure ??= new VideoExportError(
          "invalid_input",
          `No sheet cell for output index ${index}`,
        );
        throw failure;
      }
      const diagnostics = stage.paint(sampleOf(frame.clip, frame.time_s));
      if (diagnostics.length > 0) {
        failure ??= new VideoExportError(
          "missing_asset",
          `Cannot export: ${diagnostics.join("; ")}`,
        );
        throw failure;
      }
      const context = cell.getContext("2d");
      if (!context) {
        failure ??= new VideoExportError("render_failed", "Canvas 2D is unavailable");
        throw failure;
      }
      // Reflect the fitted frame once about the cell centre, just like Preview.
      context.save();
      if (mirrored) context.transform(-1, 0, 0, 1, layout.cellWidth, 0);
      context.drawImage(stage.canvas, 0, 0, layout.cellWidth, layout.cellHeight);
      context.restore();
    };

    const blob = await encodeSheet({
      layout,
      transparent: settings.transparent,
      background: settings.background,
      signal,
      progress: (fraction) => report(MEASURE_SHARE + (1 - MEASURE_SHARE) * fraction),
      draw,
    });
    if (failure) throw failure;
    report(1);
    return blob;
  } catch (error) {
    // The encoder wraps draw() failures; keep the adapter's own error code.
    if (failure) throw failure;
    throw error;
  } finally {
    stage.dispose();
  }
}
