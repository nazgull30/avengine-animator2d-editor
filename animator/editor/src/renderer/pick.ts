// Analytic pointer picking over the same sample the stage draws.
//
// PixiJS and WebGPU both present the runtime `Sample`; the WebGPU canvas has no
// Pixi hit area, so this module tests the pointer's world point against the
// drawable order. It runs front to back, honours slot visibility and returns
// the slot's bone, which is exactly what the PixiJS stage selects.
//
// The test is geometric, not pixel-exact: a rect or image uses its centered
// extent, a circle its radius, a polygon its outline and a mesh its triangles.
// Clip masks, blend modes and tints do not change whether a shape is under the
// pointer.

import type { StageSample } from "../sampleStage";
import type { World } from "../editorCamera";

type Point = { x: number; y: number };
type Affine = {
  m11: number;
  m12: number;
  m21: number;
  m22: number;
  tx: number;
  ty: number;
};

function inverse(m: Affine): Affine | undefined {
  const determinant = m.m11 * m.m22 - m.m12 * m.m21;
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) return undefined;
  return {
    m11: m.m22 / determinant,
    m12: -m.m12 / determinant,
    m21: -m.m21 / determinant,
    m22: m.m11 / determinant,
    tx: (m.m12 * m.ty - m.m22 * m.tx) / determinant,
    ty: (m.m21 * m.tx - m.m11 * m.ty) / determinant,
  };
}

function local(m: Affine, point: Point): Point {
  return {
    x: m.m11 * point.x + m.m12 * point.y + m.tx,
    y: m.m21 * point.x + m.m22 * point.y + m.ty,
  };
}

function inPolygon(points: readonly Point[], point: Point): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i];
    const b = points[j];
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function inTriangle(a: Point, b: Point, c: Point, point: Point): boolean {
  const sign = (p: Point, q: Point, r: Point) =>
    (p.x - r.x) * (q.y - r.y) - (q.x - r.x) * (p.y - r.y);
  const d1 = sign(point, a, b);
  const d2 = sign(point, b, c);
  const d3 = sign(point, c, a);
  const negative = d1 < 0 || d2 < 0 || d3 < 0;
  const positive = d1 > 0 || d2 > 0 || d3 > 0;
  return !(negative && positive);
}

function inMesh(
  positions: readonly Point[],
  indices: readonly number[],
  point: Point,
): boolean {
  for (let at = 0; at + 2 < indices.length; at += 3) {
    const a = positions[indices[at]];
    const b = positions[indices[at + 1]];
    const c = positions[indices[at + 2]];
    if (a && b && c && inTriangle(a, b, c, point)) return true;
  }
  return false;
}

function contains(
  drawable: StageSample["drawables"][number],
  sample: StageSample,
  point: World,
): boolean {
  const { kind } = drawable;
  if (kind.kind === "mesh" || kind.kind === "linked_mesh") {
    const mesh = sample.meshes?.find(
      (candidate) =>
        candidate.slot === drawable.slot &&
        candidate.attachment === drawable.attachment_id,
    );
    return mesh ? inMesh(mesh.positions, mesh.indices, point) : false;
  }
  const toLocal = inverse(drawable.attachment_world);
  if (!toLocal) return false;
  const localPoint = local(toLocal, point);
  switch (kind.kind) {
    case "rect":
    case "image":
      return (
        Math.abs(localPoint.x) <= kind.size.x / 2 &&
        Math.abs(localPoint.y) <= kind.size.y / 2
      );
    case "circle":
      return Math.hypot(localPoint.x, localPoint.y) <= kind.radius;
    case "polygon":
      return inPolygon(kind.points, localPoint);
    default:
      return false;
  }
}

/**
 * Front-most visible drawable under one world point, or `null` for empty space.
 *
 * The last drawn drawable wins, matching the stage's painter order: a pointer on
 * an overlapping sleeve selects the sleeve.
 */
export function pickDrawable(sample: StageSample, point: World) {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  const slots = new Map(sample.slots.map((slot) => [slot.id, slot]));
  for (let at = sample.drawables.length - 1; at >= 0; at -= 1) {
    const drawable = sample.drawables[at];
    const slot = slots.get(drawable.slot);
    if (!slot?.visible) continue;
    if (!contains(drawable, sample, point)) continue;
    return { drawable, slot };
  }
  return null;
}

/**
 * Bone under one world point, or `null` for empty space.
 *
 * This is what the PixiJS stage selects, so the WebGPU pointer uses the same
 * selection identity.
 */
export function pickBone(sample: StageSample, point: World): string | null {
  return pickDrawable(sample, point)?.slot.bone ?? null;
}
