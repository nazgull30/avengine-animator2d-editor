# avengine-animator-render

Engine-neutral native draw list for one sampled animator frame, plus an
optional `wgpu` mapping and adapter. It implements the crate half of
[`docs/native-render-contract.md`](../../../docs/native-render-contract.md) and
stops there: no instance, device, queue, surface, window, pipeline, shader or
texture upload exists in this crate, and none is created by it. The adapter
borrows a host-owned device, queue, colour target format and pass to upload
one frame's geometry and record its draws.

The host owns the device and the backend. The animator publishes what to draw.

## What it produces

- `Presentation` applies `pixel = (p * pixels_per_unit) * scale + offset` and
  the single `pixel.y = frame_height - pixel.y` flip. It is the only Y flip in
  the pipeline.
- `DrawList::from_sample(sample, mesh_drawables, presentation)` preserves the
  sample's `(layer index, draw_order, slot index)` order and never re-sorts it.
  `Rect`, `Circle` and `Polygon` attachments and every mesh become triangle
  geometry; an axis-aligned, positive `Rect` or `Image` becomes the 48-byte
  `QuadInstance` layout instead.
- `ClipRegion` carries each resolved `SlotRangeMask` outline in presentation
  pixels, so a host adapter can clip triangles on the CPU as the contract
  requires. Clipping never removes a drawable. The `wgpu` adapter does not
  apply the intersection yet; it rejects a clipped frame instead of drawing
  it unclipped.
- `DrawList::batches()` merges only *adjacent* items sharing `(texture, blend,
  clip)`.
- `Capabilities` plus `DrawList::validate` reject a frame that needs an
  undeclared blend mode or a texture region above the host limit, rather than
  silently drawing it as `normal`.
- `triangulate_polygon` is deterministic ear clipping for simple outlines; a
  polygon with no valid ear is rejected.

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

### Host-owned device, target and pass

`PreparedFrame` is the adapter that borrows everything a host owns:

```rust
let target = TargetFormat::new(wgpu::TextureFormat::Rgba8Unorm)?;
let frame = PreparedFrame::prepare(&device, &queue, target, &draw_list)?;
// later, inside the host's own pass:
frame.draw(&mut pass, &host_batches);
```

- `TargetFormat::new` accepts a non-sRGB colour format and rejects an sRGB
  format, because the document and the editor preview blend in encoded
  channel space, and rejects a depth or stencil format.
- `FramePlan::from_draw_list` is pure CPU work: quad instances, mesh vertices
  and indices, and one `PlannedDraw` per adjacent run sharing
  `(texture, blend, clip)` and geometry shape. Order is the draw list's.
- `PreparedFrame::prepare` validates the frame against the device's
  capability set and limits, then creates the frame buffers and fills them
  with `Queue::write_buffer`. It submits nothing; the writes are flushed by
  the host's next submit.
- `PreparedFrame::draw` records into a caller-owned `wgpu::RenderPass`. The
  caller keeps its load operation, viewport, scissor and sample count, and the
  adapter never clears, ends or submits. It binds vertex slot 0 plus instance
  slot 1 or mesh slot 0, the index buffer and the `draw_indexed` call, and
  asks the host's `HostBatches` for the pipeline and bind groups of each
  batch.
- Two prepared frames may be built from one host device and recorded into one
  host pass: nothing in the crate owns a device, queue, surface or window, so
  a second animator instance cannot create its own device.

Because Cargo features are additive, the host still selects its own wgpu
backends and features through its own dependency. Nothing here forces a backend
or a device request in a production build.

`avengine-animator-schema` and `avengine-animator-runtime` do not depend on this
crate, so they keep building without `wgpu`, without a browser dependency and
without the editor.

## Checks

```sh
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0
cargo test  --locked --manifest-path animator/Cargo.toml -p avengine-animator-render
cargo test  --offline --manifest-path animator/Cargo.toml -p avengine-animator-render --features wgpu
cargo build --offline --manifest-path consumers/native-drawlist/Cargo.toml
```

The last command is the standalone external consumer in
[`consumers/native-drawlist`](../../../consumers/native-drawlist). It lives
outside the animator workspace, enables the `wgpu` feature and runs without a
device.

The `wgpu` tests stand in for a real host: a test-only `wgpu` dev-dependency
with one backend and WGSL builds a trivial pipeline, requests a device, fills a
target with a sentinel, records two prepared frames into one caller-owned
pass, and reads the target back as numbers. A discarded encoder must leave the
target byte for byte unchanged, which proves that preparation and recording
neither submit nor clear. When no adapter is available the GPU tests print a
skip reason; the CPU planning tests always run.

## Deliberate gaps

- No CPU clip application: a frame with a clipped item is rejected by
  `PreparedFrame::prepare` instead of drawn unclipped, and the intersection
  that emits clipped triangles is still adapter work.
- No texture decoding, texture upload or bind group, and no pipeline, shader
  or blend application: the host's `HostBatches` selects those per batch, and
  the adapter's only pixel check is the test host's own readback.
- `multiply` and `screen` are const-expressible but not implemented, matching
  both reference hosts, so a frame needing one is rejected before upload.
- A target must not be an sRGB format until blending in linear space is
  measured against the editor preview; the rejection is deliberate.
- Quad instances stay axis-aligned; a rotated or mirrored rect is emitted as a
  mesh, so a host that only draws quads must convert it.
- The vertex layouts are fixed: unit quad in slot 0 plus instances in slot 1,
  or `MeshVertex` in slot 0. A host shader must match them; mismatches surface
  as `wgpu` validation errors at the draw call.
