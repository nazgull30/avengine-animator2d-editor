// Stage outline for the atlas regions one selection names.
//
// The atlas viewer publishes the attachment ids behind a focused region (or a
// joint picked in the hierarchy): its own row, every alias on the same packed
// rectangle, the same slot or attachment in another skin and every slot bound
// to the same bone. This module turns those ids into screen-space outlines over
// the live sample, so the stage shows exactly which artwork the region samples.
//
// It only reads the sample the stage already draws, so nothing here writes, and
// a preview or a missing attachment simply contributes no primitive.

import type { StageSample } from "../../sampleStage";
import {
  polygon,
  polyline,
  type OverlayPrimitive,
} from "./primitives.ts";
import type { OverlayDraw, OverlayLabel } from "./skeletal.ts";
import { worldToScreen, type ViewTransform, type WorldPoint } from "./transform.ts";

/** Selection colour, matching the atlas viewer's focused row. */
const COLOUR = 0xffd166;
const FILL_ALPHA = 0.1;

type Affine = StageSample["drawables"][number]["attachment_world"];

function localToWorld(affine: Affine, x: number, y: number): WorldPoint {
  return {
    x: affine.m11 * x + affine.m12 * y + affine.tx,
    y: affine.m21 * x + affine.m22 * y + affine.ty,
  };
}

/** Convex hull of document-space points, so a mesh keeps a tight outline. */
function hull(points: readonly WorldPoint[]): WorldPoint[] {
  if (points.length < 3) return [...points];
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: WorldPoint, a: WorldPoint, b: WorldPoint) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: WorldPoint[] = [];
  for (const point of sorted) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0
    )
      lower.pop();
    lower.push(point);
  }
  const upper: WorldPoint[] = [];
  for (let at = sorted.length - 1; at >= 0; at -= 1) {
    const point = sorted[at];
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0
    )
      upper.pop();
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/** One drawable's outline in document space, or `null` when it has no shape. */
function drawableOutline(
  sample: StageSample,
  drawable: StageSample["drawables"][number],
): WorldPoint[] | null {
  const affine = drawable.attachment_world;
  const { kind } = drawable;
  if (kind.kind === "mesh" || kind.kind === "linked_mesh") {
    const mesh = sample.meshes?.find(
      (candidate) =>
        candidate.slot === drawable.slot &&
        (candidate.attachment === drawable.attachment_id ||
          candidate.source_attachment === drawable.attachment_id),
    );
    return mesh && mesh.positions.length ? hull(mesh.positions) : null;
  }
  switch (kind.kind) {
    case "rect":
    case "image": {
      const hx = kind.size.x / 2,
        hy = kind.size.y / 2;
      if (!(hx > 0) || !(hy > 0)) return null;
      return [
        localToWorld(affine, -hx, -hy),
        localToWorld(affine, hx, -hy),
        localToWorld(affine, hx, hy),
        localToWorld(affine, -hx, hy),
      ];
    }
    case "circle": {
      if (!(kind.radius > 0)) return null;
      return Array.from({ length: 24 }, (_, at) => {
        const angle = (at / 24) * Math.PI * 2;
        return localToWorld(
          affine,
          Math.cos(angle) * kind.radius,
          Math.sin(angle) * kind.radius,
        );
      });
    }
    case "polygon":
      return kind.points.length < 3
        ? null
        : kind.points.map((point) => localToWorld(affine, point.x, point.y));
    default:
      return null;
  }
}

/**
 * Dashed selection outline and a translucent fill for every drawable whose
 * attachment id the atlas selection names. Empty ids select nothing.
 */
export function atlasOutline(
  view: ViewTransform,
  sample: StageSample,
  attachments: readonly string[] | undefined,
): OverlayDraw | null {
  if (!attachments?.length) return null;
  const wanted = new Set(attachments);
  const primitives: OverlayPrimitive[] = [];
  const labels: OverlayLabel[] = [];
  for (const drawable of sample.drawables) {
    if (!wanted.has(drawable.attachment_id)) continue;
    const points = drawableOutline(sample, drawable);
    if (!points || points.length < 3) continue;
    primitives.push(
      polygon(
        points.map((point) => worldToScreen(view, point)),
        { color: COLOUR, alpha: FILL_ALPHA },
      ),
      polyline(
        view,
        points,
        { color: COLOUR, alpha: 0.95, width: 2, dash: [7, 5] },
        true,
      ),
    );
  }
  if (!primitives.length) return null;
  return { primitives, labels };
}
