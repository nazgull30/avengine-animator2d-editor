/**
 * Pure framing math for the video adapter: union of the visible sprite corners
 * over every measured sample, plus the fixed camera that fits that union into
 * one frame with padding. Cells may be square or rectangular. No DOM, no Pixi.
 */

export type BoundsRect = { x: number; y: number; width: number; height: number };

/** Stage-space padding around the fitted artwork, in output pixels. */
export function padding(size: number): number {
  return paddingFor(size, size);
}

/** Padding for a rectangular output, keyed to its shorter side. */
export function paddingFor(width: number, height: number): number {
  return Math.max(8, Math.round(Math.min(width, height) / 32));
}

function finite(rect: BoundsRect): boolean {
  return (
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height)
  );
}

/** Smallest rect containing both inputs; `null` is the empty union. */
export function unionBounds(
  a: BoundsRect | null,
  b: BoundsRect | null,
): BoundsRect | null {
  if (!a || !finite(a)) return b && finite(b) ? { ...b } : null;
  if (!b || !finite(b)) return { ...a };
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

/** Union with a single stage-space point, e.g. a joint origin. */
export function unionPoint(
  rect: BoundsRect | null,
  x: number,
  y: number,
): BoundsRect | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return rect;
  return unionBounds(rect, { x, y, width: 0, height: 0 });
}

export type CameraFit = { center: { x: number; y: number }; zoom: number };

/**
 * Fixed camera: center of the union and the zoom that fits it into
 * `size - 2 * padding`. Degenerate bounds keep unit zoom instead of dividing
 * by zero, and the padding never collapses the usable area.
 */
export function fitCamera(bounds: BoundsRect | null, size: number): CameraFit {
  return fitCameraIn(bounds, size, size);
}

/** Same fit into a rectangular frame, e.g. one non-square sheet cell. */
export function fitCameraIn(
  bounds: BoundsRect | null,
  width: number,
  height: number,
): CameraFit {
  if (!bounds || !finite(bounds)) return { center: { x: 0, y: 0 }, zoom: 1 };
  const inset = paddingFor(width, height) * 2;
  const usableX = Math.max(1, width - inset);
  const usableY = Math.max(1, height - inset);
  const zoomX = bounds.width > 0 ? usableX / bounds.width : Number.POSITIVE_INFINITY;
  const zoomY = bounds.height > 0 ? usableY / bounds.height : Number.POSITIVE_INFINITY;
  const zoom = Math.min(zoomX, zoomY);
  return {
    center: { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
    zoom: Number.isFinite(zoom) && zoom > 0 ? zoom : 1,
  };
}
