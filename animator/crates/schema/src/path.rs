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
use crate::document::{Interpolation, ScalarKey};
use crate::geometry::Vec2;
use crate::id::{ConstraintId, NodeId};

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

/// How a path constraint seats a chain on the sampled curve.
///
/// `Tangent` is the default and keeps every earlier document sampling
/// bit-identically: joint `i` lands on the arc-length sample and takes the
/// path tangent as its world rotation, leaving its sampled local scale alone.
/// `ChainScale` is strictly opt-in and instead keeps the chain's authored
/// segment lengths: the root joint is pinned to the first sample and every
/// non-terminal bone rotates and scales along its local x axis until its tip
/// reaches the next sampled point, so the chain stretches to span the curve
/// without compounding the inherited parent scale. The terminal bone has no
/// next sample, so it keeps its sampled scale and follows the path tangent at
/// its own distance. A coincident next sample, a mirrored or zero local scale
/// and a singular parent frame all fall back to the sampled transform instead
/// of producing a non-finite result.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PathMode {
    /// Seat each joint on its arc-length sample and align it to the tangent.
    #[default]
    Tangent,
    /// Span each sampled point by rotating and scaling the preceding bone.
    ChainScale,
}

/// Whether a path mode leaves the default tangent placement in force.
///
/// Serializing the default omits it, so a document authored before the mode
/// existed round-trips byte-identically.
#[must_use]
pub const fn path_mode_is_tangent(mode: &PathMode) -> bool {
    matches!(mode, PathMode::Tangent)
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

    /// Every authored point in start, control and end order, which is the order
    /// a [`PathDeform`] key indexes.
    pub fn points(&self) -> impl Iterator<Item = Vec2> {
        std::iter::once(self.start).chain(self.segments.iter().flat_map(|segment| {
            let mut points: [Option<Vec2>; 3] = [None, None, None];
            match *segment {
                PathSegment::Line { to } => points[0] = Some(to),
                PathSegment::Cubic {
                    control1,
                    control2,
                    to,
                } => {
                    points[0] = Some(control1);
                    points[1] = Some(control2);
                    points[2] = Some(to);
                }
            }
            points.into_iter().flatten()
        }))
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

/// Inclusive upper bound on driver-bone influences on one weighted path point.
pub const MAX_PATH_POINT_INFLUENCES: usize = 16;

/// One driver-bone influence on a weighted path point.
///
/// `node` names a skeleton bone and `weight` its normalized share of the
/// point. Weights on one point must be finite, strictly positive and sum to
/// one, so the point stays a convex combination of its influences and the
/// authored rest geometry is preserved when the bind pose is sampled.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PathPointInfluence {
    pub node: NodeId,
    pub weight: f64,
}

impl PathPointInfluence {
    #[must_use]
    pub fn new(node: NodeId, weight: f64) -> Self {
        Self { node, weight }
    }
}

/// One path point that may be deformed by weighted driver bones.
///
/// `point` is the authored document-space position, also the fallback when the
/// point carries no influences. Each influence places the same document point
/// in its bone's bind-local frame, so the live point is the weighted sum of
/// `bind_world * inverse(bind_world) * point` evaluated against the sampled
/// pose. At the bind pose the live point equals `point`, which preserves rest
/// geometry exactly.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WeightedPathPoint {
    pub point: Vec2,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub influences: Vec<PathPointInfluence>,
}

impl WeightedPathPoint {
    /// A point with no driver-bone influences.
    #[must_use]
    pub const fn free(point: Vec2) -> Self {
        Self {
            point,
            influences: Vec::new(),
        }
    }

    /// A point driven by its normalized influences.
    #[must_use]
    pub fn bound(point: Vec2, influences: Vec<PathPointInfluence>) -> Self {
        Self { point, influences }
    }

    /// Authored document-space position.
    #[must_use]
    pub const fn rest(&self) -> Vec2 {
        self.point
    }

    /// Whether the point position and every influence weight are finite.
    #[must_use]
    pub fn is_finite(&self) -> bool {
        self.point.is_finite() && self.influences.iter().all(|entry| entry.weight.is_finite())
    }

