# Alpha contour triangulation

`alpha_triangulation` turns a traced [`AlphaContourSet`] into a deterministic
triangle mesh. It depends only on `alpha_contours` and `std`, performs no
document, texture or rig work, and is intended to feed preview meshes, collision
shapes or a future skinning pipeline.

## Input

`triangulate_alpha_contours(&AlphaContourSet)` accepts the output of
`trace_alpha_contours`. Every contour must be a simple rectilinear ring whose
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

An isolated shared corner between separate outer islands is valid and remains
valid. Self-touching rings are rejected rather than guessed at: a pinched hole
from `alpha_contours` fails with `RepeatedVertex`, and no partial mesh is
returned, so the hole cannot be silently filled or dropped.

## Output

The result is an `AlphaTriangulation`:

- `vertices()` lists unique `ContourVertex` corners, ordered by their first
  deterministic appearance in the decomposition.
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
defines a filled axis-aligned band `[x0, x1] x [y0, y1]`. Each band becomes two
positively wound triangles along its top-left to bottom-right diagonal. This
single rule handles concavity, multiple islands, holes and nested islands
without special-case filling.

Slab and band order is fixed, vertex interning is deterministic, and tracing
the same contour set twice produces equal meshes. No hashing iteration order
influences the result.

## Limitations

- Input must be rectilinear alpha contours. Curves, diagonal edges and arbitrary
  simple polygons are rejected by `NonAxisAlignedEdge`.
- Self-touching rings and T-junctions are rejected instead of split. A caller
  that wants a pinched hole triangulated must split it into simple rings first.
- The mesh contains only geometry: no UVs, normals or material attributes.
- Validation checks ring pairs quadratically; very large contour sets with many
  rings pay that cost before the linear slab sweep.
