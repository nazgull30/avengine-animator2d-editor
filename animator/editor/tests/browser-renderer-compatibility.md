# Browser renderer compatibility

Reproducible coverage of the Rust stage on this machine, captured with
`tests/browser-renderer-compatibility.mjs`. The harness drives the production
bundle from `dist` under a nested `/releases/v0.1.0/` path, so the lazy
`webgpu/` and `webgl2/` packages resolve exactly as they do on a release. Every
assertion is a text metric read from the page or computed from a canvas
screenshot; no image is attached to this file.

```sh
npm run build:pages
NODE_PATH="$PWD/../../runs/node_modules" node tests/browser-renderer-compatibility.mjs ../../runs/browser-compatibility
```

The run needs both built packages (`animator/crates/wasm-render/pkg` and
`pkg-webgl`) and Playwright's Chromium. Without the packages it prints the gap
and exits zero, because there is no stage to measure without them.

WebKit is measured separately, from the same production bundle, with
`tests/webkit-startup-timeout.mjs`:

```sh
NODE_PATH="$PWD/../../runs/node_modules" node tests/webkit-startup-timeout.mjs ../../runs/webkit-startup-timeout
```

That run also reports its own gaps and exits zero when no bundle or no
Playwright WebKit is installed. It covers the startup cases and the guide layer:
a solid reference goes in through the real file chooser, and the guided and
guide-free captures of the same pane decide the stage backdrop and the guide
colour, so the compositing checks are region shares over those two captures and
Preview is checked for the measured guide colour instead of a fixed value.

## Measured coverage

Measured on the host, Chromium 161.0.8219.4 (Playwright 1.66.1, headed, Metal);
the switching and recovery rows come from one full run.

| Browser surface | Value |
| --- | --- |
| `navigator.gpu` | present |
| WebGPU adapter | `apple`, `metal-3`, 26 features, `maxTextureDimension2D` 16384 |
| WebGL2 renderer | `ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)` |
| WebGL2 version | `WebGL 2.0 (OpenGL ES 3.0 Chromium)`, `MAX_TEXTURE_SIZE` 16384 |

| Path | Presenting backend | Metrics |
| --- | --- | --- |
| WebGPU available, Rust mode | WebGPU, `Bgra8Unorm` | 2545 colours, 18.2 % non-uniform, 120 frames p50 16.7 ms / p95 18.5 ms, wasm fetched once |
| `requestAdapter` throws | WebGL2 | 2545 colours, 18.2 % non-uniform |
| `requestAdapter` stalls past the start budget, then answers `null` | WebGL2 | fallback presents inside 25 s, one stage canvas, 2545 colours, the late answer adds no canvas, no page error |
| `navigator.gpu` deleted (as a real browser without WebGPU) | WebGL2 | 2545 colours, resize 2511 colours, context restore generation 2 with 2511 colours, 120 frames p50 16.7 ms / p95 18.4 ms, no `webgpu/` request |
| WebGPU and WebGL2 both unavailable | none | localized sentence naming both backends, no canvas, the retry; restoring WebGL2 and pressing it presents 2545 colours |
| WebGPU device destroyed | WebGPU | one replacement device, generation 2, 2545 colours, unsaved edit exported |
| Repeated project opens (Orbit, Fabric, Ribbon ×2) on forced WebGL2 | WebGL2 | six opens, one wasm fetch, 0 fresh canvases, 0 new WebGL2 devices, 12.5 → 21.0 MiB JS heap (+8.4), no page error |
| Repeated project opens on WebGPU | WebGPU | six opens, one wasm fetch, 0 fresh canvases, 0 new WebGPU devices, 12.3 → 16.4 MiB JS heap (+4.1), no page error |
| A device destroyed after six WebGPU opens | WebGPU | one replacement device, generation 2, 2545 colours, the same artwork replayed, stored preference untouched |
| Three opens in one burst on WebGL2 (superseded builds) | WebGL2 | 0 devices requested, one canvas, a presented frame, no page error |
| A lost context and a project open racing the restore | WebGL2 | the new stage presents on WebGL2, no fallback, no page error |
| Stored `webgpu` choice, no query override, then a project open | WebGL2 | backend unchanged, storage still `webgpu` |
| Temporary fallback with `webgpu` stored, then the environment recovers | WebGPU | no canvas and the retry offered during the fallback, storage still `webgpu`, the next project retries the Rust stage on one fresh device |
| Default start, nothing stored | WebGPU | the Rust stage presents and fetches its package, no preference is written |
| Stored `pixi` choice, no query override | WebGPU | the stale value is rewritten to `webgpu` on read, the control names the only renderer, and the package presents 2545 colours again |

