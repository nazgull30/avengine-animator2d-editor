// Independent video export: the clean capture path feeds the existing encoders.
//
// This entry point is deliberately separate from `../exportVideo`. The PixiJS
// adapter stays the editor default and keeps its preview-pose seam; this path
// renders every frame on the shared Rust offscreen renderer through
// `openCapture`, so it needs an explicit camera and never reads the stage,
// the editor camera or a presented canvas. A caller that cannot open the
// capture path falls back to `exportVideo` unchanged.

import type { CaptureSource } from "../../capture/frame";
import type { CaptureVideoBackground } from "./source";
import type { CaptureCamera } from "../../capture/request";
import { throwIfAborted } from "../codec/errors";
import type { EncodedVideo } from "../encode";
import { encodeVideo } from "../encode";
import type { VideoOptions } from "../exportVideo";
import {
  planReel,
  resolveSkin,
  validateOptions,
  VideoExportError,
  type ReelDocument,
} from "../render/plan";
import { openCaptureVideoFrames } from "./source";

/**
 * Export the document at `source` through the clean capture path.
 *
 * `document` is the same structural subset `exportVideo` plans a reel from; it
 * must describe the document text in `source`. `camera` is explicit because the
 * shared offscreen API exposes counts, not artwork bounds, so the caller
 * measures the fit. PNG sequences and sprite sheets stay on their own paths.
 */
export async function exportCaptureVideo(
  source: CaptureSource,
  document: ReelDocument,
  options: VideoOptions,
  camera: CaptureCamera,
  signal: AbortSignal,
  progress: (fraction: number) => void,
  module?: unknown,
): Promise<EncodedVideo> {
  const settings = validateOptions(options);
  if (settings.format === "png") {
    throw new VideoExportError(
      "invalid_input",
      "The independent capture path exports video only; PNG uses its own path",
    );
  }
  if (!signal || typeof signal.aborted !== "boolean") {
    throw new VideoExportError("invalid_input", "signal must be an AbortSignal");
  }
  if (typeof progress !== "function") {
    throw new VideoExportError("invalid_input", "progress must be a function");
  }
  throwIfAborted(signal);
  const skin = resolveSkin(document, options.skin);
  const reel = planReel(document, options.clip, settings.fps, settings.repeats);
  const frames = await openCaptureVideoFrames(source, {
    size: settings.size,
    reel,
    skin,
    camera,
    background: settings.background as CaptureVideoBackground,
    signal,
    module,
  });
  try {
    return await encodeVideo({
      format: settings.format,
      size: settings.size,
      fps: settings.fps,
      frameCount: reel.frameCount,
      transparent: settings.transparent,
      maxBytes: settings.maxBytes,
      signal,
      progress,
      draw: frames.draw,
    });
  } finally {
    frames.close();
  }
}
