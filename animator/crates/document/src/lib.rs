//! Atomic revisioned document store for animator schema documents.
//!
//! Every accepted mutation is applied to a staged clone of the document,
//! validated with the schema crate, and only then committed with the next
//! revision. Commands are FIFO per store; readers observe a whole revision.
//! See [`DocumentStore`] and the JSON envelope helpers [`DocumentStore::apply_json`].
//!
//! Documents start at schema v1. A command that introduces a v2 modifier-stack
//! construct upgrades `schema_version` to v2, `create_linked_mesh_attachment`
//! upgrades a v1 or v2 document directly to v3, and `set_slot_range_mask`
//! upgrades any older document to v4, inside the same revision; nothing
//! downgrades a document, and undo restores the previous version byte for byte.

pub mod annotations;
pub mod authorship;
pub mod auto_weights;
mod contact_drift_edit;
pub mod image_mesh;
pub mod image_region_edit;
mod key_lock;
pub mod lock;
pub mod mass;
pub mod mesh_corrective_edit;
pub mod mesh_deform_edit;
pub mod mesh_diagonal_edit;
pub mod mesh_vertex_edit;
pub mod mesh_weight_edit;
pub mod mesh_weight_smoothing;
pub mod mesh_weights;
pub mod points;
pub mod proposal;
pub mod rig_from_landmarks;
mod slot_binding;
mod skeleton_edit;
pub mod symmetry;
mod time_range_lock;

pub use annotations::{
    AnnotationEditError, find_object_annotation, object_roles, object_tags,
    remove_object_annotation, set_object_annotation, targets_with_role, targets_with_tag,
};
pub use authorship::EditAuthor;
pub use auto_weights::{AutomaticWeightError, assign_automatic_mesh_weights};
pub use image_mesh::{
    DEFAULT_IMAGE_MESH_THRESHOLD, ImageAlphaInput, ImageMeshError, ImageMeshGeometry,
    ImageMeshSummary, convert_image_attachment_to_mesh, image_alpha_mesh,
};
pub use key_lock::{
    LockedColorKeyState, LockedKeyState, ensure_locked_color_keys_unchanged,
    ensure_locked_keys_unchanged, is_locked_key, snapshot_locked_color_keys, snapshot_locked_keys,
};
pub use lock::{
    LockedAssetState, LockedAttachmentState, LockedBoneState, LockedTrackState,
    ensure_locked_assets_unchanged, ensure_locked_attachments_unchanged,
    ensure_locked_bones_unchanged, ensure_locked_tracks_unchanged, is_locked_asset,
    is_locked_attachment, is_locked_bone, is_locked_track, snapshot_locked_assets,
    snapshot_locked_attachments, snapshot_locked_bones, snapshot_locked_tracks,
};
pub use mass::{
    SegmentMassEditError, find_segment_mass, remove_segment_mass, segment_mass,
    set_segment_mass,
};
pub use mesh_diagonal_edit::{MeshDiagonalEditError, MeshDiagonalFlipSummary, flip_mesh_diagonal};
pub use mesh_vertex_edit::{
    MAX_VERTEX_RING, MeshVertexEditError, MeshVertexEditSummary, insert_mesh_vertex,
    move_mesh_vertex, remove_mesh_vertex,
};
pub use mesh_weight_smoothing::{MeshWeightSmoothingError, smooth_mesh_weights};
pub use mesh_weights::{MeshWeightNormalizationError, normalize_mesh_weights};
pub use points::{
    PointEditError, contact_points_of_node, drop_contact_points_of_node, find_contact_point,
    remove_contact_point, set_contact_point,
};
pub use proposal::{ProposedEditSelection, ProposedKeyEdit, apply_proposed_edits};
pub use symmetry::{
    find_symmetric_pair, remove_symmetric_pair, set_symmetric_pair, symmetric_counterpart,
};
pub use time_range_lock::{
    LockedTimeRangeState, ensure_locked_time_ranges_unchanged, is_protected_time,
    snapshot_locked_time_ranges,
};

use std::cell::RefCell;
use std::fmt;
use std::rc::Rc;

use avengine_animator_runtime::{
    Affine2, DEFAULT_MOTION_FILTER_PASSES, DEFAULT_MOTION_FILTER_STRENGTH,
    DEFAULT_MOTION_FILTER_TOLERANCE, DEFAULT_MOTION_SIMPLIFY_SAMPLES_PER_SPAN,
    DEFAULT_MOTION_SIMPLIFY_TOLERANCE, DEFAULT_PROCEDURAL_BAKE_SAMPLES_PER_SPAN,
    DEFAULT_PROCEDURAL_BAKE_TOLERANCE, MotionFilterOptions, MotionSimplifyOptions,
    MotionVariantsRequest, NodeSample, ProceduralBakeOptions, Sample, SampleError, SampleRequest,
    bake_motion_variant_interval, bake_procedural_motion,
    clip_mask_allows_node, compose_world, filter_clip_motion, repair_clip_loop_seam,
    reparent_local, rest_skeleton, sample_skeleton, simplify_clip_motion,
};
use avengine_animator_schema::{
    AnimDocument, AssetId, AtlasMetadata, Attachment, AttachmentId, AttachmentKind, Clip,
    ClipId, ClipMaskId,
    Constraint, ConstraintId, ConstraintKind, ContactPoint, ContactPointId, ContactPointKind,
    DEFAULT_BLEND, InfluenceTrack, Interpolation, LockedColorKey, LockedKey, LockedTimeRange,
    LockedTrack, MaskClipKey, MaskClipTrack, NodeId,
    NodeTransformTrack, ObjectRef, PathDeform, PathDeformKey, PathKeyChannel, PathPointOffset,
    PathTopologyBinding, PathTrack, Pivot, PoseId, SCHEMA_VERSION,
    SCHEMA_VERSION_V2, SCHEMA_VERSION_V3, SCHEMA_VERSION_V4, SCHEMA_VERSION_V6, SCHEMA_VERSION_V7,
    SCHEMA_VERSION_V8, SCHEMA_VERSION_V9, ScalarKey, SkinId,
    SlotColor, SlotColorKey, SlotColorTrack, SlotId, SlotRange, SlotRangeMask, SlotSkin,
    SlotTintLayer, Transform2d,
    ValidationError, Vec2, Vec2Key,
};
use serde::{Deserialize, Serialize};

/// Default number of undo states retained by a store.
pub const DEFAULT_HISTORY_LIMIT: usize = 64;

/// Smallest `fps` accepted by [`Command::BakeModifiers`].
pub const MIN_BAKE_FPS: u32 = 1;

/// Largest `fps` accepted by [`Command::BakeModifiers`].
pub const MAX_BAKE_FPS: u32 = 120;

/// Upper bound on the `1 / fps` intervals a single bake may sample.
pub const MAX_BAKE_FRAMES: usize = 12_000;

/// Upper bound on `frames * skeleton nodes` locals a single bake may solve.
pub const MAX_BAKE_NODE_SAMPLES: usize = 120_000;

/// Largest world-joint movement, in rig units, tolerated when a two-bone IK/FK
/// switch re-samples the requested frame.
///
/// The switching commands sample the chain before the edit and again after it,
/// then compare the root, mid and tip world origins plus the tip bone end. Any
/// discrepancy above this distance rejects the edit instead of committing a
/// pose that moved. Exact bakes reproduce the frame bit for bit; an IK solve
/// reproduces the FK end effector within floating-point noise far below it.
pub const TWO_BONE_SWITCH_TOLERANCE: f64 = 1e-9;

/// Stable wire error codes for command failures.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    StaleRevision,
    InvalidArgument,
    UnknownId,
    InvalidDocument,
    ParseError,
    UnsupportedSchemaVersion,
    NotLoaded,
}

/// Keyframe value: scalar for rotation, vector for translation, scale and shear.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum KeyValue {
    Scalar(f64),
    Vec2(Vec2),
}

pub use avengine_animator_schema::TransformChannel;

fn default_true() -> bool {
    true
}

/// Distinguish an absent field from an explicit `null` on a nested option.
///
/// `Option<Option<T>>` alone collapses both cases into `None`, which would make
/// an explicit reset indistinguishable from an omitted field. Deserializing the
/// inner option first keeps `null` as `Some(None)` and a value as
/// `Some(Some(value))`, while `#[serde(default)]` keeps an absent field at the
/// outer `None`.
fn deserialize_some<'de, T, D>(deserializer: D) -> Result<Option<T>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    T::deserialize(deserializer).map(Some)
}

