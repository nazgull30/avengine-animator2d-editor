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

One run on the host, Chromium 161.0.8219.4 (Playwright 1.66.1, headed, Metal):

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
| Repeated example opens (Orbit, Fabric, Ribbon ×2) on WebGL2 | WebGL2 | one wasm fetch, one Rust canvas per host, 5 fresh host nodes, +10.6 to +17.8 MiB JS heap over six opens |
| Default start | PixiJS | no GPU package requested |

The `webgpu/` package is fetched once on the WebGPU path and never on the
WebGL2 path. The `webgl2/` package is fetched once on the fallback path. The
PixiJS canvas is `visibility: hidden` while the Rust stage presents, so a blank
Rust canvas cannot be masked by PixiJS.

## Findings

- **Intermittent wasm-bindgen closure error on the WebGL2 stage.** While the
  editor remounts the stage on repeated example opens, the page can throw
  `closure invoked recursively or after being dropped` as an uncaught error.
  It reproduced in 5 of 6 probe runs and 4 of 4 harness runs (1–2 errors per
  six opens), and never on the WebGPU backend in three probe runs. The
  `webgl2` host registers `webglcontextlost` / `webglcontextrestored` closures
  on the canvas and returns them with the renderer; the JS listeners are not
  removed before the closures are freed, so a late context event calls a
  dropped closure. Reported, not fixed here: the fix belongs in
  `crates/wasm-render/src/browser.rs`.
- **A new Rust device per project open.** Opening an example remounts the
  editor (`key={generation}` in `main.tsx`), so the stage host, its canvas and
  its GPU device are rebuilt. The JS heap grew 10.6–17.8 MiB over six opens.
  GPU memory is not measurable from the page, so this is a JS-heap observation,
  not a proven GPU leak.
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
