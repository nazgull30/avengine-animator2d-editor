// MCP bridge adapters for the clean capture path.
//
// The bridge already owns the transport, the permission prompt and the result
// envelopes; these adapters only turn an already validated bridge request into
// a clean capture and back into the exact product that seam expects — bare
// base64 PNG for `onPreview`, or the `mode: "stage"` screenshot envelope.
//
// A capture deliberately renders no bones, motion path, balance marker or other
// diagnostic overlay, so a request that asks for one is rejected as unsupported
// instead of silently returning a different picture. That keeps the canvas
// snapshot path authoritative for overlay requests until the overlay work lands.

import type { BridgePreviewRequest, BridgeToolResult } from "../bridge/client";
import type { CaptureSource } from "./frame";
import { capturePreviewPng, type PreviewCapture, type PreviewCaptureRequest } from "./preview";
import {
  CaptureRequestError,
  type CaptureCamera,
} from "./request";

/** Largest captured side the bridge protocol accepts, matching screenshots. */
export const MAX_BRIDGE_CAPTURE_SIDE = 1024;

/** PNG base64 budget the bridge protocol allows for one screenshot. */
export const MAX_BRIDGE_CAPTURE_BASE64_CHARS = 6 * 1024 * 1024;

/**
 * Turn one validated `animator_preview` request into a clean capture request.
 *
 * The camera is explicit: the bridge never reads the editor's zoom or pan, so a
 * preview is reproducible from the request alone. Diagnostic overlays and bones
 * belong to the canvas path and are rejected here.
 */
export function bridgePreviewCapture(
  request: BridgePreviewRequest,
  camera: CaptureCamera,
): PreviewCaptureRequest {
  if (request.bones) {
    throw new CaptureRequestError(
      "unsupported",
      "the clean capture path renders no bone overlay",
    );
  }
  if (request.overlays && request.overlays.length > 0) {
    throw new CaptureRequestError(
      "unsupported",
      "the clean capture path renders no diagnostic overlays",
    );
  }
  const width = request.cell_width;
  const height = request.cell_height;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > MAX_BRIDGE_CAPTURE_SIDE ||
    height > MAX_BRIDGE_CAPTURE_SIDE
  ) {
    throw new CaptureRequestError(
      "invalid_request",
      `preview cells must be integers 1..${MAX_BRIDGE_CAPTURE_SIDE}`,
    );
  }
  if (!Array.isArray(request.times_s) || request.times_s.length === 0) {
    throw new CaptureRequestError("invalid_request", "a preview needs at least one timestamp");
  }
  return {
    width,
    height,
    clip: request.clip ?? null,
    skin: request.skin ?? "",
    pose: null,
    times_s: [...request.times_s],
    columns: request.columns,
    camera,
    alpha: 1,
  };
}

/** Capture an `onPreview`-shaped request; the result is bare base64 PNG bytes. */
export async function captureBridgePreview(
  source: CaptureSource,
  request: BridgePreviewRequest,
  camera: CaptureCamera,
  options: { module?: unknown } = {},
): Promise<PreviewCapture> {
  return capturePreviewPng(source, bridgePreviewCapture(request, camera), options);
}

/**
 * Build the `animator_screenshot` success result from a captured PNG.
 *
 * The envelope is the one the bridge validator accepts: `ok`, `revision`,
 * `mode: "stage"`, bounded width and height in the text, and one PNG image
 * item. The pixels come from the capture, not from a presented canvas.
 */
export function bridgeScreenshotResult(
  png: string,
  revision: number,
  width: number,
  height: number,
): BridgeToolResult {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new CaptureRequestError("invalid_request", "a screenshot needs positive dimensions");
  }
  if (width > MAX_BRIDGE_CAPTURE_SIDE || height > MAX_BRIDGE_CAPTURE_SIDE) {
    throw new CaptureRequestError(
      "invalid_request",
      `a screenshot side must be at most ${MAX_BRIDGE_CAPTURE_SIDE}`,
    );
  }
  if (png.length === 0 || png.length > MAX_BRIDGE_CAPTURE_BASE64_CHARS) {
    throw new CaptureRequestError("invalid_request", "a screenshot PNG exceeds the capture limits");
  }
  const text = JSON.stringify({ ok: true, revision, mode: "stage", width, height });
  return {
    isError: false,
    content: [
      { type: "text", text },
      { type: "image", mimeType: "image/png", data: png },
    ],
  };
}

/** Camera that centres a document at unit scale in one cell. */
export function centeredCamera(width: number, height: number): CaptureCamera {
  return { scale: 1, origin_px: [width / 2, height / 2] };
}
