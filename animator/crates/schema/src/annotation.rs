//! Generic custom annotations: semantic roles and free-form tags attached to
//! arbitrary project objects by stable typed reference.
//!
//! The schema deliberately knows nothing about what a role means. A role is a
//! caller-owned semantic name such as `socket` or `root_motion`; a tag is a
//! caller-owned label such as `phase_one`. Both are opaque strings that ride
//! along with the document, survive RON/JSON round trips and are never
//! interpreted by sampling, validation beyond their grammar, or the editor
//! core. This keeps role vocabularies in the projects and tools that own them
//! instead of in the document format, and it avoids baking any game, rig or
//! character assumption into the schema.
//!
//! Every annotation names exactly one object through [`ObjectRef`], a typed
//! reference that pairs an [`ObjectKind`] with the stable id newtype for that
//! kind. References are validated against the document, so an annotation can
//! never outlive the object it describes: a command that removes an object
//! drops its annotation in the same revision, and a document that carries a
//! dangling annotation fails validation.
//!
//! Annotations are optional at every supported schema version and the
//! `annotations` field is omitted while empty, so legacy documents keep their
//! exact RON and JSON bytes.

use std::fmt;

use serde::{Deserialize, Serialize};

use crate::id::{
    AssetId, AttachmentId, ClipId, ConstraintId, ContactPointId, EventId, LayerId, MaskId, NodeId,
    PoseId, SkinId, SlotId,
};

/// Longest accepted role or tag, in bytes.
///
/// The bound keeps one annotation's serialized size predictable and stops a
/// document from smuggling free-form prose into a field that tools index and
/// compare.
pub const MAX_ANNOTATION_LABEL_LEN: usize = 64;

/// Smallest accepted role or tag length, in bytes.
pub const MIN_ANNOTATION_LABEL_LEN: usize = 1;

/// Kind of project object a role or tag can be attached to.
///
/// The list mirrors the collections a document exposes and is intentionally
/// closed: adding a kind is a schema change, and a new kind must be validated
/// against the collection it addresses.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ObjectKind {
    /// Skeleton node (bone).
    Node,
    /// Draw slot.
    Slot,
    /// Skin.
    Skin,
    /// Drawable attachment, including mesh attachments.
    Attachment,
    /// Render/edit layer.
    Layer,
    /// Node/slot selection mask.
    Mask,
    /// Modifier-stack constraint.
    Constraint,
    /// Animation clip.
    Clip,
    /// Named pose.
    Pose,
    /// One timeline event, addressed together with its owning clip.
    Event,
    /// External image asset declared in `textures`.
    Texture,
    /// User-defined local contact or support point.
    Point,
}

impl ObjectKind {
    /// Stable wire name of this kind, matching its `snake_case` encoding.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Node => "node",
            Self::Slot => "slot",
            Self::Skin => "skin",
            Self::Attachment => "attachment",
            Self::Layer => "layer",
            Self::Mask => "mask",
            Self::Constraint => "constraint",
            Self::Clip => "clip",
            Self::Pose => "pose",
            Self::Event => "event",
            Self::Texture => "texture",
            Self::Point => "point",
        }
    }
}

impl fmt::Display for ObjectKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Stable, typed reference to one project object.
///
/// Each variant carries the id newtype of its kind, so a role attached to a
/// slot can never be read back as a node: the type, the wire tag and the
/// validation all agree on the kind. Serialization is an internally tagged
/// object, for example `{ "kind": "node", "node": "arm" }` in JSON and the
/// equivalent `( kind: "node", node: "arm" )` in RON.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ObjectRef {
    /// A skeleton node.
    Node {
        /// Node id.
        node: NodeId,
    },
    /// A draw slot.
    Slot {
        /// Slot id.
        slot: SlotId,
    },
    /// A skin.
    Skin {
        /// Skin id.
        skin: SkinId,
    },
    /// A drawable attachment.
    Attachment {
        /// Attachment id, unique document-wide.
        attachment: AttachmentId,
    },
    /// A layer.
    Layer {
        /// Layer id.
        layer: LayerId,
    },
    /// A selection mask.
    Mask {
        /// Mask id.
        mask: MaskId,
    },
    /// A modifier-stack constraint.
    Constraint {
        /// Constraint id.
        constraint: ConstraintId,
    },
    /// An animation clip.
    Clip {
        /// Clip id.
        clip: ClipId,
    },
    /// A named pose.
    Pose {
        /// Pose id.
        pose: PoseId,
    },
    /// One timeline event inside one clip.
    ///
    /// Event ids are unique document-wide, but the owning clip is part of the
    /// reference so a consumer can reach the event without a second search.
    Event {
        /// Owning clip id.
        clip: ClipId,
        /// Event id.
        event: EventId,
    },
    /// An external image asset declared in `textures`.
    Texture {
        /// Asset id.
        asset: AssetId,
    },
    /// A user-defined local contact or support point.
    Point {
        /// Contact point id, unique document-wide.
        point: ContactPointId,
    },
}

impl ObjectRef {
    /// Kind of object this reference addresses.
    #[must_use]
    pub const fn kind(&self) -> ObjectKind {
        match self {
            Self::Node { .. } => ObjectKind::Node,
            Self::Slot { .. } => ObjectKind::Slot,
            Self::Skin { .. } => ObjectKind::Skin,
            Self::Attachment { .. } => ObjectKind::Attachment,
            Self::Layer { .. } => ObjectKind::Layer,
            Self::Mask { .. } => ObjectKind::Mask,
            Self::Constraint { .. } => ObjectKind::Constraint,
            Self::Clip { .. } => ObjectKind::Clip,
            Self::Pose { .. } => ObjectKind::Pose,
            Self::Event { .. } => ObjectKind::Event,
            Self::Texture { .. } => ObjectKind::Texture,
            Self::Point { .. } => ObjectKind::Point,
        }
    }

