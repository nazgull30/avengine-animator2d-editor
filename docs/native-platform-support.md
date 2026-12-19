# Native host platform support

Status: **published evidence, desktop Metal, Android GLES and Chromium WebGPU or
WebGL 2 measured; no Windows, Linux or WebKit GPU run.** This document
consolidates what the committed native hosts prove, which devices produced the
receipts, and what remains unmeasured. It
is the platform half of
[`docs/native-render-contract.md`](native-render-contract.md): the contract fixes
what one frame owns, this page records where that ownership has actually run.

Evidence revision: `2ff481d`, which retires PixiJS and presents, previews and
exports through the Rust renderer in both the browser and the native consumers.
The native receipts below date from `d0d19c4` and were not re-measured on a
device in this pass; the browser rows and the published-bundle section were
measured at `2ff481d`.

Since `3df7f2d` the editor presents through the browser Rust renderer instead:
the WebGPU package and its WebGL2 generation described in
[`animator/editor/src/renderer/README.md`](../animator/editor/src/renderer/README.md).
That is a wasm build of the same renderer the native consumers use, not a native
device, so the receipts below still come from the consumer binaries and the
gaps in this page stand.

## Host responsibilities, tested

Each consumer is an independent Cargo root outside the `animator` workspace and
pins `wgpu =30.0.1` with `default-features = false`. The renderer crates stay
`wgpu`-free; only the host enables a backend and creates an instance, adapter,
device, target, pipelines, pass, submission and readback.

| Host | Backend compiled by its manifest | What it owns beyond the draw list | Receipt |
| --- | --- | --- | --- |
| `consumers/native-drawlist` | none (`std` only) | nothing device-side; prints camera centre, instance size and the requested texture limit | no GPU |
| `consumers/native-render-host` | `metal`, `wgsl` | decode, upload, two clips in one pass, padded readback, device-generation rebind | Metal on Apple M1 |
| `consumers/native-frame-parity` | `metal`, `wgsl` | native baseline for the committed browser cases, the comparison of one browser capture per backend, frame-cost benchmark | Metal on Apple M1 |
| `consumers/native-preview` | `metal`, `wgsl` | JSON request, allowed-root texture resolution, bounded sheet, PNG encoding | Metal on Apple M1 |
| `consumers/native-render-android` | `gles`, `vulkan`, `wgsl` | armv7 build, forced single backend, readback checks, RSS and timing report | GLES on Galaxy A10; Vulkan refused by the platform loader |

Tested commands, run from the repository root:

```sh
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0
export CARGO_PROFILE_TEST_DEBUG=0

# Draw list without a device.
cargo run --offline --manifest-path consumers/native-drawlist/Cargo.toml

# Metal host: render receipt then the same run as an integration test.
cargo run  --offline --manifest-path consumers/native-render-host/Cargo.toml
cargo test --offline --manifest-path consumers/native-render-host/Cargo.toml

# Preview sidecar: build it once, then run its six-test receipt.
cargo build --offline --manifest-path consumers/native-preview/Cargo.toml
cargo test  --offline --manifest-path consumers/native-preview/Cargo.toml

# Parity comparison and frame benchmark.
cargo test --offline --manifest-path consumers/native-frame-parity/Cargo.toml
cargo run  --offline --manifest-path consumers/native-frame-parity/Cargo.toml \
  --bin browser-frame-parity -- baseline runs/browser-frame-parity
NODE_PATH="<playwright-modules>" node \
  animator/crates/wasm-render/tests/browser_frame_parity.mjs \
  runs/browser-frame-parity --renderer webgpu --package "$PWD/runs/wasm-render"
cargo run  --offline --manifest-path consumers/native-frame-parity/Cargo.toml \
  --bin browser-frame-parity -- compare webgpu runs/browser-frame-parity
cargo run  --release --offline --manifest-path consumers/native-frame-parity/Cargo.toml \
  --bin native-frame-bench -- runs/native-bench

# Android device run; builds, pushes to one temporary folder, removes it on exit.
consumers/native-render-android/scripts/run-on-device.sh
```

