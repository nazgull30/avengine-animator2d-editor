// Path editing overlay and motion guide drawing.
//
// `path` describes an authored bone-path route: a start point, line and cubic
// segments, plus the anchors and control points the gizmo drags. `motion`
// describes the sampled speed path of the selected joint over the clip. Both
// are projected through the shared `ViewTransform`, so the anchors, controls
// and speed colours stay aligned with the artwork at any zoom or pan.

import type { MotionPath } from "../../motionPath.ts";
import type { BonePath } from "../../session/types.ts";
import {
  circle,
  line,
  polygon,
  polyline,
  rect,
  type OverlayPrimitive,
} from "./primitives.ts";
import {
  worldToScreen,
  type ScreenPoint,
  type ViewTransform,
  type WorldPoint,
} from "./transform.ts";
import type { OverlayDraw, OverlayLabel } from "./skeletal.ts";

export type PathStyle = {
  path: number;
  ink: number;
  curveWidth: number;
  controlWidth: number;
  anchorSize: number;
  controlRadius: number;
  motionWidth: number;
};

export const DEFAULT_PATH_STYLE: PathStyle = {
  path: 0xffbc68,
  ink: 0x18202d,
  curveWidth: 2,
  controlWidth: 1.5,
  anchorSize: 10,
  controlRadius: 5,
  motionWidth: 3,
};

/** Fixed subdivision keeps flattening deterministic and cheap. */
export const CURVE_STEPS = 16;

export type PathOverlayInput = {
  view: ViewTransform;
  path: BonePath["path"];
  /** Sampled speed path of the selected joint, when Motion analysis is on. */
  motion?: MotionPath;
  /** Handle id being dragged, e.g. "start" or "1 control1". */
  moving?: string;
  /** Live draft of the dragged point, substituted for the authored point. */
  draft?: WorldPoint;
  /** Cubic subdivisions; tests may raise it to compare against the analytic curve. */
  curveSteps?: number;
  style?: Partial<PathStyle>;
};

export function flattenCubic(
  start: WorldPoint,
  control1: WorldPoint,
  control2: WorldPoint,
  end: WorldPoint,
  steps = CURVE_STEPS,
): WorldPoint[] {
  const count = Math.max(1, Math.floor(steps));
  const points: WorldPoint[] = [start];
  for (let index = 1; index <= count; index++) {
    const t = index / count,
      u = 1 - t;
    const a = u * u * u,
      b = 3 * u * u * t,
      c = 3 * u * t * t,
      d = t * t * t;
    points.push({
      x: a * start.x + b * control1.x + c * control2.x + d * end.x,
      y: a * start.y + b * control1.y + c * control2.y + d * end.y,
    });
  }
  return points;
}

/** Every authored vertex of a path in draw order, with closed routes re-closed. */
export function flattenPath(
  path: BonePath["path"],
  steps = CURVE_STEPS,
): WorldPoint[] {
  const points: WorldPoint[] = [path.start];
  let previous = path.start;
  for (const segment of path.segments) {
    if (segment.kind === "cubic") {
      points.push(
        ...flattenCubic(
          previous,
          segment.control1,
          segment.control2,
          segment.to,
          steps,
        ).slice(1),
      );
    } else points.push(segment.to);
    previous = segment.to;
  }
  if (path.closed && points.length > 1) points.push(path.start);
  return points;
}

function pathHandlePoint(
  input: PathOverlayInput,
  key: string,
  point: WorldPoint,
): WorldPoint {
  return input.moving === key && input.draft ? input.draft : point;
}

