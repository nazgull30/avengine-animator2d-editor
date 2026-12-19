// Typed mirror of the document-store command and response envelopes.

import type {
  AnimDocument,
  AssetId,
  BalanceReport,
  AttachmentId,
  Clip,
  ClipId,
  ClipMaskId,
  Constraint,
  ConstraintId,
  ContactWindow,
  EventBatch,
  Interpolation,
  JointAngleLimit,
  LockedKey,
  LockedColorKey,
  LockedTimeRange,
  LockedTrack,
  MaskId,
  MeshBoneInfluence,
  MeshBoneWeightLock,
  MeshCorrectiveShape,
  CorrectiveShapeId,
  MeshTriangleDiagnosticsReport,
  MeshVertexOffset,
  MotionDiagnosticsReport,
  MotionReport,
  MotionReportCheck,
  NodeId,
  ObjectAnnotation,
  ObjectRef,
  PathKeyChannel,
  PathPointOffset,
  PoseId,
  PoseDiagnosticReport,
  PoseDiagnosticRequest,
  Sample,
  SkinId,
  SlotId,
  SlotColor,
  SlotRange,
  SlotTintLayer,
  SlotRangeMask,
  Pivot,
  Transform2d,
  Vec2,
} from "./types";

export type TransformChannel =
  | "translation"
  | "rotation"
  | "scale"
  | "shear";

export type KeyframeEdit =
  | {
      clip: ClipId;
      node: NodeId;
      channel: "rotation";
      time_s: number;
      value: number;
      interpolation?: Interpolation;
    }
  | {
      clip: ClipId;
      node: NodeId;
      channel: "translation" | "scale" | "shear";
      time_s: number;
      value: Vec2;
      interpolation?: Interpolation;
    };

export type SetKeyframeCommand =
  | (Omit<Extract<KeyframeEdit, { channel: "rotation" }>, "channel"> & {
      type: "set_keyframe";
      channel: "rotation";
    })
  | (Omit<Extract<KeyframeEdit, { channel: "translation" | "scale" | "shear" }>, "channel"> & {
      type: "set_keyframe";
      channel: "translation" | "scale" | "shear";
    });

export type MoveKeyframeCommand = {
  type: "move_keyframe";
  clip: ClipId;
  node: NodeId;
  channel: TransformChannel;
  from_time_s: number;
  to_time_s: number;
};

export type RemoveKeyframeCommand = {
  type: "remove_keyframe";
  clip: ClipId;
  node: NodeId;
  channel: TransformChannel;
  time_s: number;
};

export type ReplaceDocumentCommand = {
  type: "replace_document";
  document: AnimDocument;
};

export type BatchCommand = {
  type: "batch";
  commands: Command[];
};

export type StackCommand =
  | { type: "switch_two_bone_ik_to_fk" | "switch_two_bone_fk_to_ik"; clip: ClipId; constraint: ConstraintId; time_s: number }
  | { type: "bake_modifiers"; clip: ClipId; fps: number }
  | ({ type: "add_constraint" } & Constraint)
  | ({ type: "update_constraint"; id: ConstraintId } & Partial<Omit<Constraint, "id">>)
  | { type: "move_constraint"; id: ConstraintId; direction: -1 | 1 }
  | { type: "delete_constraint"; id: ConstraintId }
  | { type: "set_influence_key"; clip: ClipId; constraint: ConstraintId; time_s: number;
      value: number; interpolation?: Interpolation }
  | { type: "remove_influence_key"; clip: ClipId; constraint: ConstraintId; time_s: number }
  | { type: "set_path_key"; clip: ClipId; constraint: ConstraintId; channel: PathKeyChannel;
      time_s: number; value: number; interpolation?: Interpolation }
  | { type: "remove_path_key"; clip: ClipId; constraint: ConstraintId; channel: PathKeyChannel;
      time_s: number }
  | { type: "set_path_deform_key"; clip: ClipId; constraint: ConstraintId; time_s: number;
      offsets: PathPointOffset[]; interpolation?: Interpolation }
  | { type: "remove_path_deform_key"; clip: ClipId; constraint: ConstraintId; time_s: number };

export type MeshKeyCommand = { clip: ClipId; attachment: AttachmentId } & (
  | { type: "set_mesh_deform_key"; time_s: number; offsets: MeshVertexOffset[]; interpolation?: Interpolation }
  | { type: "move_mesh_deform_key"; from_time_s: number; to_time_s: number }
  | { type: "remove_mesh_deform_key"; time_s: number }
);

