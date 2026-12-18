// Shared video export selection: one decision for the dialog and the bridge.
//
// The editor, the agent CLI and the MCP bridge all ask for the same output, so
// they must not each choose a renderer. This seam keeps the production request
// and result shapes: it returns the encoder's `EncodedVideo` either way.
//
// The clean capture path is used only when it can honour the whole request:
// video (not a PNG sequence), one explicit clip (the probe fits one artwork),
// and no matching preview pose (a capture reads RON, so a posed or mixed
// preview stays on the PixiJS path). A missing package, browser or adapter
// falls back to `exportVideo`, which keeps the preview pose and the stage-fitted
// camera; a cancellation is never retried.

import type { ImageAssets } from "../../imageAssets";
import type { AnimatorSession } from "../../session";
import { editorCaptureSource } from "../../capture/editor";
import { webgpuSupported } from "../../renderer/gpuPackage";
import type { EncodedVideo } from "../encode";
import type { PreviewPose, VideoOptions } from "../exportVideo";

/** Inputs shared by the editor dialog and the bridge video job. */
export type SelectedVideoExport = {
  readonly session: AnimatorSession;
  readonly images: ImageAssets;
  readonly options: VideoOptions;
  readonly signal: AbortSignal;
  readonly progress: (fraction: number) => void;
  /** Editor preview pose; only a pose for the exported clip changes the route. */
  readonly previewPose?: PreviewPose;
};

/** True when an abort, not a capture failure, ended the attempt. */
function aborted(error: unknown, signal: AbortSignal): boolean {
  return (
    signal.aborted ||
    (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))
  );
}

/**
 * Export one requested video through the best available renderer.
 *
 * The PixiJS adapter stays the fallback and the only route for a matching
 * preview pose, an all-clips reel and PNG sequences. Any capture failure before
 * or during encoding is retried on that adapter, so a request the browser could
 * still produce never fails because of the optional renderer.
 */
export async function exportSelectedVideo(
  request: SelectedVideoExport,
): Promise<EncodedVideo> {
  const { session, images, options, signal, progress } = request;
  const preview =
    request.previewPose && request.previewPose.clip === options.clip
      ? request.previewPose
      : undefined;
  const captureReady =
    options.format !== "png" &&
    options.clip !== null &&
    preview === undefined &&
    webgpuSupported();

  if (captureReady) {
    const source = editorCaptureSource({
      session,
      images,
      clip: options.clip,
      skin: options.skin ?? "",
    });
    if (source) {
      try {
        const { exportCaptureVideo } = await import("./export");
        const snapshot = session.snapshot();
        return await exportCaptureVideo(
          source,
          snapshot.document,
          options,
          undefined,
          signal,
          progress,
        );
      } catch (error) {
        if (aborted(error, signal)) throw error;
        // Keep the request: the PixiJS adapter produces the same file shape.
      }
    }
  }

  const { exportVideo } = await import("../exportVideo");
  return exportVideo(session, images, options, signal, progress, preview);
}