export function pathPrimitives(input: PathOverlayInput): OverlayDraw {
  const style: PathStyle = { ...DEFAULT_PATH_STYLE, ...input.style };
  const { view, path } = input;
  const steps = input.curveSteps ?? CURVE_STEPS;
  const primitives: OverlayPrimitive[] = [];
  const labels: OverlayLabel[] = [];
  const start = pathHandlePoint(input, "start", path.start);
  const route: WorldPoint[] = [start];
  let previous = path.start;
  path.segments.forEach((segment, index) => {
    const key = `${index + 1} to`;
    const end = pathHandlePoint(input, key, segment.to);
    if (segment.kind === "cubic") {
      const control1 = pathHandlePoint(
          input,
          `${index + 1} control1`,
          segment.control1,
        ),
        control2 = pathHandlePoint(
          input,
          `${index + 1} control2`,
          segment.control2,
        );
      route.push(...flattenCubic(previous, control1, control2, end, steps).slice(1));
      primitives.push(
        line(view, control1, previous, {
          color: style.path,
          width: style.controlWidth,
          alpha: 0.7,
        }),
        line(view, control2, end, {
          color: style.path,
          width: style.controlWidth,
          alpha: 0.7,
        }),
        circle(view, control1, style.controlRadius * 0.8, {
          fill: { color: style.path },
          stroke: { color: style.ink, width: 1 },
        }),
        circle(view, control2, style.controlRadius * 0.8, {
          fill: { color: style.path },
          stroke: { color: style.ink, width: 1 },
        }),
      );
    } else route.push(end);
    previous = end;
  });
  primitives.push(
    polyline(view, route, { color: style.path, width: style.curveWidth }, !!path.closed),
  );
  // Anchors sit on top of the route so the start point is always grabbable.
  const anchors: { key: string; point: WorldPoint }[] = [
    { key: "start", point: path.start },
    ...path.segments.map((segment, index) => ({
      key: `${index + 1} to`,
      point: segment.to,
    })),
  ];
  for (const { key, point } of anchors) {
    primitives.push(
      rect(
        worldToScreen(view, pathHandlePoint(input, key, point)),
        style.anchorSize,
        style.anchorSize,
        {
          fill: { color: style.path, alpha: 0.85 },
          stroke: { color: style.ink, width: 1 },
        },
      ),
    );
  }
  return { primitives, labels };
}

function motionDots(
  view: ViewTransform,
  motion: MotionPath,
  style: PathStyle,
): OverlayPrimitive[] {
  const primitives: OverlayPrimitive[] = [];
  const points = motion.points ?? [];
  for (let index = 1; index < points.length; index++) {
    const previous = points[index - 1],
      point = points[index];
    primitives.push(
      polyline(
        view,
        [
          { x: previous.x, y: previous.y },
          { x: point.x, y: point.y },
        ],
        {
          color: point.color,
          width: style.motionWidth,
          alpha: 0.96,
        },
      ),
    );
  }
  points.forEach((point, index) => {
    const endpoint = index === 0 || index + 1 === points.length;
    primitives.push(
      circle(view, { x: point.x, y: point.y }, endpoint ? 4 : 2.3, {
        fill: { color: point.color, alpha: 0.98 },
        stroke: { color: style.ink, width: 1, alpha: 0.85 },
      }),
    );
  });
  return primitives;
}

/** Authored path plus its motion guide in one draw description. */
export function pathOverlay(input: PathOverlayInput): OverlayDraw {
  const style: PathStyle = { ...DEFAULT_PATH_STYLE, ...input.style };
  const draw = pathPrimitives(input);
  if (input.motion)
    draw.primitives.push(...motionDots(input.view, input.motion, style));
  return draw;
}

/** Sampled motion guide alone, without an authored path's anchors. */
export function motionOverlay(input: {
  view: ViewTransform;
  motion: MotionPath;
  style?: Partial<PathStyle>;
}): OverlayDraw {
  const style: PathStyle = { ...DEFAULT_PATH_STYLE, ...input.style };
  return {
    primitives: motionDots(input.view, input.motion, style),
    labels: [],
  };
}

/** Diamond marker used by direct motion-path points outside the playhead. */
export function directPointPrimitive(
  view: ViewTransform,
  point: WorldPoint,
  selected: boolean,
  style: Partial<PathStyle> = {},
): OverlayPrimitive {
  const resolved: PathStyle = { ...DEFAULT_PATH_STYLE, ...style };
  const center: ScreenPoint = worldToScreen(view, point);
  return polygon(
    [
      { x: center.x, y: center.y - 7 },
      { x: center.x + 7, y: center.y },
      { x: center.x, y: center.y + 7 },
      { x: center.x - 7, y: center.y },
    ],
    { color: selected ? resolved.path : resolved.ink },
    { color: resolved.ink, width: 1 },
  );
}