    /// The referenced id in its own identifier namespace.
    ///
    /// For [`ObjectRef::Event`] this is the event id; the owning clip is
    /// available through [`ObjectRef::owning_clip`].
    #[must_use]
    pub fn id(&self) -> &str {
        match self {
            Self::Node { node } => node.as_str(),
            Self::Slot { slot } => slot.as_str(),
            Self::Skin { skin } => skin.as_str(),
            Self::Attachment { attachment } => attachment.as_str(),
            Self::Layer { layer } => layer.as_str(),
            Self::Mask { mask } => mask.as_str(),
            Self::Constraint { constraint } => constraint.as_str(),
            Self::Clip { clip } => clip.as_str(),
            Self::Pose { pose } => pose.as_str(),
            Self::Event { event, .. } => event.as_str(),
            Self::Texture { asset } => asset.as_str(),
            Self::Point { point } => point.as_str(),
        }
    }

    /// Owning clip of an [`ObjectRef::Event`], `None` for every other kind.
    #[must_use]
    pub fn owning_clip(&self) -> Option<&ClipId> {
        match self {
            Self::Event { clip, .. } => Some(clip),
            _ => None,
        }
    }

    /// Human-readable `"<kind> <id>"` label used in error messages.
    #[must_use]
    pub fn label(&self) -> String {
        format!("{} {}", self.kind().as_str(), self.id())
    }

    /// Whether `document` contains the object this reference addresses.
    ///
    /// The lookup is a linear scan of one collection. It never allocates and
    /// never normalizes ids, so it resolves exactly the ids validation accepts.
    #[must_use]
    pub fn resolves_in(&self, document: &crate::document::AnimDocument) -> bool {
        match self {
            Self::Node { node } => document
                .skeleton
                .nodes
                .iter()
                .any(|entry| entry.id == *node),
            Self::Slot { slot } => document.slots.iter().any(|entry| entry.id == *slot),
            Self::Skin { skin } => document.skins.iter().any(|entry| entry.id == *skin),
            Self::Attachment { attachment } => document
                .skins
                .iter()
                .flat_map(|skin| skin.slots.iter())
                .any(|slot| slot.attachments.iter().any(|entry| entry.id == *attachment)),
            Self::Layer { layer } => document.layers.iter().any(|entry| entry.id == *layer),
            Self::Mask { mask } => document.masks.iter().any(|entry| entry.id == *mask),
            Self::Constraint { constraint } => document
                .constraints
                .iter()
                .any(|entry| entry.id == *constraint),
            Self::Clip { clip } => document.clips.iter().any(|entry| entry.id == *clip),
            Self::Pose { pose } => document.poses.iter().any(|entry| entry.id == *pose),
            Self::Event { clip, event } => document
                .clips
                .iter()
                .filter(|entry| entry.id == *clip)
                .any(|entry| entry.events.iter().any(|key| key.id == *event)),
            Self::Texture { asset } => document.textures.contains_key(asset),
            Self::Point { point } => document
                .contact_points
                .iter()
                .any(|entry| entry.id == *point),
        }
    }
}

impl fmt::Display for ObjectRef {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.label())
    }
}

/// Whether `value` is an acceptable role or tag.
///
/// The grammar is intentionally small and encoding-agnostic so that the same
/// document is accepted in RON and JSON and so that tools can compare labels
/// without normalization: non-empty, at most [`MAX_ANNOTATION_LABEL_LEN`] bytes,
/// no leading or trailing whitespace and no control characters. Spaces are
/// allowed inside a label (`"root motion"`), and labels are case-sensitive.
#[must_use]
pub fn is_valid_annotation_label(value: &str) -> bool {
    let bytes = value.len();
    if !(MIN_ANNOTATION_LABEL_LEN..=MAX_ANNOTATION_LABEL_LEN).contains(&bytes) {
        return false;
    }
    if value.trim() != value {
        return false;
    }
    !value.chars().any(char::is_control)
}

/// Custom semantic roles and free-form tags attached to one project object.
///
/// `roles` and `tags` are separate lists so a consumer can filter on a semantic
/// role without scanning arbitrary labels, but they share one grammar
/// ([`is_valid_annotation_label`]) and neither has a fixed vocabulary. Order is
/// document order and is preserved by both encodings; duplicates inside one
/// list are rejected. An annotation with no roles and no tags is redundant and
/// is dropped by the document commands rather than serialized.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ObjectAnnotation {
    /// The annotated object.
    pub target: ObjectRef,
    /// Caller-owned semantic roles, for example `socket` or `root_motion`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub roles: Vec<String>,
    /// Caller-owned free-form labels, for example `phase_one`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
}

impl ObjectAnnotation {
    /// Annotation with the given target and no labels yet.
    #[must_use]
    pub fn for_target(target: ObjectRef) -> Self {
        Self {
            target,
            roles: Vec::new(),
            tags: Vec::new(),
        }
    }

    /// Whether this annotation carries neither a role nor a tag.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.roles.is_empty() && self.tags.is_empty()
    }

    /// Whether this annotation carries `role` exactly.
    #[must_use]
    pub fn has_role(&self, role: &str) -> bool {
        self.roles.iter().any(|entry| entry == role)
    }

    /// Whether this annotation carries `tag` exactly.
    #[must_use]
    pub fn has_tag(&self, tag: &str) -> bool {
        self.tags.iter().any(|entry| entry == tag)
    }
}
