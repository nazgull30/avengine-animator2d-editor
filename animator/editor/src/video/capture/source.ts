// Independent video frame source on the clean capture path.
//
// Every output frame comes from one offscreen capture session created through
// `openCapture`: the document is loaded once, textures are uploaded once, and
// the shared Rust sampler renders the requested clip, skin, pose and time with
// one camera, either caller-supplied or fitted from the reel's own artwork. No
// editor stage, canvas snapshot, zoom or selection is read, so the same request
// renders the same frame in a later run.
//
// The encoder owns its canvas, so this module composites each captured frame
// onto that canvas with Canvas2D: a transparent background keeps the capture's
// own alpha, and an opaque background is a caller colour painted underneath.
// This is the only video frame source: `../exportVideo` fits the reel through
// it, so a browser without WebGPU opens the same session on its WebGL2 fallback
// package instead of a separate offscreen stage.

import { fitCaptureCamera } from "../../capture/fit";
import { openCapture, type CaptureBackend, type CaptureSource } from "../../capture/frame";
import type { CaptureCamera } from "../../capture/request";
import { throwIfAborted } from "../codec/errors";
import { VideoExportError } from "../render/plan";
import { frameAt, type Reel } from "../render/plan";
import { mirroredCamera } from "./preview";

/** Background a captured frame is composited onto. */
export type CaptureVideoBackground = `#${string}` | "transparent";

/** One reusable frame source: one device, one document, many frames. */
export type CaptureVideoFrames = {
  /** Square output edge in pixels. */
  readonly size: number;
  /** Output frames of the reel, each resolved through `frameAt`. */
  readonly frameCount: number;
  /** True when the capture keeps its alpha instead of an opaque fill. */
  readonly transparent: boolean;
  /** Adapter the browser granted, for evidence and diagnostics. */
  readonly adapter: string;
  /** Offscreen generation actually opened: WebGPU or its WebGL2 fallback. */
  readonly backend: CaptureBackend;
  /** Textures resident for the loaded document. */
  readonly resident_textures: number;
  /** Captures performed so far; cancellation checks use it. */
  readonly captured: number;
  /** Sampler time of one output frame, or `null` outside the reel. */
  frameTime_s(index: number): number | null;
  /** Repaint the encoder canvas for one output frame. */
  draw(canvas: HTMLCanvasElement, index: number): Promise<void>;
  /** Release the device and its staging buffers. Idempotent. */
  close(): void;
};

/** Explicit inputs of one capture-backed video frame source. */
export type CaptureVideoOptions = {
  /** Square output edge in pixels; the video encoders are square-only. */
  readonly size: number;
  /** Output frame map; the caller builds it with `planReel`. */
  readonly reel: Reel;
  readonly skin: string;
  /** Named pose applied before each clip, or `null`. */
  readonly pose?: string | null;
  /** Explicit evaluation plan JSON, installed instead of the clip plan. */
  readonly plan?: string;
  /** True when the frames are the mirrored Preview surface. */
  readonly mirrored?: boolean;
  /** Presentation camera in target pixels; omitted fits every reel clip. */
  readonly camera?: CaptureCamera;
  readonly background: CaptureVideoBackground;
  readonly signal: AbortSignal;
  /** Already loaded WASM package; the default loads the built one lazily. */
  readonly module?: unknown;
};

const MIN_SIZE = 32;
const MAX_SIZE = 2160;
const COLOR = /^#[0-9a-fA-F]{6}$/;
/** Fit probes per segment; a long reel is sampled evenly, not frame by frame. */
const MAX_FIT_SAMPLES = 24;

function invalid(message: string): never {
  throw new VideoExportError("invalid_input", message);
}

function validate(options: CaptureVideoOptions): void {
  if (typeof options !== "object" || options === null) {
    invalid("capture video options must be an object");
  }
  const { size, reel, skin, camera, background, signal } = options;
  if (!Number.isInteger(size) || size < MIN_SIZE || size > MAX_SIZE) {
    invalid(`size must be an integer from ${MIN_SIZE} to ${MAX_SIZE}`);
  }
  if (size % 2 !== 0) invalid("size must be even for 4:2:0 video codecs");
  if (!reel || typeof reel !== "object" || !Array.isArray(reel.segments)) {
    invalid("reel must be a planned reel");
  }
  if (typeof skin !== "string" || skin.length === 0) {
    invalid("skin must be a non-empty id");
  }
  if (camera !== undefined) {
    if (typeof camera !== "object" || camera === null) {
      invalid("camera must be an object");
    }
    if (
      typeof camera.scale !== "number" ||
      !(camera.scale > 0) ||
      !Array.isArray(camera.origin_px) ||
      camera.origin_px.length !== 2
    ) {
      invalid("camera must carry a positive scale and a two-number origin");
    }
  }
  if (background !== "transparent" && !COLOR.test(background)) {
    invalid(`background must be #RRGGBB or transparent, not ${JSON.stringify(background)}`);
  }
  if (!signal || typeof signal.aborted !== "boolean") {
    invalid("signal must be an AbortSignal");
  }
}

