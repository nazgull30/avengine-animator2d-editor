// Overlay drawing for one clean stage screenshot.
//
// The Rust stage presents artwork only, so the editing overlays are painted by
// the renderer-independent Canvas2D layer over the presented frame. A clean
// capture has no canvas to read, so it takes the same overlay descriptions the
// stage layer builds — bones, joints and the sampled motion guide — projects
// them with the capture's own device-pixel camera and paints them over the
// pixels the shared Rust pass read back. Nothing here uses PixiJS.
//
// The camera is derived from the capture target, not from the editor viewport:
// a screenshot at a lower resolution keeps the same origin, scale and mirror as
// the frame it captured, so its overlays land on the same artwork pixels.

import type { MotionPath } from "../motionPath";
import type { StageSample } from "../sampleStage";
import type { AnimatorSession } from "../session";
import type { ViewTransform } from "../renderer/overlays/transform.ts";
import {
  liveOverlays,
  type SkeletonBoneLength,
} from "../renderer/overlays/live.ts";
import {
  paintOverlay,
  type OverlayCanvasDraw,
} from "../renderer/overlays/canvas.ts";
import { speedPathSampler } from "../overlays";
import { sampleForStage } from "../sampleForStage";
import { CaptureRequestError } from "./request";
import type { RawImage } from "./png";

/** A capture's overlay camera and the descriptions to paint with it. */
export type CaptureOverlay = {
  /** Device-pixel camera of the captured frame, overlay `ViewTransform`. */
  readonly view: ViewTransform;
  readonly draws: readonly OverlayCanvasDraw[];
};

/** The live state one overlay capture reads; the document is never written. */
export type CaptureOverlayHost = {
  readonly session: AnimatorSession;
  /** Clip to sample, or `null` for the setup pose. */
  readonly clip: string | null;
  readonly skin: string;
  /** Playhead the capture named; the overlay samples exactly this time. */
  readonly time_s: number;
  /** Selected joint, used for the bone highlight and the default motion path. */
  readonly selected: string;
  readonly bones: boolean;
  readonly overlays: readonly string[];
  /** Document node a motion path follows; defaults to the selected joint. */
  readonly node?: string;
};

function motionRequested(overlays: readonly string[]): boolean {
  return overlays.some(
    (name) => name === "motion_path" || name === "speed_path" || name === "speed",
  );
}

function requestedBones(host: CaptureOverlayHost): boolean {
  return host.bones || host.overlays.includes("bones");
}

/**
 * Build the overlay descriptions for one captured frame.
 *
 * The pose is sampled at the request's own playhead on the editor session, so
 * bones and the motion guide show the frame the Rust pass rendered instead of
 * whatever the presented stage last drew. A motion path needs a clip, and its
 * node must exist in the document, so both are refused here rather than drawn
 * from a different frame.
 */
export function captureOverlayDraws(
  host: CaptureOverlayHost,
  view: ViewTransform,
): CaptureOverlay {
  const wantsMotion = motionRequested(host.overlays);
  if (wantsMotion && host.clip === null) {
    throw new CaptureRequestError(
      "unsupported",
      "a motion path overlay needs a clip",
    );
  }
  const snapshot = host.session.snapshot();
  const sample: StageSample = sampleForStage(host.session, {
    clip: host.clip,
    skin: host.skin,
    pose: null,
    time_s: host.time_s,
  });
  const skeleton: SkeletonBoneLength[] = snapshot.document.skeleton.nodes.map(
    (node) => ({ id: node.id, length: node.length }),
  );
  let motion: MotionPath | undefined;
  if (wantsMotion) {
    const clip = snapshot.document.clips.find((item) => item.id === host.clip);
    if (!clip) {
      throw new CaptureRequestError(
        "unsupported",
        `motion path: unknown clip ${String(host.clip)}`,
      );
    }
    const node = host.node ?? host.selected;
    if (!snapshot.document.skeleton.nodes.some((item) => item.id === node)) {
      throw new CaptureRequestError(
        "unsupported",
        `motion path: unknown node ${node}`,
      );
    }
    motion = speedPathSampler(host.session, clip, host.skin)(node);
  }
  return {
    view,
    draws: liveOverlays({
      view,
      sample,
      skeleton,
      selected: host.selected,
      bones: requestedBones(host),
      motion,
    }),
  };
}

/**
 * Paint one overlay description over a captured frame.
 *
 * The captured pixels become the canvas background, the shared painter draws
 * the primitives at ratio 1 because the camera is already in device pixels, and
 * the composited pixels are read back. The input image is never mutated.
 */
export function paintCaptureOverlay(
  image: RawImage,
  overlay: CaptureOverlay,
): RawImage {
  const { width, height, rgba } = image;
  if (rgba.length !== width * height * 4) {
    throw new CaptureRequestError(
      "invalid_request",
      `a ${width}x${height} capture needs ${width * height * 4} bytes`,
    );
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new CaptureRequestError(
      "unsupported",
      "overlay capture needs a Canvas2D context",
    );
  }
  try {
    const pixels = context.createImageData(width, height);
    pixels.data.set(rgba);
    context.putImageData(pixels, 0, 0);
    for (const draw of overlay.draws) paintOverlay(context, draw);
    return {
      width,
      height,
      rgba: new Uint8Array(context.getImageData(0, 0, width, height).data),
    };
  } finally {
    canvas.width = canvas.height = 0;
  }
}
