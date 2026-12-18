// PNG encoding for one captured frame, a sequence of frames or a sheet.
//
// Encoding happens in an `OffscreenCanvas` (with a detached DOM canvas as the
// fallback), never on the editor's stage canvas: a capture must not depend on a
// presented canvas or on a snapshot of one, which is what made earlier canvas
// captures lag a seek. The result is bare base64 without a data-url prefix, the
// same shape the MCP bridge and the video worker transfer.
//
// A sequence shares one offscreen session with one device and one texture set,
// exactly like the video worker, and applies the explicit camera and background
// alpha of every requested frame. Entry order follows the requested frames, and
// the names come from the PNG export the video dialog already writes, so a
// capture packages exactly the same archive entries.

import { openCapture, type CaptureFrame, type CaptureSource } from "./frame";
import { fitCaptureCamera } from "./fit";
import {
  CaptureRequestError,
  MAX_CAPTURE_SIDE,
  MIN_CAPTURE_SIDE,
  reelFrames,
  type CaptureCamera,
  type CaptureReelFrame,
  type CaptureReelFramesInput,
} from "./request";
import { pngFrameNames, safeStem } from "../video/codec/names";
import { mirroredCamera } from "../video/capture/preview";

/** One RGBA8 image to encode. */
export type RawImage = {
  readonly width: number;
  readonly height: number;
  /** Top-down RGBA8, `width * height * 4` bytes. */
  readonly rgba: Uint8Array;
};

/** Hard ceiling on one PNG sequence; one frame per offscreen readback. */
export const MAX_SEQUENCE_FRAMES = 4096;

function context(width: number, height: number) {
  if (typeof OffscreenCanvas === "function") {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) throw Error("no 2D context to encode a capture");
    return { canvas, context };
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw Error("no 2D context to encode a capture");
  return { canvas, context };
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let at = 0; at < bytes.length; at += chunk) {
    binary += String.fromCharCode(...bytes.subarray(at, at + chunk));
  }
  return btoa(binary);
}

/** Encode one image as bare base64 PNG bytes. */
export async function encodePngBase64(image: RawImage): Promise<string> {
  const { width, height, rgba } = image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw Error("a capture image needs positive integer dimensions");
  }
  if (rgba.length !== width * height * 4) {
    throw Error(`a ${width}x${height} capture needs ${width * height * 4} bytes`);
  }
  const { canvas, context: ctx } = context(width, height);
  const pixels = ctx.createImageData(width, height);
  pixels.data.set(rgba);
  ctx.putImageData(pixels, 0, 0);
  if (canvas instanceof OffscreenCanvas) {
    const blob = await canvas.convertToBlob({ type: "image/png" });
    return base64(new Uint8Array(await blob.arrayBuffer()));
  }
  const url = canvas.toDataURL("image/png");
  const prefix = "data:image/png;base64,";
  if (!url.startsWith(prefix)) throw Error("a capture did not encode as PNG");
  canvas.width = canvas.height = 0;
  return url.slice(prefix.length);
}

/**
 * A file-system-safe stem shared by every sequence entry.
 *
 * This is the stem the video dialog's PNG export already uses, so a captured
 * archive and a stage archive name their entries identically.
 */
export const sequenceStem = safeStem;

/**
 * Frame entry names, one-based, from the shared PNG export naming.
 *
 * Padding is at least four digits and expands with the real frame count, so a
 * sequence keeps a sortable order whatever stem the caller chose.
 */
export function sequenceFrameNames(stem: string | undefined, frameCount: number): string[] {
  if (!Number.isInteger(frameCount) || frameCount < 1) {
    throw new CaptureRequestError("invalid_request", "frameCount must be a positive integer");
  }
  return pngFrameNames(stem, frameCount);
}

/** One encoded frame as bytes, for a caller that packages the entries. */
export function decodePngBase64(png: string): Uint8Array {
  const binary = atob(png);
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at);
  return bytes;
}

/** Caller request for one PNG sequence over explicit frames. */
export type PngSequenceRequest = CaptureReelFramesInput & {
  readonly width: number;
  readonly height: number;
  readonly skin: string;
  readonly clip?: string | null;
  readonly pose?: string | null;
  /** Explicit camera; omitted measures the frames and fits artwork instead. */
  readonly camera?: CaptureCamera;
  /** Explicit evaluation plan JSON, installed for every entry. */
  readonly plan?: string;
  /** Reflect the finished entries once on X, for a mirrored Preview. */
  readonly mirror_x?: boolean;
  /** Alpha written to the shared clear background, 0..1; defaults to opaque. */
  readonly alpha?: number;
  /** Download stem the entry names derive from. */
  readonly stem?: string;
  readonly signal?: AbortSignal;
  readonly onProgress?: (fraction: number) => void;
};