/**
 * Fit the whole reel by probing the artwork of every clip it contains.
 *
 * Each segment is sampled evenly, so a reel that spans several clips fits the
 * union of their artwork instead of only the first clip's. One probe camera
 * measures them together, so the exported frames never jump in scale or
 * origin between clips.
 */
async function fitCamera(
  session: Awaited<ReturnType<typeof openCapture>>,
  options: CaptureVideoOptions,
): Promise<CaptureCamera> {
  const { size, reel, skin } = options;
  const frames: { clip: string; time_s: number }[] = [];
  for (const segment of reel.segments) {
    const step = Math.max(1, Math.ceil(segment.frames / MAX_FIT_SAMPLES));
    for (let slot = 0; slot < segment.frames; slot += step) {
      frames.push({
        clip: segment.clip,
        time_s: Math.min(slot / reel.fps, segment.duration_s),
      });
    }
  }
  return fitCaptureCamera(session, {
    width: size,
    height: size,
    skin,
    pose: options.pose ?? null,
    frames,
    ...(options.plan ? { plan: options.plan } : {}),
  });
}

/**
 * Open one capture-backed frame source for a whole export.
 *
 * The capture session lives for every frame, so a reel pays one adapter, one
 * document load and one texture upload instead of one per frame. Call `close`
 * once when the encoder has finished, including on cancellation.
 */
export async function openCaptureVideoFrames(
  source: CaptureSource,
  options: CaptureVideoOptions,
): Promise<CaptureVideoFrames> {
  validate(options);
  const { size, reel, skin, background, signal } = options;
  throwIfAborted(signal);
  const transparent = background === "transparent";

  const session = await openCapture(source, {
    width: size,
    height: size,
    module: options.module,
  });
  let camera: CaptureCamera;
  try {
    const fitted = options.camera ?? (await fitCamera(session, options));
    // A mirrored Preview surface reflects the finished frame once about its
    // own vertical centre, so the export keeps the fitted content in place.
    camera = options.mirrored ? mirroredCamera(fitted, size) : fitted;
  } catch (error) {
    session.close();
    throw error;
  }
  const scratch = document.createElement("canvas");
  scratch.width = size;
  scratch.height = size;
  const scratchContext = scratch.getContext("2d", { willReadFrequently: false });
  if (!scratchContext) {
    session.close();
    throw new VideoExportError("render_failed", "Canvas 2D is unavailable");
  }

  let closed = false;
  let captured = 0;
  const frames: CaptureVideoFrames = {
    size,
    frameCount: reel.frameCount,
    transparent,
    get adapter() {
      return session.adapter;
    },
    get backend() {
      return session.backend;
    },
    get resident_textures() {
      return session.resident_textures;
    },
    get captured() {
      return captured;
    },
    frameTime_s(index: number): number | null {
      return frameAt(reel, index)?.time_s ?? null;
    },
    async draw(canvas: HTMLCanvasElement, index: number): Promise<void> {
      if (closed) {
        throw new VideoExportError("render_failed", "The capture frame source is closed");
      }
      throwIfAborted(signal);
      const frame = frameAt(reel, index);
      if (!frame) {
        throw new VideoExportError("invalid_input", `No reel frame for output index ${index}`);
      }
      const capturedFrame = await session.frame({
        width: size,
        height: size,
        clip: frame.clip,
        skin,
        pose: options.pose ?? null,
        ...(options.plan ? { plan: options.plan } : {}),
        time_s: frame.time_s,
        camera,
        // The source owns the background: the capture leaves it clear and this
        // module paints the caller colour, if any, underneath.
        alpha: 0,
      });
      throwIfAborted(signal);
      const rgba = new Uint8ClampedArray(capturedFrame.rgba);
      scratchContext.putImageData(new ImageData(rgba, size, size), 0, 0);
      const context = canvas.getContext("2d");
      if (!context) {
        throw new VideoExportError("render_failed", "Canvas 2D is unavailable");
      }
      context.clearRect(0, 0, size, size);
      if (!transparent) {
        context.fillStyle = background;
        context.fillRect(0, 0, size, size);
      }
      context.drawImage(scratch, 0, 0);
      captured += 1;
      throwIfAborted(signal);
    },
    close(): void {
      if (closed) return;
      closed = true;
      scratch.width = 0;
      scratch.height = 0;
      session.close();
    },
  };
  return frames;
}
