# Renderer choice

The stage presents with the Rust renderer by default: WebGPU when the browser
offers it, and the WebGL2 generation of the same host when it does not. PixiJS
is the explicit choice the renderer select still offers, and the last resort
when neither Rust backend starts. GPU code is never bundled: each backend stays
a lazy package beside the bundle.

| [`backends.ts`](backends.ts) | Independent backend selection: capabilities, the WebGPU-then-WebGL2 order, one fresh canvas per attempt, the lazy WebGL2 package |
| [`lifecycle.ts`](lifecycle.ts) | Generations: build, rebuild after a restored context, replay the current state, present the editor playhead, release |
| [`choice.ts`](choice.ts) | The remembered choice, the `?renderer=` override, the failure codes and their English/Russian copy |
| [`gpuPackage.ts`](gpuPackage.ts) | Manifest read, one lazy `import()`, one cached rejection |
| [`WebGpuStage.tsx`](WebGpuStage.tsx) | The isolated canvas, presentation, surface recovery, device-loss watchdog |
| [`textures.ts`](textures.ts) | Straight-alpha RGBA8 upload bytes from the decoded image ImageAssets already owns; no second decode per asset |
| [`Status.tsx`](Status.tsx) | The localized renderer select and the status/fallback line |
| [`../../vite.gpuPackage.ts`](../../vite.gpuPackage.ts) | The reproducible collector and plugin both packages use |
| [`../../vite.webgpu.ts`](../../vite.webgpu.ts), [`../../vite.webgl2.ts`](../../vite.webgl2.ts) | Emit `webgpu/` and `webgl2/` into a build and serve the same URLs in dev |

## What the choice does and does not touch

The stage swap is presentation only. The session, its revision, undo history
and every unsaved edit stay in the editor, so choosing a renderer, switching
back and falling back all leave the document exactly as it was. A project is
never reloaded for a renderer change.

`?renderer=webgpu` or `?renderer=pixi` overrides the stored preference for one
page load and is not written back, which is how automation exercises both paths
without changing a user's setting.

With nothing stored the stage is the Rust renderer. Only an explicit `pixi`
value opts it out, and an unknown or unreadable value keeps the default, so a
preference written before this default still means what it said.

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
`data-draw-code` remain as before. A generation that adopts the pane clears
`data-draw-code`, `data-frame-time`, `data-items`, `data-paints`, `data-meshes`
and `data-missing-textures` as it does, so a check that waits for a rebuilt
generation reads that generation's own receipt instead of the one it replaced.

A generation presents only after its textures are resident. Drawing a plan frame
whose textured batch has no resident asset traps the WASM host, which looked
like a stage failure and produced an early partial frame; the readiness flag
removes both.

## Stage chrome: backdrop, grid and axes

The PixiJS stage paints its backdrop as the `#191c22` viewport colour, its work
grid as a CSS background and its two world axes as DOM lines above the guide
layer and under the artwork. The Rust pane reproduces that stack from one
source: `stageGrid` in [`../editorCamera.ts`](../editorCamera.ts) turns the
shared camera into the grid cell, the grid placement and the two axis offsets,
and both stages place their chrome with it.

The pane order is the PixiJS order: stage colour and grid, the guide canvas
([`StageGuides`](reference/StageGuides.tsx)), the world axes, the Rust canvas and
then the editing overlays. That stack only works while the presented canvas is
transparent, so the WebGPU generation configures premultiplied alpha; an opaque
surface paints over the grid, the axes and the reference media. The WebGL2
generation uses the mode its surface reports, which still composites the cleared
alpha.

[`../../tests/rust-stage-grid.mjs`](../../tests/rust-stage-grid.mjs) compares the
composited pane of both renderers, on WebGPU and on WebGL2, at the same camera:
backdrop colour, grid cell and phase, axis offsets and colours, and the outer
ring of the pane after a pan, a zoom and a device-pixel-ratio change, plus the
grid and axis visibility controls, Preview, and the reference above the grid and
under the axes. The clean capture path stays untouched: it clears to `#0a0d12`
offscreen.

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
| No `navigator.gpu` | The WebGL2 generation behind the same Rust choice, or PixiJS when WebGL2 is absent too |
| No WebGL2 either | Fallback to PixiJS with the localized sentence |
| No build package | Fallback: the manifest is missing from this build |
| Adapter request fails | Fallback: "No usable WebGPU adapter", then the next generation |
| Surface lost or outdated | Reconfigured in place; prepared frames and textures are kept |
| Canvas context lost, then restored | The lost host is discarded and a new generation is built on a fresh canvas with the current document, plan and playhead; the renderer reports the loss for the rest of its life, because a restored context is still the dead device the loss left behind |
| Device lost | The stage requests a replacement device and replays the current document, plan and playhead; the renderer preference is untouched |
| Device lost and no replacement offered | Fallback with the device-lost sentence; the stored preference stays, so the banner keeps its **Try Rust** retry |
| Import or exception | Fallback with the exception message |
| A backend that never settles (adapter, device or wasm future) | Abandoned after the 8 s start budget, recorded as a timeout, and the next backend is tried; a host that arrives late is freed instead of mounted |

