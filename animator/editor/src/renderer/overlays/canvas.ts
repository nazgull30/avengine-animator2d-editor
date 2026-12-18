// Renderer-independent Canvas2D painter for editing overlays.
//
// The builders in this folder return plain screen-space primitives and label
// data. This module is the single place that turns one such description into
// canvas drawing commands, so a Canvas2D surface (a preview, an isolated test,
// or a fallback layer) draws exactly the same bones, paths, mesh wireframes and
// labels as the PixiJS gizmo, without a second projection.
//
// Two responsibilities live here and nowhere else:
// - device-pixel scaling: the painter and `fitOverlayCanvas` apply one
//   `devicePixelRatio` transform, so CSS sizes stay exact on a high-DPI
//   surface and primitives keep their screen-pixel widths and radii.
// - label metrics: label boxes come from the target context's real
//   `measureText` output, never from an estimated character width. Labels stay
//   crisp because their font size is expressed in CSS pixels inside the scaled
//   transform.

import { hexColor } from "../../motionPath.ts";
import type {
  CirclePrimitive,
  Fill,
  LinePrimitive,
  OverlayPrimitive,
  PolygonPrimitive,
  RectPrimitive,
  Stroke,
} from "./primitives.ts";
import type { OverlayLabel } from "./skeletal.ts";

const TAU = Math.PI * 2;

function usableRatio(ratio: number | undefined) {
  return typeof ratio === "number" && Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
}

function applyStroke(ctx: CanvasRenderingContext2D, stroke: Stroke) {
  ctx.strokeStyle = hexColor(stroke.color);
  ctx.lineWidth = Math.max(0, stroke.width);
  ctx.lineCap = stroke.cap;
  ctx.lineJoin = stroke.join;
  // Clearing the dash keeps one primitive's pattern out of the next one.
  ctx.setLineDash(stroke.dash ? [...stroke.dash] : []);
}

function applyFill(ctx: CanvasRenderingContext2D, fill: Fill) {
  ctx.fillStyle = hexColor(fill.color);
  ctx.globalAlpha = fill.alpha;
}

function traceLine(ctx: CanvasRenderingContext2D, primitive: LinePrimitive) {
  ctx.beginPath();
  ctx.moveTo(primitive.x1, primitive.y1);
  ctx.lineTo(primitive.x2, primitive.y2);
}

function tracePoints(
  ctx: CanvasRenderingContext2D,
  points: readonly { x: number; y: number }[],
  closed: boolean,
) {
  ctx.beginPath();
  points.forEach((point, index) => {
    if (index === 0) ctx.moveTo(point.x, point.y);
    else ctx.lineTo(point.x, point.y);
  });
  if (closed) ctx.closePath();
}

type RectShape = Pick<RectPrimitive, "x" | "y" | "width" | "height"> & { rx: number };

function traceRect(ctx: CanvasRenderingContext2D, primitive: RectShape) {
  ctx.beginPath();
  if (primitive.rx > 0 && typeof ctx.roundRect === "function")
    ctx.roundRect(
      primitive.x,
      primitive.y,
      primitive.width,
      primitive.height,
      primitive.rx,
    );
  else ctx.rect(primitive.x, primitive.y, primitive.width, primitive.height);
}

/** Draw one primitive in the painter's CSS-pixel coordinate space. */
function paintPrimitive(ctx: CanvasRenderingContext2D, primitive: OverlayPrimitive) {
  ctx.globalAlpha = 1;
  switch (primitive.kind) {
    case "line": {
      traceLine(ctx, primitive);
      applyStroke(ctx, primitive.stroke);
      ctx.globalAlpha = primitive.stroke.alpha;
      ctx.stroke();
      break;
    }
    case "polyline": {
      tracePoints(ctx, primitive.points, primitive.closed);
      applyStroke(ctx, primitive.stroke);
      ctx.globalAlpha = primitive.stroke.alpha;
      ctx.stroke();
      break;
    }
    case "polygon": {
      paintPolygon(ctx, primitive);
      break;
    }
    case "circle": {
      paintCircle(ctx, primitive);
      break;
    }
    case "rect": {
      paintRect(ctx, primitive);
      break;
    }
  }
  ctx.globalAlpha = 1;
}

