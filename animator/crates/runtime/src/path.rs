//! Arc-length parameterized open and closed paths for bone path constraints.
//!
//! A path is a start point plus ordered line or cubic Bezier segments, either
//! open or closed. Sampling is a pure function of the resolved path and one
//! distance in rig units; it never touches a document and never allocates on
//! the sampling path. The model is intentionally small so a future bone path
//! constraint can reuse [`Vec2`] and the document conventions below.
//!
//! Conventions:
//! - document space is right-handed with `+X` right and `+Y` up, lengths are
//!   rig units, angles are radians counter-clockwise;
//! - a segment starts at the previous segment end (or [`PathSpec::start`] for
//!   the first one) and ends at its `to` point;
//! - a closed path whose last point differs from its start gets an implicit
//!   closing [`PathSegment::Line`], so the wrap is always continuous; a last
//!   point that already equals the start adds nothing;
//! - zero-length segments (total length within
//!   [`PATH_ZERO_LENGTH_EPSILON`]) are dropped, because they have no direction
//!   and would otherwise create ambiguous joins; [`PathGeometry::segments`]
//!   still reports every authored segment;
//! - an open path clamps a distance into `[0, length]`, a closed path wraps it
//!   with `rem_euclid` into `[0, length)`;
//! - at an interior join the *outgoing* segment supplies position and tangent,
//!   so a corner reports the new direction instead of the old one; at the open
//!   end `length` reports the last segment end;
//! - tangents are unit vectors. A cusp whose derivative vanishes falls back to
//!   the segment chord, then to the nearest non-degenerate derivative along the
//!   curve, and finally to `(1, 0)`; the result is always finite and unit
//!   length;
//! - curve length uses 4-point Gauss-Legendre quadrature per sub-interval with
//!   adaptive subdivision. Refinement stops once `|whole - halves|` is within
//!   [`PATH_LENGTH_TOLERANCE`] scaled by the interval's parameter span, so the
//!   total length error is bounded by that tolerance and sampling is
//!   deterministic across runs and platforms.

use std::fmt;

use avengine_animator_schema::Vec2;
use serde::{Deserialize, Serialize};

/// Absolute length tolerance in rig units for adaptive curve integration.
pub const PATH_LENGTH_TOLERANCE: f64 = 1e-9;

/// Inclusive upper bound on authored plus implicit segments in one path.
pub const PATH_MAX_SEGMENTS: usize = 4096;

/// Upper bound on adaptive subdivision depth per cubic segment.
pub const PATH_MAX_SUBDIVISION_DEPTH: u32 = 14;

/// Inclusive upper bound on knot intervals produced for one cubic segment.
pub const PATH_MAX_KNOTS_PER_SEGMENT: usize = 4096;

/// Segments shorter than this in rig units are treated as zero length.
pub const PATH_ZERO_LENGTH_EPSILON: f64 = 1e-12;

/// Derivative magnitude below which a cubic tangent is treated as degenerate.
pub const PATH_MIN_TANGENT_SPEED: f64 = 1e-12;

/// Bisection steps used to invert arc length inside one cubic interval.
///
/// 48 halvings resolve a unit interval well below `f64` precision, so the
/// returned parameter is deterministic and limited only by the length
/// tolerance, not by the knot spacing.
pub const PATH_PARAMETER_BISECTION_STEPS: u32 = 48;

/// Constant fallback direction for a path whose tangent is entirely undefined.
pub const PATH_DEGENERATE_TANGENT: Vec2 = Vec2::new(1.0, 0.0);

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
    #[must_use]
    pub const fn end(self) -> Vec2 {
        match self {
            Self::Line { to } | Self::Cubic { to, .. } => to,
        }
    }

    fn is_finite(self) -> bool {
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

/// Serializable path description that resolves into a [`PathGeometry`].
///
/// `{ start, segments, closed? }` round-trips through JSON and is the stable
/// authoring shape a path constraint would store.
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

    /// Validates and resolves this spec into a sampleable path.
    pub fn resolve(&self) -> Result<PathGeometry, PathError> {
        PathGeometry::new(self.start, &self.segments, self.closed)
    }
}

