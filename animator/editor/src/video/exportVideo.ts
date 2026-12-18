/**
 * Video export adapter: one document revision rendered by the shared Rust
 * capture path and handed to the browser encoder.
 *
 * Every frame comes from the same `openCapture` session the PNG archive and the
 * sprite sheet already use: the document is loaded once, its textures are
 * uploaded once, and the shared sampler renders the requested clip, skin and
 * playhead with one fitted camera. Nothing here opens an offscreen Pixi stage or
 * reads the editor stage, canvas, camera or selection, so the same request
 * renders the same file in a later run.
 *
 * The pure parts (options, reel plan, framing) live in `./render/plan` and
 * `./render/fit`; the capture session and the encoder are imported lazily at the
 * point of use.
 *
 * An editor Preview pose is not part of the document: a mix layer stack, a
 * crossfade, the angle modifier and mirroring are preview-only state. A caller
 * that owns that pose passes its capture plan, so the posed preview exports
 * through the same session and the same encoder as the committed document;
 * without a plan the export renders the document text itself.
 */
import type { ImageAssets } from "../imageAssets";
import type { AnimatorSession } from "../session";
import type { EncodedVideo } from "./encode";
import { planReel, resolveSkin, validateOptions, VideoExportError } from "./render/plan";

export type { VideoExportErrorCode, VideoFormat, VideoPreset } from "./render/plan";
export { VideoExportError } from "./render/plan";

/**
 * Editor-only pose snapshot of the live Preview surface.
 *
 * `sample` is the pose the live stage draws, while `plan` names the same pose
 * as the capture plan JSON the shared Rust renderer installs: a mix layer
 * stack, a crossfade, one clean clip or the angle modifier. `plan` is optional
 * because a caller that only samples the session has no capture plan to name,
 * and then no export of the posed preview is offered.
 *
 * The dialog and the bridge share this one shape.
 */
export type PreviewPose = {
  readonly clip: string;
  readonly mirrored: boolean;
  readonly plan?: (skin: string) => string;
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
 * a stale revision or an impossible file size, and with the encoder's own
 * `VideoEncodeError` when the browser cannot encode the request.
 */
export async function exportVideo(
  session: AnimatorSession,
  images: ImageAssets,
  options: VideoOptions,
  signal: AbortSignal,
  progress: (fraction: number) => void,
  preview?: PreviewPose,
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
  // The posed preview, when the caller owns one for this exact export.
  const posed = preview?.plan ? { plan: preview.plan(skin), mirrored: preview.mirrored } : undefined;

  // Entry names, one-based padding and the stored archive come from the shared
  // PNG worker, which captures its own reel through the same path.
  if (settings.format === "png") {
    const { exportCapturePngZip } = await import("../capture/export");
    return exportCapturePngZip(session, images, options, signal, progress, posed ? { preview: posed } : {});
  }

  const { format, size, fps, transparent, background, maxBytes } = settings;
  const reel = planReel(document, options.clip, fps, settings.repeats);
  const { editorCaptureSource } = await import("../capture/editor");
  const source = editorCaptureSource({ session, images, clip: options.clip, skin });
  if (!source) {
    throw new VideoExportError(
      "stale_session",
      "The session cannot export its document",
    );
  }

  // One capture session for the whole reel: one adapter, one document load and
  // one texture upload, with a camera fitted over every clip the reel contains.
  const { openCaptureVideoFrames } = await import("./capture/source");
  const frames = await openCaptureVideoFrames(source, {
    size,
    reel,
    skin,
    background: transparent ? "transparent" : (background as `#${string}`),
    signal,
    ...(posed ? { plan: posed.plan, mirrored: posed.mirrored } : {}),
  });
  let failure: unknown = null;

  const draw = async (canvas: HTMLCanvasElement, index: number): Promise<void> => {
    if (session.revision !== revision) {
      failure ??= new VideoExportError(
        "stale_session",
        "The document changed during the export",
      );
      throw failure;
    }
    try {
      await frames.draw(canvas, index);
    } catch (error) {
      failure ??= error;
      throw failure;
    }
  };

  try {
    const { encodeVideo } = await import("./encode");
    const blob = await encodeVideo({
      format,
      size,
      fps,
      frameCount: reel.frameCount,
      transparent,
      maxBytes,
      signal,
      progress,
      // The encoder hands us its own canvas: the whole frame is repainted by
      // the capture, so nothing from a previous frame survives.
      draw,
    });
    if (failure) throw failure;
    return blob;
  } catch (error) {
    // The encoder wraps draw() failures; keep the adapter's own error code.
    if (failure) throw failure;
    throw error;
  } finally {
    frames.close();
  }
}