    /// Whether this point differs from `from` when the bind pose is sampled.
    #[must_use]
    pub fn moves_from(&self, from: Vec2) -> bool {
        self.point != from
    }
}

/// One authored weighted path segment.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WeightedPathSegment {
    /// A straight segment ending at `to`.
    Line { to: WeightedPathPoint },
    /// A cubic Bezier segment with two control points ending at `to`.
    Cubic {
        control1: WeightedPathPoint,
        control2: WeightedPathPoint,
        to: WeightedPathPoint,
    },
}

impl WeightedPathSegment {
    /// Point this segment ends at.
    #[must_use]
    pub const fn end(&self) -> &WeightedPathPoint {
        match self {
            Self::Line { to } | Self::Cubic { to, .. } => to,
        }
    }

    /// Whether every authored point of this segment is finite.
    #[must_use]
    pub fn is_finite(&self) -> bool {
        match self {
            Self::Line { to } => to.is_finite(),
            Self::Cubic {
                control1,
                control2,
                to,
            } => control1.is_finite() && control2.is_finite() && to.is_finite(),
        }
    }
}

/// Serializable weighted path description.
///
/// Shares the geometry conventions of [`PathSpec`] but every start, control
/// and end point may be driven by weighted skeleton bones. The runtime
/// evaluates the live points first and then resolves the same `PathGeometry`
/// arc-length sampling a `bone_path` constraint uses.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WeightedPathSpec {
    pub start: WeightedPathPoint,
    pub segments: Vec<WeightedPathSegment>,
    #[serde(default)]
    pub closed: bool,
}

impl WeightedPathSpec {
    #[must_use]
    pub fn new(start: WeightedPathPoint, segments: Vec<WeightedPathSegment>, closed: bool) -> Self {
        Self {
            start,
            segments,
            closed,
        }
    }

    /// Every authored point in start, control and end order.
    pub fn points(&self) -> impl Iterator<Item = &WeightedPathPoint> {
        std::iter::once(&self.start).chain(self.segments.iter().flat_map(|segment| {
            let mut points: [Option<&WeightedPathPoint>; 3] = [None, None, None];
            match segment {
                WeightedPathSegment::Line { to } => points[0] = Some(to),
                WeightedPathSegment::Cubic {
                    control1,
                    control2,
                    to,
                } => {
                    points[0] = Some(control1);
                    points[1] = Some(control2);
                    points[2] = Some(to);
                }
            }
            points.into_iter().flatten()
        }))
    }

    /// Whether any segment can contribute length starting from the path start.
    #[must_use]
    pub fn moves(&self) -> bool {
        let mut cursor = self.start.rest();
        for segment in &self.segments {
            match segment {
                WeightedPathSegment::Line { to } => {
                    if to.rest() != cursor {
                        return true;
                    }
                    cursor = to.rest();
                }
                WeightedPathSegment::Cubic {
                    control1,
                    control2,
                    to,
                } => {
                    if control1.rest() != cursor
                        || control2.rest() != cursor
                        || to.rest() != cursor
                    {
                        return true;
                    }
                    cursor = to.rest();
                }
            }
        }
        false
    }
}

/// One keyable scalar channel of a path constraint's placement.
///
/// Both channels mirror a constant field of a `bone_path` or `weighted_path`
/// constraint: `start` is the arc length of the first chain joint and
/// `spacing` the distance between consecutive joints.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PathKeyChannel {
    /// Arc length of the first chain joint, in rig units.
    Start,
    /// Distance between consecutive chain joints, in rig units.
    Spacing,
}

impl PathKeyChannel {
    /// Stable wire name, also used by validation and command messages.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Spacing => "spacing",
        }
    }

    /// The authored keys of this channel in `track`.
    #[must_use]
    pub fn keys<'a>(self, track: &'a PathTrack) -> &'a [ScalarKey] {
        match self {
            Self::Start => &track.start,
            Self::Spacing => &track.spacing,
        }
    }

    /// The mutable key list of this channel in `track`.
    #[must_use]
    pub fn keys_mut<'a>(self, track: &'a mut PathTrack) -> &'a mut Vec<ScalarKey> {
        match self {
            Self::Start => &mut track.start,
            Self::Spacing => &mut track.spacing,
        }
    }
}

