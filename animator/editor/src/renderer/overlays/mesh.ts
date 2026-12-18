// Renderer-independent mesh and weight editing overlay.
//
// The builder reads the resolved mesh positions and the shared camera, then
// returns screen-space primitives: the triangle wireframe, influence-coloured
// vertex markers, locked-cell outlines, the selected vertex and brush feedback.
// Screen units are CSS pixels, so the PixiJS stage and a future WebGPU overlay
// encoder draw the same description under zoom, pan, mirror and high DPI.

import type { Vec2 } from "../../session/types";
import {
  circle,
  line,
  polygon,
  rect,
  screenLine,
  type OverlayPrimitive,
} from "./primitives.ts";
import {
  screenToWorld,
  worldPerPixel,
  worldToScreen,
  type ScreenPoint,
  type ViewTransform,
} from "./transform.ts";
import { influenceColor } from "./weightColors.ts";

/** Ink used by the stage and the existing influence overlay. */
export const OVERLAY_INK = 0x10141b;
export const OVERLAY_LIGHT = 0xffffff;
export const VERTEX_RADIUS = 5;
export const SELECTED_RADIUS = 8;
export const LOCK_SIZE = VERTEX_RADIUS * 3;
export const LOCK_INK_WIDTH = 4;
export const LOCK_LIGHT_WIDTH = 2;
export const WIREFRAME_WIDTH = 1;
export const WIREFRAME_ALPHA = 0.75;
export const BRUSH_WIDTH = 1.5;
/** Corrective preview accent, deliberately outside the influence palette. */
export const CORRECTIVE_INK = 0xff5ad1;
/** Keyed deformation accent, distinct from the palette and the corrective one. */
export const DEFORM_INK = 0x9ae66e;
export const CORRECTIVE_RADIUS = VERTEX_RADIUS + 3;
export const DEFORM_RADIUS = VERTEX_RADIUS + 2;
export const CORRECTIVE_GUIDE_WIDTH = 1.5;
/** Dash pattern in screen pixels for the corrective spoke and ghost ring. */
export const CORRECTIVE_DASH: readonly number[] = [3, 2];

/** The weight cells of one mesh, as stored on a concrete mesh attachment. */
export type MeshWeights = {
  bone_influences: readonly { bone: string; weights: readonly number[] }[];
  bone_weight_locks?: readonly {
    bone: string;
    vertices: readonly number[];
  }[];
};

export type MeshOverlayInput = {
  /** Resolved document-space positions from the sampled mesh draw. */
  positions: readonly Vec2[];
  triangles: readonly (readonly [number, number, number])[];
  view: ViewTransform;
  weights?: MeshWeights;
  /** Active influence bone; without it only the wireframe is drawn. */
  bone?: string;
  /** Show every vertex at weight zero even when the bone row is new. */
  painting?: boolean;
  selected?: number;
  /** Brush centre in world units, radius in screen pixels. */
  brush?: { center: Vec2; radius: number };
  /**
   * The corrective offsets the current pose blends, one entry per moved
   * vertex, expressed in the same document space as `positions` (the caller
   * applies the attachment transform). Drawn independently of the active bone
   * and of `painting`, so a corrective preview and a weight edit share a frame.
   */
  corrective?: readonly { vertex: number; offset: Vec2 }[];
  /** Vertices the sampled keyed deformation track moves, by index. */
  deform?: readonly number[];
  wireframe?: boolean;
};

export type MeshVertexMarker = {
  index: number;
  point: ScreenPoint;
  locked: boolean;
  selected: boolean;
};

export type MeshCorrectiveMarker = {
  index: number;
  /** Where the sampled position draws the vertex. */
  point: ScreenPoint;
  /** Where the blended corrective offset moves it. */
  displaced: ScreenPoint;
};

export type MeshDeformMarker = { index: number; point: ScreenPoint };

export type MeshOverlay = {
  /**
   * Draw in order: wireframe, each vertex fill and its lock outline, the
   * corrective and deform accents, selection, brush.
   */
  primitives: OverlayPrimitive[];
  /** One entry per influence-coloured vertex, for hit alignment checks. */
  markers: MeshVertexMarker[];
  /** One entry per blended corrective vertex, independent of the weight rows. */
  corrective: MeshCorrectiveMarker[];
  /** One entry per keyed deformation vertex. */
  deform: MeshDeformMarker[];
  selection?: { index: number; point: ScreenPoint };
  brush?: { x: number; y: number; radius: number };
};

function usable(view: ViewTransform) {
  return Number.isFinite(view.scale) && view.scale > 0;
}

/** Four screen points of a screen-pixel diamond, used for deform markers. */
function diamond(point: ScreenPoint, radius: number): ScreenPoint[] {
  return [
    { x: point.x, y: point.y - radius },
    { x: point.x + radius, y: point.y },
    { x: point.x, y: point.y + radius },
    { x: point.x - radius, y: point.y },
  ];
}

/** Unique triangle edges, each pair once, in first-seen order. */
export function meshEdges(
  triangles: readonly (readonly [number, number, number])[],
): [number, number][] {
  const seen = new Set<string>();
  const edges: [number, number][] = [];
  for (const triangle of triangles) {
    for (let i = 0; i < 3; i++) {
      const a = triangle[i];
      const b = triangle[(i + 1) % 3];
      if (!Number.isInteger(a) || !Number.isInteger(b) || a === b) continue;
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push([a, b]);
    }
  }
  return edges;
}

/**
 * Describe one mesh editing overlay in CSS screen pixels.
 *
 * An unusable camera returns an empty description instead of NaN geometry, and
 * a vertex whose weight row is missing is only shown while painting, matching
 * the PixiJS influence overlay.
 */
