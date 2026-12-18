// Preview data for the mesh overlay accents.
//
// The runtime owns skinning, correctives and keyed deformation; the overlay only
// needs to know which vertices the current pose moves so it can draw the
// corrective spoke and the deform diamond. These helpers read the same document
// data the runtime reads and stay read-only: they never re-skin a mesh and never
// mutate the document.

import type {
  Affine2,
  MeshCorrectiveShape,
  MeshDeformTrack,
  NodeSample,
  Vec2,
} from "../../session/types";

/** Hermite smoothstep, matching the runtime's corrective blend. */
function smoothstep(t: number) {
  return t * t * (3 - 2 * t);
}

/**
 * Blend of one corrective shape at a driver angle, in `[0, 1]`.
 *
 * The runtime's rule: a positive span measured modulo a full turn, a driver
 * that wraps into the span, then a smoothstep. Out-of-span angles contribute
 * nothing.
 */
export function correctiveShapeWeight(
  driver_deg: number,
  from_deg: number,
  to_deg: number,
): number {
  if (![driver_deg, from_deg, to_deg].every(Number.isFinite)) return 0;
  const span = ((((to_deg - from_deg) % 360) + 360) % 360);
  if (!(span > 0)) return 0;
  const progress = ((((driver_deg - from_deg) % 360) + 360) % 360) / span;
  return progress > 1 ? 0 : smoothstep(Math.min(1, Math.max(0, progress)));
}

/**
 * Applied corrective offsets of one attachment, in document space.
 *
 * Each shape's attachment-local offset is weighted by the driver's sampled
 * rotation and rotated by the attachment's linear part, so the result can be
 * added to the sampled `positions` the overlay draws. Overlapping shapes add,
 * like the runtime.
 */
export function blendedCorrectiveOffsets(
  shapes: readonly MeshCorrectiveShape[],
  nodes: readonly NodeSample[],
  world: Affine2,
): { vertex: number; offset: Vec2 }[] {
  if (!shapes.length) return [];
  const drivers = new Map(nodes.map((node) => [node.id, node]));
  const sums = new Map<number, Vec2>();
  for (const shape of shapes) {
    const driver = drivers.get(shape.driver);
    if (!driver) continue;
    const weight = correctiveShapeWeight(
      (driver.local.rotation_rad * 180) / Math.PI,
      shape.from_deg,
      shape.to_deg,
    );
    if (!weight) continue;
    for (const { vertex, offset } of shape.offsets) {
      if (!Number.isFinite(offset?.x) || !Number.isFinite(offset?.y)) continue;
      const sum = sums.get(vertex) ?? { x: 0, y: 0 };
      sum.x += weight * offset.x;
      sum.y += weight * offset.y;
      sums.set(vertex, sum);
    }
  }
  const out: { vertex: number; offset: Vec2 }[] = [];
  for (const [vertex, local] of [...sums].sort((a, b) => a[0] - b[0])) {
    const x = world.m11 * local.x + world.m12 * local.y;
    const y = world.m21 * local.x + world.m22 * local.y;
    if (Number.isFinite(x) && Number.isFinite(y) && (x !== 0 || y !== 0))
      out.push({ vertex, offset: { x, y } });
  }
  return out;
}

/**
 * Vertices a sampled deformation track moves at one clip time.
 *
 * A vertex counts when either key bracketing the time moves it, so a tapering
 * interpolation still marks the shape it belongs to. Before the first key and
 * after the last, that key alone decides.
 */
export function deformVertices(
  track: MeshDeformTrack | undefined,
  time_s: number,
): number[] {
  const keys = track?.keys;
  if (!keys?.length) return [];
  const at = (index: number) =>
    keys[index]?.offsets.filter(({ offset }) => offset.x !== 0 || offset.y !== 0) ?? [];
  let moved = at(0);
  if (time_s >= keys[keys.length - 1].time_s) moved = at(keys.length - 1);
  else if (time_s > keys[0].time_s) {
    for (let index = 0; index < keys.length - 1; index++) {
      if (time_s < keys[index + 1].time_s) {
        moved = [...at(index), ...at(index + 1)];
        break;
      }
    }
  }
  return [...new Set(moved.map(({ vertex }) => vertex))].sort((a, b) => a - b);
}
