# Renderer choice

The stage can present with PixiJS or with the optional WebGPU renderer that
shares the native Rust frame preparation. PixiJS stays the default, and the GPU
package is never downloaded unless the user picks WebGPU.

| Module | Responsibility |
| --- | --- |
| [`choice.ts`](choice.ts) | The remembered choice, the `?renderer=` override, the failure codes and their English/Russian copy |
| [`gpuPackage.ts`](gpuPackage.ts) | Manifest read, one lazy `import()`, one cached rejection |
| [`WebGpuStage.tsx`](WebGpuStage.tsx) | The isolated canvas, presentation, surface recovery, device-loss watchdog |
| [`textures.ts`](textures.ts) | Straight-alpha RGBA8 upload bytes from the decoded image ImageAssets already owns; no second decode per asset |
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

## Shared camera, drawing and picking

The editor camera has one home, `src/editorCamera.ts`. It returns the CSS
placement the PixiJS stage uses and the device-pixel presentation the WebGPU
frame takes: camera zoom times `pixels_per_unit` times the capped device ratio,
the world origin's pixel offset before the single Y flip, the canvas backing
height and the mirror sign. The WebGPU stage calls `set_presentation` before
every plan frame, so zoom, pan, resize, a device pixel ratio change and the
preview mirror all reach the pixels through the same numbers.

`screenToWorld` is the exact inverse of that presentation. A pointer on the
WebGPU canvas is converted to a world point and `pickBone` walks the runtime
sample's drawables front to back, testing rects, images, circles, polygons and
mesh triangles and honouring slot visibility. The picked slot's bone is the
selection identity the PixiJS stage uses, so both renderers select the same
joint. Mouse wheel zoom, Alt or hand pan and drag panning run on the WebGPU
canvas with the same camera rules as the PixiJS stage.

An overlay renderer that takes the shared `ViewTransform` from
`renderer/overlays/transform.ts` can build it from `overlayTransform(view)`:
the CSS position of the world origin, CSS pixels per rig unit and the mirror
flag. A mirrored stage reflects about the pan position, which that origin
already encodes, so overlay builders never recompute the camera. The same
transform is the intended hook for a future WebGPU bone or gizmo encoder;
none is drawn here yet.

The stage writes receipt attributes a browser check can read without pixels:
`data-view` (presentation numbers), `data-paints` (paint counter), `data-frame-time`
(the shared clock's sampled time) and `data-pick` (the last picked bone, slot,
attachment, kind and world point). `data-plan`, `data-items` and
`data-draw-code` remain as before.

A generation presents only after its textures are resident. Drawing a plan frame
whose textured batch has no resident asset traps the WASM host, which looked
like a stage failure and produced an early partial frame; the readiness flag
removes both.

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

## Evaluation plan

The stage sends one small plan JSON to `set_plan` after a skin, pose, clip or
mix edit: the active skin, an optional named pose, the primary clip (`null` for
the setup pose) and an optional layer stack or crossfade. Layer times are offsets
from the playhead, so a moving playhead calls `encode_plan_frame(time, scale, x,
y)` with primitives only. The shared Rust sampler evaluates skin, pose, mixing,
path tracks and slot colour tracks; the stage receives integer counts and the
sampler's normalized `time_s`, never mesh data.

The editor transport remains the single clock. The stage owns no timer and
never advances a frame: each React playhead change paints once from that value,
so pause, seek and loop cannot advance twice. `data-plan`, `data-frame-time`,
`data-items` and `data-draw-code` expose that receipt to browser checks.

## Verification

```sh
node --test tests/renderer-choice.mjs                       # choice, copy, packaging
node --test tests/editor-camera.mjs                         # camera, picking, DPR, mirror
npm run build:pages                                          # needs the Rust package
node tests/webgpu-stage.mjs                                  # production pixels
NODE_PATH="$PWD/../../runs/node_modules" node tests/webgpu-playback.mjs  # plan and one clock
NODE_PATH="$PWD/../../runs/node_modules" node tests/webgpu-viewport.mjs  # drawn frame vs pointer
```

`tests/editor-camera.mjs` needs no browser and no GPU: it checks CSS and device
positions, zoom, pan, resize, four device pixel ratios, mirroring, the pixi
placement and analytic picking against a synthetic sample. `tests/webgpu-viewport.mjs`
serves the Pages bundle, opens the default project in Animate at device pixel
ratio 1 and 2, and compares each presented frame with the pointer picks on an
8x8 grid of painted pixels, after seeking, zooming, drag-panning, resizing and
mirroring.

