// Pure silhouette and balance overlay helpers shared by the stage renderer and
// the headless model tests. Balance numbers and failures come from the runtime;
// this module derives the visible rendered silhouette from extracted alpha
// pixels and formats the result for the legend.
import type { BalanceReport } from "./session/types";
import type { StageSample } from "./sampleStage";

export type OverlayPoint = { x: number; y: number };
export type OverlayContour = OverlayPoint[];

export type BalanceOverlay = {
  /** Rendered outer contours and holes in document space (Y-up). Outer rings are counter-clockwise, holes clockwise. */
  silhouette: OverlayContour[];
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

function dist2(a: OverlayPoint, b: OverlayPoint) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

function segmentDistance(point: OverlayPoint, a: OverlayPoint, b: OverlayPoint) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  if (!length2) return Math.sqrt(dist2(point, a));
  const t = Math.max(
    0,
    Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2),
  );
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
}

function simplifyOpen(points: OverlayPoint[], tolerance: number): OverlayPoint[] {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [start, end] = stack.pop()!;
    let maxDistance = tolerance;
    let index = -1;
    for (let i = start + 1; i < end; i++) {
      const distance = segmentDistance(points[i], points[start], points[end]);
      if (distance > maxDistance) {
        maxDistance = distance;
        index = i;
      }
    }
    if (index >= 0) {
      keep[index] = 1;
      stack.push([start, index], [index, end]);
    }
  }
  return points.filter((_, index) => keep[index] === 1);
}

function simplifyClosed(points: OverlayPoint[], tolerance: number): OverlayPoint[] {
  if (points.length <= 3) return points;
  let far = 1;
  let maxDistance = -1;
  for (let index = 1; index < points.length; index++) {
    const distance = dist2(points[0], points[index]);
    if (distance > maxDistance) {
      maxDistance = distance;
      far = index;
    }
  }
  if (maxDistance <= 0) return [];
  const first = simplifyOpen(points.slice(0, far + 1), tolerance);
  const second = simplifyOpen([...points.slice(far), points[0]], tolerance);
  return [...first.slice(0, -1), ...second.slice(0, -1)];
}

function pixelArea(points: readonly OverlayPoint[]) {
  let area = 0;
  for (let index = 0; index < points.length; index++) {
    const a = points[index];
    const b = points[(index + 1) % points.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}

const ALPHA_THRESHOLD = 16;
// Screen-space directions in clockwise order: east, south, west, north. Each
// boundary edge keeps the filled pixel on its right.
const DIRECTIONS = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
] as const;

type Edge = {
  from: number;
  to: number;
  dir: number;
  used: boolean;
};

/**
 * Trace the boundaries of an alpha mask into closed pixel-corner contours.
 * Concave corners, holes and disconnected islands all become separate rings.
 */
export function traceAlphaContours(
  alpha: ArrayLike<number>,
  width: number,
  height: number,
  tolerance = 0.5,
): OverlayContour[] {
  if (!(width > 0 && height > 0)) return [];
  const filled = (x: number, y: number) =>
    x >= 0 &&
    x < width &&
    y >= 0 &&
    y < height &&
    alpha[y * width + x] >= ALPHA_THRESHOLD;
  const stride = width + 1;
  const vertex = (x: number, y: number) => y * stride + x;
  const vertexPoint = (id: number): OverlayPoint => ({
    x: id % stride,
    y: Math.floor(id / stride),
  });
  const edges = new Map<number, Edge>();
  function addEdge(x: number, y: number, dir: number) {
    const [dx, dy] = DIRECTIONS[dir];
    const from = vertex(x, y);
    const to = vertex(x + dx, y + dy);
    edges.set(from * 4 + dir, { from, to, dir, used: false });
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!filled(x, y)) continue;
      if (!filled(x, y - 1)) addEdge(x, y, 0);
      if (!filled(x + 1, y)) addEdge(x + 1, y, 1);
      if (!filled(x, y + 1)) addEdge(x + 1, y + 1, 2);
      if (!filled(x - 1, y)) addEdge(x, y + 1, 3);
    }
  }
  const outgoing = new Map<number, Edge[]>();
  for (const edge of edges.values()) {
    const list = outgoing.get(edge.from);
    if (list) list.push(edge);
    else outgoing.set(edge.from, [edge]);
  }
  const contours: OverlayContour[] = [];
  for (const start of edges.values()) {
    if (start.used) continue;
    const corners: OverlayPoint[] = [];
    let edge: Edge | undefined = start;
    let guard = edges.size + 1;
    while (edge && guard-- > 0) {
      edge.used = true;
      corners.push(vertexPoint(edge.from));
      const candidates = outgoing.get(edge.to) ?? [];
      // Prefer the sharpest right turn, closing the current ring before
      // joining another component that only touches at a corner.
      let next: Edge | undefined;
      for (const dir of [
        (edge.dir + 1) % 4,
        edge.dir,
        (edge.dir + 3) % 4,
        (edge.dir + 2) % 4,
      ]) {
        next = candidates.find((candidate) => !candidate.used && candidate.dir === dir);
        if (next) break;
      }
      edge = next;
    }
    if (corners.length < 4 || Math.abs(pixelArea(corners)) < 0.5) continue;
    const simplified = simplifyClosed(corners, tolerance);
    const ring = simplified.length >= 3 ? simplified : corners;
    if (ring.length >= 3) contours.push(ring);
  }
  return contours;
}

