// MCP bridge adapters for the clean capture path.
//
// The bridge already owns the transport, the permission prompt and the result
// envelopes; these adapters only turn an already validated bridge request into
// a clean capture and back into the exact product that seam expects — bare
// base64 PNG for `onPreview`, or the `mode: "stage"` screenshot envelope.
//
// A capture renders no diagnostic overlay by default. A request that asks for
// the bones or the sampled motion guide paints the shared renderer-independent
// descriptions over the readback pixels, so the overlay lands on the same
// artwork pixels without a PixiJS stage; an overlay this path cannot draw stays
// unsupported instead of silently returning a different picture.

import type { BridgePreviewRequest, BridgeToolResult } from "../bridge/client";
import type { CaptureSource } from "./frame";
import { capturePreviewPng, type PreviewCapture, type PreviewCaptureRequest } from "./preview";
import {
  CaptureRequestError,
  normalizeCaptureRequest,
  type CaptureCamera,
} from "./request";
import { encodePngBase64 } from "./png";
import { fitCaptureCamera } from "./fit";
import { HostedCapture, type CaptureHost, type CaptureStats } from "./handler";
import { paintCaptureOverlay, type CaptureOverlay } from "./overlay";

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

/** Explicit frame a screenshot handler captures through the clean path. */
export type ScreenshotCaptureRequest = {
  readonly width: number;
  readonly height: number;
  readonly time_s: number;
  readonly clip?: string | null;
  readonly skin?: string;
  readonly pose?: string | null;
  readonly alpha?: number;
  /**
   * Camera the stage drew with; omitted measures the artwork and fits it.
   * The editor's live screenshot passes its shared `StageView`, so the image
   * keeps zoom, pan, mirror and the pinned setup pose.
   */
  readonly camera?: CaptureCamera;
  /**
   * Overlay camera and descriptions painted over the captured pixels. Omitted
   * leaves the clean capture byte for byte, so a request without overlays never
   * pays for a canvas round trip.
   */
  readonly overlay?: CaptureOverlay;
};

/** Long-lived screenshot capture: one device and an immediate seek per call. */
export type ScreenshotHandler = {
  screenshot(request: ScreenshotCaptureRequest): Promise<BridgeToolResult>;
  readonly stats: CaptureStats;
  close(): void;
};

/**
 * Open a screenshot handler bound to the editor's document.
 *
 * The result is the exact `animator_screenshot` envelope the canvas tool
 * returns, so a caller can switch producers without changing its parser.
 * The wired editor passes its shared stage camera, so the capture matches the
 * presented canvas instead of refitting the artwork, and its overlay camera and
 * descriptions when the request asked for bones or a motion guide.
 */
export function createScreenshotHandler(
  host: CaptureHost,
  options: { module?: unknown } = {},
): ScreenshotHandler {
  const hosted = new HostedCapture(host, options);
  return {
    get stats() {
      return hosted.stats;
    },
    async screenshot(request) {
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
        time_s: request.time_s,
        camera: request.camera ?? centeredCamera(request.width, request.height),
        alpha,
      });
      if (
        normalized.width > MAX_BRIDGE_CAPTURE_SIDE ||
        normalized.height > MAX_BRIDGE_CAPTURE_SIDE
      ) {
        throw new CaptureRequestError(
          "invalid_request",
          `a screenshot side must be at most ${MAX_BRIDGE_CAPTURE_SIDE}`,
        );
      }
      const { session, revision } = await hosted.ensure(normalized.width, normalized.height);
      const camera =
        request.camera ??
        (await fitCaptureCamera(session, {
          width: normalized.width,
          height: normalized.height,
          clip: normalized.clip,
          skin: normalized.skin,
          pose: normalized.pose,
          times_s: [normalized.time_s],
        }));
      const frame = await session.frame({ ...normalized, camera });
      // The overlay is painted from the request's own seek, so its bones sit on
      // the frame the Rust pass rendered rather than the presented stage.
      const image =
        request.overlay === undefined
          ? frame
          : paintCaptureOverlay(frame, request.overlay);
      const png = await encodePngBase64({
        width: image.width,
        height: image.height,
        rgba: image.rgba,
      });
      return bridgeScreenshotResult(png, revision, frame.width, frame.height);
    },
    close() {
      hosted.close();
    },
  };
}
