//! Deterministic balance comparison between the projected center of mass and
//! the support region in evaluated world poses.
//!
//! The projected center of mass comes from [`evaluate_center_of_mass`] over the
//! document's assigned segment masses and the supplied [`NodeSample`]s. The
//! support region comes from the document's [`ContactPointKind::Support`]
//! points resolved by [`contact_points_in`]. Only support points define the
//! region; contact points are still validated by the shared resolver.
//!
//! In two dimensions the support region is the convex hull of the evaluated
//! support points: a point for one support, a segment for two or more collinear
//! supports, and a counter-clockwise polygon otherwise. The relation is
//! [`BalanceRelation::Inside`] for a supported center, [`BalanceRelation::Boundary`]
//! on the support boundary (within [`BALANCE_BOUNDARY_EPSILON`], including a
//! single support point or a support segment), and [`BalanceRelation::Outside`]
//! otherwise. `signed_distance` is positive inside, zero on the boundary and
//! negative outside.
//!
//! # Axis convention and projection
//!
//! Document world coordinates are Y-up with +X right and +Y up. Gravity is
//! vertical downward along -Y; the schema and documents carry no gravity field,
//! so balance uses this fixed convention. The support hull is projected onto the
//! horizontal X axis: a center directly above a support is supported when its X
//! lies strictly inside the hull's X extent, boundary when its X touches that
//! extent edge, and outside otherwise. A downward-supporting ray stops at the
//! hull, so a center below its supports is outside rather than supported.
//!
//! Existing two-dimensional hull behavior is preserved when the center already
//! lies strictly inside a full-dimensional hull or on the hull boundary: those
//! repeated tests keep their hull relation and distance. When the center lies
//! outside the hull, the vertical projected comparison decides whether it is
//! supported from above. For the feet at `(-1, 0)` and `(1, 0)`, centers `(0, 3)`,
//! `(2, 3)` and `(1, 3)` classify as inside, outside and boundary respectively.

use std::fmt;

use avengine_animator_schema::{AnimDocument, ClipId, ContactPointId, Vec2};

use crate::{
    CenterOfMass, CenterOfMassError, ContactPointError, ContactPointWorld, NodeSample, SampleError,
    contact_points_in, evaluate_center_of_mass, sample_skeleton,
};

/// Distance at or below which a center lying on the support hull is treated as
/// on its boundary rather than strictly inside or outside.
pub const BALANCE_BOUNDARY_EPSILON: f64 = 1e-9;

/// Relation of the projected center of mass to the support region.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BalanceRelation {
    /// The center is strictly inside a full-dimensional support polygon.
    Inside,
    /// The center lies on the support boundary or on a degenerate point/segment
    /// support region.
    Boundary,
    /// The center lies outside the support region.
    Outside,
}

/// Balance evaluation for one evaluated skeleton pose.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BalanceReport {
    /// Resolved segment center of mass whose `center` is compared.
    pub center_of_mass: CenterOfMass,
    /// Evaluated support points in document order.
    pub support_points: Vec<ContactPointWorld>,
    /// Convex hull of the evaluated support points in counter-clockwise order.
    /// One point yields one vertex and collinear supports yield two endpoints.
    pub support_region: Vec<Vec2>,
    /// Whether the projected center of mass is inside, on or outside the region.
    pub relation: BalanceRelation,
    /// Signed distance to the support region: positive inside, zero on the
    /// boundary and negative outside. Inside a hull it is the two-dimensional
    /// hull distance; for a vertically projected center it is the horizontal
    /// margin to the hull's X extent, and outside it is the horizontal gap or,
    /// when the supports are above the center, the vertical gap to the hull.
    pub signed_distance: f64,
}

/// Why balance could not be evaluated.
#[derive(Clone, Debug, PartialEq)]
pub enum BalanceError {
    /// Segment masses could not be evaluated.
    CenterOfMass(CenterOfMassError),
    /// Contact or support points could not be resolved.
    ContactPoint(ContactPointError),
    /// The skeleton could not be sampled at the requested clip time.
    Sample(SampleError),
    /// The document has no support points, so no support region exists.
    NoSupportPoints,
    /// An evaluated support point is not finite.
    NonFiniteSupportPoint { point: ContactPointId },
    /// The support hull or signed distance is not finite.
    NonFiniteResult,
}

impl fmt::Display for BalanceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::CenterOfMass(error) => write!(f, "balance center of mass failed: {error}"),
            Self::ContactPoint(error) => write!(f, "balance support points failed: {error}"),
            Self::Sample(error) => write!(f, "balance sampling failed: {error}"),
            Self::NoSupportPoints => write!(f, "document has no support points"),
            Self::NonFiniteSupportPoint { point } => {
                write!(
                    f,
                    "support point {point:?} evaluated to a non-finite world position"
                )
            }
            Self::NonFiniteResult => write!(f, "balance result is not finite"),
        }
    }
}

