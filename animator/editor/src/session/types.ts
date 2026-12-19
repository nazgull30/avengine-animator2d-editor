// Typed mirror of the animator schema v1–v3 wire documents and runtime samples.
// These types describe JSON produced by avengine-animator-wasm; they do not
// duplicate validation, storage, forward kinematics or sampling.

import type { ImageRegion } from "../imageAssets";
import type { ModifierKind } from "../modifiers/types";
export type { ParameterChannel, ParameterDriver } from "../modifiers/types";
import type { StageSample } from "../sampleStage";

export type NodeId = string;
export type SlotId = string;
export type SkinId = string;
export type AttachmentId = string;
export type LayerId = string;
export type MaskId = string;
export type ClipMaskId = string;
export type SlotRange = { first: SlotId; last: SlotId };
export type SlotRangeMask = {
  id: ClipMaskId;
  name: string;
  bone: NodeId;
  range: SlotRange;
  invert: boolean;
  polygon: Vec2[];
  /** Per-clip animation, at most one track per clip; omitted while empty. */
  clip_tracks?: MaskClipTrack[];
};
/** One mask key: stepped `active` plus linear polygon vertex offsets. */
export type MaskClipKey = {
  time_s: number;
  active?: boolean;
  offsets?: Vec2[];
};
export type MaskClipTrack = { clip: ClipId; keys: MaskClipKey[] };
/** Unlike the bone-local document polygon, this outline is in world space. */
export type SlotClip = Omit<SlotRangeMask, "name">;
export type ConstraintId = string;
export type ClipId = string;
export type PoseId = string;
export type EventId = string;
export type AssetId = string;
export type CorrectiveShapeId = string;

export type Vec2 = { x: number; y: number };

export type SegmentMass = { node: NodeId; mass: number };

export type ContactPoint = {
  id: string;
  name?: string;
  node: NodeId;
  kind: "contact" | "support";
  local: Vec2;
};

export type ContactPointWorld = ContactPoint & { world: Vec2 };

export type ContactPointsRequest = {
  clip?: ClipId;
  time_s?: number;
};

export type ContactPointsResult = {
  clip?: ClipId;
  time_s?: number;
  points: ContactPointWorld[];
};

export type CenterOfMass = {
  total_mass: number;
  center: Vec2;
  segments: { node: NodeId; mass: number; center: Vec2 }[];
};

export type BalanceRelation = "inside" | "boundary" | "outside";

export type BalanceReport = {
  center_of_mass: CenterOfMass;
  support_points: ContactPointWorld[];
  support_region: Vec2[];
  relation: BalanceRelation;
  signed_distance: number;
};

export type Transform2d = {
  translation: Vec2;
  rotation_rad: number;
  scale: Vec2;
  /** Dimensionless X/Y shear, omitted on the wire while both stay zero. */
  shear?: Vec2;
};

export type Pivot = {
  offset: Vec2;
  rotation_rad: number;
};

export type Units = {
  pixels_per_unit: number;
};

export type Affine2 = {
  m11: number;
  m12: number;
  m21: number;
  m22: number;
  tx: number;
  ty: number;
};

// Document references use kind-specific keys, unlike MCP patch targets.
export type ObjectRef =
  | { kind: "node"; node: NodeId }
  | { kind: "slot"; slot: SlotId }
  | { kind: "skin"; skin: SkinId }
  | { kind: "attachment"; attachment: AttachmentId }
  | { kind: "layer"; layer: LayerId }
  | { kind: "mask"; mask: MaskId }
  | { kind: "constraint"; constraint: ConstraintId }
  | { kind: "clip"; clip: ClipId }
  | { kind: "pose"; pose: PoseId }
  | { kind: "event"; clip: ClipId; event: EventId }
  | { kind: "texture"; asset: AssetId }
  | { kind: "point"; point: string };

export type ObjectAnnotation = {
  target: ObjectRef;
  roles?: string[];
  tags?: string[];
};

/** Two existing objects that explicitly mirror each other. */
export type SymmetricPair = {
  left: ObjectRef;
  right: ObjectRef;
};

export type AnimDocument = {
  annotations?: ObjectAnnotation[];
  symmetric_pairs?: SymmetricPair[];
  schema_version: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
  name: string;
  units: Units;
  skeleton: Skeleton;
  slots: Slot[];
  skins: Skin[];
  default_skin: SkinId;
  constraints: Constraint[];
  layers: Layer[];
  masks: Mask[];
  segment_masses?: SegmentMass[];
  contact_points?: ContactPoint[];
  slot_range_masks?: SlotRangeMask[];
  clips: Clip[];
  clip_notes?: ClipNote[];
  poses: Pose[];
  /**
   * Optional image asset id to canonical forward-slash, document-relative
   * PNG/WebP path (for example `parts/body.png`) map, as validated and stored
   * by the Rust schema. Omitted when empty. The editor never loads it from a
   * URL or an absolute path; the schema stores references only.
   */
  textures?: Record<AssetId, string>;
  /** Skeleton nodes whose authored state is protected from edits. */
  locked_bones?: NodeId[];
  /** Individual clip tracks protected independently of bone locks. */
  locked_tracks?: LockedTrack[];
  /** Individual transform keys protected by clip, node, channel and time. */
  locked_keys?: LockedKey[];
  /** Inclusive clip time ranges that protect keyframe timing only. */
  locked_time_ranges?: LockedTimeRange[];
  /** Individual slot color keys protected by clip, slot, layer and time. */
  locked_color_keys?: LockedColorKey[];
};

