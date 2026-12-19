// Renderer-neutral description of one sampled stage pose.
//
// The runtime sample is the only input every stage surface needs: the artwork
// renderer, the Canvas2D editing overlays and the analytic pointer hit test all
// read this shape. It carries no renderer types, so a presentation can be
// replaced without touching the sample or the code that produces it.

import type { BlendMode, MeshBoneInfluence, MeshBoneWeightLock, MeshDraw, SlotClip } from "./session/types";
import type { AssetId, ImageRegion } from "./imageAssets";

type Point = { x: number; y: number };
type Affine = {
  m11: number;
  m12: number;
  m21: number;
  m22: number;
  tx: number;
  ty: number;
};
type Shape =
  | { kind: "rect"; size: Point }
  | { kind: "circle"; radius: number }
  | { kind: "polygon"; points: Point[] }
  | { kind: "image"; asset: AssetId; region?: ImageRegion | null; size: Point }
  | {
      kind: "mesh";
      asset: AssetId;
      region?: ImageRegion | null;
      vertices: Point[];
      uvs: Point[];
      triangles: number[][];
      bone_influences?: MeshBoneInfluence[];
      bone_weight_locks?: MeshBoneWeightLock[];
    }
  | {
      kind: "linked_mesh";
      source: string;
      asset: AssetId;
      region?: ImageRegion | null;
    };

/** Straight RGBA multiplier as evaluated by the runtime. */
export type SlotTint = { r: number; g: number; b: number; a: number };

// Structural subset of runtime::Sample; the renderer never needs local poses.
export type StageSample = {
  meshes?: readonly MeshDraw[];
  nodes: readonly { id: string; world: Affine }[];
  slot_clips?: readonly SlotClip[];
  slots: readonly { id: string; bone: string; visible: boolean; clip_mask?: string; blend_mode?: BlendMode; tint?: SlotTint; dark_tint?: SlotTint }[];
  drawables: readonly {
    clip_mask?: string;
    slot: string;
    attachment_id: string;
    attachment_world: Affine;
    pivot: { offset: Point };
    kind: Shape;
    /** Evaluated straight RGBA multiplier; omitted on the wire for white. */
    tint?: SlotTint;
    /** Evaluated dark end of the two-color tint; omitted when unset. */
    dark_tint?: SlotTint;
  }[];
};

// Node order of the procedural Orbit shell, whose artwork now ships as portable
// project textures. Kept for tooling that maps an attachment back to its joint.
export const orbitIds = [
  "root",
  "pelvis",
  "chest",
  "head",
  "upper_arm.L",
  "forearm.L",
  "upper_arm.R",
  "forearm.R",
  "thigh.L",
  "shin.L",
  "thigh.R",
  "shin.R",
];
