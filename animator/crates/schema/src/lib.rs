//! Standalone animator document contract (schema v1, opt-in v2 extensions).
//!
//! This crate owns only the versioned serializable data model, its validation
//! and its RON/JSON encoding. It intentionally contains no sampling, runtime,
//! playback, command storage, WASM or UI implementation. Sampling and atomic
//! command/revision interfaces are specified in `animator/README.md`.
//!
//! v1 stays the default and is preserved byte-compatibly. A document declaring
//! [`SCHEMA_VERSION_V2`] may use the additive modifier-stack extensions and the
//! version-gated mesh attachment; a document declaring [`SCHEMA_VERSION_V3`]
//! may additionally use linked mesh attachments and the `parameter_driver`
//! constraint kind; a document declaring [`SCHEMA_VERSION_V4`] may additionally
//! carry slot range clipping masks, v5 a clip time map, v6 a `weighted_path`
//! constraint, v7 a per-slot RGBA tint with an optional two-color dark end and
//! its color tracks, v8 keyed path
//! `start` and `spacing` tracks, and v9 per-clip animated slot range masks. A
//! document declaring an older version that carries a newer construct fails
//! validation.

pub mod annotation;
pub mod atlas;
pub mod color;
pub mod document;
pub mod geometry;
pub mod id;
pub mod kinematic_chain;
pub mod mass;
pub mod path;
pub mod point;
pub mod symmetry;
pub mod validate;

pub use annotation::{
    MAX_ANNOTATION_LABEL_LEN, MIN_ANNOTATION_LABEL_LEN, ObjectAnnotation, ObjectKind, ObjectRef,
    is_valid_annotation_label,
};
pub use atlas::{
    ATLAS_FORMAT, ATLAS_MAX_DIMENSION, ATLAS_MAX_PADDING, ATLAS_MAX_PIXELS, ATLAS_MAX_REGIONS,
    ATLAS_MIN_VERSION, ATLAS_PADDING, ATLAS_VERSION, AtlasAssetRecord, AtlasErrorCode,
    AtlasMetadata, AtlasPivot, AtlasRecordError, AtlasRect, AtlasRegionPlacement,
    AtlasRegionRecord, AtlasSize, source_point_to_cell, source_rect_to_cell,
};
pub use color::{
    SlotColor, SlotColorKey, SlotColorTrack, SlotTintLayer, TINT_LUMINANCE_B, TINT_LUMINANCE_G,
    TINT_LUMINANCE_R,
};
pub use document::{
    AnimDocument, Attachment, AttachmentKey, AttachmentKind, AttachmentTrack, BlendMode, Clip,
    ClipNote, ClipTimeMap, ClipTimePoint, Constraint, ConstraintKind, CopyCoefficients,
    DEFAULT_BLEND, DrawOrderKey,
    DrawOrderTrack, EventKey, FootLockWindow, InfluenceTrack, Interpolation, Layer,
    LockedColorKey, LockedKey,
    LockedTimeRange, LockedTrack, MAX_BONE_PATH_CHAIN, MAX_CLIP_NOTE_LEN, MAX_CLIP_TIME_MAP_POINTS,
    MAX_MESH_VERTICES,
    MAX_SPRING_HISTORY_CAPACITY, MESH_BONE_INFLUENCE_SUM_TOLERANCE, MIN_SPRING_HISTORY_CAPACITY,
    Mask, MaskClipKey, MaskClipTrack, MeshBoneInfluence, MeshBoneWeightLock, MeshCorrectiveShape,
    MeshDeformKey,
    MeshDeformTrack, MeshGeometryBinding, MeshVertexOffset, Node, NodeTransformTrack,
    ParameterChannel, Pose, PoseEntry, SCHEMA_VERSION, SCHEMA_VERSION_V2, SCHEMA_VERSION_V3,
    SCHEMA_VERSION_V4, SCHEMA_VERSION_V5, SCHEMA_VERSION_V6, SCHEMA_VERSION_V7, SCHEMA_VERSION_V8,
    SCHEMA_VERSION_V9,
    SUPPORTED_SCHEMA_VERSIONS, ScalarKey, Skeleton, Skin,
    Slot, SlotRange,
    SlotRangeMask, SlotSkin, SpringHistory, SpringSample, TransformChannel, Vec2Key,
};
pub use geometry::{Pivot, Transform2d, Units, Vec2};
pub use id::{
    AssetId, AttachmentId, ClipId, ClipMaskId, ConstraintId, ContactPointId, CorrectiveShapeId,
    EventId, LayerId, MAX_ID_LEN, MaskId, NodeId, PoseId, SkinId, SlotId, is_valid_id,
};
pub use kinematic_chain::{KinematicChain, KinematicChainError, enumerate_kinematic_chains};
pub use mass::SegmentMass;
pub use path::{
    MAX_PATH_POINT_INFLUENCES, MAX_PATH_SEGMENTS, PathDeform, PathDeformKey, PathKeyChannel,
    PathMode, PathPointInfluence, PathPointOffset, PathSegment, PathSpec, PathTopologyBinding,
    PathTrack, WeightedPathPoint, WeightedPathSegment, WeightedPathSpec,
};
pub use point::{ContactPoint, ContactPointKind};
pub use symmetry::{
    CounterpartResolution, PairSource, SymmetricPair, SymmetryEditError, SymmetryIndex,
    infer_name_suffix_candidates,
};
pub use validate::ValidationError;

use std::fmt;

/// Error returned by the schema's RON/JSON parse and emit helpers.
#[derive(Clone, Debug, PartialEq)]
pub enum ContractError {
    RonParse(String),
    RonSerialize(String),
    JsonParse(String),
    JsonSerialize(String),
    Validation(ValidationError),
}

impl fmt::Display for ContractError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::RonParse(message) => write!(f, "RON parse error: {message}"),
            Self::RonSerialize(message) => write!(f, "RON serialize error: {message}"),
            Self::JsonParse(message) => write!(f, "JSON parse error: {message}"),
            Self::JsonSerialize(message) => write!(f, "JSON serialize error: {message}"),
            Self::Validation(error) => write!(f, "validation error: {error}"),
        }
    }
}

impl std::error::Error for ContractError {}

impl From<ValidationError> for ContractError {
    fn from(value: ValidationError) -> Self {
        Self::Validation(value)
    }
}

impl AnimDocument {
    /// Parse and validate a document from RON.
    pub fn from_ron(input: &str) -> Result<Self, ContractError> {
        let document: Self =
            ron::from_str(input).map_err(|error| ContractError::RonParse(error.to_string()))?;
        document.validate()?;
        Ok(document)
    }

    /// Parse and validate a document from JSON.
    pub fn from_json(input: &str) -> Result<Self, ContractError> {
        let document: Self = serde_json::from_str(input)
            .map_err(|error| ContractError::JsonParse(error.to_string()))?;
        document.validate()?;
        Ok(document)
    }

    /// Serialize a document as pretty-printed RON.
    pub fn to_ron(&self) -> Result<String, ContractError> {
        ron::ser::to_string_pretty(self, ron::ser::PrettyConfig::default())
            .map_err(|error| ContractError::RonSerialize(error.to_string()))
    }

    /// Serialize a document as pretty-printed JSON.
    pub fn to_json(&self) -> Result<String, ContractError> {
        serde_json::to_string_pretty(self)
            .map_err(|error| ContractError::JsonSerialize(error.to_string()))
    }

    /// Validate this document in place without mutating it.
    pub fn validate(&self) -> Result<(), ValidationError> {
        validate::validate_document(self)
    }
}