/** One clip track lock, independent of a whole-bone lock. */
export type LockedTrack = { clip: ClipId; node: NodeId };

/** One transform key lock addressed by its clip, node, channel and time. */
export type LockedKey = {
  clip: ClipId;
  node: NodeId;
  channel: "translation" | "rotation" | "scale" | "shear";
  time_s: number;
};

/** One inclusive clip range that protects keyframe times, not values. */
export type LockedTimeRange = { clip: ClipId; start_s: number; end_s: number };

/** Which end of the two-color tint a keyed color track drives. */
export type SlotTintLayer = "Light" | "Dark";

/**
 * One keyed slot color lock addressed by its clip, slot, tint layer and time.
 *
 * A lock pins that key's value and interpolation without affecting the other
 * tint end, a sibling time or the same slot in another clip.
 */
export type LockedColorKey = {
  clip: ClipId;
  slot: SlotId;
  layer: SlotTintLayer;
  time_s: number;
};

export type Skeleton = {
  nodes: Node[];
};

export type Node = {
  id: NodeId;
  name: string;
  parent: NodeId | null;
  inherit_rotation?: boolean;
  inherit_scale?: boolean;
  rest: Transform2d;
  local: Transform2d;
  length: number | null;
};

/**
 * Per-slot compositing mode. `normal` is legacy source-over and is omitted on
 * the wire; `additive`, `multiply` and `screen` are carried to the renderer.
 */
export type BlendMode = "normal" | "additive" | "multiply" | "screen";

/**
 * Straight RGBA tint multiplier applied to one slot's source pixels.
 *
 * Every channel is within `0..=1`. White with alpha 1 is the identity and
 * is omitted on the wire. The runtime evaluates the effective value for
 * every slot and drawable; the renderer multiplies straight color and alpha
 * before premultiplying.
 */
export type SlotColor = { r: number; g: number; b: number; a: number };

export type Slot = {
  id: SlotId;
  name: string;
  bone: NodeId;
  layer: LayerId;
  default_attachment: AttachmentId | null;
  draw_order: number;
  /**
   * Optional compositing mode; omitted on the wire means `normal` source-over,
   * which keeps legacy documents unchanged.
   */
  blend_mode?: BlendMode;
  /** Optional static RGBA tint; omitted on the wire for white. */
  tint?: SlotColor;
  /**
   * Optional dark end of the two-color palette map. When present the renderer
   * interpolates from this end at the darkest source pixel to `tint` at the
   * brightest one, so equal ends reproduce the single-tint result.
   */
  dark_tint?: SlotColor;
};

export type Skin = {
  id: SkinId;
  name: string;
  slots: SlotSkin[];
};

export type SlotSkin = {
  slot: SlotId;
  attachments: Attachment[];
};

export type Attachment = {  id: AttachmentId;
  name: string;
  pivot: Pivot;
  kind: AttachmentKind;
};

export type AttachmentKind =
  | { kind: "rect"; size: Vec2 }
  | { kind: "circle"; radius: number }
  | { kind: "polygon"; points: Vec2[] }
  | {
      kind: "image";
      asset: AssetId;
      region: ImageRegion | null;
      size: Vec2;
    }
  // Deformable textured mesh. `vertices` are attachment-local rig-unit points,
  // `uvs` are region-relative 0..=1 texture coordinates parallel to them and
  // `triangles` are counter-clockwise `vertices` index triples. Renderers read
  // resolved geometry from `mesh_json` instead of transforming these points.
  | {
      kind: "mesh";
      asset: AssetId;
      region: ImageRegion | null;
      vertices: Vec2[];
      uvs: Vec2[];
      triangles: [number, number, number][];
      bone_influences: MeshBoneInfluence[];
      /**
       * Optional persistent weight locks, keyed by bone identity and vertex
       * index. A lock pins the current weight of that cell across later mesh
       * weight commands; it stores no value of its own. Omitted when empty, so
       * documents without locks round-trip unchanged.
       */
      bone_weight_locks?: MeshBoneWeightLock[];
      /**
       * Optional pose-driven corrective shapes. Each shape blends its sparse
       * attachment-local offsets by its driver bone's sampled local rotation
       * over the directed degree arc `from_deg..to_deg`, wrapping through
       * ±180° when `to_deg` is smaller, and is added once on top of keyed
       * deformation. Omitted when empty, so meshes without correctives
       * round-trip unchanged.
       */
      corrective_shapes?: MeshCorrectiveShape[];
    }
  // Linked textured mesh. Reuses the geometry, UVs and bone weights of a
  // concrete mesh attachment in the same slot of any skin, while carrying its
  // own `asset` and `region`. `source` is the stable id of that concrete
  // attachment; the link also owns its target id and pivot. Requires schema v3.
  | {
      kind: "linked_mesh";
      source: AttachmentId;
      asset: AssetId;
      region: ImageRegion | null;

    };

/** One pose-driven corrective mesh shape; offsets reuse `MeshVertexOffset`. */
export type MeshCorrectiveShape = {
  id: CorrectiveShapeId;
  name: string;
  driver: NodeId;
  from_deg: number;
  to_deg: number;
  offsets: MeshVertexOffset[];
};

/** Persistent weight locks for one mesh bone over a set of vertex indices. */
export type MeshBoneWeightLock = { bone: NodeId; vertices: number[] };