`cargo run` for `consumers/native-frame-parity` needs `--bin`: the manifest has
two binaries and no `default-run`, so the bare form fails with "could not
determine which binary to run". `compare` also needs a browser capture for that
backend first; without one it stops with
`open runs/browser-frame-parity/webgpu/sprites@0.000.png: No such file or
directory` and produces no report. Nothing here installs an APK or changes a
device setting.

The renderer crate's own receipts use the same pattern inside the workspace:

```sh
cargo test --locked  --manifest-path animator/Cargo.toml -p avengine-animator-render
cargo test --offline --manifest-path animator/Cargo.toml -p avengine-animator-render --features wgpu
```

## Devices and measured backends

| Platform | Device / adapter | Backend | Status | Evidence |
| --- | --- | --- | --- | --- |
| macOS, Apple silicon | Apple M1, macOS 15.1 | Metal | **measured**, production draw list read back | host, parity, benchmark, sidecar receipts below |
| Android 10, armv7 | `SM-A105FN` Galaxy A10, Exynos 7884B, Mali-G71 | OpenGL ES | **measured**, ES 3.2 `v1.r19p0-01rel0` | `run-on-device.sh` on the attached device |
| Android 10, armv7 | same device | Vulkan | **unavailable**, loader enumerates 0 physical devices | host exits `2`; probe and `cmd gpu vkjson` separate loader from driver |
| Windows x64 | none | Vulkan | **untested**: no manifest enables `vulkan` for a Windows host | target compiles only; no device |
| Windows x64 | none | DX12 | **untested**: no committed animator host enables `wgpu`'s `dx12` feature and none was run | none |
| Linux x64 | none | Vulkan | **untested**: no manifest enables `vulkan` for a Linux host | target compiles only; no device |
| Browser, WebGPU | Chromium 141, Apple M1, `metal-3` adapter, 23 features | WebGPU (wasm host) | **shipped and measured**: still and animated frames, device recovery, timing | `animator/editor/tests/browser-renderer-compatibility.md`, capture in `runs/browser-compatibility` |
| Browser, fallback | Chromium 141, `ANGLE (Apple, ANGLE Metal Renderer: Apple M1)` | WebGL 2 (wasm host, same crate plus `webgl`) | **shipped and measured**: the fallback that runs when `navigator.gpu` is missing or refuses | `reference/browser-parity` captures plus the same compatibility matrix |
| Browser, neither backend | Chromium with WebGPU shadowed and WebGL 2 disabled | none | **shipped**: one localized sentence and a retry, no canvas, no crash | same matrix, "neither backend" row |

## What a published bundle ships

The web archive is a static bundle plus two lazy renderer packages emitted from
the same checkout: `webgpu/` for the WebGPU host and `webgl2/` for the fallback
built from `crates/wasm-render` with `--features wgpu,webgl`. Each is a
wasm-bindgen module (2.4 MB and 6.1 MB) with a `manifest.json` of per-file
SHA-256, and a browser fetches only the one it selects. The packer refuses a
bundle whose package is missing, inconsistent with its manifest, or different
from the prebuilt directory, so a release cannot ship a stage that never starts
or a module older than the source beside it; `docs/releasing.md` step 3 rebuilds
both first. The portable folder carries the same two directories inside
`animator/editor/dist` and serves them from its loopback launcher.

There is no native fallback in the browser: a page without either backend keeps
unsaved edits, revision and history, reports one localized sentence naming the
cause (`unsupported`, `package`, `adapter`, `device-lost`, `surface-lost`,
`timeout`, `exception`) and retries by remounting the stage. Chromium's
WebGL 2 is itself ANGLE over Metal on this macOS host, so the fallback receipt
covers the ANGLE path and not a native GL driver.

