//! Deterministic triangulation of traced alpha contours.
//!
//! The triangulator consumes an [`AlphaContourSet`] produced by
//! [`trace_alpha_contours`](crate::trace_alpha_contours). It validates the
//! rectilinear topology first, then decomposes the even-odd filled region into
//! axis-aligned vertical slabs. Each filled band is triangulated as a
//! conforming strip whose vertical sides are split at every neighboring band
//! endpoint on the shared slab boundary, so adjacent slabs always share the
//! same subdivided edges and never leave a T-junction. Concavity, separate
//! islands, holes and islands nested inside holes therefore all follow from one
//! deterministic rule, with no hashing-dependent ordering and no new
//! dependency.
//!
//! Self-touching contours, self-intersections, overlapping or partially
//! touching contours and mis-nested windings are rejected with
//! [`AlphaTriangulationError`]. A rejected contour set never returns a partial
//! mesh, so a pinched hole cannot silently be filled or ignored. See
//! `ALPHA_TRIANGULATION.md` in this crate for the exact contract.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use crate::alpha_contours::{AlphaContour, AlphaContourSet, ContourVertex};

/// Largest accepted number of unique vertices in a triangulation.
///
/// The cap keeps mesh indices inside `u32` and bounds mesh allocation before a
/// pathological mask can exhaust memory.
pub const MAX_ALPHA_TRIANGULATION_VERTICES: usize = 65_536;

/// Largest accepted number of triangles in a triangulation.
///
/// A planar triangulation on at most [`MAX_ALPHA_TRIANGULATION_VERTICES`]
/// vertices needs fewer than twice that many triangles.
pub const MAX_ALPHA_TRIANGULATION_TRIANGLES: usize = 2 * MAX_ALPHA_TRIANGULATION_VERTICES;

/// Largest accepted total number of input contour vertices.
///
/// Topology validation compares contour edges and containment quadratically in
/// the input vertex count. Bounding the input keeps that work practical; a
/// contour set above the bound is rejected before validation starts.
pub const MAX_ALPHA_TRIANGULATION_INPUT_VERTICES: usize = 4_096;

/// Options controlling the density of an alpha contour triangulation.
///
/// The default preserves the original boundary-only conforming slab mesh.
/// Setting [`AlphaTriangulationOptions::grid_step`] to a non-zero pixel
/// distance refines the mesh on the integer pixel-corner lattice: every filled
/// grid cell is split into two positively wound triangles. Interior grid lines
/// add vertices inside solid regions for deformation, and all contour
/// coordinates remain grid lines so the silhouette, holes and winding stay
/// exact.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AlphaTriangulationOptions {
    /// Optional maximum spacing in pixels between interior grid lines.
    /// `None` keeps the boundary-only slab mesh. `Some(1)` is the finest mesh
    /// on the integer pixel-corner lattice; larger steps coarsen the grid.
    pub grid_step: Option<u32>,
}

impl AlphaTriangulationOptions {
    /// Boundary-only conforming slab mesh, equivalent to
    /// [`AlphaTriangulationOptions::default`].
    #[must_use]
    pub const fn boundary_only() -> Self {
        Self { grid_step: None }
    }

    /// Uniform grid mesh with interior lines at most `step` pixels apart.
    ///
    /// A step of zero is rejected by
    /// [`triangulate_alpha_contours_with_options`] with
    /// [`AlphaTriangulationError::InvalidGridStep`].
    #[must_use]
    pub const fn with_grid_step(step: u32) -> Self {
        Self {
            grid_step: Some(step),
        }
    }
}

/// A validated, deterministic triangle mesh covering the solid area of an
/// [`AlphaContourSet`].
///
/// Vertices are unique and ordered by their first deterministic appearance
/// while slabs are emitted. Triangles index into [`Self::vertices`] and are
/// always positively wound (`Winding::Clockwise` with `+y` down), matching
/// outer alpha contours.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AlphaTriangulation {
    vertices: Vec<ContourVertex>,
    triangles: Vec<[u32; 3]>,
}

impl AlphaTriangulation {
    /// Unique mesh vertices on the pixel-corner lattice.
    #[must_use]
    pub fn vertices(&self) -> &[ContourVertex] {
        &self.vertices
    }

    /// Triangle index triples, each wound positively in `+y` down space.
    #[must_use]
    pub fn triangles(&self) -> &[[u32; 3]] {
        &self.triangles
    }

    /// Number of triangles.
    #[must_use]
    pub fn triangle_count(&self) -> usize {
        self.triangles.len()
    }

    /// Whether the mesh has no triangles.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.triangles.is_empty()
    }

    /// The three vertices of one triangle in winding order, or `None` when the
    /// index is out of bounds.
    #[must_use]
    pub fn triangle_vertices(&self, index: usize) -> Option<[ContourVertex; 3]> {
        let triangle = *self.triangles.get(index)?;
        Some([
            self.vertices[triangle[0] as usize],
            self.vertices[triangle[1] as usize],
            self.vertices[triangle[2] as usize],
        ])
    }

    /// Signed area of every triangle summed together. Every emitted triangle
    /// is positively wound, so this equals the covered solid area in square
    /// pixels.
    #[must_use]
    pub fn signed_area(&self) -> f64 {
        self.triangles
            .iter()
            .map(|triangle| {
                let [a, b, c] = [
                    self.vertices[triangle[0] as usize],
                    self.vertices[triangle[1] as usize],
                    self.vertices[triangle[2] as usize],
                ];
                triangle_signed_area(a, b, c)
            })
            .sum()
    }

    /// Magnitude of the covered area in square pixels.
    #[must_use]
    pub fn area(&self) -> f64 {
        self.signed_area().abs()
    }
}