export type MeshVertexCommand = { slot: SlotId; attachment: AttachmentId } & (
  | { type: "insert_mesh_vertex"; triangle: number; position: Vec2 }
  | { type: "move_mesh_vertex"; vertex: number; position: Vec2 }
  | { type: "remove_mesh_vertex"; vertex: number }
  | { type: "flip_mesh_diagonal"; edge: [number, number] }
);

export type SetMeshVertexWeights = {
  type: "set_mesh_vertex_weights";
  slot: SlotId;
  attachment: AttachmentId;
  vertices: number[];
  bone_influences: MeshBoneInfluence[];
};

/**
 * Weight authoring commands shared by the weights panel and the brush.
 *
 * `assign_automatic_mesh_weights` spreads one bone chain over the selected
 * vertices, `normalize_mesh_weights` renormalizes them around the locks, and
 * `set_mesh_weight_locks` replaces the persistent lock set. Every one of them
 * keeps the document's per-vertex total at 1.
 */
export type MeshWeightCommand =
  | {
      type: "assign_automatic_mesh_weights";
      slot: SlotId;
      attachment: AttachmentId;
      chain: NodeId[];
      vertices: number[];
      locks: (number | null)[][];
    }
  | {
      type: "normalize_mesh_weights";
      slot: SlotId;
      attachment: AttachmentId;
      vertices: number[];
      locks: boolean[][];
    }
  | {
      type: "set_mesh_weight_locks";
      slot: SlotId;
      attachment: AttachmentId;
      locks: MeshBoneWeightLock[];
    };

/** Bounded alpha coverage for one image attachment. */
export type ImageAlphaInput = {
  width: number;
  height: number;
  /** `alpha / 255` per pixel in row-major order, `width * height` values. */
  coverage: number[];
  /** Coverage at or above this value counts as solid; the schema default is 0.5. */
  threshold?: number;
  /** Triangulation density in pixels; omit for the boundary-only contour. */
  grid_step?: number | null;
};

/**
 * Replace one image attachment with a textured contour mesh.
 *
 * `alpha` is bounded coverage for exactly the attachment's source region; a
 * mesh needs schema v2, so the command upgrades the document in the same
 * revision and one undo restores the image part.
 */
export type ConvertImageAttachmentToMesh =
  | {
      type: "convert_image_attachment_to_mesh";
      slot: SlotId;
      attachment: AttachmentId;
      alpha: ImageAlphaInput;
    };

export type AssignAutomaticMeshWeights = Extract<
  MeshWeightCommand,
  { type: "assign_automatic_mesh_weights" }
>;
export type NormalizeMeshWeights = Extract<
  MeshWeightCommand,
  { type: "normalize_mesh_weights" }
>;
export type SetMeshWeightLocks = Extract<
  MeshWeightCommand,
  { type: "set_mesh_weight_locks" }
>;

export type MeshCorrectiveCommand =
  | { type: "set_mesh_corrective_shape"; attachment: AttachmentId; shape: MeshCorrectiveShape }
  | { type: "remove_mesh_corrective_shape"; attachment: AttachmentId; shape: CorrectiveShapeId };

export type RangeMaskCommand =
  | ({ type: "set_slot_range_mask" } & Omit<SlotRangeMask, "range"> & SlotRange)
  | { type: "remove_slot_range_mask"; id: ClipMaskId };

/** One animated key of a slot range clipping mask inside one clip. */
export type MaskKeyCommand =
  | {
      type: "set_mask_key";
      mask: ClipMaskId;
      clip: ClipId;
      time_s: number;
      active: boolean;
      offsets: Vec2[];
    }
  | { type: "remove_mask_key"; mask: ClipMaskId; clip: ClipId; time_s: number };

export type AnnotationCommand =
  | ({ type: "set_object_annotation" } & ObjectAnnotation)
  | { type: "remove_object_annotation"; target: ObjectRef };

export type SymmetryCommand =
  | { type: "set_symmetric_pair"; left: ObjectRef; right: ObjectRef }
  | { type: "remove_symmetric_pair"; left: ObjectRef; right: ObjectRef };

