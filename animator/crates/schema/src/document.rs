//! Serializable animator document types (schema v1).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::annotation::ObjectAnnotation;
use crate::color::{SlotColor, SlotColorTrack, SlotTintLayer};
use crate::geometry::{Pivot, Transform2d, Units, Vec2};
use crate::id::{
    AssetId, AttachmentId, ClipId, ClipMaskId, ConstraintId, CorrectiveShapeId, EventId, LayerId,
    MaskId, NodeId, PoseId, SkinId, SlotId,
};
use crate::mass::SegmentMass;
use crate::path::{PathMode, PathSpec, PathTrack, WeightedPathSpec, path_mode_is_tangent};
use crate::point::ContactPoint;
use crate::symmetry::SymmetricPair;

/// Current schema version accepted by this crate for existing documents.
///
/// Documents declaring this version may only use the v1 construct set: the
/// `ik` and `transform` constraint kinds and no per-clip influence tracks.
/// Anything a v2 document may carry is rejected here with
/// [`crate::ValidationError::VersionRestricted`].
pub const SCHEMA_VERSION: u32 = 1;

/// Opt-in extension schema version.
///
/// v2 is strictly additive over v1: every v1 document keeps parsing,
/// validating and serializing byte-compatibly, and a v2 document may use the
/// extended constraint kinds and per-clip influence tracks documented in
/// `animator/README.md`.
pub const SCHEMA_VERSION_V2: u32 = 2;

/// Opt-in linked-mesh extension schema version.
///
/// v3 is strictly additive over v1 and v2: every earlier document keeps
/// parsing, validating and serializing byte-compatibly, and only a v3 document
/// may carry a [`AttachmentKind::LinkedMesh`] attachment.
pub const SCHEMA_VERSION_V3: u32 = 3;

/// Opt-in slot range clipping schema version.
///
/// v4 is strictly additive over v1, v2 and v3: every earlier document keeps
/// parsing, validating and serializing byte-compatibly, and only a v4 document
/// may carry a [`SlotRangeMask`].
pub const SCHEMA_VERSION_V4: u32 = 4;

/// Opt-in clip time map schema version.
///
/// v5 is strictly additive over v1 to v4: every earlier document keeps
/// parsing, validating and serializing byte-compatibly, and only a v5
/// document may carry a [`ClipTimeMap`].
pub const SCHEMA_VERSION_V5: u32 = 5;

/// Opt-in weighted path schema version.
///
/// v6 is strictly additive over v1 to v5: every earlier document keeps
/// parsing, validating and serializing byte-compatibly, and only a v6
/// document may carry a [`ConstraintKind::WeightedPath`] constraint.
pub const SCHEMA_VERSION_V6: u32 = 6;

/// Opt-in per-slot RGBA tint schema version.
///
/// v7 is strictly additive over v1 to v6: every earlier document keeps
/// parsing, validating and serializing byte-compatibly, and only a v7
/// document may carry a [`Slot::tint`] multiplier or a
/// [`SlotColorTrack`](crate::SlotColorTrack).
pub const SCHEMA_VERSION_V7: u32 = 7;

/// Opt-in keyed path placement schema version.
///
/// v8 is strictly additive over v1 to v7: every earlier document keeps
/// parsing, validating and serializing byte-compatibly, and only a v8
/// document may carry a [`PathTrack`](crate::PathTrack) that keys the `start`
/// position or the `spacing` of a path constraint.
pub const SCHEMA_VERSION_V8: u32 = 8;

/// Opt-in animated slot mask schema version.
///
/// v9 is strictly additive over v1 to v8: every earlier document keeps
/// parsing, validating and serializing byte-compatibly, and only a v9
/// document may carry a [`SlotRangeMask::clip_tracks`] entry that steps a
/// mask's activation or interpolates its polygon offsets inside one clip.
pub const SCHEMA_VERSION_V9: u32 = 9;

/// Every schema version this crate parses and validates, oldest first.
pub const SUPPORTED_SCHEMA_VERSIONS: [u32; 9] = [
    SCHEMA_VERSION,
    SCHEMA_VERSION_V2,
    SCHEMA_VERSION_V3,
    SCHEMA_VERSION_V4,
    SCHEMA_VERSION_V5,
    SCHEMA_VERSION_V6,
    SCHEMA_VERSION_V7,
    SCHEMA_VERSION_V8,
    SCHEMA_VERSION_V9,
];

/// Smallest accepted `SpringHistory::capacity`.
pub const MIN_SPRING_HISTORY_CAPACITY: u32 = 1;

/// Largest accepted `SpringHistory::capacity`. History is a bounded buffer, so
/// an unbounded persisted sample list is rejected rather than truncated.
pub const MAX_SPRING_HISTORY_CAPACITY: u32 = 256;

/// Largest accepted `AttachmentKind::Mesh` vertex count.
///
/// Mesh triangles reference vertices with `u16` indices, so the vertex array
/// must fit the `u16` index space (`0..=65535`).
pub const MAX_MESH_VERTICES: usize = u16::MAX as usize + 1;

/// Largest accepted absolute error when checking that one mesh vertex's bone
/// influence weights sum to 1.
pub const MESH_BONE_INFLUENCE_SUM_TOLERANCE: f64 = 1e-6;

/// Largest accepted `bone_path` chain length.
///
/// A `bone_path` constraint pins every chain joint to the path, so the chain is
/// bounded to keep one constraint's work and its path sampling finite.
pub const MAX_BONE_PATH_CHAIN: usize = 256;

/// Default `Constraint::blend` used when a document omits the field.
pub const DEFAULT_BLEND: f64 = 1.0;

const fn default_blend() -> f64 {
    DEFAULT_BLEND
}

