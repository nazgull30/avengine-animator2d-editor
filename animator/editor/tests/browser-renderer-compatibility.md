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

Four runs on the host, Chromium 160.0.8195.19 (Playwright 1.66.0, headed, Metal);
the switching rows repeat in every run and the rest come from the first:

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
| WebGPU device destroyed | PixiJS | localized "device was lost" sentence, unsaved edit exported |
| Repeated project opens (Orbit, Fabric, Ribbon ×2) on forced WebGL2 | WebGL2 | six opens, one wasm fetch, 5 to 6 fresh host nodes, 6 WebGL2 devices, +3.7 to +8.4 MiB JS heap, no page error |
| Repeated project opens on WebGPU | WebGPU | six opens, one wasm fetch, 5 to 6 fresh host nodes, 6 WebGPU devices, +3.9 to +10.0 MiB JS heap, no page error |
| Three opens in one burst on WebGL2 (superseded builds) | WebGL2 | 3 devices requested, one canvas, a presented frame, no page error |
| A lost context and a project open racing the restore | WebGL2 | the new stage presents on WebGL2, no fallback, no page error |
| Stored `webgpu` choice, no query override, then a project open | WebGL2 | backend unchanged, storage still `webgpu` |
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
- **A new Rust device per project open.** Opening an example remounts the
  editor (`key={generation}` in `main.tsx`), so the stage host, its canvas and
  its GPU device are rebuilt. Four runs measured one device per open on both
  backends (six opens, six devices) and a JS heap growth of 3.7–10.0 MiB.
  Reusing the device would mean hoisting the generation out of the remounted
  editor while keeping its checkpoint namespace, texture replacements and
  context restoration intact: that is independent work, recorded here rather
  than attempted. GPU memory is not measurable from the page, so this is a
  JS-heap observation, not a proven GPU leak.
- **The remembered renderer choice survives a supported project switch.**
  With `avengine.animator.renderer` set to `webgpu` and no `?renderer=`
  override, opening another project keeps the WebGL2 stage and leaves the
  stored value alone. A test that starts without either is initialization, not
  preference loss. A fallback does write `pixi` to storage (`onFallback` in
  `main.tsx`), so a fixture the host cannot replay reports `exception` and
  forgets the choice; the harness distinguishes the two by reading storage.
- **A lost WebGPU device returns to PixiJS, not WebGL2**, even when WebGL2 is
  available. That matches the localized copy and the fallback contract; it is
  recorded because it is the one step that does not try the ordered backends
  again.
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
