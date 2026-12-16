//! Pure, deterministic contour extraction from an alpha coverage mask.
//!
//! The extractor takes a raw rectangular grid of coverage values and a
//! threshold. It knows nothing about attachments, textures, pivots or the
//! document format, so its output can feed any downstream consumer that wants
//! closed polygons, including a future triangulator.
//!
//! Solid coverage is binary: a pixel is solid when its coverage is finite, in
//! `0.0..=1.0` and greater than or equal to the threshold. Contours are traced
//! on the pixel-corner lattice with the solid side kept on the right, so every
//! outer contour has positive shoelace area and every hole has negative
//! shoelace area. Solid regions use 4-connectivity: pixels that touch only at a
//! corner form separate contours, while an empty region pinched at a corner
//! becomes one hole contour that visits the pinch corner twice. See
//! `ALPHA_CONTOURS.md` in this crate for the exact contract, limits and
//! limitations.

use std::fmt;

/// Largest accepted mask width or height in pixels.
pub const MAX_ALPHA_MASK_DIMENSION: u32 = 8192;
/// Largest accepted total pixel count, which bounds tracing memory.
pub const MAX_ALPHA_MASK_PIXELS: u64 = 16_777_216;

/// Default coverage threshold used by [`ContourOptions::default`].
pub const DEFAULT_ALPHA_CONTOUR_THRESHOLD: f32 = 0.5;

/// A rectangular grid of coverage values in row-major order.
///
/// `coverage` holds `width * height` values, each finite and in `0.0..=1.0`.
/// Constructing one validates the shape and every value once, so tracing never
/// has to inspect coverage for finiteness again.
#[derive(Clone, Debug, PartialEq)]
pub struct AlphaMask {
    width: u32,
    height: u32,
    coverage: Vec<f32>,
}

impl AlphaMask {
    /// Validate and wrap a coverage grid.
    ///
    /// # Errors
    ///
    /// Returns [`AlphaContourError`] for a zero or oversized dimension, an
    /// oversized pixel count, a coverage length mismatch, or a coverage value
    /// that is non-finite or outside `0.0..=1.0`.
    pub fn new(width: u32, height: u32, coverage: Vec<f32>) -> Result<Self, AlphaContourError> {
        if width == 0 || height == 0 {
            return Err(AlphaContourError::ZeroDimension { width, height });
        }
        if width > MAX_ALPHA_MASK_DIMENSION || height > MAX_ALPHA_MASK_DIMENSION {
            return Err(AlphaContourError::DimensionTooLarge { width, height });
        }
        let pixel_count = u64::from(width) * u64::from(height);
        if pixel_count > MAX_ALPHA_MASK_PIXELS {
            return Err(AlphaContourError::PixelCountTooLarge { width, height });
        }
        let expected = pixel_count as usize;
        if coverage.len() != expected {
            return Err(AlphaContourError::CoverageLengthMismatch {
                expected,
                actual: coverage.len(),
            });
        }
        for (index, value) in coverage.iter().enumerate() {
            if !value.is_finite() {
                return Err(AlphaContourError::NonFiniteCoverage { index });
            }
            if !(0.0..=1.0).contains(value) {
                return Err(AlphaContourError::CoverageOutOfRange {
                    index,
                    value: *value,
                });
            }
        }
        Ok(Self {
            width,
            height,
            coverage,
        })
    }

    /// Mask width in pixels.
    #[must_use]
    pub const fn width(&self) -> u32 {
        self.width
    }

    /// Mask height in pixels.
    #[must_use]
    pub const fn height(&self) -> u32 {
        self.height
    }

    /// Row-major coverage values.
    #[must_use]
    pub fn coverage(&self) -> &[f32] {
        &self.coverage
    }

    /// Coverage of one pixel, or `None` when the coordinates are outside the
    /// mask.
    #[must_use]
    pub fn pixel(&self, x: u32, y: u32) -> Option<f32> {
        if x >= self.width || y >= self.height {
            return None;
        }
        let index = y as usize * self.width as usize + x as usize;
        self.coverage.get(index).copied()
    }

