# Alpha contour extraction

`alpha_contours` turns a rectangular grid of alpha coverage into closed,
deterministic polygons. It is deliberately independent of the document format:
no attachment, skin, pivot, texture or schema type is involved, so the same
extractor can serve preview contours, collision masks or a future triangulator.

## Input

`AlphaMask::new(width, height, coverage)` validates the shape and every value
once. `coverage` is row-major with `width * height` finite values in
`0.0..=1.0`. Rejected inputs return an `AlphaContourError`:

| Condition | Variant |
| --- | --- |
| `width == 0` or `height == 0` | `ZeroDimension` |
| a dimension above `MAX_ALPHA_MASK_DIMENSION` (8192) | `DimensionTooLarge` |
| more than `MAX_ALPHA_MASK_PIXELS` (16 777 216) pixels | `PixelCountTooLarge` |
| coverage length mismatch | `CoverageLengthMismatch` |
| NaN or infinite coverage | `NonFiniteCoverage` |
| coverage outside `0.0..=1.0` | `CoverageOutOfRange` |

`ContourOptions { threshold }` carries the only tuning input. The threshold must
be finite and in `0.0..=1.0`; otherwise tracing fails with `NonFiniteThreshold`
or `ThresholdOutOfRange`. The default is `0.5`.

## Solid rule

A pixel is solid when `coverage >= threshold`. The comparison is inclusive, so
`coverage == threshold` is solid. A threshold of `0.0` therefore marks every
pixel solid, including fully transparent ones; a threshold of `1.0` keeps only
fully opaque pixels. Coverage below the threshold in every pixel yields an empty
contour set, never an error.

## Geometry

Contours live on the pixel-corner lattice, not on pixel centres. Coordinates run
`0..=width` in `x` and `0..=height` in `y` with `+x` right and `+y` down, so
every vertex is an exact integer `ContourVertex` and every area is exact. A
solid rectangle that spans a `4 x 3` mask has the four corners
`(0, 0) (4, 0) (4, 3) (0, 3)`.

The traversal keeps the solid region on its right. As a result:

- Outer contours have positive shoelace area, reported as
  `Winding::Clockwise`. With `+y` down this looks clockwise on screen.
- Holes have negative shoelace area, reported as
  `Winding::CounterClockwise`, and `is_hole()` is true.
- `signed_area()` is in square pixels; `area()` is its magnitude.

The first vertex is not repeated at the end; the closing edge runs from the last
vertex back to the first. Collinear unit-edge vertices are collapsed, so a
rectangle keeps four corners rather than one vertex per pixel edge, while every
real turn survives.

## Connectivity and corner contact

Solid regions are 4-connected: pixels that meet only at a corner are separate
islands and produce separate contours. A `2 x 2` checkerboard with two diagonal
solid pixels yields two clockwise unit squares.

Empty regions are 8-connected, so two empty pixels that meet only at a corner
form one hole. That hole contour passes through the pinch corner twice: it is a
single closed self-touching polygon, as the `diagonal_empty_contact_pinches_one_hole`
test records. A consumer that needs simple polygons must split such a contour at
its repeated vertex before triangulating.

## Output

`trace_alpha_contours(&mask, options)` returns an `AlphaContourSet`:

- `contours()` and `iter()` in deterministic trace order.
- `len()`, `is_empty()`, `outer_count()`, `hole_count()`.
- `total_signed_area()`, which cancels holes and equals the solid area for an
  uncut mask. A pinched self-touching contour still contributes its net area.

`AlphaContour` exposes `vertices()`, `vertex_count()`, `signed_area()`,
`area()`, `winding()` and `is_hole()`. `ContourVertex::as_f64()` converts exact
integer corners to `f64` for rendering or triangulation.

Trace order is row-major over pixel corners with the fixed direction order
right, down, left, up, and the walk prefers the right-most available
continuation. Order therefore depends only on the mask and the threshold, never
on hashing or allocation. Tracing the same input twice returns equal sets.

## Memory and limits

Tracing allocates one coverage-derived `bool` per pixel, one outgoing-edge byte
per corner and one visited byte per corner, so peak memory is bounded by
`MAX_ALPHA_MASK_PIXELS` plus the output vertices. There is no recursion, no
dependency beyond `std`, and no input-dependent unbounded buffer. Work is linear
in the pixel and edge counts.

## Limitations

- Solid is binary. Anti-aliased edges are not preserved; raise or lower the
  threshold instead.
- Only one threshold applies to the whole mask, so a mask cannot mix soft and
  hard regions.
- Output is an axis-aligned rectilinear polygon. No curve fitting, smoothing,
  simplification beyond collinear removal, triangulation or hole assignment is
  performed.
- Contours are reported with the mask's own origin. Callers must apply their own
  transform to map corners into texture or rig space.
- A pinched hole can repeat a vertex, as described above. Splitting it is the
  caller's responsibility.
