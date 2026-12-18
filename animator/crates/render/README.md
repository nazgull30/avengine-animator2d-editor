# avengine-animator-render

Engine-neutral native draw list for one sampled animator frame, plus an
optional `wgpu` mapping. It implements the crate half of
[`docs/native-render-contract.md`](../../../docs/native-render-contract.md) and
stops there: no instance, adapter, device, queue, surface, pipeline, shader,
texture upload, swapchain or present mode exists in this crate, and none is
created by it.

The host owns the device and the backend. The animator publishes what to draw.

## What it produces

- `Presentation` applies `pixel = (p * pixels_per_unit) * scale + offset` and
  the single `pixel.y = frame_height - pixel.y` flip. It is the only Y flip in
  the pipeline. `to_document` is its exact inverse and the builder rejects a
  non-finite or zero-scale presentation instead of emitting `NaN`.
- `Camera` and `Viewport` are the CPU camera: world `+X` right and `+Y` up in
  rig units, viewport `+X` right and `+Y` down in physical pixels, a normalized
  pivot, `zoom` in logical pixels per rig unit, a `pixel_ratio` and independent
  per-axis mirroring. `world_to_viewport` applies the same single Y flip as
  `Presentation`; `project`, `unproject`, `framed`, `zoomed`, `zoom_about`,
  `panned` and `project_attachment` are pure `f64` math. `presentation()`
  returns the matching `Presentation` for an unmirrored camera.
- `Frame::from_document(document, request, presentation)` runs the shared
  sampler, the shared mesh resolver and the conversion in one call, so a host
  builds pixels directly from the Rust sample with no JSON round trip. The
  resulting `Frame` keeps `time_s`, `clip`, `pose`, `skin` and the ordered
  `DrawList`, so an adapter can key skins, textures and caches by identity.
  `Frame::from_sample` builds the same frame from an already sampled value.
- `DrawList::from_sample(sample, mesh_drawables, presentation)` preserves the
  sample's `(layer index, draw_order, slot index)` order and never re-sorts it.
  Hidden slots are absent because the sample only carries visible drawables.
  `Rect`, `Circle` and `Polygon` attachments and every mesh become triangle
  geometry; an axis-aligned, positive `Rect` or `Image` becomes the 48-byte
  `QuadInstance` layout instead. Tints, blend modes, clips, texture assets and
  regions are copied unchanged from the sample.
- `ClipRegion` carries each resolved `SlotRangeMask` outline in presentation
  pixels, so an adapter clips triangles on the CPU as the contract requires.
  Clipping never removes a drawable.
- `DrawList::batches()` merges only *adjacent* items sharing `(texture, blend,
  clip)`.
- `Capabilities` plus `DrawList::validate` reject a frame that needs an
  undeclared blend mode or a texture region above the host limit, rather than
  silently drawing it as `normal`.
- `triangulate_polygon` is deterministic ear clipping for simple outlines; a
  polygon with no valid ear is rejected.
- `Geometry::is_finite`, `Geometry::is_degenerate` and
  `Geometry::bounds_px` let a host reject invalid geometry before upload and
  compute a cull or scissor rectangle without re-triangulating.

### Camera

`Camera` fixes the axes, origin, pivot, viewport scale, mirroring and pixel
ratio in one place:

- World/document space is rig units, `+X` right and `+Y` up, with the world
  origin at the rig origin. An attachment adds
  `bone_world * T(pivot.offset) * R(pivot.rotation_rad)` before projection;
  `AttachmentAxes` exposes that origin and its normalized axes.
- Viewport space is physical framebuffer pixels, `+X` right and `+Y` down, with
  a top-left origin. `zoom` is logical pixels per rig unit, so a non-unit
  `pixel_ratio` scales the whole framebuffer without changing the logical fit.
- `framed(min, max, viewport)` is the contract's padding-free `contain` fit:
  the tighter axis sets the zoom, the bound centre is the origin and the pivot
  is `(0.5, 0.5)`. `framed_with` also chooses mirroring.
- `zoom_about(anchor_px, factor)` keeps the world point under the pointer fixed
  and `panned(delta_px)` moves the content by that many physical pixels.
