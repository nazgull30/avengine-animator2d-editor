# avengine-animator-wasm-render

Optional browser WebGPU host and narrow WebAssembly bindings over the shared
Rust renderer. It is the browser twin of
[`consumers/native-render-host`](../../../consumers/native-render-host): one host
owns the instance, adapter, device, colour target, pipelines, pass, submission
and readback, while the renderer only publishes the draw list, the two WGSL
sources and the adapter that records geometry into the caller's pass.

The package is deliberately separate from
[`crates/wasm`](../wasm/README.md). A browser without WebGPU never fetches,
compiles or instantiates it, so the JSON adapter, the editor and the Pixi preview
keep loading no GPU code on that path. Nothing is enabled by default: the
workspace test suite builds no GPU code, and the editor reaches this package only
through its lazy `webgpu/` URL after the user chooses WebGPU (see
[`animator/editor/src/renderer`](../../editor/src/renderer/README.md)).

## What it reuses

- `avengine-animator-render::Frame::from_document` builds the frame from a
  validated document with the same runtime sampler and mesh resolver the native
  host and the reference-pose tests use.
- `Frame::from_mix` and `Frame::from_crossfade` build a layered or crossfaded
  frame from the runtime's composed sample and its pre-blended mesh deformation,
  so skinning never samples a layer twice.
- `PreparedFrame::prepare` and `PreparedFrame::draw` prepare one frame and record
  it into the host's pass. The crate never creates a device, pipeline or pass.
- `SPRITE_WGSL`, `MESH_WGSL`, `blend_state`, `SpriteUniforms` and
  `MeshUniforms` are the published shader text and uniform layouts; the binding
  builds the four sprite and four mesh blend pipelines from them.
- `RenderResources` and `GpuAtlas` upload each asset id once and keep the host's
  sampler and texture lifecycle.
- `FramePlan` supplies the planned draw ranges, so the receipt counts what will
  be recorded before the pass opens.

The recipe in [`src/recipe.rs`](src/recipe.rs) is shared with
[`tests/recipe.rs`](tests/recipe.rs): the same `examples/fabric` project,
`breeze` and `gust` at `0.5 s`, scale `0.4`, origins `(80, 100)` and `(240, 100)`
in a `320x160` `Rgba8Unorm` target, and the clear colour `[10, 13, 18, 255]` the
native host uses. The browser harness therefore renders the same frame the
native receipt renders and reports the same invariants from real pixels.

## Narrow bindings

JavaScript never receives a draw list, mesh vertices, UVs, indices or tints.

| Binding | Direction |
| --- | --- |
| `webgpu_available()` | one boolean, `false` in Node |
| `BrowserRenderer.create(width, height)` | async; offscreen target for readback, or rejects with a message |
| `BrowserRenderer.create_for_canvas(canvas, width, height)` | async; presents to the caller's `<canvas>` surface |
| `adapter_name`, `adapter_backend`, `adapter_driver`, `max_texture_dimension` | host identity, read once |
| `load_ron(source)` | the project text, once per open |
| `upload_texture(asset, width, height, rgba8)` | decoded straight-alpha RGBA8 texels, once per asset |
| `set_plan(plan)` | one validated evaluation plan per skin, pose, clip or mix edit |
| `clear_plan()` | forget the plan; the next plan frame reports an error |
| `encode_frame(clip, time_s, scale, origin_x, origin_y)` | the single-clip recipe path, five primitives in |
| `set_presentation(scale, origin_x, origin_y, frame_height, mirror_x, mirror_y)` | one pane presentation per resize, zoom, pan or mirror change |
| `encode_plan_frame(time_s, scale, origin_x, origin_y)` | the playback path: only time and presentation cross per frame |
| `draw()` | records every prepared frame into one host pass, submits and presents; returns a surface status code |
| `recover_surface()` | rebuilds a lost canvas surface, keeping prepared frames and textures |
| `resize(width, height)` | follows the canvas backing store without a document reload |
| `presents_to_canvas`, `surface_format`, `device_is_lost`, `device_lost_message` | read-only presentation and loss state |
| `read_pixels()` | async; `width * height * 4` top-down RGBA8 bytes, row padding removed |
| `prepared_frames`, `last_batches`, `resident_textures`, `texture_uploads`, `clear_frames()` | integer lifecycle counters |