/** Every resolved input one sequence capture needs before it opens a device. */
export type PngSequencePlan = {
  readonly width: number;
  readonly height: number;
  readonly alpha: number;
  readonly times_s: readonly number[];
  readonly names: readonly string[];
};

/** One encoded sequence entry, in requested timestamp order. */
export type PngSequenceEntry = {
  readonly name: string;
  /** Bare base64 PNG bytes. */
  readonly png: string;
  /** Sampler time used, after loop wrapping. */
  readonly time_s: number;
  /** Pixels the shared pass cleared, before the alpha pass. */
  readonly background: number;
};

/** One whole sequence, rendered through a single offscreen session. */
export type CapturedPngSequence = {
  readonly entries: readonly PngSequenceEntry[];
  readonly names: readonly string[];
  readonly width: number;
  readonly height: number;
  readonly frame_count: number;
  readonly adapter: string;
};

function invalid(message: string): never {
  throw new CaptureRequestError("invalid_request", message);
}

function side(value: unknown, name: string): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < MIN_CAPTURE_SIDE ||
    value > MAX_CAPTURE_SIDE
  ) {
    return invalid(`${name} must be an integer ${MIN_CAPTURE_SIDE}..${MAX_CAPTURE_SIDE}`);
  }
  return value;
}



/**
 * Resolve one sequence request before any device is created.
 *
 * Every entry of one sequence shares a target size, an alpha and a stem; the
 * clip is either named once or per frame. A missing camera means the capture
 * fits the artwork before it encodes anything.
 */
export function planPngSequence(request: PngSequenceRequest): PngSequencePlan {
  if (!request || typeof request !== "object") invalid("a sequence request must be an object");
  const width = side(request.width, "width");
  const height = side(request.height, "height");
  const frames = reelFrames(request, MAX_SEQUENCE_FRAMES);
  const alpha = request.alpha === undefined ? 1 : request.alpha;
  if (typeof alpha !== "number" || !Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
    invalid("alpha must be in 0..1");
  }
  return {
    width,
    height,
    alpha,
    times_s: frames.map((frame) => frame.time_s),
    names: sequenceFrameNames(request.stem, frames.length),
  };
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException("PNG sequence capture aborted", "AbortError");
}

function reportProgress(
  progress: ((fraction: number) => void) | undefined,
  reported: number,
  fraction: number,
): number {
  const value = Math.min(1, Math.max(0, fraction));
  if (progress && value > reported) progress(value);
  return Math.max(reported, value);
}

/**
 * Capture every timestamp into its own PNG through one offscreen session.
 *
 * One device, one document load and one texture upload cover the whole sequence,
 * so a repeated export pays no second upload and decodes byte-for-byte the same
 * images. `signal` aborts at the next frame boundary and always releases the
 * session.
 */
export async function capturePngSequence(
  source: CaptureSource,
  request: PngSequenceRequest,
  options: { module?: unknown } = {},
): Promise<CapturedPngSequence> {
  const plan = planPngSequence(request);
  const frames: readonly CaptureReelFrame[] = reelFrames(request, MAX_SEQUENCE_FRAMES);
  throwIfAborted(request.signal);
  const session = await openCapture(source, {
    width: plan.width,
    height: plan.height,
    module: options.module,
  });
  try {
    const fitted =
      request.camera ??
      (await fitCaptureCamera(session, {
        width: plan.width,
        height: plan.height,
        skin: request.skin,
        pose: request.pose ?? null,
        frames,
        ...(request.plan ? { plan: request.plan } : {}),
      }));
    const camera = request.mirror_x ? mirroredCamera(fitted, plan.width) : fitted;
    const entries: PngSequenceEntry[] = [];
    let reported = 0;
    for (let index = 0; index < frames.length; index += 1) {
      throwIfAborted(request.signal);
      const reelFrame = frames[index];
      const name = plan.names[index];
      if (reelFrame === undefined || name === undefined) {
        throw new CaptureRequestError("invalid_request", `no sequence entry for index ${index}`);
      }
      const frame: CaptureFrame = await session.frame({
        width: plan.width,
        height: plan.height,
        clip: reelFrame.clip,
        skin: request.skin,
        pose: request.pose ?? null,
        time_s: reelFrame.time_s,
        camera,
        ...(request.plan ? { plan: request.plan } : {}),
        alpha: plan.alpha,
      });
      const png = await encodePngBase64(frame);
      entries.push({ name, png, time_s: frame.time_s, background: frame.background });
      reported = reportProgress(request.onProgress, reported, (index + 1) / frames.length);
    }
    throwIfAborted(request.signal);
    return {
      entries,
      names: plan.names,
      width: plan.width,
      height: plan.height,
      frame_count: entries.length,
      adapter: session.adapter,
    };
  } finally {
    session.close();
  }
}