- `project` and `unproject` round-trip for every finite viewport, ratio and
  mirror combination; non-finite points return `None`, and constructors reject
  non-finite, empty or out-of-range inputs with `CameraError`.

The module uses `f64` and pulls no `wgpu` type, with or without the feature.

### Rejected frames

`BuildError` stops the build instead of publishing geometry a host cannot draw
safely:

| Variant | Cause |
| --- | --- |
| `NonFinitePresentation` | `pixels_per_unit`, `scale`, offset or frame height is not finite |
| `NonFiniteGeometry` | a transform, tint, shape size or emitted coordinate is not finite |
| `DegenerateGeometry` | a rect or image has a zero size, or a circle has a zero radius |
| `MissingMesh` | a mesh drawable has no matching `MeshDraw` |
| `InvalidMeshTopology` | positions, UVs and indices disagree, or need no area |
| `InvalidPolygon` | fewer than three points or no valid ear |
| `InvalidClip` | a clip outline has fewer than three points or a non-finite point |
| `MeshBinding`, `Sample` | the shared runtime rejected the sample or the mesh bind |

## Optional `wgpu` feature

The `wgpu` feature is off by default. When a host enables it, the crate depends
on `wgpu =30.0.1` with `default-features = false` and only maps types:

- `blend_state(BlendMode)` returns the fixed-function state the contract fixes
  for `normal` and `additive`, and `None` for `multiply` and `screen`, which
  neither reference host implements.
- `downlevel_limits(&adapter_limits)` is
  `Limits::downlevel_defaults().using_resolution(adapter)`.
- `capabilities_from_limits(&limits)` derives the draw-list capability set.
- `REQUIRED_FEATURES` is `Features::empty()`.

Because Cargo features are additive, the host still selects its own wgpu
backends and features through its own dependency. Nothing here forces a backend
or a device request.

`avengine-animator-schema` and `avengine-animator-runtime` do not depend on this
crate, so they keep building without `wgpu`, without a browser dependency and
without the editor.

## Checks

```sh
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0
cargo test  --locked --manifest-path animator/Cargo.toml -p avengine-animator-render
cargo test  --locked --manifest-path animator/Cargo.toml -p avengine-animator-render --test camera
cargo test  --offline --manifest-path animator/Cargo.toml -p avengine-animator-render --features wgpu
cargo build --offline --manifest-path consumers/native-drawlist/Cargo.toml
```

The last command is the standalone external consumer in
[`consumers/native-drawlist`](../../../consumers/native-drawlist). It lives
outside the animator workspace, enables the `wgpu` feature and runs without a
device.

`tests/reference_poses.rs` takes the reference path: it loads the five
`reference/` and `examples/orbit` documents natively, samples every pose and
clip time recorded in `reference/metrics.json`, and builds the frame with
`Frame::from_document`. It then compares the draw list with the recorded
anchors: node and slot translations, the visible slot set and back-to-front
order, attachment ids, texture assets and regions, tints, clip masks, mesh
vertices and the silhouette bounds. No JSON is parsed between the sample and
the geometry; `serde_json` is a test-only dependency used to read the snapshot.
`tests/frame_validation.rs` covers hidden layers, mirrored rects, non-finite
presentation, tints and shapes, degenerate shapes, invalid mesh topology,
invalid clip outlines, surface sampling errors and the inverse presentation.
`tests/camera.rs` covers the declared axes, fixed contain framing on square and
non-square viewports, project/unproject round trips across pixel ratios and
mirror combinations, zoom about an anchor, panning, attachment axes, the
`Presentation` bridge and every rejected input.

## Deliberate gaps

- No CPU clip application: outlines and item geometry are published, but the
  intersection that emits clipped triangles is adapter work.
- No texture decoding, upload or bind group, no pipeline, shader or blend
  application, and no pixel parity check.
- `multiply` and `screen` are const-expressible but not implemented, matching
  both reference hosts.
- Quad instances stay axis-aligned; a rotated or mirrored rect is emitted as a
  mesh, so a host that only draws quads must convert it.
- `Frame::from_document` samples without a deformation override, so a host that
  composes a crossfade calls `mesh_drawables_with_deform` and `Frame::from_sample`
  itself. The frame never keeps the sampled nodes or slots, only the draw list
  and the sampling context.