`set_presentation` stores the presentation numbers a host derives from its own
camera: the camera zoom times the device ratio, the world origin in device
pixels before the single Y flip, the canvas backing height and the mirror signs.
The document's `pixels_per_unit` is still multiplied in Rust, so the host and the
renderer cannot disagree about the frame it draws. Without a call the plan frame
keeps the recipe default (`TARGET_HEIGHT`, caller origin), as the pixel receipt
expects. `encode_plan_frame` keeps its four arguments for compatibility; with a
presentation set they are unused.

`FrameReceipt` exposes `items`, `quads`, `meshes`, `mesh_vertices`,
`mesh_indices`, `planned_draws` and `time_s`. A plan is a small JSON with the
active skin, an optional named pose, an optional primary clip and an optional
ordered layer stack or crossfade; every layer time is an offset from the
playhead, so the plan is sent once per edit. A frame request is then only a time
and presentation numbers; the binding samples, builds and uploads geometry
inside WASM. No mesh JSON crosses the boundary per frame, and the receipt's
`time_s` is the sampler's normalized time, which is how a loop wraps without a
second clock.

## Build (opt-in package)

The build reuses [`crates/wasm/build.sh`](../wasm/build.sh) for the remap flags,
the build slot, the timeout and `wasm-bindgen`, selecting only this package and
its `wgpu` feature:

```sh
CARGO_TARGET_DIR="$PWD/runs/animator/target" \
AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" \
  animator/crates/wasm-render/build.sh "$PWD/animator/crates/wasm-render/pkg"
```

The generic script reads `AVENGINE_BUILD_PACKAGE` (default
`avengine-animator-wasm`) and `AVENGINE_BUILD_FEATURES` (default empty), derives
the artifact name from the package name, and applies the same host-path remap to
every package. With neither variable set it builds the JSON adapter exactly as
before: rebuilding `crates/wasm/pkg` into a scratch directory reproduces the four
committed files byte for byte.

The GPU package is **not committed**. It is opt-in, unpublished and never shipped
with the editor, so [`pkg/`](.gitignore) is entirely ignored and a checkout
carries no multi-megabyte GPU module. Regenerating it is a local build step.

## Verification

Run from the repository root. The browser receipt needs Playwright and a
Chromium that exposes WebGPU; the package receipt needs only Node.

```sh
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0
export CARGO_PROFILE_TEST_DEBUG=0
cargo test --locked --manifest-path animator/Cargo.toml -p avengine-animator-wasm-render
cargo build --locked --manifest-path animator/Cargo.toml \
  -p avengine-animator-wasm-render --features wgpu --target wasm32-unknown-unknown

AVENGINE_WASM_RENDER_PKG="$PWD/animator/crates/wasm-render/pkg" \
  node animator/crates/wasm-render/tests/package.mjs

npm install --prefix runs playwright@1.66.0   # verification-only, gitignored
NODE_PATH="$PWD/runs/node_modules" CHROMIUM_PATH="<chromium>" \
AVENGINE_WASM_RENDER_PKG="$PWD/animator/crates/wasm-render/pkg" \
  node animator/crates/wasm-render/tests/browser_readback.mjs

NODE_PATH="$PWD/runs/node_modules" \
AVENGINE_WASM_RENDER_PKG="$PWD/animator/crates/wasm-render/pkg" \
  node animator/crates/wasm-render/tests/playback_pixels.mjs
```

`tests/package.mjs` stages each package next to a `{"type":"module"}`
`package.json`, instantiates it three times with `WebAssembly.instantiate`,
measures the median startup and gzip sizes, asserts that both packages load, that
`webgpu_available()` is `false` in Node, that `BrowserRenderer.create` rejects
with `navigator.gpu is unavailable` instead of trapping, and that the generated
typings take only primitives per frame. `tests/browser_readback.mjs` serves this
crate's `web/` harness with `examples/fabric` and the built package, renders the
two recipe instances into one pass and reads the target back. It also loads the
same page with `navigator.gpu` removed and asserts that zero package requests are
made. `tests/playback_pixels.mjs` renders `examples/mix-and-match`,
`examples/fabric` and `examples/vine` through plans and reads every frame back:
two outfits and the setup pose differ, a loop wraps to the same pixels, a
unit-weight override layer equals the plain clip, both crossfade endpoints equal
their source clips, the vine path spacing moves the chain, and the slot colour
track shifts the painted mean. The production stage itself is checked by
`animator/editor/tests/webgpu-playback.mjs`, which seeks, plays, pauses and loops
on the editor's single transport and fails if the receipt time advances faster
than wall time.