/** One bone's per-vertex weights, parallel to a mesh's `vertices` array. */
export type MeshBoneInfluence = { bone: NodeId; weights: number[] };

export type Layer = {
  id: LayerId;
  name: string;
  visible: boolean;
  locked: boolean;
  mask: MaskId | null;
};

export type Mask = {
  id: MaskId;
  name: string;
  nodes: NodeId[];
  slots: SlotId[];
  invert: boolean;
};

export type Constraint = {
  id: ConstraintId;
  name: string;
  enabled: boolean;
  blend: number;
  kind: ConstraintKind;
};

export type PathMode = "tangent" | "chain_scale";

export type BonePath = {
  kind: "bone_path";
  chain: NodeId[];
  start: number;
  spacing: number;
  mode?: PathMode;
  path: {
    start: Vec2;
    closed?: boolean;
    segments: ({ kind: "line"; to: Vec2 } |
      { kind: "cubic"; control1: Vec2; control2: Vec2; to: Vec2 })[];
  };
};

export type PathInfluence = { node: NodeId; weight: number };
export type WeightedPathPoint = { point: Vec2; influences?: PathInfluence[] };
export type WeightedPathSegment =
  | { kind: "line"; to: WeightedPathPoint }
  | { kind: "cubic"; control1: WeightedPathPoint; control2: WeightedPathPoint; to: WeightedPathPoint };

export type WeightedPath = {
  kind: "weighted_path";
  chain: NodeId[];
  spacing: number;
  start: number;
  mode?: PathMode;
  path: {
    start: WeightedPathPoint;
    closed?: boolean;
    segments: WeightedPathSegment[];
  };
};

export type ConstraintKind =
  | BonePath
  | ModifierKind
  | {
      kind: "ik";
      chain: NodeId[];
      target: NodeId;
      iterations: number;
      tolerance: number;
      pole: Vec2 | null;
    }
  | {
      kind: "transform";
      node: NodeId;
      target: NodeId;
      translation: boolean;
      rotation: boolean;
      scale: boolean;
      offset: Transform2d;
    };

export type Interpolation =
  | { mode: "stepped" }
  | { mode: "linear" }
  | { mode: "cubic_bezier"; control1: Vec2; control2: Vec2 };

export type ScalarKey = {
  time_s: number;
  value: number;
  interpolation: Interpolation;
};

export type Vec2Key = {
  time_s: number;
  value: Vec2;
  interpolation: Interpolation;
};

export type NodeTransformTrack = {
  node: NodeId;
  translation: Vec2Key[];
  rotation: ScalarKey[];
  scale: Vec2Key[];
  /** Omitted while empty so an older clip keeps its serialized bytes. */
  shear?: Vec2Key[];
};

export type AttachmentKey = {
  time_s: number;
  attachment: AttachmentId | null;
};

export type AttachmentTrack = {
  slot: SlotId;
  keys: AttachmentKey[];
};

export type DrawOrderKey = {
  time_s: number;
  draw_order: number;
};

export type DrawOrderTrack = {
  slot: SlotId;
  keys: DrawOrderKey[];
};

/** One keyed slot tint, in straight RGBA and clip-local seconds. */
export type SlotColorKey = {
  time_s: number;
  color: SlotColor;
  interpolation: Interpolation;
};

/**
 * Continuous per-slot RGBA tint track in one clip and one tint layer.
 *
 * `layer` is omitted on the wire for the default light end, which keeps a
 * light-only track byte-compatible with the legacy single-tint format. A slot
 * may carry at most one track per layer per clip.
 */
export type SlotColorTrack = {
  slot: SlotId;
  layer?: SlotTintLayer;
  keys: SlotColorKey[];
};

export type EventKey = {
  time_s: number;
  id: EventId;
  payload: Record<string, string>;
};

/** Free-form authoring commentary anchored to one clip and time. */
export type ClipNote = {
  clip: ClipId;
  time_s: number;
  text: string;
};

export type InfluenceTrack = { constraint: ConstraintId; keys: ScalarKey[] };

/** One keyable scalar channel of a path constraint's placement. */
export type PathKeyChannel = "start" | "spacing";

/**
 * Keyed `start` position and `spacing` of one path constraint in one clip.
 * Each channel holds before its first key and after its last one, and an
 * unkeyed channel keeps the constraint's authored constant.
 */
export type PathTrack = {
  constraint: ConstraintId;
  start: ScalarKey[];
  spacing: ScalarKey[];
  /** Sparse deformation of the path's own knots and handles. */
  deform?: PathDeform;
};

/** Displacement of one authored path point: a knot or a Bezier handle. */
export type PathPointOffset = { point: number; offset: Vec2 };

/**
 * Exact ordered rest points and wrap flag a deformation track was authored
 * against, in the start, control and end order the schema indexes.
 */
export type PathTopologyBinding = { points: Vec2[]; closed: boolean };

/** One keyed sparse deformation state of a path, in clip-local seconds. */
export type PathDeformKey = {
  time_s: number;
  offsets: PathPointOffset[];
  interpolation: Interpolation;
};

/** Sparse knot and handle deformation of one path constraint's own curve. */
export type PathDeform = {
  topology: PathTopologyBinding;
  keys: PathDeformKey[];
};

// Deformation data mirrors `MeshDeformTrack` in the schema. A track binds one
// canonical concrete mesh attachment by id and records the exact ordered rest
// vertices and triangle triples its offsets were authored against, so the
// editor can round-trip the binding without recomputing it.
export type MeshVertexOffset = { vertex: number; offset: Vec2 };

