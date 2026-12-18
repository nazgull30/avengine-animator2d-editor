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
 * One clean capture's pixel-to-document mapping.
 *
 * `unit` is capture pixels per document unit, `originX`/`originY` the capture
 * pixel of the document origin before the renderer's single Y flip, and
 * `height` the target height that flip uses. The capture camera is built from
 * the same numbers, so a traced ring and the artwork it came from share one
 * document-space frame.
 */
export type CaptureOutlineView = {
  readonly unit: number;
  readonly originX: number;
  readonly originY: number;
  readonly height: number;
};

/**
 * Convert one clean capture's RGBA pixels into document-space contours.
 *
 * The attribution of the target matches the renderer: columns grow from
 * `originX`, rows are flipped around the target `height`, and document Y stays
 * Y-up. Reversing the traced rings puts outer contours counter-clockwise and
 * leaves a transparent hole clockwise, so the overlay paints the hole unfilled
 * exactly like it did when the PixiJS stage read its own pixels back.
 */
export function outlineFromCapturePixels(
  pixels: ArrayLike<number>,
  width: number,
  height: number,
  view: CaptureOutlineView,
): OverlayContour[] {
  if (!(width > 0 && height > 0)) return [];
  if (!(view.unit > 0) || !Number.isFinite(view.unit)) return [];
  const alpha = new Uint8Array(width * height);
  for (let index = 0; index < alpha.length; index++) {
    alpha[index] = pixels[index * 4 + 3] ?? 0;
  }
  return traceAlphaContours(alpha, width, height)
    .map((contour) =>
      contour
        .map((point) => ({
          x: (point.x - view.originX) / view.unit,
          y: (view.height - point.y - view.originY) / view.unit,
        }))
        .reverse(),
    )
    .filter((contour) => contour.length >= 3 && contour.every(finite));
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

const CIRCLE_SEGMENTS = 32;

/** Largest side a silhouette portrait asks an offscreen target for. */
export const MAX_SILHOUETTE_SIDE = 512;

/** Two pixels of margin keep an outer stroke off the target edge. */
const SILHOUETTE_MARGIN = 2;

/** Smallest accepted portrait side; a capture target needs at least one pixel. */
const SILHOUETTE_MIN_SIDE = 8;

/** One document-space camera for a silhouette portrait. */
export type SilhouetteCapture = {
  readonly width: number;
  readonly height: number;
  /** Capture camera that frames the bounds inside the target. */
  readonly camera: { scale: number; origin_px: [number, number] };
  /** Mapping from target pixels back to document space. */
  readonly view: CaptureOutlineView;
};

/**
 * Frame one document-space box through the clean capture camera.
 *
 * The portrait shows the whole pose and at most `maxSide` on its longer axis.
 * `scale` is target pixels per project unit before the document's own
 * `pixels_per_unit`: the renderer multiplies that in, so the camera keeps the
 * artwork at one exact size independent of the project's unit.
 */
export function silhouetteCapture(
  bounds: OverlayBounds,
  pixels_per_unit: number,
  maxSide = MAX_SILHOUETTE_SIDE,
): SilhouetteCapture {
  const unit = Number.isFinite(pixels_per_unit) && pixels_per_unit > 0
    ? pixels_per_unit
    : 1;
  const safe = (value: number) => (Number.isFinite(value) ? value : 0);
  const side = Math.max(SILHOUETTE_MIN_SIDE, Math.round(safe(maxSide)));
  const spanX = Math.max(Math.abs(safe(bounds.maxX) - safe(bounds.minX)) * unit, 1e-3);
  const spanY = Math.max(Math.abs(safe(bounds.maxY) - safe(bounds.minY)) * unit, 1e-3);
  const factor =
    Math.max(SILHOUETTE_MIN_SIDE - SILHOUETTE_MARGIN * 2, side - SILHOUETTE_MARGIN * 2) /
    Math.max(spanX, spanY);
  const width = Math.min(
    side,
    Math.max(SILHOUETTE_MIN_SIDE, Math.ceil(spanX * factor) + SILHOUETTE_MARGIN * 2),
  );
  const height = Math.min(
    side,
    Math.max(SILHOUETTE_MIN_SIDE, Math.ceil(spanY * factor) + SILHOUETTE_MARGIN * 2),
  );
  const originX = SILHOUETTE_MARGIN - safe(bounds.minX) * unit * factor;
  const originY = height - SILHOUETTE_MARGIN - safe(bounds.maxY) * unit * factor;
  return {
    width,
    height,
    camera: { scale: factor, origin_px: [originX, originY] },
    view: { unit: unit * factor, originX, originY, height },
  };
}

type Affine = {
  m11: number;
  m12: number;
  m21: number;
  m22: number;
  tx: number;
  ty: number;
};

/** Signed area of one ring; positive is counter-clockwise in document space. */
export function ringArea(points: readonly OverlayPoint[]): number {
  let area = 0;
  for (let index = 0; index < points.length; index++) {
    const a = points[index];
    const b = points[(index + 1) % points.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}

/** One ring oriented so its area is positive, i.e. an outer contour. */
function outerRing(points: OverlayContour): OverlayContour {
  return ringArea(points) < 0 ? [...points].reverse() : points;
}

/** One shape's outline in its own attachment space; a mesh has none here. */
function localOutline(
  kind: StageSample["drawables"][number]["kind"],
): OverlayContour {
  switch (kind.kind) {
    case "rect":
    case "image": {
      const x = Math.abs(kind.size.x) / 2;
      const y = Math.abs(kind.size.y) / 2;
      return [
        { x: -x, y: -y },
        { x, y: -y },
        { x, y },
        { x: -x, y },
      ];
    }
    case "circle":
      return Array.from({ length: CIRCLE_SEGMENTS }, (_, index) => {
        const angle = (Math.PI * 2 * index) / CIRCLE_SEGMENTS;
        return {
          x: Math.cos(angle) * kind.radius,
          y: Math.sin(angle) * kind.radius,
        };
      });
    case "polygon":
      return kind.points.map(({ x, y }) => ({ x, y }));
    default:
      return [];
  }
}

/** Apply one attachment transform to a ring of attachment-space points. */
function transformedRing(
  matrix: Affine,
  points: readonly OverlayPoint[],
): OverlayContour {
  return points.map(({ x, y }) => ({
    x: matrix.m11 * x + matrix.m12 * y + matrix.tx,
    y: matrix.m21 * x + matrix.m22 * y + matrix.ty,
  }));
}

/**
 * Closed boundary loops of one mesh, from its triangles' single-use edges.
 *
 * `positions` are document-space vertices and `indices` counter-clockwise
 * triangles, so every internal edge appears twice in opposite directions and
 * the remaining directed edges trace each outer loop once.
 */
export function meshOutline(
  positions: readonly OverlayPoint[],
  indices: readonly number[],
): OverlayContour[] {
  const key = (from: number, to: number) => `${from}:${to}`;
  const edges = new Map<string, [number, number]>();
  for (let at = 0; at + 2 < indices.length; at += 3) {
    const corners = [indices[at], indices[at + 1], indices[at + 2]];
    for (let edge = 0; edge < 3; edge++) {
      const from = corners[edge];
      const to = corners[(edge + 1) % 3];
      const reverse = key(to, from);
      if (edges.has(reverse)) edges.delete(reverse);
      else edges.set(key(from, to), [from, to]);
    }
  }
  const outgoing = new Map<number, number[]>();
  for (const [from, to] of edges.values()) {
    const list = outgoing.get(from);
    if (list) list.push(to);
    else outgoing.set(from, [to]);
  }
  const used = new Set<string>();
  const contours: OverlayContour[] = [];
  for (const start of edges.values()) {
    if (used.has(key(start[0], start[1]))) continue;
    const ring: OverlayPoint[] = [];
    let from = start[0];
    let to = start[1];
    let guard = edges.size + 1;
    while (guard-- > 0) {
      used.add(key(from, to));
      const point = positions[from];
      if (!point || !finite(point)) {
        ring.length = 0;
        break;
      }
      ring.push({ x: point.x, y: point.y });
      const next = outgoing
        .get(to)
        ?.find((candidate) => !used.has(key(to, candidate)));
      if (next === undefined) break;
      from = to;
      to = next;
    }
    if (ring.length >= 3) contours.push(outerRing(ring));
  }
  return contours;
}

/**
 * Outer silhouette rings of one sampled pose, in document space.
 *
 * This is the bounded fallback for a surface that cannot read a real frame
 * back: the rings come from the same sampled geometry the Rust stage draws, so
 * a rect or image contributes its four corners, a circle a polygon on its
 * radius, a polygon its own points and a mesh the loops of its boundary
 * triangles. A texture's own alpha, a clip mask and a blend mode are not part
 * of a geometric outline, so a masked or alpha-cut slot keeps its attachment
 * shape; the rendered path in `capture/silhouette.ts` covers those.
 */
export function silhouetteFromSample(sample: StageSample): OverlayContour[] {
  const slots = new Map(sample.slots.map((slot) => [slot.id, slot]));
  const rings: OverlayContour[] = [];
  for (const drawable of sample.drawables) {
    if (!slots.get(drawable.slot)?.visible) continue;
    const kind = drawable.kind;
    if (kind.kind === "mesh" || kind.kind === "linked_mesh") {
      const mesh = sample.meshes?.find(
        (candidate) =>
          candidate.attachment === drawable.attachment_id &&
          candidate.slot === drawable.slot,
      );
      if (mesh) rings.push(...meshOutline(mesh.positions, mesh.indices));
      continue;
    }
    const local = localOutline(kind);
    if (local.length < 3) continue;
    const ring = transformedRing(drawable.attachment_world, local);
    if (ring.length >= 3 && ring.every(finite)) rings.push(outerRing(ring));
  }
  return rings;
}

export type OverlayBounds = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
};

/**
 * Document-space bounds of one sample: every visible outline plus every node
 * origin, so a rig with no artwork still has a measurable extent.
 */
export function sampleBounds(sample: StageSample): OverlayBounds | undefined {
  let bounds: OverlayBounds | undefined;
  const include = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (!bounds) bounds = { minX: x, minY: y, maxX: x, maxY: y };
    else {
      bounds.minX = Math.min(bounds.minX, x);
      bounds.minY = Math.min(bounds.minY, y);
      bounds.maxX = Math.max(bounds.maxX, x);
      bounds.maxY = Math.max(bounds.maxY, y);
    }
  };
  for (const ring of silhouetteFromSample(sample))
    for (const point of ring) include(point.x, point.y);
  for (const { world } of sample.nodes) include(world.tx, world.ty);
  return bounds;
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

/**
 * Silhouette the editor traced from a real Rust render of the same pose.
 *
 * `error` means the pixel path could not produce a frame (no offscreen device,
 * an older package or a readback failure), so the caller still owns a truthful
 * geometric approximation. An empty contour list without `error` is a real
 * result: the rendered artwork covered no pixels at the captured camera.
 */
export type RenderedSilhouette = {
  readonly contours: OverlayContour[];
  readonly error?: string;
};

/** Build the truthful overlay model for one selected frame. */
export function buildBalanceOverlay(
  sample: StageSample,
  loadBalance: () => BalanceReport,
  rendered?: RenderedSilhouette,
): BalanceOverlay {
  const result: BalanceOverlay =
    rendered && !rendered.error
      ? { silhouette: rendered.contours }
      : { silhouette: silhouetteFromSample(sample) };
  if (!result.silhouette.length)
    result.silhouetteError =
      rendered && !rendered.error
        ? "Silhouette unavailable: no rendered pixels"
        : hasVisibleGeometry(sample)
          ? "Silhouette unavailable: no drawn outline"
          : "Silhouette unavailable: no visible geometry";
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