/// Complete animator document, schema v1.
///
/// Field names are snake_case in both RON and JSON. The document is validated
/// as a whole after deserialization; see [`crate::validate`].
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AnimDocument {
    pub schema_version: u32,
    #[serde(default)]
    pub name: String,
    pub units: Units,
    pub skeleton: Skeleton,
    pub slots: Vec<Slot>,
    pub skins: Vec<Skin>,
    pub default_skin: SkinId,
    #[serde(default)]
    pub constraints: Vec<Constraint>,
    #[serde(default)]
    pub layers: Vec<Layer>,
    #[serde(default)]
    pub masks: Vec<Mask>,
    /// Optional contiguous slot range clipping masks (schema v4 only).
    ///
    /// Omitted when empty, so documents without clipping serialize exactly as
    /// before. Each entry clips the drawables of one inclusive slot range with
    /// one mask polygon; slots outside every range are unaffected.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub slot_range_masks: Vec<SlotRangeMask>,
    #[serde(default)]
    pub clips: Vec<Clip>,
    #[serde(default)]
    pub poses: Vec<Pose>,
    /// Optional map from an image `AssetId` to a canonical, forward-slash,
    /// document-relative PNG/WebP path such as `parts/body.png`, resolved
    /// against the directory of the document that declares it.
    ///
    /// The map is purely declarative: the schema never loads, probes or caches
    /// image bytes, and it adds nothing to [`SCHEMA_VERSION`] or
    /// [`SCHEMA_VERSION_V2`]. Keys follow the identifier grammar; values are
    /// validated by [`crate::validate`] (relative, forward slashes, no dot, empty,
    /// encoded or colon segments, no query/fragment or control characters) and
    /// must end in `.png` or `.webp`. Omitted when empty, so documents without
    /// texture references serialize exactly as before.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub textures: BTreeMap<AssetId, String>,
    /// Optional custom semantic roles and tags per project object.
    ///
    /// Each entry names one object through a typed [`ObjectRef`](crate::ObjectRef)
    /// and carries caller-owned `roles` and `tags` that the schema stores but
    /// never interprets. References are validated against the document, so an
    /// entry can only describe an object that exists; commands that remove an
    /// object drop its entry in the same revision. The list is optional at
    /// every supported schema version, omitted while empty, and its order is
    /// preserved by both encodings, so documents without annotations keep their
    /// exact RON and JSON bytes. See `animator/README.md` ("Object annotations").
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub annotations: Vec<ObjectAnnotation>,
    /// Optional explicit symmetric object pairs.
    ///
    /// Each entry joins two existing objects through typed
    /// [`ObjectRef`](crate::ObjectRef)s that explicitly mirror each other. The
    /// schema stores and validates the declaration but never infers a pair from
    /// a name, role or tag, so no game, character or rig convention enters the
    /// format. An object may appear in at most one pair, a pair may not join an
    /// object to itself, and both ends must resolve in the document; commands
    /// that remove an object drop its pair in the same revision. The list is
    /// optional at every supported schema version, omitted while empty, and
    /// version-neutral, so documents without pairs keep their exact RON and
    /// JSON bytes. See `animator/README.md` ("Symmetric pairs").
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub symmetric_pairs: Vec<SymmetricPair>,
    /// Optional user-defined local contact and support points.
    ///
    /// Each entry names one skeleton node through a stable [`NodeId`] and
    /// carries an offset in rig units in that node's local frame, plus the
    /// authoring intent ([`ContactPointKind`](crate::ContactPointKind)). The
    /// schema stores and validates the reference only; the runtime resolves the
    /// document-space position against the node's sampled world matrix, so a
    /// point follows translation, rotation, scale, mirrored scale, independent
    /// `inherit_rotation` / `inherit_scale` flags and clip animation.
    ///
    /// The list is optional at every supported schema version, omitted while
    /// empty, and ordered exactly as authored, so documents without contact
    /// points keep their exact RON and JSON bytes and legacy rigs keep
    /// validating. See `animator/README.md` ("Contact and support points").
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub contact_points: Vec<ContactPoint>,
    /// Optional per-segment mass assignments (one positive finite mass per
    /// existing skeleton node).
    ///
    /// The list is version-neutral and omitted while empty, so documents
    /// without masses keep their exact RON and JSON bytes. Validation rejects
    /// unknown or duplicate nodes and non-positive or non-finite masses. See
    /// `animator/README.md` ("Segment masses").
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub segment_masses: Vec<SegmentMass>,
    /// Optional authoring locks for skeleton bones.
    ///
    /// Each entry names one existing skeleton node whose authored state - its
    /// `Node` record, its transform track in every clip and its transform entry
    /// in every named pose - is protected from document commands. The list is
    /// version-neutral and omitted while empty, so documents without locks keep
    /// their exact RON and JSON bytes and legacy rigs keep validating. See
    /// `animator/README.md` ("Bone locks").
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub locked_bones: Vec<NodeId>,
    /// Optional authoring locks for individual animation tracks.
    ///
    /// Each entry names one existing clip and skeleton node whose transform
    /// track in that clip - its translation, rotation and scale keys, including
    /// creating or removing the track - is protected from document commands.
    /// A track lock is independent of `locked_bones`, which protects every
    /// track of a bone together with the bone's other authored state. The list
    /// is version-neutral and omitted while empty, so documents without track
    /// locks keep their exact RON and JSON bytes and legacy rigs keep
    /// validating. See `animator/README.md` ("Track locks").
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub locked_tracks: Vec<LockedTrack>,
    /// Optional per-key authoring locks for transform keyframes.
    ///
    /// Each entry names one existing transform key at an exact `time_s` in one
    /// channel (`translation`, `rotation` or `scale`) of one node inside one
    /// clip, and protects that key's value and interpolation from document
    /// commands. Other keys of the same track and channel stay editable. The
    /// list is version-neutral and omitted while empty, so documents without
    /// key locks keep their exact RON and JSON bytes and legacy rigs keep
    /// validating. See `animator/README.md` ("Key locks").
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub locked_keys: Vec<LockedKey>,
    /// Optional per-clip authoring locks for keyframe times.
    ///
    /// Each entry names one existing clip and an inclusive `start_s..=end_s`
    /// range whose authored transform key times are protected from document
    /// commands. A key inside the range cannot be inserted, moved across either
    /// boundary or removed; keys outside every range, value edits at an already
    /// keyed in-range time and every other authored field stay editable. The
    /// list is version-neutral and omitted while empty, so documents without
    /// time range locks keep their exact RON and JSON bytes and legacy rigs keep
    /// validating. See `animator/README.md` ("Time range locks").
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub locked_time_ranges: Vec<LockedTimeRange>,
    /// Optional per-key authoring locks for slot tint keys.
    ///
    /// Each entry names one existing clip, slot, tint layer and exact
    /// `time_s` whose [`SlotColorKey`](crate::SlotColorKey) value and interpolation are protected
    /// from document commands. Other keys of the same track and layer stay
    /// editable, and the light and dark layers of one slot are locked
    /// independently. Only a schema v7 document may carry a slot color track,
    /// so a non-empty list requires v7 while an empty one is omitted and
    /// keeps legacy bytes unchanged. See `animator/README.md` ("Key locks").
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub locked_color_keys: Vec<LockedColorKey>,
    /// Optional authoring locks for individual attachments.
    ///
    /// Each entry names one existing attachment - by its document-wide stable
    /// id - whose whole record is protected from document commands: `name`,
    /// `pivot` and every member of `kind`, including the image `region`, the
    /// displayed `size`, the sampled `asset`, mesh vertices, UVs, triangles and
    /// bone influences. A region, pivot or size edit, a shared asset rename, a
    /// bulk atlas import and a whole `replace_document` are all compared
    /// against this list, so an image-side write has the same narrow protection
    /// as a bone or a track. It is not a clip, asset or slot lock: an unlocked
    /// attachment of the same slot, asset or sheet stays editable.
    ///
    /// The list is version-neutral and omitted while empty, so documents
    /// without attachment locks keep their exact RON and JSON bytes and legacy
    /// rigs keep validating. Validation rejects unknown or duplicate attachment
    /// ids. See `animator/README.md` ("Attachment locks").
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub locked_attachments: Vec<AttachmentId>,
    /// Optional authoring locks for individual assets.
    ///
    /// Each entry names one existing asset - the key of a `textures` entry or
    /// the `asset` of at least one attachment - whose whole texture-side state
    /// is protected from document commands: its `textures` path entry, every
    /// attachment that samples it and, through those attachments, the regions
    /// those attachments record. A shared asset rename in either direction, a
    /// bulk atlas import that would grant, replace or drop its path entry, a
    /// region edit on an attachment that samples it and a whole
    /// `replace_document` are all compared against this list, so a sheet stays
    /// protected even when no attachment currently samples it or when some of
    /// its declared regions are unused.
    ///
    /// This is a separate, asset-wide gate from `locked_attachments`, which
    /// protects one attachment record without touching its siblings. An
    /// unlocked asset of the same slot or sheet stays editable.
    ///
    /// The list is version-neutral and omitted while empty, so documents
    /// without asset locks keep their exact RON and JSON bytes and legacy rigs
    /// keep validating. Validation rejects unknown or duplicate asset ids. See
    /// `animator/README.md` ("Asset locks").
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub locked_assets: Vec<AssetId>,
    /// Optional free-form authoring notes anchored to a clip and time.
    ///
    /// Each entry names one existing clip by its stable id and carries a time
    /// inside that clip plus text of 1..=2000 bytes. Notes never affect
    /// sampling or playback and stay attached to the clip id across renames.
    /// The list is version-neutral, omitted while empty and kept in authored
    /// order, so documents without notes keep their exact RON and JSON bytes
    /// and legacy projects keep validating. See `animator/README.md` ("Clip
    /// notes").
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub clip_notes: Vec<ClipNote>,
}

