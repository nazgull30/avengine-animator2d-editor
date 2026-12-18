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
  the pipeline.
- `DrawList::from_sample(sample, mesh_drawables, presentation)` preserves the
  sample's `(layer index, draw_order, slot index)` order and never re-sorts it.
  `Rect`, `Circle` and `Polygon` attachments and every mesh become triangle
  geometry; an axis-aligned, positive `Rect` or `Image` becomes the 48-byte
  `QuadInstance` layout instead.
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
cargo test  --offline --manifest-path animator/Cargo.toml -p avengine-animator-render --features wgpu
cargo build --offline --manifest-path consumers/native-drawlist/Cargo.toml
```

The last command is the standalone external consumer in
[`consumers/native-drawlist`](../../../consumers/native-drawlist). It lives
outside the animator workspace, enables the `wgpu` feature and runs without a
device.

## Deliberate gaps

- No CPU clip application: outlines and item geometry are published, but the
  intersection that emits clipped triangles is adapter work.
- No texture decoding, upload or bind group, no pipeline, shader or blend
  application, and no pixel parity check.
- `multiply` and `screen` are const-expressible but not implemented, matching
  both reference hosts.
- Quad instances stay axis-aligned; a rotated or mirrored rect is emitted as a
  mesh, so a host that only draws quads must convert it.
