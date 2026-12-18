// Shared video export selection: one route for the dialog and the bridge.
//
// The editor, the agent CLI and the MCP bridge all ask for the same output, so
// they must not each choose a renderer. This seam keeps the production request
// and result shapes: it returns the encoder's `EncodedVideo` either way.
//
// Every format now renders on the shared Rust capture path: video files through
// `./export`, which captures the reel over one offscreen session, and PNG
// sequences through the shared PNG worker. There is no PixiJS stage to fall back
// to and no renderer to choose between, so a request fails only when the capture
// itself cannot honour it.

import type { ImageAssets } from "../../imageAssets";
import type { AnimatorSession } from "../../session";
import type { EncodedVideo } from "../encode";
import type { PreviewCapture } from "./preview";
import type { VideoOptions } from "../exportVideo";

/** Inputs shared by the editor dialog and the bridge video job. */
export type SelectedVideoExport = {
  readonly session: AnimatorSession;
  readonly images: ImageAssets;
  readonly options: VideoOptions;
  readonly signal: AbortSignal;
  readonly progress: (fraction: number) => void;
  /**
   * Posed Preview plan and mirroring this request renders, or `undefined`
   * for the committed document text.
   */
  readonly preview?: PreviewCapture;
};

/**
 * Export one requested video through the shared capture path.
 *
 * A PNG sequence keeps its archive shape and entry names; every video format
 * shares one reel plan and one fitted camera with the dialog's other exports.
 */
export async function exportSelectedVideo(
  request: SelectedVideoExport,
): Promise<EncodedVideo> {
  const previewOptions = request.preview ? { preview: request.preview } : {};
  const { session, images, options, signal, progress } = request;
  if (options.format === "png") {
    const { exportCapturePngZip } = await import("../../capture/export");
    return exportCapturePngZip(session, images, options, signal, progress, previewOptions);
  }
  const { document } = session.snapshot();
  const { editorCaptureSource } = await import("../../capture/editor");
  const { resolveSkin, VideoExportError } = await import("../render/plan");
  const skin = resolveSkin(document, options.skin);
  const source = editorCaptureSource({ session, images, clip: options.clip, skin });
  if (!source) {
    throw new VideoExportError(
      "stale_session",
      "The session cannot export its document",
    );
  }
  const { exportCaptureVideo } = await import("./export");
  return exportCaptureVideo(source, document, options, undefined, signal, progress, undefined, request.preview);
}