export type MeshGeometryBinding = {
  vertices: Vec2[];
  triangles: [number, number, number][];
};

export type MeshDeformKey = {
  time_s: number;
  offsets: MeshVertexOffset[];
  interpolation: Interpolation;
};

export type MeshDeformTrack = {
  attachment: AttachmentId;
  geometry: MeshGeometryBinding;
  keys: MeshDeformKey[];
};

export type ClipTimePoint = {
  playback_s: number;
  source_s: number;
};

export type ClipTimeMap = {
  points: ClipTimePoint[];
};

export type Clip = {
  influence_tracks?: InfluenceTrack[];
  mesh_deform_tracks?: MeshDeformTrack[];
  time_map?: ClipTimeMap;
  color_tracks?: SlotColorTrack[];
  path_tracks?: PathTrack[];
  id: ClipId;
  name: string;
  duration_s: number;
  looping: boolean;
  mask: MaskId | null;
  transform_tracks: NodeTransformTrack[];
  attachment_tracks: AttachmentTrack[];
  draw_order_tracks: DrawOrderTrack[];
  events: EventKey[];
};

export type PoseEntry = {
  node: NodeId;
  transform: Transform2d;
};

export type Pose = {
  id: PoseId;
  name: string;
  nodes: PoseEntry[];
};

export type SampleRequest = {
  clip: ClipId | null;
  pose: PoseId | null;
  skin: SkinId;
  time_s: number;
};

export type NodeSample = {
  id: NodeId;
  parent: NodeId | null;
  local: Transform2d;
  world: Affine2;
};

export type SlotSample = {
  clip_mask?: ClipMaskId;
  id: SlotId;
  bone: NodeId;
  layer: LayerId;
  draw_order: number;
  /** Omitted on the wire for `normal`; see {@link BlendMode}. */
  blend_mode?: BlendMode;
  /** Omitted on the wire for white; the evaluated straight RGBA multiplier. */
  tint?: SlotColor;
  /** Omitted on the wire when the slot has no two-color dark end. */
  dark_tint?: SlotColor;
  attachment_id: AttachmentId | null;
  pivot: Pivot | null;
  kind: AttachmentKind | null;
  attachment_world: Affine2 | null;
  visible: boolean;
};

export type Drawable = {
  clip_mask?: ClipMaskId;
  slot: SlotId;
  attachment_id: AttachmentId;
  layer: LayerId;
  draw_order: number;
  /** Omitted on the wire for `normal`; see {@link BlendMode}. */
  blend_mode?: BlendMode;
  /** Omitted on the wire for white; the evaluated straight RGBA multiplier. */
  tint?: SlotColor;
  /** Omitted on the wire when the drawable has no two-color dark end. */
  dark_tint?: SlotColor;
  pivot: Pivot;
  kind: AttachmentKind;
  attachment_world: Affine2;
};

export type Sample = {
  time_s: number;
  clip: ClipId | null;
  pose: PoseId | null;
  skin: SkinId;
  nodes: NodeSample[];
  slots: SlotSample[];
  slot_clips?: SlotClip[];
  drawables: Drawable[];
};

/**
 * One sampled mesh from `mesh_json`, in explicit coordinate spaces.
 *
 * `positions` are document-space rig units, Y-up, already resolved by the Rust
 * skin helper for rigid and weighted meshes. Draw them under an identity
 * document transform and never re-apply the slot's `attachment_world`.
 * `uvs` are region-relative 0..=1 texture coordinates, Y down from the region's
 * top-left, parallel to `positions`; `region` selects the source texture frame
 * and adds no offset. `indices` are flattened counter-clockwise triangles.
 */
export type MeshDraw = {
  slot: SlotId;
  attachment: AttachmentId;
  /**
   * Canonical concrete mesh attachment that supplied `positions`, `uvs` and
   * `indices`. Equal to `attachment` for a concrete mesh and the resolved link
   * source for a linked mesh, so renderers address shared geometry directly.
   */
  source_attachment: AttachmentId;
  layer: LayerId;
  draw_order: number;
  asset: AssetId;
  region: ImageRegion | null;
  position_space: "document";
  uv_space: "region";
  positions: Vec2[];
  uvs: Vec2[];
  indices: number[];
};

export type PlaybackEvent = {
  id: EventId;
  payload: Record<string, string>;
  occurrence_s: number;
  clip_time_s: number;
  event_index: number;
};

export type EventBatch = {
  clip: ClipId;
  looping: boolean;
  from_s: number;
  to_s: number;
  events: PlaybackEvent[];
};

export type Vec2Bounds = {
  min_x: number;
  max_x: number;
  min_y: number;
  max_y: number;
};

export type LoopPoseGap = {
  local_translation_units: number;
  local_rotation_rad: number;
  local_scale: number;
  world_translation_units: number;
  world_rotation_rad: number;
  world_scale: number;
};

export type PathTurnDiagnostic = {
  max_turn_rad: number;
  max_turn_time_s: number;
  total_turn_rad: number;
  corner_ratio: number;
};

export type NodeMotionDiagnostic = {
  node: NodeId;
  velocity_peak_units_per_s: number;
  velocity_peak_time_s: number;
  velocity_bounds_units_per_s: Vec2Bounds;
  acceleration_peak_units_per_s2: number;
  acceleration_peak_time_s: number;
  acceleration_bounds_units_per_s2: Vec2Bounds;
  jerk_peak_units_per_s3: number;
  jerk_peak_time_s: number;
  loop_gap: LoopPoseGap | null;
  /** Discrete world-origin path turns over the same uniform samples. */
  path_turn: PathTurnDiagnostic;
};