The only attached physical Android device is the Galaxy A10 above. No Windows,
Linux, iOS or arm64 Android *native* host produced a pixel receipt, and the
browser WebGPU row above is a wasm host rather than a native one, so no
native WebGPU receipt exists. No receipt is inferred from the loader's version
string: `vkEnumerateInstanceVersion`
reports 1.1.0 on that device while `vkEnumeratePhysicalDevices` returns zero
through `libvulkan.so`. The vendor module opened by absolute path does enumerate
one Mali-G71 at API 1.1.108, but it exports no
`vk_icdNegotiateLoaderICDInterfaceVersion`, so the platform loader finds no ICD
and a `wgpu` Vulkan request correctly fails instead of falling back. See
[the Android guide](../consumers/native-render-android/README.md) for the probe
transcript.

## Metal results

Apple M1, macOS 15.1, Rust 1.99.1, `wgpu 30.0.1`, re-run on 2026-12-18 with the
commands above.

| Receipt | Result |
| --- | --- |
| Native host | adapter `Apple M1` (Metal); `320x160`; 4 batches (2 quads, 2 triangles); coverage 3031 / 3042; palette 1704 / 1698 light and 1053 / 992 dark; 1767 of 51200 pixels differ between clips; repeat identical; rebind: 1 eviction, 0 resident, re-upload 1, pixels identical |
| Render crate | 71 tests pass without `wgpu`, 129 with it, including the Metal capture, blending and clip receipts |
| Preview sidecar | 6 tests pass, including a `256x128` fabric sheet and a `384x128` masked marionette sheet with byte-identical repeats |
| Parity comparison | 14 tests pass, 11 metric and bench rules plus 3 over the committed manifest; the aligned rejection counts belong to `d0d19c4` |
| Frame benchmark | Reproduced warm medians within about 5 % of the committed table: motion 1.417 ms wall, dense 16 384-vertex mesh 1.251 ms wall, GPU pass 0.040 and 0.107 ms |

The parity and benchmark numbers quoted in
[`consumers/native-frame-parity`](../consumers/native-frame-parity/README.md)
belong to `d0d19c4`, and the comparison of record is the
[browser parity baseline](../reference/browser-parity/README.md). At this
revision the crate's 14 device-free tests pass, 11 of them in the library and 3
in `tests/browser_baseline.rs`; the browser capture and the frame benchmark were
not re-run here, so their numbers keep the earlier revision.

### Comparison tolerances

The comparison reduces both products to coverage, a painted bounding box, a mean
painted colour and a 16x16 colour grid, and compares them per case. Applied
bounds: coverage 2 % (`sprites`, `tint`, `meshes`) to 6 % (`mask`); bounding box
3–4 px; grid L1 2 % to 6 %; mean colour 6–8 levels; cell colour 2.0–4.0; cell
peak 16–64. The `mask` case compares geometry only because the reference rigs
carry no document colour. Each case also declares a wrong frame that the same
bounds must reject, and a camera-pan control about 6.4 output pixels wide must
fail. A narrower bound would fail the committed measurement; a wider one would
stop rejecting the declared wrong frames.

### Metal benchmark limits

The `native-frame-bench` table is host wall-clock time on one shared M1 at
1-minute load 2.2, release profile, `512x512`, 10 warmup and 40 measured frames.
Repeat medians move about 5 %, the cold first frame up to 15 %, so read it as an
order of magnitude, not a budget. `readback` includes GPU completion because
mapping waits; `gpu` is a timestamp span and is absent without
`TIMESTAMP_QUERY`; there is no allocator statistic in `wgpu` 30, so the memory
rows are uploaded image bytes and prepared CPU geometry bytes, not device heap
totals. No vsync or frame-pacing measurement exists, and the 38-texture raptor
set exceeds the contract's proposed 16-texture budget.

## Android results

`SM-A105FN`, Android 10 (API 29), `armeabi-v7a` only, Mali-G71, NDK
`29.0.14206865`, Rust 1.99.1, `wgpu 30.0.1`, dev profile with
`CARGO_PROFILE_DEV_DEBUG=0`, `--iterations 3`. Re-run on 2026-12-18:

