# Alpha contour triangulation

`alpha_triangulation` turns a traced [`AlphaContourSet`] into a deterministic
triangle mesh. It depends only on `alpha_contours` and `std`, performs no
document, texture or rig work, and is intended to feed preview meshes, collision
shapes or a future skinning pipeline.

## Input

`triangulate_alpha_contours(&AlphaContourSet)` accepts the output of
`trace_alpha_contours`. `triangulate_alpha_contours_with_options` takes the
same input plus an `AlphaTriangulationOptions` density setting described under
[Density](#density). Every contour must be a simple rectilinear ring whose
edges are horizontal or vertical and whose vertices are distinct. Outer rings
are clockwise (positive signed area) and holes are counter-clockwise (negative
signed area), exactly as traced.

The triangulator rejects the whole contour set, returning an
`AlphaTriangulationError`, when any of these hold:

| Condition | Variant |
| --- | --- |
| fewer than three vertices | `TooFewVertices { contour, vertices }` |
| a ring revisits a vertex, including a pinched self-touching hole | `RepeatedVertex { contour, vertex }` |
| an edge is neither horizontal nor vertical | `NonAxisAlignedEdge { contour, edge }` |
| two non-adjacent edges of one ring intersect or overlap | `SelfIntersectingEdges { contour, edge_a, edge_b }` |
| a ring has zero enclosed area | `DegenerateContour { contour }` |
| a counter-clockwise ring is not enclosed by any outer ring | `UnparentedHole { contour }` |
| a ring is directly nested in another ring of the same winding | `InvalidNesting { contour, parent }` |
| two distinct rings cross, overlap or meet at a T-junction | `OverlappingContours { first, second }` |
| a slab crosses an odd number of horizontal edges | `UnbalancedBoundary { x, crossings }` |
| coincident horizontal boundaries collapse a slab band | `CoincidentBoundary { x, y }` |
| more than 4 096 input contour vertices | `TooComplex { vertices, limit }` |
| more than 65 536 unique mesh vertices | `TooManyVertices { limit }` |
| more than 131 072 mesh triangles | `TooManyTriangles { limit }` |
| a grid step of zero | `InvalidGridStep` |

An isolated shared corner between separate outer islands is valid and remains
valid. Self-touching rings are rejected rather than guessed at: a pinched hole
from `alpha_contours` fails with `RepeatedVertex`, and no partial mesh is
returned, so the hole cannot be silently filled or dropped.

## Output

The result is an `AlphaTriangulation`:

- `vertices()` lists unique `ContourVertex` corners, ordered by their first
  deterministic appearance in the decomposition. At most
  `MAX_ALPHA_TRIANGULATION_VERTICES` (65 536) vertices are emitted; each index
  is converted with `u32::try_from`, and exceeding the vertex or triangle cap
  fails with `TooManyVertices` or `TooManyTriangles` instead of overflowing.
- `triangles()` lists `[u32; 3]` index triples into `vertices()`.
- `triangle_count()`, `is_empty()`, and `triangle_vertices(index)` expose the
  mesh or one triangle's vertices in winding order.
- `signed_area()` and `area()` sum exact triangle areas in square pixels.

Every emitted triangle has positive shoelace area, matching
`Winding::Clockwise` in the `+y` down coordinate system of `alpha_contours`.
For a valid contour set, `area()` equals
`AlphaContourSet::total_signed_area()`: outer islands add area and holes remove
it, including islands nested inside holes.

## Algorithm

After validation, the region enclosed by all rings is filled with the even-odd
rule. Every distinct vertex `x` forms a vertical slab; within each open slab
the horizontal boundary crossings are sorted by `y` and paired, so every pair
defines a filled axis-aligned band `[x0, x1] x [y0, y1]`. Each band is emitted
as a conforming strip: its left and right vertical edges are split at every
endpoint that the neighboring slab places on the shared boundary, and the two
chains are merged bottom-up into positively wound triangles. Adjacent slabs
therefore share identical subdivided boundary edges with no T-junctions, which
includes a concave L contour splitting `(1, 1)` on `(1, 0)-(1, 2)` and both
sides of a `5 x 5` hole. This single rule handles concavity, multiple islands,
holes and nested islands without special-case filling.

Slab and band order is fixed, vertex interning is deterministic, and tracing
the same contour set twice produces equal meshes. No hashing iteration order
influences the result. Topology validation is quadratic in the input vertex
count and bounds the input at `MAX_ALPHA_TRIANGULATION_INPUT_VERTICES` (4 096)
so that work stays practical.

## Density

`AlphaTriangulationOptions::default()` and
`AlphaTriangulationOptions::boundary_only()` produce exactly the mesh described
above: one conforming strip per filled slab band and no interior vertices. A
caller that needs more vertices inside solid regions for deformation calls
`triangulate_alpha_contours_with_options` with
`AlphaTriangulationOptions::with_grid_step(step)`:

- `step` is the maximum pixel distance between interior grid lines.
- `Some(1)` is the finest mesh on the integer pixel-corner lattice, and larger
  steps coarsen the grid. `step` zero is rejected with `InvalidGridStep`.
- The band decomposition is unchanged. Each filled band is subdivided into grid
  cells, and every cell becomes two positively wound triangles, so the mesh area
  still equals `AlphaContourSet::total_signed_area()` exactly.
- Horizontal lattice lines are global multiples of `step`, and every band also
  splits at any band endpoint of the whole decomposition that falls inside it.
  Both global rules make neighboring slabs and stacked bands split shared edges
  identically, so the refined mesh keeps exact silhouette, holes, winding and
  conformity without T-junctions.
- Vertical lattice lines sit `step` pixels apart from each slab's left boundary
  and every stacked band in that slab reuses them, so shared horizontal edges
  split identically as well.
- The filled cell count is computed before any row or triangle is allocated and
  bounded against `MAX_ALPHA_TRIANGULATION_TRIANGLES`; a step that would exceed
  the cap fails with `TooManyTriangles` instead of allocating. The vertex and
  triangle caps are still enforced while emitting the mesh.
- Refinement is deterministic: the same contour set and step always produce the
  same vertices, triangles and ordering.

## Coordinate space and document conversion

The mesh contract is pixel space: `+x` right and `+y` down on the mask's
pixel-corner lattice. Every emitted triangle has positive shoelace area in that
space. A caller converting to a `+y` up document space must apply its own
transform and y flip, and reverse each triangle's winding after the flip so the
document-space signed area stays positive. The triangulator itself never
performs document, texture or rig conversion.

## Limitations

- Input must be rectilinear alpha contours. Curves, diagonal edges and arbitrary
  simple polygons are rejected by `NonAxisAlignedEdge`.
- Self-touching rings and T-junctions are rejected instead of split. A caller
  that wants a pinched hole triangulated must split it into simple rings first.
- The mesh contains only geometry: no UVs, normals or material attributes.
- Density refinement is an axis-aligned grid, not a curvature-adaptive or
  triangulated-quality remesher: the finest accepted lattice is the pixel-corner
  grid at `step = 1`, and every step must be a constant integer distance.
- Validation checks ring pairs quadratically and rejects contour sets above
  4 096 input vertices with `TooComplex`; meshes are capped at 65 536 vertices
  and 131 072 triangles, so very large or finely combed masks fail cleanly
  instead of overflowing or allocating without bound.
- All coordinates remain in pixel space; document-space y flip, winding
  correction and transform are the caller's responsibility.
