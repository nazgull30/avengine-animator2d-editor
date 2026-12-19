// Camera fit for the live Rust stage.
//
// The stage presents one camera and has no scene graph to measure, so a fit
// reads the sampled geometry instead: the pose on the playhead, one sample at
// each even step of the live clip, the edited path and the constraint poles.
// The result is the same camera the deleted PixiJS stage produced — one zoom
// with 96 px of padding, the measured centre, and `follow` so choosing another
// clip refits until a manual zoom or pan takes over.

import { restPoints } from "./pathDeform.ts";
import type { Camera } from "./editorCamera";
import { fitSampleTimes } from "./fitSample.ts";
import type { StagePosing } from "./gizmo/pose";
import type { StageSample } from "./sampleStage";
import { sampleForStage } from "./sampleForStage.ts";
import type { AnimatorSession } from "./session";
import type { Clip } from "./session/types";
import { sampleBounds, type OverlayBounds } from "./silhouetteBalance.ts";

/** Stage padding a fit leaves on the tight axis, in CSS pixels. */
const FIT_PADDING = 96;

/** Default stage centre in Y-down units, matching `cameraCenter`. */
const DEFAULT_CENTER_Y = -145;

/** Artwork kept in view when the Orbit rig already fits at unit scale. */
const ORBIT_EDGE = 12;
const ORBIT_MIN_HEIGHT = 200;

/** Live clip the fit samples away from the playhead. */
export type StageFitLive = {
  session: Pick<AnimatorSession, "sample" | "mesh">;
  clip: Clip;
  skin: string;
  time_s: number;
};

export type StageFitRequest = {
  /** Pose on the playhead, always part of the measured extent. */
  sample: StageSample;
  /** Live clip sampled across its duration, so a fit frames the whole clip. */
  live?: StageFitLive;
  /** Edited path and constraint poles, drawn only while the gizmo is live. */
  posing?: StagePosing;
  /** Pane size the fit frames, in CSS pixels. */
  width: number;
  height: number;
  pixelsPerUnit: number;
  /** Keep the authored Orbit framing when the rig already fits at unit scale. */
  preserveOrbit?: boolean;
  /**
   * Height a stage overlay reserves at the top of the pane, in CSS pixels.
   *
   * The influence legend and the brush toolbar are anchored to the top edge and
   * swallow a click on anything under them, so a measured fit frames the artwork
   * below that bar instead of hiding its top under it.
   */
  insetTop?: number;
};

function union(a: OverlayBounds | undefined, b: OverlayBounds | undefined) {
  if (!a) return b;
  if (!b) return a;
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

function withPoint(
  bounds: OverlayBounds | undefined,
  x: number,
  y: number,
): OverlayBounds | undefined {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return bounds;
  return union(bounds, { minX: x, minY: y, maxX: x, maxY: y });
}

/** Every measured frame of the live clip, excluding the playhead itself. */
function liveBounds(input: StageFitRequest): OverlayBounds | undefined {
  const live = input.live;
  if (!live) return undefined;
  let bounds: OverlayBounds | undefined;
  for (const time_s of fitSampleTimes(live.clip.duration_s, live.time_s)) {
    if (Math.abs(time_s - live.time_s) < 1e-6) continue;
    const frame = sampleForStage(live.session, {
      clip: live.clip.id,
      pose: null,
      skin: live.skin,
      time_s,
    });
    bounds = union(bounds, sampleBounds(frame));
  }
  return bounds;
}

/** Edited path points and constraint poles the stage draws as guides. */
function guideBounds(input: StageFitRequest): OverlayBounds | undefined {
  const posing = input.posing;
  if (!posing) return undefined;
  let bounds: OverlayBounds | undefined;
  if ("pathId" in posing) {
    for (const point of restPoints(posing.constraint)) {
      bounds = withPoint(bounds, point.x, point.y);
    }
  }
  for (const { enabled, kind } of posing.snapshot.document.constraints ?? []) {
    if (!enabled) continue;
    if (kind.kind !== "ik" && kind.kind !== "two_bone_ik") continue;
    if (!kind.pole) continue;
    bounds = withPoint(bounds, kind.pole.x, kind.pole.y);
  }
  return bounds;
}

/**
 * Camera that frames one live pose, the whole live clip and its edited guides,
 * or `null` when the measurement has no extent to frame.
 *
 * A pane with nothing measureable keeps a centred unit camera with `follow`, so
 * a later edit still gets framed. The Orbit framing survives an open fit at the
 * document's own scale while the rig stays inside the pane with its margin.
 *
 * A measurement that collapses to one point returns `null` instead: a pose
 * whose only geometry is a node origin, or a frame whose slots draw nothing,
 * cannot answer a fit, and choosing a camera for it would drop the framing the
 * user or the previous fit had. The caller keeps the current view and stays
 * automatic, so the next measurable frame fits again.
 */
export function fitStageCamera(input: StageFitRequest): Camera | null {
  let bounds = sampleBounds(input.sample);
  bounds = union(bounds, liveBounds(input));
  bounds = union(bounds, guideBounds(input));
  if (!bounds || !(input.width > 0) || !(input.height > 0))
    return { x: 0, y: 0, zoom: 1, center: { x: 0, y: 0 }, follow: true };
  if (
    input.preserveOrbit &&
    input.pixelsPerUnit === 1 &&
    bounds.minX >= ORBIT_EDGE - input.width / 2 &&
    bounds.maxX <= input.width / 2 - ORBIT_EDGE &&
    DEFAULT_CENTER_Y - bounds.maxY >= ORBIT_EDGE - input.height / 2 &&
    DEFAULT_CENTER_Y - bounds.minY <= input.height / 2 - ORBIT_EDGE &&
    bounds.maxY - bounds.minY >= ORBIT_MIN_HEIGHT
  )
    return { x: 0, y: 0, zoom: 1 };
  const spanX = bounds.maxX - bounds.minX;
  const spanY = bounds.maxY - bounds.minY;
  // A single flat axis still frames through the other one; a point does not.
  if (!(spanX > 0) && !(spanY > 0)) return null;
  // A bar taller than the pane leaves nothing to frame, so the reservation is
  // bounded by the room the fit itself needs.
  const requested = input.insetTop ?? 0;
  const inset = Math.min(
    Number.isFinite(requested) ? Math.max(0, requested) : 0,
    Math.max(0, input.height - FIT_PADDING),
  );
  const usableHeight = input.height - inset;
  const scale = Math.min(
    spanX ? Math.max(1, input.width - FIT_PADDING) / spanX : Infinity,
    spanY ? Math.max(1, usableHeight - FIT_PADDING) / spanY : Infinity,
  );
  return {
    x: 0,
    // The reserved bar belongs to the pane, not to the artwork, so the measured
    // centre moves down by half of it and the frame fills the free area.
    y: inset / 2,
    zoom: Number.isFinite(scale) ? scale / input.pixelsPerUnit : 1,
    // The camera centre is Y-down, so the measured document centre is negated.
    center: {
      x: (bounds.minX + bounds.maxX) / 2 || 0,
      y: -(bounds.minY + bounds.maxY) / 2 || 0,
    },
    follow: true,
  };
}