/// Skeleton node list. Serialization order is not the hierarchy order; the
/// hierarchy is defined only by each node's `parent` reference.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Skeleton {
    pub nodes: Vec<Node>,
}

/// Skeleton node (bone).
///
/// `rest` is the bind/rest local transform relative to the parent. `local` is
/// the default local pose used when no pose or clip overrides the node. The
/// transform of a root node is in document space.
///
/// `inherit_rotation` and `inherit_scale` independently select whether the
/// sampled world transform composes the parent's world rotation and scale into
/// this node. Both default to `true`, which is the exact
/// `world = parent_world * local` product every legacy document already uses;
/// the fields are omitted from serialization while true, so such documents
/// round-trip byte-compatibly. Translation is always inherited: a node origin
/// stays attached to its parent's world origin whatever these flags say.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Node {
    pub id: NodeId,
    #[serde(default)]
    pub name: String,
    pub parent: Option<NodeId>,
    pub rest: Transform2d,
    pub local: Transform2d,
    /// Include the parent's world rotation in this node's world orientation.
    ///
    /// `false` interprets this node's local rotation in document axes and
    /// ignores the parent's rotation both for its own orientation and for the
    /// orientation part of its world matrix. Position still follows the
    /// parent's world translation and, when `inherit_scale` is set, its scale.
    #[serde(default = "default_true", skip_serializing_if = "is_true")]
    pub inherit_rotation: bool,
    /// Include the parent's world scale (including a reflected, negative
    /// determinant) in this node's world transform.
    ///
    /// `false` drops the parent's scale from the composed linear part, so the
    /// node and its descendants are not stretched, shrunk or mirrored by it.
    /// Rotation inheritance is independent of this flag.
    #[serde(default = "default_true", skip_serializing_if = "is_true")]
    pub inherit_scale: bool,
    pub length: Option<f64>,
}

/// How a slot's source pixels combine with the framebuffer.
///
/// Compositing happens in straight (non-premultiplied) RGBA source color
/// `src` and alpha `alpha` over the destination color `dst` and alpha
/// `dst_alpha`; a renderer premultiplies before blending it and clamps every
/// channel to `0..=1` after the per-channel formula:
///
/// - `normal`: source-over, `out = src*alpha + dst*(1-alpha)`,
///   `out_alpha = alpha + dst_alpha*(1-alpha)`;
/// - `additive`: `out = src*alpha + dst`, `out_alpha = alpha + dst_alpha`;
/// - `multiply`: `out = dst*(src*alpha + (1-alpha))`, alpha as `normal`;
/// - `screen`: `out = 1 - (1-dst)*(1-src*alpha)`, alpha as `normal`.
///
/// `normal` is the legacy source-over behavior and the value used when a
/// document omits the slot field or a sample omits it. Sampling and the schema
/// only carry the mode; applying it belongs to the renderer.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BlendMode {
    #[default]
    Normal,
    Additive,
    Multiply,
    Screen,
}

impl BlendMode {
    /// Whether this is the legacy `normal` source-over mode.
    pub const fn is_normal(&self) -> bool {
        matches!(self, Self::Normal)
    }
}

const fn default_true() -> bool {
    true
}

const fn is_true(value: &bool) -> bool {
    *value
}

///
/// `tint` is the optional default RGBA multiplier of this slot. White with
/// alpha 1 is the identity and is skipped when serializing, so a document
/// without a tint keeps its exact RON and JSON bytes. A keyed
/// [`SlotColorTrack`] in a clip overrides this base value for that clip.
/// Requires schema v7.
///
/// `dark_tint` is the optional dark end of a two-color tint. When it is
/// present the renderer interpolates from `dark_tint` at the darkest source
/// pixels to `tint` at the brightest, weighted by Rec. 709 luminance in
/// straight RGBA; see [`SlotColor::two_color`]. When it is absent the slot
/// keeps the plain single-tint multiplier, so the field is skipped while
/// unset and every legacy document round-trips byte-compatibly. Requires
/// schema v7.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Slot {
    pub id: SlotId,
    #[serde(default)]
    pub name: String,
    pub bone: NodeId,
    pub layer: LayerId,
    pub default_attachment: Option<AttachmentId>,
    pub draw_order: i32,
    #[serde(default, skip_serializing_if = "BlendMode::is_normal")]
    pub blend_mode: BlendMode,
    #[serde(default, skip_serializing_if = "SlotColor::is_white")]
    pub tint: SlotColor,
    /// Optional dark end of a two-color tint; omitted while unused.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dark_tint: Option<SlotColor>,
}

/// Skin: a named collection of attachments grouped by owning slot.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Skin {
    pub id: SkinId,
    #[serde(default)]
    pub name: String,
    pub slots: Vec<SlotSkin>,
}

/// Attachments contributed by one skin to one slot.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SlotSkin {
    pub slot: SlotId,
    pub attachments: Vec<Attachment>,
}

/// Drawable attachment. Attachment ids are unique document-wide.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Attachment {
    pub id: AttachmentId,
    #[serde(default)]
    pub name: String,
    pub pivot: Pivot,
    pub kind: AttachmentKind,
}