export type ContactPointCommand =
  | {
      type: "set_contact_point";
      id: string;
      name?: string;
      node: NodeId;
      kind: "contact" | "support";
      local: Vec2;
    }
  | { type: "remove_contact_point"; id: string };

export type LockCommand =
  | { type: "set_locked_bones"; nodes: NodeId[] }
  | { type: "set_locked_tracks"; tracks: LockedTrack[] }
  | { type: "set_locked_keys"; keys: LockedKey[] }
  | { type: "set_locked_time_ranges"; ranges: LockedTimeRange[] }
  | { type: "set_locked_color_keys"; keys: LockedColorKey[] }
  | { type: "set_locked_attachments"; attachments: AttachmentId[] }
  | { type: "set_locked_assets"; assets: AssetId[] };


/**
 * Per-slot two-color tint authoring in the document store.
 *
 * A static dark end is `null` when removed. Color keys address one tint end
 * explicitly, so a light key and a dark key at the same time are independent
 * edits. `reset_slot_tint` clears both ends and every key of that slot in all
 * clips; use `set_slot_dark_tint { dark_tint: null }` to remove only the dark
 * end of one slot's setup color.
 */
export type SlotTintCommand =
  | { type: "set_slot_dark_tint"; slot: SlotId; dark_tint: SlotColor | null }
  | {
      type: "set_slot_color_key";
      clip: ClipId;
      slot: SlotId;
      layer: SlotTintLayer;
      time_s: number;
      color: SlotColor;
      interpolation?: Interpolation;
    }
  | {
      type: "remove_slot_color_key";
      clip: ClipId;
      slot: SlotId;
      layer: SlotTintLayer;
      time_s: number;
    }
  | { type: "reset_slot_tint"; slot: SlotId };

/** Image region rectangle in source pixels: `[x, y, width, height]`. */
export type AtlasRegion = [number, number, number, number];

/** One packed region of an `avengine.texture-atlas` record. */
export type AtlasRegionRecord = {
  asset: AssetId;
  path?: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  source?: { width: number; height: number } | null;
  /** Authored trim inside the packed cell; preserved on import and re-import. */
  trim?: { x: number; y: number; width: number; height: number } | null;
  /** Clockwise quarter turns applied when the cell is drawn; 0..=3. */
  rotated?: number | null;
  /** Pivot in source pixels of the untrimmed, unrotated region. */
  pivot?: { x: number; y: number } | null;
};

/** Packed sheet record, versioned exactly as the schema crate reads it. */
export type AtlasMetadata = {
  format: string;
  version: number;
  image: string;
  size: { width: number; height: number };
  padding?: number;
  regions: AtlasRegionRecord[];
  assets?: {
    asset: AssetId;
    path?: string | null;
    source?: { width: number; height: number } | null;
  }[];
};

/** One attachment an import places on the sheet. */
export type AtlasPlacement = {
  attachment: AttachmentId;
  name?: string;
  slot: SlotId;
  asset: AssetId;
  pivot?: Pivot | null;
  size?: Vec2 | null;
};

/** Create one image attachment that samples an explicit region. */
export type CreateImageAttachmentCommand = {
  type: "create_image_attachment";
  slot: SlotId;
  id: AttachmentId;
  name?: string;
  asset: AssetId;
  region?: AtlasRegion | null;
  pivot?: Pivot | null;
  size: Vec2;
};

/**
 * Replace an image attachment's region in place, keeping the artwork where it
 * is on the stage: the command compensates the pivot by the same amount.
 */
export type CropImageAttachmentRegionCommand = {
  type: "crop_image_attachment_region";
  slot: SlotId;
  attachment: AttachmentId;
  region: AtlasRegion;
};

/** Selective region edit; `keep` leaves the stored region untouched. */
export type ImageRegionChange =
  | { type: "keep" }
  | { type: "whole" }
  | { type: "region"; region: AtlasRegion };

/** Adjust an image attachment's region, pivot and rig size together. */
export type SetImageAttachmentRegionCommand = {
  type: "set_image_attachment_region";
  slot: SlotId;
  attachment: AttachmentId;
  region?: ImageRegionChange;
  pivot?: Pivot | null;
  size?: Vec2 | null;
};