/// Wire command payload. JSON and RON use the internally tagged `type` field.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Command {
    /// Replace the complete validated document (also accepts schema edits that
    /// do not yet have a typed command).
    ReplaceDocument { document: AnimDocument },
    /// Insert or replace one keyframe at an exact `time_s`.
    SetKeyframe {
        clip: ClipId,
        node: NodeId,
        channel: TransformChannel,
        time_s: f64,
        value: KeyValue,
        #[serde(default)]
        interpolation: Interpolation,
    },
    /// Replace one node's independent transform inheritance flags.
    ///
    /// `inherit_rotation` and `inherit_scale` are set together in one atomic,
    /// revisioned edit, because a solver reads both at once and a half-written
    /// pair would sample a pose that no command ever requested. `false` stops
    /// the node composing that component of its parent's world transform;
    /// translation is always inherited. Both default to `true` in the schema,
    /// and a legacy document that omits them samples the exact legacy world.
    SetNodeInheritance {
        node: NodeId,
        inherit_rotation: bool,
        inherit_scale: bool,
    },
    /// Move one node under a new parent while preserving its sampled world
    /// pose at every reference frame of the document.
    ///
    /// `parent: None` makes the node a root, which schema validation accepts
    /// only when no other root would remain. The command composes the moved
    /// node through the new parent's existing inheritance flags, so an
    /// independent rotation or scale keeps the exact world it had before.
    ///
    /// Reference frames are the base pose (`local`), the bind pose (`rest`) and
    /// every transform-key time in each unmasked clip of the moved node, its
    /// whole subtree, its old ancestor chain and the new parent's ancestor
    /// chain. At those times the node's world is preserved to within
    /// [`avengine_animator_runtime::AFFINE_TRS_TOLERANCE`]; missing channels of
    /// an existing track, and a clip that had no track for the moved node, get
    /// keys at every reference time so the whole local transform, not only the
    /// channel that had a key, is compensated. A clip whose mask excludes the
    /// moved node cannot animate it and is skipped. Interpolation between
    /// reference frames is not re-solved, constraints run after the compensated
    /// locals and are not inverted, and a named pose is not a reference frame.
    ///
    /// The whole edit is atomic: a self-parent, a missing parent, a cycle, a
    /// singular new parent frame or a local that would need shear is rejected
    /// as `invalid_argument` (a missing parent id is `unknown_id`) and the
    /// document, revision and history stay untouched. Undo and redo reverse
    /// and replay the parent, `local`, `rest` and key writes in one revision.
    /// Compensate the moved node's world at every reference frame, exactly as
    /// before. When `keep_world` is `false` the node keeps its authored
    /// `local`, `rest` and clip keys, so the editor's unbound parent change is
    /// one typed command instead of a whole-document write.
    SetNodeParent {
        node: NodeId,
        parent: Option<NodeId>,
        #[serde(default = "default_true")]
        keep_world: bool,
    },
    /// Replace the whole list of authoring-locked bones.
    ///
    /// Every id must name an existing node and may appear at most once. The
    /// list answers one question: which bones are protected from authored
    /// edits. An empty list unlocks every bone, so locking never traps a
    /// document; this command is the only path that may change the list and is
    /// never refused by an existing lock, which keeps explicit unlocking
    /// possible.
    ///
    /// While a bone is listed, any command that changes its authored state is
    /// rejected atomically as `invalid_argument`: its `Node` record (name,
    /// parent, `rest`, `local`, inheritance flags, length), its transform track
    /// in any clip (including creating or removing one) and its transform entry
    /// in any named pose. The check applies to every kind of edit, so a clip
    /// correction, a bake, a parent move that compensates ancestor keys or a
    /// whole `replace_document` cannot bypass it. A batch is checked command by
    /// command on the same staged clone, so unlocking, editing and re-locking in
    /// one batch does not survive a rejected step. The list is version-neutral
    /// and omitted from the document while empty.
    SetLockedBones { nodes: Vec<NodeId> },
    /// Replace the whole list of authoring-locked animation tracks.
    ///
    /// Each entry names one existing clip and node whose transform track in
    /// that clip is protected from authored edits, including the future
    /// creation of a track that does not exist yet. A pair may appear at most
    /// once. An empty list unlocks every track; this command is never refused
    /// by an existing lock, which keeps explicit unlocking possible.
    ///
    /// While a pair is listed, any command that changes that specific track is
    /// rejected atomically as `invalid_argument`: setting, moving or removing
    /// one of its keys, a bulk bake, a clip-wide correction or a whole
    /// `replace_document`. Editing another node's track in the same clip, or
    /// the same node's track in another clip, stays possible. A bone lock
    /// still protects every track of a locked bone independently. The list is
    /// version-neutral and omitted from the document while empty.
    SetLockedTracks { tracks: Vec<LockedTrack> },
    /// Replace the whole list of authoring-locked transform keys.
    ///
    /// Every entry must name an existing clip, an existing skeleton node and an
    /// existing key at that clip, node, channel and exact `time_s`; the same key
    /// may appear at most once. The list answers one question: which individual
    /// keys are protected from authored edits. An empty list unlocks every key,
    /// so locking never traps a document; this command is the only path that may
    /// change the list and is never refused by an existing lock, which keeps
    /// explicit unlocking possible.
    ///
    /// While a key is listed, any command that changes its value or
    /// interpolation is rejected atomically as `invalid_argument`: overwriting
    /// it, moving it or removing it, alone, in a batch, through a whole
    /// `replace_document` or through a clip-wide bake. Other keys of the same
    /// channel or other channels of the same track stay editable. A batch is
    /// checked command by command on the same staged clone, so unlocking,
    /// editing and re-locking in one batch does not survive a rejected step. The
    /// list is version-neutral and omitted from the document while empty.
    SetLockedKeys { keys: Vec<LockedKey> },
    /// Replace the whole list of authoring-locked slot tint keys.
    ///
    /// Each entry names one clip, slot, tint layer and exact `time_s` whose
    /// current [`SlotColorKey`](avengine_animator_schema::SlotColorKey) value and
    /// interpolation are protected. The light and dark layers of a slot are
    /// independent, so locking one end never protects the other. The light end
    /// of the layer defaults to light, and an empty list unlocks every slot tint
    /// key. Requires schema v7 because the key it names lives on a v7 track.
    SetLockedColorKeys { keys: Vec<LockedColorKey> },
    /// Replace the whole list of authoring-locked attachments.
    ///
    /// Each entry names one existing attachment by its document-wide stable id
    /// whose whole record - `name`, `pivot` and every member of `kind`, so the
    /// image `region`, the displayed `size`, the sampled `asset` and mesh
    /// geometry and weights - is protected from authored edits. This is the one
    /// narrow lock that covers image-side state: a region, pivot or size edit, a
    /// crop, a shared asset rename, a bulk atlas import and a whole
    /// `replace_document` are all refused atomically while the attachment is
    /// listed. An unlocked attachment of the same slot, asset or sheet stays
    /// editable, so it is neither a slot, asset nor clip lock.
    ///
    /// Every id must name an existing attachment and may appear at most once.
    /// An empty list unlocks every attachment, so locking never traps a
    /// document; this command is the only path that may change the list and is
    /// never refused by an existing lock, which keeps explicit unlocking
    /// possible. A batch is checked command by command on the same staged clone,
    /// so unlocking, editing and re-locking in one batch does not survive a
    /// rejected step. The list is version-neutral and omitted from the document
    /// while empty.
    SetLockedAttachments { attachments: Vec<AttachmentId> },
    /// Replace the whole list of authoring-locked assets.
    ///
    /// Each entry names one declared texture or one asset sampled by at least
    /// one attachment, and protects that asset's whole texture-side state: its
    /// `textures` path entry and every attachment that samples it, so those
    /// attachments' regions, pivots, sizes and mesh geometry come along. This is
    /// the asset-wide gate, separate from the per-attachment
    /// [`Command::SetLockedAttachments`]: a shared asset rename in either
    /// direction, a bulk atlas import that would add, replace or drop its path
    /// entry or place a region on it, and a whole `replace_document` are refused
    /// atomically while the asset is listed, even when no attachment samples it
    /// and some of the sheet's regions stay unused. An unlocked asset of the
    /// same slot or skin stays editable.
    ///
    /// Every id must be known and may appear at most once. An empty list
    /// unlocks every asset, so locking never traps a document; this command is
    /// the only path that may change the list and is never refused by an
    /// existing lock. A batch is checked command by command on the same staged
    /// clone, so unlocking, editing and re-locking in one batch does not survive
    /// a rejected step. The list is version-neutral and omitted from the
    /// document while empty.
    SetLockedAssets { assets: Vec<AssetId> },
    /// Replace the whole list of authoring-locked keyframe time ranges.
    ///
    /// Every entry must name an existing clip and an inclusive
    /// `start_s..=end_s` interval inside that clip's duration with
    /// `start_s <= end_s`; the same clip and interval may appear at most once.
    /// The list answers one question: which time ranges of a clip are protected
    /// from keyframe retiming. An empty list unlocks every range, so locking
    /// never traps a document; this command is the only path that may change the
    /// list and is never refused by an existing lock, which keeps explicit
    /// unlocking possible.
    ///
    /// While a range is listed, any command that changes the set of authored
    /// transform key times inside its inclusive bounds is rejected atomically as
    /// `invalid_argument`: inserting a key inside the range, removing one, moving
    /// a key into or out of the range, or shifting it to another in-range time,
    /// alone, in a batch, through a whole `replace_document` or through a
    /// clip-wide bake. A key at exactly `start_s` or `end_s` is protected, while
    /// keys outside every range stay editable and a value or interpolation edit
    /// at an already keyed in-range time is accepted. A batch is checked command
    /// by command on the same staged clone, so unlocking, editing and re-locking
    /// in one batch does not survive a rejected step. The list is version-neutral
    /// and omitted from the document while empty.
    SetLockedTimeRanges { ranges: Vec<LockedTimeRange> },
    /// Move one keyframe to another time, preserving value and interpolation.
    MoveKeyframe {
        clip: ClipId,
        node: NodeId,
        channel: TransformChannel,
        from_time_s: f64,
        to_time_s: f64,
    },
    /// Remove the keyframe at an exact `time_s`.
    RemoveKeyframe {
        clip: ClipId,
        node: NodeId,
        channel: TransformChannel,
        time_s: f64,
    },
    /// Accept only the selected channels and inclusive time intervals of an
    /// explicit list of proposed key changes.
    ///
    /// An edit applies only when one `selection` names its clip, node and
    /// channel and its source time lies inside that selection's inclusive
    /// `start_s..=end_s`. Omitted keys are never deleted, unselected edits are
    /// ignored, and a selected `move` whose destination leaves its selection
    /// is `invalid_argument`. Selected edits commit as one revision and one
    /// undo step, and every bone, track, key and time-range lock is enforced
    /// across the whole command.
    ApplyProposedEdits {
        edits: Vec<ProposedKeyEdit>,
        selections: Vec<ProposedEditSelection>,
    },
    /// Append one modifier-stack constraint with a host-supplied stable id.
    ///
    /// Evaluation order is the `constraints` array order. A v2 `kind` upgrades
    /// a v1 document to schema v2 in the same revision.
    AddConstraint {
        id: ConstraintId,
        #[serde(default)]
        name: String,
        enabled: bool,
        #[serde(default = "default_blend")]
        blend: f64,
        kind: ConstraintKind,
    },
    /// Patch supplied fields of an existing constraint
    /// (`name`, `enabled`, `blend`, `kind`); omitted fields are untouched.
    UpdateConstraint {
        id: ConstraintId,
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        enabled: Option<bool>,
        #[serde(default)]
        blend: Option<f64>,
        #[serde(default)]
        kind: Option<ConstraintKind>,
    },
    /// Move one constraint by `direction` (`-1` earlier, `1` later) in
    /// evaluation order. Moving off either end is `invalid_argument`.
    MoveConstraint { id: ConstraintId, direction: i32 },
    /// Delete a constraint and every clip influence track that references it.
    DeleteConstraint { id: ConstraintId },
    /// Replace the custom semantic roles and tags attached to one project
    /// object, keeping at most one annotation per object.
    ///
    /// Both lists are caller-owned opaque labels; the command only checks the
    /// label grammar, rejects duplicates and requires that `target` resolves in
    /// the document. Supplying no role and no tag removes the annotation, so an
    /// emptied entry never lingers in the document. The objects themselves are
    /// never created, renamed or removed by this command.
    SetObjectAnnotation {
        target: ObjectRef,
        #[serde(default)]
        roles: Vec<String>,
        #[serde(default)]
        tags: Vec<String>,
    },
    /// Remove one object's annotation, leaving the object and its other data
    /// untouched. Removing an absent annotation still succeeds, because the
    /// postcondition (no annotation for `target`) holds either way.
    RemoveObjectAnnotation { target: ObjectRef },
    /// Declare that two existing objects mirror each other, keeping at most one
    /// explicit pair per object and storing both ends in [`ObjectRef`] order.
    ///
    /// The command rejects an unknown end (`unknown_id`), a self pair and an
    /// end already paired with a different object (`invalid_argument`); it
    /// never replaces an existing declaration silently. Re-declaring the same
    /// pair in either order is accepted without changing it. Pairs are
    /// version-neutral and never upgrade a document.
    SetSymmetricPair { left: ObjectRef, right: ObjectRef },
    /// Remove the pair joining two existing objects, in either order, leaving
    /// both objects untouched. Removing an absent pair still succeeds, because
    /// the postcondition (these objects are not paired) holds either way.
    RemoveSymmetricPair { left: ObjectRef, right: ObjectRef },
    /// Insert or replace one user-defined local contact or support point by id.
    ///
    /// `local` is an offset in rig units in `node`'s local frame; the document
    /// never stores or evaluates a world position. The point list stays in
    /// canonical id order, `name` defaults to `""`, and an unknown node is
    /// `unknown_id`. Points are version-neutral, so the schema version does not
    /// change.
    SetContactPoint {
        id: ContactPointId,
        #[serde(default)]
        name: String,
        node: NodeId,
        kind: ContactPointKind,
        local: Vec2,
    },
    /// Remove one contact or support point by id; an unknown id is `unknown_id`.
    RemoveContactPoint { id: ContactPointId },
    /// Insert or replace one schema v4 slot range clipping mask by id.
    ///
    /// The mask clips every drawable whose slot falls in the inclusive
    /// `first`..=`last` range in document slot order. Ranges may not overlap, so
    /// each slot is clipped by at most one mask. A document at v1-v3 is
    /// upgraded to v4 in the same revision.
    SetSlotRangeMask {
        id: ClipMaskId,
        #[serde(default)]
        name: String,
        bone: NodeId,
        polygon: Vec<Vec2>,
        first: SlotId,
        last: SlotId,
        #[serde(default)]
        invert: bool,
    },
    /// Remove one slot range clipping mask; an unknown id is `unknown_id`.
    RemoveSlotRangeMask { id: ClipMaskId },
    /// Upsert one animated key of a slot range clipping mask inside one clip.
    ///
    /// The key steps the mask's `active` flag and adds `offsets` to the static
    /// polygon vertices. `offsets` is empty (the static outline is reused) or
    /// exactly as long as the mask polygon, and every component must be finite.
    /// Keys are stored in time order and a repeated time replaces the existing
    /// key. The mask and clip must exist, and a key inside a locked time range
    /// is refused like a transform key. Requires schema v9 and upgrades an older
    /// document in the same revision.
    SetMaskKey {
        mask: ClipMaskId,
        clip: ClipId,
        time_s: f64,
        #[serde(default = "default_mask_key_active")]
        active: bool,
        #[serde(default)]
        offsets: Vec<Vec2>,
    },
    /// Remove one animated mask key by exact time. The per-clip track is pruned
    /// once its last key is gone, because the schema rejects an empty track, and
    /// the mask's other clip tracks are untouched.
    RemoveMaskKey {
        mask: ClipMaskId,
        clip: ClipId,
        time_s: f64,
    },
    /// Set one slot's static RGBA tint (the base multiplier a keyed color track
    /// overrides). Every channel must be finite and within `0..=1`;
    /// `SlotColor::WHITE` with alpha 1 is the identity and is stored by
    /// omission. Requires schema v7 and upgrades an older document in the same
    /// revision, because only a v6 document may carry the field.
    SetSlotTint { slot: SlotId, tint: SlotColor },
    /// Set or clear one slot's optional dark end of the two-color tint.
    ///
    /// The dark end maps the darkest source pixels while the light
    /// `Slot::tint` maps the brightest, interpolated by Rec. 709 luminance.
    /// Every channel must be finite and within `0..=1`; `None` removes the dark
    /// end again, so the slot keeps the legacy single-tint behavior and its
    /// exact bytes. Requires schema v7 and upgrades an older document in the
    /// same revision.
    SetSlotDarkTint {
        slot: SlotId,
        dark_tint: Option<SlotColor>,
    },
    /// Upsert one continuous slot tint key in a clip, creating the clip's color
    /// track for that slot and layer when absent. `time_s` must lie inside the
    /// clip's `0..=duration_s`; the color channels are finite and within
    /// `0..=1`. An existing key at the exact same time is replaced with its new
    /// color and interpolation. `layer` selects the light or dark end of the
    /// tint and defaults to the legacy light end, so an omitted layer keeps the
    /// previous meaning. Requires schema v7.
    SetSlotColorKey {
        clip: ClipId,
        slot: SlotId,
        #[serde(default)]
        layer: SlotTintLayer,
        time_s: f64,
        color: SlotColor,
        #[serde(default)]
        interpolation: Interpolation,
    },
    /// Remove one slot tint key by exact time; the color track is pruned once
    /// its last key is gone, because the schema rejects empty tracks. `layer`
    /// defaults to the legacy light end.
    RemoveSlotColorKey {
        clip: ClipId,
        slot: SlotId,
        #[serde(default)]
        layer: SlotTintLayer,
        time_s: f64,
    },
    /// Clear one slot's authored tint state in a single revision.
    ///
    /// Removes the dark end, resets the light end to the identity so the slot
    /// samples an unmodified source, and drops every color track of that slot
    /// in every clip. One ordinary undoable edit restores all of it at once.
    /// Version-neutral, because it only removes state.
    ResetSlotTint { slot: SlotId },
    /// Upsert one influence key for a constraint in a clip, creating the
    /// clip's influence track when absent.
    SetInfluenceKey {
        clip: ClipId,
        constraint: ConstraintId,
        time_s: f64,
        value: f64,
        #[serde(default)]
        interpolation: Interpolation,
    },
    /// Remove one influence key; the influence track is pruned once its last
    /// key is gone, because the schema rejects empty tracks.
    RemoveInfluenceKey {
        clip: ClipId,
        constraint: ConstraintId,
        time_s: f64,
    },
    /// Upsert one keyed path placement value for a path constraint in a clip,
    /// creating the clip's path track for that constraint when absent.
    ///
    /// `channel` selects the arc length of the first chain joint (`start`) or the
    /// distance between consecutive joints (`spacing`). `time_s` must lie inside
    /// the clip's `0..=duration_s` and `value` must be finite; a `spacing` value
    /// must also be greater than zero, because the schema rejects a keyed joint
    /// distance that would collapse or reverse the chain. The constraint must
    /// exist and be a `bone_path` or `weighted_path` entry. An existing key at
    /// the exact same time is replaced with its new value and interpolation.
    /// Requires schema v8 and upgrades an older document in the same revision.
    SetPathKey {
        clip: ClipId,
        constraint: ConstraintId,
        channel: PathKeyChannel,
        time_s: f64,
        value: f64,
        #[serde(default)]
        interpolation: Interpolation,
    },
    /// Remove one keyed path placement value by exact time. The channel list is
    /// pruned and the track is pruned once both channels are gone, because the
    /// schema rejects empty tracks.
    RemovePathKey {
        clip: ClipId,
        constraint: ConstraintId,
        channel: PathKeyChannel,
        time_s: f64,
    },
    /// Upsert one keyed sparse deformation of a path's authored knots and
    /// handles, creating the clip's path track and its `deform` block when
    /// absent.
    ///
    /// `offsets` displaces authored points of the curve itself: `point` indexes
    /// the path points in start, control and end order, exactly the order
    /// `PathSpec::points` and `WeightedPathSpec::points` report, and `offset` is
    /// a finite document-space displacement in rig units. The list is sparse, so
    /// a point absent from the key keeps a zero offset there. Entries are sorted
    /// by `point` because their order carries no meaning, while a repeated
    /// `point` is refused instead of silently collapsed. An empty `offsets` list
    /// is a keyed rest state that removes the deformation at that time.
    ///
    /// The first key of a track binds the path's exact authored points and wrap
    /// flag as its topology, and every later edit must match them, because the
    /// schema rejects a deformation authored against a different curve. When the
    /// live path no longer matches the binding the command refuses instead of
    /// rebinding, so a re-authored curve never inherits stale sparse indices;
    /// removing every deformation key drops the block and lets the next edit
    /// bind the new topology. An existing key at the exact same time is
    /// replaced with its new offsets and interpolation. Requires schema v8 and
    /// upgrades an older document in the same revision.
    SetPathDeformKey {
        clip: ClipId,
        constraint: ConstraintId,
        time_s: f64,
        offsets: Vec<PathPointOffset>,
        #[serde(default)]
        interpolation: Interpolation,
    },
    /// Remove one keyed path deformation state by exact time. The `deform`
    /// block is pruned once its last key is gone and the track is pruned once
    /// its channels and deformation are all gone, because the schema rejects
    /// empty blocks and empty tracks. The `start` and `spacing` channels of the
    /// same track are untouched, so keyed placement survives a deformation edit.
    RemovePathDeformKey {
        clip: ClipId,
        constraint: ConstraintId,
        time_s: f64,
    },
    /// Replace one clip's transform tracks with ordinary local transform keys
    /// solved by the runtime sampler on integer `fps` frames, then neutralise
    /// the modifier stack for that clip only.
    ///
    /// `fps` is a required integer in [`MIN_BAKE_FPS`]`..=`[`MAX_BAKE_FPS`].
    /// The bake samples every skeleton node at `0, 1/fps, ...` plus the exact
    /// `duration_s` endpoint, writes translation, rotation and scale keys with
    /// `linear` interpolation, clears the clip mask (the baked tracks cover
    /// every node), keeps attachments, draw order, events and the clip header
    /// untouched, and gives every stack entry a constant `0` influence track on
    /// this clip so the solved pose is never re-modified. This introduces
    /// per-clip influence tracks, so it upgrades a v1 document to schema v2.
    BakeModifiers { clip: ClipId, fps: u32 },
    /// Re-author one selected clip interval of procedural motion as ordinary
    /// editable transform keys within a measured channel tolerance.
    ///
    /// Cubic-Bezier segments overlapping `start_s..=end_s` are replaced by
    /// `linear` keys whose probed error stays within `tolerance`. Stepped holds
    /// and linear segments keep their interpolation, keys outside the interval
    /// keep their authored time, value and interpolation, and boundary keys are
    /// sampled exactly from the original clip. The command is atomic and needs
    /// no modifier stack, so it bakes generated procedural clips in place. It is
    /// version-neutral and never edits another clip.
    BakeProceduralMotion {
        clip: ClipId,
        start_s: f64,
        end_s: f64,
        #[serde(default = "procedural_bake_default_tolerance")]
        tolerance: f64,
        #[serde(default = "procedural_bake_default_samples_per_span")]
        samples_per_span: u32,
    },
    /// Re-author one selected interval of a deterministic motion variant as
    /// ordinary editable transform keys with one revision.
    ///
    /// `request` is the same closed motion-variants request a preview uses, so
    /// the baked overlay is regenerated deterministically and matches that
    /// preview. The interval is sampled on integer `1 / fps` frames; the
    /// offset nodes and, when the rigid support correction is non-zero, the
    /// root nodes get `linear` local keys. Keys strictly outside the interval
    /// keep their authored time, value and interpolation. The command is
    /// atomic, version-neutral and rejects a clip whose enabled constraints
    /// still change it, because baked locals already contain their effect.
    BakeMotionVariant {
        request: MotionVariantsRequest,
        variant: usize,
        start_s: f64,
        end_s: f64,
        fps: u32,
    },
    /// Switch a two-bone IK chain to FK at one frame, preserving world joints.
    ///
    /// The chain is sampled at the clip-local `time_s` with its current stack,
    /// and the solved `root` and `mid` local transforms are written as ordinary
    /// `linear` keys at exactly that time. `tip` keeps its own local keys because
    /// the two-bone solver never rotates it. The entry's influence then steps to
    /// `0` at `time_s`, so the chain is FK-driven from that frame on while every
    /// earlier sample keeps its authored influence curve.
    ///
    /// The chain's world root, mid and tip origins and the tip bone end are
    /// measured before and after the edit. The command fails with
    /// `invalid_argument` when any of them moves more than
    /// [`TWO_BONE_SWITCH_TOLERANCE`] rig units, so an unreachable or degenerate
    /// solve is captured exactly instead of silently changing the pose. The
    /// solver treats a target within rounding noise of the rest reach as full
    /// extension, so an exactly extended pose re-solves onto itself instead of
    /// being nudged off the line.
    ///
    /// Nothing is committed when `constraint` is unknown, is not a
    /// `two_bone_ik` entry, is disabled, has no influence at `time_s`, or when
    /// its influence curve is still easing into `time_s`. A stepped or flat
    /// segment is required there, because rewriting the tail of an easing
    /// segment would change samples before the switch.
    SwitchTwoBoneIkToFk {
        clip: ClipId,
        constraint: ConstraintId,
        time_s: f64,
    },
    /// Switch a two-bone chain from FK to IK at one frame, preserving joints.
    ///
    /// The chain must be inert at `time_s`. The current FK tip bone end becomes
    /// the IK target: the `target` node gets a `linear` translation key at
    /// `time_s` that places its world origin exactly on that point. The entry's
    /// influence then steps to its constant `blend` at `time_s`, so the chain is
    /// IK-driven from that frame on while every earlier sample keeps its
    /// authored influence curve. `blend` must be greater than `0`, because a
    /// zero blend could not reproduce the FK pose.
    ///
    /// The same world-joint remeasurement and [`TWO_BONE_SWITCH_TOLERANCE`]
    /// check as [`Command::SwitchTwoBoneIkToFk`] applies. An existing target
    /// translation key exactly at `time_s` is accepted when it already maps to
    /// the same world point and is otherwise rejected, so a switch never
    /// silently overwrites authored target animation.
    SwitchTwoBoneFkToIk {
        clip: ClipId,
        constraint: ConstraintId,
        time_s: f64,
    },
    /// Replace the complete weight distribution of the selected mesh vertices.
    ///
    /// `vertices` are mesh vertex indices and must be non-empty, distinct and
    /// in range. `bone_influences` is the complete distribution for those
    /// vertices: each row's `weights` is parallel to `vertices` (not to the
    /// whole mesh), values must be finite and within `0..=1`, and each selected
    /// vertex must sum to `1` within `MESH_BONE_INFLUENCE_SUM_TOLERANCE`.
    /// Supplied bones may already influence the mesh or be new to it. Existing
    /// bones missing from the rows lose their weight on the selected vertices
    /// only; every unselected vertex keeps its values exactly.
    ///
    /// Persistent `bone_weight_locks` are authoritative: a supplied weight for
    /// a locked bone at a locked vertex must equal the stored value bit for bit
    /// or the whole command is rejected as `invalid_argument`. A locked bone
    /// missing from the rows keeps its locked values instead of being zeroed,
    /// and that preserved mass counts toward the per-vertex sum of 1.
    SetMeshVertexWeights {
        slot: SlotId,
        attachment: AttachmentId,
        vertices: Vec<u32>,
        bone_influences: Vec<avengine_animator_schema::MeshBoneInfluence>,
    },
    /// Assign automatic weights from a bone chain to the selected mesh vertices.
    ///
    /// `chain` is the selected bone order and becomes the influence order that
    /// receives mass; `locks` is parallel to `chain` and `vertices`, where
    /// `Some(weight)` pins that exact weight and `None` lets geometry assign it.
    /// Only the selected vertices are replaced: their other influences become
    /// `0`, while unselected vertices keep their values exactly.
    ///
    /// Persistent `bone_weight_locks` are pinned too. A per-call `Some(weight)`
    /// that disagrees with a locked value is `invalid_argument`; a locked bone
    /// outside the `chain` keeps its stored value and the remaining free chain
    /// mass is rescaled to keep each selected vertex summing to 1.
    AssignAutomaticMeshWeights {
        slot: SlotId,
        attachment: AttachmentId,
        chain: Vec<NodeId>,
        vertices: Vec<u32>,
        locks: Vec<Vec<Option<f64>>>,
    },
    /// Normalize the selected mesh vertices around explicit locks.
    ///
    /// `locks` is parallel to the mesh's existing influence rows and
    /// `vertices`; `true` pins that weight bit-for-bit. Unselected vertices are
    /// untouched. Persistent `bone_weight_locks` are combined with `locks` by
    /// bone identity, so both stay pinned.
    NormalizeMeshWeights {
        slot: SlotId,
        attachment: AttachmentId,
        vertices: Vec<u32>,
        locks: Vec<Vec<bool>>,
    },
    /// Smooth and normalize the selected mesh vertices over triangle adjacency.
    ///
    /// `locks` is parallel to the influence rows and `vertices`. `iterations`
    /// counts smoothing passes, `strength` and `prune_threshold` are finite and
    /// within `0..=1`. Unselected vertices keep their values exactly. Persistent
    /// `bone_weight_locks` are combined with `locks` by bone identity.
    SmoothMeshWeights {
        slot: SlotId,
        attachment: AttachmentId,
        vertices: Vec<u32>,
        locks: Vec<Vec<bool>>,
        iterations: u32,
        strength: f64,
        prune_threshold: f64,
    },
    /// Prune small unlocked weights on the selected mesh vertices and
    /// normalize, without smoothing. `threshold` is finite and within `0..=1`.
    /// Unselected vertices keep their values exactly. Persistent
    /// `bone_weight_locks` are combined with `locks` by bone identity.
    PruneMeshWeights {
        slot: SlotId,
        attachment: AttachmentId,
        vertices: Vec<u32>,
        locks: Vec<Vec<bool>>,
        threshold: f64,
    },
    /// Replace the complete persistent weight lock set of one mesh attachment.
    ///
    /// `locks` is the full list of `MeshBoneWeightLock { bone, vertices }` rows,
    /// keyed by bone identity with unique, strictly increasing vertex indices.
    /// Each bone must already be a skeleton node with a `bone_influences` row on
    /// this mesh. An empty list removes every lock, so locking and unlocking are
    /// the same revisioned command. Locks are stored in the document under
    /// `bone_weight_locks` and honored by every mesh weight command until
    /// removed; a mesh without locks omits the field and keeps older documents
    /// byte-compatible.
    SetMeshWeightLocks {
        slot: SlotId,
        attachment: AttachmentId,
        #[serde(default)]
        locks: Vec<avengine_animator_schema::MeshBoneWeightLock>,
    },
    /// Upsert a sparse mesh deformation key at an exact `time_s`.
    ///
    /// `offsets` lists only the vertices this write touches and may be empty
    /// or unsorted; one vertex may appear only once per payload. Each entry
    /// must be finite and name a vertex of the addressed mesh attachment.
    /// Only those vertices are written into the key at `time_s`: every other
    /// vertex keeps its authored offset, every other key keeps its exact time
    /// and easing, and keys stay sorted by time. Supplying `interpolation`
    /// replaces that key's easing; omitting it keeps an existing key's easing
    /// and uses the schema default for a new key.
    ///
    /// A zero offset removes that vertex's sparse entry, because an absent
    /// vertex is the same authored state as a zero offset. A key with no
    /// remaining offsets is a valid all-zero key, so an empty `offsets` on a
    /// missing time creates that state instead of an empty track.
    ///
    /// The first write for an attachment creates the clip's track and captures
    /// its [`avengine_animator_schema::MeshGeometryBinding`] from the current
    /// attachment geometry, which later validation compares exactly. Mesh
    /// deformation tracks need schema v2, so this upgrades a v1 document in the
    /// same revision.
    SetMeshDeformKey {
        clip: ClipId,
        attachment: AttachmentId,
        time_s: f64,
        #[serde(default)]
        offsets: Vec<avengine_animator_schema::MeshVertexOffset>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        interpolation: Option<Interpolation>,
    },
    /// Move one mesh deformation key to another time, preserving its sparse
    /// offsets and easing exactly.
    ///
    /// A missing key or track is `unknown_id`. Moving onto a time that already
    /// has a key is `invalid_argument`, so a move never replaces authored
    /// state; moving to the same time is a no-op success.
    MoveMeshDeformKey {
        clip: ClipId,
        attachment: AttachmentId,
        from_time_s: f64,
        to_time_s: f64,
    },
    /// Remove the mesh deformation key at an exact `time_s`.
    ///
    /// A missing key or track is `unknown_id`. Removing the last key of a track
    /// prunes the whole track, because the schema rejects empty tracks; the
    /// next write for that attachment creates a fresh track and geometry
    /// binding.
    RemoveMeshDeformKey {
        clip: ClipId,
        attachment: AttachmentId,
        time_s: f64,
    },
    /// Replace one image attachment with a textured mesh attachment traced from
    /// caller-provided bounded alpha coverage.
    ///
    /// `alpha` covers the attachment's source region exactly (`region` pixels
    /// when set, the whole image otherwise). Tracing uses the runtime alpha
    /// contour tracer, triangulation uses the runtime grid density option, and
    /// the result preserves the attachment's id, name, pivot, asset, source
    /// region and slot placement. Vertices are attachment-local rig units with
    /// the pixel y flip applied, UVs are normalized with `v = 0` at the top
    /// image row, and triangles are counter-clockwise. A mesh attachment needs
    /// schema v2, so this command upgrades a v1 document in the same revision.
    /// An empty mask, rejected topology, mismatched region or invalid alpha
    /// data fails atomically.
    ConvertImageAttachmentToMesh {
        slot: SlotId,
        attachment: AttachmentId,
        alpha: ImageAlphaInput,
    },
    /// Create a linked mesh attachment in `skin` for the slot that owns the
    /// concrete mesh `source`.
    ///
    /// The link is inserted as a new attachment with the caller's stable `id`
    /// and optional `name`, its own `asset` as the target texture, an optional
    /// source-pixel `region`, and an optional `pivot` that defaults to the
    /// source attachment's pivot. It copies no geometry: vertices, UVs, triangle
    /// indices and bone influences stay on `source` and are resolved one hop at
    /// sample time. `skin` may be any skin that references the source's slot,
    /// including the skin that owns `source`; when that skin has no entry for
    /// the slot yet, an empty `SlotSkin` is created so the link can be added.
    ///
    /// A link needs schema v3, so this command upgrades a v1 or v2 document to
    /// `schema_version: 3` in the same revision. Undo restores the previous
    /// document, including its version, byte for byte.
    CreateLinkedMeshAttachment {
        source: AttachmentId,
        skin: SkinId,
        id: AttachmentId,
        #[serde(default)]
        name: String,
        asset: AssetId,
        #[serde(default)]
        region: Option<[u16; 4]>,
        #[serde(default)]
        pivot: Option<Pivot>,
    },
    /// Replace one linked mesh attachment with an independent concrete mesh.
    ///
    /// The new `mesh` copies the source's current vertices, UVs, triangles and
    /// bone influences, so it renders identically at the moment of detaching and
    /// then stops following later source edits. The attachment keeps its own
    /// `id`, `name`, `pivot`, `asset` and `region`, so target identity, texture
    /// and placement are unchanged, and its slot binding is untouched. Later
    /// links to the same concrete source are unaffected.
    ///
    /// The attachment must be a `linked_mesh` owned by `slot`; anything else is
    /// `invalid_argument` and commits nothing. Detaching keeps schema v3
    /// because the document already contains a link.
    DetachLinkedMeshAttachment {
        slot: SlotId,
        attachment: AttachmentId,
    },
    /// Move one mesh vertex to a new attachment-local point.
    ///
    /// `vertex` indexes the mesh `vertices` array. `position` is in
    /// attachment-local rig units and must be finite. UVs, bone weights,
    /// triangles and every other vertex stay byte-for-byte unchanged. The edit
    /// is rejected atomically with `invalid_argument` when an incident triangle
    /// would become clockwise, collinear or non-finite, so stored winding stays
    /// valid.
    MoveMeshVertex {
        slot: SlotId,
        attachment: AttachmentId,
        vertex: u16,
        position: Vec2,
    },
    /// Insert one mesh vertex strictly inside an existing triangle.
    ///
    /// `triangle` indexes the mesh `triangles` array and `position` is in
    /// attachment-local rig units. The new vertex is appended to `vertices`, so
    /// every existing vertex index is preserved; its UV and every bone weight
    /// are the barycentric interpolation of the three triangle corners. The
    /// triangle becomes three counter-clockwise triangles and all other
    /// triangles are untouched. A point on or outside the triangle is
    /// `invalid_argument`.
    InsertMeshVertex {
        slot: SlotId,
        attachment: AttachmentId,
        triangle: usize,
        position: Vec2,
    },
    /// Remove one mesh vertex and retriangulate only its one-ring hole.
    ///
    /// Incident triangles are replaced by a local retriangulation of the ring
    /// polygon. Every retained triangle keeps its data and its indices are
    /// explicitly remapped: indices above the removed vertex shift down by one.
    /// UVs and every bone weight of the removed vertex are dropped at the same
    /// index. An unreferenced vertex, a non-manifold or self-intersecting ring,
    /// a ring above `MAX_VERTEX_RING`, or a removal that would leave fewer than
    /// three vertices or no triangles is `invalid_argument`. A vertex named by
    /// any corrective shape offset is rejected as well, and surviving corrective
    /// offsets follow the same index remap as the geometry.
    RemoveMeshVertex {
        slot: SlotId,
        attachment: AttachmentId,
        vertex: u16,
    },
    /// Insert or replace one named pose-driven corrective shape.
    ///
    /// The shape lives on the addressed mesh attachment and is addressed by
    /// `shape.id`, which is unique within that mesh. A present id replaces
    /// exactly that shape in place and keeps its blend position; a new id is
    /// appended. Every other shape keeps its id, name, driver, arc and offsets.
    /// A malformed id, a missing driver node, a non-finite or zero-span arc
    /// outside `-180..=180` degrees, or sparse offsets that are out of range,
    /// duplicated, unsorted or non-finite rejects the whole command before any
    /// write, so the staged revision stays unchanged. Mesh attachments need
    /// schema v2, so the document is already at v2 when a shape is authored.
    SetMeshCorrectiveShape {
        attachment: AttachmentId,
        shape: avengine_animator_schema::MeshCorrectiveShape,
    },
    /// Remove one named corrective shape from a mesh attachment.
    ///
    /// A missing attachment or shape is `unknown_id`. The remaining shapes keep
    /// their order and every field, and the mesh geometry is untouched.
    RemoveMeshCorrectiveShape {
        attachment: AttachmentId,
        shape: avengine_animator_schema::CorrectiveShapeId,
    },
    /// Flip one interior mesh diagonal to the quad's other diagonal.
    ///
    /// `edge` names the two endpoints of an existing interior edge shared by
    /// exactly two oppositely wound triangles. Those two triangles are replaced
    /// in place by the two triangles across the opposite diagonal, so triangle
    /// order, `vertices`, `uvs`, every bone weight and every persistent lock
    /// stay unchanged. A boundary edge, a non-manifold or inconsistently wound
    /// pair, a degenerate or non-convex quad, a self-intersecting quad, and a
    /// new diagonal that crosses another edge or already exists are
    /// `invalid_argument` and leave the document unchanged.
    FlipMeshDiagonal {
        slot: SlotId,
        attachment: AttachmentId,
        edge: [u16; 2],
    },
    /// Filter high-frequency jitter out of one clip's transform keys using the
    /// shared runtime filter. Endpoints and every `anchor_times` key stay
    /// bit-exact; key times, easing and all non-transform clip data are copied
    /// unchanged. Options use the runtime defaults when omitted, and an invalid
    /// clip or option rejects the whole command before any write.
    FilterClipMotion {
        clip: ClipId,
        #[serde(default = "motion_filter_default_passes")]
        passes: u32,
        #[serde(default = "motion_filter_default_strength")]
        strength: f64,
        #[serde(default = "motion_filter_default_tolerance")]
        tolerance: f64,
        #[serde(default)]
        anchor_times: Vec<f64>,
    },
    /// Remove interior transform keys whose removal keeps every channel within
    /// the runtime's sampled pose-error tolerance. Endpoints and kept keys keep
    /// their exact times, values and interpolation; an invalid option rejects
    /// the whole command before any write.
    SimplifyClipMotion {
        clip: ClipId,
        #[serde(default = "motion_simplify_default_tolerance")]
        tolerance: f64,
        #[serde(default = "motion_simplify_default_samples_per_span")]
        samples_per_span: u32,
    },
    /// Repair pose and velocity discontinuities at one looping clip's seam by
    /// rewriting only the first and last value of each transform channel.
    RepairClipLoopSeam { clip: ClipId },
    /// Hold a named contact or support point, or an explicit node origin, over
    /// a selected clip interval by writing persistent local translation keys.
    ///
    /// `point` resolves both its node and authored local offset; `node` uses
    /// the node origin. The two are mutually exclusive and exactly one is
    /// required. `skin` selects the sample used during the solve, `pose` is an
    /// optional pose overlay and `target` an optional moving frame node. Keys
    /// and sampled motion outside the closed interval stay unchanged. The
    /// command returns measured `before_drift_units` and `after_drift_units`
    /// plus `keys_written`, and commits one undoable revision.
    CorrectContactDrift {
        clip: ClipId,
        #[serde(default)]
        pose: Option<PoseId>,
        skin: SkinId,
        #[serde(default)]
        point: Option<ContactPointId>,
        #[serde(default)]
        node: Option<NodeId>,
        start_s: f64,
        end_s: f64,
        #[serde(default)]
        target: Option<NodeId>,
    },
    /// Create one external image attachment at an explicit source-pixel region.
    ///
    /// `region` is `[x, y, width, height]` in source pixels, `None` samples the
    /// whole image, `pivot` defaults to no offset and `size` is the displayed
    /// size in rig units. The caller supplies the stable `id`, so creating the
    /// same region twice is refused instead of renumbering artwork identity.
    /// The attachment joins `slot` in the skin that already places that slot,
    /// or in the default skin when no skin references it yet. Nothing else in
    /// the document changes, so this is one revision and one undo step.
    /// Refused atomically as `unknown_id` for an unknown slot and as
    /// `invalid_argument` for a taken id, a zero-area region or a non-positive
    /// size.
    CreateImageAttachment {
        slot: SlotId,
        id: AttachmentId,
        #[serde(default)]
        name: String,
        asset: AssetId,
        #[serde(default)]
        region: Option<[u16; 4]>,
        #[serde(default)]
        pivot: Option<Pivot>,
        size: Vec2,
    },
    /// Crop one image attachment to a sub-rectangle of its current region.
    ///
    /// The displayed size and the pivot offset are recomputed from the crop so
    /// the sampled pixels keep their size and their place on the stage: only
    /// the visible part of the source changes. The rectangle must lie inside
    /// the attachment's current region, and an attachment that samples its
    /// whole image has to record a region first with
    /// [`Command::SetImageAttachmentRegion`], because a whole-image attachment
    /// does not store the decoded source size. Refused atomically as
    /// `unknown_id` for an unknown attachment and as `invalid_argument` for a
    /// mesh or linked mesh, a rectangle outside the current region or a
    /// non-positive size.
    CropImageAttachmentRegion {
        slot: SlotId,
        attachment: AttachmentId,
        region: [u16; 4],
    },
    /// Replace one image attachment's region, pivot or displayed size.
    ///
    /// `region` keeps the current region, drops it so the whole image is
    /// sampled, or names an explicit source-pixel rectangle. `pivot` and `size`
    /// replace the whole pivot, offset and displayed size when present, and
    /// leave them alone otherwise. Clearing a region needs an explicit `size`
    /// because the drawn extent of the whole image is not recorded in the
    /// document. Attachments other than `image` are refused with
    /// `invalid_argument`, since a mesh or linked mesh region follows geometry
    /// that this command does not touch.
    SetImageAttachmentRegion {
        slot: SlotId,
        attachment: AttachmentId,
        #[serde(default)]
        region: ImageRegionChange,
        #[serde(default)]
        pivot: Option<Pivot>,
        #[serde(default)]
        size: Option<Vec2>,
    },
    /// Rename one asset id in the textures map and in every attachment.
    ///
    /// The rename touches only the asset key: attachment ids, names, pivots,
    /// regions, sizes, slot bindings and every animation track that names an
    /// attachment stay byte-for-byte unchanged, so identity and undo history
    /// are preserved. `from` must be declared in `textures` or sampled by at
    /// least one attachment; `to` must be a valid asset id that the document
    /// does not already use. Refused atomically with `unknown_id` or
    /// `invalid_argument`.
    RenameAsset { from: AssetId, to: AssetId },
    /// Apply one packed `avengine.texture-atlas` record in one revision.
    ///
    /// `sheet` becomes the asset every placement samples, and `sheet_path`
    /// adds or replaces its document-relative entry in `textures` when
    /// present. Each [`AtlasPlacement`] names one attachment, slot and region
    /// asset. A placement that already exists in that slot on the same asset is
    /// updated in place, so re-importing a corrected sheet keeps every stable
    /// id, and a placement that does not exist yet creates an image attachment
    /// with the region, size and pivot the record resolves to. Two placements
    /// may share one region, and a region no placement names is left unused
    /// rather than pruned, because identity is the attachment id. The record is
    /// validated first, and the whole batch is refused atomically with
    /// `invalid_argument` for an unreadable record, an undeclared region, a
    /// duplicate placement, a mismatched existing attachment or an unknown
    /// slot.
    ImportAtlasMetadata {
        atlas: AtlasMetadata,
        sheet: AssetId,
        #[serde(default)]
        sheet_path: Option<String>,
        skin: SkinId,
        placements: Vec<AtlasPlacement>,
    },
    /// Place one image attachment from source-space geometry, keeping the
    /// visible artwork where it is.
    ///
    /// `source` is the untrimmed source size in pixels, `pivot` is the pivot in
    /// source pixels from the source top-left, `turns` is the clockwise quarter
    /// turn the sheet packing applied and `scale` is rig units per source pixel
    /// (one when omitted). `region` is the visible page cell after trim and
    /// turn, or `None` to sample the whole image. The displayed size and the
    /// pivot offset are derived from the untrimmed source and the pivot, so
    /// trimming and turning change the region, the size and the rotation but
    /// never move the visible artwork. The arithmetic matches a whole atlas
    /// import, so one placed region and a record agree. Refused atomically as
    /// `unknown_id` for an unknown slot or attachment and as `invalid_argument`
    /// for a non-image attachment, a non-positive source size or scale, a
    /// non-finite pivot, a turn that is not a whole quarter, or a visible cell
    /// larger than the source extent it is cut from.
    SetImageAttachmentPlacement {
        slot: SlotId,
        attachment: AttachmentId,
        #[serde(default)]
        region: Option<[u16; 4]>,
        source: [u32; 2],
        pivot: [f64; 2],
        #[serde(default)]
        turns: u16,
        #[serde(default)]
        scale: Option<f64>,
    },
    /// Move one existing attachment between two slots of its owning skin.
    ///
    /// The record itself — id, name, pivot, region, displayed size and mesh
    /// geometry — is copied unchanged, so every clip track, annotation, lock
    /// list and asset binding that names the attachment id keeps working; only
    /// the owning `SlotSkin` entry changes. Refused atomically as `unknown_id`
    /// for an unknown source or target slot and for an attachment no skin
    /// carries, and as `invalid_argument` when `target_slot` equals `slot`, when
    /// the attachment belongs to another slot, when the target slot already
    /// holds that id, when the attachment is a linked mesh or the source of one,
    /// and when the source slot's `default_attachment` names it.
    SetAttachmentSlot {
        slot: SlotId,
        attachment: AttachmentId,
        target_slot: SlotId,
    },
    /// Assign dense draw order from one ordered list of every document slot.
    ///
    /// The first named slot becomes the lowest draw order and the last the
    /// highest. `order` must name every slot exactly once: an unknown id is
    /// `unknown_id`, a repeated or missing slot is `invalid_argument`. Only the
    /// `draw_order` values change, so attachment records, skin entries, clip
    /// tracks and slot range masks keep their exact bytes.
    SetSlotDrawOrder { order: Vec<SlotId> },
    /// Rebind one existing slot's drawn artwork to another existing joint.
    ///
    /// Only the slot's `bone` changes, so the slot, its layer, draw order,
    /// tint, default attachment and every skin or clip record stay byte for
    /// byte unchanged. An unknown slot or bone is `unknown_id`; a locked bone
    /// is refused by the shared lock guard like any other write to it. The
    /// command is version-neutral.
    SetSlotBone { slot: SlotId, bone: NodeId },
    /// Create one joint under an existing parent as one atomic revision.
    ///
    /// `id` is the caller's stable identity and must be new. `parent` must
    /// name an existing node and must not be locked, because the lock protects
    /// the chain below the bone as well as its record. `rest` defaults to
    /// `local`, so a joint placed at the parent's tip binds where it is drawn;
    /// `inherit_rotation` and `inherit_scale` default to `true`.
    AddNode {
        id: NodeId,
        #[serde(default)]
        name: String,
        parent: Option<NodeId>,
        local: Transform2d,
        #[serde(default)]
        rest: Option<Transform2d>,
        #[serde(default)]
        length: Option<f64>,
        #[serde(default = "default_true")]
        inherit_rotation: bool,
        #[serde(default = "default_true")]
        inherit_scale: bool,
    },
    /// Rewrite one joint's `local`, `rest` and `length`.
    ///
    /// A field that is omitted stays as it is. An explicit `null` on `length`
    /// clears the authored length, which is distinct from omitting it. With
    /// `keep_world` every direct child is re-solved so its sampled world, and
    /// therefore its chain, does not move: at the base pose, at the bind pose
    /// and at every reference time of every clip, including clips whose mask
    /// excludes the edited joint. A frame whose compensation would need shear
    /// or a singular parent frame is refused atomically, and so is a frame that
    /// would need a key on a joint its clip mask excludes. Locks still refuse a
    /// write to a protected joint or track.
    SetNodePose {
        node: NodeId,
        #[serde(default)]
        local: Option<Transform2d>,
        #[serde(default)]
        rest: Option<Transform2d>,
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            deserialize_with = "deserialize_some"
        )]
        length: Option<Option<f64>>,
        #[serde(default)]
        keep_world: bool,
    },
    /// Mirror the base-pose `local` of the selected joints.
    ///
    /// The transform rule matches the editor's rig mirror: a node that inherits
    /// both rotation and scale is left alone, a node that drops inheritance
    /// gets the Y reflection, the scale-handedness flip or the full reflection,
    /// and a parent with no X basis mirrors its children as root frames. An
    /// empty `nodes` list selects every joint. `rest` defaults to `keep`, which
    /// leaves every bind pose byte-identical; `local` re-binds the mirrored
    /// pose. A locked bone refuses the edit atomically.
    MirrorNodes {
        axis: MirrorAxis,
        #[serde(default)]
        nodes: Vec<NodeId>,
        #[serde(default)]
        rest: MirrorRest,
    },
    /// Rewrite one attachment's pivot and nothing else.
    ///
    /// The region, displayed size, asset, name and every node stay byte for
    /// byte unchanged, so only the drawn artwork moves. Refused atomically as
    /// `unknown_id` for an unknown slot or attachment, as `invalid_argument`
    /// for a non-finite pivot, and while the attachment or its asset is
    /// locked.
    SetAttachmentPivot {
        slot: SlotId,
        attachment: AttachmentId,
        pivot: Pivot,
    },
    /// Select the drawn part of one slot inside one skin.
    ///
    /// `skin` defaults to the document's default skin, and `attachment` must be
    /// one the skin places in `slot`. Only `default_attachment` changes, so
    /// the slot, skin and attachment records keep their exact bytes.
    SetSlotDefaultAttachment {
        slot: SlotId,
        attachment: AttachmentId,
        #[serde(default)]
        skin: Option<SkinId>,
    },
    /// Apply commands in order as one atomic revision.
    Batch { commands: Vec<Command> },
}

