// Pure silhouette and balance overlay helpers shared by the stage renderer and
// the headless model tests. Balance numbers and failures come from the runtime;
// this module only derives the visible outer silhouette from already sampled
// drawable geometry and formats the result for the legend.
import type { BalanceReport } from "./session/types";
import type { StageSample } from "./sampleStage";

export type OverlayPoint = { x: number; y: number };

export type BalanceOverlay = {
  /** Counter-clockwise outer silhouette in document space (Y-up). */
  silhouette: OverlayPoint[];
  silhouetteError?: string;
  report?: BalanceReport;
  balanceError?: string;
};

const finite = (point: OverlayPoint) =>
  Number.isFinite(point.x) && Number.isFinite(point.y);

/** Convex hull in counter-clockwise order, matching the runtime's hull style. */
export function convexHull(points: readonly OverlayPoint[]): OverlayPoint[] {
  const sorted = points
    .filter(finite)
    .map(({ x, y }) => ({ x, y }))
    .sort((a, b) => a.x - b.x || a.y - b.y);
  const unique = sorted.filter(
    (point, index) =>
      index === 0 ||
      point.x !== sorted[index - 1].x ||
      point.y !== sorted[index - 1].y,
  );
  if (unique.length <= 2) return unique;
  const cross = (origin: OverlayPoint, a: OverlayPoint, b: OverlayPoint) =>
    (a.x - origin.x) * (b.y - origin.y) -
    (a.y - origin.y) * (b.x - origin.x);
  const lower: OverlayPoint[] = [];
  for (const point of unique) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0
    )
      lower.pop();
    lower.push(point);
  }
  const upper: OverlayPoint[] = [];
  for (const point of unique.slice().reverse()) {
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0
    )
      upper.pop();
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function transform(
  matrix: StageSample["drawables"][number]["attachment_world"],
  point: OverlayPoint,
): OverlayPoint {
  return {
    x: matrix.m11 * point.x + matrix.m12 * point.y + matrix.tx,
    y: matrix.m21 * point.x + matrix.m22 * point.y + matrix.ty,
  };
}

function shapePoints(sample: StageSample, drawable: StageSample["drawables"][number]) {
  const { kind, attachment_world: world, pivot, slot, attachment_id } = drawable;
  if (kind.kind === "mesh" || kind.kind === "linked_mesh") {
    const mesh = sample.meshes?.find(
      (candidate) =>
        candidate.attachment === attachment_id && candidate.slot === slot,
    );
    return mesh?.positions ?? [];
  }
  switch (kind.kind) {
    case "circle": {
      // Enough samples to keep the clipped outline visually round at stage zoom.
      const points: OverlayPoint[] = [];
      for (let index = 0; index < 32; index++) {
        const angle = (index / 32) * Math.PI * 2;
        points.push(
          transform(world, {
            x: Math.cos(angle) * kind.radius,
            y: Math.sin(angle) * kind.radius,
          }),
        );
      }
      return points;
    }
    case "polygon":
      return kind.points.map((point) => transform(world, point));
    case "rect": {
      const { x, y } = kind.size;
      return [
        { x: -x / 2, y: -y / 2 },
        { x: x / 2, y: -y / 2 },
        { x: x / 2, y: y / 2 },
        { x: -x / 2, y: y / 2 },
      ].map((point) => transform(world, point));
    }
    case "image": {
      // Images are centered at their pivot and drawn as a sized rectangle; the
      // stage shifts the sprite by the pivot offset, so match that placement.
      const { x, y } = kind.size;
      const cx = -pivot.offset.x;
      const cy = -pivot.offset.y;
      return [
        { x: cx - x / 2, y: cy - y / 2 },
        { x: cx + x / 2, y: cy - y / 2 },
        { x: cx + x / 2, y: cy + y / 2 },
        { x: cx - x / 2, y: cy + y / 2 },
      ].map((point) => transform(world, point));
    }
  }
}

/** Derive the outer silhouette of the visible, evaluated drawables. */
export function silhouetteOutline(sample: StageSample): OverlayPoint[] {
  const slots = new Map(sample.slots.map((slot) => [slot.id, slot]));
  const points: OverlayPoint[] = [];
  for (const drawable of sample.drawables) {
    if (!slots.get(drawable.slot)?.visible) continue;
    const source = shapePoints(sample, drawable);
    for (const point of source) if (finite(point)) points.push(point);
  }
  return convexHull(points);
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** Build the truthful overlay model for one selected frame. */
export function buildBalanceOverlay(
  sample: StageSample,
  loadBalance: () => BalanceReport,
): BalanceOverlay {
  const silhouette = silhouetteOutline(sample);
  const result: BalanceOverlay = {
    silhouette,
    silhouetteError:
      silhouette.length === 0
        ? "Silhouette unavailable: no visible geometry"
        : undefined,
  };
  try {
    result.report = loadBalance();
  } catch (error) {
    result.balanceError = `Balance unavailable: ${message(error)}`;
  }
  return result;
}

export function balanceRelationLabel(
  relation: BalanceReport["relation"],
): string {
  return relation === "inside"
    ? "Inside"
    : relation === "boundary"
      ? "Boundary"
      : "Outside";
}

export function formatOverlayNumber(value: number) {
  if (!Number.isFinite(value)) return "—";
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

export function formatOverlayPoint(point: OverlayPoint) {
  return `(${formatOverlayNumber(point.x)}, ${formatOverlayNumber(point.y)})`;
}

export function formatBalanceDistance(report: BalanceReport) {
  const value = Math.abs(report.signed_distance);
  if (report.relation === "boundary") return "on boundary";
  return `${report.relation === "inside" ? "margin" : "gap"} ${formatOverlayNumber(value)} u`;
}