/// Geometric or external-asset attachment payload.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AttachmentKind {
    /// Axis-aligned rectangle centered on the pivot, in rig units.
    Rect { size: Vec2 },
    /// Circle centered on the pivot, radius in rig units.
    Circle { radius: f64 },
    /// Closed polygon in attachment-local rig units.
    Polygon { points: Vec<Vec2> },
    /// External image attachment. `region` is `[x, y, width, height]` in
    /// source pixels when a sub-region is used; `size` is the displayed size in
    /// rig units.
    Image {
        asset: AssetId,
        region: Option<[u16; 4]>,
        size: Vec2,
    },
    /// Deformable textured mesh attachment. `asset` and `region` reference a
    /// source image exactly like [`AttachmentKind::Image`]; the mesh carries its
    /// own geometry instead of a displayed size. Requires schema v2.
    ///
    /// `vertices` are attachment-local points in rig units. Array order is the
    /// stable vertex identity that `triangles` reference by index: consumers
    /// must not reorder vertices, and an edit that removes or inserts a vertex
    /// must remap every triangle index in the same change. `uvs` holds one
    /// normalized `0..=1` texture coordinate per vertex, in `vertices` order.
    /// `triangles` lists counter-clockwise vertex index triples whose three
    /// indices are distinct and whose signed area is positive and finite;
    /// clockwise, collinear and coincident-vertex triangles are rejected.
    Mesh {
        asset: AssetId,
        region: Option<[u16; 4]>,
        vertices: Vec<Vec2>,
        uvs: Vec<Vec2>,
        triangles: Vec<[u16; 3]>,
        /// Optional rest-pose skin binding; omitted when empty so unweighted
        /// meshes serialize exactly as before.
        ///
        /// A vertex is bound to one or more skeleton bones by stable `NodeId`,
        /// with one weight per vertex. When the list is non-empty every
        /// vertex's weights across the listed bones are non-negative and sum
        /// to 1; missing bones and duplicate bones are rejected.
        ///
        /// Rest bind math (evaluated by the runtime `skin_mesh_slot` helper, not
        /// by the schema): `vertices` are attachment-local rest points. Let
        /// `A_rest = W_rest(slot.bone) * T(pivot.offset) * R(pivot.rotation_rad)`
        /// be the attachment's rest world matrix, `W_rest(b)` the accumulated
        /// world matrix of a bone from its `rest` transforms, and
        /// `W_pose(b)` its world matrix in a pose. `Node::rest` always defines
        /// the bind pose; `Node::local` is only the default sampled pose. A
        /// vertex's rest document point is `p = A_rest * v`; its skinned
        /// document point is
        /// `sum_b weight(b, v) * (W_pose(b) * inverse(W_rest(b))) * p`.
        /// Because `W_pose == W_rest` at rest, every per-bone skin matrix is
        /// identity, so rest pose leaves every weighted vertex stationary.
        /// Unweighted meshes keep the existing rigid attachment behavior
        /// through `A_pose * v`.
        ///
        /// Accepted deserialization alias: `influences`; serialization always
        /// writes the canonical `bone_influences` field name.
        #[serde(default, skip_serializing_if = "Vec::is_empty", alias = "influences")]
        bone_influences: Vec<MeshBoneInfluence>,
        /// Optional persistent weight locks for this mesh, keyed by bone
        /// identity and vertex index. Omitted when empty so documents without
        /// locks serialize exactly as before.
        ///
        /// A lock pins the current value of one skinning weight across later
        /// mesh weight commands: normalizing, smoothing, pruning, automatic
        /// assignment and manual replacement must keep the stored value
        /// bit-for-bit identical. Locks follow the bone `NodeId`, never the
        /// influence array position, so reordering `bone_influences` keeps a
        /// lock attached to the same bone.
        ///
        /// Every lock names an existing skeleton node that also has a
        /// `bone_influences` row, and its vertices are strictly increasing,
        /// unique and in range. Because a lock stores no value of its own, its
        /// value is always the current weight in `bone_influences`; validation
        /// only checks the references, so a locked cell is always the value the
        /// document already holds.
        ///
        /// Accepted deserialization alias: `weight_locks`; serialization always
        /// writes the canonical `bone_weight_locks` field name.
        #[serde(default, skip_serializing_if = "Vec::is_empty", alias = "weight_locks")]
        bone_weight_locks: Vec<MeshBoneWeightLock>,
        /// Optional pose-driven corrective shapes for this mesh. Omitted when
        /// empty, so meshes without correctives serialize exactly as before.
        ///
        /// A corrective adds a sparse, additive displacement to the same
        /// attachment-local rig-unit vertices as a keyed deformation offset,
        /// weighted by one smooth scalar function of a driver bone's sampled
        /// local rotation. See [`MeshCorrectiveShape`] for the exact blend and
        /// angle-wrap rules. Corrective offsets are added once on top of any
        /// keyed deformation, never instead of it, and they are independent of
        /// clip time, so crossfaded and composed samples apply them exactly
        /// once too.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        corrective_shapes: Vec<MeshCorrectiveShape>,
    },
    /// Linked textured mesh attachment. Reuses another attachment's geometry,
    /// normalized UVs and bone weights instead of duplicating them in the
    /// document, while carrying its own image reference so one mesh can be
    /// drawn with a different texture. Requires schema v3.
    ///
    /// `source` is the stable id of a **concrete** [`AttachmentKind::Mesh`]
    /// attachment that belongs to the same slot as this attachment. Links to
    /// links, links to a non-mesh attachment, links to a missing attachment and
    /// links to an attachment owned by another slot are rejected, so resolution
    /// is always one hop and never recursive.
    ///
    /// `asset` and `region` are this attachment's own source image reference and
    /// optional source-pixel sub-region, exactly like [`AttachmentKind::Mesh`].
    /// The pivot is likewise this attachment's own target pivot. Geometry, UVs,
    /// triangle indices and `bone_influences` come from `source` at sample time;
    /// they are never copied into this attachment.
    LinkedMesh {
        source: AttachmentId,
        asset: AssetId,
        region: Option<[u16; 4]>,
    },
}

/// One skeleton bone's weights over every vertex of a [`AttachmentKind::Mesh`].
///
/// `bone` is a stable reference to a skeleton node. `weights` is parallel to
/// the mesh's `vertices` array, so inserting or removing a vertex must update
/// every influence's weights in the same change. Weights are finite, within
/// `0..=1`, and sum to 1 at each vertex across a non-empty influence list.
///
/// Accepted deserialization alias: `vertex_weights`; serialization always
/// writes the canonical `weights` field name.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MeshBoneInfluence {
    pub bone: NodeId,
    #[serde(alias = "vertex_weights")]
    pub weights: Vec<f64>,
}

/// Persistent weight locks for one mesh bone over a set of vertices.
///
/// `bone` names a skeleton node that already has a
/// [`MeshBoneInfluence`] row on the same mesh, and `vertices` lists mesh vertex
/// indices whose weight for that bone must not change. Storing the vertices
/// rather than the weights keeps a lock value-free: the document's current
/// weight is the locked value, so no duplicate state can drift.
///
/// Accepted deserialization alias: `vertex_locks`; serialization always writes
/// the canonical `vertices` field name.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MeshBoneWeightLock {
    pub bone: NodeId,
    #[serde(alias = "vertex_locks")]
    pub vertices: Vec<u32>,
}

/// A layer groups slots and may reference a mask. Array order in
/// `AnimDocument::layers` is back-to-front (index 0 draws first).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Layer {
    pub id: LayerId,
    #[serde(default)]
    pub name: String,
    pub visible: bool,
    pub locked: bool,
    pub mask: Option<MaskId>,
}

/// Selection mask over nodes and slots.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mask {
    pub id: MaskId,
    #[serde(default)]
    pub name: String,
    pub nodes: Vec<NodeId>,
    pub slots: Vec<SlotId>,
    pub invert: bool,
}

/// Inclusive range of slots in `AnimDocument::slots` array order.
///
/// `first` and `last` name existing slots; `first` must not appear after `last`
/// in the document slot list. The range is inclusive at both ends.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SlotRange {
    pub first: SlotId,
    pub last: SlotId,
}