/// Rejection reasons for [`triangulate_alpha_contours`].
///
/// Every variant rejects the whole contour set; no partial mesh is returned.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AlphaTriangulationError {
    /// A contour has fewer than three vertices.
    TooFewVertices { contour: usize, vertices: usize },
    /// A contour visits the same vertex more than once, including a pinched
    /// hole that touches itself at a corner.
    RepeatedVertex {
        contour: usize,
        vertex: ContourVertex,
    },
    /// An edge is neither horizontal nor vertical. Only rectilinear alpha
    /// contours are accepted.
    NonAxisAlignedEdge { contour: usize, edge: usize },
    /// Two non-adjacent edges of one contour intersect or overlap.
    SelfIntersectingEdges {
        contour: usize,
        edge_a: usize,
        edge_b: usize,
    },
    /// A contour has zero enclosed area.
    DegenerateContour { contour: usize },
    /// A counter-clockwise ring has no containing outer ring, so it cannot be a
    /// hole of anything.
    UnparentedHole { contour: usize },
    /// A contour is directly nested in another contour with the same winding.
    /// Outer rings must be enclosed only by holes and holes only by outer
    /// rings (directly, in the geometric containment tree).
    InvalidNesting { contour: usize, parent: usize },
    /// Boundaries of two distinct contours cross, overlap or meet at a
    /// T-junction. An isolated shared corner between separate islands is
    /// allowed.
    OverlappingContours { first: usize, second: usize },
    /// A vertical slab crossed an odd number of horizontal boundary edges.
    UnbalancedBoundary { x: u32, crossings: usize },
    /// Two horizontal boundary edges coincide along the top or bottom of a
    /// slab after clustering, which would make a zero-area or duplicate band.
    CoincidentBoundary { x: u32, y: u32 },
    /// The contour set has more input vertices than topology validation accepts.
    TooComplex { vertices: usize, limit: usize },
    /// The mesh would need more unique vertices than allowed.
    TooManyVertices { limit: usize },
    /// The mesh would need more triangles than allowed.
    TooManyTriangles { limit: usize },
    /// A grid step of zero was requested; grid lines must be at least one
    /// pixel apart.
    InvalidGridStep,
}

impl fmt::Display for AlphaTriangulationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TooFewVertices { contour, vertices } => {
                write!(
                    f,
                    "contour {contour} has {vertices} vertices, need at least 3"
                )
            }
            Self::RepeatedVertex { contour, vertex } => write!(
                f,
                "contour {contour} revisits vertex ({}, {})",
                vertex.x, vertex.y
            ),
            Self::NonAxisAlignedEdge { contour, edge } => write!(
                f,
                "contour {contour} edge {edge} is not horizontal or vertical"
            ),
            Self::SelfIntersectingEdges {
                contour,
                edge_a,
                edge_b,
            } => write!(f, "contour {contour} edges {edge_a} and {edge_b} intersect"),
            Self::DegenerateContour { contour } => {
                write!(f, "contour {contour} encloses zero area")
            }
            Self::UnparentedHole { contour } => write!(
                f,
                "hole contour {contour} is not enclosed by an outer contour"
            ),
            Self::InvalidNesting { contour, parent } => write!(
                f,
                "contour {contour} is nested directly inside contour {parent} with the same winding"
            ),
            Self::OverlappingContours { first, second } => write!(
                f,
                "contours {first} and {second} cross, overlap or meet at a T-junction"
            ),
            Self::UnbalancedBoundary { x, crossings } => write!(
                f,
                "vertical slab starting at x={x} has {crossings} horizontal crossings"
            ),
            Self::CoincidentBoundary { x, y } => write!(
                f,
                "coincident horizontal boundaries at x={x}, y={y} form a degenerate band"
            ),
            Self::TooComplex { vertices, limit } => write!(
                f,
                "contour set has {vertices} input vertices, limit is {limit}"
            ),
            Self::TooManyVertices { limit } => {
                write!(f, "triangulation exceeds the vertex limit of {limit}")
            }
            Self::TooManyTriangles { limit } => {
                write!(f, "triangulation exceeds the triangle limit of {limit}")
            }
            Self::InvalidGridStep => write!(f, "triangulation grid step must be at least 1"),
        }
    }
}

impl std::error::Error for AlphaTriangulationError {}

/// Triangulate the solid region described by traced alpha contours.
///
/// The function validates every contour's winding and ordinary rectilinear
/// topology, checks that holes and islands are consistently nested, and
/// produces a deterministic mesh. Outer contours (`Winding::Clockwise`,
/// positive signed area) add fill; holes (`Winding::CounterClockwise`,
/// negative signed area) remove it. The result's [`AlphaTriangulation::area`]
/// equals [`AlphaContourSet::total_signed_area`] for a valid contour set.
///
/// # Errors
///
/// Returns [`AlphaTriangulationError`] for self-touching or self-intersecting
/// rings, overlapping contours, non-rectilinear edges, degenerate rings or
/// winding/nesting inconsistencies. Self-touching holes are rejected rather
/// than silently split or filled.
pub fn triangulate_alpha_contours(
    contours: &AlphaContourSet,
) -> Result<AlphaTriangulation, AlphaTriangulationError> {
    triangulate_alpha_contours_with_options(contours, AlphaTriangulationOptions::default())
}