impl std::error::Error for BalanceError {}

impl From<CenterOfMassError> for BalanceError {
    fn from(value: CenterOfMassError) -> Self {
        Self::CenterOfMass(value)
    }
}

impl From<ContactPointError> for BalanceError {
    fn from(value: ContactPointError) -> Self {
        Self::ContactPoint(value)
    }
}

impl From<SampleError> for BalanceError {
    fn from(value: SampleError) -> Self {
        Self::Sample(value)
    }
}

/// Compare the projected center of mass with the support region using already
/// evaluated node samples.
///
/// This composes [`evaluate_center_of_mass`] and [`contact_points_in`] without
/// resampling the skeleton, so callers holding constrained or modifier-stack
/// worlds compare exactly those evaluated poses.
pub fn evaluate_balance(
    document: &AnimDocument,
    nodes: &[NodeSample],
) -> Result<BalanceReport, BalanceError> {
    let center_of_mass = evaluate_center_of_mass(document, nodes)?;
    let resolved = contact_points_in(document, nodes)?;
    let support_points: Vec<ContactPointWorld> = resolved
        .into_iter()
        .filter(ContactPointWorld::is_support)
        .collect();
    if support_points.is_empty() {
        return Err(BalanceError::NoSupportPoints);
    }
    for point in &support_points {
        if !point.world.is_finite() {
            return Err(BalanceError::NonFiniteSupportPoint {
                point: point.id.clone(),
            });
        }
    }
    let support_region = convex_hull(
        &support_points
            .iter()
            .map(|point| point.world)
            .collect::<Vec<_>>(),
    );
    if support_region.is_empty() || support_region.iter().any(|point| !point.is_finite()) {
        return Err(BalanceError::NonFiniteResult);
    }
    let (relation, signed_distance) = classify_center(center_of_mass.center, &support_region)?;
    Ok(BalanceReport {
        center_of_mass,
        support_points,
        support_region,
        relation,
        signed_distance,
    })
}

/// Sample one clip time and compare its evaluated center of mass with its
/// support region.
///
/// Sampling uses [`sample_skeleton`], the same base-pose, clip-track and
/// forward-kinematics path as [`crate::contact_points_at`]. Call
/// [`evaluate_balance`] with `sample.nodes` to include the modifier stack.
pub fn evaluate_balance_at(
    document: &AnimDocument,
    clip: Option<&ClipId>,
    time_s: f64,
) -> Result<BalanceReport, BalanceError> {
    let nodes = sample_skeleton(document, clip, time_s)?;
    evaluate_balance(document, &nodes)
}

fn classify_center(center: Vec2, hull: &[Vec2]) -> Result<(BalanceRelation, f64), BalanceError> {
    let direct = classify_direct(center, hull)?;
    if direct.0 != BalanceRelation::Outside {
        return Ok(direct);
    }
    let min_x = hull
        .iter()
        .map(|point| point.x)
        .fold(f64::INFINITY, f64::min);
    let max_x = hull
        .iter()
        .map(|point| point.x)
        .fold(f64::NEG_INFINITY, f64::max);
    if !min_x.is_finite() || !max_x.is_finite() {
        return Err(BalanceError::NonFiniteResult);
    }
    if center.x < min_x - BALANCE_BOUNDARY_EPSILON {
        let gap = min_x - center.x;
        if !gap.is_finite() {
            return Err(BalanceError::NonFiniteResult);
        }
        return Ok((BalanceRelation::Outside, -gap));
    }
    if center.x > max_x + BALANCE_BOUNDARY_EPSILON {
        let gap = center.x - max_x;
        if !gap.is_finite() {
            return Err(BalanceError::NonFiniteResult);
        }
        return Ok((BalanceRelation::Outside, -gap));
    }
    let Some(lowest_y) = lowest_hull_y_at_x(hull, center.x) else {
        return Ok(direct);
    };
    if lowest_y > center.y + BALANCE_BOUNDARY_EPSILON {
        let gap = lowest_y - center.y;
        if !gap.is_finite() {
            return Err(BalanceError::NonFiniteResult);
        }
        return Ok((BalanceRelation::Outside, -gap));
    }
    if center.x - min_x <= BALANCE_BOUNDARY_EPSILON
        || max_x - center.x <= BALANCE_BOUNDARY_EPSILON
    {
        return Ok((BalanceRelation::Boundary, 0.0));
    }
    let margin = (center.x - min_x).min(max_x - center.x);
    if !margin.is_finite() {
        return Err(BalanceError::NonFiniteResult);
    }
    Ok((BalanceRelation::Inside, margin))
}

