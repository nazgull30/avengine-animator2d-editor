// Selectable bone geometry for the setup stage.
//
// Setup has no pose gizmo, so the artwork pick was the only pointer route to a
// joint and a joint without visible art could not be selected at all. This
// module projects the same authored bone the skeletal overlay draws - joint
// origin along its local X axis - into the shared overlay screen space, so the
// stage can place real hit targets without a second camera path.

import type { ScreenPoint, ViewTransform, WorldPoint } from "./transform.ts";
import { worldToScreen } from "./transform.ts";
import type { StageSample } from "../../sampleStage.ts";

type SkeletonBone = { id: string; length?: number | null };

type SampledNode = { id: string; world: { m11: number; m21: number; tx: number; ty: number } };

/** One authored bone in screen space: joint origin, tip and drawn length. */
export type BoneHit = {
  id: string;
  start: ScreenPoint;
  end: ScreenPoint;
  /** Screen length in CSS pixels; zero when the bone is unmeasured. */
  length: number;
  /** Screen angle in degrees, matching the skeletal overlay's arrow. */
  angle: number;
};

/**
 * Screen geometry of every bone the sample resolved.
 *
 * The tip is the joint origin advanced along the sampled local X axis, which is
 * exactly the arrow the skeletal layer draws, and it honours the mirrored view
 * because both endpoints go through the shared world-to-screen transform.
 */
export function boneHits(
  skeleton: readonly SkeletonBone[] | undefined,
  nodes: StageSample["nodes"],
  view: ViewTransform,
): BoneHit[] {
  if (!skeleton?.length || !nodes.length) return [];
  const worlds = new Map<string, SampledNode["world"]>(nodes.map((n) => [n.id, n.world]));
  const hits: BoneHit[] = [];
  for (const bone of skeleton) {
    const world = worlds.get(bone.id);
    if (!world) continue;
    const length = bone.length ?? 0;
    const start = worldToScreen(view, { x: world.tx, y: world.ty });
    const tip: WorldPoint = {
      x: world.tx + world.m11 * length,
      y: world.ty + world.m21 * length,
    };
    const end = worldToScreen(view, tip);
    const dx = end.x - start.x,
      dy = end.y - start.y;
    hits.push({
      id: bone.id,
      start,
      end,
      length: Math.hypot(dx, dy),
      angle: (Math.atan2(dy, dx) * 180) / Math.PI,
    });
  }
  return hits;
}

/**
 * Nearest bone feature to one screen point, or `null` outside every reach.
 *
 * A joint is the keystone of its bone, so a joint within reach always wins;
 * only then does the shaft of the bone decide, which keeps an overlapping arrow
 * from stealing the joint the user aimed at. Equal distances keep the later
 * bone, the arrow the skeletal layer paints on top.
 */
export function boneHitAt(
  hits: readonly BoneHit[],
  point: ScreenPoint,
  jointRadius = 9,
  shaftRadius = 6,
): string | null {
  let joint: { id: string; distance: number } | null = null;
  for (const hit of hits) {
    const distance = Math.hypot(point.x - hit.start.x, point.y - hit.start.y);
    if (distance > jointRadius) continue;
    if (!joint || distance <= joint.distance) joint = { id: hit.id, distance };
  }
  if (joint) return joint.id;
  let shaft: { id: string; distance: number } | null = null;
  for (const hit of hits) {
    // A zero-length bone has no shaft: its joint is the whole target.
    if (!(hit.length > 0)) continue;
    const distance = segmentDistance(point, hit.start, hit.end);
    if (distance > shaftRadius) continue;
    if (!shaft || distance <= shaft.distance) shaft = { id: hit.id, distance };
  }
  return shaft?.id ?? null;
}

/** Distance from a screen point to the segment between two screen points. */
function segmentDistance(point: ScreenPoint, start: ScreenPoint, end: ScreenPoint) {
  const dx = end.x - start.x,
    dy = end.y - start.y;
  const squared = dx * dx + dy * dy;
  if (!squared) return Math.hypot(point.x - start.x, point.y - start.y);
  const t = Math.max(
    0,
    Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / squared),
  );
  return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy));
}
