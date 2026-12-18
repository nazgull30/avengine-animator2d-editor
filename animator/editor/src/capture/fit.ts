// Artwork fitting for the clean capture path.
//
// A capture has no stage to measure: the shared offscreen renderer reports only
// integer counts. So the camera is fitted from the capture itself. One probe
// frame renders the requested clip at a known camera, the readback is scanned
// for pixels that differ from the shared clear colour, and the resulting union
// is mapped back onto the target with the same padding the editor preview uses.
//
// A probe can clip artwork larger than its target, so a probe that touches an
// edge shrinks and retries before the fit is accepted. Everything here is pure
// pixel math over one session: no Stage, no Pixi and no document parse.

import { paddingFor, type BoundsRect } from "../video/render/fit";
import type { CaptureSession } from "./frame";
import {
  CAPTURE_CLEAR_RGBA8,
  type CaptureCamera,
  type CaptureReelFrame,
} from "./request";

/** Pixels covered by artwork in one top-down RGBA8 readback. */
export type ArtworkBounds = BoundsRect;

/** Smallest probe scale; below this a fit is accepted from a clipped probe. */
const MIN_PROBE_SCALE = 1 / 64;

/** Largest camera scale a capture request accepts. */
const MAX_FIT_SCALE = 64;

/**
 * Union of pixels that differ from the shared clear colour.
 *
 * `rgba` must be an opaque readback: a transparent capture has already turned
 * background pixels into alpha 0 and no longer matches the clear colour.
 */
export function artworkBounds(
  rgba: Uint8Array,
  width: number,
  height: number,
): ArtworkBounds | null {
  const [clearR, clearG, clearB, clearA] = CAPTURE_CLEAR_RGBA8;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      if (
        rgba[at] === clearR &&
        rgba[at + 1] === clearG &&
        rgba[at + 2] === clearB &&
        rgba[at + 3] === clearA
      ) {
        continue;
      }
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < minX) return null;
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** True when artwork reaches the probe's edge, so the probe may be clipped. */
export function touchesArtworkEdge(
  bounds: ArtworkBounds,
  width: number,
  height: number,
): boolean {
  return (
    bounds.x <= 0 ||
    bounds.y <= 0 ||
    bounds.x + bounds.width >= width ||
    bounds.y + bounds.height >= height
  );
}

/**
 * Camera that fits measured artwork into a target with preview padding.
 *
 * `probe.camera` is the camera the bounds were measured with, in the same target
 * pixel space; the returned origin places the artwork centre at the target
 * centre and the returned scale leaves one padding band on the tight axis.
 */
export function fitArtworkCamera(
  bounds: ArtworkBounds,
  probe: { width: number; height: number; camera: CaptureCamera },
  target: { width: number; height: number },
): CaptureCamera {
  const measured = probe.camera.scale;
  if (!(measured > 0) || !Number.isFinite(measured)) {
    throw Error("a camera fit needs a positive probe scale");
  }
  const inset = paddingFor(target.width, target.height) * 2;
  const usableX = Math.max(1, target.width - inset);
  const usableY = Math.max(1, target.height - inset);
  const documentWidth = bounds.width / measured;
  const documentHeight = bounds.height / measured;
  const fitX = documentWidth > 0 ? usableX / documentWidth : Number.POSITIVE_INFINITY;
  const fitY = documentHeight > 0 ? usableY / documentHeight : Number.POSITIVE_INFINITY;
  let scale = Math.min(fitX, fitY);
  if (!Number.isFinite(scale) || scale <= 0) scale = 1;
  scale = Math.min(MAX_FIT_SCALE, scale);
  const centerX = (bounds.x + bounds.width / 2 - probe.camera.origin_px[0]) / measured;
  const centerY = (bounds.y + bounds.height / 2 - probe.camera.origin_px[1]) / measured;
  // The shared entry flips Y around its fixed frame height, so the target-local
  // origin moves opposite to the measured screen offset on that axis.
  return {
    scale,
    origin_px: [
      target.width / 2 - centerX * scale,
      target.height / 2 + centerY * scale,
    ],
  };
}

/** What a fit measures: target size, resolved plan and the requested frames. */
export type FitRequest = {
  readonly width: number;
  readonly height: number;
  readonly skin: string;
  readonly pose: string | null;
  /** Playheads on one clip, when every measured frame uses the same clip. */
  readonly clip?: string | null;
  readonly times_s?: readonly number[];
  /** Per-frame clips, for a reel that spans several clips. */
  readonly frames?: readonly CaptureReelFrame[];
  /**
   * Explicit evaluation plan JSON the measured frames render.
   *
   * A Preview-pose export fits the posed artwork, not the committed clip, so
   * the probe installs the same plan every captured frame uses.
   */
  readonly plan?: string;
};

/** Every frame a fit measures, from timestamps on one clip or a frame list. */
function fitFrames(request: FitRequest): CaptureReelFrame[] {
  if (request.frames && request.frames.length > 0) return [...request.frames];
  const clip = request.clip ?? null;
  const times = request.times_s && request.times_s.length > 0 ? request.times_s : [0];
  return times.map((time_s) => ({ clip, time_s }));
}

/**
 * Measure artwork through one session and return a camera that fits it.
 *
 * Each attempt renders the requested playheads at one probe scale. A probe that
 * touches an edge may have clipped larger artwork, so the scale halves and the
 * probe repeats; the last attempt accepts what it measured. An empty or fully
 * transparent frame keeps a centred unit camera so a capture never fails here.
 */
export async function fitCaptureCamera(
  session: CaptureSession,
  request: FitRequest,
): Promise<CaptureCamera> {
  const times = fitFrames(request);
  let probeScale = 1;
  for (;;) {
    const camera: CaptureCamera = {
      scale: probeScale,
      origin_px: [request.width / 2, request.height / 2],
    };
    let union: ArtworkBounds | null = null;
    let clipped = false;
    for (const reelFrame of times) {
      const frame = await session.frame({
        width: request.width,
        height: request.height,
        clip: reelFrame.clip,
        skin: request.skin,
        pose: request.pose,
        time_s: reelFrame.time_s,
        camera,
        ...(request.plan ? { plan: request.plan } : {}),
        alpha: 1,
      });
      const bounds = artworkBounds(frame.rgba, request.width, request.height);
      if (!bounds) continue;
      union = union ? unionArtwork(union, bounds) : bounds;
      if (touchesArtworkEdge(bounds, request.width, request.height)) clipped = true;
    }
    if (probeScale <= MIN_PROBE_SCALE) {
      return union
        ? fitArtworkCamera(
            union,
            { width: request.width, height: request.height, camera },
            { width: request.width, height: request.height },
          )
        : camera;
    }
    if (!clipped && union) {
      return fitArtworkCamera(
        union,
        { width: request.width, height: request.height, camera },
        { width: request.width, height: request.height },
      );
    }
    probeScale /= 2;
  }
}

/** Smallest rect containing both measured unions. */
function unionArtwork(a: ArtworkBounds, b: ArtworkBounds): ArtworkBounds {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}
