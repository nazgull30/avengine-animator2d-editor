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
// alpha of every requested timestamp. Entry order follows `times_s`, names
// follow the PNG export already used by the video dialog so a later wiring pass
// can package the same files.

import { openCapture, type CaptureFrame, type CaptureSource } from "./frame";
import {
  CaptureRequestError,
  MAX_CAPTURE_SIDE,
  MIN_CAPTURE_SIDE,
  type CaptureCamera,
} from "./request";

/** One RGBA8 image to encode. */
export type RawImage = {
  readonly width: number;
  readonly height: number;
  /** Top-down RGBA8, `width * height * 4` bytes. */
  readonly rgba: Uint8Array;
};

/** Hard ceiling on one PNG sequence; one frame per offscreen readback. */
export const MAX_SEQUENCE_FRAMES = 4096;

const DEFAULT_STEM = "sequence";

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

/** A file-system-safe stem shared by every sequence entry. */
export function sequenceStem(stem: string | undefined): string {
  const cleaned = (stem ?? DEFAULT_STEM)
    .replace(/[^\p{L}\p{N}_.-]+/gu, "_")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 100);
  return cleaned || DEFAULT_STEM;
}

/**
 * Frame entry names, one-based, matching `video/codec/png.ts`.
 *
 * Padding is at least four digits and expands with the real frame count, so a
 * sequence keeps a sortable order whatever stem the caller chose.
 */
export function sequenceFrameNames(stem: string | undefined, frameCount: number): string[] {
  if (!Number.isInteger(frameCount) || frameCount < 1) {
    throw new CaptureRequestError("invalid_request", "frameCount must be a positive integer");
  }
  const base = sequenceStem(stem);
  const width = Math.max(4, String(frameCount).length);
  return Array.from(
    { length: frameCount },
    (_, index) => `${base}_${String(index + 1).padStart(width, "0")}.png`,
  );
}

/** Caller request for one PNG sequence over explicit timestamps. */
export type PngSequenceRequest = {
  readonly width: number;
  readonly height: number;
  readonly skin: string;
  readonly clip?: string | null;
  readonly pose?: string | null;
  readonly camera: CaptureCamera;
  /** Alpha written to the shared clear background, 0..1; defaults to opaque. */
  readonly alpha?: number;
  /** Timestamps to capture, in the order the entries appear. */
  readonly times_s: readonly number[];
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

function timestamp(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return invalid(`${name} must be a non-negative finite number`);
  }
  return value;
}

/**
 * Resolve one sequence request before any device is created.
 *
 * The camera and alpha are the caller's, never the editor's; a sequence at one
 * size cannot mix target sizes, so every entry shares them.
 */
export function planPngSequence(request: PngSequenceRequest): PngSequencePlan {
  if (!request || typeof request !== "object") invalid("a sequence request must be an object");
  const width = side(request.width, "width");
  const height = side(request.height, "height");
  const times = request.times_s;
  if (!Array.isArray(times) || times.length === 0) {
    invalid("a sequence needs at least one timestamp");
  }
  if (times.length > MAX_SEQUENCE_FRAMES) {
    invalid(`a sequence holds at most ${MAX_SEQUENCE_FRAMES} frames`);
  }
  const alpha = request.alpha === undefined ? 1 : request.alpha;
  if (typeof alpha !== "number" || !Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
    invalid("alpha must be in 0..1");
  }
  return {
    width,
    height,
    alpha,
    times_s: times.map((value, index) => timestamp(value, `times_s[${index}]`)),
    names: sequenceFrameNames(request.stem, times.length),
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
  throwIfAborted(request.signal);
  const session = await openCapture(source, {
    width: plan.width,
    height: plan.height,
    module: options.module,
  });
  try {
    const entries: PngSequenceEntry[] = [];
    let reported = 0;
    for (let index = 0; index < plan.times_s.length; index += 1) {
      throwIfAborted(request.signal);
      const time_s = plan.times_s[index];
      const name = plan.names[index];
      if (time_s === undefined || name === undefined) {
        throw new CaptureRequestError("invalid_request", `no sequence entry for index ${index}`);
      }
      const frame: CaptureFrame = await session.frame({
        width: plan.width,
        height: plan.height,
        clip: request.clip ?? null,
        skin: request.skin,
        pose: request.pose ?? null,
        time_s,
        camera: request.camera,
        alpha: plan.alpha,
      });
      const png = await encodePngBase64(frame);
      entries.push({ name, png, time_s: frame.time_s, background: frame.background });
      reported = reportProgress(request.onProgress, reported, (index + 1) / plan.times_s.length);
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