/// One point and tangent resolved from a path distance.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PathSample {
    /// Effective arc length in rig units, after clamping or wrapping.
    pub distance: f64,
    /// Position in path space at that arc length.
    pub position: Vec2,
    /// Unit tangent pointing along increasing arc length.
    pub tangent: Vec2,
    /// Authored segment index that supplied this sample.
    pub segment_index: usize,
    /// Parameter inside that segment, `0` at its start and `1` at its end.
    pub segment_parameter: f64,
}

/// Rejection of an invalid path description or sampling distance.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PathError {
    /// The path start is not finite.
    NonFiniteStart,
    /// One authored segment carries a non-finite point.
    NonFiniteSegment { segment: usize },
    /// The path has more segments than [`PATH_MAX_SEGMENTS`].
    TooManySegments { segments: usize, max: usize },
    /// No segments were authored, or every segment collapsed to zero length.
    ZeroLength,
    /// The curve needed more knots than [`PATH_MAX_KNOTS_PER_SEGMENT`].
    TooManyKnots { segment: usize, max: usize },
    /// The resolved length is not finite.
    NonFiniteLength,
    /// The requested arc length is not finite.
    InvalidDistance { distance: f64 },
    /// The requested normalized parameter is not finite.
    InvalidParameter { parameter: f64 },
}

impl fmt::Display for PathError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NonFiniteStart => write!(f, "path start is not finite"),
            Self::NonFiniteSegment { segment } => {
                write!(f, "path segment {segment} is not finite")
            }
            Self::TooManySegments { segments, max } => {
                write!(
                    f,
                    "path has {segments} segments, at most {max} are supported"
                )
            }
            Self::ZeroLength => write!(f, "path has no non-zero length"),
            Self::TooManyKnots { segment, max } => {
                write!(
                    f,
                    "path segment {segment} needs more than {max} arc-length knots"
                )
            }
            Self::NonFiniteLength => write!(f, "path length is not finite"),
            Self::InvalidDistance { distance } => {
                write!(f, "path distance {distance} is not finite")
            }
            Self::InvalidParameter { parameter } => {
                write!(f, "path parameter {parameter} is not finite")
            }
        }
    }
}

impl std::error::Error for PathError {}

#[derive(Clone, Copy, Debug)]
struct CubicPoints {
    p0: Vec2,
    p1: Vec2,
    p2: Vec2,
    p3: Vec2,
}

#[derive(Clone, Debug)]
enum SegmentShape {
    Line { from: Vec2, to: Vec2 },
    Cubic(CubicPoints),
}

#[derive(Clone, Debug)]
struct ResolvedSegment {
    source_index: usize,
    shape: SegmentShape,
    /// Parameter boundaries of the arc-length intervals, starting with `0`.
    knots: Vec<f64>,
    /// Cumulative local lengths at `knots`, starting with `0`.
    knot_lengths: Vec<f64>,
    length: f64,
}

/// A validated open or closed path sampleable by arc length.
#[derive(Clone, Debug)]
pub struct PathGeometry {
    start: Vec2,
    authored: Vec<PathSegment>,
    closed: bool,
    segments: Vec<ResolvedSegment>,
    /// Start arc length of each effective segment, strictly increasing.
    starts: Vec<f64>,
    length: f64,
}