export type ContactWindow = {
  node: NodeId;
  start_s: number;
  end_s: number;
  max_slide_units: number | null;
};

export type JointAngleLimit = {
  node: NodeId;
  min_rad: number;
  max_rad: number;
};

export type ContactSlidingDiagnostic = {
  node: NodeId;
  window_index: number;
  start_s: number;
  end_s: number;
  anchor_units: Vec2;
  max_slide_units: number;
  max_slide_time_s: number;
  tolerance_units: number | null;
  exceeds_tolerance: boolean | null;
};

export type JointLimitViolation = {
  time_s: number;
  angle_rad: number;
  deviation_rad: number;
};

export type JointLimitDiagnostic = {
  node: NodeId;
  constraint?: ConstraintId | null;
  limit_min_rad: number;
  limit_max_rad: number;
  max_deviation_rad: number;
  worst_time_s: number;
  worst_angle_rad: number;
  violated: boolean;
  violations?: JointLimitViolation[];
};

export type DiagnosticIssue = {
  kind: "foot_slide" | "joint_break" | "loop_gap" | "loop_velocity"
    | "speed_spike" | "rotation_spike" | "jerk_spike" | "ground_penetration";
  severity: "warning" | "error";
  node: NodeId;
  time_s: number;
  value: number;
  threshold: number;
};

/** Checks one aggregated motion report covers, in runtime order. */
export type MotionReportCheck =
  | "support"
  | "loop"
  | "joint_limits"
  | "smoothness"
  | "collisions"
  | "mesh_distortion"
  | "balance"
  | "arcs"
  | "ground_penetration";

/** Whether one aggregated check was measured, and why not when it was not. */
export type MotionCheckAvailability =
  | { state: "measured" }
  | { state: "not_configured"; reason: string }
  | { state: "not_applicable"; reason: string }
  | { state: "unavailable"; reason: string };

export type MotionReportUnits =
  | "rig_units"
  | "rig_units_per_s"
  | "rig_units_per_s3"
  | "radians"
  | "radians_per_s"
  | "square_rig_units"
  | "dimensionless";

export type MotionReportExceptionMatch = {
  reason: string;
  stylization: boolean;
};

export type MotionReportFinding = {
  check: MotionReportCheck;
  kind: string;
  severity: "warning" | "error";
  node: NodeId | null;
  slot: SlotId | null;
  attachment: AttachmentId | null;
  triangle: number | null;
  time_s: number;
  frame: number | null;
  value: number;
  threshold: number | null;
  units: MotionReportUnits;
  uncertainty_s: number;
  intentional: MotionReportExceptionMatch | null;
};

export type MotionCheckReport = {
  check: MotionReportCheck;
  availability: MotionCheckAvailability;
  finding_count: number;
};

export type MotionReport = {
  clip: ClipId;
  duration_s: number;
  looping: boolean;
  sample_count: number;
  sample_dt_s: number;
  frame_rate: number | null;
  checks: MotionCheckReport[];
  findings: MotionReportFinding[];
  affected_frames: number[];
  intentional_finding_count: number;
  truncated: boolean;
  source_truncated: boolean;
};

export type MotionDiagnosticsReport = {
  clip: ClipId;
  looping: boolean;
  duration_s: number;
  sample_count: number;
  sample_dt_s: number;
  samples_evaluated: number;
  nodes: NodeMotionDiagnostic[];
  contacts: ContactSlidingDiagnostic[];
  joint_limits: JointLimitDiagnostic[];
  issues: DiagnosticIssue[];
  truncated: boolean;
};

export type MeshTriangleIssueKind = "collapsed" | "inverted";

export type MeshTriangleIssue = {
  kind: MeshTriangleIssueKind;
  slot: SlotId;
  attachment: AttachmentId;
  triangle: number;
  time_s: number;
  signed_area_units2: number;
  predicted_area_units2: number | null;
  area_ratio: number | null;
};

export type MeshSlotTriangleDiagnostic = {
  slot: SlotId;
  attachment: AttachmentId;
  triangle_count: number;
  mirrored: boolean;
  orientation_undefined_samples: number;
  collapsed_evaluations: number;
  inverted_evaluations: number;
  min_area_ratio: number | null;
};

export type MeshTriangleDiagnosticsReport = {
  clip: ClipId;
  looping: boolean;
  duration_s: number;
  sample_count: number;
  sample_dt_s: number;
  samples_evaluated: number;
  triangle_evaluations: number;
  skipped_triangles: number;
  collapsed_evaluations: number;
  inverted_evaluations: number;
  slots: MeshSlotTriangleDiagnostic[];
  issues: MeshTriangleIssue[];
  truncated: boolean;
};

export type PoseDefectKind =
  | "gap"
  | "detached_part"
  | "clipping"
  | "inverted_triangle"
  | "unstable_weights";

/** Complete per-kind counts; they cover findings the list may have shortened. */
export type PoseDefectCounts = {
  gap: number;
  detached_part: number;
  clipping: number;
  inverted_triangle: number;
  unstable_weights: number;
};

/** Unordered permit lists, mirroring `MeshSelfIntersectionOptions`. */
export type MeshSelfIntersectionOptions = {
  permitted_slot_pairs: [SlotId, SlotId][];
  permitted_attachment_pairs: [AttachmentId, AttachmentId][];
};