/// Clipping mask over one contiguous slot range (schema v4 only).
///
/// `polygon` is the mask outline in rig units relative to `bone`; the runtime
/// transforms it by the bone's sampled world matrix. Every drawable whose slot
/// falls inside `range` is clipped by that polygon, while slots outside every
/// declared range draw unclipped. `invert` clips to the outside of the polygon.
/// Mask ranges may not overlap, so a slot is clipped by at most one mask.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SlotRangeMask {
    pub id: ClipMaskId,
    #[serde(default)]
    pub name: String,
    pub bone: NodeId,
    pub polygon: Vec<Vec2>,
    pub range: SlotRange,
    pub invert: bool,
    /// Per-clip animation of this mask, at most one track per clip. Omitted by
    /// default so documents without animated masks serialize exactly as
    /// before. Requires schema v9.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub clip_tracks: Vec<MaskClipTrack>,
}

/// Animated state of one [`SlotRangeMask`] inside one clip (schema v9 only).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MaskClipTrack {
    pub clip: ClipId,
    #[serde(default)]
    pub keys: Vec<MaskClipKey>,
}

/// One mask key inside a clip.
///
/// `active` is stepped: the last key at or before the sample time holds until
/// the next key. `offsets` are added to the mask's static polygon vertices and
/// interpolated linearly between keys; an empty list means no movement, so the
/// static outline is reused. When both lists are empty the key only toggles
/// activation.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MaskClipKey {
    pub time_s: f64,
    #[serde(default = "default_true")]
    pub active: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub offsets: Vec<Vec2>,
}

/// Constraint applied in document order during sampling.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Constraint {
    pub id: ConstraintId,
    #[serde(default)]
    pub name: String,
    pub enabled: bool,
    #[serde(default = "default_blend")]
    pub blend: f64,
    pub kind: ConstraintKind,
}

/// Constraint payload.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ConstraintKind {
    /// Inverse kinematics over `chain` ordered root-to-tip, solving toward
    /// `target`. `pole` is an optional document-space pole vector hint.
    Ik {
        chain: Vec<NodeId>,
        target: NodeId,
        iterations: u32,
        tolerance: f64,
        pole: Option<Vec2>,
    },
    /// Copy selected transform components from `target` to `node`, then apply
    /// `offset` in the node's local space.
    Transform {
        node: NodeId,
        target: NodeId,
        translation: bool,
        rotation: bool,
        scale: bool,
        offset: Transform2d,
    },
    /// Aim `node` at a document-space point. `offset_rad` is added to the
    /// solved local rotation; `max_angle_rad`, when present, clamps the
    /// magnitude of that rotation. Requires schema v2.
    LookAt {
        node: NodeId,
        target: Vec2,
        #[serde(default)]
        offset_rad: f64,
        max_angle_rad: Option<f64>,
    },
    /// Clamp the local rotation of `node` into `min_rad..=max_rad`. Requires
    /// schema v2.
    RotationLimit {
        node: NodeId,
        min_rad: f64,
        max_rad: f64,
    },
    /// Secondary spring motion for `node`. `history` is a bounded, ordered
    /// sample buffer used for random-access replay. Requires schema v2.
    ///
    /// `mass` is the integrated point mass in kilograms. It is finite and
    /// strictly positive and defaults to `1.0`, which keeps legacy documents
    /// (that omit the field) on the original unit-mass integration. A heavier
    /// mass responds more slowly to the same `stiffness` and `damping` and
    /// settles farther under the same `gravity` acceleration; `stiffness` and
    /// `damping` remain the per-entry tuning knobs.
    SpringBone {
        node: NodeId,
        stiffness: f64,
        damping: f64,
        #[serde(
            default = "default_spring_mass",
            skip_serializing_if = "spring_mass_is_default"
        )]
        mass: f64,
        gravity: Vec2,
        max_offset: f64,
        history: SpringHistory,
    },
    /// Pin `node` to a document-space `anchor` during clip-local `windows`.
    /// Requires schema v2.
    FootLock {
        node: NodeId,
        anchor: Vec2,
        windows: Vec<FootLockWindow>,
    },
    /// Two-bone inverse kinematics over the contiguous chain
    /// `root -> mid -> tip`, solving toward `target`. `pole` is an optional
    /// document-space pole vector hint.
    ///
    /// `stretch_limit` and `squash_limit` optionally allow bounded squash and
    /// stretch of the whole chain by scaling the root link uniformly. Each is
    /// a fraction of the chain's rest reach: `stretch_limit = 0.2` lets the
    /// chain scale up to `1.2` of its rest length when the target is farther
    /// than it can reach, and `squash_limit = 0.2` lets it scale down to `0.8`
    /// when the target is closer than the folded chain allows. Absent limits
    /// keep the chain rigid, so the reachable pose is exact and out-of-reach
    /// targets extend or fold at the rest lengths. The resulting scale never
    /// exceeds the configured bounds, and non-uniform or non-positive root
    /// scales still leave the chain unchanged. Requires schema v2.
    TwoBoneIk {
        root: NodeId,
        mid: NodeId,
        tip: NodeId,
        target: NodeId,
        pole: Option<Vec2>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        stretch_limit: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        squash_limit: Option<f64>,
    },
    /// Copy `source` transform channels onto `target`, each scaled by a
    /// coefficient in `0..=1`. Requires schema v2.
    CopyTransform {
        source: NodeId,
        target: NodeId,
        #[serde(default)]
        coefficients: CopyCoefficients,
    },
    /// Place the contiguous bone chain `chain` along `path`, with joint `i` at
    /// arc length `start + i * spacing` and its world rotation aligned to the
    /// path tangent. An open path clamps and a closed path wraps. Requires
    /// schema v2.
    ///
    /// `mode` defaults to `tangent`. With `mode: "chain_scale"` the root joint
    /// is pinned to the first sample instead and each non-terminal bone rotates
    /// and scales along its local x axis until its tip reaches the next sampled
    /// point, so the chain keeps its authored segment lengths while spanning
    /// the curve. The terminal bone keeps its sampled scale and follows the
    /// path tangent. The mode is optional, so a document authored before it
    /// existed parses, validates and serializes byte-identically.
    BonePath {
        chain: Vec<NodeId>,
        path: PathSpec,
        spacing: f64,
        start: f64,
        #[serde(default, skip_serializing_if = "path_mode_is_tangent")]
        mode: PathMode,
    },
    /// Map one sampled local channel of `driver` onto one local channel of
    /// `target` over a linear range. Requires schema v3.
    ///
    /// The driver value is the current sampled local channel — the base local
    /// pose with the named pose and the clip track overlay already applied, and
    /// with every earlier parameter driver in the same document already
    /// written. It is never a rest value and never a world-space value, so a
    /// keyed source drives with exactly the key interpolation the shared
    /// sampling path produced.
    ///
    /// With `span = driver_to - driver_from`, which is finite and non-zero,
    /// `progress = clamp((value - driver_from) / span, 0, 1)`, so the driver
    /// holds at both ends instead of extrapolating. The target channel is then
    /// set to `target_from + progress * (target_to - target_from)` and blended
    /// by the constraint's effective influence, leaving the other components of
    /// the target transform untouched.
    ///
    /// Parameter drivers are evaluated before the document-ordered constraint
    /// stack, in dependency order rather than array order, so a multi-hop chain
    /// (`a.rotation -> b.translation_x -> c.rotation`) reaches a fixed point
    /// once per sample independent of how the entries are arranged. A parameter
    /// may have at most one writer, a driver and target may not name the same
    /// parameter, and the dependency graph must stay acyclic; validation rejects
    /// all three so sampling never iterates.
    ParameterDriver {
        driver: NodeId,
        driver_channel: ParameterChannel,
        driver_from: f64,
        driver_to: f64,
        target: NodeId,
        target_channel: ParameterChannel,
        target_from: f64,
        target_to: f64,
    },
    /// Place the contiguous bone chain `chain` along a path whose start and
    /// Bezier points are driven by weighted skeleton bones. Requires schema v6.
    ///
    /// Every path point carries an authored document-space position and zero
    /// or more weighted bone influences. The runtime evaluates each live point
    /// as the influence-weighted sum of the point mapped through each driver
    /// bone's bind-local frame, so the bind pose reproduces the authored shape
    /// exactly. The live curve is resolved before the chain is solved, then the
    /// same arc-length placement and `spacing`/`start` conventions as
    /// [`ConstraintKind::BonePath`] apply. A driver bone may not be a chain
    /// member or a descendant of one, so the live curve never depends on the
    /// pose this constraint writes.
    WeightedPath {
        chain: Vec<NodeId>,
        path: WeightedPathSpec,
        spacing: f64,
        start: f64,
        #[serde(default, skip_serializing_if = "path_mode_is_tangent")]
        mode: PathMode,
    },
}

