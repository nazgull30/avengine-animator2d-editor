// Live skeletal and path overlays for the shared stage.
//
// The stage already carries one sampled pose, one camera and one authored
// document. This module turns that live state into the renderer-independent
// draw descriptions in this folder, so a Canvas2D layer over the Rust stage and
// the PixiJS gizmo read the same world coordinates and stay aligned under pan,
// zoom, mirror and device pixel ratio.
//
// Bone geometry follows the document convention: a solid bone grows along the
// node's local X axis by its authored length, and its root sits at the sampled
// world translation. Joints are the sampled world origins of every node.

import type { BalanceOverlay } from "../../silhouetteBalance.ts";
import { atlasOutline } from "./atlas.ts";
import { balanceOverlay } from "./balance.ts";
import type { MotionPath } from "../../motionPath";
import type { StageSample } from "../../sampleStage";
import type { BonePath } from "../../session/types";
import { motionOverlay, pathOverlay } from "./path.ts";
import {
  skeletalOverlay,
  type OverlayDraw,
  type SkeletalBone,
  type SkeletalHandle,
  type SkeletalJoint,
} from "./skeletal.ts";
import type { ViewTransform, WorldPoint } from "./transform.ts";

/** Authored node data the sample does not carry: bone lengths. */
export type SkeletonBoneLength = { id: string; length: number | null };

export type LiveOverlayInput = {
  view: ViewTransform;
  /** One live runtime sample: world transforms for every node. */
  sample: StageSample;
  /** Authored lengths, so bones extend from their sampled roots. */
  skeleton?: readonly SkeletonBoneLength[];
  selected: string;
  /**
   * Draw the skeletal layer. Preview and hidden-skeleton states pass `false`;
   * motion guides still draw when requested separately.
   */
  bones?: boolean;
  /** Screen extent used for the world axes, when the grid is on. */
  extent?: { width: number; height: number };
  /** Sampled speed path of the selected joint. */
  motion?: MotionPath;
  /** Authored bone path currently edited by a path constraint. */
  path?: BonePath["path"];
  /** Editor handles for the current pose, in world coordinates. */
  handles?: readonly SkeletalHandle[];
  /** Handle id substituted by a live drag draft, e.g. "start". */
  moving?: string;
  /** Draft world point for the dragged handle. */
  draft?: WorldPoint;
  /** Rendered silhouette rings, support points and centre of mass. */
  balance?: BalanceOverlay;
  /** Attachment ids one atlas region or bone selection highlights. */
  atlas?: readonly string[];
};

export type SkeletonDraw = {
  bones: SkeletalBone[];
  joints: SkeletalJoint[];
};

/**
 * Bone segments and joint origins for one sample.
 *
 * A node with a usable length and a nonzero local X axis contributes a bone; a
 * degenerate transform still contributes its joint, so a singular parent never
 * drops a node from the overlay.
 */
export function skeletonFromSample(
  sample: StageSample,
  skeleton: readonly SkeletonBoneLength[] | undefined,
  selected: string,
): SkeletonDraw {
  const lengths = new Map(
    (skeleton ?? []).map((node) => [node.id, node.length]),
  );
  const bones: SkeletalBone[] = [];
  const joints: SkeletalJoint[] = [];
  for (const { id, world } of sample.nodes) {
    if (!Number.isFinite(world.tx) || !Number.isFinite(world.ty)) continue;
    const point = { x: world.tx, y: world.ty };
    joints.push({ id, point, selected: id === selected });
    const length = lengths.get(id);
    if (typeof length !== "number" || !Number.isFinite(length) || length <= 0)
      continue;
    const axis = Math.hypot(world.m11, world.m21);
    if (!axis) continue;
    bones.push({
      id,
      from: point,
      to: {
        x: point.x + (world.m11 / axis) * length,
        y: point.y + (world.m21 / axis) * length,
      },
      selected: id === selected,
    });
  }
  return { bones, joints };
}

/**
 * Every live draw description, in paint order: skeleton first, motion guide and
 * authored path next, and the balance ring last so its markers stay on top.
 */
export function liveOverlays(input: LiveOverlayInput): OverlayDraw[] {
  const draws: OverlayDraw[] = [];
  if (input.bones !== false) {
    const { bones, joints } = skeletonFromSample(
      input.sample,
      input.skeleton,
      input.selected,
    );
    const handles = input.handles?.map((handle) =>
      input.moving === handle.id && input.draft
        ? { ...handle, point: input.draft }
        : handle,
    );
    draws.push(
      skeletalOverlay({
        view: input.view,
        bones,
        joints,
        handles,
        extent: input.extent,
      }),
    );
  }
  if (input.path) {
    draws.push(
      pathOverlay({
        view: input.view,
        path: input.path,
        motion: input.motion,
        moving: input.moving,
        draft: input.draft,
      }),
    );
  } else if (input.motion) {
    draws.push(motionOverlay({ view: input.view, motion: input.motion }));
  }
  // The atlas highlight sits above the guides so a shared rectangle stays
  // visible under a motion trail.
  const atlas = atlasOutline(input.view, input.sample, input.atlas);
  if (atlas) draws.push(atlas);
  if (input.balance)
    draws.push(balanceOverlay({ view: input.view, balance: input.balance }));
  return draws;
}
