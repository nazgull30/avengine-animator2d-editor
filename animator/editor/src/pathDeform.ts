// Pure geometry for keyed path deformation.
//
// A path constraint's `start`, control and end points are addressed by index in
// the order the schema reports them, so the panel, the stage handles and the
// command builder all read one list. A deformation key is sparse: a point the
// key leaves out rests at its authored position, and the store writes exactly
// the offsets the editor sends, in increasing point order.

import type {
  BonePath,
  Interpolation,
  PathDeformKey,
  PathPointOffset,
  PathDeform,
  Vec2,
  WeightedPath,
} from "./session/types";

/** Ordered authored points of a path: start, then every control and end. */
export function restPoints(kind: BonePath | WeightedPath): Vec2[] {
  const points: Vec2[] = [];
  if (kind.kind === "bone_path") {
    points.push(kind.path.start);
    for (const segment of kind.path.segments) {
      if (segment.kind === "cubic") {
        points.push(segment.control1, segment.control2);
      }
      points.push(segment.to);
    }
    return points;
  }
  points.push(kind.path.start.point);
  for (const segment of kind.path.segments) {
    if (segment.kind === "cubic") {
      points.push(segment.control1.point, segment.control2.point);
    }
    points.push(segment.to.point);
  }
  return points;
}

/** The points a track is bound to, or the live constraint's points. */
export function trackPoints(
  deform: PathDeform | undefined,
  kind: BonePath | WeightedPath,
): Vec2[] {
  return deform?.topology.points.length ? deform.topology.points : restPoints(kind);
}

/** The sparse offsets of one key as a point index to displacement map. */
export function offsetMap(key: PathDeformKey | undefined): Map<number, Vec2> {
  return new Map(key?.offsets.map((entry) => [entry.point, entry.offset]) ?? []);
}

/**
 * The offset list a key carries after one point moves to `live`.
 *
 * Points whose displacement becomes zero drop out, which keeps the sparse
 * encoding minimal; the store rejects an unsorted or repeated index, so the
 * result is sorted by point and carries no repeats. Writing the whole list into
 * one `set_path_deform_key` command is what makes a gesture a single undo step.
 */
export function withOffset(
  key: PathDeformKey | undefined,
  point: number,
  rest: Vec2,
  live: Vec2,
): PathPointOffset[] {
  const offsets = offsetMap(key);
  const next = { x: live.x - rest.x, y: live.y - rest.y };
  if (next.x === 0 && next.y === 0) offsets.delete(point);
  else offsets.set(point, next);
  return sparse(offsets);
}

/** Canonical sparse list: increasing point index, zero offsets omitted. */
export function sparse(offsets: Iterable<[number, Vec2]>): PathPointOffset[] {
  return [...offsets]
    .filter(([, offset]) => offset.x !== 0 || offset.y !== 0)
    .sort(([a], [b]) => a - b)
    .map(([point, offset]) => ({ point, offset: { x: offset.x, y: offset.y } }));
}

/** Clamp the eased fraction of one segment to the authored interpolation. */
function ease(interpolation: Interpolation, t: number): number {
  if (interpolation.mode === "stepped") return 0;
  if (interpolation.mode === "linear") return t;
  // Cubic easing curve with unit end points: solve x(s) = t on the segment
  // parameter, then read y(s), exactly as a keyed Bezier channel does.
  const { control1, control2 } = interpolation;
  const curve = (a: number, b: number, s: number) => {
    const u = 1 - s;
    return 3 * u * u * s * a + 3 * u * s * s * b + s * s * s;
  };
  let low = 0,
    high = 1,
    s = t;
  for (let step = 0; step < 16; step += 1) {
    s = (low + high) / 2;
    if (curve(control1.x, control2.x, s) < t) low = s;
    else high = s;
  }
  return curve(control1.y, control2.y, s);
}

/**
 * Offset of one point at `time_s`, holding before the first key and after the
 * last one and easing between neighbours with the earlier key's interpolation.
 */
export function sampleOffset(
  keys: readonly PathDeformKey[],
  time_s: number,
  point: number,
): Vec2 {
  const sorted = [...keys].sort((a, b) => a.time_s - b.time_s);
  const value = (key: PathDeformKey) => offsetMap(key).get(point) ?? { x: 0, y: 0 };
  if (!sorted.length) return { x: 0, y: 0 };
  if (time_s <= sorted[0].time_s) return value(sorted[0]);
  const last = sorted[sorted.length - 1];
  if (time_s >= last.time_s) return value(last);
  const index = sorted.findIndex((key) => key.time_s > time_s);
  const from = sorted[index - 1],
    to = sorted[index];
  const span = to.time_s - from.time_s;
  const t = span > 0 ? (time_s - from.time_s) / span : 0;
  const eased = ease(from.interpolation, t);
  const a = value(from),
    b = value(to);
  return { x: a.x + (b.x - a.x) * eased, y: a.y + (b.y - a.y) * eased };
}

/**
 * The authored bone path with one key's sparse offsets applied, in the same
 * point order `restPoints` reports, for drawing the deformed guide on stage.
 */
export function deformBonePath(
  path: BonePath["path"],
  key: PathDeformKey | undefined,
): BonePath["path"] {
  const offsets = offsetMap(key);
  const shift = (point: Vec2, index: number): Vec2 => {
    const offset = offsets.get(index) ?? { x: 0, y: 0 };
    return { x: point.x + offset.x, y: point.y + offset.y };
  };
  let index = 0;
  const start = shift(path.start, index);
  index += 1;
  const segments = path.segments.map((segment) => {
    if (segment.kind === "cubic") {
      const control1 = shift(segment.control1, index);
      const control2 = shift(segment.control2, index + 1);
      const to = shift(segment.to, index + 2);
      index += 3;
      return { ...segment, control1, control2, to };
    }
    const to = shift(segment.to, index);
    index += 1;
    return { ...segment, to };
  });
  return { ...path, start, segments };
}