/// How a region edit treats the current source-pixel region.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ImageRegionChange {
    /// Leave the sampled region exactly as it is.
    #[default]
    Keep,
    /// Sample the whole image, dropping any crop.
    Whole,
    /// Sample one explicit source-pixel rectangle.
    Region { region: [u16; 4] },
}

/// Which document axis a rig mirror reflects.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MirrorAxis {
    /// Reflect across the vertical axis: local X and rotation change sign.
    X,
    /// Reflect across the horizontal axis: local Y and rotation change sign.
    Y,
}

/// Whether a rig mirror also rewrites each joint's `rest` transform.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MirrorRest {
    /// Keep every `rest` transform byte-identical, matching the editor.
    #[default]
    Keep,
    /// Re-bind the mirrored pose by writing it to `rest` as well.
    Local,
}

/// One attachment an atlas record should place, in one slot.
///
/// `attachment` is the caller's stable id: an existing image attachment of that
/// id and asset is updated in place, and a missing one is created. `pivot` and
/// `size` override the placement the record resolves to, for callers that scale
/// pixels into rig units themselves.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AtlasPlacement {
    /// Stable attachment id this placement owns.
    pub attachment: AttachmentId,
    /// Display name for a newly created attachment.
    #[serde(default)]
    pub name: String,
    /// Slot the attachment belongs to.
    pub slot: SlotId,
    /// Region key inside the atlas record.
    pub asset: AssetId,
    /// Explicit pivot; defaults to the record's resolved pivot.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pivot: Option<Pivot>,
    /// Explicit displayed size; defaults to the record's resolved size.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<Vec2>,
}

/// Measured change reported by one motion-correction command in a successful
/// apply. A batch reports one entry per correction in execution order.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum CommandMetricDetail {
    /// Number of transform keys whose value changed during filtering.
    FilterClipMotion { filtered_keys: usize },
    /// Keys before and after simplification, keys removed and worst sampled
    /// channel error among accepted removals.
    SimplifyClipMotion {
        keys_before: usize,
        keys_after: usize,
        removed_keys: usize,
        max_error: f64,
    },
    /// Number of boundary transform keys rewritten at the loop seam.
    RepairClipLoopSeam { repaired_keys: usize },
    /// Transform keys before and after a procedural bake plus the worst sampled
    /// channel error inside the baked interval.
    BakeProceduralMotion {
        keys_before: usize,
        keys_after: usize,
        max_error: f64,
    },
    /// Variant index, frames sampled and transform keys before and after a
    /// motion-variant bake.
    BakeMotionVariant {
        variant: usize,
        frames: usize,
        keys_before: usize,
        keys_after: usize,
    },
    /// Contact drift measured at the interval endpoints before and after the
    /// persistent translation-key bake, with the number of interval keys
    /// written.
    CorrectContactDrift {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        point: Option<ContactPointId>,
        node: NodeId,
        before_drift_units: f64,
        after_drift_units: f64,
        keys_written: usize,
    },
}

