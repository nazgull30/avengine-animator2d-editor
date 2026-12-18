# Renderer choice

The stage can present with PixiJS or with the optional WebGPU renderer that
shares the native Rust frame preparation. PixiJS stays the default, and the GPU
package is never downloaded unless the user picks WebGPU.

| Module | Responsibility |
| --- | --- |
| [`choice.ts`](choice.ts) | The remembered choice, the `?renderer=` override, the failure codes and their English/Russian copy |
| [`gpuPackage.ts`](gpuPackage.ts) | Manifest read, one lazy `import()`, one cached rejection |
| [`WebGpuStage.tsx`](WebGpuStage.tsx) | The isolated canvas, presentation, surface recovery, device-loss watchdog |
| [`textures.ts`](textures.ts) | One RGBA8 decode per asset, uploaded once |
| [`Status.tsx`](Status.tsx) | The localized renderer select and the status/fallback line |
| [`../../vite.webgpu.ts`](../../vite.webgpu.ts) | Emits the package into a build and serves the same URLs in dev |

## What the choice does and does not touch

The stage swap is presentation only. The session, its revision, undo history
and every unsaved edit stay in the editor, so choosing a renderer, switching
back and falling back all leave the document exactly as it was. A project is
never reloaded for a renderer change.

`?renderer=webgpu` or `?renderer=pixi` overrides the stored preference for one
page load and is not written back, which is how automation exercises both paths
without changing a user's setting.

## Presentation without per-frame readback

`BrowserRenderer.create_for_canvas` creates a surface from the caller's
`<canvas>` and configures it with the format the browser offers, then builds the
sprite and mesh pipelines for that format. `draw()` records the prepared frames
into the surface texture and presents it with `Queue::present`; nothing is copied
back to the CPU. `read_pixels()` is the offscreen receipt path and reports an
error on a canvas generation instead of silently copying.

The canvas backing store follows the pane size at the capped device pixel ratio
(2), and a `ResizeObserver` reconfigures the surface, so the drawing keeps its
size without a per-frame readback.

## Fallback and recovery

| Condition | Response |
| --- | --- |
| No `navigator.gpu` | Fallback to PixiJS: "This browser exposes no WebGPU" |
| No build package | Fallback: the manifest is missing from this build |
| Adapter request fails | Fallback: "No usable WebGPU adapter" |
| Surface lost or outdated | Reconfigured in place; prepared frames and textures are kept |
| Device lost | Fallback with the reason; a device generation cannot be reused |
| Import or exception | Fallback with the exception message |

A fallback writes `pixi` to the stored preference, so a failed choice does not
greet the next session, and the banner keeps an explicit **Try WebGPU** button.
The status line follows the Help language toggle.

## Scope with the playback task

This task connects presentation and the choice. Sampling still uses the shared
Rust `Frame::from_document` with the current clip and playhead; skin selection,
mixing, path animation and per-slot colours in WebGPU mode belong to the
following playback task, which must reuse these modules rather than add a second
canvas.

## Verification

```sh
node --test tests/renderer-choice.mjs                       # choice, copy, packaging
npm run build:pages                                          # needs the Rust package
node tests/webgpu-stage.mjs                                  # production pixels
```

`tests/renderer-choice.mjs` needs no browser and no GPU. `tests/webgpu-stage.mjs`
serves `dist` under `/releases/v0.1.0/`, so the lazy package has to resolve
relatively as it does on Pages, and it runs headed Chromium on the host GPU: a
headless SwiftShader WebGPU canvas presents nothing readable, which would make a
blank canvas indistinguishable from a broken renderer.

### Measured result

Measured in this worktree on Apple Silicon macOS, Chromium 1260 from Playwright
1.66.0 (headed, host GPU), Pages bundle served from `/releases/v0.1.0/`:

```text
webgpu package: wasm 2409179 B, glue 86289 B, 3 files, manifest format 1
pixi default:   0 requests under /webgpu/, no canvas element
webgpu switch:  manifest + glue + one wasm request, draw code 0
webgpu canvas pixels: 760x196, 22 colours, 4.7% non-uniform, 100.0% opaque
repeat switch:  22 colours, 4.7% non-uniform
unsaved edit:   note survived both switches, document name unchanged
fallback copy:  93 / 75 / 90 characters (unsupported / adapter / device lost)
```

### Deliberate gaps

- The WebGPU stage draws the document's current clip and playhead only; bones,
  gizmos, overlays, weight painting and hit testing remain PixiJS features until
  the playback task routes them through the shared renderer.
- The PixiJS stage stays mounted behind the WebGPU canvas, hidden by CSS, so a
  switch back is instant. It renders only when its props change, so the cost is
  the retained memory, not a second frame loop.
- Presentation requires a real GPU compositor. A headless SwiftShader WebGPU
  canvas is not readable, so the browser receipt runs headed and the test skips
  with a diagnostic when the package was never built.
- One device and one surface per stage. A lost device falls back rather than
  rebuilding in place; a surface loss is recovered in place.