function paintPolygon(ctx: CanvasRenderingContext2D, primitive: PolygonPrimitive) {
  tracePoints(ctx, primitive.points, true);
  if (primitive.fill) {
    applyFill(ctx, primitive.fill);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  if (primitive.stroke) {
    applyStroke(ctx, primitive.stroke);
    ctx.globalAlpha = primitive.stroke.alpha;
    ctx.stroke();
  }
}

function paintCircle(ctx: CanvasRenderingContext2D, primitive: CirclePrimitive) {
  ctx.beginPath();
  ctx.arc(primitive.x, primitive.y, primitive.r, 0, TAU);
  if (primitive.r <= 0) return;
  if (primitive.fill) {
    applyFill(ctx, primitive.fill);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  if (primitive.stroke) {
    applyStroke(ctx, primitive.stroke);
    ctx.globalAlpha = primitive.stroke.alpha;
    ctx.stroke();
  }
}

function paintRect(ctx: CanvasRenderingContext2D, primitive: RectPrimitive) {
  traceRect(ctx, primitive);
  if (primitive.fill) {
    applyFill(ctx, primitive.fill);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  if (primitive.stroke) {
    applyStroke(ctx, primitive.stroke);
    ctx.globalAlpha = primitive.stroke.alpha;
    ctx.stroke();
  }
}

export type OverlayLabelStyle = {
  /** Full CSS font shorthand, in CSS pixels. */
  font: string;
  /** Text colour as a packed 0xRRGGBB value. */
  color: number;
  /** Backdrop colour behind the text. */
  background: number;
  backgroundAlpha: number;
  /** Backdrop corner radius in screen pixels. */
  radius: number;
  paddingX: number;
  paddingY: number;
};

export const DEFAULT_OVERLAY_LABEL_STYLE: OverlayLabelStyle = {
  font: "600 11px ui-sans-serif, system-ui, sans-serif",
  color: 0xefeff5,
  background: 0x18202d,
  backgroundAlpha: 0.82,
  radius: 4,
  paddingX: 5,
  paddingY: 3,
};

export type OverlayCanvasOptions = {
  /**
   * Device pixel ratio of the target canvas. The painter multiplies the whole
   * transform by it, so primitives and labels stay in CSS pixels.
   */
  ratio?: number;
  label?: Partial<OverlayLabelStyle>;
  /**
   * Real font measurement, defaulting to `ctx.measureText`. Tests can inject a
   * deterministic metrics object for a headless recording context.
   */
  measureText?: (text: string) => TextMetrics;
};

/** One label as the painter placed it, in CSS pixels. */
export type PaintedLabel = {
  id: string;
  text: string;
  align: OverlayLabel["align"];
  /** Anchor point from the draw description. */
  x: number;
  y: number;
  /** Measured advance width of the text. */
  width: number;
  /** Measured ascent and descent above and below the baseline. */
  ascent: number;
  descent: number;
  /** Backdrop rectangle, vertically centred on `y`. */
  box: { x: number; y: number; width: number; height: number };
};

/** Any draw description: skeletal/path `OverlayDraw` or mesh `MeshOverlay`. */
export type OverlayCanvasDraw = {
  primitives: readonly OverlayPrimitive[];
  labels?: readonly OverlayLabel[];
};

export type OverlayPaintResult = {
  /** Number of primitives drawn, so a caller can confirm the description. */
  primitives: number;
  labels: PaintedLabel[];
};

function measurement(
  metrics: TextMetrics,
  fallbackHeight: number,
): { width: number; ascent: number; descent: number } {
  const ascent =
    metrics.actualBoundingBoxAscent ||
    metrics.fontBoundingBoxAscent ||
    Math.max(0, fallbackHeight * 0.78);
  const descent =
    metrics.actualBoundingBoxDescent ||
    metrics.fontBoundingBoxDescent ||
    Math.max(0, fallbackHeight * 0.22);
  return { width: Math.max(0, metrics.width), ascent, descent };
}

function paintLabel(
  ctx: CanvasRenderingContext2D,
  label: OverlayLabel,
  style: OverlayLabelStyle,
  measureText: (text: string) => TextMetrics,
): PaintedLabel {
  const { width, ascent, descent } = measurement(measureText(label.text), 11);
  const height = ascent + descent;
  const left =
    label.align === "middle"
      ? label.x - width / 2
      : label.align === "end"
        ? label.x - width
        : label.x;
  const box = {
    x: left - style.paddingX,
    y: label.y - height / 2 - style.paddingY,
    width: width + style.paddingX * 2,
    height: height + style.paddingY * 2,
  };
  if (label.text.length === 0) return { ...label, width, ascent, descent, box };
  // The backdrop uses the measured box, so padding never clips a real glyph.
  traceRect(ctx, { ...box, rx: style.radius });
  applyFill(ctx, { color: style.background, alpha: style.backgroundAlpha });
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = hexColor(style.color);
  ctx.font = style.font;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(label.text, left, box.y + style.paddingY + ascent);
  return { ...label, width, ascent, descent, box };
}

/**
 * Paint one overlay description in CSS pixels. The context transform is saved
 * and restored, so the caller's own camera or clip is preserved.
 */
export function paintOverlay(
  ctx: CanvasRenderingContext2D,
  draw: OverlayCanvasDraw,
  options: OverlayCanvasOptions = {},
): OverlayPaintResult {
  const ratio = usableRatio(options.ratio);
  const style: OverlayLabelStyle = { ...DEFAULT_OVERLAY_LABEL_STYLE, ...options.label };
  ctx.save();
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  for (const primitive of draw.primitives) paintPrimitive(ctx, primitive);
  const labels: PaintedLabel[] = [];
  const pending = draw.labels ?? [];
  if (pending.length > 0) {
    ctx.font = style.font;
    ctx.textBaseline = "alphabetic";
    const measureText = options.measureText ?? ((text: string) => ctx.measureText(text));
    for (const label of pending) labels.push(paintLabel(ctx, label, style, measureText));
  }
  ctx.restore();
  return { primitives: draw.primitives.length, labels };
}

export type OverlaySurface = {
  /** CSS size the canvas is presented at. */
  cssWidth: number;
  cssHeight: number;
  ratio: number;
  /** Backing-store size in device pixels. */
  deviceWidth: number;
  deviceHeight: number;
};

/**
 * Size a canvas backing store for one device-pixel ratio and clear it. The CSS
 * box stays exactly in layout pixels, so a high-DPI surface adds detail instead
 * of scaling the overlay.
 */
export function fitOverlayCanvas(
  canvas: HTMLCanvasElement,
  cssWidth: number,
  cssHeight: number,
  ratio = 1,
): OverlaySurface {
  const factor = usableRatio(ratio);
  const width = Math.max(1, Math.round(cssWidth));
  const height = Math.max(1, Math.round(cssHeight));
  const deviceWidth = Math.max(1, Math.round(width * factor));
  const deviceHeight = Math.max(1, Math.round(height * factor));
  canvas.width = deviceWidth;
  canvas.height = deviceHeight;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, deviceWidth, deviceHeight);
  }
  return { cssWidth: width, cssHeight: height, ratio: factor, deviceWidth, deviceHeight };
}