/// Triangulate the solid region with explicit mesh density options.
///
/// [`AlphaTriangulationOptions::default`] and
/// [`AlphaTriangulationOptions::boundary_only`] produce exactly the same mesh
/// as [`triangulate_alpha_contours`]. A non-zero
/// [`AlphaTriangulationOptions::grid_step`] subdivides the validated region on
/// a uniform integer lattice while keeping every contour coordinate as a grid
/// line, so the exact silhouette, holes, winding and conformity are preserved.
///
/// # Errors
///
/// Returns the same topology errors as [`triangulate_alpha_contours`], plus
/// [`AlphaTriangulationError::InvalidGridStep`] for a zero grid step. Before
/// allocating rows or triangles, the filled-cell count is bounded against
/// [`MAX_ALPHA_TRIANGULATION_TRIANGLES`]; the vertex and triangle caps are
/// still enforced while emitting the mesh.
pub fn triangulate_alpha_contours_with_options(
    contours: &AlphaContourSet,
    options: AlphaTriangulationOptions,
) -> Result<AlphaTriangulation, AlphaTriangulationError> {
    if options.grid_step == Some(0) {
        return Err(AlphaTriangulationError::InvalidGridStep);
    }
    let slices = contours.contours();
    if slices.is_empty() {
        return Ok(AlphaTriangulation::default());
    }

    let mut input_vertices = 0usize;
    for contour in slices {
        input_vertices = input_vertices.saturating_add(contour.vertex_count());
    }
    if input_vertices > MAX_ALPHA_TRIANGULATION_INPUT_VERTICES {
        return Err(AlphaTriangulationError::TooComplex {
            vertices: input_vertices,
            limit: MAX_ALPHA_TRIANGULATION_INPUT_VERTICES,
        });
    }

    let mut areas = Vec::with_capacity(slices.len());
    let mut points = Vec::with_capacity(slices.len());
    for (index, contour) in slices.iter().enumerate() {
        let area2 = validate_contour(index, contour)?;
        areas.push(area2);
        let positive = area2 > 0;
        points.push(interior_point(contour, positive));
    }

    for first in 0..slices.len() {
        for second in first + 1..slices.len() {
            if contours_conflict(&slices[first], &slices[second]) {
                return Err(AlphaTriangulationError::OverlappingContours { first, second });
            }
        }
    }

    validate_nesting(slices, &areas, &points)?;

    let mut horizontal_edges = Vec::new();
    let mut xs = BTreeSet::new();
    for contour in slices {
        for vertex in contour.vertices() {
            xs.insert(vertex.x);
        }
        let vertices = contour.vertices();
        for (index, start) in vertices.iter().enumerate() {
            let end = vertices[(index + 1) % vertices.len()];
            if start.y == end.y {
                let (x0, x1) = if start.x <= end.x {
                    (start.x, end.x)
                } else {
                    (end.x, start.x)
                };
                horizontal_edges.push(HorizontalEdge { x0, x1, y: start.y });
            }
        }
    }
    horizontal_edges.sort_unstable_by_key(|edge| (edge.x0, edge.x1, edge.y));

    let xs: Vec<u32> = xs.into_iter().collect();
    if xs.len() < 2 {
        return Ok(AlphaTriangulation::default());
    }
    if let Some(step) = options.grid_step {
        return triangulate_grid(&xs, &horizontal_edges, step);
    }

    let mut active: Vec<HorizontalEdge> = Vec::new();
    let mut next_edge = 0usize;
    let mut builder = MeshBuilder::default();
    let slab_count = xs.len() - 1;
    let mut previous_bands: Vec<(u32, u32)> = Vec::new();
    let mut current_bands =
        slab_bands(xs[0], xs[1], &mut active, &mut next_edge, &horizontal_edges)?;

    for slab in 0..slab_count {
        let next_bands = if slab + 1 < slab_count {
            slab_bands(
                xs[slab + 1],
                xs[slab + 2],
                &mut active,
                &mut next_edge,
                &horizontal_edges,
            )?
        } else {
            Vec::new()
        };
        builder.add_slab(
            xs[slab],
            xs[slab + 1],
            &previous_bands,
            &current_bands,
            &next_bands,
        )?;
        previous_bands = current_bands;
        current_bands = next_bands;
    }

    Ok(builder.finish())
}

fn slab_bands(
    x0: u32,
    x1: u32,
    active: &mut Vec<HorizontalEdge>,
    next_edge: &mut usize,
    horizontal_edges: &[HorizontalEdge],
) -> Result<Vec<(u32, u32)>, AlphaTriangulationError> {
    active.retain(|edge| edge.x1 > x0);
    while *next_edge < horizontal_edges.len() && horizontal_edges[*next_edge].x0 <= x0 {
        let edge = horizontal_edges[*next_edge];
        if edge.x1 > x0 {
            active.push(edge);
        }
        *next_edge += 1;
    }
    if active.is_empty() {
        return Ok(Vec::new());
    }

    let mut ys: Vec<u32> = active.iter().map(|edge| edge.y).collect();
    ys.sort_unstable();
    if ys.len() % 2 != 0 {
        return Err(AlphaTriangulationError::UnbalancedBoundary {
            x: x0,
            crossings: ys.len(),
        });
    }
    let mut bands = Vec::with_capacity(ys.len() / 2);
    for pair in ys.chunks_exact(2) {
        let y0 = pair[0];
        let y1 = pair[1];
        if y0 == y1 {
            return Err(AlphaTriangulationError::CoincidentBoundary { x: x0, y: y0 });
        }
        assert!(x0 < x1);
        bands.push((y0, y1));
    }
    Ok(bands)
}