fn default_blend() -> f64 {
    DEFAULT_BLEND
}

fn default_mask_key_active() -> bool {
    true
}

fn motion_filter_default_passes() -> u32 {
    DEFAULT_MOTION_FILTER_PASSES
}

fn motion_filter_default_strength() -> f64 {
    DEFAULT_MOTION_FILTER_STRENGTH
}

fn motion_filter_default_tolerance() -> f64 {
    DEFAULT_MOTION_FILTER_TOLERANCE
}

fn motion_simplify_default_tolerance() -> f64 {
    DEFAULT_MOTION_SIMPLIFY_TOLERANCE
}

fn motion_simplify_default_samples_per_span() -> u32 {
    DEFAULT_MOTION_SIMPLIFY_SAMPLES_PER_SPAN
}

fn procedural_bake_default_tolerance() -> f64 {
    DEFAULT_PROCEDURAL_BAKE_TOLERANCE
}

fn procedural_bake_default_samples_per_span() -> u32 {
    DEFAULT_PROCEDURAL_BAKE_SAMPLES_PER_SPAN
}

/// Command failure carried by Rust results and the JSON failure envelope.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CommandError {
    pub code: ErrorCode,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actual: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
}

impl CommandError {
    fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            expected: None,
            actual: None,
            variant: None,
        }
    }

    fn stale(expected: u64, actual: u64) -> Self {
        Self {
            code: ErrorCode::StaleRevision,
            message: format!("base_revision {expected} does not match current revision {actual}"),
            expected: Some(expected),
            actual: Some(actual),
            variant: None,
        }
    }

    fn invalid_argument(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InvalidArgument, message)
    }

    fn unknown_id(kind: &str, id: impl fmt::Display) -> Self {
        Self::new(ErrorCode::UnknownId, format!("unknown {kind} {id}"))
    }

    fn parse(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::ParseError, message)
    }

    fn from_validation(error: ValidationError) -> Self {
        let variant = validation_variant(&error).to_owned();
        let code = if matches!(error, ValidationError::UnsupportedVersion { .. }) {
            ErrorCode::UnsupportedSchemaVersion
        } else {
            ErrorCode::InvalidDocument
        };
        Self {
            code,
            message: format!("{variant}: {error}"),
            expected: None,
            actual: None,
            variant: Some(variant),
        }
    }
}

impl fmt::Display for CommandError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?}: {}", self.code, self.message)
    }
}

impl std::error::Error for CommandError {}

fn validation_variant(error: &ValidationError) -> &'static str {
    match error {
        ValidationError::UnsupportedVersion { .. } => "UnsupportedVersion",
        ValidationError::InvalidId { .. } => "InvalidId",
        ValidationError::DuplicateId { .. } => "DuplicateId",
        ValidationError::InvalidNumber { .. } => "InvalidNumber",
        ValidationError::InvalidValue { .. } => "InvalidValue",
        ValidationError::UnknownReference { .. } => "UnknownReference",
        ValidationError::DuplicateReference { .. } => "DuplicateReference",
        ValidationError::EmptySkeleton => "EmptySkeleton",
        ValidationError::MultipleRoots { .. } => "MultipleRoots",
        ValidationError::SelfParent { .. } => "SelfParent",
        ValidationError::HierarchyCycle { .. } => "HierarchyCycle",
        ValidationError::EmptyCollection { .. } => "EmptyCollection",
        ValidationError::InvalidKeys { .. } => "InvalidKeys",
        ValidationError::VersionRestricted { .. } => "VersionRestricted",
    }
}

/// Request envelope `{ base_revision, command, author? }`.
///
/// `author` is optional typed provenance. Legacy requests that omit it are
/// human edits; unknown values fail parsing instead of becoming free-form
/// metadata.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ApplyRequest {
    pub base_revision: u64,
    pub command: Command,
    /// Who produced this edit. Omitted for human edits.
    #[serde(default, skip_serializing_if = "EditAuthor::is_human")]
    pub author: EditAuthor,
}

/// Successful response envelope `{ ok: true, revision }`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SuccessResponse {
    pub ok: bool,
    pub revision: u64,
    /// Measured motion-correction changes, omitted when the command was not a
    /// correction so every existing success envelope keeps its exact shape.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub metrics: Vec<CommandMetricDetail>,
}

/// Failure response envelope `{ ok: false, revision, error }`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FailureResponse {
    pub ok: bool,
    pub revision: u64,
    pub error: CommandError,
}

/// Untagged response envelope used by [`DocumentStore::apply_request_json`].
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ApplyResponse {
    Success(SuccessResponse),
    Failure(FailureResponse),
}

/// Immutable view of a document and the revision it belongs to.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Snapshot {
    pub revision: u64,
    pub document: AnimDocument,
}

/// Notification delivered after a commit; carries the new revision.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChangeEvent {
    pub revision: u64,
}

type Listener = Rc<dyn Fn(&ChangeEvent)>;

/// Handle returned by [`DocumentStore::subscribe`]. Dropping it unsubscribes.
pub struct Subscription {
    listeners: Rc<RefCell<Vec<(u64, Listener)>>>,
    id: u64,
}

impl Subscription {
    /// Explicitly unsubscribe before the handle is dropped.
    pub fn unsubscribe(self) {
        drop(self);
    }
}

impl Drop for Subscription {
    fn drop(&mut self) {
        self.listeners.borrow_mut().retain(|(id, _)| *id != self.id);
    }
}

/// One reversible document state and the typed author that produced it.
#[derive(Clone, Debug)]
struct HistoryState {
    document: AnimDocument,
    author: Option<EditAuthor>,
}

/// Atomic, revisioned animator document store.
pub struct DocumentStore {
    document: AnimDocument,
    revision: u64,
    author: Option<EditAuthor>,
    undo_stack: Vec<HistoryState>,
    redo_stack: Vec<HistoryState>,
    history_limit: usize,
    listeners: Rc<RefCell<Vec<(u64, Listener)>>>,
    next_subscription: u64,
}

impl fmt::Debug for DocumentStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DocumentStore")
            .field("revision", &self.revision)
            .field("author", &self.author)
            .field("history_limit", &self.history_limit)
            .field("undo_depth", &self.undo_stack.len())
            .field("redo_depth", &self.redo_stack.len())
            .finish()
    }
}

impl DocumentStore {
    /// Create a store at revision `0` from a validated document.
    pub fn new(document: AnimDocument) -> Result<Self, ValidationError> {
        document.validate()?;
        Ok(Self {
            document,
            revision: 0,
            author: None,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            history_limit: DEFAULT_HISTORY_LIMIT,
            listeners: Rc::new(RefCell::new(Vec::new())),
            next_subscription: 1,
        })
    }

    /// Create a store with a bounded undo/redo depth of `history_limit`.
    pub fn with_history_limit(
        document: AnimDocument,
        history_limit: usize,
    ) -> Result<Self, ValidationError> {
        let mut store = Self::new(document)?;
        store.history_limit = history_limit;
        Ok(store)
    }

    /// Current authoritative revision.
    #[must_use]
    pub fn revision(&self) -> u64 {
        self.revision
    }

    /// Borrow the current validated document.
    #[must_use]
    pub fn document(&self) -> &AnimDocument {
        &self.document
    }

    /// Clone a consistent `{ revision, document }` snapshot.
    #[must_use]
    pub fn snapshot(&self) -> Snapshot {
        Snapshot {
            revision: self.revision,
            document: self.document.clone(),
        }
    }

    /// Typed provenance of the edit that produced the current document state.
    ///
    /// `None` at revision `0`, and again after undoing back to it. Undo and
    /// redo move provenance with the state, so an agent edit re-applied by
    /// redo is agent authored again.
    #[must_use]
    pub fn current_author(&self) -> Option<EditAuthor> {
        self.author
    }

    /// Subscribe to post-commit notifications. Dropping the handle unsubscribes.
    pub fn subscribe<F>(&mut self, listener: F) -> Subscription
    where
        F: Fn(&ChangeEvent) + 'static,
    {
        let id = self.next_subscription;
        self.next_subscription += 1;
        self.listeners.borrow_mut().push((id, Rc::new(listener)));
        Subscription {
            listeners: Rc::clone(&self.listeners),
            id,
        }
    }

    /// Apply one command if `base_revision` matches the current revision.
    ///
    /// The command is staged, validated and committed atomically. On any error
    /// the document, revision and history are unchanged. A command that needs
    /// the v2 modifier-stack extensions upgrades a v1 document to schema v2
    /// inside the same revision.
    pub fn apply(&mut self, base_revision: u64, command: Command) -> Result<u64, CommandError> {
        self.apply_as(base_revision, command, EditAuthor::Human)
    }

    /// Apply one command attributed to `author` if `base_revision` matches.
    ///
    /// The author is recorded once per accepted revision, so every command in
    /// a batch shares the batch's attribution and one undo reverts all of them.
    pub fn apply_as(
        &mut self,
        base_revision: u64,
        command: Command,
        author: EditAuthor,
    ) -> Result<u64, CommandError> {
        self.apply_with_metrics_as(base_revision, command, author)
            .map(|(revision, _)| revision)
    }

    /// Apply one command exactly like [`DocumentStore::apply`] and also return
    /// the measured change of every motion-correction command in execution
    /// order.
    pub fn apply_with_metrics(
        &mut self,
        base_revision: u64,
        command: Command,
    ) -> Result<(u64, Vec<CommandMetricDetail>), CommandError> {
        self.apply_with_metrics_as(base_revision, command, EditAuthor::Human)
    }

    /// Like [`DocumentStore::apply_with_metrics`] with typed attribution.
    pub fn apply_with_metrics_as(
        &mut self,
        base_revision: u64,
        command: Command,
        author: EditAuthor,
    ) -> Result<(u64, Vec<CommandMetricDetail>), CommandError> {
        if base_revision != self.revision {
            return Err(CommandError::stale(base_revision, self.revision));
        }
        let required_version = command_required_schema_version(&command);
        let mut staged = self.document.clone();
        let mut metrics = Vec::new();
        apply_command(&mut staged, command, &mut metrics)?;
        if staged.schema_version < required_version {
            staged.schema_version = required_version;
        }
        staged.validate().map_err(CommandError::from_validation)?;
        self.commit(staged, author);
        Ok((self.revision, metrics))
    }

    /// Undo the last accepted mutation, incrementing the revision.
    pub fn undo(&mut self, base_revision: u64) -> Result<u64, CommandError> {
        if base_revision != self.revision {
            return Err(CommandError::stale(base_revision, self.revision));
        }
        let Some(previous) = self.undo_stack.pop() else {
            return Err(CommandError::invalid_argument("nothing to undo"));
        };
        let current = HistoryState {
            document: std::mem::replace(&mut self.document, previous.document),
            author: self.author,
        };
        self.author = previous.author;
        self.redo_stack.push(current);
        trim_history(&mut self.redo_stack, self.history_limit);
        self.revision += 1;
        self.notify();
        Ok(self.revision)
    }

    /// Redo the last undone mutation, incrementing the revision.
    pub fn redo(&mut self, base_revision: u64) -> Result<u64, CommandError> {
        if base_revision != self.revision {
            return Err(CommandError::stale(base_revision, self.revision));
        }
        let Some(next) = self.redo_stack.pop() else {
            return Err(CommandError::invalid_argument("nothing to redo"));
        };
        let current = HistoryState {
            document: std::mem::replace(&mut self.document, next.document),
            author: self.author,
        };
        self.author = next.author;
        self.undo_stack.push(current);
        trim_history(&mut self.undo_stack, self.history_limit);
        self.revision += 1;
        self.notify();
        Ok(self.revision)
    }

    /// Parse `{ base_revision, command }` JSON and apply it, returning the
    /// exact success/failure envelope.
    pub fn apply_request_json(&mut self, request_json: &str) -> ApplyResponse {
        let request: ApplyRequest = match serde_json::from_str(request_json) {
            Ok(request) => request,
            Err(error) => {
                return ApplyResponse::Failure(FailureResponse {
                    ok: false,
                    revision: self.revision,
                    error: CommandError::parse(format!("parse request: {error}")),
                });
            }
        };
        match self.apply_with_metrics_as(request.base_revision, request.command, request.author) {
            Ok((revision, metrics)) => ApplyResponse::Success(SuccessResponse {
                ok: true,
                revision,
                metrics,
            }),
            Err(error) => ApplyResponse::Failure(FailureResponse {
                ok: false,
                revision: self.revision,
                error,
            }),
        }
    }

    /// JSON string form of [`DocumentStore::apply_request_json`].
    pub fn apply_json(&mut self, request_json: &str) -> String {
        let response = self.apply_request_json(request_json);
        serde_json::to_string(&response).expect("response envelope serializes")
    }

    fn commit(&mut self, staged: AnimDocument, author: EditAuthor) {
        let previous = HistoryState {
            document: std::mem::replace(&mut self.document, staged),
            author: self.author,
        };
        self.author = Some(author);
        self.undo_stack.push(previous);
        trim_history(&mut self.undo_stack, self.history_limit);
        self.redo_stack.clear();
        self.revision += 1;
        self.notify();
    }

    /// Convenience JSON snapshot envelope `{ ok, revision, document }`.
    pub fn snapshot_json(&self) -> String {
        #[derive(Serialize)]
        struct SnapshotJson<'a> {
            ok: bool,
            revision: u64,
            document: &'a AnimDocument,
        }
        serde_json::to_string(&SnapshotJson {
            ok: true,
            revision: self.revision,
            document: &self.document,
        })
        .expect("snapshot serializes")
    }

    fn notify(&self) {
        let listeners: Vec<Listener> = self
            .listeners
            .borrow()
            .iter()
            .map(|(_, listener)| Rc::clone(listener))
            .collect();
        let event = ChangeEvent {
            revision: self.revision,
        };
        for listener in listeners {
            listener(&event);
        }
    }
}

fn trim_history(stack: &mut Vec<HistoryState>, limit: usize) {
    if limit == 0 {
        stack.clear();
    } else if stack.len() > limit {
        let overflow = stack.len() - limit;
        stack.drain(..overflow);
    }
}

pub(crate) fn check_finite_time(name: &str, value: f64) -> Result<(), CommandError> {
    if value.is_finite() {
        Ok(())
    } else {
        Err(CommandError::invalid_argument(format!(
            "{name} must be finite"
        )))
    }
}

fn apply_command(
    document: &mut AnimDocument,
    command: Command,
    metrics: &mut Vec<CommandMetricDetail>,
) -> Result<(), CommandError> {
    // The lock lists themselves and a batch are exempt: a batch guards each of
    // its commands on the same staged clone, after any earlier command in it
    // has already applied. Every other command is compared against the
    // protected state captured before it runs, so no command can change a
    // locked bone, track, key, slot tint key or protected time range by a side
    // through a whole-document replacement.
    let guard = !matches!(
        command,
        Command::SetLockedBones { .. }
            | Command::SetLockedTracks { .. }
            | Command::SetLockedKeys { .. }
            | Command::SetLockedColorKeys { .. }
            | Command::SetLockedTimeRanges { .. }
            | Command::SetLockedAttachments { .. }
            | Command::SetLockedAssets { .. }
            | Command::Batch { .. }
    );
    let bones = guard.then(|| snapshot_locked_bones(document));
    let tracks = guard.then(|| snapshot_locked_tracks(document));
    let keys = guard.then(|| snapshot_locked_keys(document));
    let color_keys = guard.then(|| snapshot_locked_color_keys(document));
    let ranges = guard.then(|| snapshot_locked_time_ranges(document));
    let attachments = guard.then(|| snapshot_locked_attachments(document));
    let assets = guard.then(|| snapshot_locked_assets(document));
    apply_command_unlocked(document, command, metrics)?;
    if let Some(before) = bones {
        ensure_locked_bones_unchanged(document, &before)?;
    }
    if let Some(before) = tracks {
        ensure_locked_tracks_unchanged(document, &before)?;
    }
    if let Some(before) = keys {
        ensure_locked_keys_unchanged(document, &before)?;
    }
    if let Some(before) = color_keys {
        ensure_locked_color_keys_unchanged(document, &before)?;
    }
    if let Some(before) = ranges {
        ensure_locked_time_ranges_unchanged(document, &before)?;
    }
    if let Some(before) = attachments {
        ensure_locked_attachments_unchanged(document, &before)?;
    }
    if let Some(before) = assets {
        ensure_locked_assets_unchanged(document, &before)?;
    }
    Ok(())
}