    /// Number of pixels at or above `threshold`, with the same validation rules
    /// as [`trace_alpha_contours`].
    ///
    /// # Errors
    ///
    /// Returns [`AlphaContourError`] when the threshold is not finite or is
    /// outside `0.0..=1.0`.
    pub fn solid_pixel_count(&self, threshold: f32) -> Result<usize, AlphaContourError> {
        validate_threshold(threshold)?;
        Ok(self
            .coverage
            .iter()
            .filter(|value| **value >= threshold)
            .count())
    }
}

/// Threshold and future tuning inputs for contour extraction.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ContourOptions {
    /// A pixel is solid when its coverage is greater than or equal to this
    /// value. Must be finite and in `0.0..=1.0`.
    pub threshold: f32,
}

impl ContourOptions {
    /// Validate explicit options.
    ///
    /// # Errors
    ///
    /// Returns [`AlphaContourError::NonFiniteThreshold`] or
    /// [`AlphaContourError::ThresholdOutOfRange`] for an unusable threshold.
    pub fn new(threshold: f32) -> Result<Self, AlphaContourError> {
        validate_threshold(threshold)?;
        Ok(Self { threshold })
    }
}

impl Default for ContourOptions {
    fn default() -> Self {
        Self {
            threshold: DEFAULT_ALPHA_CONTOUR_THRESHOLD,
        }
    }
}

/// One vertex on the pixel-corner lattice.
///
/// Coordinates run `0..=width` and `0..=height` with `+x` right and `+y` down,
/// so a vertex is an exact integer corner rather than a pixel centre. A contour
/// never repeats its first vertex at the end.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct ContourVertex {
    pub x: u32,
    pub y: u32,
}

impl ContourVertex {
    /// Build a vertex on the pixel-corner lattice.
    #[must_use]
    pub const fn new(x: u32, y: u32) -> Self {
        Self { x, y }
    }

    /// Vertex coordinates as `f64`, exactly representable for every allowed
    /// mask size.
    #[must_use]
    pub fn as_f64(self) -> [f64; 2] {
        [f64::from(self.x), f64::from(self.y)]
    }
}

/// Traversal direction of a closed contour.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Winding {
    /// Positive shoelace area; with `+y` down this looks clockwise on screen.
    /// Outer contours always use this winding.
    Clockwise,
    /// Negative shoelace area; hole contours always use this winding.
    CounterClockwise,
}

impl Winding {
    /// Whether this winding is [`Winding::Clockwise`].
    #[must_use]
    pub const fn is_clockwise(self) -> bool {
        matches!(self, Self::Clockwise)
    }

    /// Stable lower-case name for diagnostics.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Clockwise => "clockwise",
            Self::CounterClockwise => "counter_clockwise",
        }
    }
}

/// One closed contour of the solid region.
///
/// Vertices are ordered along the contour and the first vertex is implicit at
/// the end of the list. Because the solid region stays on the right of the
/// traversal, outer contours have positive [`AlphaContour::signed_area`] and
/// holes have negative signed area.
#[derive(Clone, Debug, PartialEq)]
pub struct AlphaContour {
    vertices: Vec<ContourVertex>,
    signed_area: f64,
}

impl AlphaContour {
    /// Ordered vertices of the closed contour; the closing edge runs from the
    /// last vertex back to the first.
    #[must_use]
    pub fn vertices(&self) -> &[ContourVertex] {
        &self.vertices
    }

    /// Number of vertices, which is also the number of edges.
    #[must_use]
    pub fn vertex_count(&self) -> usize {
        self.vertices.len()
    }

    /// Shoelace area in square pixels. Positive for outer contours, negative
    /// for holes.
    #[must_use]
    pub fn signed_area(&self) -> f64 {
        self.signed_area
    }

    /// Absolute area in square pixels.
    #[must_use]
    pub fn area(&self) -> f64 {
        self.signed_area.abs()
    }

    /// Traversal winding derived from the signed area sign.
    #[must_use]
    pub fn winding(&self) -> Winding {
        if self.signed_area < 0.0 {
            Winding::CounterClockwise
        } else {
            Winding::Clockwise
        }
    }

    /// Whether this contour encloses empty space inside a solid region.
    #[must_use]
    pub fn is_hole(&self) -> bool {
        self.winding() == Winding::CounterClockwise
    }

    #[cfg(test)]
    pub(crate) fn from_vertices(vertices: Vec<ContourVertex>) -> Self {
        let signed_area = shoelace_area(&vertices);
        Self {
            vertices,
            signed_area,
        }
    }
}

