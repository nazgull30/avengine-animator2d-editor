// An explicit description of one clean capture.
//
// A capture is fully described by numbers and ids: the target size, the clip,
// skin and pose to evaluate, the playhead time, the presentation camera and the
// alpha written to the shared clear background. Nothing here reads the editor's
// camera, transport or selection, so an agent can render any frame at any time
// without changing what the studio displays.
//
// The shared Rust pass clears with one fixed colour. That colour is repeated
// here as a capture constant on purpose: a caller that asks for transparent
// output needs to know which pixels the pass treated as background, and the
// browser check compares this constant against real readback so a change in the
// Rust recipe fails there instead of silently producing an opaque PNG.

/** Largest target side a caller may request. */
export const MAX_CAPTURE_SIDE = 4096;

/** Smallest target side a caller may request. */
export const MIN_CAPTURE_SIDE = 1;

/**
 * Clear colour the shared Rust pass loads, in RGBA8 component order.
 *
 * `animator/crates/wasm-render/src/recipe.rs` owns this value; the capture path
 * never changes it and only uses it to pick background pixels out of a readback.
 */
export const CAPTURE_CLEAR_RGBA8 = [10, 13, 18, 255] as const;

/**
 * Frame height the shared offscreen entry uses for its single Y flip.
 *
 * `recipe::TARGET_HEIGHT` is a constant in the WASM package, so a frame built
 * for a 320x160 target is flipped around y=160 whatever target the host owns.
 * A capture keeps `origin_px` target-local by compensating for the difference,
 * and the browser check at a 160x80 target fails if that constant drifts.
 */
export const CAPTURE_FLIP_HEIGHT = 160;

/**
 * Presentation origin in target pixels, before the shared Y flip.
 *
 * `origin_px` names where the document origin lands in the caller's target, so
 * `[width / 2, height / 2]` centres it whatever height the target has.
 */

/** Presentation camera for one capture, in target pixels. */
export type CaptureCamera = {
  /** Scale on top of the document's `pixels_per_unit`. */
  readonly scale: number;
  /** Presentation origin in target pixels, before the shared Y flip. */
  readonly origin_px: readonly [number, number];
  /** Reflect the frame on X, matching a mirrored editor stage. */
  readonly mirror_x?: boolean;
};

/** A validated capture request with every default resolved. */
export type CaptureRequest = {
  readonly width: number;
  readonly height: number;
  /** Clip to sample, or `null` for the setup pose. */
  readonly clip: string | null;
  readonly skin: string;
  /** Named pose applied before the clip, or `null`. */
  readonly pose: string | null;
  /** Playhead in seconds; the sampler wraps it inside a looping clip. */
  readonly time_s: number;
  readonly camera: CaptureCamera;
  /** Alpha written to the shared clear background: 1 opaque, 0 transparent. */
  readonly alpha: number;
  /**
   * Evaluation plan JSON this frame renders.
   *
   * A clean capture derives it from the clip, skin and pose, so it always
   * evaluates exactly one of each. A preview surface that composes a layer
   * stack or a crossfade names the plan it installed instead.
   */
  readonly plan: string;
};

/** Unvalidated caller input; `normalizeCaptureRequest` resolves the defaults. */
export type CaptureRequestInput = {
  width: number;
  height: number;
  skin: string;
  time_s: number;
  camera: CaptureCamera;
  clip?: string | null;
  pose?: string | null;
  alpha?: number;
  /** Explicit evaluation plan; omitted keeps the clean single-clip plan. */
  plan?: string;
};

/**
 * One frame of a reel: the clip to evaluate and the playhead it is captured at.
 *
 * A single-clip worker names `clip` on the request and only supplies timestamps;
 * a reel that spans several clips names one clip per frame instead. Both shapes
 * resolve to this list before any device is created.
 */
export type CaptureReelFrame = {
  /** Clip to sample, or `null` for the setup pose. */
  readonly clip: string | null;
  readonly time_s: number;
};

/** Unvalidated frame list a reel request may carry. */
export type CaptureReelFramesInput = {
  readonly clip?: string | null;
  readonly times_s?: readonly number[];
  readonly frames?: readonly CaptureReelFrame[];
};

function timestampOf(value: unknown, name: string): number {
  const number = finite(value, name);
  if (number < 0) return invalid(`${name} must not be negative`);
  return number;
}

/**
 * Resolve the frames one reel names, from timestamps on one clip or a list.
 *
 * Exactly one shape is allowed, and the single-clip timestamps keep the
 * messages the PNG export already reports. A multi-clip reel installs its plan
 * per clip change inside one session, so a reel still costs one device.
 */
