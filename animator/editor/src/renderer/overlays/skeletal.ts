// Skeletal editing overlay: bones, joints, world axes and the driven handles
// that the editor already exposes for translation, IK, look-at and foot locks.
//
// The builder is independent of PixiJS and of the stage component. It reads
// world coordinates from the caller and returns screen-space primitives, so a
// WebGPU overlay encoder and the existing PixiJS gizmo can draw the same
// description and remain aligned under zoom, pan and mirror.

import type { Handle } from "../../gizmo/pose.ts";
import {
  circle,
  line,
  polygon,
  polyline,
  rect,
  screenLine,
  type OverlayPrimitive,
} from "./primitives.ts";
import {
  worldToScreen,
  type ScreenPoint,
  type ViewTransform,
  type WorldPoint,
} from "./transform.ts";

export type OverlayHandleKind = Handle["kind"];

/** The fields an overlay needs from an editor handle; commands are not copied. */
export type SkeletalHandle = Pick<Handle, "id" | "kind" | "point" | "label"> &
  Partial<Pick<Handle, "link" | "blocked" | "proposed">>;

export type SkeletalBone = {
  id: string;
  from: WorldPoint;
  to: WorldPoint;
  selected?: boolean;
};

export type SkeletalJoint = {
  id: string;
  point: WorldPoint;
  selected?: boolean;
};

/** Text is data: the renderer measures the real font instead of guessing. */
export type OverlayLabel = {
  id: string;
  text: string;
  x: number;
  y: number;
  align: "start" | "middle" | "end";
};

export type OverlayDraw = {
  primitives: OverlayPrimitive[];
  labels: OverlayLabel[];
};

export type SkeletalStyle = {
  bone: number;
  boneSelected: number;
  joint: number;
  jointSelected: number;
  handle: number;
  ink: number;
  axis: number;
  boneWidth: number;
  jointRadius: number;
};

export const DEFAULT_SKELETAL_STYLE: SkeletalStyle = {
  bone: 0xdef4ff,
  boneSelected: 0x65ffcf,
  joint: 0xdef4ff,
  jointSelected: 0x65ffcf,
  handle: 0x65ffcf,
  ink: 0x18202d,
  axis: 0x2c3a4d,
  boneWidth: 2,
  jointRadius: 3.5,
};

// Screen-constant sizes, matching the current SVG gizmo.
const JOINT_ARM_GAP = 11;
const JOINT_ARM = 5;
const TARGET_RADIUS = 9;
const TARGET_ARM_GAP = 13;
const TARGET_ARM = 8;
const POLE_RADIUS = 10;
const ANCHOR_SIZE = 10;
const POINT_RADIUS = 7;
const CONTROL_RADIUS = 5;

export type SkeletalOverlayInput = {
  view: ViewTransform;
  bones?: readonly SkeletalBone[];
  joints?: readonly SkeletalJoint[];
  handles?: readonly SkeletalHandle[];
  /** Screen extent; when present the world X and Y axes are drawn across it. */
  extent?: { width: number; height: number };
  style?: Partial<SkeletalStyle>;
};

function diamond(center: ScreenPoint, radius: number): ScreenPoint[] {
  return [
    { x: center.x, y: center.y - radius },
    { x: center.x + radius, y: center.y },
    { x: center.x, y: center.y + radius },
    { x: center.x - radius, y: center.y },
  ];
}

function crosshair(
  center: ScreenPoint,
  gap: number,
  arm: number,
  color: number,
  width = 1.5,
): OverlayPrimitive[] {
  const style = { color, width, cap: "butt" as const };
  return [
    screenLine({ x: center.x - gap - arm, y: center.y }, { x: center.x - gap, y: center.y }, style),
    screenLine({ x: center.x + gap, y: center.y }, { x: center.x + gap + arm, y: center.y }, style),
    screenLine({ x: center.x, y: center.y - gap - arm }, { x: center.x, y: center.y - gap }, style),
    screenLine({ x: center.x, y: center.y + gap }, { x: center.x, y: center.y + gap + arm }, style),
  ];
}

function bonePrimitives(
  view: ViewTransform,
  bone: SkeletalBone,
  style: SkeletalStyle,
): OverlayPrimitive[] {
  const color = bone.selected ? style.boneSelected : style.bone;
  const start = worldToScreen(view, bone.from),
    end = worldToScreen(view, bone.to);
  const dx = end.x - start.x,
    dy = end.y - start.y,
    length = Math.hypot(dx, dy);
  const primitives: OverlayPrimitive[] = [
    polyline(view, [bone.from, bone.to], { color, width: style.boneWidth }),
  ];
  if (length < 1e-6) return primitives;
  // A screen-sized arrowhead keeps the bone direction readable at any zoom.
  const ux = dx / length,
    uy = dy / length,
    back = 9,
    half = 4.5;
  primitives.push(
    polygon(
      [
        end,
        { x: end.x - ux * back + uy * half, y: end.y - uy * back - ux * half },
        { x: end.x - ux * back - uy * half, y: end.y - uy * back + ux * half },
      ],
      { color, alpha: 0.9 },
    ),
  );
  return primitives;
}