/// Deterministic contour set in trace order.
///
/// Trace order is row-major over the pixel-corner lattice with the fixed
/// direction order right, down, left, up. It depends only on the mask and the
/// threshold, never on hashing or allocation addresses.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AlphaContourSet {
    contours: Vec<AlphaContour>,
}

impl AlphaContourSet {
    /// Contours in trace order.
    #[must_use]
    pub fn contours(&self) -> &[AlphaContour] {
        &self.contours
    }

    /// Number of contours, outer and holes together.
    #[must_use]
    pub fn len(&self) -> usize {
        self.contours.len()
    }

    /// Whether no solid pixel reached the threshold.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.contours.is_empty()
    }

    /// Number of outer contours, one per 4-connected solid island or per
    /// island reached through the outer border.
    #[must_use]
    pub fn outer_count(&self) -> usize {
        self.contours.iter().filter(|c| !c.is_hole()).count()
    }

    /// Number of hole contours.
    #[must_use]
    pub fn hole_count(&self) -> usize {
        self.contours.iter().filter(|c| c.is_hole()).count()
    }

    /// Sum of every contour's signed area, which cancels holes and equals the
    /// solid area in square pixels for a non-self-touching mask.
    #[must_use]
    pub fn total_signed_area(&self) -> f64 {
        self.contours.iter().map(AlphaContour::signed_area).sum()
    }

    /// Iterate over contours in trace order.
    pub fn iter(&self) -> std::slice::Iter<'_, AlphaContour> {
        self.contours.iter()
    }

    #[cfg(test)]
    pub(crate) fn from_contours(contours: Vec<AlphaContour>) -> Self {
        Self { contours }
    }
}

/// Rejection reasons for [`AlphaMask::new`], [`ContourOptions::new`] and
/// [`trace_alpha_contours`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum AlphaContourError {
    /// Width or height is zero.
    ZeroDimension { width: u32, height: u32 },
    /// Width or height exceeds [`MAX_ALPHA_MASK_DIMENSION`].
    DimensionTooLarge { width: u32, height: u32 },
    /// The total pixel count would exceed [`MAX_ALPHA_MASK_PIXELS`].
    PixelCountTooLarge { width: u32, height: u32 },
    /// The coverage slice length does not match `width * height`.
    CoverageLengthMismatch { expected: usize, actual: usize },
    /// A coverage value is NaN or infinite.
    NonFiniteCoverage { index: usize },
    /// A coverage value is outside `0.0..=1.0`.
    CoverageOutOfRange { index: usize, value: f32 },
    /// The threshold is NaN or infinite.
    NonFiniteThreshold { threshold: f32 },
    /// The threshold is outside `0.0..=1.0`.
    ThresholdOutOfRange { threshold: f32 },
    /// The traced boundary had no continuation. This cannot happen for a
    /// validated mask and exists only as a defensive invariant.
    InconsistentBoundary { x: u32, y: u32 },
}

impl fmt::Display for AlphaContourError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ZeroDimension { width, height } => {
                write!(f, "mask dimensions {width}x{height} must be nonzero")
            }
            Self::DimensionTooLarge { width, height } => write!(
                f,
                "mask dimensions {width}x{height} exceed {}",
                MAX_ALPHA_MASK_DIMENSION
            ),
            Self::PixelCountTooLarge { width, height } => write!(
                f,
                "mask {width}x{height} exceeds {MAX_ALPHA_MASK_PIXELS} pixels"
            ),
            Self::CoverageLengthMismatch { expected, actual } => {
                write!(
                    f,
                    "coverage length {actual} does not match expected {expected}"
                )
            }
            Self::NonFiniteCoverage { index } => {
                write!(f, "coverage at index {index} must be finite")
            }
            Self::CoverageOutOfRange { index, value } => {
                write!(
                    f,
                    "coverage at index {index} value {value} must be in 0..=1"
                )
            }
            Self::NonFiniteThreshold { threshold } => {
                write!(f, "threshold {threshold} must be finite")
            }
            Self::ThresholdOutOfRange { threshold } => {
                write!(f, "threshold {threshold} must be in 0..=1")
            }
            Self::InconsistentBoundary { x, y } => {
                write!(f, "boundary at vertex ({x}, {y}) has no continuation")
            }
        }
    }
}

impl std::error::Error for AlphaContourError {}

