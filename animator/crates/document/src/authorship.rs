//! Typed provenance for accepted document edits.
//!
//! Attribution is a closed vocabulary: an edit is either human or agent
//! authored. It carries no free-form name, session or secret, so it can travel
//! in the public request envelope and in undo/redo history without leaking
//! caller-controlled strings.

use serde::{Deserialize, Serialize};

/// Who produced an accepted edit.
///
/// Legacy requests that omit the field are human edits, and [`EditAuthor`] is
/// omitted from serialized human requests so the historical
/// `{ base_revision, command }` envelope keeps its exact shape.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EditAuthor {
    /// A person working in the editor or another interactive client.
    #[default]
    Human,
    /// An automated client such as the MCP server or a batch script.
    Agent,
}

impl EditAuthor {
    /// Whether this is the legacy default, omitted on the wire.
    #[must_use]
    pub const fn is_human(&self) -> bool {
        matches!(self, Self::Human)
    }
}