The `webgpu/` package is fetched once on the WebGPU path and never on the
WebGL2 path. The `webgl2/` package is fetched once on the fallback path. The
studio carries a single stage, so every presenting row also asserts one Rust
pane, one canvas and no `.stage:not(.webgpuStage)` element: a second renderer
that reappeared would fail the run rather than cover a blank canvas.
The matrix above never edits a rig after a switch. That gap now has its own
focused check: from `animator/editor` run
`node tests/rust-stage-live-edits.mjs ../../runs/rust-stage-live-edits` after
`npm run build:pages`. It switches Orbit → Ribbon, grabs the first cubic
tangent (`1 control1`) of the Ribbon bone path, drags it 36×24 px, cancels
with Escape, drags again, checks one Undo and one Redo, then opens the
pennant mesh fixture and moves vertex 0, and finally switches back to Orbit
and changes the Head rest angle from 0 to 42. One run on WebGPU (Metal)
measured a committed tangent delta of +22.77 / −15.18 rig units at a stage
scale of 1.58, 12 stage paints during the uncommitted preview, one revision
per commit, no revision from Escape, and no page error on any backend
switch.

## Safari and WebKit evidence

The reported Safari 18.1 hang was reproduced on this machine with Playwright
WebKit 27.2, which is a different engine build from the user's Safari but the
same WebKit family. Against the review server's production bundle at
`?renderer=webgpu`, WebKit reported no `navigator.gpu`, requested
`webgl2/manifest.json`, `webgl2/avengine_animator_wasm_render.js` and its wasm
with HTTP 200, then raised one uncaught page error,
`Unreachable code should not be executed (evaluating
'wasm.wasm_bindgen_…_convert__closures…')`, and left the status line on
"Starting the Rust renderer…" for at least 17 s with no canvas. That is the
reported startup: the WebGL2 wasm host panicked inside a future the page never
settled, and the stage had no startup budget to leave it. Safari 18.1 exposes no
`navigator.gpu` on its own, so the stall was on the fallback path, not on a
WebGPU adapter.

The cause is the Rust surface configuration, not a WebGPU adapter. The WebGL2
host asked for `CompositeAlphaMode::PreMultiplied` unconditionally, while the
GL backend advertises only `Opaque`; `surface.configure` rejects the mode and
the wasm host traps inside the future, so the JS promise never settles. The
host now chooses from the reported capabilities, with premultiplied alpha when
offered and the first reported mode otherwise. The WebGL2 context keeps its
alpha channel (`getContext` is made with default `alpha: true` and
`premultipliedAlpha: true`; only `antialias: false` is set), so the page still
composites the cleared pixels and the reference guides remain visible behind
the artwork.

After both fixes - the Rust alpha choice and the JS startup budget - WebKit
27.2 with a package built from this checkout presents WebGL2 in 0.2 s with 11
items and one canvas, a WebGPU stub is abandoned at 8.2 s and WebGL2 presents,
and an unavailable or hanging package ends on the localized timeout sentence
with no canvas and the retry at 8.3 s. The WebGL2 run also reads the presented
canvas back as text metrics: 2414 colours, 14.8 % non-uniform opaque pixels, so
the WebKit evidence is real pixels and not only draw code and item count. These
runs are `tests/webkit-startup-timeout.mjs`; only the routed responses in the
first and third runs are simulated. The Chromium matrix rows are separate
evidence and are not a substitute for a Safari run: no Safari session or Remote
Automation setting was touched.

The same run covers the guide layer. On WebKit 27.2 the solid reference measured
`117,17,122` over the `25,28,34` stage backdrop and filled 81.9 % of the pane,
while 0.0 % of the artwork interior changed, so the guides are composited behind
the artwork; Preview then kept 0.00 % of that guide colour with the plan
reporting `data-guides="0"`. Both colours are measured from the capture pair -
the backdrop is the guide-free pane's dominant colour and the guide colour is the
most common colour the guide changed - so the checks are region shares and never
fixed cross-engine colours.

## Findings

- **The wasm-bindgen closure error on the WebGL2 stage is fixed at the
  source.** While the editor remounted the stage on repeated example opens, the
  page could throw `closure invoked recursively or after being dropped`. The
  `webgl2` host registers `webglcontextlost` / `webglcontextrestored` closures
  on the canvas; the stage detached the canvas and then freed the generation,
  and dropping the surface reports a loss, so the browser called a closure
  wasm-bindgen had already freed. `BrowserRenderer` now removes every canvas
  listener in its own `Drop` before those closures are freed, so the error
  cannot occur instead of being tolerated: all four runs after the fix raised
  no uncaught page error, and the harness fails on any page error at all.