/// Trace every closed contour of the solid region.
///
/// Solid pixels are those whose coverage is greater than or equal to
/// `options.threshold`. The result is empty when no pixel is solid. Every
/// contour is a closed walk on the pixel-corner lattice with the solid side on
/// the right, and the whole function is deterministic: the same mask and
/// options always produce the same vertices in the same order.
///
/// # Errors
///
/// Returns [`AlphaContourError`] for an unusable threshold. The mask itself was
/// validated when it was built, so no coverage value can fail here.
pub fn trace_alpha_contours(
    mask: &AlphaMask,
    options: ContourOptions,
) -> Result<AlphaContourSet, AlphaContourError> {
    validate_threshold(options.threshold)?;
    let width = mask.width as usize;
    let height = mask.height as usize;
    let solid: Vec<bool> = mask
        .coverage
        .iter()
        .map(|value| *value >= options.threshold)
        .collect();
    trace_solid(&solid, width, height)
}

fn validate_threshold(threshold: f32) -> Result<(), AlphaContourError> {
    if !threshold.is_finite() {
        return Err(AlphaContourError::NonFiniteThreshold { threshold });
    }
    if !(0.0..=1.0).contains(&threshold) {
        return Err(AlphaContourError::ThresholdOutOfRange { threshold });
    }
    Ok(())
}

// Direction codes on the pixel-corner lattice, in the fixed scan order used for
// trace starts and for the right-turn rule at a vertex.
const DIR_RIGHT: u8 = 0;
const DIR_DOWN: u8 = 1;
const DIR_LEFT: u8 = 2;
const DIR_UP: u8 = 3;
const DIRECTION_COUNT: usize = 4;

const fn step(dir: u8) -> (usize, usize) {
    match dir {
        DIR_RIGHT => (1, 0),
        DIR_DOWN => (0, 1),
        DIR_LEFT => (usize::MAX, 0),
        _ => (0, usize::MAX),
    }
}

const fn turn_right(dir: u8) -> u8 {
    (dir + 1) % 4
}

const fn turn_left(dir: u8) -> u8 {
    (dir + 3) % 4
}

const fn bit(dir: u8) -> u8 {
    1 << dir
}

/// Trace the boundary of a binary solid grid.
///
/// `solid` is row-major with `width * height` entries. Both `width` and
/// `height` are nonzero and bounded by [`MAX_ALPHA_MASK_DIMENSION`], so the
/// corner and edge counts are bounded as well.
fn trace_solid(
    solid: &[bool],
    width: usize,
    height: usize,
) -> Result<AlphaContourSet, AlphaContourError> {
    debug_assert_eq!(solid.len(), width * height);
    let stride = width + 1;
    let corner_count = stride * (height + 1);

    // One byte of outgoing-edge bits per pixel corner and one byte of visited
    // bits per corner: at most two bytes per corner, bounded by the mask size.
    let mut outgoing = vec![0u8; corner_count];
    let width_i = width as i64;
    let height_i = height as i64;
    for j in 0..=height_i {
        for i in 0..=width_i {
            let mut mask = 0u8;
            // Right edge from (i, j) to (i + 1, j): solid below, empty above.
            if solid_at(solid, width_i, height_i, i, j)
                && !solid_at(solid, width_i, height_i, i, j - 1)
            {
                mask |= bit(DIR_RIGHT);
            }
            // Down edge from (i, j) to (i, j + 1): solid left, empty right.
            if solid_at(solid, width_i, height_i, i - 1, j)
                && !solid_at(solid, width_i, height_i, i, j)
            {
                mask |= bit(DIR_DOWN);
            }
            // Left edge from (i, j) to (i - 1, j): solid above, empty below.
            if solid_at(solid, width_i, height_i, i - 1, j - 1)
                && !solid_at(solid, width_i, height_i, i - 1, j)
            {
                mask |= bit(DIR_LEFT);
            }
            // Up edge from (i, j) to (i, j - 1): solid right, empty left.
            if solid_at(solid, width_i, height_i, i, j - 1)
                && !solid_at(solid, width_i, height_i, i - 1, j - 1)
            {
                mask |= bit(DIR_UP);
            }
            outgoing[j as usize * stride + i as usize] = mask;
        }
    }

    let mut visited = vec![0u8; corner_count];
    let mut contours = Vec::new();
    for corner in 0..corner_count {
        for dir in 0..DIRECTION_COUNT as u8 {
            if outgoing[corner] & bit(dir) == 0 || visited[corner] & bit(dir) != 0 {
                continue;
            }
            let contour = walk_contour(&outgoing, &mut visited, stride, corner, dir)?;
            contours.push(contour);
        }
    }
    Ok(AlphaContourSet { contours })
}

