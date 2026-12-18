import { encodeGif, type GifTimeline } from "./codec/gif";
import { encodeMp4 } from "./codec/mp4";
import { encodeWebm } from "./codec/webm";
import { encodeWebp, type WebpTimeline } from "./codec/webp";
import { throwIfAborted, VideoEncodeError } from "./codec/errors";
import type { CodecRequest } from "./codec/types";

export { VideoEncodeError } from "./codec/errors";
export type { VideoEncodeErrorCode } from "./codec/errors";

export type PngTimeline = { frames: number; names: readonly string[] };

export type EncodedVideo = Blob & { gif?: GifTimeline; webp?: WebpTimeline; png?: PngTimeline };
export type VideoFormat = "mp4" | "webm" | "gif" | "webp";

export interface EncodeVideoRequest {
  format: VideoFormat;
  /** Square output edge in pixels (width and height). */
  size: number;
  fps: number;
  frameCount: number;
  /** WebM, GIF and WebP keep transparency; MP4 is rejected as opaque-only. */
  transparent: boolean;
  /** Hard cap on the produced file size in bytes. */
  maxBytes?: number;
  /** Repaints the whole canvas for each frame; a clean capture source awaits its readback. */
  draw: (canvas: HTMLCanvasElement, index: number) => void | Promise<void>;
  signal: AbortSignal;
  progress: (fraction: number) => void;
}

const FORMATS: readonly VideoFormat[] = ["mp4", "webm", "gif", "webp"];
const MIME: Record<VideoFormat, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
  gif: "image/gif",
  webp: "image/webp",
};

const MIN_SIZE = 32;
const MAX_SIZE = 2160;
const MAX_FPS = 120;
const MAX_FRAMES = 36_000;
const MIN_BITRATE = 60_000;
const MAX_BITRATE = 20_000_000;

/** GIF palette ladder and the shared retry order: best setting first. */
const GIF_COLORS = [256, 128, 64, 32];
/** WebP quality ladder, best fidelity first, smallest output last. */
const WEBP_QUALITIES = [0.9, 0.7, 0.5, 0.3];
const BITRATE_FACTORS = [1, 0.6, 0.36, 0.22];

function invalid(message: string): never {
  throw new VideoEncodeError("invalid_input", message);
}

function validate(request: EncodeVideoRequest): CodecRequest {
  if (!request || typeof request !== "object") invalid("request must be an object");
  if (!FORMATS.includes(request.format)) {
    invalid(`format must be one of ${FORMATS.join(", ")}`);
  }
  if (!Number.isInteger(request.size) || request.size < MIN_SIZE || request.size > MAX_SIZE) {
    invalid(`size must be an integer from ${MIN_SIZE} to ${MAX_SIZE}`);
  }
  if (request.size % 2 !== 0) invalid("size must be even for 4:2:0 video codecs");
  if (!Number.isInteger(request.fps) || request.fps < 1 || request.fps > MAX_FPS) {
    invalid(`fps must be an integer from 1 to ${MAX_FPS}`);
  }
  if (
    !Number.isInteger(request.frameCount) ||
    request.frameCount < 1 ||
    request.frameCount > MAX_FRAMES
  ) {
    invalid(`frameCount must be an integer from 1 to ${MAX_FRAMES}`);
  }
  if (typeof request.transparent !== "boolean") invalid("transparent must be a boolean");
  if (request.transparent && request.format === "mp4") {
    throw new VideoEncodeError(
      "transparent_unsupported",
      "MP4 output is opaque; request webm, gif or webp for transparency",
    );
  }
  if (typeof request.draw !== "function") invalid("draw must be a function");
  if (typeof request.progress !== "function") invalid("progress must be a function");
  if (!request.signal || typeof request.signal.aborted !== "boolean") {
    invalid("signal must be an AbortSignal");
  }
  if (request.maxBytes !== undefined) {
    if (!Number.isInteger(request.maxBytes) || request.maxBytes < 1) {
      invalid("maxBytes must be a positive integer");
    }
  }
  return {
    size: request.size,
    fps: request.fps,
    frameCount: request.frameCount,
    transparent: request.transparent,
    draw: request.draw,
    signal: request.signal,
    progress: request.progress,
  };
}

/**
 * Base video bitrate from pixels per second, tightened by `maxBytes` when the
 * caller needs a hard file cap.
 */
function baseBitrate(options: CodecRequest, maxBytes: number | undefined): number {
  const duration = options.frameCount / options.fps;
  let bitrate = Math.round(options.size * options.size * options.fps * 0.09);
  if (maxBytes !== undefined) {
    const budget = Math.floor((maxBytes * 8 * 0.85) / Math.max(duration, 1 / options.fps));
    bitrate = Math.min(bitrate, budget);
  }
  return Math.max(MIN_BITRATE, Math.min(MAX_BITRATE, bitrate));
}

function planAttempts(
  format: VideoFormat,
  options: CodecRequest,
  maxBytes: number | undefined,
): number[] {
  if (format === "gif") {
    const colors = options.transparent ? 255 : 256;
    const ladder = [colors, ...GIF_COLORS.filter((entry) => entry < colors)];
    return maxBytes === undefined ? [ladder[0]] : ladder;
  }
  if (format === "webp") {
    return maxBytes === undefined ? [WEBP_QUALITIES[0]] : [...WEBP_QUALITIES];
  }
  const base = baseBitrate(options, maxBytes);
  if (maxBytes === undefined) return [base];
  return BITRATE_FACTORS.map((factor) =>
    Math.max(MIN_BITRATE, Math.round(base * factor)),
  );
}

/**
 * Encode `frameCount` synthetic or animated frames into a single video file,
 * entirely in the browser. No audio, no upload and no external service.
 */
export async function encodeVideo(request: EncodeVideoRequest): Promise<EncodedVideo> {
  const options = validate(request);
  const { format, maxBytes } = request;
  throwIfAborted(options.signal);

  const attempts = planAttempts(format, options, maxBytes);
  const total = attempts.length;
  let reported = 0;
  let produced = 0;

  for (let attempt = 0; attempt < total; attempt += 1) {
    throwIfAborted(options.signal);
    const scaled: CodecRequest = {
      ...options,
      progress: (fraction: number) => {
        const value = Math.min(1, Math.max(0, (attempt + fraction) / total));
        if (value <= reported) return;
        reported = value;
        options.progress(value);
      },
    };

    let blob: EncodedVideo;
    const setting = attempts[attempt];
    if (format === "gif") {
      blob = await encodeGif(scaled, setting);
    } else if (format === "webp") {
      blob = await encodeWebp({ ...scaled, quality: setting });
    } else if (format === "webm") {
      blob = await encodeWebm(scaled, setting);
    } else {
      blob = await encodeMp4(scaled, setting);
    }
    produced = blob.size;

    if (maxBytes === undefined || blob.size <= maxBytes) {
      if (reported < 1) options.progress(1);
      // Preserve the winning GIF and WebP attempt's timeline, not a rejected retry's.
      if (format === "gif" || format === "webp") return blob;
      return new Blob([blob], { type: MIME[format] });
    }
  }

  throw new VideoEncodeError(
    "size_limit_exceeded",
    `Cannot fit ${format} in ${maxBytes} bytes; the smallest attempt produced ${produced} bytes`,
  );
}
