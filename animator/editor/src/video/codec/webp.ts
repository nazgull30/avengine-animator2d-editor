// Animated WebP encoder: every frame is a still WebP made by the browser's own
// Canvas 2D encoder (`canvas.toBlob("image/webp", quality)`) and the frames are
// muxed into one RIFF container with `VP8X`, `ANIM` and one `ANMF` chunk per
// frame. No third-party WebP encoder runs here and no pixel is resampled: the
// caller's `draw` callback repaints the whole canvas for each reel frame, so
// dimensions, frame boundaries and transparency match the shared reel plan.
//
// Frame timing is written in milliseconds with a running round, so the summed
// duration matches `frameCount / fps` instead of accumulating per-frame error.
// Every frame covers the whole canvas with blending and disposal disabled, so a
// viewer never composites one frame onto the previous one; the file is exactly
// the drawn frames in order.
import { throwIfAborted, VideoEncodeError } from "./errors";
import type { CodecRequest } from "./types";

const MIN_SIZE = 32;
const MAX_SIZE = 2160;
const MAX_FPS = 120;
const MAX_FRAMES = 36_000;
const MAX_DURATION_MS = 0xffffff;

const RIFF = [0x52, 0x49, 0x46, 0x46]; // "RIFF"
const WEBP = [0x57, 0x45, 0x42, 0x50]; // "WEBP"
const ANIMATION_FLAG = 0x02;
const ALPHA_FLAG = 0x10;
/** Still-image chunks that carry a WebP bitstream (`ALPH` precedes a lossy one). */
const BITSTREAM_CHUNKS = new Set(["ALPH", "VP8 ", "VP8L"]);

export type WebpTimeline = {
  /** Square output edge in pixels. */
  size: number;
  /** Frames written to the container. */
  frames: number;
  /** Summed per-frame duration in milliseconds. */
  milliseconds: number;
};

export type WebpEncodeRequest = CodecRequest & {
  /** Requested lossy quality in `(0, 1]`; higher keeps more detail. */
  quality: number;
};

function invalid(message: string): never {
  throw new VideoEncodeError("invalid_input", message);
}

function validate(request: WebpEncodeRequest): WebpEncodeRequest {
  if (!request || typeof request !== "object") invalid("request must be an object");
  if (!Number.isInteger(request.size) || request.size < MIN_SIZE || request.size > MAX_SIZE) {
    invalid(`size must be an integer from ${MIN_SIZE} to ${MAX_SIZE}`);
  }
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
  if (typeof request.quality !== "number" || !(request.quality > 0) || request.quality > 1) {
    invalid("quality must be a number in (0, 1]");
  }
  if (typeof request.draw !== "function") invalid("draw must be a function");
  if (typeof request.progress !== "function") invalid("progress must be a function");
  if (!request.signal || typeof request.signal.aborted !== "boolean") {
    invalid("signal must be an AbortSignal");
  }
  return request;
}

function readU16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function readU24(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

function hasSignature(bytes: Uint8Array, signature: readonly number[], offset: number): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((byte, position) => bytes[offset + position] === byte);
}

/** Canvas size declared by a still WebP's own bitstream. */
function stillDimensions(chunks: readonly StillChunk[], vp8x: StillChunk | null) {
  if (vp8x) {
    return {
      width: readU24(vp8x.payload, 4) + 1,
      height: readU24(vp8x.payload, 7) + 1,
    };
  }
  for (const chunk of chunks) {
    if (chunk.fourCC === "VP8L") {
      const bits = readU32(chunk.payload, 1);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >>> 14) & 0x3fff) + 1,
      };
    }
    if (chunk.fourCC === "VP8 ") {
      // Three bytes of frame tag, the 0x9d 0x01 0x2a start code, then 14-bit
      // width and height fields.
      if (
        chunk.payload.length > 9 &&
        chunk.payload[3] === 0x9d &&
        chunk.payload[4] === 0x01 &&
        chunk.payload[5] === 0x2a
      ) {
        return {
          width: readU16(chunk.payload, 6) & 0x3fff,
          height: readU16(chunk.payload, 8) & 0x3fff,
        };
      }
    }
  }
  return { width: 0, height: 0 };
}

type StillChunk = { fourCC: string; payload: Uint8Array };

/**
 * Split one still WebP into the chunks an `ANMF` frame may carry. Chromium
 * writes either a simple `VP8 `/`VP8L` file or an extended `VP8X` file with an
 * optional `ALPH` mask, so both shapes are accepted.
 */
function readStillWebp(bytes: Uint8Array): {
  bitstream: StillChunk[];
  vp8x: StillChunk | null;
  width: number;
  height: number;
} {
  if (!hasSignature(bytes, RIFF, 0) || !hasSignature(bytes, WEBP, 8)) {
    throw new VideoEncodeError(
      "encoder_failed",
      "Canvas did not encode a WebP frame (the browser may not support image/webp)",
    );
  }
  const declared = readU32(bytes, 4) + 8;
  if (declared > bytes.length + 1) {
    throw new VideoEncodeError("encoder_failed", "Canvas wrote a truncated WebP frame");
  }
  const bitstream: StillChunk[] = [];
  let vp8x: StillChunk | null = null;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const fourCC = String.fromCharCode(...bytes.subarray(offset, offset + 4));
    const size = readU32(bytes, offset + 4);
    const start = offset + 8;
    const end = start + size;
    if (end > bytes.length) {
      throw new VideoEncodeError("encoder_failed", `WebP frame chunk ${fourCC} is truncated`);
    }
    const payload = bytes.subarray(start, end);
    if (fourCC === "VP8X") vp8x = { fourCC, payload };
    else if (BITSTREAM_CHUNKS.has(fourCC)) bitstream.push({ fourCC, payload });
    offset = end + (size & 1);
  }
  if (bitstream.length === 0) {
    throw new VideoEncodeError("encoder_failed", "Canvas wrote a WebP frame without a bitstream");
  }
  return { bitstream, vp8x, ...stillDimensions(bitstream, vp8x) };
}

