// Renderer-independent draw primitives for editing overlays.
//
// A builder produces screen-space primitives from world-space input using the
// shared `ViewTransform`, so the same overlay description can feed the PixiJS
// stage today and a WebGPU overlay encoder later. Sizes are screen pixels:
// handles keep a constant radius while the artwork zooms.

import {
  worldToScreen,
  type ScreenPoint,
  type ViewTransform,
  type WorldPoint,
} from "./transform.ts";

export type LineCap = "butt" | "round" | "square";
export type LineJoin = "miter" | "round" | "bevel";

export type StrokeStyle = {
  color: number;
  alpha?: number;
  width?: number;
  cap?: LineCap;
  join?: LineJoin;
  /** Dash pattern in screen pixels; absent means a solid stroke. */
  dash?: readonly number[];
};

export type FillStyle = {
  color: number;
  alpha?: number;
};

/** A stroke style with every default resolved. */
export type Stroke = {
  color: number;
  alpha: number;
  width: number;
  cap: LineCap;
  join: LineJoin;
  dash?: readonly number[];
};

export type Fill = { color: number; alpha: number };

export type LinePrimitive = {
  kind: "line";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stroke: Stroke;
};

export type PolylinePrimitive = {
  kind: "polyline";
  points: ScreenPoint[];
  closed: boolean;
  stroke: Stroke;
};

export type PolygonPrimitive = {
  kind: "polygon";
  points: ScreenPoint[];
  fill?: Fill;
  stroke?: Stroke;
};

export type CirclePrimitive = {
  kind: "circle";
  x: number;
  y: number;
  r: number;
  fill?: Fill;
  stroke?: Stroke;
};

export type RectPrimitive = {
  kind: "rect";
  x: number;
  y: number;
  width: number;
  height: number;
  /** Corner radius, capped to half the shorter side. */
  rx: number;
  fill?: Fill;
  stroke?: Stroke;
};

export type OverlayPrimitive =
  | LinePrimitive
  | PolylinePrimitive
  | PolygonPrimitive
  | CirclePrimitive
  | RectPrimitive;

export function resolveStroke(style: StrokeStyle): Stroke {
  return {
    color: style.color,
    alpha: style.alpha ?? 1,
    width: style.width ?? 1,
    cap: style.cap ?? "round",
    join: style.join ?? "round",
    dash: style.dash,
  };
}

export function resolveFill(style: FillStyle): Fill {
  return { color: style.color, alpha: style.alpha ?? 1 };
}

export function line(
  view: ViewTransform,
  from: WorldPoint,
  to: WorldPoint,
  style: StrokeStyle,
): LinePrimitive {
  const a = worldToScreen(view, from),
    b = worldToScreen(view, to);
  return {
    kind: "line",
    x1: a.x,
    y1: a.y,
    x2: b.x,
    y2: b.y,
    stroke: resolveStroke(style),
  };
}

export function screenLine(
  from: ScreenPoint,
  to: ScreenPoint,
  style: StrokeStyle,
): LinePrimitive {
  return {
    kind: "line",
    x1: from.x,
    y1: from.y,
    x2: to.x,
    y2: to.y,
    stroke: resolveStroke(style),
  };
}

export function polyline(
  view: ViewTransform,
  points: readonly WorldPoint[],
  style: StrokeStyle,
  closed = false,
): PolylinePrimitive {
  return {
    kind: "polyline",
    points: points.map((point) => worldToScreen(view, point)),
    closed,
    stroke: resolveStroke(style),
  };
}

export function polygon(
  points: readonly ScreenPoint[],
  fill: FillStyle | undefined,
  stroke?: StrokeStyle,
): PolygonPrimitive {
  return {
    kind: "polygon",
    points: [...points],
    fill: fill ? resolveFill(fill) : undefined,
    stroke: stroke ? resolveStroke(stroke) : undefined,
  };
}

export function circle(
  view: ViewTransform,
  center: WorldPoint,
  radius: number,
  options: { fill?: FillStyle; stroke?: StrokeStyle } = {},
): CirclePrimitive {
  const point = worldToScreen(view, center);
  return {
    kind: "circle",
    x: point.x,
    y: point.y,
    r: Math.max(0, radius),
    fill: options.fill ? resolveFill(options.fill) : undefined,
    stroke: options.stroke ? resolveStroke(options.stroke) : undefined,
  };
}

export function rect(
  center: ScreenPoint,
  width: number,
  height: number,
  options: { rx?: number; fill?: FillStyle; stroke?: StrokeStyle } = {},
): RectPrimitive {
  return {
    kind: "rect",
    x: center.x - width / 2,
    y: center.y - height / 2,
    width,
    height,
    rx: Math.max(0, Math.min(options.rx ?? 0, Math.min(width, height) / 2)),
    fill: options.fill ? resolveFill(options.fill) : undefined,
    stroke: options.stroke ? resolveStroke(options.stroke) : undefined,
  };
}

/** Screen-space axis-aligned bounds of one primitive. */
export function primitiveBounds(primitive: OverlayPrimitive) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  const include = (point: ScreenPoint) => {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  };
  switch (primitive.kind) {
    case "line":
      include({ x: primitive.x1, y: primitive.y1 });
      include({ x: primitive.x2, y: primitive.y2 });
      break;
    case "polyline":
    case "polygon":
      primitive.points.forEach(include);
      break;
    case "circle":
      include({ x: primitive.x - primitive.r, y: primitive.y - primitive.r });
      include({ x: primitive.x + primitive.r, y: primitive.y + primitive.r });
      break;
    case "rect":
      include({ x: primitive.x, y: primitive.y });
      include({
        x: primitive.x + primitive.width,
        y: primitive.y + primitive.height,
      });
      break;
  }
  return { minX, minY, maxX, maxY };
}