```text
=== gles
adapter: Mali-G71
adapter-backend: Gl
driver-info: OpenGL ES 3.2 v1.r19p0-01rel0.###other-sha0123456789ABCDEF0###
baseline: accepted
max-texture-2d: 8192
batches: 4 (2 quads, 2 triangles)
coverage: 3031 / 3042 covered pixels
palette: 1704 / 1698 light and 1054 / 1024 dark pixels
instances-differ: 1768 of 51200 pixels
repeat-identical: true
alpha: 5749 partial, 324 opaque, premultiplied true
clip-mask: 3031 covered before, 1562 after, region cleared true
textures: 1 uploads, 1 resident
timing-ms: prepare 0.96 best / 0.98 median, render 22.38 best / 22.96 median
rss-kib: 12360 before, 35908 uploaded, 39740 after
result: verified

=== vulkan
adapter-error: no adapter: vulkan backend requested, No suitable graphics adapter found; vulkan found no adapters, metal not requested, dx12 not requested, gl not requested, webgpu not requested
result: backend-unavailable
```

The `render` figure covers pass recording, submission and a synchronous mapped
readback, so it is a functional upper bound, not a GPU frame time. The Vulkan
result is the real outcome and not a fallback: GLES is the only Android backend
that has drawn a 2D animator frame. `scripts/check-vulkan.sh` keeps the loader
diagnosis, and the run leaves no app installed.

## Native preview sidecar

The standalone MCP server never runs Cargo. A host builds the sidecar and points
two absolute environment variables at it; only the host sets them, no tool
argument chooses the executable or the allowed root:

```sh
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0
cargo build --offline --manifest-path consumers/native-preview/Cargo.toml
AVENGINE_ANIMATOR_NATIVE_PREVIEW="$PWD/runs/target/debug/avengine-animator-native-preview" \
AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT="$PWD/examples" \
node animator/mcp/server.mjs
```

`AVENGINE_ANIMATOR_NATIVE_PREVIEW_TIMEOUT_MS` bounds one render (1–120000 ms,
default 20000). `AVENGINE_ANIMATOR_NATIVE_PREVIEW_BACKEND` selects `metal`
(default), `primary`, `vulkan`, `dx12` or `gl`, but only among the backends the
binary was built with: the committed manifest enables Metal, so a Linux or
Windows build needs the matching `wgpu` feature before that variable can select
it. Untested.

