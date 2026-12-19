# avengine-animator-wasm-render

Optional browser WebGPU host, an optional WebGL2 generation of the same host,
and narrow WebAssembly bindings over the shared Rust renderer. It is the
browser twin of
[`consumers/native-render-host`](../../../consumers/native-render-host): one host
owns the instance, adapter, device, colour target, pipelines, pass, submission
and readback, while the renderer only publishes the draw list, the two WGSL
sources and the adapter that records geometry into the caller's pass.

The package is deliberately separate from
[`crates/wasm`](../wasm/README.md). A browser without WebGPU never fetches,
compiles or instantiates it, so the JSON adapter and the editor keep loading no
GPU code on that path. Nothing is enabled by default: the workspace test suite
builds no GPU code, and the editor reaches this package only through its lazy
`webgpu/` URL when the stage starts on WebGPU (see
[`animator/editor/src/renderer`](../../editor/src/renderer/README.md)).

A second package adds wgpu's WebGL2 backend for a browser whose
`navigator.gpu` is missing. It is built from the same source by
[`build-webgl.sh`](build-webgl.sh) with `--features wgpu,webgl`, so a WebGPU
browser never downloads GL code and both packages share the frame, shaders,
pipelines and readback.

Both backends present to a canvas as well as offscreen. A canvas generation
records the shared frame into the surface texture and presents it, so a frame
costs one submission and never copies a pixel back; the offscreen generation
keeps the exact readback the receipts measure.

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
| `webgl2_available()` | one boolean; the WebGL2 package reports whether the page can create a WebGL2 context |
| `BrowserRenderer.create_webgl2(width, height)` | async; offscreen WebGL2 host with the same readback, or rejects with a message |
| `BrowserRenderer.create_webgl2_for_canvas(canvas, width, height)` | async; presents every WebGL2 frame to the caller's `<canvas>`, or rejects with a message |
| `BrowserRenderer.create(width, height)` | async; offscreen target for readback, or rejects with a message |
| `BrowserRenderer.create_for_canvas(canvas, width, height)` | async; presents to the caller's `<canvas>` surface |
| `adapter_name`, `adapter_backend`, `adapter_driver`, `max_texture_dimension` | host identity, read once |
| `load_ron(source)` | the project text, once per open |
| `upload_texture(asset, width, height, rgba8)` | decoded straight-alpha RGBA8 texels, once per asset |
| `set_plan(plan)` | one validated evaluation plan per skin, pose, clip or mix edit |
| `clear_plan()` | forget the plan; the next plan frame reports an error |
| `preview_ron(source)` | a draft project for a live gizmo drag; validated like `load_ron`, but only frames read it |
| `clear_preview()` | return the next frame to the committed document, keeping textures and the plan |
| `previewing` | whether a draft document is presenting |
| `encode_frame(clip, time_s, scale, origin_x, origin_y)` | the single-clip recipe path, five primitives in |
| `set_presentation(scale, origin_x, origin_y, frame_height, mirror_x, mirror_y)` | one pane presentation per resize, zoom, pan or mirror change |
| `encode_plan_frame(time_s, scale, origin_x, origin_y)` | the playback path: only time and presentation cross per frame |
| `draw()` | records every prepared frame into one host pass, submits and presents; returns `0` presented, `1` lost or outdated surface, `2` present timeout, `3` no canvas texture, `4` device lost, `5` canvas context lost |
| `recover_surface()` | rebuilds an outdated canvas surface, keeping prepared frames and textures; a lost context reports that a new renderer is needed |
| `resize(width, height)` | follows the canvas backing store and reconfigures the surface without a document reload |
| `presents_to_canvas`, `surface_format`, `canvas_alpha_mode`, `context_lost`, `device_is_lost`, `device_lost_message` | read-only presentation and loss state |
| `read_pixels()` | async; `width * height * 4` top-down RGBA8 bytes, row padding removed; refuses on a canvas generation |
| `prepared_frames`, `last_batches`, `missing_texture_batches`, `resident_textures`, `texture_uploads`, `clear_frames()` | integer lifecycle counters; `missing_texture_batches` counts the batches the last `draw()` presented on the placeholder texel because their artwork was never uploaded |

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

## Build (lazy package)

The build reuses [`crates/wasm/build.sh`](../wasm/build.sh) for the remap flags,
the build slot, the timeout and `wasm-bindgen`, selecting only this package and
its `wgpu` feature:

```sh
CARGO_TARGET_DIR="$PWD/runs/animator/target" \
AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" \
  animator/crates/wasm-render/build.sh "$PWD/animator/crates/wasm-render/pkg"
```

The fallback package carries the `webgl` feature on top of the same build:

```sh
CARGO_TARGET_DIR="$PWD/runs/animator/target" \
AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" \
  animator/crates/wasm-render/build-webgl.sh "$PWD/runs/wasm-render-webgl"
```

The generic script reads `AVENGINE_BUILD_PACKAGE` (default
`avengine-animator-wasm`) and `AVENGINE_BUILD_FEATURES` (default empty), derives
the artifact name from the package name, and applies the same host-path remap to
every package. With neither variable set it builds the JSON adapter exactly as
before: rebuilding `crates/wasm/pkg` into a scratch directory reproduces the four
committed files byte for byte.