pub(crate) fn apply_command_unlocked(
    document: &mut AnimDocument,
    command: Command,
    metrics: &mut Vec<CommandMetricDetail>,
) -> Result<(), CommandError> {
    match command {
        Command::ReplaceDocument {
            document: replacement,
        } => {
            *document = replacement;
            Ok(())
        }
        Command::SetKeyframe {
            clip,
            node,
            channel,
            time_s,
            value,
            interpolation,
        } => {
            check_finite_time("time_s", time_s)?;
            check_node_exists(document, &node)?;
            let clip = find_clip_mut(document, &clip)?;
            let track = find_or_create_track(clip, &node);
            match (channel, value) {
                (TransformChannel::Rotation, KeyValue::Scalar(value)) => {
                    let key = ScalarKey {
                        time_s,
                        value,
                        interpolation,
                    };
                    upsert_scalar_key(&mut track.rotation, key);
                }
                (TransformChannel::Translation, KeyValue::Vec2(value)) => {
                    let key = Vec2Key {
                        time_s,
                        value,
                        interpolation,
                    };
                    upsert_vec2_key(&mut track.translation, key);
                }
                (TransformChannel::Scale, KeyValue::Vec2(value)) => {
                    let key = Vec2Key {
                        time_s,
                        value,
                        interpolation,
                    };
                    upsert_vec2_key(&mut track.scale, key);
                }
                (TransformChannel::Shear, KeyValue::Vec2(value)) => {
                    let key = Vec2Key {
                        time_s,
                        value,
                        interpolation,
                    };
                    upsert_vec2_key(&mut track.shear, key);
                }
                (TransformChannel::Rotation, KeyValue::Vec2(_)) => {
                    return Err(CommandError::invalid_argument(
                        "rotation keyframes require a scalar value",
                    ));
                }
                (
                    TransformChannel::Translation
                    | TransformChannel::Scale
                    | TransformChannel::Shear,
                    KeyValue::Scalar(_),
                ) => {
                    return Err(CommandError::invalid_argument(
                        "translation, scale and shear keyframes require a {x, y} value",
                    ));
                }
            }
            Ok(())
        }
        Command::MoveKeyframe {
            clip,
            node,
            channel,
            from_time_s,
            to_time_s,
        } => {
            check_finite_time("from_time_s", from_time_s)?;
            check_finite_time("to_time_s", to_time_s)?;
            check_node_exists(document, &node)?;
            let clip = find_clip_mut(document, &clip)?;
            let track = find_track_mut(clip, &node)?;
            match channel {
                TransformChannel::Rotation => {
                    move_scalar_key(&mut track.rotation, from_time_s, to_time_s)
                }
                TransformChannel::Translation => {
                    move_vec2_key(&mut track.translation, from_time_s, to_time_s)
                }
                TransformChannel::Scale => move_vec2_key(&mut track.scale, from_time_s, to_time_s),
                TransformChannel::Shear => move_vec2_key(&mut track.shear, from_time_s, to_time_s),
            }
        }
        Command::RemoveKeyframe {
            clip,
            node,
            channel,
            time_s,
        } => {
            check_finite_time("time_s", time_s)?;
            check_node_exists(document, &node)?;
            let clip = find_clip_mut(document, &clip)?;
            let track = find_track_mut(clip, &node)?;
            match channel {
                TransformChannel::Rotation => remove_scalar_key(&mut track.rotation, time_s),
                TransformChannel::Translation => remove_vec2_key(&mut track.translation, time_s),
                TransformChannel::Scale => remove_vec2_key(&mut track.scale, time_s),
                TransformChannel::Shear => remove_vec2_key(&mut track.shear, time_s),
            }
        }
        Command::ApplyProposedEdits { edits, selections } => {
            proposal::apply_proposed_edits(document, &edits, &selections).map(|_| ())
        }
        Command::SetNodeInheritance {
            node,
            inherit_rotation,
            inherit_scale,
        } => {
            check_node_exists(document, &node)?;
            let entry = document
                .skeleton
                .nodes
                .iter_mut()
                .find(|entry| entry.id == node)
                .expect("node existence was checked above");
            entry.inherit_rotation = inherit_rotation;
            entry.inherit_scale = inherit_scale;
            Ok(())
        }
        Command::SetNodeParent {
            node,
            parent,
            keep_world,
        } => {
            if keep_world {
                reparent_node(document, &node, parent)
            } else {
                crate::skeleton_edit::set_node_parent(document, &node, parent)
            }
        }
        Command::AddConstraint {
            id,
            name,
            enabled,
            blend,
            kind,
        } => {
            document.constraints.push(Constraint {
                id,
                name,
                enabled,
                blend,
                kind,
            });
            Ok(())
        }
        Command::UpdateConstraint {
            id,
            name,
            enabled,
            blend,
            kind,
        } => {
            let constraint = find_constraint_mut(document, &id)?;
            if let Some(name) = name {
                constraint.name = name;
            }
            if let Some(enabled) = enabled {
                constraint.enabled = enabled;
            }
            if let Some(blend) = blend {
                constraint.blend = blend;
            }
            if let Some(kind) = kind {
                constraint.kind = kind;
            }
            Ok(())
        }
        Command::MoveConstraint { id, direction } => {
            if direction != -1 && direction != 1 {
                return Err(CommandError::invalid_argument(
                    "move_constraint direction must be -1 or 1",
                ));
            }
            let index = find_constraint_index(document, &id)?;
            let target = index as isize + direction as isize;
            if target < 0 || target >= document.constraints.len() as isize {
                return Err(CommandError::invalid_argument(format!(
                    "constraint {} is already at the {} position",
                    id.as_str(),
                    if direction < 0 { "first" } else { "last" }
                )));
            }
            document.constraints.swap(index, target as usize);
            Ok(())
        }
        Command::DeleteConstraint { id } => {
            let index = find_constraint_index(document, &id)?;
            document.constraints.remove(index);
            for clip in &mut document.clips {
                clip.influence_tracks.retain(|track| track.constraint != id);
            }
            // An annotation describes the object it names, so it goes with it.
            annotations::drop_object_annotations(
                document,
                |target| matches!(target, ObjectRef::Constraint { constraint } if *constraint == id),
            );
            // A symmetric pair names the objects it joins, so it goes with them.
            symmetry::drop_symmetric_pairs(
                document,
                |target| matches!(target, ObjectRef::Constraint { constraint } if *constraint == id),
            );
            Ok(())
        }
        Command::SetObjectAnnotation {
            target,
            roles,
            tags,
        } => {
            check_annotation_target(document, &target)?;
            annotations::set_object_annotation(document, target, roles, tags)
                .map(|_| ())
                .map_err(|error| CommandError::invalid_argument(error.to_string()))
        }
        Command::RemoveObjectAnnotation { target } => {
            check_annotation_target(document, &target)?;
            annotations::remove_object_annotation(document, &target);
            Ok(())
        }
        Command::SetSymmetricPair { left, right } => {
            check_annotation_target(document, &left)?;
            check_annotation_target(document, &right)?;
            symmetry::set_symmetric_pair(document, left, right)
                .map(|_| ())
                .map_err(|error| CommandError::invalid_argument(error.to_string()))
        }
        Command::RemoveSymmetricPair { left, right } => {
            check_annotation_target(document, &left)?;
            check_annotation_target(document, &right)?;
            symmetry::remove_symmetric_pair(document, &left, &right);
            Ok(())
        }
        Command::SetContactPoint {
            id,
            name,
            node,
            kind,
            local,
        } => set_contact_point(
            document,
            ContactPoint {
                id,
                name,
                node,
                kind,
                local,
            },
        )
        .map(|_| ())
        .map_err(point_edit_command_error),
        Command::RemoveContactPoint { id } => {
            if remove_contact_point(document, &id) {
                Ok(())
            } else {
                Err(CommandError::unknown_id("contact point", id.as_str()))
            }
        }
        Command::SetSlotRangeMask {
            id,
            name,
            bone,
            polygon,
            first,
            last,
            invert,
        } => {
            let clip_tracks = document
                .slot_range_masks
                .iter()
                .find(|entry| entry.id == id)
                .map(|entry| entry.clip_tracks.clone())
                .unwrap_or_default();
            let mask = SlotRangeMask {
                id: id.clone(),
                name,
                bone,
                polygon,
                range: SlotRange { first, last },
                invert,
                clip_tracks,
            };
            match document
                .slot_range_masks
                .iter_mut()
                .find(|entry| entry.id == id)
            {
                Some(entry) => *entry = mask,
                None => document.slot_range_masks.push(mask),
            }
            Ok(())
        }
        Command::RemoveSlotRangeMask { id } => {
            let index = document
                .slot_range_masks
                .iter()
                .position(|entry| entry.id == id)
                .ok_or_else(|| CommandError::unknown_id("clip_mask", id.as_str()))?;
            document.slot_range_masks.remove(index);
            Ok(())
        }
        Command::SetMaskKey {
            mask,
            clip,
            time_s,
            active,
            offsets,
        } => {
            check_finite_time("time_s", time_s)?;
            check_clip_exists(document, &clip)?;
            let entry = find_clip_mask_mut(document, &mask)?;
            let offsets = canonical_mask_offsets(offsets, entry.polygon.len())?;
            let track = find_or_create_mask_track(entry, &clip);
            upsert_mask_key(
                &mut track.keys,
                MaskClipKey {
                    time_s,
                    active,
                    offsets,
                },
            );
            Ok(())
        }
        Command::RemoveMaskKey { mask, clip, time_s } => {
            check_finite_time("time_s", time_s)?;
            let entry = find_clip_mask_mut(document, &mask)?;
            let index = entry
                .clip_tracks
                .iter()
                .position(|track| track.clip == clip)
                .ok_or_else(|| CommandError::unknown_id("mask track for clip", clip.as_str()))?;
            remove_mask_key(&mut entry.clip_tracks[index].keys, time_s)?;
            if entry.clip_tracks[index].keys.is_empty() {
                entry.clip_tracks.remove(index);
            }
            Ok(())
        }
        Command::SetSlotTint { slot, tint } => {
            let entry = document
                .slots
                .iter_mut()
                .find(|entry| entry.id == slot)
                .ok_or_else(|| CommandError::unknown_id("slot", slot.as_str()))?;
            entry.tint = tint;
            Ok(())
        }
        Command::SetSlotDarkTint { slot, dark_tint } => {
            if let Some(dark) = dark_tint {
                check_slot_tint_channels(dark)?;
            }
            let entry = document
                .slots
                .iter_mut()
                .find(|entry| entry.id == slot)
                .ok_or_else(|| CommandError::unknown_id("slot", slot.as_str()))?;
            entry.dark_tint = dark_tint;
            Ok(())
        }
        Command::ResetSlotTint { slot } => {
            let entry = document
                .slots
                .iter_mut()
                .find(|entry| entry.id == slot)
                .ok_or_else(|| CommandError::unknown_id("slot", slot.as_str()))?;
            entry.tint = SlotColor::WHITE;
            entry.dark_tint = None;
            // The schema rejects an empty track, so a reset drops each of the
            // slot's color tracks in every clip instead of emptying them.
            for clip in &mut document.clips {
                clip.color_tracks.retain(|track| track.slot != slot);
            }
            Ok(())
        }
        Command::SetSlotColorKey {
            clip,
            slot,
            layer,
            time_s,
            color,
            interpolation,
        } => {
            check_finite_time("time_s", time_s)?;
            check_slot_tint_channels(color)?;
            if !document.slots.iter().any(|entry| entry.id == slot) {
                return Err(CommandError::unknown_id("slot", slot.as_str()));
            }
            let clip = find_clip_mut(document, &clip)?;
            let track = find_or_create_color_track(clip, &slot, layer);
            upsert_color_key(
                &mut track.keys,
                SlotColorKey {
                    time_s,
                    color,
                    interpolation,
                },
            );
            Ok(())
        }
        Command::RemoveSlotColorKey {
            clip,
            slot,
            layer,
            time_s,
        } => {
            check_finite_time("time_s", time_s)?;
            let clip = find_clip_mut(document, &clip)?;
            let index = clip
                .color_tracks
                .iter()
                .position(|track| track.slot == slot && track.layer == layer)
                .ok_or_else(|| {
                    CommandError::unknown_id("color track for slot", slot.as_str())
                })?;
            let keys = &mut clip.color_tracks[index].keys;
            let position = keys
                .iter()
                .position(|key| key.time_s == time_s)
                .ok_or_else(|| {
                    CommandError::unknown_id("slot color keyframe at time", frame_time(time_s))
                })?;
            keys.remove(position);
            if keys.is_empty() {
                clip.color_tracks.remove(index);
            }
            Ok(())
        }
        Command::SetLockedColorKeys { keys } => {
            crate::key_lock::set_locked_color_keys(document, keys)
        }
        Command::SetInfluenceKey {
            clip,
            constraint,
            time_s,
            value,
            interpolation,
        } => {
            check_finite_time("time_s", time_s)?;
            check_constraint_exists(document, &constraint)?;
            let clip = find_clip_mut(document, &clip)?;
            let track = find_or_create_influence_track(clip, &constraint);
            let key = ScalarKey {
                time_s,
                value,
                interpolation,
            };
            upsert_scalar_key(&mut track.keys, key);
            Ok(())
        }
        Command::RemoveInfluenceKey {
            clip,
            constraint,
            time_s,
        } => {
            check_finite_time("time_s", time_s)?;
            let clip = find_clip_mut(document, &clip)?;
            let index = clip
                .influence_tracks
                .iter()
                .position(|track| track.constraint == constraint)
                .ok_or_else(|| {
                    CommandError::unknown_id("influence track for constraint", constraint.as_str())
                })?;
            remove_scalar_key_labeled(
                &mut clip.influence_tracks[index].keys,
                time_s,
                "influence keyframe at time",
            )?;
            if clip.influence_tracks[index].keys.is_empty() {
                clip.influence_tracks.remove(index);
            }
            Ok(())
        }
        Command::SetPathKey {
            clip,
            constraint,
            channel,
            time_s,
            value,
            interpolation,
        } => {
            check_finite_time("time_s", time_s)?;
            check_path_constraint(document, &constraint)?;
            if !value.is_finite() {
                return Err(CommandError::invalid_argument(
                    "path key values must be finite",
                ));
            }
            if channel == PathKeyChannel::Spacing && !(value > 0.0) {
                return Err(CommandError::invalid_argument(
                    "path spacing keys must be greater than zero",
                ));
            }
            let clip = find_clip_mut(document, &clip)?;
            let track = find_or_create_path_track(clip, &constraint);
            upsert_scalar_key(
                channel.keys_mut(track),
                ScalarKey {
                    time_s,
                    value,
                    interpolation,
                },
            );
            Ok(())
        }
        Command::RemovePathKey {
            clip,
            constraint,
            channel,
            time_s,
        } => {
            check_finite_time("time_s", time_s)?;
            let clip = find_clip_mut(document, &clip)?;
            let index = clip
                .path_tracks
                .iter()
                .position(|track| track.constraint == constraint)
                .ok_or_else(|| {
                    CommandError::unknown_id("path track for constraint", constraint.as_str())
                })?;
            remove_scalar_key_labeled(
                channel.keys_mut(&mut clip.path_tracks[index]),
                time_s,
                "path keyframe at time",
            )?;
            if clip.path_tracks[index].is_empty() {
                clip.path_tracks.remove(index);
            }
            Ok(())
        }
        Command::SetPathDeformKey {
            clip,
            constraint,
            time_s,
            offsets,
            interpolation,
        } => {
            check_finite_time("time_s", time_s)?;
            check_path_constraint(document, &constraint)?;
            let (points, closed) = path_topology_of(document, &constraint)?;
            let offsets = canonical_deform_offsets(offsets, points.len())?;
            let clip = find_clip_mut(document, &clip)?;
            let track = find_or_create_path_track(clip, &constraint);
            if track.deform.is_none() {
                track.deform = Some(PathDeform {
                    topology: PathTopologyBinding { points, closed },
                    keys: Vec::new(),
                });
            } else if let Some(deform) = track.deform.as_ref() {
                check_deform_topology(&deform.topology, &points, closed)?;
            }
            let deform = track
                .deform
                .as_mut()
                .expect("a path deformation block was just ensured");
            upsert_path_deform_key(
                &mut deform.keys,
                PathDeformKey {
                    time_s,
                    offsets,
                    interpolation,
                },
            );
            Ok(())
        }
        Command::RemovePathDeformKey {
            clip,
            constraint,
            time_s,
        } => {
            check_finite_time("time_s", time_s)?;
            let clip = find_clip_mut(document, &clip)?;
            let index = clip
                .path_tracks
                .iter()
                .position(|track| track.constraint == constraint)
                .ok_or_else(|| {
                    CommandError::unknown_id("path track for constraint", constraint.as_str())
                })?;
            let deform = clip.path_tracks[index].deform.as_mut().ok_or_else(|| {
                CommandError::unknown_id(
                    "path deformation track for constraint",
                    constraint.as_str(),
                )
            })?;
            remove_path_deform_key(&mut deform.keys, time_s)?;
            if clip.path_tracks[index]
                .deform
                .as_ref()
                .is_some_and(|deform| deform.is_empty())
            {
                clip.path_tracks[index].deform = None;
            }
            if clip.path_tracks[index].is_empty() {
                clip.path_tracks.remove(index);
            }
            Ok(())
        }
        Command::SetMeshVertexWeights {
            slot,
            attachment,
            vertices,
            bone_influences,
        } => crate::mesh_weight_edit::set_vertex_weights(
            document,
            &slot,
            &attachment,
            &vertices,
            &bone_influences,
        ),
        Command::AssignAutomaticMeshWeights {
            slot,
            attachment,
            chain,
            vertices,
            locks,
        } => crate::mesh_weight_edit::assign_automatic_weights(
            document,
            &slot,
            &attachment,
            &chain,
            &vertices,
            &locks,
        ),
        Command::NormalizeMeshWeights {
            slot,
            attachment,
            vertices,
            locks,
        } => crate::mesh_weight_edit::normalize_selected_weights(
            document,
            &slot,
            &attachment,
            &vertices,
            &locks,
        ),
        Command::SmoothMeshWeights {
            slot,
            attachment,
            vertices,
            locks,
            iterations,
            strength,
            prune_threshold,
        } => crate::mesh_weight_edit::smooth_selected_weights(
            document,
            &slot,
            &attachment,
            &vertices,
            &locks,
            iterations,
            strength,
            prune_threshold,
        ),
        Command::PruneMeshWeights {
            slot,
            attachment,
            vertices,
            locks,
            threshold,
        } => crate::mesh_weight_edit::prune_selected_weights(
            document,
            &slot,
            &attachment,
            &vertices,
            &locks,
            threshold,
        ),
        Command::SetMeshWeightLocks {
            slot,
            attachment,
            locks,
        } => crate::mesh_weight_edit::set_weight_locks(document, &slot, &attachment, &locks),
        Command::SetMeshDeformKey {
            clip,
            attachment,
            time_s,
            offsets,
            interpolation,
        } => crate::mesh_deform_edit::set_mesh_deform_key(
            document,
            &clip,
            &attachment,
            time_s,
            &offsets,
            interpolation,
        ),
        Command::MoveMeshDeformKey {
            clip,
            attachment,
            from_time_s,
            to_time_s,
        } => crate::mesh_deform_edit::move_mesh_deform_key(
            document,
            &clip,
            &attachment,
            from_time_s,
            to_time_s,
        ),
        Command::RemoveMeshDeformKey {
            clip,
            attachment,
            time_s,
        } => crate::mesh_deform_edit::remove_mesh_deform_key(document, &clip, &attachment, time_s),
        Command::FilterClipMotion {
            clip,
            passes,
            strength,
            tolerance,
            anchor_times,
        } => {
            let index = document
                .clips
                .iter()
                .position(|entry| entry.id == clip)
                .ok_or_else(|| CommandError::unknown_id("clip", clip.as_str()))?;
            let filtered = filter_clip_motion(
                &document.clips[index],
                &MotionFilterOptions {
                    passes,
                    strength,
                    tolerance,
                    anchor_times,
                },
            )
            .map_err(|error| CommandError::invalid_argument(error.to_string()))?;
            metrics.push(CommandMetricDetail::FilterClipMotion {
                filtered_keys: filtered.filtered_keys,
            });
            document.clips[index] = filtered.clip;
            Ok(())
        }
        Command::SimplifyClipMotion {
            clip,
            tolerance,
            samples_per_span,
        } => {
            let index = document
                .clips
                .iter()
                .position(|entry| entry.id == clip)
                .ok_or_else(|| CommandError::unknown_id("clip", clip.as_str()))?;
            let simplified = simplify_clip_motion(
                &document.clips[index],
                &MotionSimplifyOptions {
                    tolerance,
                    samples_per_span,
                },
            )
            .map_err(|error| CommandError::invalid_argument(error.to_string()))?;
            metrics.push(CommandMetricDetail::SimplifyClipMotion {
                keys_before: simplified.keys_before,
                keys_after: simplified.keys_after,
                removed_keys: simplified.removed_keys,
                max_error: simplified.max_error,
            });
            document.clips[index] = simplified.clip;
            Ok(())
        }
        Command::RepairClipLoopSeam { clip } => {
            let index = document
                .clips
                .iter()
                .position(|entry| entry.id == clip)
                .ok_or_else(|| CommandError::unknown_id("clip", clip.as_str()))?;
            let repaired = repair_clip_loop_seam(&document.clips[index]);
            metrics.push(CommandMetricDetail::RepairClipLoopSeam {
                repaired_keys: repaired.repaired_keys,
            });
            document.clips[index] = repaired.clip;
            Ok(())
        }
        Command::CorrectContactDrift {
            clip,
            pose,
            skin,
            point,
            node,
            start_s,
            end_s,
            target,
        } => {
            let summary = contact_drift_edit::correct_contact_drift_clip(
                document, clip, pose, skin, point, node, start_s, end_s, target,
            )
            .map_err(|error| match error {
                contact_drift_edit::ContactDriftEditError::UnknownClip(clip) => {
                    CommandError::unknown_id("clip", clip.as_str())
                }
                contact_drift_edit::ContactDriftEditError::UnknownSkin(skin) => {
                    CommandError::unknown_id("skin", skin.as_str())
                }
                contact_drift_edit::ContactDriftEditError::UnknownPose(pose) => {
                    CommandError::unknown_id("pose", pose.as_str())
                }
                contact_drift_edit::ContactDriftEditError::UnknownPoint(point) => {
                    CommandError::unknown_id("contact point", point.as_str())
                }
                contact_drift_edit::ContactDriftEditError::UnknownNode(node) => {
                    CommandError::unknown_id("node", node.as_str())
                }
                contact_drift_edit::ContactDriftEditError::UnknownTarget(node) => {
                    CommandError::unknown_id("contact target", node.as_str())
                }
                contact_drift_edit::ContactDriftEditError::InvalidArgument(message) => {
                    CommandError::invalid_argument(message)
                }
            })?;
            metrics.push(CommandMetricDetail::CorrectContactDrift {
                point: summary.point,
                node: summary.node,
                before_drift_units: summary.before_drift_units,
                after_drift_units: summary.after_drift_units,
                keys_written: summary.keys_written,
            });
            Ok(())
        }
        Command::SetLockedBones { nodes } => crate::lock::set_locked_bones(document, nodes),
        Command::SetLockedTracks { tracks } => crate::lock::set_locked_tracks(document, tracks),
        Command::SetLockedKeys { keys } => crate::key_lock::set_locked_keys(document, keys),
        Command::SetLockedTimeRanges { ranges } => {
            crate::time_range_lock::set_locked_time_ranges(document, ranges)
        }
        Command::SetLockedAttachments { attachments } => {
            crate::lock::set_locked_attachments(document, attachments)
        }
        Command::SetLockedAssets { assets } => crate::lock::set_locked_assets(document, assets),
        Command::Batch { commands } => {
            for command in commands {
                apply_command(document, command, metrics)?;
            }
            Ok(())
        }
        Command::BakeModifiers { clip, fps } => bake_modifiers(document, &clip, fps),
        Command::BakeProceduralMotion {
            clip,
            start_s,
            end_s,
            tolerance,
            samples_per_span,
        } => {
            let index = document
                .clips
                .iter()
                .position(|entry| entry.id == clip)
                .ok_or_else(|| CommandError::unknown_id("clip", clip.as_str()))?;
            let baked = bake_procedural_motion(
                &document.clips[index],
                &ProceduralBakeOptions {
                    start_s,
                    end_s,
                    tolerance,
                    samples_per_span,
                },
            )
            .map_err(|error| CommandError::invalid_argument(error.to_string()))?;
            metrics.push(CommandMetricDetail::BakeProceduralMotion {
                keys_before: baked.keys_before,
                keys_after: baked.keys_after,
                max_error: baked.max_error,
            });
            document.clips[index] = baked.clip;
            Ok(())
        }
        Command::BakeMotionVariant {
            request,
            variant,
            start_s,
            end_s,
            fps,
        } => {
            let index = document
                .clips
                .iter()
                .position(|entry| entry.id == request.clip)
                .ok_or_else(|| {
                    CommandError::unknown_id("clip", request.clip.as_str())
                })?;
            let baked =
                bake_motion_variant_interval(document, &request, variant, start_s, end_s, fps)
                    .map_err(|error| CommandError::invalid_argument(error.to_string()))?;
            metrics.push(CommandMetricDetail::BakeMotionVariant {
                variant: baked.variant,
                frames: baked.frames,
                keys_before: baked.keys_before,
                keys_after: baked.keys_after,
            });
            document.clips[index] = baked.clip;
            Ok(())
        }
        Command::SwitchTwoBoneIkToFk {
            clip,
            constraint,
            time_s,
        } => switch_two_bone_ik_to_fk(document, &clip, &constraint, time_s),
        Command::SwitchTwoBoneFkToIk {
            clip,
            constraint,
            time_s,
        } => switch_two_bone_fk_to_ik(document, &clip, &constraint, time_s),
        Command::ConvertImageAttachmentToMesh {
            slot,
            attachment,
            alpha,
        } => convert_image_attachment_to_mesh(document, &slot, &attachment, &alpha)
            .map(|_| ())
            .map_err(image_mesh_command_error),
        Command::CreateLinkedMeshAttachment {
            source,
            skin,
            id,
            name,
            asset,
            region,
            pivot,
        } => {
            create_linked_mesh_attachment(document, &source, &skin, &id, name, asset, region, pivot)
        }
        Command::DetachLinkedMeshAttachment { slot, attachment } => {
            detach_linked_mesh_attachment(document, &slot, &attachment)
        }
        Command::CreateImageAttachment {
            slot,
            id,
            name,
            asset,
            region,
            pivot,
            size,
        } => crate::image_region_edit::create_image_attachment(
            document, &slot, &id, name, asset, region, pivot, size,
        ),
        Command::CropImageAttachmentRegion {
            slot,
            attachment,
            region,
        } => crate::image_region_edit::crop_image_attachment(document, &slot, &attachment, region),
        Command::SetImageAttachmentRegion {
            slot,
            attachment,
            region,
            pivot,
            size,
        } => crate::image_region_edit::set_image_attachment_region(
            document, &slot, &attachment, region, pivot, size,
        ),
        Command::SetImageAttachmentPlacement {
            slot,
            attachment,
            region,
            source,
            pivot,
            turns,
            scale,
        } => crate::image_region_edit::place_image_attachment(
            document,
            &slot,
            &attachment,
            region,
            source,
            pivot,
            turns,
            scale.unwrap_or(1.0),
        ),
        Command::SetAttachmentSlot {
            slot,
            attachment,
            target_slot,
        } => crate::slot_binding::set_attachment_slot(document, &slot, &attachment, &target_slot),
        Command::SetSlotDrawOrder { order } => {
            crate::slot_binding::set_slot_draw_order(document, &order)
        }
        Command::SetSlotBone { slot, bone } => {
            check_node_exists(document, &bone)?;
            let entry = document
                .slots
                .iter_mut()
                .find(|entry| entry.id == slot)
                .ok_or_else(|| CommandError::unknown_id("slot", slot.as_str()))?;
            entry.bone = bone;
            Ok(())
        }
        Command::AddNode {
            id,
            name,
            parent,
            local,
            rest,
            length,
            inherit_rotation,
            inherit_scale,
        } => crate::skeleton_edit::add_node(
            document,
            id,
            name,
            parent,
            local,
            rest,
            length,
            inherit_rotation,
            inherit_scale,
        ),
        Command::SetNodePose {
            node,
            local,
            rest,
            length,
            keep_world,
        } => crate::skeleton_edit::set_node_pose(document, &node, local, rest, length, keep_world),
        Command::MirrorNodes { axis, nodes, rest } => {
            crate::skeleton_edit::mirror_nodes(document, axis, &nodes, rest)
        }
        Command::SetAttachmentPivot {
            slot,
            attachment,
            pivot,
        } => crate::skeleton_edit::set_attachment_pivot(document, &slot, &attachment, pivot),
        Command::SetSlotDefaultAttachment {
            slot,
            attachment,
            skin,
        } => crate::skeleton_edit::set_slot_default_attachment(
            document,
            &slot,
            &attachment,
            skin.as_ref(),
        ),
        Command::RenameAsset { from, to } => {
            crate::image_region_edit::rename_asset(document, &from, &to)
        }
        Command::ImportAtlasMetadata {
            atlas,
            sheet,
            sheet_path,
            skin,
            placements,
        } => crate::image_region_edit::import_atlas_metadata(
            document, &atlas, &sheet, sheet_path, &skin, &placements,
        ),
        Command::MoveMeshVertex {
            slot,
            attachment,
            vertex,
            position,
        } => move_mesh_vertex(document, &slot, &attachment, vertex, position)
            .map(|_| ())
            .map_err(mesh_vertex_command_error),
        Command::InsertMeshVertex {
            slot,
            attachment,
            triangle,
            position,
        } => insert_mesh_vertex(document, &slot, &attachment, triangle, position)
            .map(|_| ())
            .map_err(mesh_vertex_command_error),
        Command::RemoveMeshVertex {
            slot,
            attachment,
            vertex,
        } => remove_mesh_vertex(document, &slot, &attachment, vertex)
            .map(|_| ())
            .map_err(mesh_vertex_command_error),
        Command::SetMeshCorrectiveShape { attachment, shape } => {
            crate::mesh_corrective_edit::set_mesh_corrective_shape(document, &attachment, shape)
        }
        Command::RemoveMeshCorrectiveShape { attachment, shape } => {
            crate::mesh_corrective_edit::remove_mesh_corrective_shape(document, &attachment, &shape)
        }
        Command::FlipMeshDiagonal {
            slot,
            attachment,
            edge,
        } => flip_mesh_diagonal(document, &slot, &attachment, edge)
            .map(|_| ())
            .map_err(mesh_diagonal_command_error),
    }
}

