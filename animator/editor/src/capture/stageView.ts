// Map the shared stage camera onto one clean capture target.
//
// The editor draws its WebGPU canvas with `stageView`: zoom, pan and the mirror
// flag become device-pixel numbers. A screenshot that keeps those numbers shows
// the same artwork in the same place as the canvas, so a caller comparing the
// two does not have to account for a refit. A preview keeps its own fitted
// camera instead, because it frames the pose from the request rather than the
// editor's viewport.
//
// A target larger than the bridge budget is scaled down uniformly; the camera
// scale and origin shrink by the same factor, so the image is exactly the
// presented frame at a lower resolution.

import { overlayTransform, type StageView } from "../editorCamera.ts";
import { devicePixels, type ViewTransform } from "../renderer/overlays/transform.ts";
import type { CaptureCamera } from "./request";

/** Target size and camera a stage screenshot captures through. */
export type StageCapture = {
  readonly width: number;
  readonly height: number;
  /** Uniform shrink applied to the stage backing store, `1` when uncapped. */
  readonly factor: number;
  readonly camera: CaptureCamera;
};

/**
 * Capture target and camera for the current stage presentation.
 *
 * `maxSide` is the largest accepted capture side. Nothing here reads the
 * document: the caller supplies the same `StageView` it presented, so a
 * screenshot cannot drift from the canvas drawn from those numbers.
 */
export function stageCapture(view: StageView, maxSide: number): StageCapture {
  if (!(view.pixelsPerUnit > 0) || !Number.isFinite(view.pixelsPerUnit)) {
    throw Error("a stage capture needs a positive pixels-per-unit");
  }
  if (!(maxSide >= 1) || !Number.isFinite(maxSide)) {
    throw Error("a stage capture needs a positive side limit");
  }
  const total = Math.max(view.width, view.height);
  const factor = total > maxSide ? maxSide / total : 1;
  const width = Math.max(1, Math.round(view.width * factor));
  const height = Math.max(1, Math.round(view.height * factor));
  // The renderer multiplies the document's own pixels-per-unit in, so the
  // capture asks only for the camera's zoom times the device ratio.
  const scale = (view.unit / view.pixelsPerUnit) * factor;
  return {
    width,
    height,
    factor,
    camera: {
      scale,
      origin_px: [view.offsetX * factor, view.offsetY * factor],
      ...(view.mirrored ? { mirror_x: true } : {}),
    },
  };
}

/**
 * Overlay camera for one capture target.
 *
 * The captured frame is the stage backing store scaled by `factor`, so the
 * overlay camera is the stage's own overlay transform at the ratio and shrink
 * the target used. Its origin is the capture camera's origin, with the screen Y
 * taken from the same flip, so bones and the motion guide land on the artwork
 * pixels the Rust pass rendered rather than on a refitted view.
 */
export function captureOverlayView(view: StageView, factor: number): ViewTransform {
  return devicePixels(overlayTransform(view), view.ratio * factor);
}