#[derive(Clone, Copy, Debug)]
struct HorizontalEdge {
    x0: u32,
    x1: u32,
    y: u32,
}

/// Triangulate the validated slab decomposition on a uniform integer lattice.
///
/// Horizontal lattice lines are global multiples of `step`, and every band also
/// splits at any band endpoint of the whole decomposition that falls inside it.
/// Those two global rules make neighboring slabs split their shared vertical
/// edge at exactly the same rows, even when the endpoint arrives from a third
/// slab. Vertical lattice lines sit `step` pixels apart from each slab's left
/// boundary, and every stacked band in one slab reuses those columns, so their
/// shared horizontal edges split identically. Every filled grid cell becomes
/// two positively wound triangles, which preserves the exact silhouette, holes
/// and winding while adding interior vertices for deformation.
fn triangulate_grid(
    xs: &[u32],
    horizontal_edges: &[HorizontalEdge],
    step: u32,
) -> Result<AlphaTriangulation, AlphaTriangulationError> {
    debug_assert!(step >= 1);
    debug_assert!(xs.len() >= 2);
    let slab_count = xs.len() - 1;

    let mut slabs: Vec<Vec<(u32, u32)>> = Vec::with_capacity(slab_count);
    let mut active: Vec<HorizontalEdge> = Vec::new();
    let mut next_edge = 0usize;
    for slab in 0..slab_count {
        slabs.push(slab_bands(
            xs[slab],
            xs[slab + 1],
            &mut active,
            &mut next_edge,
            horizontal_edges,
        )?);
    }

    let mut endpoints: Vec<u32> = slabs
        .iter()
        .flatten()
        .flat_map(|&(y0, y1)| [y0, y1])
        .collect();
    endpoints.sort_unstable();
    endpoints.dedup();

    // Bound the filled cell count before any row or triangle is allocated, so a
    // fine step over a large mask fails cleanly instead of allocating. A cheap
    // lower bound from the global lattice and the global band endpoints rejects
    // a huge band before its rows are even counted.
    let cap = MAX_ALPHA_TRIANGULATION_TRIANGLES as u64;
    let mut cells = 0u64;
    for slab in 0..slab_count {
        let columns = column_count(xs[slab], xs[slab + 1], step);
        debug_assert!(columns >= 2);
        for &(y0, y1) in &slabs[slab] {
            let lower_rows =
                2 + lattice_count(y0, y1, step).max(endpoint_count(&endpoints, y0, y1));
            let lower_cells = (columns - 1).saturating_mul(lower_rows - 1);
            if lower_cells.saturating_mul(2) > cap {
                return Err(AlphaTriangulationError::TooManyTriangles {
                    limit: MAX_ALPHA_TRIANGULATION_TRIANGLES,
                });
            }
            let rows = BandRows::new(y0, y1, step, &endpoints).count() as u64;
            debug_assert!(rows >= 2);
            cells = cells.saturating_add((columns - 1).saturating_mul(rows - 1));
            if cells.saturating_mul(2) > cap {
                return Err(AlphaTriangulationError::TooManyTriangles {
                    limit: MAX_ALPHA_TRIANGULATION_TRIANGLES,
                });
            }
        }
    }

    let mut builder = MeshBuilder::default();
    for slab in 0..slab_count {
        let columns = column_lines(xs[slab], xs[slab + 1], step);
        for &(y0, y1) in &slabs[slab] {
            let rows: Vec<u32> = BandRows::new(y0, y1, step, &endpoints).collect();
            for column_pair in columns.windows(2) {
                for row_pair in rows.windows(2) {
                    builder.add_cell(column_pair[0], column_pair[1], row_pair[0], row_pair[1])?;
                }
            }
        }
    }
    Ok(builder.finish())
}

/// Number of global lattice lines strictly inside `(y0, y1)`.
fn lattice_count(y0: u32, y1: u32, step: u32) -> u64 {
    debug_assert!(y0 < y1 && step >= 1);
    (u64::from(y1 - 1) / u64::from(step)).saturating_sub(u64::from(y0) / u64::from(step))
}

/// Number of global band endpoints strictly inside `(y0, y1)`.
fn endpoint_count(endpoints: &[u32], y0: u32, y1: u32) -> u64 {
    let start = endpoints.partition_point(|&value| value <= y0);
    let end = endpoints.partition_point(|&value| value < y1);
    (end - start) as u64
}

/// Number of lattice columns in one open slab, including both boundaries.
fn column_count(x0: u32, x1: u32, step: u32) -> u64 {
    debug_assert!(x0 < x1 && step >= 1);
    let span = u64::from(x1) - u64::from(x0);
    (span - 1) / u64::from(step) + 2
}

/// Ascending column coordinates of one open slab, both boundaries included.
fn column_lines(x0: u32, x1: u32, step: u32) -> Vec<u32> {
    debug_assert!(x0 < x1 && step >= 1);
    let interior = (x1 - x0 - 1) / step;
    let mut columns = Vec::new();
    columns.push(x0);
    for index in 1..=interior {
        columns.push(x0 + index * step);
    }
    columns.push(x1);
    columns
}