/** Stable identity of one triangle in a clipping finding. */
export type MeshIntersectingTriangle = {
  slot: SlotId;
  /** Canonical source attachment, so a linked mesh names its geometry owner. */
  attachment: AttachmentId;
  triangle: number;
  vertices: number[];
};

/**
 * One shared pose defect, tagged by `kind`.
 *
 * `id` is stable across evaluations: it names the location, never the time, so
 * the same finding repeats at each sample where the defect holds. Pair `id`
 * with `time_s` for one unique finding.
 */
export type PoseDefect =
  | {
      kind: "gap";
      id: string;
      time_s: number;
      slot: SlotId;
      attachment: AttachmentId;
      first_vertex: number;
      second_vertex: number;
      rest_distance_units: number;
      posed_distance_units: number;
      threshold_units: number;
    }
  | {
      kind: "detached_part";
      id: string;
      time_s: number;
      slot: SlotId;
      attachment: AttachmentId;
      first_island: number;
      second_island: number;
      rest_separation_units: number;
      posed_separation_units: number;
      growth_units: number;
      threshold_units: number;
    }
  | {
      kind: "clipping";
      id: string;
      time_s: number;
      first: MeshIntersectingTriangle;
      second: MeshIntersectingTriangle;
      region: Vec2[];
      overlap_area_units2: number;
      threshold_units2: number;
    }
  | {
      kind: "inverted_triangle";
      id: string;
      time_s: number;
      slot: SlotId;
      attachment: AttachmentId;
      triangle: number;
      signed_area_units2: number;
      rest_signed_area_units2: number;
    }
  | {
      kind: "unstable_weights";
      id: string;
      time_s: number;
      slot: SlotId;
      attachment: AttachmentId;
      first_vertex: number;
      second_vertex: number;
      weight_gradient: number;
      stretch_ratio: number;
      max_weight_gradient: number;
      max_stretch_ratio: number;
    };

/**
 * Explicit limits of one pose diagnostics call: finite, non-negative, in rig
 * units or square rig units. The defaults are the runtime's own.
 */
export type PoseDiagnosticThresholds = {
  max_gap_units: number;
  max_detachment_growth_units: number;
  min_overlap_area_units2: number;
  max_stretch_ratio: number;
  max_weight_gradient: number;
};

/** One clip request, forwarded to the shared runtime unchanged. */
export type PoseDiagnosticRequest = {
  clip: ClipId;
  pose: PoseId | null;
  skin: SkinId;
  sample_count: number;
  thresholds?: PoseDiagnosticThresholds;
  intersections?: MeshSelfIntersectionOptions;
  clipping?: boolean;
};

/** One evaluated pose of the report grid. */
export type PoseSampleDiagnostics = {
  time_s: number;
  counts: PoseDefectCounts;
  findings: PoseDefect[];
  truncated: boolean;
};

export type PoseDiagnosticReport = {
  clip: ClipId;
  pose: PoseId | null;
  skin: SkinId;
  looping: boolean;
  duration_s: number;
  sample_count: number;
  /** Distance between grid samples in seconds; `0` for a single sample. */
  sample_dt_s: number;
  samples_evaluated: number;
  /** Whether the clipping check ran. */
  clipping: boolean;
  counts: PoseDefectCounts;
  findings: PoseDefect[];
  truncated: boolean;
  /** Every configured check ran and found nothing. */
  healthy: boolean;
};

export type Snapshot = {
  revision: number;
  document: AnimDocument;
};

/**
 * One entry of the sampler's effective constraint evaluation order.
 *
 * `document_index` is the entry's position in `document.constraints`, and
 * `driver_depth` counts `parameter_driver` links to a source entry, so a
 * source that reads no driven parameter has depth `0`. The field is absent for
 * a stack entry, which always runs after the whole pre-pass.
 */
export type EvaluationStep = {
  id: string;
  document_index: number;
  driver_depth?: number;
};

/**
 * The two phases the sampler runs: the dependency-ordered driver pre-pass and
 * then every other entry in document order.
 */
export type ConstraintEvaluationOrder = {
  driver_prepass: EvaluationStep[];
  constraint_stack: EvaluationStep[];
};

/**
 * One authored `rotation_limit` entry that targets a node, as the sampler reads
 * it. The fields are orthogonal rather than one status, so a caller can
 * distinguish every case: `enabled` separates a disabled entry from a key that
 * resolves to zero, `span_inside_one_turn` marks a full-turn entry the solver
 * skips, `influence` separates a partial blend from a fully applied entry, and
 * `keyed` marks an influence that comes from a clip curve instead of `blend`.
 * Bounds are inclusive authored-space radians with +Y up.
 */
export type EffectiveRotationLimit = {
  constraint: string;
  document_index: number;
  min_rad: number;
  max_rad: number;
  enabled: boolean;
  influence: number;
  keyed: boolean;
  span_inside_one_turn: boolean;
  enforced: boolean;
  /** Present only when the request carried `rotation_rad`. */
  accepts?: boolean;
};

/**
 * `clip` and `time_s` must be supplied together: with both, a keyed influence is
 * resolved at that clip-local time; with neither, the reading is static. An
 * optional `rotation_rad` is a raw authored local angle, and every entry then
 * reports the sampler's own full-turn-aware `accepts` verdict for it.
 */