/// Nodes whose animation can move the sampled world of a reparented node.
///
/// The moved node itself, both ancestor chains (its old one and the new
/// parent's) and its whole subtree are reference-node candidates. Their key
/// times become reference frames, so a clip that animates only an ancestor
/// cannot silently shift the moved node between its own keys.
fn reparent_reference_nodes(
    document: &AnimDocument,
    node_index: usize,
    parent_index: Option<usize>,
) -> Vec<NodeId> {
    let nodes = &document.skeleton.nodes;
    let index_of = |id: &NodeId| nodes.iter().position(|node| &node.id == id);
    let mut related = vec![nodes[node_index].id.clone()];
    let mut starts = vec![nodes[node_index].parent.clone()];
    if let Some(index) = parent_index {
        starts.push(Some(nodes[index].id.clone()));
    }
    for start in starts {
        let mut cursor = start;
        for _ in 0..nodes.len() {
            let Some(id) = cursor else { break };
            if !related.contains(&id) {
                related.push(id.clone());
            }
            cursor = index_of(&id).and_then(|index| nodes[index].parent.clone());
        }
    }
    for (index, node) in nodes.iter().enumerate() {
        if index == node_index {
            continue;
        }
        let mut cursor = node.parent.as_ref().and_then(index_of);
        for _ in 0..nodes.len() {
            let Some(parent) = cursor else { break };
            if parent == node_index {
                related.push(node.id.clone());
                break;
            }
            cursor = nodes[parent].parent.as_ref().and_then(index_of);
        }
    }
    related
}

/// Key times of every clip whose allowed tracks can move a reference node,
/// grouped by clip index.
///
/// A clip mask filters individual nodes, not the whole clip. An excluded
/// edited joint falls back to its authored local, which is exactly why the
/// clip's allowed tracks still make it a reference frame; a clip that only
/// keys excluded nodes animates none of the reference nodes and is skipped.
pub(crate) fn clip_reference_times(
    document: &AnimDocument,
    reference_nodes: &[NodeId],
) -> Vec<(usize, Vec<f64>)> {
    let mut references: Vec<(usize, Vec<f64>)> = Vec::new();
    for (index, clip) in document.clips.iter().enumerate() {
        let mut times: Vec<f64> = Vec::new();
        for track in &clip.transform_tracks {
            if !reference_nodes.contains(&track.node)
                || !clip_mask_allows_node(document, clip, &track.node)
            {
                continue;
            }
            times.extend(track.translation.iter().map(|key| key.time_s));
            times.extend(track.rotation.iter().map(|key| key.time_s));
            times.extend(track.scale.iter().map(|key| key.time_s));
        }
        if times.is_empty() {
            continue;
        }
        times.sort_by(f64::total_cmp);
        times.dedup_by(|a, b| a == b);
        references.push((index, times));
    }
    references
}

/// Move one node under `parent` while keeping its sampled world poses.
///
/// Every reference frame is solved against the unedited document first. Only
/// when all frames are representable is the clone mutated, so a failure cannot
/// leave a half-compensated hierarchy behind.
fn reparent_node(
    document: &mut AnimDocument,
    node_id: &NodeId,
    parent: Option<NodeId>,
) -> Result<(), CommandError> {
    let node_index = document
        .skeleton
        .nodes
        .iter()
        .position(|entry| &entry.id == node_id)
        .ok_or_else(|| CommandError::unknown_id("node", node_id.as_str()))?;
    if parent.as_ref() == Some(node_id) {
        return Err(CommandError::invalid_argument(format!(
            "node {node_id:?} cannot parent itself"
        )));
    }
    let parent_index = match &parent {
        Some(parent_id) => Some(
            document
                .skeleton
                .nodes
                .iter()
                .position(|entry| &entry.id == parent_id)
                .ok_or_else(|| CommandError::unknown_id("node", parent_id.as_str()))?,
        ),
        None => None,
    };
    if let Some(parent_index) = parent_index {
        let mut cursor = Some(parent_index);
        while let Some(index) = cursor {
            if index == node_index {
                return Err(CommandError::invalid_argument(format!(
                    "moving {node_id:?} under {parent:?} would create a hierarchy cycle"
                )));
            }
            let ancestor = document.skeleton.nodes[index].parent.clone();
            cursor = ancestor.and_then(|id| {
                document
                    .skeleton
                    .nodes
                    .iter()
                    .position(|entry| entry.id == id)
            });
        }
    }
    if document.skeleton.nodes[node_index].parent == parent {
        return Ok(());
    }
    let node = document.skeleton.nodes[node_index].clone();

    let base_nodes = sample_skeleton(document, None, 0.0).map_err(reparent_sample_error)?;
    let local = compensated_local(&base_nodes, node_id, parent.as_ref(), &node, "base pose")?;
    let rest_nodes = rest_skeleton(document);
    let rest = compensated_local(&rest_nodes, node_id, parent.as_ref(), &node, "bind pose")?;

    let reference_nodes = reparent_reference_nodes(document, node_index, parent_index);
    let clip_references = clip_reference_times(document, &reference_nodes);

    let mut clip_locals: Vec<(usize, Vec<(f64, Transform2d)>)> = Vec::new();
    for (index, times) in &clip_references {
        let clip_id = document.clips[*index].id.clone();
        let mut frames = Vec::with_capacity(times.len());
        for &time_s in times {
            let nodes =
                sample_skeleton(document, Some(&clip_id), time_s).map_err(reparent_sample_error)?;
            let frame = format!("clip {clip_id:?} at {time_s}");
            let solved = compensated_local(&nodes, node_id, parent.as_ref(), &node, &frame)?;
            frames.push((time_s, solved));
        }
        clip_locals.push((*index, frames));
    }

    let entry = &mut document.skeleton.nodes[node_index];
    entry.parent = parent;
    entry.local = local;
    entry.rest = rest;

    for (clip_index, frames) in clip_locals {
        let clip_id = document.clips[clip_index].id.clone();
        let allows = clip_mask_allows_node(document, &document.clips[clip_index], node_id);
        for (time_s, transform) in frames {
            if !allows {
                // A key on a masked-excluded joint is ignored by the
                // sampler. An equal authored local needs no key, but any
                // required compensation would otherwise drift silently, so
                // refuse the whole edit instead of committing an inert key.
                if transform_close(transform, local) {
                    continue;
                }
                return Err(CommandError::invalid_argument(format!(
                    "keeping the world of {node_id:?} needs a key at {time_s}s in clip \
                     {clip_id:?}, but the clip mask excludes the joint"
                )));
            }
            let track = find_or_create_track(&mut document.clips[clip_index], node_id);
            let interpolation = track
                .translation
                .iter()
                .find(|key| key.time_s == time_s)
                .map(|key| key.interpolation)
                .unwrap_or_default();
            upsert_vec2_key(
                &mut track.translation,
                Vec2Key {
                    time_s,
                    value: transform.translation,
                    interpolation,
                },
            );
            let interpolation = track
                .rotation
                .iter()
                .find(|key| key.time_s == time_s)
                .map(|key| key.interpolation)
                .unwrap_or_default();
            upsert_scalar_key(
                &mut track.rotation,
                ScalarKey {
                    time_s,
                    value: transform.rotation_rad,
                    interpolation,
                },
            );
            let interpolation = track
                .scale
                .iter()
                .find(|key| key.time_s == time_s)
                .map(|key| key.interpolation)
                .unwrap_or_default();
            upsert_vec2_key(
                &mut track.scale,
                Vec2Key {
                    time_s,
                    value: transform.scale,
                    interpolation,
                },
            );
        }
    }
    Ok(())
}

/// Solve the moved node's new local at one frame and prove the composition
/// reproduces the recorded world before accepting it.
fn compensated_local(
    nodes: &[NodeSample],
    node_id: &NodeId,
    parent: Option<&NodeId>,
    node: &avengine_animator_schema::Node,
    frame: &str,
) -> Result<Transform2d, CommandError> {
    let world = nodes
        .iter()
        .find(|sample| &sample.id == node_id)
        .map(|sample| sample.world)
        .ok_or_else(|| CommandError::unknown_id("node", node_id.as_str()))?;
    let parent_world = parent
        .map(|id| {
            nodes
                .iter()
                .find(|sample| &sample.id == id)
                .map(|sample| sample.world)
                .ok_or_else(|| CommandError::unknown_id("node", id.as_str()))
        })
        .transpose()?;
    let local = reparent_local(world, parent_world, node).ok_or_else(|| {
        CommandError::invalid_argument(format!(
            "reparenting {node_id:?} needs an unrepresentable local transform at the {frame}: \
             the new parent frame is singular or the required local would contain shear"
        ))
    })?;
    let composed = compose_world(parent_world, node, local);
    if !affine_close(composed, world) {
        return Err(CommandError::invalid_argument(format!(
            "reparenting {node_id:?} cannot reproduce its world at the {frame} within \
             tolerance"
        )));
    }
    Ok(local)
}

fn affine_close(actual: Affine2, expected: Affine2) -> bool {
    let tolerance = avengine_animator_runtime::AFFINE_TRS_TOLERANCE;
    let close = |a: f64, b: f64| (a - b).abs() <= tolerance * (1.0 + a.abs().max(b.abs()));
    close(actual.m11, expected.m11)
        && close(actual.m12, expected.m12)
        && close(actual.m21, expected.m21)
        && close(actual.m22, expected.m22)
        && close(actual.tx, expected.tx)
        && close(actual.ty, expected.ty)
}

/// Compare two authored transforms channel by channel within the runtime's
/// tolerance for a re-solved local.
fn transform_close(actual: Transform2d, expected: Transform2d) -> bool {
    let tolerance = avengine_animator_runtime::AFFINE_TRS_TOLERANCE;
    let close = |a: f64, b: f64| (a - b).abs() <= tolerance * (1.0 + a.abs().max(b.abs()));
    close(actual.translation.x, expected.translation.x)
        && close(actual.translation.y, expected.translation.y)
        && close(actual.rotation_rad, expected.rotation_rad)
        && close(actual.scale.x, expected.scale.x)
        && close(actual.scale.y, expected.scale.y)
        && close(actual.shear.x, expected.shear.x)
        && close(actual.shear.y, expected.shear.y)
}

fn reparent_sample_error(error: SampleError) -> CommandError {
    match &error {
        SampleError::UnknownClip { clip } => CommandError::unknown_id("clip", clip.as_str()),
        _ => CommandError::invalid_argument(error.to_string()),
    }
}

/// Map a contact or support point edit failure onto the command error contract.
fn point_edit_command_error(error: PointEditError) -> CommandError {
    match &error {
        PointEditError::UnknownNode(node) => CommandError::unknown_id("node", node.as_str()),
        PointEditError::InvalidId(_) | PointEditError::NonFiniteLocal(_) => {
            CommandError::invalid_argument(error.to_string())
        }
    }
}

/// Map a mesh vertex edit failure onto the command error contract.
fn mesh_vertex_command_error(error: MeshVertexEditError) -> CommandError {
    match &error {
        MeshVertexEditError::UnknownSlot { slot } => {
            CommandError::unknown_id("slot", slot.as_str())
        }
        MeshVertexEditError::UnknownAttachment { attachment, .. } => {
            CommandError::unknown_id("attachment", attachment.as_str())
        }
        _ => CommandError::invalid_argument(error.to_string()),
    }
}

/// Map a mesh diagonal flip failure onto the command error contract.
fn mesh_diagonal_command_error(error: MeshDiagonalEditError) -> CommandError {
    match &error {
        MeshDiagonalEditError::UnknownSlot { slot } => {
            CommandError::unknown_id("slot", slot.as_str())
        }
        MeshDiagonalEditError::UnknownAttachment { attachment, .. } => {
            CommandError::unknown_id("attachment", attachment.as_str())
        }
        _ => CommandError::invalid_argument(error.to_string()),
    }
}

/// Map an image-to-mesh conversion failure onto the command error contract.
fn image_mesh_command_error(error: ImageMeshError) -> CommandError {
    match &error {
        ImageMeshError::UnknownSlot { slot } => CommandError::unknown_id("slot", slot.as_str()),
        ImageMeshError::UnknownAttachment { attachment, .. } => {
            CommandError::unknown_id("attachment", attachment.as_str())
        }
        _ => CommandError::invalid_argument(error.to_string()),
    }
}

/// Whether a command introduces content that only schema v2 may carry.
///
/// `replace_document` is excluded on purpose: a replacement document declares
/// its own version, so a v1 replacement carrying v2 content must fail
/// validation instead of being silently upgraded.
fn command_required_schema_version(command: &Command) -> u32 {
    match command {
        Command::AddConstraint { kind, .. }
        | Command::UpdateConstraint {
            kind: Some(kind), ..
        } => constraint_kind_required_version(kind),
        Command::SetInfluenceKey { .. } => SCHEMA_VERSION_V2,
        // Baking writes per-clip influence tracks. A v1 document cannot carry
        // them, so the bake upgrades the document in the same revision.
        Command::BakeModifiers { .. } => SCHEMA_VERSION_V2,
        // Both switch directions write per-clip influence keys, and a
        // `two_bone_ik` entry already requires schema v2.
        Command::SwitchTwoBoneIkToFk { .. } | Command::SwitchTwoBoneFkToIk { .. } => {
            SCHEMA_VERSION_V2
        }
        // The mesh attachment kind requires schema v2.
        Command::ConvertImageAttachmentToMesh { .. } => SCHEMA_VERSION_V2,
        // Mesh deformation tracks are a v2 clip extension.
        Command::SetMeshDeformKey { .. }
        | Command::MoveMeshDeformKey { .. }
        | Command::RemoveMeshDeformKey { .. } => SCHEMA_VERSION_V2,
        // Corrective shapes live on a v2 mesh attachment, so a document that
        // can carry one is already at v2; declaring it here keeps a future v2
        // upgrade rule in one place.
        Command::SetMeshCorrectiveShape { .. } | Command::RemoveMeshCorrectiveShape { .. } => {
            SCHEMA_VERSION_V2
        }
        // A linked mesh attachment is the only v3 construct, and detaching one
        // keeps the document at the version that already carries the link.
        Command::CreateLinkedMeshAttachment { .. } | Command::DetachLinkedMeshAttachment { .. } => {
            SCHEMA_VERSION_V3
        }
        // A slot range clipping mask is the only v4 construct. Removing one
        // upgrades nothing: the document keeps the version it already carries.
        Command::SetSlotRangeMask { .. } => SCHEMA_VERSION_V4,
        // Animated mask keys are the v9 extension of a v4 slot range mask.
        // Removing one upgrades nothing: the document keeps its version.
        Command::SetMaskKey { .. } => SCHEMA_VERSION_V9,
        // Per-slot RGBA tint and color keys are a v6 clip/slot extension.
        // Per-slot RGBA tint, including the optional dark end, its color keys
        // and the locks that protect those keys, are a v7 slot/clip extension.
        // Reset only removes state, so it upgrades nothing.
        Command::SetSlotTint { .. }
        | Command::SetSlotDarkTint { .. }
        | Command::SetSlotColorKey { .. }
        | Command::SetLockedColorKeys { .. } => SCHEMA_VERSION_V7,
        // A keyed path start, spacing or sparse deformation is a v8 clip
        // extension. Removing one upgrades nothing: the document keeps the
        // version it already carries.
        Command::SetPathKey { .. } | Command::SetPathDeformKey { .. } => SCHEMA_VERSION_V8,
        Command::Batch { commands } => commands
            .iter()
            .map(command_required_schema_version)
            .max()
            .unwrap_or(SCHEMA_VERSION),
        _ => SCHEMA_VERSION,
    }
}