A fallback ends the current presentation only: the stored preference is left
alone, so the next compatible project opens on the Rust stage again. The
banner keeps an explicit **Try Rust** button for a retry in place, and
choosing PixiJS in the select is the explicit way to forget the choice.
The status line follows the Help language toggle.

## Independent backend selection and lifecycle

Rust mode has two browser generations of the same host. [`backends.ts`](backends.ts)
orders them without knowing about the component: WebGPU first, then WebGL2, and
a capability the page lacks is never attempted, so a WebGPU browser never
creates a fallback canvas and a browser with neither loads no package at all.
The WebGL2 attempt gets a **fresh canvas** of its own because a canvas that
already handed out a WebGPU context never returns a WebGL2 one. Every rejection
becomes a typed attempt record, and the last failure is the localized sentence
the status line shows when PixiJS presents instead. `loadFallbackPackage()`
reads the `webgl2/` manifest, imports the glue by URL and caches one rejection,
exactly like `gpuPackage.ts` does for `webgpu/`.
Each attempt has a start budget (`BACKEND_START_TIMEOUT_MS`, 8 s). A browser
can expose `navigator.gpu` and still leave `requestAdapter`, `requestDevice` or a
wasm future pending forever: without the budget the stage would stay on
"starting" with no way to reach WebGL2 or PixiJS. A timeout is an attempt
record like a rejection, so the order continues. The abandoned call is not
cancelled - a browser call that never settles cannot be - so the late host is
handed to the stage's `release` and freed; it never attaches its canvas.

[`lifecycle.ts`](lifecycle.ts) owns generations. `start()` builds one and
applies the editor's snapshot; `rebuild()` releases it, builds a new one and
**replays the current state** into it — the document as it is now, including
edits made while the surface was gone — reading state only through `snapshot()`
and never writing it; `present()` paints the editor's current playhead as one
submission; `watchContext()` acknowledges `webglcontextlost` and rebuilds on
`webglcontextrestored`. Builds are serialized, so a burst of restore or resize
events cannot create competing devices.

[`WebGpuStage.tsx`](WebGpuStage.tsx) is the only caller: it builds every
generation through `selectBackend` with `openRustRenderer` from
[`gpuPackage.ts`](gpuPackage.ts), wires `watchContext` to the canvas it is
given, and paints through the lifecycle's `present()`. Selection, the package
openers and the generation rules therefore stay testable without the
component, and the component keeps no copy of them.

[`stageHost.ts`](stageHost.ts) keeps the primary stage's generation across a
project open. Opening a project remounts the editor, so the component and its
host element are replaced; the canvas, surface and device are taken back from
the cache instead of being created again, and the new document, plan and
texture set replace the previous ones on the same device. Only the primary
stage uses the cache; previews and captures own their renderers. A host whose
device or WebGL2 canvas context is lost is freed rather than reused, so a real
loss always creates a new device, and leaving the Rust stage frees the kept
host.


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
node --test tests/renderer-backends.mjs                      # order, fresh canvas, lifecycle, fallback package
node --test tests/editor-camera.mjs                           # camera, picking, DPR, mirror
npm run build:pages                                          # emits webgpu/ and webgl2/ for every built package
node tests/webgpu-stage.mjs                                  # production pixels
node tests/webgl2-fallback.mjs                               # built fallback under a nested path
node tests/webgl2-stage.mjs                                   # real editor on the fallback backend
NODE_PATH="$PWD/../../runs/node_modules" node tests/webgpu-playback.mjs  # plan and one clock
NODE_PATH="$PWD/../../runs/node_modules" node tests/webgpu-viewport.mjs  # drawn frame vs pointer
NODE_PATH="$PWD/../../runs/node_modules" node tests/webkit-startup-timeout.mjs  # WebKit stalled package and WebGPU budget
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
blank canvas indistinguishable from a broken renderer. It opens the bundle with
no query and no stored choice, so the first check is the default Rust stage
itself, then a remembered PixiJS choice and the switch back.