function jointPrimitives(
  view: ViewTransform,
  joint: SkeletalJoint,
  style: SkeletalStyle,
): OverlayPrimitive[] {
  const color = joint.selected ? style.jointSelected : style.joint;
  const center = worldToScreen(view, joint.point);
  return [
    circle(view, joint.point, style.jointRadius, {
      fill: { color },
      stroke: { color: style.ink, width: 1 },
    }),
    ...crosshair(center, JOINT_ARM_GAP, JOINT_ARM, color),
  ];
}

function handlePrimitives(
  view: ViewTransform,
  handle: SkeletalHandle,
  style: SkeletalStyle,
  primitives: OverlayPrimitive[],
  labels: OverlayLabel[],
): void {
  const point = worldToScreen(view, handle.point);
  const color = style.handle;
  if (handle.link) {
    primitives.push(
      line(view, handle.point, handle.link, { color, width: 1, alpha: 0.6 }),
    );
  }
  switch (handle.kind) {
    case "joint":
      primitives.push(...crosshair(point, JOINT_ARM_GAP, JOINT_ARM, color));
      return;
    case "target":
    case "aim":
    case "lock": {
      primitives.push(
        circle(view, handle.point, TARGET_RADIUS, {
          stroke: { color, width: 1.5 },
        }),
        ...crosshair(point, TARGET_ARM_GAP, TARGET_ARM, color),
        circle(view, handle.point, 2, { fill: { color } }),
      );
      labels.push({
        id: handle.id,
        text: handle.kind === "aim" ? "Look at" : handle.kind === "lock" ? "Lock" : "Target",
        x: point.x + 38,
        y: point.y,
        align: "middle",
      });
      return;
    }
    case "pole": {
      const dashed = !!handle.proposed;
      primitives.push(
        polygon(diamond(point, POLE_RADIUS), undefined, {
          color,
          width: 1.5,
          dash: dashed ? [4, 2] : undefined,
        }),
        screenLine(
          { x: point.x - 4, y: point.y },
          { x: point.x + 4, y: point.y },
          { color, width: 1 },
        ),
        screenLine(
          { x: point.x, y: point.y - 4 },
          { x: point.x, y: point.y + 4 },
          { color, width: 1 },
        ),
      );
      labels.push({
        id: handle.id,
        text: dashed ? "+ Pole" : "Pole",
        x: point.x - 52,
        y: point.y,
        align: "middle",
      });
      return;
    }
    case "anchor":
      primitives.push(
        rect(point, ANCHOR_SIZE, ANCHOR_SIZE, {
          fill: { color, alpha: 0.85 },
          stroke: { color: style.ink, width: 1 },
        }),
      );
      return;
    case "point":
      primitives.push(
        polygon(diamond(point, POINT_RADIUS), { color }, {
          color: style.ink,
          width: 1,
        }),
      );
      return;
    case "control":
      primitives.push(
        circle(view, handle.point, CONTROL_RADIUS, {
          fill: { color },
          stroke: { color: style.ink, width: 1 },
        }),
      );
      return;
    default: {
      // A new editor handle kind must get an overlay shape before it ships.
      const unknown: never = handle.kind;
      return unknown;
    }
  }
}

function axisPrimitives(
  view: ViewTransform,
  extent: { width: number; height: number },
  style: SkeletalStyle,
): OverlayPrimitive[] {
  const origin = worldToScreen(view, { x: 0, y: 0 });
  const stroke = { color: style.axis, width: 1 };
  return [
    screenLine({ x: 0, y: origin.y }, { x: extent.width, y: origin.y }, stroke),
    screenLine({ x: origin.x, y: 0 }, { x: origin.x, y: extent.height }, stroke),
  ];
}

export function skeletalOverlay(input: SkeletalOverlayInput): OverlayDraw {
  const style: SkeletalStyle = { ...DEFAULT_SKELETAL_STYLE, ...input.style };
  const primitives: OverlayPrimitive[] = [];
  const labels: OverlayLabel[] = [];
  if (input.extent) primitives.push(...axisPrimitives(input.view, input.extent, style));
  for (const bone of input.bones ?? [])
    primitives.push(...bonePrimitives(input.view, bone, style));
  for (const joint of input.joints ?? [])
    primitives.push(...jointPrimitives(input.view, joint, style));
  for (const handle of input.handles ?? [])
    handlePrimitives(input.view, handle, style, primitives, labels);
  return { primitives, labels };
}