export type EffectiveRotationLimitsRequest = {
  node: string;
  clip?: string;
  time_s?: number;
  rotation_rad?: number;
};

export type EffectiveRotationLimits = {
  node: string;
  clip?: string;
  time_s?: number;
  rotation_rad?: number;
  limits: EffectiveRotationLimit[];
};

/** One role assignment returned by the bounded rig summary inspection. */
export type RigRoleAssignment = {
  role: string;
  target: ObjectRef;
};

/** One derived role hint for a node that carries no annotation role. */
export type RigRoleHint = {
  node: ObjectRef;
  role: string;
  side: "left" | "right" | null;
  rank: number;
  basis: "id" | "name";
  confidence: number;
};

/** One node whose id or name fits two different roles at equal strength. */
export type RigAmbiguousRoleHint = {
  node: ObjectRef;
  candidates: string[];
  basis: "id" | "name";
};

/** One authored contact or support point and the chain interval it sits on. */
export type RigContactChain = {
  point: ObjectRef;
  node: ObjectRef;
  kind: ContactPoint["kind"];
  chain: string[];
  depth: number;
};

/**
 * Compact deterministic rig summary derived from the validated document:
 * sorted role assignments, document-order explicit symmetric pairs, depth-first
 * root-to-leaf kinematic chains, the chains that are secondary motion because
 * they carry no authored contact point, each contact or support point with its
 * root-to-node interval, derived role hints for nodes without an annotation
 * role, ambiguous hints that were never resolved silently, and skeleton nodes
 * with no annotation role. Each list is bounded by the request limit and
 * reports its complete total; `truncated` is true when any list was cut.
 * Authored annotations always win over a hint.
 */
export type RigSummary = {
  roles: RigRoleAssignment[];
  total_roles: number;
  symmetric_pairs: SymmetricPair[];
  total_symmetric_pairs: number;
  chains: string[][];
  total_chains: number;
  secondary_chains: string[][];
  total_secondary_chains: number;
  contact_chains: RigContactChain[];
  total_contact_chains: number;
  role_hints: RigRoleHint[];
  total_role_hints: number;
  ambiguous_role_hints: RigAmbiguousRoleHint[];
  total_ambiguous_role_hints: number;
  unknown: ObjectRef[];
  total_unknown: number;
  truncated: boolean;
};

export type RigSummaryRequest = {
  limit?: number;
};

/**
 * Role evidence for one layer, echoed from the shared role vocabulary.
 * `basis` is the tier that produced the reading, such as `id` or `name`.
 */
export type LandmarkRole = {
  role: string;
  side: string | null;
  rank: number;
  basis: string;
  confidence: number;
};

/**
 * One layer and the landmark it may be bound to.
 *
 * A layer is one draw slot in document order: its `slot` id, the `attachment`
 * it draws and the name the role vocabulary read. `landmark` is the settled
 * skeleton node, `candidates` the equal-strength alternatives while the layer
 * is ambiguous, and `hint_source` says whether a manual pin came from the
 * request or from a persisted `landmark:<node>` slot annotation.
 */
export type LandmarkProposal = {
  layer: string;
  slot: string;
  attachment: string | null;
  name: string;
  role: LandmarkRole | null;
  landmark: string | null;
  basis: string | null;
  confidence: number;
  candidates: string[];
  hint_source: "request" | "annotation" | null;
  layer_locked: boolean;
  landmark_locked: boolean;
};

/** One layer whose equal-strength landmarks were reported, not settled. */
export type LandmarkAmbiguous = {
  layer: string;
  slot: string;
  candidates: string[];
};

/** One layer that stayed unassigned, with the reason it did. */
export type LandmarkMissing = {
  layer: string;
  slot: string;
  reason: string;
  layer_locked: boolean;
};

/** One explicit assignment the adapter refused instead of applying. */
export type LandmarkRejectedHint = {
  layer: string;
  landmark: string;
  reason: string;
};

/**
 * Read-only landmark proposals for one document, one entry per layer.
 *
 * `ambiguous` and `missing` stay separate instead of being folded into a
 * single guess, and `rejected_hints` keeps every refused assignment. Each
 * list is bounded by the request limit and reports its complete total;
 * `truncated` is true when any list was cut.
 */
export type LandmarkProposals = {
  proposals: LandmarkProposal[];
  total_proposals: number;
  ambiguous: LandmarkAmbiguous[];
  total_ambiguous: number;
  missing: LandmarkMissing[];
  total_missing: number;
  rejected_hints: LandmarkRejectedHint[];
  total_rejected_hints: number;
  truncated: boolean;
};

/**
 * One `landmark_proposals_json` request. Every member is optional, so an
 * empty object is the pure opt-in default: name and role evidence only, with
 * geometry off until `max_distance` names a positive radius in rig units.
 *
 * `hints` are explicit layer-to-landmark assignments; a persisted slot
 * annotation role `landmark:<node id>` carries the same evidence, and a
 * request hint wins over an annotation.
 */
export type LandmarkProposalsRequest = {
  hints?: { layer: string; landmark: string }[];
  max_distance?: number;
  tie_epsilon?: number;
  limit?: number;
};

/**
 * One confirmed landmark anchor in document space.
 *
 * `id` is the stable joint id the plan creates or updates, and `x`/`y` are the
 * joint origin in document space. An omitted `rotation_rad`/`scale` keeps the
 * authored rest orientation of the node an apply updates, so a rerun over a
 * rigged skeleton never re-aims a bone; a node the plan creates falls back to
 * zero rotation and unit scale. An explicit orientation always wins.
 */