impl ConstraintKind {
    /// Rest points and wrap flag of a path constraint, in the order a path
    /// deformation track indexes them. Non-path constraints report `None`.
    ///
    /// A document command captures this as the topology binding of a sparse
    /// deformation track, and validation compares the live path against that
    /// binding, so both sides read the same authored point order.
    #[must_use]
    pub fn path_topology(&self) -> Option<(Vec<Vec2>, bool)> {
        match self {
            Self::BonePath { path, .. } => Some((path.points().collect(), path.closed)),
            Self::WeightedPath { path, .. } => Some((
                path.points().map(|point| point.rest()).collect(),
                path.closed,
            )),
            _ => None,
        }
    }
}

/// One scalar component of a node's local transform, as read and written by
/// [`ConstraintKind::ParameterDriver`].
///
/// These name local components only, in the encoding order of
/// [`Transform2d`]; no world-space or derived quantity is addressable.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ParameterChannel {
    TranslationX,
    TranslationY,
    Rotation,
    ScaleX,
    ScaleY,
}

impl ParameterChannel {
    /// Stable wire name, also used in validation and sampling messages.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::TranslationX => "translation_x",
            Self::TranslationY => "translation_y",
            Self::Rotation => "rotation",
            Self::ScaleX => "scale_x",
            Self::ScaleY => "scale_y",
        }
    }
}

/// Bounded spring history with index-based random access.
///
/// `capacity` is the retention bound; `samples` holds at most `capacity`
/// entries in strictly increasing time order. Consumers may read any entry by
/// index; nothing is implied about playback or caching.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpringHistory {
    pub capacity: u32,
    #[serde(default)]
    pub samples: Vec<SpringSample>,
}

impl SpringHistory {
    /// Returns the retained sample at `index`, if any.
    #[must_use]
    pub fn sample(&self, index: usize) -> Option<&SpringSample> {
        self.samples.get(index)
    }
}

/// One retained spring state sample.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpringSample {
    pub time_s: f64,
    pub offset: Vec2,
    #[serde(default)]
    pub velocity: Vec2,
}

/// Clip-local half-open time window `start_s..end_s` for a foot lock.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FootLockWindow {
    pub start_s: f64,
    pub end_s: f64,
}

/// Per-channel copy coefficients for [`ConstraintKind::CopyTransform`].
///
/// Every coefficient is within `0..=1`; a coefficient of `0` leaves that
/// channel untouched and `1` copies it fully.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CopyCoefficients {
    #[serde(default = "unit_coefficient")]
    pub translation_x: f64,
    #[serde(default = "unit_coefficient")]
    pub translation_y: f64,
    #[serde(default = "unit_coefficient")]
    pub rotation: f64,
    #[serde(default = "unit_coefficient")]
    pub scale_x: f64,
    #[serde(default = "unit_coefficient")]
    pub scale_y: f64,
}

impl Default for CopyCoefficients {
    fn default() -> Self {
        Self {
            translation_x: 1.0,
            translation_y: 1.0,
            rotation: 1.0,
            scale_x: 1.0,
            scale_y: 1.0,
        }
    }
}

const fn unit_coefficient() -> f64 {
    1.0
}

/// Default integrated point mass of a `spring_bone` constraint, in kilograms.
///
/// Documents authored before the field existed omit `mass` and keep integrating
/// at one unit, so this default preserves their sampled motion exactly.
const fn default_spring_mass() -> f64 {
    1.0
}

/// Omit a unit mass on the wire so documents authored before the field existed
/// round-trip byte-identically and still parse on older readers.
fn spring_mass_is_default(mass: &f64) -> bool {
    *mass == 1.0
}

/// Segment interpolation for the interval from a key to the next key.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum Interpolation {
    /// Hold the key value until the next key time.
    Stepped,
    /// Linear interpolation over the segment.
    #[default]
    Linear,
    /// Normalized cubic Bezier easing over the segment. Control points are in
    /// normalized `(x, y)` segment space; both control x coordinates must be
    /// within `0..=1`.
    CubicBezier { control1: Vec2, control2: Vec2 },
}

/// Scalar keyframe (rotation in radians).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ScalarKey {
    pub time_s: f64,
    pub value: f64,
    #[serde(default)]
    pub interpolation: Interpolation,
}

/// 2D vector keyframe (translation in rig units or dimensionless scale).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Vec2Key {
    pub time_s: f64,
    pub value: Vec2,
    #[serde(default)]
    pub interpolation: Interpolation,
}

/// Transform channel addressed by keyframe locks and commands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransformChannel {
    Translation,
    Rotation,
    Scale,
    /// The paired X and Y shear of a node's local transform.
    Shear,
}

/// One transform keyframe protected from authored edits.
///
/// A key is identified by its clip, node, channel and exact `time_s`, which is
/// the same address a keyframe command uses. Naming a channel and time rather
/// than a value keeps a lock value-free: the document's current key is the
/// locked key, so no duplicate state can drift.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LockedKey {
    pub clip: ClipId,
    pub node: NodeId,
    pub channel: TransformChannel,
    pub time_s: f64,
}

/// One slot tint keyframe protected from authored edits.
///
/// A key is identified by its clip, slot, tint layer and exact `time_s`,
/// which is the same address the slot tint commands use. Naming a layer and
/// time rather than a value keeps a lock value-free: the document's current
/// key is the locked key, so no duplicate state can drift. The light and dark
/// layers of one slot stay independent, so locking a light key never protects
/// the dark key at the same time.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LockedColorKey {
    pub clip: ClipId,
    pub slot: SlotId,
    /// Which tint end this lock protects; omitted for the default light end.
    #[serde(default, skip_serializing_if = "SlotTintLayer::is_light")]
    pub layer: SlotTintLayer,
    pub time_s: f64,
}

/// One inclusive time range of one clip protected from keyframe retiming.
///
/// A range is addressed by its clip and its inclusive `start_s..=end_s`
/// bounds. It stores no key addresses or values: every authored transform key
/// whose time falls inside the bounds is protected, so a command that inserts
/// a key inside the range, removes one, or moves a key across either boundary
/// changes the protected set and is rejected. Keys outside every range stay
/// editable, and a value edit of an already keyed in-range time keeps the set
/// unchanged.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LockedTimeRange {
    pub clip: ClipId,
    pub start_s: f64,
    pub end_s: f64,
}