/**
 * Convert extracted RGBA pixels for a scene-space frame into document-space
 * silhouette contours. Scene Y is negated because document space is Y-up, and
 * reversing the traced rings puts outer contours counter-clockwise.
 */
export function outlineFromPixels(
  pixels: ArrayLike<number>,
  width: number,
  height: number,
  frame: { x: number; y: number; width: number; height: number },
): OverlayContour[] {
  if (!(width > 0 && height > 0)) return [];
  const alpha = new Uint8Array(width * height);
  for (let index = 0; index < alpha.length; index++) {
    alpha[index] = pixels[index * 4 + 3] ?? 0;
  }
  const scaleX = frame.width / width;
  const scaleY = frame.height / height;
  return traceAlphaContours(alpha, width, height)
    .map((contour) =>
      contour
        .map((point) => ({
          x: frame.x + point.x * scaleX,
          y: -(frame.y + point.y * scaleY),
        }))
        .reverse(),
    )
    .filter((contour) => contour.length >= 3 && contour.every(finite));
}

function hasVisibleGeometry(sample: StageSample): boolean {
  const slots = new Map(sample.slots.map((slot) => [slot.id, slot]));
  return sample.drawables.some((drawable) => {
    if (!slots.get(drawable.slot)?.visible) return false;
    const kind = drawable.kind;
    if (kind.kind === "mesh" || kind.kind === "linked_mesh") {
      const mesh = sample.meshes?.find(
        (candidate) =>
          candidate.attachment === drawable.attachment_id &&
          candidate.slot === drawable.slot,
      );
      return !!mesh && mesh.positions.length > 0;
    }
    if (kind.kind === "polygon")
      return kind.points.length > 0 && kind.points.every(finite);
    if (kind.kind === "circle")
      return Number.isFinite(kind.radius) && kind.radius > 0;
    return (
      Number.isFinite(kind.size.x) &&
      Number.isFinite(kind.size.y) &&
      kind.size.x > 0 &&
      kind.size.y > 0
    );
  });
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** Build the truthful overlay model for one selected frame. */
export function buildBalanceOverlay(
  sample: StageSample,
  loadBalance: () => BalanceReport,
): BalanceOverlay {
  const result: BalanceOverlay = {
    silhouette: [],
    silhouetteError: hasVisibleGeometry(sample)
      ? undefined
      : "Silhouette unavailable: no visible geometry",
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