impl PathGeometry {
    /// Validates and resolves authored segments into a sampleable path.
    ///
    /// A closed path gets an implicit closing line when its last point differs
    /// from its start. Zero-length segments are dropped from sampling but stay
    /// visible through [`Self::segments`].
    pub fn new(start: Vec2, segments: &[PathSegment], closed: bool) -> Result<Self, PathError> {
        if !start.is_finite() {
            return Err(PathError::NonFiniteStart);
        }
        if segments.len() > PATH_MAX_SEGMENTS {
            return Err(PathError::TooManySegments {
                segments: segments.len(),
                max: PATH_MAX_SEGMENTS,
            });
        }
        if let Some(segment) = segments.iter().position(|entry| !entry.is_finite()) {
            return Err(PathError::NonFiniteSegment { segment });
        }

        let mut authored = segments.to_vec();
        if closed {
            let last = authored.last().map_or(start, |segment| segment.end());
            if !same_point(last, start) {
                authored.push(PathSegment::Line { to: start });
                if authored.len() > PATH_MAX_SEGMENTS {
                    return Err(PathError::TooManySegments {
                        segments: authored.len(),
                        max: PATH_MAX_SEGMENTS,
                    });
                }
            }
        }
        if authored.is_empty() {
            return Err(PathError::ZeroLength);
        }

        let mut resolved = Vec::with_capacity(authored.len());
        let mut cursor = start;
        for (source_index, segment) in authored.iter().enumerate() {
            let (shape, knots, knot_lengths, length) =
                resolve_segment(cursor, *segment, source_index)?;
            cursor = segment.end();
            if length > PATH_ZERO_LENGTH_EPSILON {
                resolved.push(ResolvedSegment {
                    source_index,
                    shape,
                    knots,
                    knot_lengths,
                    length,
                });
            }
        }
        if resolved.is_empty() {
            return Err(PathError::ZeroLength);
        }

        let mut starts = Vec::with_capacity(resolved.len());
        let mut total = 0.0;
        for segment in &resolved {
            starts.push(total);
            total += segment.length;
        }
        if !total.is_finite() {
            return Err(PathError::NonFiniteLength);
        }

        Ok(Self {
            start,
            authored,
            closed,
            segments: resolved,
            starts,
            length: total,
        })
    }

    /// Total arc length of the resolved path in rig units.
    #[must_use]
    pub fn length(&self) -> f64 {
        self.length
    }

    /// Whether the path wraps instead of clamping.
    #[must_use]
    pub fn is_closed(&self) -> bool {
        self.closed
    }

    /// Authored start point.
    #[must_use]
    pub fn start(&self) -> Vec2 {
        self.start
    }

    /// Authored segments, including any implicit closing line and any segment
    /// that was dropped from sampling for being zero length.
    #[must_use]
    pub fn segments(&self) -> &[PathSegment] {
        &self.authored
    }

    /// Resolved description that reproduces this geometry.
    #[must_use]
    pub fn spec(&self) -> PathSpec {
        PathSpec {
            start: self.start,
            segments: self.authored.clone(),
            closed: self.closed,
        }
    }

    /// Samples position and unit tangent at an arc length in rig units.
    ///
    /// An open path clamps to its endpoints, a closed path wraps into
    /// `[0, length)`. Non-finite distances are rejected.
    pub fn sample_at_length(&self, distance: f64) -> Result<PathSample, PathError> {
        if !distance.is_finite() {
            return Err(PathError::InvalidDistance { distance });
        }
        let effective = if self.closed {
            distance.rem_euclid(self.length)
        } else {
            distance.clamp(0.0, self.length)
        };
        self.sample_resolved(effective)
    }

    /// Samples at a normalized parameter, `0` at the start and `1` at the end.
    ///
    /// The parameter is a fraction of total arc length, not of segment count,
    /// so unequal segment lengths are handled uniformly. Outside `[0, 1]` the
    /// same clamp/wrap rule as [`Self::sample_at_length`] applies.
    pub fn sample_at_normalized(&self, parameter: f64) -> Result<PathSample, PathError> {
        if !parameter.is_finite() {
            return Err(PathError::InvalidParameter { parameter });
        }
        self.sample_at_length(parameter * self.length)
    }

    fn sample_resolved(&self, distance: f64) -> Result<PathSample, PathError> {
        let index = self
            .starts
            .partition_point(|&start| start <= distance)
            .saturating_sub(1)
            .min(self.segments.len() - 1);
        let segment = &self.segments[index];
        let local = distance - self.starts[index];
        let parameter = invert_local_length(segment, local);
        let (position, tangent) = evaluate_segment(&segment.shape, parameter);
        Ok(PathSample {
            distance,
            position,
            tangent,
            segment_index: segment.source_index,
            segment_parameter: parameter,
        })
    }
}