export function meshOverlay(input: MeshOverlayInput): MeshOverlay {
  const primitives: OverlayPrimitive[] = [];
  const markers: MeshVertexMarker[] = [];
  const overlay: MeshOverlay = { primitives, markers, corrective: [], deform: [] };
  const { positions, view } = input;
  if (!usable(view)) return overlay;

  if (input.wireframe !== false) {
    for (const [a, b] of meshEdges(input.triangles)) {
      if (positions[a] && positions[b]) {
        primitives.push(
          line(view, positions[a], positions[b], {
            color: OVERLAY_INK,
            width: WIREFRAME_WIDTH,
            alpha: WIREFRAME_ALPHA,
          }),
        );
      }
    }
  }

  const bone = input.bone;
  const weights = bone
    ? input.weights?.bone_influences.find((row) => row.bone === bone)?.weights
    : undefined;
  const painting = !!bone && (!!weights || !!input.painting);
  const locked = new Set(
    bone
      ? (input.weights?.bone_weight_locks?.find((row) => row.bone === bone)
          ?.vertices ?? [])
      : [],
  );
  // The primitive radius is already in screen pixels, like every overlay size.
  if (painting) {
    for (let index = 0; index < positions.length; index++) {
      const point = worldToScreen(view, positions[index]);
      const isLocked = locked.has(index);
      const isSelected = input.selected === index;
      primitives.push(
        circle(view, positions[index], VERTEX_RADIUS, {
          fill: { color: influenceColor(weights?.[index] ?? 0) },
          stroke: { color: OVERLAY_INK, width: 1 },
        }),
      );
      if (isLocked) {
        // Dark under-stroke then a light square, as the PixiJS overlay draws.
        primitives.push(
          rect(point, LOCK_SIZE, LOCK_SIZE, {
            stroke: { color: OVERLAY_INK, width: LOCK_INK_WIDTH },
          }),
        );
        primitives.push(
          rect(point, LOCK_SIZE, LOCK_SIZE, {
            stroke: { color: OVERLAY_LIGHT, width: LOCK_LIGHT_WIDTH },
          }),
        );
      }
      markers.push({ index, point, locked: isLocked, selected: isSelected });
    }
  }

  // Corrective and deform accents are independent of the weight painting
  // state: they style geometry a pose drives rather than the active influence,
  // so both can share one frame and neither recolours a weight marker.
  for (const entry of input.corrective ?? []) {
    const base = positions[entry.vertex];
    const offset = entry.offset;
    if (!base || !Number.isFinite(offset?.x) || !Number.isFinite(offset?.y)) continue;
    const displaced = { x: base.x + offset.x, y: base.y + offset.y };
    const from = worldToScreen(view, base);
    const to = worldToScreen(view, displaced);
    // A dashed spoke shows the applied offset; the ghost ring marks where the
    // shape lands, so the authored position stays visible underneath.
    primitives.push(
      screenLine(from, to, {
        color: CORRECTIVE_INK,
        width: CORRECTIVE_GUIDE_WIDTH,
        dash: CORRECTIVE_DASH,
      }),
    );
    primitives.push(
      circle(view, displaced, CORRECTIVE_RADIUS, {
        stroke: { color: CORRECTIVE_INK, width: 2, dash: CORRECTIVE_DASH },
      }),
    );
    overlay.corrective.push({ index: entry.vertex, point: from, displaced: to });
  }

  for (const index of input.deform ?? []) {
    const position = positions[index];
    if (!position) continue;
    const point = worldToScreen(view, position);
    primitives.push(
      polygon(diamond(point, DEFORM_RADIUS), undefined, { color: DEFORM_INK, width: 2 }),
    );
    overlay.deform.push({ index, point });
  }

  const selected = input.selected;
  if (selected !== undefined && positions[selected]) {
    overlay.selection = { index: selected, point: worldToScreen(view, positions[selected]) };
    primitives.push(
      circle(view, positions[selected], SELECTED_RADIUS, {
        stroke: { color: OVERLAY_LIGHT, width: 2 },
      }),
    );
  }

  const brush = input.brush;
  if (
    brush &&
    Number.isFinite(brush.radius) &&
    brush.radius > 0 &&
    Number.isFinite(brush.center.x) &&
    Number.isFinite(brush.center.y)
  ) {
    const center = worldToScreen(view, brush.center);
    primitives.push(
      circle(view, brush.center, brush.radius, {
        stroke: { color: OVERLAY_LIGHT, width: BRUSH_WIDTH },
      }),
    );
    overlay.brush = { x: center.x, y: center.y, radius: brush.radius };
  }

  return overlay;
}

/**
 * Nearest vertex within a screen-pixel radius, or undefined.
 *
 * The pointer and the positions share the overlay camera, so the test stays
 * exact under zoom, pan, mirror and a device-pixel camera. Ties keep the lower
 * index because the loop only replaces a strictly closer vertex.
 */
export function meshVertexAt(
  positions: readonly Vec2[],
  view: ViewTransform,
  point: ScreenPoint,
  radius = SELECTED_RADIUS,
): number | undefined {
  if (!usable(view) || !Number.isFinite(radius) || radius < 0) return undefined;
  const target = screenToWorld(view, point);
  const limit = radius * worldPerPixel(view);
  let best = -1;
  let bestDistance = limit;
  positions.forEach((position, index) => {
    const distance = Math.hypot(position.x - target.x, position.y - target.y);
    if (distance < bestDistance || (best < 0 && distance <= limit)) {
      best = index;
      bestDistance = distance;
    }
  });
  return best < 0 ? undefined : best;
}

/** A brush radius in screen pixels expressed in world units for painting. */
export function worldBrushRadius(view: ViewTransform, screenRadius: number) {
  return Number.isFinite(screenRadius) && screenRadius > 0
    ? screenRadius * worldPerPixel(view)
    : 0;
}