impl LockedTimeRange {
    /// Whether `time_s` falls inside the inclusive protected bounds.
    #[must_use]
    pub fn contains(&self, time_s: f64) -> bool {
        self.start_s <= time_s && time_s <= self.end_s
    }
}

/// Keyed transform channels for one node. Empty channel vectors leave that
/// channel at its base pose value.
///
/// `shear` keys the two dimensionless shear components of the node's local
/// transform ([`Transform2d::shear`]): `shear.x` displaces a point along
/// scaled local +X by `shear.x` times its scaled local Y, and `shear.y`
/// displaces it along scaled local +Y by `shear.y` times its scaled local X,
/// both applied after the sampled scale and before the sampled rotation. An
/// empty vector leaves the base pose shear in place.
/// The vector is omitted while empty, so every earlier clip keeps its exact
/// serialized bytes.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NodeTransformTrack {
    pub node: NodeId,
    #[serde(default)]
    pub translation: Vec<Vec2Key>,
    #[serde(default)]
    pub rotation: Vec<ScalarKey>,
    #[serde(default)]
    pub scale: Vec<Vec2Key>,
    /// Keyed X and Y shear, interpolated like the translation and scale
    /// channels. Omitted while empty so older clips serialize unchanged.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shear: Vec<Vec2Key>,
}

/// Authoring lock for one node's transform track in one clip.
///
/// `clip` and `node` are stable references and the pair is the track identity,
/// so reordering either array never moves a lock. A lock may name a pair that
/// has no track yet; creating that track is then still refused. Validation
/// requires both references to resolve and rejects a repeated pair.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LockedTrack {
    pub clip: ClipId,
    pub node: NodeId,
}

/// Attachment visibility/selection change for one slot. Discrete (stepped)
/// by time; `attachment: None` hides the slot for that interval.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AttachmentKey {
    pub time_s: f64,
    pub attachment: Option<AttachmentId>,
}

/// Attachment change track for one slot.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AttachmentTrack {
    pub slot: SlotId,
    #[serde(default)]
    pub keys: Vec<AttachmentKey>,
}

/// Draw-order override key. Discrete (stepped) by time.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DrawOrderKey {
    pub time_s: f64,
    pub draw_order: i32,
}

/// Draw-order track for one slot.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DrawOrderTrack {
    pub slot: SlotId,
    #[serde(default)]
    pub keys: Vec<DrawOrderKey>,
}

/// Keyed event emission. Payload values are strings for stable
/// cross-language serialization.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EventKey {
    pub time_s: f64,
    pub id: EventId,
    #[serde(default)]
    pub payload: BTreeMap<String, String>,
}

/// Longest accepted clip note text, in bytes.
///
/// The bound keeps one note's serialized size predictable while leaving room
/// for a full sentence or a short paragraph of authoring commentary.
pub const MAX_CLIP_NOTE_LEN: usize = 2000;

/// Free-form authoring note anchored to one clip and time.
///
/// Notes are commentary only: sampling, playback and validation never
/// interpret the text, and no note changes a pose, key or event. The owning
/// clip is named by its stable id, so a renamed clip keeps its notes.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClipNote {
    pub clip: ClipId,
    pub time_s: f64,
    pub text: String,
}

/// Largest accepted number of points in one [`ClipTimeMap`].
///
/// A map is a bounded lookup table rather than an unbounded curve, so a
/// pathological list is rejected instead of stored.
pub const MAX_CLIP_TIME_MAP_POINTS: usize = 4096;

/// One ordered playback-to-source tie point in a [`ClipTimeMap`].
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClipTimePoint {
    /// Playback clock time in seconds, including the clip endpoints.
    pub playback_s: f64,
    /// Source key time in seconds sampled at `playback_s`.
    pub source_s: f64,
}

/// Optional per-clip playback-to-source time remapping (schema v5 only).
///
/// The map is a strictly increasing piecewise-linear bijection over
/// `0..=duration_s`: the first point ties playback `0.0` to source `0.0`, the
/// last ties `duration_s` to `duration_s`, and interior points move a playback
/// time to a different source key time. Linear interpolation between points
/// makes a nonuniform map deterministic. Keys are never rewritten; only the
/// time used to sample them changes, so a document with an absent map keeps
/// the legacy wrap/clamp behavior exactly. Both encodings omit the map when
/// it is absent.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClipTimeMap {
    #[serde(default)]
    pub points: Vec<ClipTimePoint>,
}

impl ClipTimeMap {
    /// Whether the points form the finite, strictly increasing full-range map
    /// this schema accepts for `duration_s`.
    ///
    /// The predicate is shared by validation and by runtime remapping so an
    /// unvalidated document can never make sampling panic.
    #[must_use]
    pub fn is_well_formed(&self, duration_s: f64) -> bool {
        let points = &self.points;
        if points.len() < 2 || points.len() > MAX_CLIP_TIME_MAP_POINTS {
            return false;
        }
        if !duration_s.is_finite() || duration_s <= 0.0 {
            return false;
        }
        let first = &points[0];
        let last = &points[points.len() - 1];
        if first.playback_s != 0.0 || last.playback_s != duration_s {
            return false;
        }
        if first.source_s != 0.0 || last.source_s != duration_s {
            return false;
        }
        let mut previous_playback = f64::NEG_INFINITY;
        let mut previous_source = f64::NEG_INFINITY;
        for point in points {
            if !point.playback_s.is_finite() || !point.source_s.is_finite() {
                return false;
            }
            if point.playback_s <= previous_playback || point.source_s <= previous_source {
                return false;
            }
            if point.source_s < 0.0 || point.source_s > duration_s {
                return false;
            }
            previous_playback = point.playback_s;
            previous_source = point.source_s;
        }
        true
    }
}

/// Animation clip over continuous time in seconds.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Clip {
    pub id: ClipId,
    #[serde(default)]
    pub name: String,
    pub duration_s: f64,
    pub looping: bool,
    pub mask: Option<MaskId>,
    #[serde(default)]
    pub transform_tracks: Vec<NodeTransformTrack>,
    #[serde(default)]
    pub attachment_tracks: Vec<AttachmentTrack>,
    #[serde(default)]
    pub draw_order_tracks: Vec<DrawOrderTrack>,
    /// Per-constraint influence curves, at most one track per constraint.
    /// A keyed value overrides `Constraint::blend` for that constraint and
    /// must stay within `0..=1`. Omitted by default so v1 clips serialize
    /// unchanged. Requires schema v2.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub influence_tracks: Vec<InfluenceTrack>,
    /// Sparse vertex deformation curves for mesh attachments, at most one
    /// track per attachment. Omitted by default so clips without deformation
    /// serialize exactly as before. Requires schema v2.
    ///
    /// `MeshDeformKey::offsets` is a sparse list: a vertex absent from a key
    /// has a zero offset at that key, so a track costs one entry per moving
    /// vertex per key rather than one entry per vertex.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mesh_deform_tracks: Vec<MeshDeformTrack>,
    /// Continuous per-slot RGBA tint tracks, at most one track per slot and
    /// tint layer. A keyed light color overrides `Slot::tint` and a keyed dark
    /// color overrides `Slot::dark_tint` for that clip; both are interpolated
    /// in straight RGBA. Omitted by default so clips without color serialize
    /// exactly as before. Requires schema v7.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub color_tracks: Vec<SlotColorTrack>,
    /// Continuous per-constraint path placement curves, at most one track per
    /// constraint. A keyed `start` moves the first chain joint along the path
    /// and a keyed `spacing` changes the distance between consecutive joints;
    /// both replace the constraint's constant field for that clip. Omitted by
    /// default so clips without path keys serialize exactly as before.
    /// Requires schema v8.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub path_tracks: Vec<PathTrack>,
    #[serde(default)]
    pub events: Vec<EventKey>,
    /// Optional nonuniform playback-to-source time map (schema v5 only).
    ///
    /// Omitted when absent so a clip without one serializes exactly as
    /// before. Sampling normalizes the playback time first and then maps it
    /// once to the source key time, so keys, influence curves, deformation
    /// tracks and events keep their authored times.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_map: Option<ClipTimeMap>,
}