/// Ascending row lattice that splits one filled band.
///
/// Yields the band's own bottom and top, every global lattice line strictly
/// inside it, and every band endpoint of the whole decomposition strictly
/// inside it. Sharing both global sets keeps every pair of stacked bands and
/// neighboring slabs split at identical rows, so no T-junction appears.
struct BandRows<'a> {
    bottom: u32,
    top: u32,
    step: u32,
    endpoints: &'a [u32],
    cursor: usize,
    grid: u64,
    last: u32,
    started: bool,
    finished: bool,
}

impl<'a> BandRows<'a> {
    fn new(bottom: u32, top: u32, step: u32, endpoints: &'a [u32]) -> Self {
        debug_assert!(bottom < top && step >= 1);
        let grid = (u64::from(bottom) / u64::from(step) + 1) * u64::from(step);
        Self {
            bottom,
            top,
            step,
            endpoints,
            cursor: 0,
            grid,
            last: bottom,
            started: false,
            finished: false,
        }
    }

    /// Next not-yet-consumed global endpoint above `last`, if any.
    fn endpoint(&mut self) -> Option<u32> {
        while self.cursor < self.endpoints.len() {
            let value = self.endpoints[self.cursor];
            if value <= self.last {
                self.cursor += 1;
            } else {
                return Some(value);
            }
        }
        None
    }
}

impl Iterator for BandRows<'_> {
    type Item = u32;

    fn next(&mut self) -> Option<u32> {
        if !self.started {
            self.started = true;
            return Some(self.bottom);
        }
        if self.finished {
            return None;
        }
        let endpoint = self.endpoint();
        let grid = if self.grid < u64::from(self.top) {
            Some(self.grid as u32)
        } else {
            None
        };
        let next = [endpoint, grid].into_iter().flatten().min();
        match next {
            Some(value) if value < self.top => {
                if grid == Some(value) {
                    self.grid += u64::from(self.step);
                }
                self.last = value;
                Some(value)
            }
            _ => {
                self.finished = true;
                Some(self.top)
            }
        }
    }
}

#[derive(Default)]
struct MeshBuilder {
    vertex_indices: BTreeMap<ContourVertex, u32>,
    vertices: Vec<ContourVertex>,
    triangles: Vec<[u32; 3]>,
}

impl MeshBuilder {
    fn intern(&mut self, vertex: ContourVertex) -> Result<u32, AlphaTriangulationError> {
        if let Some(index) = self.vertex_indices.get(&vertex) {
            return Ok(*index);
        }
        if self.vertices.len() >= MAX_ALPHA_TRIANGULATION_VERTICES {
            return Err(AlphaTriangulationError::TooManyVertices {
                limit: MAX_ALPHA_TRIANGULATION_VERTICES,
            });
        }
        let index = u32::try_from(self.vertices.len()).map_err(|_| {
            AlphaTriangulationError::TooManyVertices {
                limit: MAX_ALPHA_TRIANGULATION_VERTICES,
            }
        })?;
        self.vertices.push(vertex);
        self.vertex_indices.insert(vertex, index);
        Ok(index)
    }

    fn push_triangle(&mut self, triangle: [u32; 3]) -> Result<(), AlphaTriangulationError> {
        if self.triangles.len() >= MAX_ALPHA_TRIANGULATION_TRIANGLES {
            return Err(AlphaTriangulationError::TooManyTriangles {
                limit: MAX_ALPHA_TRIANGULATION_TRIANGLES,
            });
        }
        self.triangles.push(triangle);
        Ok(())
    }

    /// Add one filled grid cell as two positively wound triangles.
    fn add_cell(
        &mut self,
        x0: u32,
        x1: u32,
        y0: u32,
        y1: u32,
    ) -> Result<(), AlphaTriangulationError> {
        debug_assert!(x0 < x1 && y0 < y1);
        let bottom_left = self.intern(ContourVertex::new(x0, y0))?;
        let bottom_right = self.intern(ContourVertex::new(x1, y0))?;
        let top_right = self.intern(ContourVertex::new(x1, y1))?;
        let top_left = self.intern(ContourVertex::new(x0, y1))?;
        self.push_triangle([bottom_left, bottom_right, top_right])?;
        self.push_triangle([bottom_left, top_right, top_left])?;
        Ok(())
    }

    /// Add one slab, giving every band the split points that neighboring slabs
    /// place on the shared vertical boundary so both sides emit matching edges.
    fn add_slab(
        &mut self,
        x0: u32,
        x1: u32,
        left_bands: &[(u32, u32)],
        bands: &[(u32, u32)],
        right_bands: &[(u32, u32)],
    ) -> Result<(), AlphaTriangulationError> {
        let mut left_endpoints = Vec::with_capacity(left_bands.len() * 2);
        for &(y0, y1) in left_bands {
            left_endpoints.push(y0);
            left_endpoints.push(y1);
        }
        let mut right_endpoints = Vec::with_capacity(right_bands.len() * 2);
        for &(y0, y1) in right_bands {
            right_endpoints.push(y0);
            right_endpoints.push(y1);
        }

        let mut left_cursor = 0usize;
        let mut right_cursor = 0usize;
        for &(y0, y1) in bands {
            debug_assert!(x0 < x1 && y0 < y1);
            let mut left_ys = Vec::new();
            let mut right_ys = Vec::new();
            left_ys.push(y0);
            right_ys.push(y0);

            while left_cursor < left_endpoints.len() && left_endpoints[left_cursor] <= y0 {
                left_cursor += 1;
            }
            while left_cursor < left_endpoints.len() && left_endpoints[left_cursor] < y1 {
                let y = left_endpoints[left_cursor];
                if left_ys.last().copied() != Some(y) {
                    left_ys.push(y);
                }
                left_cursor += 1;
            }
            if left_ys.last().copied() != Some(y1) {
                left_ys.push(y1);
            }

            while right_cursor < right_endpoints.len() && right_endpoints[right_cursor] <= y0 {
                right_cursor += 1;
            }
            while right_cursor < right_endpoints.len() && right_endpoints[right_cursor] < y1 {
                let y = right_endpoints[right_cursor];
                if right_ys.last().copied() != Some(y) {
                    right_ys.push(y);
                }
                right_cursor += 1;
            }
            if right_ys.last().copied() != Some(y1) {
                right_ys.push(y1);
            }

            self.add_strip(x0, x1, &left_ys, &right_ys)?;
        }
        Ok(())
    }