`tests/renderer-backends.mjs` also needs no browser: canvases, navigators and
packages are stubs. `tests/webgl2-fallback.mjs` serves `dist` under
`/releases/v0.1.0/`, runs the transpiled `backends.ts` and `lifecycle.ts` in
headed Chromium against the **built** `webgl2/` package, compares the served
bytes with their manifest SHA-256, loses and restores a real canvas context and
reads the result back as text metrics only.
`tests/webgl2-stage.mjs` drives the real editor with `navigator.gpu` removed and
nothing stored, so it also proves the default stage reaches WebGL2 on its own:
it covers the fallback selection, playback, a pane resize, an unsaved edit and
a lost-and-restored canvas context under the nested path.
`tests/webkit-startup-timeout.mjs` runs the served production bundle in Playwright
WebKit, which needs no system setting and no Safari session. It replaces only the
GPU package response with a module whose init never settles: WebKit 27.2 then
reports the localized timeout sentence after the 8 s budget and PixiJS presents,
and with a WebGPU stub the run shows WebGL2 attempted after the stalled WebGPU
attempt. It skips with a printed gap when `dist` or Playwright WebKit is absent.

### Measured result

Measured in this worktree on Apple Silicon macOS, Chromium 1260 from Playwright
1.66.0 (headed, host GPU), Pages bundle served from `/releases/v0.1.0/`:

```text
webgpu package: wasm 2520343 B sha256 8312e47a62ad…, 3 files, manifest format 1
default launch: no query and no stored choice presents the Rust stage,
                manifest + glue + one wasm request, draw code 0
webgpu default pixels: 760x391, 1535 colours, 23.0% non-uniform, 100.0% opaque
stored pixi:    0 requests under /webgpu/ or /webgl2/, no Rust canvas element
webgpu switch:  the explicit choice returns the Rust stage on the same session
unsaved edit:   note survived both switches, document name unchanged
fallback copy:  106 characters with neither backend; WebGL2 takes over when
                 WebGPU is missing or refused (92 characters each); a lost device
                 rebuilds on one replacement device with 1535 colours presented
                 again; a device with no replacement keeps the preference and
                 presents PixiJS
export gating:  captureSelected is true for the default, a stored webgpu and a
                 ?renderer=webgpu override, false for an explicit pixi
webgpu playback: 12 outfits in plan, 76 items, clock 0.250->0.583 s,
                 seek 0.125 s, loop wrapped to 0.500 s, canvas 1577 colours
camera and pick: 7 Node checks at DPR 1, 1.5, 2, 2.625, zoom, pan, mirror
viewport DPR 1:  backing 760x196, wheel zoom 2.117x, drag pan 60,-40 px,
                 painted blocks 22/59 classified picks, stable in 2 captures
viewport DPR 2:  backing 1520x392, CSS coverage 29514 vs 29508 at DPR 1,
                 painted blocks 22/47 classified picks, stable in 2 captures
webgl2 package: wasm 6386960 B sha256 c93b87e862ea… under /releases/v0.1.0/
webgl2 select:  webgpu:adapter -> webgl2:ok, one canvas per attempt, draw code 0
webgl2 restore: generation 2, replayed the unsaved note, document unchanged,
                 paint codes 0,0,0, readbacks 0, texture uploads 1->1
webgl2 pixels:  320x160, 257 colours, 6% coverage, centroid 80,87.9
webgl2 stage:   first launch without WebGPU, backend webgl2, playback
                 0.000->0.083 s, resize 760x389->580x262, restore generation 2,
                 edit exported
```

## Clean capture

[`../capture/README.md`](../capture/README.md) describes the independent capture
path: an offscreen `BrowserRenderer.create` target, an explicit camera, time and
background alpha, and `read_pixels` instead of a canvas snapshot. It shares the
Rust frame preparation with this stage but owns no canvas, so it is the contract
PNG and video workers use for reproducible pixels. With this stage selected, the
editor's MCP preview and screenshot tools capture through that path; an
explicit PixiJS choice, overlay requests and any capture failure keep the canvas
route.

### Deliberate gaps

- The WebGPU stage evaluates skin, pose, clip, mixing, path tracks and slot
  colours; pointer selection, wheel zoom, pan and drag panning now run on its
  canvas. A Canvas2D overlay above it draws live bones, joints, gizmo handles
  and the motion guide from the same sample and camera; weight painting stays a
  PixiJS surface.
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
- One device and one surface per generation. The primary stage keeps that
generation across compatible project opens through `stageHost.ts`; a lost
device is replaced on a fresh device and a lost WebGL2 context is rebuilt on a
fresh canvas, without changing the remembered renderer choice.
- Rust mode is one remembered choice (`?renderer=webgpu`) over two backends.
  WebGPU is attempted first and the WebGL2 package presents on a canvas of its
  own when WebGPU is missing or refuses; the status line names the backend that
  presents, and only a browser with neither falls back to PixiJS.
- The fallback package is built on demand by `build-webgl.sh`, so a checkout
  that never built it ships no `webgl2/` directory and reports the localized
  "package unavailable" sentence instead.