/**
 * Place one image attachment from source-space numbers: the untrimmed source
 * size in pixels, the pivot in source pixels, whole clockwise packing quarter
 * turns and the rig units one source pixel spans. The store derives the
 * displayed size and the pivot offset, so trimming and turning change the
 * region, the size and the rotation while the visible artwork keeps its place.
 * A separate PNG is the same arithmetic with the whole image as its cell and
 * no turn.
 */
export type SetImageAttachmentPlacementCommand = {
  type: "set_image_attachment_placement";
  slot: SlotId;
  attachment: AttachmentId;
  region?: AtlasRegion | null;
  source: [number, number];
  pivot: [number, number];
  turns: number;
  scale?: number;
};

/**
 * Move one existing attachment between two slots of its owning skin. The
 * record and every track, annotation and lock that names its id stay put;
 * only the owning slot skin entry changes.
 */
export type SetAttachmentSlotCommand = {
  type: "set_attachment_slot";
  slot: SlotId;
  attachment: AttachmentId;
  target_slot: SlotId;
};

/**
 * Assign dense draw order from one ordered list of every document slot,
 * lowest first. The store requires every slot exactly once, so a partial or
 * ambiguous list never commits, and only `draw_order` changes.
 */
export type SetSlotDrawOrderCommand = {
  type: "set_slot_draw_order";
  order: SlotId[];
};

/** Rename one asset id across the textures map and every attachment. */
export type RenameAssetCommand = {
  type: "rename_asset";
  from: AssetId;
  to: AssetId;
};

/** Apply one packed sheet record and its placements in a single revision. */
export type ImportAtlasMetadataCommand = {
  type: "import_atlas_metadata";
  atlas: AtlasMetadata;
  sheet: AssetId;
  sheet_path?: string | null;
  skin: SkinId;
  placements: AtlasPlacement[];
};

export type AtlasCommand =
  | CreateImageAttachmentCommand
  | CropImageAttachmentRegionCommand
  | SetImageAttachmentRegionCommand
  | SetImageAttachmentPlacementCommand
  | SetAttachmentSlotCommand
  | SetSlotDrawOrderCommand
  | RenameAssetCommand
  | ImportAtlasMetadataCommand;

export type MotionVariantChannel = {
  node: NodeId;
  translation_units: Vec2;
  rotation_rad: number;
};

export type MotionVariantSupport = {
  node: NodeId;
  local?: Vec2;
  target?: NodeId | null;
};

/** Closed procedural motion-variants request shared with the preview and bake. */
export type MotionVariantsRequest = {
  clip: ClipId;
  pose?: PoseId | null;
  skin: SkinId;
  seed: number;
  count: number;
  key_interval_s: number;
  channels: MotionVariantChannel[];
  support: MotionVariantSupport;
  sample_count: number;
};

export type BakeMotionVariantCommand = {
  type: "bake_motion_variant";
  request: MotionVariantsRequest;
  variant: number;
  start_s: number;
  end_s: number;
  fps: number;
};

export type Command =
  | BakeMotionVariantCommand
  | LockCommand
  | RangeMaskCommand
  | MaskKeyCommand
  | MeshCorrectiveCommand
  | MeshKeyCommand
  | MeshVertexCommand
  | SetMeshVertexWeights
  | MeshWeightCommand
  | ConvertImageAttachmentToMesh
  | StackCommand
  | ReplaceDocumentCommand
  | AnnotationCommand
  | SymmetryCommand
  | ContactPointCommand
  | SkeletonCommand
  | SlotTintCommand
  | { type: "set_node_inheritance"; node: NodeId; inherit_rotation: boolean; inherit_scale: boolean }
  | SetKeyframeCommand
  | MoveKeyframeCommand
  | RemoveKeyframeCommand
  | AtlasCommand
  | BatchCommand;

/**
 * Skeleton editing commands from the shared document-store contract.
 *
 * Each one is a single revision and a single undo step. `set_node_pose`
 * leaves an omitted field untouched, `set_node_parent` defaults to keeping
 * the sampled world pose, `mirror_nodes` names an empty node list for the
 * whole rig and `rest` defaults to keeping every bind pose byte-identical.
 */