/// Insert a linked mesh attachment into one skin of the source's slot.
fn create_linked_mesh_attachment(
    document: &mut AnimDocument,
    source: &AttachmentId,
    skin: &SkinId,
    id: &AttachmentId,
    name: String,
    asset: AssetId,
    region: Option<[u16; 4]>,
    pivot: Option<Pivot>,
) -> Result<(), CommandError> {
    let (slot, source_pivot, source_is_mesh) = document
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot_skin| {
            slot_skin
                .attachments
                .iter()
                .map(move |attachment| (slot_skin.slot.clone(), attachment))
        })
        .find(|(_, attachment)| &attachment.id == source)
        .map(|(slot, attachment)| {
            (
                slot,
                attachment.pivot,
                matches!(attachment.kind, AttachmentKind::Mesh { .. }),
            )
        })
        .ok_or_else(|| CommandError::unknown_id("mesh attachment", source.as_str()))?;
    if !source_is_mesh {
        return Err(CommandError::invalid_argument(format!(
            "linked mesh source {} must be a concrete mesh attachment",
            source.as_str()
        )));
    }
    if document
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot_skin| slot_skin.attachments.iter())
        .any(|attachment| &attachment.id == id)
    {
        return Err(CommandError::invalid_argument(format!(
            "attachment {} already exists",
            id.as_str()
        )));
    }
    let skin_index = document
        .skins
        .iter()
        .position(|entry| &entry.id == skin)
        .ok_or_else(|| CommandError::unknown_id("skin", skin.as_str()))?;
    let slot_skin_index = match document.skins[skin_index]
        .slots
        .iter()
        .position(|slot_skin| slot_skin.slot == slot)
    {
        Some(index) => index,
        None => {
            document.skins[skin_index].slots.push(SlotSkin {
                slot: slot.clone(),
                attachments: Vec::new(),
            });
            document.skins[skin_index].slots.len() - 1
        }
    };
    document.skins[skin_index].slots[slot_skin_index]
        .attachments
        .push(Attachment {
            id: id.clone(),
            name,
            pivot: pivot.unwrap_or(source_pivot),
            kind: AttachmentKind::LinkedMesh {
                source: source.clone(),
                asset,
                region,
            },
        });
    Ok(())
}

/// Replace one linked mesh with a concrete mesh copying its source geometry.
fn detach_linked_mesh_attachment(
    document: &mut AnimDocument,
    slot: &SlotId,
    attachment: &AttachmentId,
) -> Result<(), CommandError> {
    if !document.slots.iter().any(|entry| &entry.id == slot) {
        return Err(CommandError::unknown_id("slot", slot.as_str()));
    }
    let source = find_slot_attachment(document, slot, attachment)
        .ok_or_else(|| CommandError::unknown_id("attachment", attachment.as_str()))
        .and_then(|found| match &found.kind {
            AttachmentKind::LinkedMesh { source, .. } => Ok(source.clone()),
            _ => Err(CommandError::invalid_argument(format!(
                "attachment {} is not a linked mesh",
                attachment.as_str()
            ))),
        })?;
    let (vertices, uvs, triangles, bone_influences, bone_weight_locks, corrective_shapes) =
        match &find_slot_attachment(document, slot, &source)
            .ok_or_else(|| CommandError::unknown_id("mesh attachment", source.as_str()))?
            .kind
        {
            AttachmentKind::Mesh {
                vertices,
                uvs,
                triangles,
                bone_influences,
                bone_weight_locks,
                corrective_shapes,
                ..
            } => (
                vertices.clone(),
                uvs.clone(),
                triangles.clone(),
                bone_influences.clone(),
                bone_weight_locks.clone(),
                corrective_shapes.clone(),
            ),
            _ => {
                return Err(CommandError::invalid_argument(format!(
                    "linked mesh source {} must be a concrete mesh attachment",
                    source.as_str()
                )));
            }
        };
    let target = document
        .skins
        .iter_mut()
        .flat_map(|skin| skin.slots.iter_mut())
        .filter(|slot_skin| &slot_skin.slot == slot)
        .flat_map(|slot_skin| slot_skin.attachments.iter_mut())
        .find(|entry| &entry.id == attachment)
        .expect("the attachment was resolved above");
    let AttachmentKind::LinkedMesh { asset, region, .. } = &target.kind else {
        unreachable!("the kind was checked above");
    };
    target.kind = AttachmentKind::Mesh {
        asset: asset.clone(),
        region: *region,
        vertices,
        uvs,
        triangles,
        bone_influences,
        bone_weight_locks,
        corrective_shapes,
    };
    Ok(())
}

/// Borrow the attachment with `id` that an owning skin contributes to `slot`.
pub(crate) fn find_slot_attachment<'a>(
    document: &'a AnimDocument,
    slot: &SlotId,
    id: &AttachmentId,
) -> Option<&'a Attachment> {
    document
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .filter(|slot_skin| &slot_skin.slot == slot)
        .flat_map(|slot_skin| slot_skin.attachments.iter())
        .find(|attachment| &attachment.id == id)
}

/// Schema version a constraint kind needs, `SCHEMA_VERSION` for v1 kinds.
fn constraint_kind_required_version(kind: &ConstraintKind) -> u32 {
    match kind {
        ConstraintKind::ParameterDriver { .. } => SCHEMA_VERSION_V3,
        ConstraintKind::WeightedPath { .. } => SCHEMA_VERSION_V6,
        ConstraintKind::LookAt { .. }
        | ConstraintKind::RotationLimit { .. }
        | ConstraintKind::SpringBone { .. }
        | ConstraintKind::FootLock { .. }
        | ConstraintKind::TwoBoneIk { .. }
        | ConstraintKind::CopyTransform { .. }
        | ConstraintKind::BonePath { .. } => SCHEMA_VERSION_V2,
        ConstraintKind::Ik { .. } | ConstraintKind::Transform { .. } => SCHEMA_VERSION,
    }
}

fn bake_modifiers(
    document: &mut AnimDocument,
    clip_id: &ClipId,
    fps: u32,
) -> Result<(), CommandError> {
    if !(MIN_BAKE_FPS..=MAX_BAKE_FPS).contains(&fps) {
        return Err(CommandError::invalid_argument(format!(
            "bake fps must be an integer within {MIN_BAKE_FPS}..={MAX_BAKE_FPS}"
        )));
    }
    let clip_index = document
        .clips
        .iter()
        .position(|clip| &clip.id == clip_id)
        .ok_or_else(|| CommandError::unknown_id("clip", clip_id.as_str()))?;
    if document.constraints.is_empty() {
        return Err(CommandError::invalid_argument(
            "bake_modifiers requires at least one modifier-stack entry",
        ));
    }
    let node_count = document.skeleton.nodes.len();
    let times = bake_times(document.clips[clip_index].duration_s, fps)?;
    // Budget the solved samples (and therefore the three keys per sample)
    // before any allocation or sampling work.
    times
        .len()
        .checked_mul(node_count)
        .filter(|samples| *samples <= MAX_BAKE_NODE_SAMPLES)
        .ok_or_else(|| {
            CommandError::invalid_argument(format!(
                "bake would solve {} frames x {node_count} nodes, above the {MAX_BAKE_NODE_SAMPLES} sample budget",
                times.len()
            ))
        })?;

    let skin = document.default_skin.clone();
    let mut solved: Vec<(f64, Vec<Transform2d>)> = Vec::with_capacity(times.len());
    for time_s in &times {
        let request = SampleRequest {
            clip: Some(clip_id.clone()),
            pose: None,
            skin: skin.clone(),
            time_s: *time_s,
        };
        let sample =
            avengine_animator_runtime::sample(document, &request).map_err(bake_sample_error)?;
        if sample.nodes.len() != node_count {
            return Err(CommandError::invalid_argument(
                "sampled node count does not match the document skeleton",
            ));
        }
        solved.push((
            *time_s,
            sample.nodes.into_iter().map(|node| node.local).collect(),
        ));
    }

    let tracks = bake_transform_tracks(document, &solved);
    let influence_tracks = bake_zero_influence_tracks(document);
    let clip: &mut Clip = &mut document.clips[clip_index];
    clip.transform_tracks = tracks;
    clip.mask = None;
    clip.influence_tracks = influence_tracks;
    Ok(())
}

/// Sample times of one bake in ascending order.
///
/// Frame `i` is `i / fps`. The final entry is the exact `duration_s` endpoint
/// so a non-looping clip reaches its last pose and a looping clip repeats its
/// frame-0 pose at the seam. Frame counts are budgeted before any allocation.
fn bake_times(duration_s: f64, fps: u32) -> Result<Vec<f64>, CommandError> {
    if !duration_s.is_finite() || duration_s <= 0.0 {
        return Err(CommandError::invalid_argument(
            "bake clip duration_s must be finite and greater than zero",
        ));
    }
    let span = duration_s * f64::from(fps);
    if !span.is_finite() {
        return Err(CommandError::invalid_argument(
            "bake frame count is not finite",
        ));
    }
    let intervals = span.ceil();
    if intervals > MAX_BAKE_FRAMES as f64 {
        return Err(CommandError::invalid_argument(format!(
            "bake would need {intervals} frames, above the {MAX_BAKE_FRAMES} frame budget"
        )));
    }
    let intervals = intervals as usize;
    let mut times: Vec<f64> = Vec::with_capacity(intervals + 1);
    for index in 0..=intervals {
        let time_s = (index as f64 / f64::from(fps)).min(duration_s);
        if times.last().is_none_or(|last| time_s > *last) {
            times.push(time_s);
        }
    }
    if let Some(last) = times.last_mut() {
        if *last < duration_s {
            *last = duration_s;
        }
    }
    Ok(times)
}

/// One ordinary local-transform track per skeleton node, keyed at every solved
/// time. Rotation uses `linear` like the other channels, so the baked clip is an
/// exact reproduction at the sample times and a plain interpolation between
/// them.
fn bake_transform_tracks(
    document: &AnimDocument,
    solved: &[(f64, Vec<Transform2d>)],
) -> Vec<NodeTransformTrack> {
    let mut tracks = Vec::with_capacity(document.skeleton.nodes.len());
    for (node_index, node) in document.skeleton.nodes.iter().enumerate() {
        let mut track = NodeTransformTrack {
            node: node.id.clone(),
            translation: Vec::with_capacity(solved.len()),
            rotation: Vec::with_capacity(solved.len()),
            scale: Vec::with_capacity(solved.len()),
            shear: Vec::new(),
        };
        let base_shear = node.local.shear;
        let keyed_shear = solved
            .iter()
            .any(|(_, locals)| locals[node_index].shear != base_shear);
        if keyed_shear {
            track.shear.reserve(solved.len());
        }
        for (time_s, locals) in solved {
            let local = locals[node_index];
            track.translation.push(Vec2Key {
                time_s: *time_s,
                value: local.translation,
                interpolation: Interpolation::Linear,
            });
            track.rotation.push(ScalarKey {
                time_s: *time_s,
                value: local.rotation_rad,
                interpolation: Interpolation::Linear,
            });
            track.scale.push(Vec2Key {
                time_s: *time_s,
                value: local.scale,
                interpolation: Interpolation::Linear,
            });
            if keyed_shear {
                track.shear.push(Vec2Key {
                    time_s: *time_s,
                    value: local.shear,
                    interpolation: Interpolation::Linear,
                });
            }
        }
        tracks.push(track);
    }
    tracks
}

/// Constant `0` influence for every stack entry on the baked clip only.
///
/// The solved pose is already baked into local keys, so a keyed `0` replaces
/// each constraint's constant `blend` for this clip (the runtime skips a `0`
/// influence exactly) without touching any other clip's influence tracks.
fn bake_zero_influence_tracks(document: &AnimDocument) -> Vec<InfluenceTrack> {
    document
        .constraints
        .iter()
        .map(|constraint| InfluenceTrack {
            constraint: constraint.id.clone(),
            keys: vec![ScalarKey {
                time_s: 0.0,
                value: 0.0,
                interpolation: Interpolation::Linear,
            }],
        })
        .collect()
}

fn bake_sample_error(error: SampleError) -> CommandError {
    CommandError::invalid_argument(format!("bake sampling failed: {error}"))
}

/// Resolved two-bone chain and its stack entry index.
struct TwoBoneSwitch {
    constraint_index: usize,
    root: NodeId,
    mid: NodeId,
    tip: NodeId,
    target: NodeId,
}

fn two_bone_switch(
    document: &AnimDocument,
    constraint: &ConstraintId,
) -> Result<TwoBoneSwitch, CommandError> {
    let constraint_index = document
        .constraints
        .iter()
        .position(|entry| &entry.id == constraint)
        .ok_or_else(|| CommandError::unknown_id("constraint", constraint.as_str()))?;
    let ConstraintKind::TwoBoneIk {
        root,
        mid,
        tip,
        target,
        ..
    } = &document.constraints[constraint_index].kind
    else {
        return Err(CommandError::invalid_argument(format!(
            "constraint {:?} is not a two_bone_ik entry",
            constraint.as_str()
        )));
    };
    Ok(TwoBoneSwitch {
        constraint_index,
        root: root.clone(),
        mid: mid.clone(),
        tip: tip.clone(),
        target: target.clone(),
    })
}

/// Validate the switch time against one clip and return that clip's index.
///
/// The range is the set of `time_s` values sampling resolves to themselves: a
/// looping clip excludes its duration (that time wraps to frame zero) and a
/// non-looping clip includes its exact end.
fn switch_clip_index(
    document: &AnimDocument,
    clip: &ClipId,
    time_s: f64,
) -> Result<usize, CommandError> {
    let index = document
        .clips
        .iter()
        .position(|entry| &entry.id == clip)
        .ok_or_else(|| CommandError::unknown_id("clip", clip.as_str()))?;
    let entry = &document.clips[index];
    if !time_s.is_finite() || time_s < 0.0 {
        return Err(CommandError::invalid_argument(format!(
            "two-bone switch time_s must be finite and non-negative, got {time_s}"
        )));
    }
    let in_range = if entry.looping {
        time_s < entry.duration_s
    } else {
        time_s <= entry.duration_s
    };
    if !in_range {
        return Err(CommandError::invalid_argument(format!(
            "two-bone switch time_s {time_s} is outside clip {:?} (looping: 0.0 <= time_s < {}; non-looping: 0.0 <= time_s <= {})",
            clip.as_str(),
            entry.duration_s,
            entry.duration_s
        )));
    }
    Ok(index)
}

fn switch_sample(
    document: &AnimDocument,
    clip: &ClipId,
    time_s: f64,
) -> Result<Sample, CommandError> {
    let request = SampleRequest {
        clip: Some(clip.clone()),
        pose: None,
        skin: document.default_skin.clone(),
        time_s,
    };
    avengine_animator_runtime::sample(document, &request).map_err(|error| {
        CommandError::invalid_argument(format!("two-bone switch sampling failed: {error}"))
    })
}

/// Reject a switch whose new keys the clip mask would filter out.
fn require_switch_keys_apply(
    document: &AnimDocument,
    clip_index: usize,
    nodes: &[&NodeId],
) -> Result<(), CommandError> {
    let clip = &document.clips[clip_index];
    for node in nodes {
        if !avengine_animator_runtime::clip_mask_allows_node(document, clip, node) {
            return Err(CommandError::invalid_argument(format!(
                "two-bone switch would key node {:?}, but clip {:?} mask {:?} excludes it, so the key would not apply",
                node.as_str(),
                clip.id.as_str(),
                clip.mask.as_ref().map_or("", |mask| mask.as_str())
            )));
        }
    }
    Ok(())
}

fn switch_local(sample: &Sample, node: &NodeId) -> Result<Transform2d, CommandError> {
    sample
        .nodes
        .iter()
        .find(|entry| &entry.id == node)
        .map(|entry| entry.local)
        .ok_or_else(|| CommandError::unknown_id("node", node.as_str()))
}

/// World `root` origin, `mid` origin, `tip` origin and tip bone end.
fn switch_joint_points(
    sample: &Sample,
    document: &AnimDocument,
    chain: &TwoBoneSwitch,
) -> Result<[Vec2; 4], CommandError> {
    let world = |id: &NodeId| -> Result<Affine2, CommandError> {
        sample
            .nodes
            .iter()
            .find(|entry| &entry.id == id)
            .map(|entry| entry.world)
            .ok_or_else(|| CommandError::unknown_id("node", id.as_str()))
    };
    let root = world(&chain.root)?;
    let mid = world(&chain.mid)?;
    let tip = world(&chain.tip)?;
    let length = document
        .skeleton
        .nodes
        .iter()
        .find(|entry| entry.id == chain.tip)
        .and_then(|entry| entry.length)
        .unwrap_or(0.0);
    let origin = |matrix: Affine2| Vec2::new(matrix.tx, matrix.ty);
    Ok([
        origin(root),
        origin(mid),
        origin(tip),
        tip.transform_point(Vec2::new(length, 0.0)),
    ])
}

/// Re-sample the switched frame and reject any joint that moved.
fn verify_two_bone_switch(
    document: &AnimDocument,
    clip: &ClipId,
    time_s: f64,
    chain: &TwoBoneSwitch,
    before: &[Vec2; 4],
) -> Result<(), CommandError> {
    let after_sample = switch_sample(document, clip, time_s)?;
    let after = switch_joint_points(&after_sample, document, chain)?;
    let labels = ["root origin", "mid origin", "tip origin", "tip bone end"];
    let mut worst = 0.0f64;
    let mut worst_label = labels[0];
    for (index, label) in labels.iter().enumerate() {
        let delta = (after[index].x - before[index].x).hypot(after[index].y - before[index].y);
        if !delta.is_finite() {
            return Err(CommandError::invalid_argument(format!(
                "two-bone switch produced a non-finite {label} at time_s {time_s}"
            )));
        }
        if delta > worst {
            worst = delta;
            worst_label = label;
        }
    }
    if worst > TWO_BONE_SWITCH_TOLERANCE {
        return Err(CommandError::invalid_argument(format!(
            "two-bone switch moved the {worst_label} by {worst} rig units at time_s {time_s}, above the {TWO_BONE_SWITCH_TOLERANCE} tolerance; the edit was not committed"
        )));
    }
    Ok(())
}