    /// Triangulate the rectangle between two vertical chains sharing their
    /// bottom and top y coordinates. Advancing the lower next chain vertex emits
    /// one positively wound triangle per step and uses every chain segment, so
    /// the left and right edges match neighboring slabs exactly.
    fn add_strip(
        &mut self,
        x0: u32,
        x1: u32,
        left_ys: &[u32],
        right_ys: &[u32],
    ) -> Result<(), AlphaTriangulationError> {
        debug_assert!(x0 < x1);
        debug_assert_eq!(left_ys.first(), right_ys.first());
        debug_assert_eq!(left_ys.last(), right_ys.last());
        let mut left_index = 0usize;
        let mut right_index = 0usize;
        let mut left_current = self.intern(ContourVertex::new(x0, left_ys[0]))?;
        let mut right_current = self.intern(ContourVertex::new(x1, right_ys[0]))?;

        while left_index + 1 < left_ys.len() || right_index + 1 < right_ys.len() {
            let advance_left = right_index + 1 >= right_ys.len()
                || (left_index + 1 < left_ys.len()
                    && left_ys[left_index + 1] <= right_ys[right_index + 1]);
            if advance_left {
                left_index += 1;
                let next = self.intern(ContourVertex::new(x0, left_ys[left_index]))?;
                self.push_triangle([left_current, right_current, next])?;
                left_current = next;
            } else {
                right_index += 1;
                let next = self.intern(ContourVertex::new(x1, right_ys[right_index]))?;
                self.push_triangle([left_current, right_current, next])?;
                right_current = next;
            }
        }
        Ok(())
    }

    fn finish(self) -> AlphaTriangulation {
        AlphaTriangulation {
            vertices: self.vertices,
            triangles: self.triangles,
        }
    }
}

/// Validate one ring and return twice its exact signed area.
fn validate_contour(
    contour_index: usize,
    contour: &AlphaContour,
) -> Result<i128, AlphaTriangulationError> {
    let vertices = contour.vertices();
    if vertices.len() < 3 {
        return Err(AlphaTriangulationError::TooFewVertices {
            contour: contour_index,
            vertices: vertices.len(),
        });
    }

    let mut seen = BTreeSet::new();
    for vertex in vertices {
        if !seen.insert(*vertex) {
            return Err(AlphaTriangulationError::RepeatedVertex {
                contour: contour_index,
                vertex: *vertex,
            });
        }
    }

    let count = vertices.len();
    for index in 0..count {
        let start = vertices[index];
        let end = vertices[(index + 1) % count];
        let horizontal = start.y == end.y;
        let vertical = start.x == end.x;
        if horizontal == vertical {
            return Err(AlphaTriangulationError::NonAxisAlignedEdge {
                contour: contour_index,
                edge: index,
            });
        }
    }

    for first in 0..count {
        let first_start = vertices[first];
        let first_end = vertices[(first + 1) % count];
        for second in first + 1..count {
            if second == (first + 1) % count || first == (second + 1) % count {
                continue;
            }
            let second_start = vertices[second];
            let second_end = vertices[(second + 1) % count];
            if segments_conflict(first_start, first_end, second_start, second_end) {
                return Err(AlphaTriangulationError::SelfIntersectingEdges {
                    contour: contour_index,
                    edge_a: first,
                    edge_b: second,
                });
            }
        }
    }

    let area2 = shoelace_area2(vertices);
    if area2 == 0 {
        return Err(AlphaTriangulationError::DegenerateContour {
            contour: contour_index,
        });
    }
    Ok(area2)
}

/// A point strictly inside the geometric polygon, expressed in coordinates
/// scaled by four. Because every edge lies on the integer lattice, moving a
/// quarter unit inward from an edge midpoint always lands in the open cell on
/// that side of the edge.
fn interior_point(contour: &AlphaContour, positive: bool) -> (i64, i64) {
    let vertices = contour.vertices();
    let (start, end) = vertices
        .iter()
        .enumerate()
        .map(|(index, start)| (*start, vertices[(index + 1) % vertices.len()]))
        .find(|(start, end)| start.y == end.y)
        .expect("validated axis-aligned ring has a horizontal edge");
    let sx = (i64::from(end.x) - i64::from(start.x)).signum();
    let sign = if positive { 1 } else { -1 };
    // Right normal in +y down is (-dy, dx); holes use the left normal. A
    // horizontal edge has dy == 0, so the quarter-unit shift is vertical and
    // the scaled point's y coordinate never equals an integer-lattice vertex.
    let ny = sign * sx;
    (
        2 * (i64::from(start.x) + i64::from(end.x)),
        2 * (i64::from(start.y) + i64::from(end.y)) + ny,
    )
}