function chunk(fourCC: string, payload: Uint8Array): Uint8Array {
  const padded = payload.length + (payload.length & 1);
  const out = new Uint8Array(8 + padded);
  for (let index = 0; index < 4; index += 1) out[index] = fourCC.charCodeAt(index);
  writeU32(out, 4, payload.length);
  out.set(payload, 8);
  return out;
}

function writeU32(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
  target[offset + 2] = (value >>> 16) & 0xff;
  target[offset + 3] = (value >>> 24) & 0xff;
}

function writeU24(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
  target[offset + 2] = (value >>> 16) & 0xff;
}

/** One `ANMF` payload: the 16-byte frame header plus the frame's bitstream. */
function animationFrame(
  size: number,
  durationMs: number,
  bitstream: readonly StillChunk[],
): Uint8Array {
  const payloads = bitstream.map((entry) => chunk(entry.fourCC, entry.payload));
  const payloadLength = payloads.reduce((sum, entry) => sum + entry.length, 0);
  const frame = new Uint8Array(16 + payloadLength);
  // Frame X and Y stay zero: every frame covers the whole canvas.
  writeU24(frame, 6, size - 1);
  writeU24(frame, 9, size - 1);
  writeU24(frame, 12, durationMs);
  // No blending and no disposal: a full-canvas frame replaces the previous one.
  frame[15] = 0;
  let offset = 16;
  for (const entry of payloads) {
    frame.set(entry, offset);
    offset += entry.length;
  }
  return frame;
}

/** Per-frame duration in ms whose running round keeps the total exact. */
function frameDurations(frameCount: number, fps: number): number[] {
  const durations: number[] = [];
  for (let index = 0; index < frameCount; index += 1) {
    const started = Math.round((index * 1000) / fps);
    const ended = Math.round(((index + 1) * 1000) / fps);
    const duration = ended - started;
    if (duration < 1 || duration > MAX_DURATION_MS) {
      invalid(`a ${fps} fps frame needs 1..${MAX_DURATION_MS} ms, got ${duration}`);
    }
    durations.push(duration);
  }
  return durations;
}

function encodeStill(canvas: HTMLCanvasElement, quality: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new VideoEncodeError("encoder_failed", "Canvas could not encode a WebP frame"));
          return;
        }
        blob.arrayBuffer().then(
          (buffer) => resolve(new Uint8Array(buffer)),
          reject,
        );
      },
      "image/webp",
      quality,
    );
  });
}

/**
 * Encode the whole reel as one animated WebP. `quality` is the retry-ladder
 * setting from `encode.ts`: the first rung keeps the most detail, lower rungs
 * trade it for a smaller file without changing frames or timing.
 */
export async function encodeWebp(
  request: WebpEncodeRequest,
): Promise<Blob & { webp: WebpTimeline }> {
  const options = validate(request);
  const { size, fps, frameCount, quality, signal, progress } = options;
  const durations = frameDurations(frameCount, fps);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const frames: Uint8Array[] = [];
  let elapsedMs = 0;
  let reported = 0;

  const report = (value: number): void => {
    const fraction = Math.min(1, Math.max(0, value));
    if (fraction <= reported) return;
    reported = fraction;
    progress(fraction);
  };

  throwIfAborted(signal);
  for (let index = 0; index < frameCount; index += 1) {
    throwIfAborted(signal);
    try {
      await options.draw(canvas, index);
    } catch (error) {
      throw new VideoEncodeError(
        "frame_draw",
        `draw() failed for frame ${index}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const still = readStillWebp(await encodeStill(canvas, quality));
    if (still.width !== size || still.height !== size) {
      throw new VideoEncodeError(
        "encoder_failed",
        `Frame ${index + 1} is ${still.width}×${still.height}, expected ${size}×${size}`,
      );
    }
    frames.push(animationFrame(size, durations[index], still.bitstream));
    elapsedMs += durations[index];
    report((index + 1) / frameCount);
    // Yield so a long WebP export stays cancellable and the tab responsive.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    throwIfAborted(signal);
  }
  throwIfAborted(signal);

  const vp8x = new Uint8Array(10);
  vp8x[0] = ANIMATION_FLAG | (options.transparent ? ALPHA_FLAG : 0);
  writeU24(vp8x, 4, size - 1);
  writeU24(vp8x, 7, size - 1);
  const anim = new Uint8Array(6);
  // Background colour stays fully transparent BGRA; loop count 0 is forever.
  writeU24(anim, 3, 0);
  const parts = [
    chunk("VP8X", vp8x),
    chunk("ANIM", anim),
    ...frames.map((frame) => chunk("ANMF", frame)),
  ];
  const body = parts.reduce((sum, part) => sum + part.length, 0);
  const file = new Uint8Array(12 + body);
  file.set(RIFF, 0);
  writeU32(file, 4, 4 + body);
  file.set(WEBP, 8);
  let offset = 12;
  for (const part of parts) {
    file.set(part, offset);
    offset += part.length;
  }

  if (reported < 1) report(1);
  const blob = new Blob([file as BlobPart], { type: "image/webp" });
  return Object.assign(blob, {
    webp: { size, frames: frameCount, milliseconds: elapsedMs },
  });
}
