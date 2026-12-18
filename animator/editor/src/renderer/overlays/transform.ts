// Shared world-to-screen transform for editing overlays.
//
// Every overlay builder in this folder takes the same camera-independent view
// transform, so bones, joints, IK handles and paths stay aligned when they are
// drawn by a different renderer than the artwork. Screen units are CSS pixels,
// matching the editor's `view` prop: the world Y axis points up while the
// screen Y axis points down.

export type WorldPoint = { x: number; y: number };
export type ScreenPoint = { x: number; y: number };

/**
 * Camera projection shared by overlay drawing and, later, hit testing.
 *
 * `x`/`y` are the screen position of the world origin, `scale` is screen pixels
 * per world unit and `mirror` reflects X around the world origin for the
 * mirrored preview, exactly like the stage camera.
 */
export type ViewTransform = {
  x: number;
  y: number;
  scale: number;
  mirror?: boolean;
};

function usableScale(view: ViewTransform) {
  return Number.isFinite(view.scale) ? view.scale : 0;
}

export function worldToScreen(view: ViewTransform, point: WorldPoint): ScreenPoint {
  const scale = usableScale(view);
  return {
    x: view.x + (view.mirror ? -point.x : point.x) * scale,
    y: view.y - point.y * scale,
  };
}

export function screenToWorld(view: ViewTransform, point: ScreenPoint): WorldPoint {
  const scale = usableScale(view);
  if (!scale) return { x: 0, y: 0 };
  const dx = point.x - view.x;
  return {
    x: (view.mirror ? -dx : dx) / scale,
    y: (view.y - point.y) / scale,
  };
}

/** A world length in screen pixels; negative or mirrored views stay positive. */
export function screenLength(view: ViewTransform, worldLength: number) {
  return Math.abs(usableScale(view)) * worldLength;
}

/** Screen pixels expressed in world units, for pointer gestures. */
export function worldPerPixel(view: ViewTransform) {
  const scale = Math.abs(usableScale(view));
  return scale ? 1 / scale : 0;
}

/**
 * The same camera on a device-pixel canvas. Scaling the whole transform by the
 * device pixel ratio is equivalent to scaling every projected point, so a high
 * DPI surface keeps overlay alignment without a second transform path.
 */
export function devicePixels(view: ViewTransform, ratio = 1): ViewTransform {
  const factor = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
  return {
    x: view.x * factor,
    y: view.y * factor,
    scale: view.scale * factor,
    mirror: view.mirror,
  };
}