- **One Rust device across project opens.** Opening an example remounts the
  editor, but the primary stage now keeps its canvas, surface and device in a
  small module cache between mounts. Six opens on either backend requested no
  new device and created no fresh canvas, and the third row above shows the
  first and second visits to each example presenting the same artwork
  signature. Replacing a project clears the previous document, plan and
  texture set before the new uploads, so the reused host cannot present stale
  art. Only the primary stage uses the cache; previews and captures own their
  renderers. GPU memory is not measurable from the page, so the heap figures
  stay a JS-heap observation, not a proven GPU measurement.
- **A lost WebGPU device is recreated, not demoted.** Destroying the device
  while the editor was idle produced exactly one replacement device, advanced
  the generation to 2, replayed the current project and playhead and presented
  the same artwork again. The stored renderer preference was untouched, so a
  transient loss no longer forgets the choice. A lost WebGL2 context discards
  its host for the same reason, and the restore rebuilds on a fresh canvas.
- **The remembered renderer choice survives a supported project switch.**
  With `avengine.animator.renderer` set to `webgpu` and no `?renderer=`
  override, opening another project keeps the WebGL2 stage and leaves the
  stored value alone. A test that starts without either is initialization, not
  preference loss.
- **A temporary fallback ends only the current presentation.** With `webgpu`
  stored and both Rust backends declined for one mount, the editor presents the
  localized failure sentence with no canvas and the retry, and writes nothing
  to storage. Once the environment recovers, the next project open presents on
  the Rust stage again on one fresh device, so a transient failure no longer
  forgets the choice.
- **A lost WebGPU device now returns on a fresh device.** It used to fall back
  to the other renderer even when WebGL2 was available; the replacement path
  keeps the requested backend because the remembered preference stays `webgpu`.
- **A stale `pixi` preference cannot disable the stage.** A value written by a
  build that still carried the second renderer is rewritten to `webgpu` on read,
  so an old link or a rollback lands on the Rust stage instead of a page with no
  renderer at all. `?renderer=pixi` is the same kind of alias.
- **Capability detection is presence-based** (`"gpu" in navigator`). A test
  that only sets `navigator.gpu = undefined` still makes the studio fetch the
  WebGPU package before falling back; a real browser without WebGPU has no such
  property, so this harness deletes it.
- **The WebKit WebGL2 startup panic was an unsupported alpha mode.** The GL
  surface reports only `Opaque`, and configuring it with `PreMultiplied` traps
  the wasm host before the JS promise settles. The host now chooses a reported
  mode, preferring premultiplied alpha when the surface offers it. `webgl2-stage`
  in Chromium and the WebKit 27.2 run now present, and the WebGL2 context still
  keeps its alpha channel for the guide layer.
- **Startup is bounded.** Each backend attempt has an 8 s budget. A pending
  `requestAdapter`, `requestDevice` or wasm future is recorded as a `timeout`
  attempt and the next backend is tried, so a browser that exposes a broken
  WebGPU or a panicking wasm host reaches WebGL2, or ends on a localized
  failure sentence with no canvas and the retry, instead of an endless
  "Starting" line. The abandoned call cannot be
  cancelled; a host that arrives late is freed and never mounted, which the unit
  test pins and WebKit shows as one stage canvas with no page error.

## Limitations

- WebKit coverage is the startup path, the presented WebGL2 canvas read back as
  text metrics (2414 colours, 14.8 % non-uniform) and the guide layer as region
  shares behind the artwork and in Preview, all on WebKit 27.2. Guide
  compositing is measured within WebKit rather than compared pixel for pixel
  with Chromium, and Safari 18.1 itself was not automated because that needs
  Remote Automation, a system setting.
- One engine: Chromium 161 with Metal 3 on an Apple M1. Firefox and Safari
  WebGPU, and any Windows/Linux adapter, are not covered here.
- Headed Chromium on the host GPU is required for readable GPU pixels; a
  headless SwiftShader run would present nothing and is not used.
- A WebGL2 context loss/restore is the fallback's loss recovery; a WebGPU
  `device.lost` is covered but a lost WebGL2 device without a canvas event is
  not.
- Timing is `requestAnimationFrame` interval on this host, not a frame-time
  profile of the GPU. Heap figures are `performance.memory` JS heap only.