export type RigLandmarkAnchor = {
  id: NodeId;
  x: number;
  y: number;
  rotation_rad?: number;
  scale?: Vec2;
};

/** One confirmed parent link for a landmark anchor. */
export type RigLandmarkLink = { parent: NodeId; child: NodeId };

/** One artwork slot binding to write with the planned chains. */
export type RigLandmarkSlot = { slot: SlotId; bone: NodeId };

/** One optional constraint, in the document's own constraint shape. */
export type RigLandmarkConstraint = {
  id: ConstraintId;
  name?: string;
  enabled?: boolean;
  blend?: number;
  kind: ConstraintKind;
};

/**
 * One `rig_from_landmarks_preview_json` / `rig_from_landmarks_apply_json`
 * request. `links` are optional: without them the planner infers parent links
 * from the shared joint-role vocabulary, and every chain ends at the
 * document's single skeleton root.
 *
 * An omitted `selection` applies every chain; an explicitly empty selection is
 * refused, so a narrowed apply can never widen by accident. `locked` adds node
 * ids to preserve beside the document's own `locked_bones`.
 */
export type RigFromLandmarksRequest = {
  base_revision?: number;
  anchors: RigLandmarkAnchor[];
  links?: RigLandmarkLink[];
  slots?: RigLandmarkSlot[];
  constraints?: RigLandmarkConstraint[];
  locked?: NodeId[];
  selection?: NodeId[];
};

/** What one apply does with a planned node. */
export type RigNodeAction = "create" | "update" | "preserve";

/** Whether one planned constraint is created or rewritten. */
export type RigConstraintAction = "create" | "update";

/** What one omission entry referred to. */
export type RigOmissionKind = "node" | "slot" | "constraint";

/** Why one request entry was omitted instead of applied. */
export type RigOmissionReason =
  | "locked"
  | "unselected"
  | "missing_landmark"
  | "unknown_node"
  | "unknown_slot";

/** One node a preview or apply would produce, rewrite or keep. */
export type RigPlannedNode = {
  id: NodeId;
  name: string;
  parent: NodeId | null;
  /** Document-space joint origin. */
  pivot: Vec2;
  /** Rest transform to author; always equal to `local`. */
  rest: Transform2d;
  /** Local pose to author; always equal to `rest`. */
  local: Transform2d;
  /** Euclidean link distance, null for a root or a zero-distance link. */
  length: number | null;
  action: RigNodeAction;
  /** Whether the node lies inside the requested chains. */
  selected: boolean;
  /** Whether the adapter inferred this node's parent link. */
  inferred_parent: boolean;
};

/** One artwork slot binding a preview or apply would write. */
export type RigPlannedSlot = { slot: SlotId; bone: NodeId };

/** One constraint a preview or apply would write. */
export type RigPlannedConstraint = {
  id: ConstraintId;
  name: string;
  enabled: boolean;
  blend: number;
  kind: ConstraintKind;
  action: RigConstraintAction;
};

/** One request entry a preview or apply omitted, with a stable reason. */
export type RigOmission = {
  kind: RigOmissionKind;
  id: string;
  reason: RigOmissionReason;
};

/** The complete read-only result of one auto-rig request. */
export type RigPlan = {
  /** Parent-first nodes in stable request order. */
  nodes: RigPlannedNode[];
  slot_bindings: RigPlannedSlot[];
  constraints: RigPlannedConstraint[];
  omissions: RigOmission[];
};

/** One preview or apply reply: the revision it was computed against and its plan. */
export type RigFromLandmarksResult = {
  revision: number;
  plan: RigPlan;
};


/**
 * One temporal contact window in clip seconds. An `explicit` entry is an
 * authored `foot_lock` interval inside the requested clip and carries its
 * constraint, enabled flag and the contact point ids authored on that node. An
 * `inferred` entry is a sampled stationary run of one authored contact or
 * support point and carries that point, its kind and the run's sample count.
 */
export type ContactWindowReading = {
  source: "explicit" | "inferred";
  constraint?: string;
  point?: string;
  node: string;
  kind?: ContactPoint["kind"];
  points?: string[];
  enabled?: boolean;
  start_s: number;
  end_s: number;
  samples?: number;
};

/** One authored window or point that produced no temporal evidence. */
export type ContactWindowGap = {
  constraint?: string;
  point?: string;
  node: string;
  reason: "out_of_clip_range" | "no_evidence";
};

/**
 * Bounded temporal contact windows for one requested clip: explicit authored
 * intervals and inferred stationary contact-point runs, plus unsupported
 * entries that never became a guessed window. Each list is bounded by the
 * request limit and reports its complete total.
 */
export type ContactWindowsResult = {
  clip: string;
  duration_s: number;
  sample_count: number;
  max_slide_units: number;
  windows: ContactWindowReading[];
  total_windows: number;
  unsupported: ContactWindowGap[];
  total_unsupported: number;
  truncated: boolean;
};

export type ContactWindowsRequest = {
  clip: string;
  sample_count?: number;
  max_slide_units?: number;
  limit?: number;
};

export type ExportFormat = "json" | "ron";

export type ExportResult = {
  revision: number;
  format: ExportFormat;
  document: string;
};

/**
 * Identity helper that makes the StageSample compatibility of runtime samples
 * a compile-time checked fact for the editor shell.
 */
export function toStageSample(sample: Sample): StageSample {
  return sample;
}