export type SkeletonCommand =
  | {
      type: "add_node";
      id: NodeId;
      name?: string;
      parent: NodeId | null;
      local: Transform2d;
      rest?: Transform2d;
      length?: number | null;
      inherit_rotation?: boolean;
      inherit_scale?: boolean;
    }
  | {
      type: "set_node_pose";
      node: NodeId;
      local?: Transform2d;
      rest?: Transform2d;
      // An explicit null clears the bone length; an omitted field keeps it.
      length?: number | null;
      keep_world?: boolean;
    }
  | { type: "set_node_parent"; node: NodeId; parent: NodeId | null; keep_world?: boolean }
  | { type: "mirror_nodes"; axis: "x" | "y"; nodes?: NodeId[]; rest?: "keep" | "local" }
  | { type: "set_attachment_pivot"; slot: SlotId; attachment: AttachmentId; pivot: Pivot }
  | { type: "set_slot_default_attachment"; slot: SlotId; attachment: AttachmentId; skin?: SkinId };

export type KeyframeTarget = {
  clip: ClipId;
  node: NodeId;
  channel: TransformChannel;
  time_s: number;
};

export type MoveKeyframeTarget = {
  clip: ClipId;
  node: NodeId;
  channel: TransformChannel;
  from_time_s: number;
  to_time_s: number;
};

export type ErrorCode =
  | "stale_revision"
  | "invalid_argument"
  | "unknown_id"
  | "invalid_document"
  | "parse_error"
  | "unsupported_schema_version"
  | "not_loaded"
  | "sample_error"
  | "mesh_error"
  | "playback_error"
  | "motion_error"
  | "mix_error"
  | "retarget_error"
  | "procedural_error"
  | "balance_error";

export type WireError = {
  code: ErrorCode | string;
  message: string;
  expected?: number;
  actual?: number;
  variant?: string;
  kind?: string;
  /** Structured field name for validation rejections; never reworded. */
  field?: string;
  [key: string]: unknown;
};

export type FailureEnvelope = {
  ok: false;
  revision: number;
  error: WireError;
};

export type LoadEnvelope =
  | { ok: true; revision: number }
  | FailureEnvelope;

export type MutationEnvelope =
  | {
      ok: true;
      revision: number;
      metrics?: Record<string, unknown>[];
    }
  | FailureEnvelope;

export type ExportEnvelope =
  | {
      ok: true;
      revision: number;
      format: "json" | "ron";
      document: string;
    }
  | FailureEnvelope;

export type SnapshotEnvelope =
  | { ok: true; revision: number; document: AnimDocument }
  | FailureEnvelope;

export type EvaluationOrderEnvelope =
  | {
      ok: true;
      revision: number;
      order: import("./types").ConstraintEvaluationOrder;
    }
  | FailureEnvelope;

export type EffectiveRotationLimitsEnvelope =
  | {
      ok: true;
      revision: number;
      node: string;
      clip?: string;
      time_s?: number;
      rotation_rad?: number;
      limits: import("./types").EffectiveRotationLimit[];
    }
  | FailureEnvelope;

export type RigSummaryEnvelope =
  | ({
      ok: true;
      revision: number;
    } & import("./types").RigSummary)
  | FailureEnvelope;

export type LandmarkProposalsEnvelope =
  | ({
      ok: true;
      revision: number;
    } & import("./types").LandmarkProposals)
  | FailureEnvelope;

export type RigFromLandmarksEnvelope =
  | ({
      ok: true;
      revision: number;
    } & { plan: import("./types").RigPlan })
  | FailureEnvelope;

export type ContactPointsEnvelope =
  | ({
      ok: true;
      revision: number;
    } & import("./types").ContactPointsResult)
  | FailureEnvelope;

export type ContactWindowsEnvelope =
  | ({
      ok: true;
      revision: number;
    } & import("./types").ContactWindowsResult)
  | FailureEnvelope;

export type SampleEnvelope =
  | { ok: true; revision: number; sample: import("./types").Sample }
  | FailureEnvelope;

export type MeshEnvelope =
  | { ok: true; revision: number; meshes: import("./types").MeshDraw[] }
  | FailureEnvelope;

export type StartEventsRequest = {
  clip: ClipId;
  base_revision?: number;
};

export type AdvanceEventsRequest = {
  clip: ClipId;
  from_s: number;
  to_s: number;
  base_revision?: number;
};

export type PlaybackResult = {
  revision: number;
  batch: EventBatch;
};

export type PlaybackEnvelope =
  | { ok: true; revision: number; batch: EventBatch }
  | FailureEnvelope;

export type BalanceRequest = {
  clip?: ClipId | null;
  pose?: PoseId | null;
  skin?: SkinId;
  time_s?: number;
};