/// Hold the influence curve on every sample below `time_s`, then step to
/// `value` at `time_s`.
///
/// Only the segment that ends at `time_s` is touched: a stepped segment is
/// already a hold, a flat linear segment becomes stepped without changing any
/// value it produced, and a segment that is still easing into `time_s` is
/// rejected because rewriting its endpoint would change earlier samples.
fn step_constraint_influence(
    clip: &mut Clip,
    constraint: &ConstraintId,
    blend: f64,
    time_s: f64,
    value: f64,
) -> Result<(), CommandError> {
    let value = if value.is_finite() {
        value.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let track = find_or_create_influence_track(clip, constraint);
    let keys = &mut track.keys;
    if keys.is_empty() {
        // The constant `blend` is the whole curve; hold it from zero so the
        // switch is a hard step rather than a ramp.
        if time_s > 0.0 {
            keys.push(ScalarKey {
                time_s: 0.0,
                value: if blend.is_finite() {
                    blend.clamp(0.0, 1.0)
                } else {
                    0.0
                },
                interpolation: Interpolation::Stepped,
            });
        }
        upsert_scalar_key(
            keys,
            ScalarKey {
                time_s,
                value,
                interpolation: Interpolation::Stepped,
            },
        );
        return Ok(());
    }
    let at = keys.iter().position(|key| key.time_s == time_s);
    let previous = keys.iter().rposition(|key| key.time_s < time_s);
    let easing_error = |target: f64| {
        CommandError::invalid_argument(format!(
            "two-bone switch needs a stepped or flat influence segment ending at time_s {time_s}; the entry is still easing toward {target} there. Hold the influence with a stepped key at {time_s} first"
        ))
    };
    let below = match (previous, at) {
        (Some(left), Some(existing)) => {
            let key = &keys[left];
            let flat = key.interpolation == Interpolation::Stepped
                || (key.interpolation == Interpolation::Linear
                    && key.value == keys[existing].value);
            if !flat {
                return Err(easing_error(keys[existing].value));
            }
            key.value
        }
        (Some(left), None) => match keys.iter().position(|key| key.time_s > time_s) {
            Some(next) => {
                let key = &keys[left];
                let flat = key.interpolation == Interpolation::Stepped
                    || (key.interpolation == Interpolation::Linear
                        && key.value == keys[next].value);
                if !flat {
                    return Err(easing_error(keys[next].value));
                }
                key.value
            }
            // Past the last key the curve already holds its last value.
            None => keys[left].value,
        },
        // A first key at or after `time_s` is held backwards to zero.
        (None, Some(existing)) => keys[existing].value,
        (None, None) => keys[0].value,
    };
    if let Some(left) = previous {
        keys[left].interpolation = Interpolation::Stepped;
    } else if time_s > 0.0 {
        keys.push(ScalarKey {
            time_s: 0.0,
            value: below,
            interpolation: Interpolation::Stepped,
        });
        keys.sort_by(|a, b| a.time_s.total_cmp(&b.time_s));
    }
    upsert_scalar_key(
        keys,
        ScalarKey {
            time_s,
            value,
            interpolation: Interpolation::Stepped,
        },
    );
    Ok(())
}

fn switch_two_bone_ik_to_fk(
    document: &mut AnimDocument,
    clip_id: &ClipId,
    constraint_id: &ConstraintId,
    time_s: f64,
) -> Result<(), CommandError> {
    let clip_index = switch_clip_index(document, clip_id, time_s)?;
    let chain = two_bone_switch(document, constraint_id)?;
    require_switch_keys_apply(document, clip_index, &[&chain.root, &chain.mid])?;
    let entry = &document.constraints[chain.constraint_index];
    let enabled = entry.enabled;
    let blend = entry.blend;
    if !enabled {
        return Err(CommandError::invalid_argument(format!(
            "two-bone switch constraint {:?} is disabled",
            constraint_id.as_str()
        )));
    }
    let influence = avengine_animator_runtime::constraint_influence_at(
        document,
        Some(clip_id),
        time_s,
        constraint_id,
    )
    .unwrap_or(0.0);
    if influence <= 0.0 {
        return Err(CommandError::invalid_argument(format!(
            "two-bone switch constraint {:?} has no influence at time_s {time_s}, so there is no IK pose to bake",
            constraint_id.as_str()
        )));
    }
    let before_sample = switch_sample(document, clip_id, time_s)?;
    let before_points = switch_joint_points(&before_sample, document, &chain)?;
    let root_local = switch_local(&before_sample, &chain.root)?;
    let mid_local = switch_local(&before_sample, &chain.mid)?;
    {
        let clip = &mut document.clips[clip_index];
        for (node, local) in [(&chain.root, root_local), (&chain.mid, mid_local)] {
            let track = find_or_create_track(clip, node);
            upsert_vec2_key(
                &mut track.translation,
                Vec2Key {
                    time_s,
                    value: local.translation,
                    interpolation: Interpolation::Linear,
                },
            );
            upsert_scalar_key(
                &mut track.rotation,
                ScalarKey {
                    time_s,
                    value: local.rotation_rad,
                    interpolation: Interpolation::Linear,
                },
            );
            upsert_vec2_key(
                &mut track.scale,
                Vec2Key {
                    time_s,
                    value: local.scale,
                    interpolation: Interpolation::Linear,
                },
            );
        }
    }
    step_constraint_influence(
        &mut document.clips[clip_index],
        constraint_id,
        blend,
        time_s,
        0.0,
    )?;
    verify_two_bone_switch(document, clip_id, time_s, &chain, &before_points)
}

fn switch_two_bone_fk_to_ik(
    document: &mut AnimDocument,
    clip_id: &ClipId,
    constraint_id: &ConstraintId,
    time_s: f64,
) -> Result<(), CommandError> {
    let clip_index = switch_clip_index(document, clip_id, time_s)?;
    let chain = two_bone_switch(document, constraint_id)?;
    require_switch_keys_apply(document, clip_index, &[&chain.target])?;
    let entry = &document.constraints[chain.constraint_index];
    let enabled = entry.enabled;
    let blend = if entry.blend.is_finite() {
        entry.blend.clamp(0.0, 1.0)
    } else {
        0.0
    };
    if !enabled {
        return Err(CommandError::invalid_argument(format!(
            "two-bone switch constraint {:?} is disabled",
            constraint_id.as_str()
        )));
    }
    if blend <= 0.0 {
        return Err(CommandError::invalid_argument(format!(
            "two-bone switch constraint {:?} has blend {blend}; a positive blend is required to keep the FK pose after switching to IK",
            constraint_id.as_str()
        )));
    }
    let influence = avengine_animator_runtime::constraint_influence_at(
        document,
        Some(clip_id),
        time_s,
        constraint_id,
    )
    .unwrap_or(0.0);
    if influence > 0.0 {
        return Err(CommandError::invalid_argument(format!(
            "two-bone switch constraint {:?} already has influence {influence} at time_s {time_s}; it is not in an FK state there",
            constraint_id.as_str()
        )));
    }
    let before_sample = switch_sample(document, clip_id, time_s)?;
    let before_points = switch_joint_points(&before_sample, document, &chain)?;
    let target_point = before_points[3];
    let target_parent_world = {
        let target = document
            .skeleton
            .nodes
            .iter()
            .find(|entry| entry.id == chain.target)
            .ok_or_else(|| CommandError::unknown_id("node", chain.target.as_str()))?;
        match &target.parent {
            Some(parent) => before_sample
                .nodes
                .iter()
                .find(|entry| &entry.id == parent)
                .map(|entry| entry.world)
                .ok_or_else(|| CommandError::unknown_id("node", parent.as_str()))?,
            None => Affine2::IDENTITY,
        }
    };
    let parent_inverse = target_parent_world.try_inverse().ok_or_else(|| {
        CommandError::invalid_argument(format!(
            "two-bone switch target {:?} has a singular parent world at time_s {time_s}",
            chain.target.as_str()
        ))
    })?;
    let local = parent_inverse.transform_point(target_point);
    if !local.x.is_finite() || !local.y.is_finite() {
        return Err(CommandError::invalid_argument(format!(
            "two-bone switch target {:?} resolves to a non-finite local translation at time_s {time_s}",
            chain.target.as_str()
        )));
    }
    if let Some(track) = document.clips[clip_index]
        .transform_tracks
        .iter()
        .find(|track| track.node == chain.target)
    {
        if let Some(key) = track.translation.iter().find(|key| key.time_s == time_s) {
            let existing_world = target_parent_world.transform_point(key.value);
            let delta =
                (existing_world.x - target_point.x).hypot(existing_world.y - target_point.y);
            if delta > TWO_BONE_SWITCH_TOLERANCE {
                return Err(CommandError::invalid_argument(format!(
                    "two-bone switch would overwrite the target {:?} translation key at time_s {time_s}: it maps to {existing_world:?} but the FK tip end is {target_point:?}. Move or remove that key first",
                    chain.target.as_str()
                )));
            }
        }
    }
    {
        let clip = &mut document.clips[clip_index];
        let track = find_or_create_track(clip, &chain.target);
        upsert_vec2_key(
            &mut track.translation,
            Vec2Key {
                time_s,
                value: local,
                interpolation: Interpolation::Linear,
            },
        );
    }
    step_constraint_influence(
        &mut document.clips[clip_index],
        constraint_id,
        blend,
        time_s,
        blend,
    )?;
    verify_two_bone_switch(document, clip_id, time_s, &chain, &before_points)
}

fn check_annotation_target(
    document: &AnimDocument,
    target: &ObjectRef,
) -> Result<(), CommandError> {
    if target.resolves_in(document) {
        Ok(())
    } else {
        Err(CommandError::unknown_id(
            target.kind().as_str(),
            target.id(),
        ))
    }
}

fn check_constraint_exists(
    document: &AnimDocument,
    constraint: &ConstraintId,
) -> Result<(), CommandError> {
    if document
        .constraints
        .iter()
        .any(|entry| &entry.id == constraint)
    {
        Ok(())
    } else {
        Err(CommandError::unknown_id("constraint", constraint.as_str()))
    }
}

/// Require `constraint` to exist and to place a chain along a path.
///
/// Only `bone_path` and `weighted_path` own a `start` and a `spacing`, so a
/// keyed path track for any other kind would be unreachable state the sampler
/// never reads. The error names the wrong kind so a caller can fix its intent.
fn check_path_constraint(
    document: &AnimDocument,
    constraint: &ConstraintId,
) -> Result<(), CommandError> {
    let entry = document
        .constraints
        .iter()
        .find(|entry| &entry.id == constraint)
        .ok_or_else(|| CommandError::unknown_id("constraint", constraint.as_str()))?;
    if matches!(
        entry.kind,
        ConstraintKind::BonePath { .. } | ConstraintKind::WeightedPath { .. }
    ) {
        Ok(())
    } else {
        Err(CommandError::invalid_argument(
            "path keys require a bone_path or weighted_path constraint",
        ))
    }
}

fn find_constraint_index(
    document: &AnimDocument,
    constraint: &ConstraintId,
) -> Result<usize, CommandError> {
    document
        .constraints
        .iter()
        .position(|entry| &entry.id == constraint)
        .ok_or_else(|| CommandError::unknown_id("constraint", constraint.as_str()))
}

fn find_constraint_mut<'a>(
    document: &'a mut AnimDocument,
    constraint: &ConstraintId,
) -> Result<&'a mut Constraint, CommandError> {
    document
        .constraints
        .iter_mut()
        .find(|entry| &entry.id == constraint)
        .ok_or_else(|| CommandError::unknown_id("constraint", constraint.as_str()))
}

fn find_or_create_influence_track<'a>(
    clip: &'a mut Clip,
    constraint: &ConstraintId,
) -> &'a mut InfluenceTrack {
    if let Some(index) = clip
        .influence_tracks
        .iter()
        .position(|track| &track.constraint == constraint)
    {
        return &mut clip.influence_tracks[index];
    }
    clip.influence_tracks.push(InfluenceTrack {
        constraint: constraint.clone(),
        keys: Vec::new(),
    });
    clip.influence_tracks
        .last_mut()
        .expect("influence track was just pushed")
}

/// Find or create the tint track of one slot and layer inside a clip.
///
/// A clip holds at most one track per slot and layer, so the light and dark
/// ends are addressed independently and writing one never disturbs the other.
fn find_or_create_color_track<'a>(
    clip: &'a mut Clip,
    slot: &SlotId,
    layer: SlotTintLayer,
) -> &'a mut SlotColorTrack {
    if let Some(index) = clip
        .color_tracks
        .iter()
        .position(|track| &track.slot == slot && track.layer == layer)
    {
        return &mut clip.color_tracks[index];
    }
    clip.color_tracks.push(SlotColorTrack {
        slot: slot.clone(),
        layer,
        keys: Vec::new(),
    });
    clip.color_tracks
        .last_mut()
        .expect("color track was just pushed")
}

/// Check one authored slot tint end: every channel finite and within `0..=1`.
fn check_slot_tint_channels(color: SlotColor) -> Result<(), CommandError> {
    if !color.is_finite() {
        return Err(CommandError::invalid_argument(
            "tint channels must be finite",
        ));
    }
    if !color.is_unit_range() {
        return Err(CommandError::invalid_argument(
            "tint channels must be within 0..=1",
        ));
    }
    Ok(())
}

fn find_or_create_path_track<'a>(
    clip: &'a mut Clip,
    constraint: &ConstraintId,
) -> &'a mut PathTrack {
    if let Some(index) = clip
        .path_tracks
        .iter()
        .position(|track| &track.constraint == constraint)
    {
        return &mut clip.path_tracks[index];
    }
    clip.path_tracks.push(PathTrack {
        constraint: constraint.clone(),
        start: Vec::new(),
        spacing: Vec::new(),
        deform: None,
    });
    clip.path_tracks
        .last_mut()
        .expect("path track was just pushed")
}

/// Rest points and wrap flag of one path constraint.
///
/// [`check_path_constraint`] runs first, so a non-path constraint is refused
/// before this helper is reached and the reported kind is the deformation one.
fn path_topology_of(
    document: &AnimDocument,
    constraint: &ConstraintId,
) -> Result<(Vec<Vec2>, bool), CommandError> {
    document
        .constraints
        .iter()
        .find(|entry| &entry.id == constraint)
        .and_then(|entry| entry.kind.path_topology())
        .ok_or_else(|| {
            CommandError::invalid_argument(
                "path deformation requires a bone_path or weighted_path constraint",
            )
        })
}

/// Canonicalise one key's sparse offsets.
///
/// The order of the entries carries no meaning, so they are sorted by `point`
/// instead of rejected as unsorted, and a repeated index is refused because the
/// schema stores one sparse entry per point and silently keeping the last one
/// would hide a caller mistake.
fn canonical_deform_offsets(
    offsets: Vec<PathPointOffset>,
    point_count: usize,
) -> Result<Vec<PathPointOffset>, CommandError> {
    for entry in &offsets {
        if !entry.offset.is_finite() {
            return Err(CommandError::invalid_argument(
                "path deformation offsets must be finite",
            ));
        }
        if usize::from(entry.point) >= point_count {
            return Err(CommandError::invalid_argument(format!(
                "path deformation point {} is outside the path's {point_count} points",
                entry.point
            )));
        }
    }
    let mut offsets = offsets;
    offsets.sort_by_key(|entry| entry.point);
    if offsets.windows(2).any(|pair| pair[0].point == pair[1].point) {
        return Err(CommandError::invalid_argument(
            "path deformation point indices must be unique",
        ));
    }
    Ok(offsets)
}

/// Require a track's captured topology to match the live path.
///
/// The schema rejects a deformation authored against a different curve, so the
/// command refuses instead of rebinding: a re-authored path must drop its
/// deformation keys first rather than inherit stale sparse indices.
fn check_deform_topology(
    binding: &PathTopologyBinding,
    points: &[Vec2],
    closed: bool,
) -> Result<(), CommandError> {
    if binding.closed != closed || binding.points != points {
        return Err(CommandError::invalid_argument(
            "the path changed since its deformation track was authored; remove its keys before re-authoring",
        ));
    }
    Ok(())
}

fn upsert_path_deform_key(keys: &mut Vec<PathDeformKey>, key: PathDeformKey) {
    if let Some(existing) = keys.iter_mut().find(|entry| entry.time_s == key.time_s) {
        *existing = key;
    } else {
        keys.push(key);
        keys.sort_by(|a, b| a.time_s.total_cmp(&b.time_s));
    }
}

fn remove_path_deform_key(keys: &mut Vec<PathDeformKey>, time_s: f64) -> Result<(), CommandError> {
    let index = keys
        .iter()
        .position(|key| key.time_s == time_s)
        .ok_or_else(|| {
            CommandError::unknown_id("path deformation keyframe at time", frame_time(time_s))
        })?;
    keys.remove(index);
    Ok(())
}

fn upsert_color_key(keys: &mut Vec<SlotColorKey>, key: SlotColorKey) {
    if let Some(existing) = keys.iter_mut().find(|entry| entry.time_s == key.time_s) {
        *existing = key;
    } else {
        keys.push(key);
        keys.sort_by(|a, b| a.time_s.total_cmp(&b.time_s));
    }
}

pub(crate) fn check_node_exists(document: &AnimDocument, node: &NodeId) -> Result<(), CommandError> {
    if document
        .skeleton
        .nodes
        .iter()
        .any(|entry| &entry.id == node)
    {
        Ok(())
    } else {
        Err(CommandError::unknown_id("node", node.as_str()))
    }
}

fn check_clip_exists(document: &AnimDocument, clip: &ClipId) -> Result<(), CommandError> {
    if document.clips.iter().any(|entry| &entry.id == clip) {
        Ok(())
    } else {
        Err(CommandError::unknown_id("clip", clip.as_str()))
    }
}

fn find_clip_mask_mut<'a>(
    document: &'a mut AnimDocument,
    mask: &ClipMaskId,
) -> Result<&'a mut SlotRangeMask, CommandError> {
    document
        .slot_range_masks
        .iter_mut()
        .find(|entry| &entry.id == mask)
        .ok_or_else(|| CommandError::unknown_id("clip_mask", mask.as_str()))
}

fn find_or_create_mask_track<'a>(
    mask: &'a mut SlotRangeMask,
    clip: &ClipId,
) -> &'a mut MaskClipTrack {
    if let Some(index) = mask
        .clip_tracks
        .iter()
        .position(|track| &track.clip == clip)
    {
        return &mut mask.clip_tracks[index];
    }
    mask.clip_tracks.push(MaskClipTrack {
        clip: clip.clone(),
        keys: Vec::new(),
    });
    mask.clip_tracks
        .last_mut()
        .expect("the mask track was just pushed")
}

/// Reject offsets that are not either absent or one per polygon vertex.
fn canonical_mask_offsets(
    offsets: Vec<Vec2>,
    polygon_len: usize,
) -> Result<Vec<Vec2>, CommandError> {
    if !offsets.is_empty() && offsets.len() != polygon_len {
        return Err(CommandError::invalid_argument(format!(
            "mask key needs 0 or {polygon_len} offsets to match the mask polygon"
        )));
    }
    for (index, offset) in offsets.iter().enumerate() {
        if !offset.x.is_finite() || !offset.y.is_finite() {
            return Err(CommandError::invalid_argument(format!(
                "mask key offset {index} must be finite"
            )));
        }
    }
    Ok(offsets)
}

fn upsert_mask_key(keys: &mut Vec<MaskClipKey>, key: MaskClipKey) {
    if let Some(existing) = keys.iter_mut().find(|entry| entry.time_s == key.time_s) {
        *existing = key;
    } else {
        keys.push(key);
        keys.sort_by(|a, b| a.time_s.total_cmp(&b.time_s));
    }
}

fn remove_mask_key(keys: &mut Vec<MaskClipKey>, time_s: f64) -> Result<(), CommandError> {
    let index = keys
        .iter()
        .position(|key| key.time_s == time_s)
        .ok_or_else(|| CommandError::unknown_id("mask keyframe at time", frame_time(time_s)))?;
    keys.remove(index);
    Ok(())
}

fn find_clip_mut<'a>(
    document: &'a mut AnimDocument,
    clip: &ClipId,
) -> Result<&'a mut avengine_animator_schema::Clip, CommandError> {
    document
        .clips
        .iter_mut()
        .find(|entry| &entry.id == clip)
        .ok_or_else(|| CommandError::unknown_id("clip", clip.as_str()))
}

fn find_or_create_track<'a>(
    clip: &'a mut avengine_animator_schema::Clip,
    node: &NodeId,
) -> &'a mut NodeTransformTrack {
    if let Some(index) = clip
        .transform_tracks
        .iter()
        .position(|track| &track.node == node)
    {
        return &mut clip.transform_tracks[index];
    }
    clip.transform_tracks.push(NodeTransformTrack {
        node: node.clone(),
        translation: Vec::new(),
        rotation: Vec::new(),
        scale: Vec::new(),
        shear: Vec::new(),
    });
    clip.transform_tracks
        .last_mut()
        .expect("track was just pushed")
}

fn find_track_mut<'a>(
    clip: &'a mut avengine_animator_schema::Clip,
    node: &NodeId,
) -> Result<&'a mut NodeTransformTrack, CommandError> {
    clip.transform_tracks
        .iter_mut()
        .find(|track| &track.node == node)
        .ok_or_else(|| CommandError::unknown_id("transform track for node", node.as_str()))
}

fn upsert_scalar_key(keys: &mut Vec<ScalarKey>, key: ScalarKey) {
    if let Some(existing) = keys.iter_mut().find(|entry| entry.time_s == key.time_s) {
        *existing = key;
    } else {
        keys.push(key);
        keys.sort_by(|a, b| a.time_s.total_cmp(&b.time_s));
    }
}

fn upsert_vec2_key(keys: &mut Vec<Vec2Key>, key: Vec2Key) {
    if let Some(existing) = keys.iter_mut().find(|entry| entry.time_s == key.time_s) {
        *existing = key;
    } else {
        keys.push(key);
        keys.sort_by(|a, b| a.time_s.total_cmp(&b.time_s));
    }
}

pub(crate) fn frame_time(time_s: f64) -> String {
    format!("{time_s:?}")
}

fn move_scalar_key(
    keys: &mut Vec<ScalarKey>,
    from_time_s: f64,
    to_time_s: f64,
) -> Result<(), CommandError> {
    let index = keys
        .iter()
        .position(|key| key.time_s == from_time_s)
        .ok_or_else(|| {
            CommandError::unknown_id("rotation keyframe at time", frame_time(from_time_s))
        })?;
    if from_time_s != to_time_s && keys.iter().any(|key| key.time_s == to_time_s) {
        return Err(CommandError::invalid_argument(format!(
            "rotation keyframe already exists at time {to_time_s}"
        )));
    }
    keys[index].time_s = to_time_s;
    keys.sort_by(|a, b| a.time_s.total_cmp(&b.time_s));
    Ok(())
}

fn move_vec2_key(
    keys: &mut Vec<Vec2Key>,
    from_time_s: f64,
    to_time_s: f64,
) -> Result<(), CommandError> {
    let index = keys
        .iter()
        .position(|key| key.time_s == from_time_s)
        .ok_or_else(|| {
            CommandError::unknown_id("transform keyframe at time", frame_time(from_time_s))
        })?;
    if from_time_s != to_time_s && keys.iter().any(|key| key.time_s == to_time_s) {
        return Err(CommandError::invalid_argument(format!(
            "transform keyframe already exists at time {to_time_s}"
        )));
    }
    keys[index].time_s = to_time_s;
    keys.sort_by(|a, b| a.time_s.total_cmp(&b.time_s));
    Ok(())
}

fn remove_scalar_key(keys: &mut Vec<ScalarKey>, time_s: f64) -> Result<(), CommandError> {
    remove_scalar_key_labeled(keys, time_s, "rotation keyframe at time")
}

fn remove_scalar_key_labeled(
    keys: &mut Vec<ScalarKey>,
    time_s: f64,
    kind: &str,
) -> Result<(), CommandError> {
    let index = keys
        .iter()
        .position(|key| key.time_s == time_s)
        .ok_or_else(|| CommandError::unknown_id(kind, frame_time(time_s)))?;
    keys.remove(index);
    Ok(())
}

fn remove_vec2_key(keys: &mut Vec<Vec2Key>, time_s: f64) -> Result<(), CommandError> {
    let index = keys
        .iter()
        .position(|key| key.time_s == time_s)
        .ok_or_else(|| {
            CommandError::unknown_id("transform keyframe at time", frame_time(time_s))
        })?;
    keys.remove(index);
    Ok(())
}
