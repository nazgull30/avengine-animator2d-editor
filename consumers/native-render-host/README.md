# Native render host consumer

An isolated host that consumes `avengine-animator-schema`,
`avengine-animator-runtime` and `avengine-animator-render` from outside the
animator Cargo workspace and renders a real animator clip to pixels without
React, Node, a browser or a window. It is the executable end of
[`docs/native-render-contract.md`](../../docs/native-render-contract.md): the
renderer publishes what to draw, this host owns the instance, adapter, device,
colour target, sampler, pipelines, pass, submission and readback.

## What it proves

The binary, and the integration test that calls the same code, parse
`examples/fabric/animator.ron`, validate it, decode the project's own
`parts/fabric.png` (the host decodes; the render crate never opens a file) and
upload the texture through `RenderResources`. It then samples two real clips of
that project at `0.5 s`:

- `breeze` into the left 160-pixel half of a `320x160` `Rgba8Unorm` target;
- `gust` into the right half, with its own presentation origin.

Each frame becomes a `PreparedFrame` from `Frame::from_document` and is recorded
into one pass the host opened with `LoadOp::Clear`. The pass draws through
host-owned pipelines built from the published `SPRITE_WGSL` and `MESH_WGSL`, and
the adapter asks the host for a pipeline and bind groups per batch. The host
submits and reads the target back through a padded staging buffer, so every
claim below is about real Metal bytes.

The rebind receipt runs last: the host releases the cache for a recreated device
generation (`RenderResources::rebind`), re-uploads the same image on a second
device and re-renders. That is the only reason a second device exists; the
primary render path uses exactly one device.

Verified claims:

- the two frames record four batches: one untextured rectangle (quads) and one
  textured mesh (triangles) per instance, in draw-list order;
- each half has more than a thousand covered pixels and both the cloth's light
  and dark palette families appear in each half, which requires the decoded
  texture bytes to have reached the GPU;
- the host's clear colour survives at both target corners, so the host owns the
  load operation and the instances stay in their halves;
- the two real clips produce different pixels;
- a repeat render of the same prepared frames is byte identical;
- one asset id uploads once and stays resident;
- the rebind reports one eviction and zero resident textures, the new device
  re-uploads once, and its readback is byte identical to the first device's.

## Commands

Run from the repository root. `CARGO_TARGET_DIR` keeps the consumer's build out
of the tree's ignored target directories.

```sh
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0
export CARGO_PROFILE_TEST_DEBUG=0
cargo run  --offline --manifest-path consumers/native-render-host/Cargo.toml
cargo test --offline --manifest-path consumers/native-render-host/Cargo.toml
cargo build --offline --manifest-path consumers/native-render-host/Cargo.toml
```

The consumer pins `wgpu =30.0.1` with `default-features = false` and the
`std`, `metal` and `wgsl` features, so the host, not the renderer, chooses the
backend. Like the draw-list probe, its `Cargo.lock` is generated locally and
ignored, so the commands above resolve against that pin instead of a committed
graph. The test prints `skipped: no Metal adapter ...` and passes when the
machine has no Metal device, exactly like the render crate's own GPU receipts.

## Measured result

Measured on an Apple M1 running macOS, Rust 1.99.1, `wgpu 30.0.1`:

```text
isolated native host
adapter: Apple M1 (Metal, driver )
target: 320x160
project: examples/fabric
instances: breeze@0.5s, gust@0.5s
batches: 4 (2 quads, 2 triangles)
coverage: 3031 / 3042 covered pixels
palette: 1704 / 1698 light and 1053 / 992 dark pixels
instances differ: 1767 of 51200 pixels
repeat render identical: true
first device: 1 uploads, 1 resident, 51200 pixels
rebind: invalidated true, evictions 1, resident 1, pixels identical true
```

`cargo test --offline` passes the same run as
`isolated_host_renders_two_instances_and_rebinds_textures`. No image file is
written: the report is text and the assertions are the receipt.

## Scope and limitations

- The consumer is Metal-only by design because its receipt was measured there;
  the renderer itself stays engine-neutral and this crate's `Cargo.toml` is the
  only place a backend is named.
- The PNG decoder expands only 8-bit `Rgb` and `Rgba` images. A project with
  indexed or grayscale art would be rejected by the host, not by the renderer.
- The pixel expectations are structural, not a texel-by-texel oracle: palette
  families (cream `#f2e2b8` and navy `#232c5a`, the only two colours in
  `fabric.png`) and coverage counts prove the texture and clip reached the GPU,
  and the byte-identity checks prove determinism and the rebind. Bilinear blends
  at stripe edges are deliberately not pinned to exact values.
- Two clips of one project stand in for two animator instances; both share one
  device, one texture id and one pass, which is the rule the renderer promises.
- The adapter `driver` string is empty on this Metal build; the receipt records
  it as reported instead of filling it in.
- No production renderer file changes were required for this consumer.