export type BalanceEnvelope =
  | {
      ok: true;
      revision: number;
      clip?: ClipId;
      pose?: PoseId;
      skin: SkinId;
      time_s: number;
      report: BalanceReport;
    }
  | FailureEnvelope;

export type MotionDiagnosticsRequest = {
  clip: ClipId;
  pose: PoseId | null;
  skin: SkinId;
  sample_count: number;
  contact_windows?: ContactWindow[];
  joint_limits?: JointAngleLimit[];
  thresholds?: {
    joint_break_units?: number;
    loop_gap_units?: number;
    loop_velocity_units_per_s?: number;
    speed_units_per_s?: number;
    rotation_rad_per_s?: number;
    jerk_units_per_s3?: number;
    ground_y_units?: number;
    ground_nodes?: NodeId[];
  };
  base_revision?: number;
};

export type MotionDiagnosticsResult = {
  revision: number;
  report: MotionDiagnosticsReport;
};

export type MotionDiagnosticsEnvelope =
  | { ok: true; revision: number; report: MotionDiagnosticsReport }
  | FailureEnvelope;

/** One declared intentional deviation, matched in request order. */
export type MotionReportException = {
  check: MotionReportCheck;
  kind?: string | null;
  node?: NodeId | null;
  from_s: number;
  to_s: number;
  reason: string;
  stylization?: boolean;
};

/** Opt-in measurement members of one aggregated report request. */
export type MotionReportOptions = {
  frame_rate?: number | null;
  arc_corner_ratio?: number | null;
  mesh?: boolean;
  collisions?: boolean;
  balance?: boolean;
  exceptions?: MotionReportException[];
};

/** One aggregated report request: the diagnostics request plus opt-in checks. */
export type MotionReportRequest = MotionDiagnosticsRequest & MotionReportOptions;

export type MotionReportResult = {
  revision: number;
  report: MotionReport;
};

export type MotionReportEnvelope =
  | { ok: true; revision: number; report: MotionReport }
  | FailureEnvelope;

export type MeshTriangleThresholds = {
  min_area_ratio?: number;
  min_area_units2?: number | null;
};

export type MeshTriangleDiagnosticsRequest = {
  clip: ClipId;
  pose: PoseId | null;
  skin: SkinId;
  sample_count: number;
  thresholds?: MeshTriangleThresholds;
  base_revision?: number;
};

export type MeshTriangleDiagnosticsResult = {
  revision: number;
  report: MeshTriangleDiagnosticsReport;
};

export type MeshTriangleDiagnosticsEnvelope =
  | { ok: true; revision: number; report: MeshTriangleDiagnosticsReport }
  | FailureEnvelope;

/**
 * One pose defect diagnostics result.
 *
 * The request is the shared runtime `PoseDiagnosticRequest` verbatim, so the
 * geometry, thresholds and finding ids stay the runtime's; the adapter only
 * forwards it and parses the envelope.
 */
export type PoseDiagnosticsResult = {
  revision: number;
  report: PoseDiagnosticReport;
};

export type PoseDiagnosticsEnvelope =
  | { ok: true; revision: number; report: PoseDiagnosticReport }
  | FailureEnvelope;

export type { PoseDiagnosticRequest };

export type ApplyRequest = {
  base_revision: number;
  command: Command;
};

export type MixLayerMode = "override" | "additive";

export type DiscreteTrackPolicy =
  | "topmost_active_layer"
  | "bottommost_active_layer";

export type MixLayer = {
  clip: ClipId;
  time_s: number;
  weight: number;
  mode: MixLayerMode;
  mask?: MaskId | null;
  // The runtime `MixLayer` also has an `enabled` flag, but the committed WASM
  // package predates it and refuses the field. The editor therefore leaves a
  // hidden layer out of the request, which samples identically.
};

export type MixRequest = {
  pose: PoseId | null;
  skin: SkinId;
  layers: MixLayer[];
  discrete_policy: DiscreteTrackPolicy;
  base_revision?: number;
};

export type CrossfadeRequest = {
  from_clip: ClipId;
  from_time_s: number;
  to_clip: ClipId;
  to_time_s: number;
  blend: number;
  mask?: MaskId | null;
  pose: PoseId | null;
  skin: SkinId;
  discrete_policy: DiscreteTrackPolicy;
  base_revision?: number;
};