Textures resolve only under the allowed root; absolute paths, `..` and symlinks
that resolve outside it are refused before a file is read, and the sidecar never
opens the document. PNG textures decode with the sidecar's PNG reader and static WebP
textures through the shared bounded `avengine-animator-image` decoder (lossy VP8,
lossless VP8L and VP8X with straight alpha), capped at 8192 pixels per side,
16,777,216 pixels and 32 MiB of encoded WebP input. The renderer then uploads
textures only up to 2048 pixels per side, so a larger PNG or WebP fails with
`native_preview_failed`. Animated, truncated, malformed or oversized WebP inputs
are refused before rendering as `unsafe_asset` with the decoder's stable code in
the message; re-encode or resize them as static PNG or WebP within those limits. Build the sidecar locally with the
command above; no prebuilt native binary is downloaded. Rendering a private
document succeeds only through the sidecar: a missing binary or root, no
adapter or a render failure is one `native_preview_unavailable` or
`native_preview_failed` envelope, with no Chromium fallback. `overlays`, `bones`
and `node` are rejected with `invalid_argument` because the native renderer has
no editor overlay pass, and the fitted camera is the editor's 16 px contain
margin over the sampled poses, not the user's current camera. `node --test
animator/mcp/tests/standalone-native-preview.mjs` passes 9 tests covering
arguments, containment, failures, timeout, the unchanged revision and dispatch
through the real stdio server.

## Reproduction summary

| Claim | Command |
| --- | --- |
| Draw list is device-free | `cargo run --offline --manifest-path consumers/native-drawlist/Cargo.toml` |
| Metal host renders, rebinds and repeats byte-identically | `cargo run --offline --manifest-path consumers/native-render-host/Cargo.toml` |
| Preview sidecar renders bounded sheets | `cargo test --offline --manifest-path consumers/native-preview/Cargo.toml` |
| Sidecar tool contract and allowed root | `node --test animator/mcp/tests/standalone-native-preview.mjs` |
| Native comparison rules | `cargo test --offline --manifest-path consumers/native-frame-parity/Cargo.toml` |
| Frame costs on Metal | `cargo run --release --offline --manifest-path consumers/native-frame-parity/Cargo.toml --bin native-frame-bench -- runs/native-bench` |
| Android GLES pass and Vulkan refusal | `consumers/native-render-android/scripts/run-on-device.sh` |
| Two-binary manifest | the bare `cargo run` form fails with "could not determine which binary to run"; add `--bin browser-frame-parity` or `--bin native-frame-bench` |

Compile-only checks recorded on 2026-12-18, no device:

```sh
cargo check --offline --manifest-path consumers/native-render-host/Cargo.toml --target x86_64-pc-windows-msvc
cargo check --offline --manifest-path consumers/native-render-android/Cargo.toml --target x86_64-pc-windows-msvc
cargo check --offline --manifest-path consumers/native-render-android/Cargo.toml --target x86_64-unknown-linux-gnu
```

All three finish. The Metal-only manifest compiles for Windows and Linux but
enables no backend feature for those targets, so the checks are portability
evidence, not platform receipts; that the Android manifest's `vulkan` and `gles`
features compile for Windows and Linux is likewise not a run.

## Remaining regressions and gaps

- **Editor binding.** The browser renderer is the wasm build of the renderer, on
WebGPU or its WebGL2 generation, and nothing in the editor constructs a native
instance, adapter or device. Every native result above comes from a consumer
binary, never from the shipped editor path.
- **Browser breadth.** The browser receipts are Chromium 141 on Apple silicon only:
  WebGPU on a `metal-3` adapter and its ANGLE-over-Metal WebGL 2 fallback. No
  Firefox, Safari or WebKit run was made in this pass because the local
  Playwright cache holds no WebKit build, and no Windows, Linux, Android or iOS
  browser was measured. A browser without `navigator.gpu` falls back to WebGL 2,
  and one without either reports the localized sentence instead of a stage.
- **Windows and Linux.** Vulkan and DX12 have no runtime receipt. The committed
  consumer manifests enable Metal (host, parity, preview) or GLES plus Vulkan
  (Android); a Windows or Linux receipt needs a host built with that backend and
  an adapter on the machine.
- **Android Vulkan.** The Galaxy A10 driver exposes Vulkan to the platform
  service and to a direct vendor `dlopen`, but not through `libvulkan.so`, so the
  Vulkan path is unverified rather than failed. No other Android device was
  tested, and no app-context (`u:r:shell:s0` versus app) difference is measured.
- **Blend modes.** `normal` and `additive` follow the VFX reference; `multiply`
  and `screen` exist only in the native reference shaders and were measured only
  on Metal. The editor, VFX and Avengine hosts have not adopted them.
- **Colour space.** Blending in encoded space on a non-sRGB `Rgba8Unorm` target
  is measured on Metal; an sRGB swapchain path, which Avengine prefers, is not.
  An sRGB target is rejected rather than silently converted.
- **Mobile cost.** Android timings are dev-profile functional numbers with a
  synchronous readback; no release-profile, thermal or battery claim exists.
- **Parity currency.** The browser capture feeding the comparison belongs to the
  evidence revision and was not regenerated here; a shifted editor stage would
  need a fresh capture before the comparison is meaningful again.

MCP tool names and counts are not restated here; they change independently of the
renderer. Read [`animator/mcp/README.md`](../animator/mcp/README.md) and
`animator/mcp/tools.json` for the current surface.