/// Follow one directed boundary edge until it returns to its start.
fn walk_contour(
    outgoing: &[u8],
    visited: &mut [u8],
    stride: usize,
    start_corner: usize,
    start_dir: u8,
) -> Result<AlphaContour, AlphaContourError> {
    let mut vertices = Vec::new();
    let mut corner = start_corner;
    let mut dir = start_dir;
    loop {
        visited[corner] |= bit(dir);
        let i = corner % stride;
        let j = corner / stride;
        vertices.push(ContourVertex::new(i as u32, j as u32));

        let (dx, dy) = step(dir);
        let next_i = if dx == usize::MAX {
            i.checked_sub(1)
                .ok_or(AlphaContourError::InconsistentBoundary {
                    x: i as u32,
                    y: j as u32,
                })?
        } else {
            i + dx
        };
        let next_j = if dy == usize::MAX {
            j.checked_sub(1)
                .ok_or(AlphaContourError::InconsistentBoundary {
                    x: i as u32,
                    y: j as u32,
                })?
        } else {
            j + dy
        };
        let next_corner = next_j * stride + next_i;

        // Keep the solid region on the right: prefer the sharpest right turn,
        // then straight on, then a left turn. The pinch case needs the right
        // turn first so that corner-connected solid pixels stay separate.
        let mut next_dir = turn_right(dir);
        for _ in 0..DIRECTION_COUNT - 1 {
            if outgoing[next_corner] & bit(next_dir) != 0 {
                break;
            }
            next_dir = turn_left(next_dir);
        }
        if outgoing[next_corner] & bit(next_dir) == 0 {
            return Err(AlphaContourError::InconsistentBoundary {
                x: next_i as u32,
                y: next_j as u32,
            });
        }

        corner = next_corner;
        dir = next_dir;
        if corner == start_corner && dir == start_dir {
            let vertices = simplify_collinear(vertices);
            let signed_area = shoelace_area(&vertices);
            return Ok(AlphaContour {
                vertices,
                signed_area,
            });
        }
    }
}

/// Solid test with out-of-bounds coordinates treated as empty.
fn solid_at(solid: &[bool], width: i64, height: i64, x: i64, y: i64) -> bool {
    if x < 0 || y < 0 || x >= width || y >= height {
        return false;
    }
    solid[y as usize * width as usize + x as usize]
}

/// Drop vertices that continue an axis-aligned run without turning, so a
/// rectangle keeps four corners instead of one vertex per unit edge. Corner
/// contacts survive because the traversal turns there, which is what lets a
/// pinched hole visit the pinch corner twice.
fn simplify_collinear(vertices: Vec<ContourVertex>) -> Vec<ContourVertex> {
    if vertices.len() < 3 {
        return vertices;
    }
    let count = vertices.len();
    let mut simplified = Vec::with_capacity(count);
    for index in 0..count {
        let previous = vertices[(index + count - 1) % count];
        let current = vertices[index];
        let next = vertices[(index + 1) % count];
        let incoming = (
            i64::from(current.x) - i64::from(previous.x),
            i64::from(current.y) - i64::from(previous.y),
        );
        let outgoing = (
            i64::from(next.x) - i64::from(current.x),
            i64::from(next.y) - i64::from(current.y),
        );
        if incoming != outgoing {
            simplified.push(current);
        }
    }
    simplified
}

/// Half the shoelace sum, in square pixels. Coordinates are exact integers, so
/// the result is exact for every allowed mask size.
fn shoelace_area(vertices: &[ContourVertex]) -> f64 {
    if vertices.is_empty() {
        return 0.0;
    }
    let mut sum = 0.0f64;
    for (index, current) in vertices.iter().enumerate() {
        let next = vertices[(index + 1) % vertices.len()];
        sum += f64::from(current.x) * f64::from(next.y) - f64::from(next.x) * f64::from(current.y);
    }
    sum * 0.5
}