fn resolve_segment(
    from: Vec2,
    segment: PathSegment,
    source_index: usize,
) -> Result<(SegmentShape, Vec<f64>, Vec<f64>, f64), PathError> {
    match segment {
        PathSegment::Line { to } => {
            let shape = SegmentShape::Line { from, to };
            let length = distance(from, to);
            Ok((shape, vec![0.0, 1.0], vec![0.0, length], length))
        }
        PathSegment::Cubic {
            control1,
            control2,
            to,
        } => {
            let points = CubicPoints {
                p0: from,
                p1: control1,
                p2: control2,
                p3: to,
            };
            let mut knots = vec![0.0];
            push_cubic_knots(points, 0.0, 1.0, 0, &mut knots);
            if knots.len() > PATH_MAX_KNOTS_PER_SEGMENT {
                return Err(PathError::TooManyKnots {
                    segment: source_index,
                    max: PATH_MAX_KNOTS_PER_SEGMENT,
                });
            }
            let mut knot_lengths = Vec::with_capacity(knots.len());
            let mut total = 0.0;
            knot_lengths.push(0.0);
            for window in knots.windows(2) {
                total += cubic_interval_length(points, window[0], window[1]);
                knot_lengths.push(total);
            }
            Ok((SegmentShape::Cubic(points), knots, knot_lengths, total))
        }
    }
}

fn invert_local_length(segment: &ResolvedSegment, local: f64) -> f64 {
    let target = local.clamp(0.0, segment.length);
    let last = segment.knots.len() - 2;
    let index = segment
        .knot_lengths
        .partition_point(|&length| length <= target)
        .saturating_sub(1)
        .min(last);
    let from = segment.knots[index];
    let to = segment.knots[index + 1];
    let base = segment.knot_lengths[index];
    let want = target - base;
    match segment.shape {
        SegmentShape::Line { .. } => {
            let span = segment.knot_lengths[index + 1] - base;
            let fraction = if span > 0.0 { want / span } else { 0.0 };
            (from + (to - from) * fraction).clamp(0.0, 1.0)
        }
        SegmentShape::Cubic(points) => {
            if want <= 0.0 {
                return from;
            }
            if want >= segment.knot_lengths[index + 1] - base {
                return to;
            }
            let mut low = from;
            let mut high = to;
            for _ in 0..PATH_PARAMETER_BISECTION_STEPS {
                let middle = 0.5 * (low + high);
                let covered = cubic_interval_length(points, from, middle);
                if covered < want {
                    low = middle;
                } else {
                    high = middle;
                }
            }
            (0.5 * (low + high)).clamp(from, to)
        }
    }
}

fn evaluate_segment(shape: &SegmentShape, parameter: f64) -> (Vec2, Vec2) {
    match *shape {
        SegmentShape::Line { from, to } => {
            let position = lerp(from, to, parameter);
            let tangent = unit(sub(to, from)).unwrap_or(PATH_DEGENERATE_TANGENT);
            (position, tangent)
        }
        SegmentShape::Cubic(points) => {
            let position = cubic_point(points, parameter);
            let tangent = cubic_tangent(points, parameter);
            (position, tangent)
        }
    }
}

fn cubic_tangent(points: CubicPoints, t: f64) -> Vec2 {
    if let Some(direction) = unit(cubic_derivative(points, t)) {
        return direction;
    }
    if let Some(direction) = unit(sub(points.p3, points.p0)) {
        return direction;
    }
    for step in 0..=16 {
        let probe = f64::from(step) / 16.0;
        if let Some(direction) = unit(cubic_derivative(points, probe)) {
            return direction;
        }
    }
    for step in (0..=16).rev() {
        let probe = f64::from(step) / 16.0;
        if let Some(direction) = unit(cubic_derivative(points, probe)) {
            return direction;
        }
    }
    PATH_DEGENERATE_TANGENT
}