### Measured result

Measured in this worktree on Apple Silicon macOS, Rust 1.99.1, `wgpu 30.0.1` with
the `webgpu` and `wgsl` features, Chromium from Playwright 1.66.0 headless with
`--enable-unsafe-webgpu`:

```text
wasm package receipt (Node, no device)
json-adapter: wasm 6442673 B (gzip 1322467 B), glue 40004 B, types 21000 B, instantiate 6.9 ms
webgpu-renderer: wasm 2507043 B (gzip 612454 B), glue 88634 B, types 15500 B, instantiate 4.2 ms
webgpu-renderer vs json-adapter: wasm 39% raw, 46% gzip, instantiate 60%
node WebGPU available: reported false

browser WebGPU renderer receipt
adapter: (BrowserWebGpu, driver none; the browser masks the adapter name)
target: 320x160  max texture: 8192
prepared 2 frames, 4 batches, 1 upload, 1 resident
receipts: breeze items=2 quads=1 meshes=1 vertices=20 indices=72 draws=2;
          gust   items=2 quads=1 meshes=1 vertices=20 indices=72 draws=2
coverage: 3031 / 3042 of 51200 pixels, bright 1704 / 1698, dark 1053 / 992, differing 1767
timings ms: create 235.6, encode two frames 3.1, draw 1.7, readback 269.7
pixel checksum: 1673744684, repeat identical: true
fallback: unavailable (navigator.gpu is undefined) with 0 package requests

WebGPU plan pixels (offscreen readback, 320x160, scale 0.4)
vine: 0px -> 2805px at 10.4 s, tint shift 307.38 levels, hashes differ
outfits: blue 7025px / winter 3013px / setup 7129px, hashes all differ
fabric: loop, unit override layer and both crossfade endpoints match their plain clips
```

The coverage is the native host's own figure for the same frame (`3031 / 3042`),
which is the pixel-level parity claim of this receipt: the same Rust frame and
shaders rendered by the browser backend cover the same pixels as the Metal host.
Two consecutive runs produced the same pixel checksum; instantiate timings vary by
a few milliseconds between runs, while sizes and pixel metrics did not. The
270 ms readback is dominated by a synchronous `copy_texture_to_buffer` staging
read on the browser backend, measured once per frame; it is a verification path
only. A `create_for_canvas` generation presents through the surface instead and
never copies a pixel back, which is what the editor's renderer choice uses.

## Deliberate gaps

- Presentation is either offscreen or a canvas, one per renderer. A canvas
  generation presents without any readback and `read_pixels()` refuses instead of
  copying; the offscreen generation keeps the exact readback receipt.
- A lost device is reported, not rebuilt here: the host owner creates a new
  renderer, which is what the editor does before falling back.
- The browser canvas is configured with a non-srgb format the adapter offers, so
  the shared pipelines keep their blend state without an sRGB conversion step.
- The plan selects the active skin, an optional named pose, the primary clip and
  an optional layer stack or crossfade. Angle presets, ghosts and editing
  overlays stay in the editor and are outside this evaluation.
- One device and one target per `BrowserRenderer`. Two instances in one frame share
  the device and pass, as the native host proves, but nothing here creates a
  second device.
- WebGL and native fallbacks are out of scope: the package builds with
  `--features wgpu` for `wasm32-unknown-unknown` only, and it reports unavailable
  rather than degrading when `navigator.gpu` is absent.
- The harness decodes the project PNG with `createImageBitmap` and
  `getImageData`, which may apply the browser's colour management; the native
  host decodes the same file with the `png` crate. Both upload straight-alpha
  RGBA8 and the measured palette invariants agree, but byte-for-byte parity with
  the native decode is not asserted.
- The browser masks the adapter name and driver (`""` and `"none"`), so the
  receipt identifies the backend, not the GPU.
- The committed JSON adapter is unchanged by this crate; only the shared
  `build.sh` gained the optional package and feature variables, and its default
  output was re-verified to match `crates/wasm/pkg` byte for byte.
- The editor stage's presenting canvas is not pixel-diffed across plans in
  Chromium: a canvas snapshot can lag the latest present. Plan pixels are
  measured through the same package's offscreen readback instead.
- A frame prepared before its textures are resident must not be drawn: the
  browser host asks for every textured batch's asset and a missing one traps the
  WASM instance. The editor now marks a generation ready only after its uploads,
  which is also why the first present is never a blank or partial frame.
