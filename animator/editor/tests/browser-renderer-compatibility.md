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
and exits zero, because the PixiJS stage is still a correct studio.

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
| WebGPU available, Rust mode | WebGPU, `Bgra8Unorm` | 60 colours, 3.7 % non-uniform, 120 frames p50 16.7 ms / p95 18.4 ms, wasm fetched once |
| `requestAdapter` throws | WebGL2 | 60 colours, 3.7 % non-uniform |
| `navigator.gpu` deleted (as a real browser without WebGPU) | WebGL2 | 60 colours, resize 75 colours, context restore generation 2 with 75 colours, 120 frames p50 16.7 ms / p95 18.5 ms, no `webgpu/` request |
| WebGPU and WebGL2 both unavailable | PixiJS | localized sentence, 506 colours |
| WebGPU device destroyed | WebGPU | one replacement device, generation 2, 506 colours, unsaved edit exported |
| Repeated project opens (Orbit, Fabric, Ribbon ×2) on forced WebGL2 | WebGL2 | six opens, one wasm fetch, 0 fresh canvases, 0 new WebGL2 devices, 18.2 → 25.1 MiB JS heap (+6.6), no page error |
| Repeated project opens on WebGPU | WebGPU | six opens, one wasm fetch, 0 fresh canvases, 0 new WebGPU devices, 18.3 → 17.4 MiB JS heap (−0.9), no page error |
| A device destroyed after six WebGPU opens | WebGPU | one replacement device, generation 2, 506 colours, the same artwork replayed, stored preference untouched |
| Three opens in one burst on WebGL2 (superseded builds) | WebGL2 | 0 devices requested, one canvas, a presented frame, no page error |
| A lost context and a project open racing the restore | WebGL2 | the new stage presents on WebGL2, no fallback, no page error |
| Stored `webgpu` choice, no query override, then a project open | WebGL2 | backend unchanged, storage still `webgpu` |
| Temporary fallback with `webgpu` stored, then the environment recovers | WebGPU | PixiJS during the fallback, storage still `webgpu`, the next project retries the Rust stage on one fresh device |
| Default start | PixiJS | no GPU package requested |

The `webgpu/` package is fetched once on the WebGPU path and never on the
WebGL2 path. The `webgl2/` package is fetched once on the fallback path. The
PixiJS canvas is `visibility: hidden` while the Rust stage presents, so a blank
Rust canvas cannot be masked by PixiJS.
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
  stored and both Rust backends declined for one mount, the editor presents
  PixiJS and writes nothing to storage. Once the environment recovers, the
  next project open presents on the Rust stage again on one fresh device, so
  a transient failure no longer forgets the choice; only the explicit PixiJS
  selection clears it.
- **A lost WebGPU device now returns on a fresh device.** It used to fall back
  to PixiJS even when WebGL2 was available; the replacement path keeps the
  requested backend because the remembered preference stays `webgpu`.
- **Capability detection is presence-based** (`"gpu" in navigator`). A test
  that only sets `navigator.gpu = undefined` still makes the studio fetch the
  WebGPU package before falling back; a real browser without WebGPU has no such
  property, so this harness deletes it.

## Limitations

- One engine: Chromium 161 with Metal 3 on an Apple M1. Firefox and Safari
  WebGPU, and any Windows/Linux adapter, are not covered here.
- Headed Chromium on the host GPU is required for readable GPU pixels; a
  headless SwiftShader run would present nothing and is not used.
- A WebGL2 context loss/restore is the fallback's loss recovery; a WebGPU
  `device.lost` is covered but a lost WebGL2 device without a canvas event is
  not.
- Timing is `requestAnimationFrame` interval on this host, not a frame-time
  profile of the GPU. Heap figures are `performance.memory` JS heap only.
