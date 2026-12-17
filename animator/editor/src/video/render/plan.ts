/**
 * Pure planning for the animator video adapter: option validation, preset
 * geometry and the frame -> (clip, time) map of the exported reel.
 *
 * No DOM, no Pixi and no session here, so the whole module is unit-testable
 * numerically and never decodes a pixel.
 */
import type { VideoOptions } from "../exportVideo";

export type VideoFormat = VideoOptions["format"];
export type VideoPreset = VideoOptions["preset"];

/** Square frame edge in pixels and the frame rate of each preset. */
export const PRESETS: Readonly<
  Record<VideoPreset, { readonly size: number; readonly fps: number }>
> = {
  compact: { size: 360, fps: 24 },
  standard: { size: 512, fps: 30 },
  high: { size: 720, fps: 60 },
};

export const FORMATS: readonly VideoFormat[] = ["mp4", "webm", "gif", "webp", "png"];

/** Per-clip repeat count accepted by the adapter. */
export const MIN_REPEATS = 1;
export const MAX_REPEATS = 10;

/** Hard 64 MiB ceiling on the produced file, independent of the caller cap. */
export const MAX_BYTES_CEILING = 67_108_864;

/**
 * Workload bound for one export: total output frames after every repeat.
 * Repeats multiply output frames but not measured samples.
 */
export const MAX_OUTPUT_FRAMES = 18_000;

export type VideoExportErrorCode =
  | "invalid_input"
  | "transparent_unsupported"
  | "workload_exceeded"
  | "missing_asset"
  | "stale_session"
  | "render_failed";

/** Rejection raised before or during a video export, with a stable code. */
export class VideoExportError extends Error {
  readonly code: VideoExportErrorCode;

  constructor(code: VideoExportErrorCode, message: string) {
    super(message);
    this.name = "VideoExportError";
    this.code = code;
  }
}

/** A fully validated export request. */
export type VideoSettings = {
  format: VideoFormat;
  preset: VideoPreset;
  size: number;
  fps: number;
  /** `#RRGGBB` fill, or `transparent` for an alpha channel. */
  background: string;
  transparent: boolean;
  repeats: number;
  maxBytes?: number;
};

function invalid(message: string): never {
  throw new VideoExportError("invalid_input", message);
}

const COLOR = /^#[0-9a-fA-F]{6}$/;

/** Validate and normalize a caller request; every rejection names the field. */
export function validateOptions(options: VideoOptions): VideoSettings {
  if (!options || typeof options !== "object") invalid("options must be an object");
  const { clip, skin, format, preset, background, repeats, maxBytes } = options;
  if (clip !== null && typeof clip !== "string") invalid("clip must be a string or null");
  if (skin !== null && typeof skin !== "string") invalid("skin must be a string or null");
  if (!FORMATS.includes(format)) invalid(`format must be one of ${FORMATS.join(", ")}`);
  if (!Object.hasOwn(PRESETS, preset)) {
    invalid(`preset must be one of ${Object.keys(PRESETS).join(", ")}`);
  }
  if (typeof background !== "string") invalid("background must be #RRGGBB or transparent");
  const transparent = background === "transparent";
  if (!transparent && !COLOR.test(background)) {
    invalid(`background must be #RRGGBB or transparent, not ${JSON.stringify(background)}`);
  }
  if (transparent && format === "mp4") {
    throw new VideoExportError(
      "transparent_unsupported",
      "MP4 output is opaque; choose webm, gif, webp or png for a transparent background",
    );
  }
  if (!Number.isInteger(repeats) || repeats < MIN_REPEATS || repeats > MAX_REPEATS) {
    invalid(`repeats must be an integer from ${MIN_REPEATS} to ${MAX_REPEATS}`);
  }
  if (maxBytes !== undefined) {
    if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_BYTES_CEILING) {
      invalid(`maxBytes must be an integer from 1 to ${MAX_BYTES_CEILING}`);
    }
  }
  const { size, fps } = PRESETS[preset];
  return { format, preset, size, fps, background, transparent, repeats, maxBytes };
}

/** Structural subset of the animator document the reel plan needs. */
export type ReelDocument = {
  clips: readonly { id: string; duration_s: number }[];
  skins: readonly { id: string }[];
  default_skin: string;
};

