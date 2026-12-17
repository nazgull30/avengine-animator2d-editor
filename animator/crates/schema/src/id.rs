//! Stable, serializable identifiers for the animator document contract.

use std::fmt;

use serde::{Deserialize, Serialize};

/// Maximum identifier length in bytes.
pub const MAX_ID_LEN: usize = 128;

/// Returns whether `value` is a valid stable identifier.
///
/// The v1 identifier grammar is `[A-Za-z_][A-Za-z0-9_.:-]{0,127}`. Identifiers
/// are opaque, never indices, and must remain stable across saves and edits.
pub fn is_valid_id(value: &str) -> bool {
    if value.is_empty() || value.len() > MAX_ID_LEN {
        return false;
    }
    let mut chars = value.chars();
    match chars.next() {
        Some(first) if first.is_ascii_alphabetic() || first == '_' => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '-'))
}

macro_rules! define_id {
    ($(#[$meta:meta])* $name:ident) => {
        $(#[$meta])*
        #[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
        #[serde(transparent)]
        pub struct $name(pub String);

        impl $name {
            #[must_use]
            pub fn new(value: impl Into<String>) -> Self {
                Self(value.into())
            }

            #[must_use]
            pub fn as_str(&self) -> &str {
                &self.0
            }

            #[must_use]
            pub fn is_valid(&self) -> bool {
                is_valid_id(&self.0)
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&self.0)
            }
        }

        impl From<&str> for $name {
            fn from(value: &str) -> Self {
                Self(value.to_owned())
            }
        }

        impl From<String> for $name {
            fn from(value: String) -> Self {
                Self(value)
            }
        }
    };
}

define_id!(
    /// Skeleton node / bone identifier.
    NodeId
);
define_id!(
    /// Draw slot identifier.
    SlotId
);
define_id!(
    /// Skin identifier.
    SkinId
);
define_id!(
    /// Attachment identifier, unique across the document.
    AttachmentId
);
define_id!(
    /// Render/edit layer identifier.
    LayerId
);
define_id!(
    /// Node/slot selection mask identifier.
    MaskId
);
define_id!(
    /// Slot range clipping mask identifier.
    ClipMaskId
);
define_id!(
    /// Constraint identifier.
    ConstraintId
);
define_id!(
    /// Animation clip identifier.
    ClipId
);
define_id!(
    /// Named pose identifier.
    PoseId
);
define_id!(
    /// Event identifier emitted at keyed times.
    EventId
);
define_id!(
    /// External art/asset identifier referenced by image attachments.
    AssetId
);
define_id!(
    /// Pose-driven corrective shape identifier, unique within one mesh.
    CorrectiveShapeId
);
define_id!(
    /// User-defined local contact or support point identifier, unique across
    /// the document.
    ContactPointId
);