`tests/renderer-choice.mjs` needs no browser and no GPU. `tests/webgpu-stage.mjs`
serves `dist` under `/releases/v0.1.0/`, so the lazy package has to resolve
relatively as it does on Pages, and it runs headed Chromium on the host GPU: a
headless SwiftShader WebGPU canvas presents nothing readable, which would make a
blank canvas indistinguishable from a broken renderer.

### Measured result

Measured in this worktree on Apple Silicon macOS, Chromium 1260 from Playwright
1.66.0 (headed, host GPU), Pages bundle served from `/releases/v0.1.0/`:

```text
webgpu package: wasm 2507043 B, glue 88634 B, 3 files, manifest format 1
pixi default:   0 requests under /webgpu/, no canvas element
webgpu switch:  manifest + glue + one wasm request, draw code 0
webgpu canvas pixels: 760x196, 22 colours, 4.7% non-uniform, 100.0% opaque
repeat switch:  22 colours, 4.7% non-uniform
unsaved edit:   note survived both switches, document name unchanged
fallback copy:  93 / 75 / 90 characters (unsupported / adapter / device lost)
webgpu playback: 12 outfits in plan, 76 items, clock 0.250->0.583 s,
                 seek 0.125 s, loop wrapped to 0.500 s, canvas 1577 colours
camera and pick: 7 Node checks at DPR 1, 1.5, 2, 2.625, zoom, pan, mirror
viewport DPR 1:  backing 760x196, wheel zoom 2.117x, drag pan 60,-40 px,
                 painted blocks 22/59 classified picks, stable in 2 captures
viewport DPR 2:  backing 1520x392, CSS coverage 29514 vs 29508 at DPR 1,
                 painted blocks 22/47 classified picks, stable in 2 captures
```

## Clean capture

[`../capture/README.md`](../capture/README.md) describes the independent capture
path: an offscreen `BrowserRenderer.create` target, an explicit camera, time and
background alpha, and `read_pixels` instead of a canvas snapshot. It shares the
Rust frame preparation with this stage but owns no canvas, so it is the contract
PNG and video workers use for reproducible pixels. With this stage selected, the
editor's MCP preview and screenshot tools capture through that path; a PixiJS
default, overlay requests and any capture failure keep the canvas route.

### Deliberate gaps

- The WebGPU stage evaluates skin, pose, clip, mixing, path tracks and slot
  colours; pointer selection, wheel zoom, pan and drag panning now run on its
  canvas. Bones, gizmos, editing overlays and weight painting remain PixiJS
  features for dedicated editing-overlay tasks.
- The picker is geometric: clip masks, blend modes and transparency do not make
  a shape unhittable, and a mesh with folded or self-overlapping triangles uses
  the same triangulation the frame draws.
- The frame presentation follows the editor camera, so the fitted character on
  the WebGPU canvas now has the same size and place as on PixiJS; checks that
  measured full-pane coverage were relaxed to the fitted share.
- The angle preset and ghost layers stay editor-side; the WebGPU plan evaluates
  the clip and mix exactly as the PixiJS sampler does without them.
- The PixiJS stage stays mounted behind the WebGPU canvas, hidden by CSS, so a
  switch back is instant. It renders only when its props change, so the cost is
  the retained memory, not a second frame loop.
- Presentation requires a real GPU compositor. A headless SwiftShader WebGPU
  canvas is not readable, so the browser receipt runs headed and the test skips
  with a diagnostic when the package was never built.
- A Chromium compositor screenshot of a presenting canvas can lag the latest
  present. The viewport check therefore snapshots with the canvas's own
  `toDataURL`, which reads the presented image in the page, and it first waits
  on `data-plan`, `data-frame-time` and a paint counter so an earlier setup-pose
  plan is not mistaken for the authored clip frame. It takes frames until two
  agree, reports whether an earlier capture differed, and never sleeps for
  alignment. A painted-but-unpicked block is retried once after a fresh paint;
  only a stable mismatch fails.
- One device and one surface per stage. A lost device falls back rather than
  rebuilding in place; a surface loss is recovered in place.
