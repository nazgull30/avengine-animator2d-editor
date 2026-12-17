// Lossless PNG sequence encoder: one ZIP archive of RGBA frames, one file per
// reel frame. The caller's `draw` callback paints each frame exactly as the
// video path does, so dimensions, FPS, frame boundaries and transparency stay
// identical to the shared reel plan. No scaling, no frame skipping and no
// second camera fit happen here.
//
// The archive reuses the portable project ZIP writer so entry names, CRC32 and
// container bounds have one implementation. PNG payloads are already
// compressed, so they are stored instead of deflated again.
import { buildZip } from "../../portable/zip";
import { MAX_OUTPUT_FRAMES } from "../render/plan";
import type { EncodedVideo } from "../encode";
import { throwIfAborted, VideoEncodeError } from "./errors";

const MIN_SIZE = 32;
const MAX_SIZE = 2160;
const MAX_FPS = 120;
const DEFAULT_STEM = "sequence";
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47];

export type PngSequenceRequest = {
  /** Square output edge in pixels (width and height). */
  size: number;
  fps: number;
  frameCount: number;
  /** Keep the alpha channel instead of the caller's opaque composite. */
  transparent: boolean;
  /** Download stem; sanitized and truncated before it names archive entries. */
  stem?: string;
  /** Repaints the whole canvas for each frame index, synchronously via Canvas2D. */
  draw: (canvas: HTMLCanvasElement, index: number) => void;
  signal: AbortSignal;
  progress: (fraction: number) => void;
};

function invalid(message: string): never {
  throw new VideoEncodeError("invalid_input", message);
}

/** A file-system-safe stem shared by the ZIP name and every entry. */
export function safeStem(stem: string | undefined): string {
  const cleaned = (stem ?? DEFAULT_STEM)
    .replace(/[^\p{L}\p{N}_.-]+/gu, "_")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 100);
  return cleaned || DEFAULT_STEM;
}

/**
 * Frame entry names, one-based. Padding is at least four digits and expands
 * with the real frame count, so a 10,000-frame reel keeps a sortable order.
 */
export function pngFrameNames(stem: string | undefined, frameCount: number): string[] {
  if (!Number.isInteger(frameCount) || frameCount < 1) {
    invalid("frameCount must be a positive integer");
  }
  const base = safeStem(stem);
  const width = Math.max(4, String(frameCount).length);
  return Array.from(
    { length: frameCount },
    (_, index) => `${base}_${String(index + 1).padStart(width, "0")}.png`,
  );
}

function validate(request: PngSequenceRequest): PngSequenceRequest {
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
    request.frameCount > MAX_OUTPUT_FRAMES
  ) {
    invalid(`frameCount must be an integer from 1 to ${MAX_OUTPUT_FRAMES}`);
  }
  if (typeof request.transparent !== "boolean") invalid("transparent must be a boolean");
  if (typeof request.draw !== "function") invalid("draw must be a function");
  if (typeof request.progress !== "function") invalid("progress must be a function");
  if (!request.signal || typeof request.signal.aborted !== "boolean") {
    invalid("signal must be an AbortSignal");
  }
  return request;
}

function encodeFrame(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new VideoEncodeError("encoder_failed", "Canvas could not encode a PNG frame"));
        return;
      }
      blob.arrayBuffer().then(
        (buffer) => resolve(new Uint8Array(buffer)),
        reject,
      );
    }, "image/png");
  });
}

/** Encode a whole reel as `frameCount` PNG entries inside one ZIP blob. */
export async function encodePngSequence(
  request: PngSequenceRequest,
): Promise<EncodedVideo> {
  const options = validate(request);
  const { size, frameCount, signal, progress } = options;
  const names = pngFrameNames(request.stem, frameCount);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const files: { path: string; bytes: Uint8Array }[] = [];

  throwIfAborted(signal);
  for (let index = 0; index < frameCount; index += 1) {
    throwIfAborted(signal);
    try {
      options.draw(canvas, index);
    } catch (error) {
      throw new VideoEncodeError(
        "frame_draw",
        `Frame ${index + 1} could not be painted: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    const bytes = await encodeFrame(canvas);
    if (
      bytes.length < PNG_SIGNATURE.length ||
      PNG_SIGNATURE.some((byte, position) => bytes[position] !== byte)
    ) {
      throw new VideoEncodeError("encoder_failed", `Frame ${index + 1} is not a PNG image`);
    }
    files.push({ path: names[index], bytes });
    progress(Math.min(1, (index + 1) / frameCount));
  }
  throwIfAborted(signal);

  const archive = buildZip(files, { compression: "store" });
  return Object.assign(new Blob([archive as BlobPart], { type: "application/zip" }), {
    png: { frames: frameCount, names },
  });
}