/// Keyed influence curve overriding one constraint's constant `blend`.
///
/// Keys are scalar weights in `0..=1` with strictly increasing `time_s` within
/// the owning clip's `0..=duration_s` range.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InfluenceTrack {
    pub constraint: ConstraintId,
    #[serde(default)]
    pub keys: Vec<ScalarKey>,
}

/// Exact, order-sensitive geometry binding for one mesh deformation track.
///
/// It records the ordered rest vertices and triangle index triples the sparse
/// offsets were authored against. Validation compares the record with the
/// addressed mesh attachment, so a track whose target was re-triangulated, had
/// vertices replaced or reordered, or was edited in any other way is rejected
/// even when the vertex and triangle counts still match. The exact geometry is
/// stored instead of a content hash because a hash is not a stable cross-
/// serializer contract, and this document keeps its wire shape readable.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MeshGeometryBinding {
    /// Ordered attachment-local rest vertices, in `vertices` array order.
    pub vertices: Vec<Vec2>,
    /// Counter-clockwise triangle index triples, in `triangles` array order.
    pub triangles: Vec<[u16; 3]>,
}

/// Sparse vertex deformation track for one mesh attachment in one clip.
///
/// The track is keyed by the mesh `AttachmentId`, which is document-unique and
/// therefore stable across skins and array order; the owning slot is resolved
/// through the active skin at sample time, never stored here. The target must
/// be a canonical concrete mesh attachment in this document; linked or
/// inherited mesh targets are not supported yet.
///
/// Coordinate convention: an offset is a displacement in **attachment-local
/// rig units**, in the same frame as `AttachmentKind::Mesh::vertices`, with the
/// document axis convention of +X right and +Y up. The deformed rest-space
/// vertex is `p = A_rest * (vertices[v] + offset)`, where `A_rest` is the
/// attachment rest world matrix already documented for mesh attachments. In
/// other words offsets are added *before* the pivot and bone transform, are
/// not affected by the pixel scale, and are not pre-flipped for a Y-down
/// renderer. A later interpolation or skinning pass must apply them in that
/// same frame: interpolate offsets (zero when a vertex is absent from a key),
/// add them to the rest vertices, then skin and transform the result exactly as
/// for an undeformed mesh.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MeshDeformTrack {
    pub attachment: AttachmentId,
    /// Exact geometry the offsets were authored against; validation rejects a
    /// track whose attachment no longer matches it.
    pub geometry: MeshGeometryBinding,
    #[serde(default)]
    pub keys: Vec<MeshDeformKey>,
}

/// One keyed sparse deformation state, in clip-local seconds.
///
/// `offsets` must be ordered by strictly increasing `vertex` with no repeats;
/// that order is the canonical encoding, so a reordered list is a different
/// topology claim and is rejected instead of sorted. Every `vertex` must index
/// an existing `vertices` entry of the referenced mesh. Incompatible topology
/// is detected against the track's [`MeshGeometryBinding`], which catches a
/// reordered triangle list or replaced/reordered vertices even when counts
/// still match.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MeshDeformKey {
    pub time_s: f64,
    #[serde(default)]
    pub offsets: Vec<MeshVertexOffset>,
    #[serde(default)]
    pub interpolation: Interpolation,
}

/// Displacement of one mesh vertex: `vertex` is a stable index into
/// `AttachmentKind::Mesh::vertices` and `offset` is attachment-local rig units.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MeshVertexOffset {
    pub vertex: u16,
    pub offset: Vec2,
}

/// One pose-driven corrective shape on a mesh attachment.
///
/// A corrective is a sparse set of attachment-local offsets that is blended in
/// by one driver bone's sampled **local** rotation, independent of clip time.
/// It shares the coordinate convention of [`MeshDeformTrack`]: offsets are
/// attachment-local rig units in the same frame as
/// `AttachmentKind::Mesh::vertices`, added to the rest vertices before the
/// pivot, bone and skin transforms, and never affected by pixel scale or a
/// Y-down renderer. Keyed deformation and correctives are added together, each
/// exactly once.
///
/// Blend semantics, with all angles in authored degrees (+Y up, so a positive
/// rotation turns counter-clockwise) and `driver_deg` the sampled
/// `Node::local.rotation_rad` converted to degrees:
///
/// ```text
/// span     = rem_euclid(to_deg - from_deg, 360)
/// progress = rem_euclid(driver_deg - from_deg, 360) / span
/// weight   = 0                    when progress > 1
///          = smoothstep(progress)  when progress in 0..=1
/// offset(v) = weight * sparse_offset(v)   (zero for an absent vertex)
/// ```
///
/// The arc is directed: it starts at `from_deg` with zero influence, reaches
/// full influence exactly at `to_deg`, and a `to_deg` smaller than `from_deg`
/// wraps through ±180°, so `from_deg: 170, to_deg: -170` spans 20°. Influence
/// is exactly zero everywhere outside the arc, including the short way back
/// around, so a corrective never snaps on at a distant angle. `smoothstep(t) =
/// t * t * (3 - 2t)` has zero slope at both ends, so the blend starts and stops
/// without a visible kink. A shape at `from_deg` is therefore bit-identical to
/// no corrective at all.
///
/// `id` is unique within the owning mesh; `driver` must name an existing
/// skeleton node. Both degree bounds are finite, within `-180..=180`, and
/// different, so the arc always has a non-zero span. `offsets` follows the
/// same sparse rules as a [`MeshDeformKey`]: vertex indices are strictly
/// increasing, unique and in range, and every offset is finite.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MeshCorrectiveShape {
    pub id: CorrectiveShapeId,
    #[serde(default)]
    pub name: String,
    /// Skeleton node whose sampled local rotation drives the blend.
    pub driver: NodeId,
    /// Start of the directed degree arc; the shape is exactly neutral here.
    pub from_deg: f64,
    /// End of the directed degree arc; the shape is fully applied here.
    pub to_deg: f64,
    /// Sparse additive attachment-local corrections, in `vertices` order.
    #[serde(default)]
    pub offsets: Vec<MeshVertexOffset>,
}

/// One node transform entry in a named pose.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PoseEntry {
    pub node: NodeId,
    pub transform: Transform2d,
}

/// Named pose: explicit local transforms for a subset of nodes.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pose {
    pub id: PoseId,
    #[serde(default)]
    pub name: String,
    pub nodes: Vec<PoseEntry>,
}
