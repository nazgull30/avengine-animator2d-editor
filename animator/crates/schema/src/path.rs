//! Authored path description shared by the document contract and the runtime.
//!
//! A path is a start point plus ordered line or cubic Bezier segments, either
//! open or closed. This module owns only the serializable authoring shape and
//! its validation; arc-length resolution and sampling live in the runtime
//! `PathGeometry`, which consumes exactly these types.
//!
//! Conventions:
//! - document space is right-handed with `+X` right and `+Y` up, lengths are
//!   rig units, angles are radians counter-clockwise;
//! - a segment starts at the previous segment end (or [`PathSpec::start`] for
//!   the first one) and ends at its `to` point;
//! - a closed path whose last point differs from its start gets an implicit
//!   closing line in the runtime, so a closed path never needs a repeated last
//!   point at authoring time.

use serde::{Deserialize, Serialize};

use crate::geometry::Vec2;

/// Inclusive upper bound on authored plus implicit segments in one path.
pub const MAX_PATH_SEGMENTS: usize = 4096;

/// One authored path segment.
///
/// The segment start is implicit: the previous segment end, or the path start
/// for the first segment.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PathSegment {
    /// A straight segment ending at `to`.
    Line { to: Vec2 },
    /// A cubic Bezier segment with two control points ending at `to`.
    Cubic {
        control1: Vec2,
        control2: Vec2,
        to: Vec2,
    },
}

impl PathSegment {
    /// Point this segment ends at.
    #[must_use]
    pub const fn end(self) -> Vec2 {
        match self {
            Self::Line { to } | Self::Cubic { to, .. } => to,
        }
    }

    /// Whether every authored point of this segment is finite.
    #[must_use]
    pub fn is_finite(self) -> bool {
        match self {
            Self::Line { to } => to.is_finite(),
            Self::Cubic {
                control1,
                control2,
                to,
            } => control1.is_finite() && control2.is_finite() && to.is_finite(),
        }
    }

    /// Whether this segment can contribute any length when it starts at `from`.
    ///
    /// A line contributes when its endpoints differ. A cubic contributes when
    /// any of its control points differs from the start, because a cubic whose
    /// endpoints coincide can still bulge out and carry a real arc length.
    #[must_use]
    pub fn moves_from(self, from: Vec2) -> bool {
        match self {
            Self::Line { to } => to != from,
            Self::Cubic {
                control1,
                control2,
                to,
            } => control1 != from || control2 != from || to != from,
        }
    }
}

/// Serializable path description that resolves into a runtime `PathGeometry`.
///
/// `{ start, segments, closed? }` round-trips through JSON and is the stable
/// authoring shape a `bone_path` constraint stores.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PathSpec {
    pub start: Vec2,
    pub segments: Vec<PathSegment>,
    #[serde(default)]
    pub closed: bool,
}

impl PathSpec {
    #[must_use]
    pub fn new(start: Vec2, segments: Vec<PathSegment>, closed: bool) -> Self {
        Self {
            start,
            segments,
            closed,
        }
    }

    /// Whether any segment can contribute length starting from the path start.
    ///
    /// This is the schema-level degenerate check: it needs no arc length, so a
    /// path made only of repeated points is rejected while a legitimate curve
    /// that closes on itself is kept.
    #[must_use]
    pub fn moves(&self) -> bool {
        let mut cursor = self.start;
        for segment in &self.segments {
            if segment.moves_from(cursor) {
                return true;
            }
            cursor = segment.end();
        }
        false
    }
}