The GPU packages are **not committed**. They are unpublished and built on
demand, so [`pkg/`](.gitignore) and `pkg-webgl/` are entirely ignored and a
checkout carries no multi-megabyte GPU module. Regenerating either one is a
local build step; a checkout that skipped it starts no stage and reports the
localized package sentence with a retry instead of a 404.

The production browser bundle ships whichever packages were built: the editor's
[`vite.webgpu.ts`](../../editor/vite.webgpu.ts) and
[`vite.webgl2.ts`](../../editor/vite.webgl2.ts) emit them under `webgpu/` and
`webgl2/` with one reproducible manifest each (same inputs, same bytes and
SHA-256), the portable web layout allowlists exactly those four files per
directory, and [`backends.ts`](../../editor/src/renderer/backends.ts) selects
WebGPU first and WebGL2 second on the studio's default Rust stage, while
[`lifecycle.ts`](../../editor/src/renderer/lifecycle.ts) rebuilds a generation on
a restored context and replays the current document without modifying it.

## Verification

Run from the repository root. The browser receipts need Playwright and a
Chromium that exposes WebGPU or WebGL2; the package receipt needs only Node.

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

NODE_PATH="$PWD/runs/node_modules" \
AVENGINE_WASM_RENDER_PKG="$PWD/runs/wasm-render-webgl" \
  node animator/crates/wasm-render/tests/webgl2_pixels.mjs

NODE_PATH="$PWD/runs/node_modules" AVENGINE_TINT_BACKEND=webgpu \
CHROMIUM_PATH="<chromium>" \
AVENGINE_WASM_RENDER_PKG="$PWD/animator/crates/wasm-render/pkg" \
  node animator/crates/wasm-render/tests/dark_tint_pixels.mjs

NODE_PATH="$PWD/runs/node_modules" AVENGINE_TINT_BACKEND=webgl2 \
CHROMIUM_PATH="<chromium>" \
AVENGINE_WASM_RENDER_PKG="$PWD/runs/wasm-render-webgl" \
  node animator/crates/wasm-render/tests/dark_tint_pixels.mjs

NODE_PATH="$PWD/runs/node_modules" \
AVENGINE_WASM_RENDER_PKG="$PWD/runs/wasm-render-webgl" \
  node animator/crates/wasm-render/tests/webgl2_canvas.mjs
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
`tests/webgl2_pixels.mjs` is the fallback receipt. It removes `navigator.gpu`
before any module runs, loads the WebGL2 package, and asserts that
`webgl2_available()` is true while `webgpu_available()` is false and the host
reports the `Gl` backend. It then reads three things back: a textured fabric
frame with one sprite and one mesh item, the same frame drawn with a flat
one-pixel upload in a fresh generation (different pixels, two colours instead
of dozens), and the committed slot range mask fixture rendered with and
without its mask, where the mask may only remove already painted pixels.
`tests/dark_tint_pixels.mjs` runs on both packages. It loads the synthetic
schema v7 fixture with one textured mesh and two image quads, uploads three
one-texel assets from code and probes the exact pixel of each slot: a mid-gray
mesh maps to the dark end, a white image to the light end and a translucent
red image shows the projected alpha over the opaque clear. It renders the
fixture with the blue dark end, with equal ends and with no dark end; the last
two must hash identically, which is the legacy-pixel guarantee for a disabled
tint, while the blue dark end must move the mesh and shade probes.
`tests/webgl2_canvas.mjs` is the presentation receipt. It builds a
`create_webgl2_for_canvas` generation on a real `<canvas>` in the same
GPU-less page and compares a Chromium screenshot of that element with the same
frame read back from an offscreen generation: painted coverage, colour count,
painted centroid, a fully opaque alpha range, and per-pixel agreement on the
painted texels only, so an upside-down present cannot pass on background
alone. It also asserts that `read_pixels()` refuses on a canvas generation,
that `resize` moves the backing store and the present, that a
`WEBGL_lose_context` loss reports status `5` and a recovery message while a
rebuilt generation on the same canvas after `restoreContext()` presents the
same pixels, and that a Chromium with WebGL disabled reports no WebGL2,
rejects `create_webgl2_for_canvas` with `the browser offers no WebGL2 context`
and still fails the WebGPU entry point on `navigator.gpu`.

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

The WebGL2 fallback receipt on the same host, with `navigator.gpu` removed and
Chromium running its ANGLE/SwiftShader WebGL2 context:

```text
browser WebGL2 fallback pixels
adapter: ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0)),
         SwiftShader driver) (Gl), target 320x160, max texture 2048
webgpu false, webgl2 true, navigator.gpu undefined
fabric: 1 texture, items 2 (quads 1, meshes 1, 72 indices),
        textured 3031px 65 colours, flat 3031px 2 colours
clipping: open 192px, masked 64px, removed 128, added 0
```