export function reelFrames(
  request: CaptureReelFramesInput,
  limit: number,
): CaptureReelFrame[] {
  if (request.frames !== undefined) {
    if (request.times_s !== undefined) {
      return invalid("name either times_s or frames, not both");
    }
    const frames = request.frames;
    if (!Array.isArray(frames) || frames.length === 0) {
      invalid("a reel needs at least one frame");
    }
    if (frames.length > limit) invalid(`a reel holds at most ${limit} frames`);
    return frames.map((frame, index) => {
      if (typeof frame !== "object" || frame === null) {
        return invalid(`frames[${index}] must be an object`);
      }
      const clip = frame.clip === undefined || frame.clip === null
        ? null
        : id(frame.clip, `frames[${index}].clip`);
      return {
        clip,
        time_s: timestampOf(frame.time_s, `frames[${index}].time_s`),
      };
    });
  }
  const times = request.times_s;
  if (!Array.isArray(times) || times.length === 0) {
    invalid("a reel needs at least one timestamp");
  }
  if (times.length > limit) invalid(`a reel holds at most ${limit} frames`);
  const clip = request.clip === undefined || request.clip === null
    ? null
    : id(request.clip, "clip");
  return times.map((value, index) => ({
    clip,
    time_s: timestampOf(value, `times_s[${index}]`),
  }));
}

/** Typed capture failure; `code` is stable for automation. */
export class CaptureRequestError extends Error {
  constructor(
    readonly code:
      | "invalid_request"
      | "unsupported"
      | "no_document"
      | "device_lost"
      | "draw_failed"
      | "readback_failed",
    message: string,
  ) {
    super(message);
    this.name = "CaptureRequestError";
  }
}

function invalid(message: string): never {
  throw new CaptureRequestError("invalid_request", message);
}

function finite(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return invalid(`${name} must be a finite number`);
  }
  return value;
}

function side(value: unknown, name: string): number {
  const number = finite(value, name);
  if (!Number.isInteger(number) || number < MIN_CAPTURE_SIDE || number > MAX_CAPTURE_SIDE) {
    return invalid(`${name} must be an integer ${MIN_CAPTURE_SIDE}..${MAX_CAPTURE_SIDE}`);
  }
  return number;
}

function id(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 256) {
    return invalid(`${name} must be a non-empty id`);
  }
  return value;
}

function optionalId(value: unknown, name: string): string | null {
  if (value === undefined || value === null) return null;
  return id(value, name);
}

/**
 * Resolve one request, rejecting anything the offscreen path cannot honour.
 *
 * The defaults are explicit on purpose: `clip` and `pose` fall back to the
 * setup pose and `alpha` to an opaque background, so a caller never inherits a
 * value from the editor session.
 */
export function normalizeCaptureRequest(raw: unknown): CaptureRequest {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return invalid("a capture request must be an object");
  }
  const value = raw as Record<string, unknown>;
  const width = side(value.width, "width");
  const height = side(value.height, "height");
  const skin = id(value.skin, "skin");
  const clip = optionalId(value.clip, "clip");
  const pose = optionalId(value.pose, "pose");
  const time_s = finite(value.time_s, "time_s");
  if (time_s < 0) return invalid("time_s must not be negative");
  const camera = value.camera;
  if (typeof camera !== "object" || camera === null || Array.isArray(camera)) {
    return invalid("camera must be an object");
  }
  const { scale, origin_px: origin } = camera as Record<string, unknown>;
  const scaleValue = finite(scale, "camera.scale");
  if (scaleValue <= 0 || scaleValue > 64) {
    return invalid("camera.scale must be in 0..64");
  }
  if (!Array.isArray(origin) || origin.length !== 2) {
    return invalid("camera.origin_px must hold two numbers");
  }
  const originPx: [number, number] = [
    finite(origin[0], "camera.origin_px[0]"),
    finite(origin[1], "camera.origin_px[1]"),
  ];
  const mirror = (camera as Record<string, unknown>).mirror_x;
  if (mirror !== undefined && typeof mirror !== "boolean") {
    return invalid("camera.mirror_x must be a boolean");
  }
  const alphaValue = value.alpha === undefined ? 1 : finite(value.alpha, "alpha");
  if (alphaValue < 0 || alphaValue > 1) {
    return invalid("alpha must be in 0..1");
  }
  const request: CaptureRequest = {
    width,
    height,
    clip,
    skin,
    pose,
    time_s,
    camera: { scale: scaleValue, origin_px: originPx, ...(mirror ? { mirror_x: true } : {}) },
    alpha: alphaValue,
    plan: "",
  };
  if (value.plan === undefined) return { ...request, plan: capturePlan(request) };
  if (typeof value.plan !== "string" || value.plan.length === 0 || value.plan.length > 65536) {
    return invalid("plan must be a JSON string");
  }
  return { ...request, plan: value.plan };
}

/**
 * The evaluation plan one request installs, as the JSON the WASM renderer takes.
 *
 * The plan carries no time, so a video worker can seek one loaded plan instead
 * of re-sending it per frame. No layer stack and no crossfade is part of a clean
 * capture: it evaluates exactly the requested clip, skin and pose. A request that
 * names its own `plan` keeps that one instead, which is how a preview surface
 * renders a composed mix or a crossfade on the same device.
 */
export function capturePlan(request: CaptureRequest): string {
  return JSON.stringify({
    skin: request.skin,
    pose: request.pose,
    clip: request.clip,
    layers: [],
    crossfade: null,
  });
}

/** True when two requests would install the same evaluation plan. */
export function samePlan(a: CaptureRequest, b: CaptureRequest): boolean {
  return a.skin === b.skin && a.pose === b.pose && a.clip === b.clip;
}
