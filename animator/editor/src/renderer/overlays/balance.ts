// Renderer-independent balance overlay description.
//
// The balance model itself (contours, support points, centre of mass) comes
// from the runtime and the rendered silhouette; this module only turns one
// `BalanceOverlay` into screen-space primitives through the shared
// `ViewTransform`, so a Canvas2D surface, an isolated check and any future
// overlay encoder draw the same markers.
//
// Marker sizes are screen pixels, matching the rest of this folder: a support
// point keeps a five-pixel radius while the artwork zooms.

import type {
  BalanceOverlay,
  OverlayContour,
  OverlayPoint,
} from "../../silhouetteBalance.ts";
import {
  circle,
  polygon,
  screenLine,
  type OverlayPrimitive,
} from "./primitives.ts";
import { worldToScreen, type ViewTransform } from "./transform.ts";
import type { OverlayDraw } from "./skeletal.ts";

/** Colours shared with the stage overlay and its legend. */
export const BALANCE_STYLE = {
  contour: 0x74d8ff,
  contourFill: 0.05,
  support: 0x74f4d0,
  center: 0xffbe61,
  centerDot: 0xff9842,
  ink: 0x18202d,
} as const;

const CONTOUR_WIDTH = 2.5;
const SUPPORT_RADIUS = 5;
const SUPPORT_CROSS = 7;
const CENTER_RADIUS = 7;
const CENTER_CROSS = 11;

/** Signed area of a ring; positive is clockwise in screen space. */
function screenArea(points: readonly { x: number; y: number }[]): number {
  let area = 0;
  for (let index = 0; index < points.length; index += 1) {
    const here = points[index];
    const next = points[(index + 1) % points.length];
    area += here.x * next.y - next.x * here.y;
  }
  return area / 2;
}

function finite(point: OverlayPoint): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

/**
 * One ring as a primitive.
 *
 * A single point is a dot, two points a segment and three or more a closed
 * ring whose fill is skipped for hole contours. Screen Y is down, so a
 * document-space counter-clockwise outer ring becomes clockwise on screen: a
 * positive screen area is a hole.
 */
function ring(
  view: ViewTransform,
  contour: OverlayContour,
): OverlayPrimitive | null {
  const points = contour.filter(finite).map((point) => worldToScreen(view, point));
  const stroke = { color: BALANCE_STYLE.contour, alpha: 0.95, width: CONTOUR_WIDTH };
  if (points.length === 1) {
    const [point] = points;
    return {
      kind: "circle",
      x: point.x,
      y: point.y,
      r: 3,
      fill: { color: BALANCE_STYLE.contour, alpha: 0.95 },
    };
  }
  if (points.length === 2) return screenLine(points[0], points[1], stroke);
  if (points.length < 3) return null;
  const filled = screenArea(points) < 0;
  return polygon(
    points,
    filled
      ? { color: BALANCE_STYLE.contour, alpha: BALANCE_STYLE.contourFill }
      : undefined,
    stroke,
  );
}

/** Support points and centre of mass as screen-constant markers. */
function markers(
  view: ViewTransform,
  balance: BalanceOverlay,
): OverlayPrimitive[] {
  const primitives: OverlayPrimitive[] = [];
  const report = balance.report;
  if (!report) return primitives;
  for (const point of report.support_points) {
    const { x, y } = point.world;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const center = worldToScreen(view, point.world);
    primitives.push(
      circle(view, point.world, SUPPORT_RADIUS, {
        fill: { color: BALANCE_STYLE.support, alpha: 0.98 },
        stroke: { color: BALANCE_STYLE.ink, alpha: 0.9, width: 1.5 },
      }),
      screenLine(
        { x: center.x - SUPPORT_CROSS, y: center.y },
        { x: center.x + SUPPORT_CROSS, y: center.y },
        { color: BALANCE_STYLE.ink, alpha: 0.8, width: 1 },
      ),
      screenLine(
        { x: center.x, y: center.y - SUPPORT_CROSS },
        { x: center.x, y: center.y + SUPPORT_CROSS },
        { color: BALANCE_STYLE.ink, alpha: 0.8, width: 1 },
      ),
    );
  }
  const center = report.center_of_mass.center;
  if (!Number.isFinite(center.x) || !Number.isFinite(center.y)) return primitives;
  const at = worldToScreen(view, center);
  primitives.push(
    circle(view, center, CENTER_RADIUS, {
      stroke: { color: BALANCE_STYLE.center, alpha: 0.98, width: 2 },
    }),
    screenLine(
      { x: at.x - CENTER_CROSS, y: at.y },
      { x: at.x + CENTER_CROSS, y: at.y },
      { color: BALANCE_STYLE.center, alpha: 0.98, width: 2 },
    ),
    screenLine(
      { x: at.x, y: at.y - CENTER_CROSS },
      { x: at.x, y: at.y + CENTER_CROSS },
      { color: BALANCE_STYLE.center, alpha: 0.98, width: 2 },
    ),
    circle(view, center, 2.4, {
      fill: { color: BALANCE_STYLE.centerDot, alpha: 1 },
      stroke: { color: BALANCE_STYLE.ink, alpha: 0.9, width: 1 },
    }),
  );
  return primitives;
}

/**
 * Draw description for one balance overlay: silhouette rings first, then the
 * support and centre markers so a marker never hides under a contour.
 */
export function balanceOverlay(input: {
  view: ViewTransform;
  balance: BalanceOverlay;
}): OverlayDraw {
  const primitives: OverlayPrimitive[] = [];
  for (const contour of input.balance.silhouette) {
    const primitive = ring(input.view, contour);
    if (primitive) primitives.push(primitive);
  }
  primitives.push(...markers(input.view, input.balance));
  return { primitives, labels: [] };
}