The textured coverage is the same `3031` painted pixels the WebGPU receipt and
the native host report for that frame, so the fallback renders the shared frame
rather than a second implementation of it. The clipping fixture draws four
overlapping eight-pixel rectangles in a `320x160` target; masking the middle two
removes exactly the `128` pixels they covered and adds none.

The presenting generation on the same host, measured from a Chromium screenshot
of the `<canvas>` element at device scale 1 against the offscreen readback of
the same frame:

```text
browser WebGL2 canvas presentation
adapter: ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0) (0x0000C0DE)),
         SwiftShader driver) (Gl), format Rgba8Unorm, alpha Opaque, max texture 2048
webgpu false, webgl2 true, navigator.gpu undefined, draw code 0, readback refused: true
visible 320x160: 3031px, alpha 255-255, centroid 160.1,107.7
                (reference 3031px, centroid 160.1,107.7)
agreement: same 100.00% (worst delta 0), vertically flipped 0.00%
resize 200x120: 1122px (reference 1122px), agreement 100.00%, backing store 200x120
context loss: lost true, draw 5, recovery refused;
              restored true, agreement 100.00%
unsupported: webgl2 false, webgl2 -> browser offers no WebGL2 context,
             webgpu -> navigator.gpu is unavailable
```

The presenting frame agrees with the offscreen readback on every texel of the
`3031` painted ones, including alpha, so the canvas path is the same frame and
not a second draw: the same comparison against a vertically flipped copy
matches `0.00%` of the painted texels, which is how orientation is asserted
rather than assumed. After a `WEBGL_lose_context` loss the presenting generation
reports status `5` and refuses in-place recovery, and a generation rebuilt on
the same canvas after `restoreContext()` presents the `100%`-matching frame
again without reloading the document or the page.

## Deliberate gaps

- Presentation is either offscreen or a canvas, one per renderer. A canvas
  generation presents without any readback and `read_pixels()` refuses instead of
  copying; the offscreen generation keeps the exact readback receipt.
- A lost WebGL2 context is reported, not repaired: the canvas listener latches
  `context_lost` for the rest of that generation and `draw` answers `5`, because
  the GL device and every resource it holds die with the context. The flag is
  not cleared when the browser restores the context, since a restored context is
  still a dead device, so the host owner creates a new renderer for the canvas.
  `recover_surface` therefore only rebuilds an outdated surface, and says so
  instead of pretending to recover a loss.
  That listener belongs to the generation and is removed before its closure is
  freed, because the stage drops the surface (which reports a loss) after it has
  detached the canvas: a listener left registered would call a dropped
  wasm-bindgen closure.
- A lost device is reported, not rebuilt here: the host owner creates a new
  renderer, which is what the editor does before falling back.
- The browser canvas is configured with a non-srgb format the adapter offers, so
  the shared pipelines keep their blend state without an sRGB conversion step.
  The WebGPU generation presents premultiplied alpha, which is what makes the
  page composite the cleared pixels over the guides, grid and axes the editor
  draws behind the canvas; wgpu's web backend advertises only `Opaque` for that
  surface even though it accepts `PreMultiplied` when configured. The GL backend
  is capability-led instead: asking it for a mode it does not support traps the
  wasm host, and its reported `Opaque` mode still composites the cleared alpha,
  so the WebGL2 generation uses the first mode the surface reports.
- The canvas receipt reads the composited element through a screenshot, so it
  asserts the pixels the browser shows at device scale 1; a rotated, scaled or
  filtered canvas element is outside it.
- The plan selects the active skin, an optional named pose, the primary clip and
  an optional layer stack or crossfade. Angle presets, ghosts and editing
  overlays stay in the editor and are outside this evaluation.
- One device and one target per `BrowserRenderer`. Two instances in one frame share
  the device and pass, as the native host proves, but nothing here creates a
  second device.
- This crate now presents on both backends, but the editor's renderer choice, its
  loss and unsaved-state checks and its stage wiring are still a follow-up: no
  shared stage or editor module imports the WebGL2 constructor yet.
- WebGL2 uses wgpu's GL backend, which needs a WebGL2 context before it exposes
  an adapter, so the offscreen generation keeps one detached canvas alive for it.
  The GL generation also polls the device after scheduling a readback map and
  sets `GlFenceBehavior::AutoFinish`, because WebGL exposes no fences; the WebGPU
  path never polls and keeps its own event-loop mapping. Neither generation polls
  per frame: presentation only submits and presents.
- Native and non-WebGL2 fallbacks remain out of scope: both browser packages
  build for `wasm32-unknown-unknown` only, and a browser with neither API gets
  an explicit unavailable result rather than a degraded render.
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
  editor marks a generation ready only after its uploads, which is also why the
  first present is never a blank or partial frame.
- A document may still name artwork the host never received: a missing file, a
  failed decode or an image edited away. `RenderResources::batch_texture` reports
  that case instead of erroring, every host binds its own placeholder texel for it, and
  the browser host counts those batches in `missing_texture_batches`. The stage
  draws the same attachment as an untextured silhouette, so it keeps a frame
  rather than trapping the WASM instance and reporting a failure.