/** One clip in the reel, repeated in place. */
export type ReelSegment = {
  clip: string;
  /** Frames per pass over the clip. */
  frames: number;
  repeats: number;
  duration_s: number;
  /** Index of this segment's first output frame. */
  startFrame: number;
  /** Output frames contributed by this segment, `frames * repeats`. */
  count: number;
};

export type Reel = {
  fps: number;
  frameCount: number;
  /** Unique samples needed for measuring and drawing, repeats excluded. */
  sampleCount: number;
  segments: readonly ReelSegment[];
};

/** Output frame resolved from its reel index. */
export type ReelFrame = { clip: string; time_s: number; pass: number };

/** Frames covering `[0, duration_s)`; a zero-length clip still shows one frame. */
export function framesForClip(duration_s: number, fps: number): number {
  if (!Number.isFinite(duration_s) || duration_s <= 0) return 1;
  return Math.max(1, Math.ceil(duration_s * fps));
}

/** Explicit clip, or every clip of the document in document order. */
export function resolveClips(document: ReelDocument, clip: string | null): string[] {
  const clips = document.clips ?? [];
  if (clip === null) {
    if (clips.length === 0) invalid("the document has no clips to export");
    return clips.map((entry) => entry.id);
  }
  if (!clips.some((entry) => entry.id === clip)) {
    invalid(`unknown clip ${JSON.stringify(clip)}`);
  }
  return [clip];
}

/** Explicit skin, or the document default. */
export function resolveSkin(document: ReelDocument, skin: string | null): string {
  if (skin === null) {
    if (typeof document.default_skin !== "string" || !document.default_skin) {
      invalid("the document has no default skin to export");
    }
    return document.default_skin;
  }
  if (!(document.skins ?? []).some((entry) => entry.id === skin)) {
    invalid(`unknown skin ${JSON.stringify(skin)}`);
  }
  return skin;
}

/** Build the reel: clips in order, each repeated `repeats` times in place. */
export function planReel(
  document: ReelDocument,
  clip: string | null,
  fps: number,
  repeats: number,
): Reel {
  if (!Number.isInteger(repeats) || repeats < MIN_REPEATS || repeats > MAX_REPEATS) {
    invalid(`repeats must be an integer from ${MIN_REPEATS} to ${MAX_REPEATS}`);
  }
  if (!Number.isInteger(fps) || fps < 1) invalid("fps must be a positive integer");
  const ids = resolveClips(document, clip);
  const durations = new Map(document.clips.map((entry) => [entry.id, entry.duration_s]));
  const segments: ReelSegment[] = [];
  let startFrame = 0;
  let sampleCount = 0;
  for (const id of ids) {
    const duration_s = durations.get(id) ?? 0;
    const frames = framesForClip(duration_s, fps);
    const count = frames * repeats;
    segments.push({ clip: id, frames, repeats, duration_s, startFrame, count });
    startFrame += count;
    sampleCount += frames;
  }
  if (startFrame > MAX_OUTPUT_FRAMES) {
    throw new VideoExportError(
      "workload_exceeded",
      `${startFrame} output frames exceed the ${MAX_OUTPUT_FRAMES} frame export limit; ` +
        "lower repeats, pick a smaller preset or export fewer clips",
    );
  }
  return { fps, frameCount: startFrame, sampleCount, segments };
}

/** Resolve one output frame; `null` when the index is outside the reel. */
export function frameAt(reel: Reel, index: number): ReelFrame | null {
  if (!Number.isInteger(index) || index < 0 || index >= reel.frameCount) return null;
  for (const segment of reel.segments) {
    if (index < segment.startFrame || index >= segment.startFrame + segment.count) continue;
    const local = index - segment.startFrame;
    const pass = Math.floor(local / segment.frames);
    const slot = local - pass * segment.frames;
    return {
      clip: segment.clip,
      time_s: Math.min(slot / reel.fps, segment.duration_s),
      pass,
    };
  }
  return null;
}

/** Distinct samples of the reel in output order, each drawn once when measuring. */
export function reelSamples(reel: Reel): ReelFrame[] {
  const samples: ReelFrame[] = [];
  for (const segment of reel.segments) {
    for (let slot = 0; slot < segment.frames; slot += 1) {
      samples.push({
        clip: segment.clip,
        time_s: Math.min(slot / reel.fps, segment.duration_s),
        pass: 0,
      });
    }
  }
  return samples;
}