fn validate_nesting(
    contours: &[AlphaContour],
    areas: &[i128],
    points: &[(i64, i64)],
) -> Result<(), AlphaTriangulationError> {
    for index in 0..contours.len() {
        let (px, py) = points[index];
        let mut parent: Option<usize> = None;
        let mut parent_area = 0i128;
        for (candidate_index, candidate) in contours.iter().enumerate() {
            if candidate_index == index {
                continue;
            }
            if !point_in_polygon(px, py, candidate.vertices()) {
                continue;
            }
            let candidate_area = areas[candidate_index].abs();
            if parent.is_none() || candidate_area < parent_area {
                parent = Some(candidate_index);
                parent_area = candidate_area;
            }
        }

        let is_hole = areas[index] < 0;
        if is_hole {
            let Some(parent_index) = parent else {
                return Err(AlphaTriangulationError::UnparentedHole { contour: index });
            };
            if areas[parent_index] < 0 {
                return Err(AlphaTriangulationError::InvalidNesting {
                    contour: index,
                    parent: parent_index,
                });
            }
        } else if let Some(parent_index) = parent {
            if areas[parent_index] > 0 {
                return Err(AlphaTriangulationError::InvalidNesting {
                    contour: index,
                    parent: parent_index,
                });
            }
        }
    }
    Ok(())
}

/// Even-odd point-in-polygon test for a point scaled by four that is guaranteed
/// not to lie on any integer-lattice edge.
fn point_in_polygon(px: i64, py: i64, vertices: &[ContourVertex]) -> bool {
    let mut inside = false;
    let count = vertices.len();
    for index in 0..count {
        let start = vertices[index];
        let end = vertices[(index + 1) % count];
        if start.x != end.x {
            continue;
        }
        let y0 = i64::from(start.y) * 4;
        let y1 = i64::from(end.y) * 4;
        if (y0 > py) != (y1 > py) {
            let x = i64::from(start.x) * 4;
            if px < x {
                inside = !inside;
            }
        }
    }
    inside
}

fn contours_conflict(first: &AlphaContour, second: &AlphaContour) -> bool {
    let first_vertices = first.vertices();
    let second_vertices = second.vertices();
    for (first_index, first_start) in first_vertices.iter().enumerate() {
        let first_end = first_vertices[(first_index + 1) % first_vertices.len()];
        for (second_index, second_start) in second_vertices.iter().enumerate() {
            let second_end = second_vertices[(second_index + 1) % second_vertices.len()];
            if segments_conflict(*first_start, first_end, *second_start, second_end) {
                return true;
            }
        }
    }
    false
}

/// Whether two axis-aligned closed segments cross, overlap along a positive
/// length, or meet at a T-junction. An isolated shared corner is not a
/// conflict.
fn segments_conflict(
    first_start: ContourVertex,
    first_end: ContourVertex,
    second_start: ContourVertex,
    second_end: ContourVertex,
) -> bool {
    let first_horizontal = first_start.y == first_end.y;
    let second_horizontal = second_start.y == second_end.y;
    if first_horizontal && second_horizontal {
        if first_start.y != second_start.y {
            return false;
        }
        let (a0, a1) = ordered(first_start.x, first_end.x);
        let (b0, b1) = ordered(second_start.x, second_end.x);
        let overlap_start = a0.max(b0);
        let overlap_end = a1.min(b1);
        return overlap_start < overlap_end;
    }
    if !first_horizontal && !second_horizontal {
        if first_start.x != second_start.x {
            return false;
        }
        let (a0, a1) = ordered(first_start.y, first_end.y);
        let (b0, b1) = ordered(second_start.y, second_end.y);
        let overlap_start = a0.max(b0);
        let overlap_end = a1.min(b1);
        return overlap_start < overlap_end;
    }
    let (horizontal_start, horizontal_end, vertical_start, vertical_end) = if first_horizontal {
        (first_start, first_end, second_start, second_end)
    } else {
        (second_start, second_end, first_start, first_end)
    };
    let (hx0, hx1) = ordered(horizontal_start.x, horizontal_end.x);
    let (vy0, vy1) = ordered(vertical_start.y, vertical_end.y);
    let cross_x = vertical_start.x;
    let cross_y = horizontal_start.y;
    if cross_x < hx0 || cross_x > hx1 || cross_y < vy0 || cross_y > vy1 {
        return false;
    }
    let horizontal_endpoint = cross_x == hx0 || cross_x == hx1;
    let vertical_endpoint = cross_y == vy0 || cross_y == vy1;
    !(horizontal_endpoint && vertical_endpoint)
}

const fn ordered(a: u32, b: u32) -> (u32, u32) {
    if a <= b { (a, b) } else { (b, a) }
}

/// Twice the exact signed shoelace sum on the integer lattice.
fn shoelace_area2(vertices: &[ContourVertex]) -> i128 {
    let mut sum = 0i128;
    let count = vertices.len();
    for index in 0..count {
        let current = vertices[index];
        let next = vertices[(index + 1) % count];
        sum +=
            i128::from(current.x) * i128::from(next.y) - i128::from(next.x) * i128::from(current.y);
    }
    sum
}