/// Keyed placement of one path constraint along the timeline (schema v8).
///
/// The track is addressed by the constraint's stable id, so renaming or
/// reordering the modifier stack keeps its keys. Each channel is the same
/// continuous scalar channel a transform track uses: strictly increasing
/// `time_s` inside `0..=duration_s`, holding before the first key and after
/// the last one. A channel without keys keeps the constraint's authored
/// constant, and the sampler interpolates the sampled values before it solves
/// the path, so one clip can move a chain along its path and change its joint
/// spacing over time. `spacing` keys must stay strictly positive, which the
/// runtime preserves by never overshooting between two neighbouring keys.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PathTrack {
    pub constraint: ConstraintId,
    #[serde(default)]
    pub start: Vec<ScalarKey>,
    #[serde(default)]
    pub spacing: Vec<ScalarKey>,
    /// Optional sparse knot and handle deformation of the curve itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deform: Option<PathDeform>,
}

impl PathTrack {
    /// Whether neither channel nor the deformation block carries a key, which
    /// the schema rejects.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.start.is_empty()
            && self.spacing.is_empty()
            && self.deform.as_ref().is_none_or(PathDeform::is_empty)
    }
}

/// Displacement of one authored path point: a knot or a Bezier handle.
///
/// `point` indexes the path's authored points in start, control and end order,
/// the order [`PathSpec::points`] and [`WeightedPathSpec::points`] report.
/// `offset` is a document-space displacement in rig units (+X right, +Y up).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PathPointOffset {
    pub point: u16,
    pub offset: Vec2,
}

/// One keyed sparse deformation state of a path, in clip-local seconds.
///
/// `offsets` is sparse: a point absent from a key has a zero offset there, so a
/// track costs one entry per moving knot or handle per key rather than one per
/// point. The canonical encoding is strictly increasing `point` with no
/// repeats, which validation enforces instead of sorting.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PathDeformKey {
    pub time_s: f64,
    #[serde(default)]
    pub offsets: Vec<PathPointOffset>,
    #[serde(default)]
    pub interpolation: Interpolation,
}

/// Exact authored topology a path deformation track was authored against.
///
/// `points` records the ordered rest points (`start`, then every control and
/// end point) and `closed` the authored wrap flag. Validation compares this with
/// the addressed constraint's path, so a track whose path was reordered, moved
/// or closed differently is rejected even when the point count still matches.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PathTopologyBinding {
    pub points: Vec<Vec2>,
    pub closed: bool,
}

/// Sparse knot and handle deformation of one path constraint's own curve.
///
/// Unlike the `start` and `spacing` channels of a [`PathTrack`], which place
/// the chain along the curve, this block keys the curve itself: each key
/// displaces individual authored points by a document-space offset. Offsets are
/// added to the *live* points, so a free point moves by the offset directly and
/// a weighted point moves by the offset after its normalized influence average,
/// which keeps a deformation independent of the driver weights. The deformed
/// curve is resolved before arc length, `start`, `spacing` and `chain_scale`
/// placement apply, so a moved knot changes both the sampled position and the
/// curve's length.
///
/// Sparse and optional: a track without this block keeps its exact v8 bytes and
/// the authored rest curve, so the block is part of the same v8 keyed path
/// track rather than a separate schema version.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PathDeform {
    /// Topology the sparse `point` indices were authored against.
    pub topology: PathTopologyBinding,
    #[serde(default)]
    pub keys: Vec<PathDeformKey>,
}

impl PathDeform {
    /// Whether the block carries no key, which the schema rejects.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.keys.is_empty()
    }

    /// Number of authored points this track's offsets may address.
    #[must_use]
    pub fn point_count(&self) -> usize {
        self.topology.points.len()
    }
}