fn push_cubic_knots(points: CubicPoints, from: f64, to: f64, depth: u32, knots: &mut Vec<f64>) {
    let middle = 0.5 * (from + to);
    let whole = cubic_interval_length(points, from, to);
    let halves =
        cubic_interval_length(points, from, middle) + cubic_interval_length(points, middle, to);
    let allowance = PATH_LENGTH_TOLERANCE * (to - from);
    if depth >= PATH_MAX_SUBDIVISION_DEPTH || (whole - halves).abs() <= allowance {
        knots.push(to);
        return;
    }
    push_cubic_knots(points, from, middle, depth + 1, knots);
    push_cubic_knots(points, middle, to, depth + 1, knots);
}

/// Four-point Gauss-Legendre nodes on `[-1, 1]`.
const GL4_NODES: [f64; 4] = [
    -0.861_136_311_594_052_6,
    -0.339_981_043_584_856_3,
    0.339_981_043_584_856_3,
    0.861_136_311_594_052_6,
];

/// Four-point Gauss-Legendre weights matching [`GL4_NODES`].
const GL4_WEIGHTS: [f64; 4] = [
    0.347_854_845_137_453_8,
    0.652_145_154_862_546_1,
    0.652_145_154_862_546_1,
    0.347_854_845_137_453_8,
];

fn cubic_interval_length(points: CubicPoints, from: f64, to: f64) -> f64 {
    let middle = 0.5 * (from + to);
    let half = 0.5 * (to - from);
    let mut total = 0.0;
    for (node, weight) in GL4_NODES.iter().zip(GL4_WEIGHTS) {
        let t = middle + half * node;
        total += weight * length(cubic_derivative(points, t));
    }
    total * half
}

fn cubic_derivative(points: CubicPoints, t: f64) -> Vec2 {
    let CubicPoints { p0, p1, p2, p3 } = points;
    let one_minus = 1.0 - t;
    let a = one_minus * one_minus * 3.0;
    let b = one_minus * t * 6.0;
    let c = t * t * 3.0;
    Vec2::new(
        a * (p1.x - p0.x) + b * (p2.x - p1.x) + c * (p3.x - p2.x),
        a * (p1.y - p0.y) + b * (p2.y - p1.y) + c * (p3.y - p2.y),
    )
}

fn cubic_point(points: CubicPoints, t: f64) -> Vec2 {
    let CubicPoints { p0, p1, p2, p3 } = points;
    let one_minus = 1.0 - t;
    let a = one_minus * one_minus * one_minus;
    let b = one_minus * one_minus * t * 3.0;
    let c = one_minus * t * t * 3.0;
    let d = t * t * t;
    Vec2::new(
        a * p0.x + b * p1.x + c * p2.x + d * p3.x,
        a * p0.y + b * p1.y + c * p2.y + d * p3.y,
    )
}

fn lerp(from: Vec2, to: Vec2, t: f64) -> Vec2 {
    Vec2::new(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t)
}

fn sub(a: Vec2, b: Vec2) -> Vec2 {
    Vec2::new(a.x - b.x, a.y - b.y)
}

fn dot(a: Vec2, b: Vec2) -> f64 {
    a.x * b.x + a.y * b.y
}

fn length(value: Vec2) -> f64 {
    dot(value, value).sqrt()
}

fn distance(a: Vec2, b: Vec2) -> f64 {
    length(sub(a, b))
}

fn unit(value: Vec2) -> Option<Vec2> {
    let magnitude = length(value);
    if magnitude > PATH_MIN_TANGENT_SPEED && magnitude.is_finite() {
        Some(Vec2::new(value.x / magnitude, value.y / magnitude))
    } else {
        None
    }
}

fn same_point(a: Vec2, b: Vec2) -> bool {
    distance(a, b) <= PATH_ZERO_LENGTH_EPSILON
}