fn triangle_signed_area(a: ContourVertex, b: ContourVertex, c: ContourVertex) -> f64 {
    let ab = (
        f64::from(b.x) - f64::from(a.x),
        f64::from(b.y) - f64::from(a.y),
    );
    let ac = (
        f64::from(c.x) - f64::from(a.x),
        f64::from(c.y) - f64::from(a.y),
    );
    0.5 * (ab.0 * ac.1 - ab.1 * ac.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::AlphaMask;
    use crate::alpha_contours::{
        AlphaContour, AlphaContourSet, ContourOptions, trace_alpha_contours,
    };

    fn contour(points: &[(u32, u32)]) -> AlphaContour {
        AlphaContour::from_vertices(
            points
                .iter()
                .map(|&(x, y)| ContourVertex::new(x, y))
                .collect(),
        )
    }

    fn set(contours: &[&[(u32, u32)]]) -> AlphaContourSet {
        AlphaContourSet::from_contours(contours.iter().map(|points| contour(points)).collect())
    }

    #[test]
    fn hand_built_self_touching_ring_is_rejected() {
        let contours = set(&[&[(0, 0), (2, 0), (2, 2), (1, 2), (1, 1), (1, 2), (0, 2)]]);
        assert_eq!(
            triangulate_alpha_contours(&contours),
            Err(AlphaTriangulationError::RepeatedVertex {
                contour: 0,
                vertex: ContourVertex::new(1, 2),
            })
        );
    }

    #[test]
    fn hand_built_self_intersecting_ring_is_rejected() {
        let contours = set(&[&[
            (0, 0),
            (4, 0),
            (4, 4),
            (2, 4),
            (2, 1),
            (3, 1),
            (3, 3),
            (1, 3),
            (1, 1),
            (0, 1),
        ]]);
        assert!(matches!(
            triangulate_alpha_contours(&contours),
            Err(AlphaTriangulationError::SelfIntersectingEdges { contour: 0, .. })
        ));
    }

    #[test]
    fn hand_built_wrong_winding_topology_is_rejected() {
        let lone_hole = set(&[&[(0, 0), (0, 2), (2, 2), (2, 0)]]);
        assert_eq!(
            triangulate_alpha_contours(&lone_hole),
            Err(AlphaTriangulationError::UnparentedHole { contour: 0 })
        );
        let nested_outers = set(&[
            &[(0, 0), (4, 0), (4, 4), (0, 4)],
            &[(1, 1), (3, 1), (3, 3), (1, 3)],
        ]);
        let vertical_first = set(&[
            &[(0, 0), (6, 0), (6, 4), (0, 4)],
            &[(1, 1), (5, 1), (5, 3), (1, 3)],
        ]);
        assert_eq!(
            triangulate_alpha_contours(&nested_outers),
            Err(AlphaTriangulationError::InvalidNesting {
                contour: 1,
                parent: 0,
            })
        );
        assert_eq!(
            triangulate_alpha_contours(&vertical_first),
            Err(AlphaTriangulationError::InvalidNesting {
                contour: 1,
                parent: 0,
            })
        );
    }

    #[test]
    fn hand_built_overlapping_contours_are_rejected() {
        let contours = set(&[
            &[(0, 0), (3, 0), (3, 3), (0, 3)],
            &[(1, 1), (4, 1), (4, 4), (1, 4)],
        ]);
        assert_eq!(
            triangulate_alpha_contours(&contours),
            Err(AlphaTriangulationError::OverlappingContours {
                first: 0,
                second: 1
            })
        );
    }

    #[test]
    fn hand_built_non_axis_edge_and_degenerate_ring_are_rejected() {
        let diagonal = set(&[&[(0, 0), (2, 1), (1, 2)]]);
        assert_eq!(
            triangulate_alpha_contours(&diagonal),
            Err(AlphaTriangulationError::NonAxisAlignedEdge {
                contour: 0,
                edge: 0
            })
        );
        let collinear = set(&[&[(0, 0), (2, 0), (1, 0)]]);
        assert!(matches!(
            triangulate_alpha_contours(&collinear),
            Err(AlphaTriangulationError::NonAxisAlignedEdge { .. })
                | Err(AlphaTriangulationError::DegenerateContour { .. })
        ));
    }

    #[test]
    fn huge_band_is_rejected_before_counting_rows() {
        let height = 4_000_000_000u32;
        let contours = set(&[&[(0, 0), (2, 0), (2, height), (0, height)]]);
        assert_eq!(
            triangulate_alpha_contours_with_options(
                &contours,
                AlphaTriangulationOptions::with_grid_step(1),
            ),
            Err(AlphaTriangulationError::TooManyTriangles {
                limit: MAX_ALPHA_TRIANGULATION_TRIANGLES,
            })
        );
        let boundary = triangulate_alpha_contours(&contours).expect("boundary-only mesh fits");
        assert_eq!(boundary.area(), 8.0e9);
    }

    #[test]
    fn traced_pinched_hole_is_rejected_not_filled() {
        let mut coverage = vec![1.0; 16];
        coverage[5] = 0.0;
        coverage[2 * 4 + 2] = 0.0;
        let mask = AlphaMask::new(4, 4, coverage).unwrap();
        let contours =
            trace_alpha_contours(&mask, ContourOptions::default()).expect("valid threshold");
        assert_eq!(
            triangulate_alpha_contours(&contours),
            Err(AlphaTriangulationError::RepeatedVertex {
                contour: 1,
                vertex: ContourVertex::new(2, 2),
            })
        );
    }
}
