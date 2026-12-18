// One video file through the shared capture path and the existing encoders.
//
// This is the route `../exportVideo.ts` and the selector hand their video
// requests to. Every frame is rendered on the shared Rust offscreen renderer
// through `openCapture`, so nothing reads the stage, the editor camera or a
// presented canvas.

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
import type { PreviewCapture } from "./preview";

/**
 * Export the document at `source` through the clean capture path.
 *
 * `document` is the same structural subset `exportVideo` plans a reel from; it
 * must describe the document text in `source`. An omitted `camera` is fitted
 * from the capture itself to the reel's own artwork, so no stage measurement
 * or editor camera is read. PNG sequences and sprite sheets stay on their own
 * paths.
 *
 * An explicit `preview` installs the posed Preview plan (a mix layer stack, a
 * crossfade or the angle modifier) and reflects the frame once when the
 * Preview surface is mirrored, instead of rendering the committed document.
 */
export async function exportCaptureVideo(
  source: CaptureSource,
  document: ReelDocument,
  options: VideoOptions,
  camera: CaptureCamera | undefined,
  signal: AbortSignal,
  progress: (fraction: number) => void,
  module?: unknown,
  preview?: PreviewCapture,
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
    ...(preview ? { plan: preview.plan, mirrored: preview.mirrored } : {}),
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
