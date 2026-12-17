/**
 * Video export adapter: samples the real editor session, renders every output
 * frame on an offscreen stage with one fixed camera and hands the frames to the
 * browser encoder. It never edits the document, never captures the editor
 * canvas, never uploads and keeps no frame buffers after it returns.
 *
 * The pure parts (options, reel plan, framing) live in `./render/plan` and
 * `./render/fit`; the stage and encoder are imported lazily at the point of use.
 */
import { toStageSample, type AnimatorSession } from "../session";
import { sampleForStage } from "../sampleForStage";
import type { ImageAssets } from "../imageAssets";
import type { EncodedVideo } from "./encode";
import { fitCamera, unionBounds, unionPoint, type BoundsRect } from "./render/fit";
import {
  frameAt,
  planReel,
  reelSamples,
  resolveSkin,
  validateOptions,
  VideoExportError,
} from "./render/plan";

export type { VideoExportErrorCode, VideoFormat, VideoPreset } from "./render/plan";
export { VideoExportError } from "./render/plan";

/** Editor-only pose snapshot, deliberately separate from wire options. */
export type PreviewPose = {
  readonly clip: string;
  readonly mirrored: boolean;
  readonly sample: (skin: string, time_s: number) => ReturnType<AnimatorSession["sample"]>;
};

export type VideoOptions = {
  /** Clip id, or `null` for every clip as one reel in document order. */
  clip: string | null;
  /** Skin id, or `null` for the document default. */
  skin: string | null;
  format: "mp4" | "webm" | "gif" | "webp" | "png";
  preset: "compact" | "standard" | "high";
  /** `#RRGGBB` fill, or `transparent` (webm, gif, webp and png only). */
  background: string;
  /** Whole passes over each clip, 1..10. */
  repeats: number;
  /** Optional hard cap on the produced file, at most 64 MiB. */
  maxBytes?: number;
  /** Editor-only ZIP entry stem for a PNG sequence; never a wire option. */
  stem?: string;
};

/** Share of the reported progress spent measuring frames before encoding. */
const MEASURE_SHARE = 0.15;
/** Yield to the event loop this often while measuring, to stay interruptible. */
const MEASURE_YIELD = 64;

function abortError(): Error {
  return new DOMException("Video export aborted", "AbortError");
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

/**
 * Export the current document revision as one video file.
 *
 * `progress` receives monotonic fractions in `[0, 1]`; `signal` aborts at the
 * next frame boundary. Rejects with `VideoExportError` for an unusable request,
 * a missing texture, a stale revision or an impossible file size, and with the
 * encoder's own `VideoEncodeError` when the browser cannot encode the request.
 */
export async function exportVideo(
  session: AnimatorSession,
  images: ImageAssets,
  options: VideoOptions,
  signal: AbortSignal,
  progress: (fraction: number) => void,
  previewPose?: PreviewPose,
): Promise<EncodedVideo> {
  const settings = validateOptions(options);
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
  const { format, size, fps, transparent, background, maxBytes } = settings;
  const reel = planReel(document, options.clip, fps, settings.repeats);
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

  const { openStage } = await import("./render/stage");
  const stage = await openStage(size, images);
  let failure: unknown = null;

  try {
    // One fixed camera for the whole reel, fitted over the visible artwork and
    // joint origins of every distinct sample.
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
    const fit = fitCamera(union, size);
    stage.setCamera({ x: 0, y: 0, zoom: fit.zoom, center: fit.center });

    const draw = (canvas: HTMLCanvasElement, index: number) => {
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
          `No reel frame for output index ${index}`,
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
      const context = canvas.getContext("2d");
      if (!context) {
        failure ??= new VideoExportError("render_failed", "Canvas 2D is unavailable");
        throw failure;
      }
      context.clearRect(0, 0, size, size);
      if (!transparent) {
        context.fillStyle = background;
        context.fillRect(0, 0, size, size);
      }
      // Reflect the fitted frame once about its centre, just like Preview.
      // The unreflected camera union thus needs no second transform.
      context.save();
      if (mirrored) context.transform(-1, 0, 0, 1, size, 0);
      context.drawImage(stage.canvas, 0, 0, size, size);
      context.restore();
    };

    // One encoder stack is imported only when an export actually needs it.
    const progress = (fraction: number) =>
      report(MEASURE_SHARE + (1 - MEASURE_SHARE) * fraction);
    let blob: EncodedVideo;
    if (format === "png") {
      const { encodePngSequence } = await import("./codec/png");
      blob = await encodePngSequence({
        size,
        fps,
        frameCount: reel.frameCount,
        transparent,
        stem: options.stem,
        signal,
        progress,
        draw,
      });
    } else {
      const { encodeVideo } = await import("./encode");
      blob = await encodeVideo({
        format,
        size,
        fps,
        frameCount: reel.frameCount,
        transparent,
        maxBytes,
        signal,
        progress,
        // The encoder hands us its own canvas: the whole frame is repainted
        // here through Canvas 2D, so nothing from a previous frame survives.
        draw,
      });
    }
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