fn classify_direct(center: Vec2, hull: &[Vec2]) -> Result<(BalanceRelation, f64), BalanceError> {
    if hull.is_empty() {
        return Err(BalanceError::NonFiniteResult);
    }
    if hull.len() == 1 {
        let distance = distance(center, hull[0]);
        if !distance.is_finite() {
            return Err(BalanceError::NonFiniteResult);
        }
        return Ok(if distance <= BALANCE_BOUNDARY_EPSILON {
            (BalanceRelation::Boundary, 0.0)
        } else {
            (BalanceRelation::Outside, -distance)
        });
    }
    if hull.len() == 2 {
        let distance = distance_to_segment(center, hull[0], hull[1]);
        if !distance.is_finite() {
            return Err(BalanceError::NonFiniteResult);
        }
        return Ok(if distance <= BALANCE_BOUNDARY_EPSILON {
            (BalanceRelation::Boundary, 0.0)
        } else {
            (BalanceRelation::Outside, -distance)
        });
    }

    let mut inside = true;
    let mut nearest = f64::INFINITY;
    let count = hull.len();
    for index in 0..count {
        let start = hull[index];
        let end = hull[(index + 1) % count];
        nearest = nearest.min(distance_to_segment(center, start, end));
        let edge = Vec2::new(end.x - start.x, end.y - start.y);
        let length = edge.x.hypot(edge.y);
        if length == 0.0 {
            continue;
        }
        let cross = edge.x * (center.y - start.y) - edge.y * (center.x - start.x);
        if cross < -BALANCE_BOUNDARY_EPSILON * length {
            inside = false;
        }
    }
    if !nearest.is_finite() {
        return Err(BalanceError::NonFiniteResult);
    }
    if nearest <= BALANCE_BOUNDARY_EPSILON {
        return Ok((BalanceRelation::Boundary, 0.0));
    }
    if inside {
        Ok((BalanceRelation::Inside, nearest))
    } else {
        Ok((BalanceRelation::Outside, -nearest))
    }
}

fn lowest_hull_y_at_x(hull: &[Vec2], x: f64) -> Option<f64> {
    if hull.len() == 1 {
        return ((hull[0].x - x).abs() <= BALANCE_BOUNDARY_EPSILON).then_some(hull[0].y);
    }
    let mut lowest = f64::INFINITY;
    let count = hull.len();
    for index in 0..count {
        let a = hull[index];
        let b = hull[(index + 1) % count];
        if a.x == b.x {
            if (a.x - x).abs() <= BALANCE_BOUNDARY_EPSILON {
                lowest = lowest.min(a.y).min(b.y);
            }
            continue;
        }
        let (left, right) = if a.x < b.x { (a, b) } else { (b, a) };
        if x < left.x - BALANCE_BOUNDARY_EPSILON || x > right.x + BALANCE_BOUNDARY_EPSILON {
            continue;
        }
        let t = ((x - left.x) / (right.x - left.x)).clamp(0.0, 1.0);
        lowest = lowest.min(left.y + t * (right.y - left.y));
    }
    lowest.is_finite().then_some(lowest)
}

fn convex_hull(points: &[Vec2]) -> Vec<Vec2> {
    let mut sorted = points.to_vec();
    sorted.sort_by(|a, b| a.x.total_cmp(&b.x).then(a.y.total_cmp(&b.y)));
    sorted.dedup_by(|a, b| a.x == b.x && a.y == b.y);
    if sorted.len() <= 2 {
        return sorted;
    }
    let mut lower: Vec<Vec2> = Vec::with_capacity(sorted.len());
    for &point in &sorted {
        while lower.len() >= 2
            && cross_product(lower[lower.len() - 2], lower[lower.len() - 1], point) <= 0.0
        {
            lower.pop();
        }
        lower.push(point);
    }
    let mut upper: Vec<Vec2> = Vec::with_capacity(sorted.len());
    for &point in sorted.iter().rev() {
        while upper.len() >= 2
            && cross_product(upper[upper.len() - 2], upper[upper.len() - 1], point) <= 0.0
        {
            upper.pop();
        }
        upper.push(point);
    }
    lower.pop();
    upper.pop();
    lower.extend(upper);
    lower
}

fn cross_product(origin: Vec2, a: Vec2, b: Vec2) -> f64 {
    (a.x - origin.x) * (b.y - origin.y) - (a.y - origin.y) * (b.x - origin.x)
}

fn distance(a: Vec2, b: Vec2) -> f64 {
    (a.x - b.x).hypot(a.y - b.y)
}

fn distance_to_segment(point: Vec2, start: Vec2, end: Vec2) -> f64 {
    let dx = end.x - start.x;
    let dy = end.y - start.y;
    let length_squared = dx * dx + dy * dy;
    if length_squared == 0.0 {
        return distance(point, start);
    }
    let t =
        (((point.x - start.x) * dx + (point.y - start.y) * dy) / length_squared).clamp(0.0, 1.0);
    let projected = Vec2::new(start.x + t * dx, start.y + t * dy);
    distance(point, projected)
}