export type MixResult = {
  revision: number;
  sample: Sample;
};

export type MixEnvelope =
  | { ok: true; revision: number; sample: Sample }
  | FailureEnvelope;

export type RetargetSourceFormat = "json" | "ron";

export type RetargetRequest = {
  source: string;
  source_format: RetargetSourceFormat;
  source_clip: ClipId;
  target_clip: ClipId;
  node_map: Record<NodeId, NodeId>;
  translation_scale: Vec2;
  speed?: number;
  amplitude?: number;
  mirror?: boolean;
  /** Source IDs. An explicit selection transfers only these transform tracks. */
  included_nodes?: NodeId[];
  /**
   * How an enabled target modifier stack is treated. Omitted keeps the strict
   * rejection of any enabled target constraint; `"live"` lets the target stack
   * modify the clip at sampling time; `"suppress"` returns one zero influence
   * key per target constraint so the stack is inert for this clip only.
   */
  target_stack?: "live" | "suppress";
  slot_map?: Record<SlotId, SlotId>;
  attachment_map?: Record<AttachmentId, AttachmentId>;
  mask_map?: Record<MaskId, MaskId>;
  base_revision?: number;
};

export type RetargetResult = {
  revision: number;
  clip: Clip;
  /**
   * Minimum document `schema_version` the target must declare after inserting
   * `clip`: the target's own version, raised to 2 when the clip carries
   * influence tracks (`target_stack: "suppress"`). A scratch document staged
   * for preview must declare at least this version.
   */
  schema_version: number;
};

export type RetargetEnvelope =
  | { ok: true; revision: number; clip: Clip; schema_version: number }
  | FailureEnvelope;

export type CubicEasing = {
  control1: Vec2;
  control2: Vec2;
};

export type BreathingRequest = {
  clip: ClipId;
  name?: string;
  torso: NodeId;
  duration_s: number;
  torso_translation_units: Vec2;
  torso_rotation_rad: number;
  easing: CubicEasing;
  base_revision?: number;
};

export type WalkCycleBindings = {
  left_leg: NodeId;
  right_leg: NodeId;
  left_arm: NodeId;
  right_arm: NodeId;
  torso?: NodeId | null;
};

/**
 * Limb phase offsets in clip cycles. Any omitted field keeps the generator
 * default: `0.5` alternating legs, `0.5` counter-swinging arms and `0.25`
 * torso bob.
 */
export type WalkCyclePhases = {
  leg_phase_offset_cycles?: number;
  arm_phase_offset_cycles?: number;
  torso_phase_offset_cycles?: number;
};

export type WalkCycleRequest = {
  clip: ClipId;
  name?: string;
  bindings: WalkCycleBindings;
  duration_s: number;
  leg_swing_rad: number;
  arm_swing_rad: number;
  torso_bob_units: Vec2;
  /** Limb phases; omit for an ordinary alternating paired walk. */
  phases?: WalkCyclePhases;
  easing: CubicEasing;
  /** Forward travel per cycle in rig units; enables planted composition. */
  stride_units?: number;
  /** Forward speed in rig units per second; derived stride wins over stride_units. */
  speed_units_per_s?: number;
  /** Fraction of the cycle each foot stays planted, `0.5..=0.95`. */
  support_fraction?: number;
  /** Swing apex height above the ankle rest height, in rig units. */
  lift_units?: number;
  /** Lateral hip sway towards the planted foot, in rig units. */
  weight_shift_units?: number;
  /** Swing each arm against its same-side leg; defaults to true. */
  arm_counter_swing?: boolean;
  base_revision?: number;
};

export type AnticipationRequest = {
  clip: ClipId;
  name?: string;
  node: NodeId;
  duration_s: number;
  translation_units: Vec2;
  rotation_rad: number;
  easing: CubicEasing;
  base_revision?: number;
};

export type FollowThroughRequest = {
  clip: ClipId;
  name?: string;
  node: NodeId;
  duration_s: number;
  lead_stop_s: number;
  translation_units: Vec2;
  rotation_rad: number;
  oscillations: number;
  damping: number;
  easing: CubicEasing;
  base_revision?: number;
};

export type GeneratedClipResult = {
  revision: number;
  clip: Clip;
};

export type ProceduralEnvelope =
  | { ok: true; revision: number; clip: Clip }
  | FailureEnvelope;
