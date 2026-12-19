# Clean capture

An independent capture path for PNG and video workers: one offscreen
`BrowserRenderer` from the shared Rust WASM renderer, an explicit camera, an
explicit playhead and an explicit background alpha. Nothing in this directory
touches the editor stage, the presented canvas, the document or its history.

The offscreen session is the same code on either Rust generation: WebGPU when
the page exposes `navigator.gpu`, and the WebGL2 fallback package when it does
not or when the WebGPU package, adapter or device is unavailable. A request, a
camera, a decoded image and a reload are identical on both, and a caller sees
which one opened through `session.backend`.

A presented canvas can lag the pose that was just requested, which is why the
editor's canvas snapshot is not a capture contract. This path has no canvas to
snapshot: the frame is encoded by the shared Rust sampler, recorded into a
renderer-owned colour target and copied back. The pixels a caller receives are
the frame the request named.

| Module | Responsibility |
| --- | --- |
| [`request.ts`](request.ts) | Explicit, validated request: size, clip, skin, pose, time, camera, alpha |
| [`frame.ts`](frame.ts) | One offscreen session on WebGPU or WebGL2: load once, upload once, seek and read back |
| [`alpha.ts`](alpha.ts) | Background alpha over the shared clear colour, with the matched count |
| [`sheet.ts`](sheet.ts) | Deterministic row-major cells for a multi-timestamp sheet |
| [`fit.ts`](fit.ts) | Artwork bounds from a readback, and the camera that fits them |
| [`stageView.ts`](stageView.ts) | The shared editor stage camera mapped onto a capture target |
| [`handler.ts`](handler.ts) | One hosted session across requests, reloaded when the document revision changes |
| [`editor.ts`](editor.ts) | Editor-to-capture seam: source and hosted host over the mounted editor |
| [`png.ts`](png.ts) | Bare base64 PNG from one frame or sheet, in an `OffscreenCanvas` |
| [`preview.ts`](preview.ts) | PNG worker entry point and the fitted, stateful preview handler |
| [`bridge.ts`](bridge.ts) | MCP adapters: `onPreview` capture, screenshot handler and envelope |
| [`export.ts`](export.ts) | Editor PNG archive and sprite sheet actions on the capture path, with the stage fallback |

## Interface for PNG workers

```ts
const capture = await capturePreviewPng(
  { ron, assets },                       // current document text and image assets
  {
    width: 320, height: 160,
    clip: "breeze", skin: "fabric",       // null clip is the setup pose
    camera: { scale: 0.4, origin_px: [160, 100] },
    alpha: 0,                            // 0 transparent, 1 opaque background
    times_s: [0, 0.5, 1],
    columns: 3,
  },
);
// capture.png     bare base64 PNG, cells row-major in `times_s` order
// capture.layout  { columns, rows, width, height, cell_width, cell_height }
// capture.times_s the sampler time of each cell, after loop wrapping
```

## Interface for video workers

```ts
const session = await openCapture({ ron, assets }, { width, height });
try {
  // session.backend is "webgpu" or "webgl2" for the receipt and diagnostics.
  for (const time_s of times) {
    const frame = await session.frame({ ...request, time_s });
    // frame.rgba is top-down RGBA8, width * height * 4 bytes
    // frame.time_s is the time the shared sampler used
    // frame.receipt is the integer draw-list receipt
  }
} finally {
  session.close();
}
```

One session owns one device and one texture set, so a seek costs one encode,
one record and one readback — not a new adapter, document parse or upload. A
document edit replaces the text through `session.reload(source)`; a local image
binding that changes without touching the document text reloads the same host
through its asset owner and publish generation. The device and its uploaded
textures for unchanged ids are the only state a session keeps.

## Shared editor entry

`editorCaptureSource(editor)` and `editorCaptureHost(current)` are the one place a
mounted editor becomes a capture source: RON text from `session.exportRon()`,
asset ids and blobs from `ImageAssets`, and the live revision and clip/skin
selection. The video dialog and the `animator_export_video` bridge reach it
through [`../video/capture/select.ts`](../video/capture/select.ts), which is also
the single renderer decision.

The PNG sequence and sprite sheet exports in [`export.ts`](export.ts) build their
sessions from `editorCaptureSource`, so one seam serves the dialog, the bridge and
the PNG products instead of a second host.

Both generations expose the same `openCapture`, `captureFrame`,
`capturePreviewPng` and handler API, so a PNG, sheet or video worker does not
branch on the backend: `openCapture` asks WebGPU only when the page offers it
and falls through to WebGL2 when that package, adapter or device is missing. A
caller that already holds a loaded package can pass it as `module`; the
constructor it exposes selects the generation. A browser with neither reports a
localized capture error instead of rendering nothing.

## Camera, time and alpha are explicit

- **Camera** is `{ scale, origin_px }` in target pixels and multiplies the
  document's `pixels_per_unit`; `mirror_x` optionally reflects the frame. A
  preview never reads the editor's viewport, so the same request renders the
  same frame in a browser and in a later run, and an omitted camera is fitted.
  A screenshot instead carries the stage's own [`StageView`](../editorCamera.ts)
  through [`stageView.ts`](stageView.ts): zoom, pan and mirror become the same
  device-pixel scale and origin the canvas drew with, scaled down uniformly
  when the backing store exceeds the capture budget, so the image lines up with
  the presented canvas instead of refitting the artwork.
  The shared offscreen API exposes counts rather than bounds, so [`fit.ts`](fit.ts)
  measures artwork from one opaque readback: pixels that differ from the clear
  colour form a union, and a probe that reaches an edge shrinks and repeats
  before it is trusted. The fitted camera centres that union and leaves the
  same padding the editor preview uses. An older package without
  `set_presentation` keeps the shared entry's fixed 160-pixel flip height, so
  this module shifts the caller's target-local origin back onto that axis and
  the browser check at a 160x80 target fails if the constant ever changes; a
  mirror request on such a package is rejected instead of captured wrongly.
- **Time** is the only per-frame input. The plan carries no time, so a video
  worker installs it once per clip/skin/pose and seeks freely. The receipt
  reports the time the sampler actually used, which differs from the request
  only when a looping clip wraps.
- **Alpha** applies to the shared clear background. The Rust pass clears with
  one opaque colour (`CAPTURE_CLEAR_RGBA8`, repeated from
  `animator/crates/wasm-render/src/recipe.rs`); a capture matches that colour
  and writes the requested alpha, so `0` is a transparent PNG cell and `1` is
  the untouched readback. Intermediate values fade the backdrop and leave
  artwork alone. Artwork painted in exactly the clear colour is treated as
  background too — a limit of the shared pass, not of this module.

## Composed plans for preview surfaces

A clean capture derives its plan from `clip`, `skin` and `pose`, so it always
evaluates exactly one of each. A request may instead name its own `plan`: the
JSON the WASM renderer validates once and seeks per playhead. That is how the
secondary surfaces render what the editor would show without touching it —

- [preview](../preview/README.md) presents one sheet per request, reloading the
  document on its one offscreen device between compared versions;
- the [rehearsal monitor](../rehearsal/capture.ts) keeps one device for its
  lifetime and installs a crossfade plan so the monitored blend is the runtime's
  own crossfade rather than a JavaScript approximation.

Both read the frames back and compose them on a Canvas2D sheet, and both release
the device they opened. A plan request is validated by the renderer like any
other: an unknown clip, skin or mask id is an error, not a silent empty frame.

## Editor exports

The Export Video dialog's **PNG sequence** and **Sprite sheet** actions use this
path when the studio presents with the WebGPU renderer:

```ts
const zip = await exportCapturePngZip(session, images, videoOptions, signal, progress);
const sheet = await exportCaptureSheet(session, images, sheetOptions, signal, progress);
```

`exportCapturePngZip` and `exportCaptureSheet` read the settings the dialog
already validated, build the reel with the shared `planReel`, capture every
output frame through one session and package the result with the shared PNG
naming (`video/codec/names.ts`) and the shared sheet grid and compositor. Entry
names, index padding, cell size, gutter, outer padding, column selection and the
fill behind padding and unused cells therefore match the shared reel adapters
exactly. A reel that spans several clips names a clip per frame, so the session
re-installs its plan only when the clip changes.

`editorCaptureSource()` takes the document, the decoded assets, the clip and the
skin from the live session, so an export never resolves a renderer: the studio
carries one, and every export and capture goes through this path. A capture that
cannot run reports a `VideoExportError` with its own code, and a request the
document cannot honour stays an error. An active editor Preview pose (mix
layers, angle preset, mirroring) is passed as a capture plan, so the posed
preview exports through the same session instead of a second renderer.

## MCP bridge

`bridge.ts` exposes the two adapters and the two long-lived handlers the editor
tools can switch to:

- `captureBridgePreview` accepts an already validated `animator_preview`
  request plus an explicit camera and returns the bare base64 PNG the
  `onPreview` seam expects.
- `bridgeScreenshotResult` builds the exact `animator_screenshot` result
  (`ok`, `revision`, `mode: "stage"`, bounded sides, one PNG item) from captured
  bytes, with the same 1024-pixel side and PNG budget limits the bridge
  validator enforces.
- `createPreviewHandler(host)` owns one offscreen device, resolves omitted
  clip/skin defaults from the host, fits artwork when no camera is given and
  returns the `onPreview` PNG plus layout and receipts. A document edit reloads
  the text on that same device before the next seek, and a changed asset owner or
  publish generation reloads local image textures at an unchanged revision, so a
  request never sees a stale pose or stale binding. Requests that ask for bones or diagnostic overlays are rejected
  as unsupported rather than silently rendered without them, so the canvas path
  stays authoritative for those until overlay integration.
- `createScreenshotHandler(host)` seeks the requested playhead, fits when no
  camera is given and returns that same screenshot envelope. An optional
  overlay camera and description are painted over the readback pixels, so a
  requested bones or motion-guide layer lands on the frame the Rust pass
  rendered; without one the clean capture is returned untouched.

Both handlers take the document from a host (`source`, `revision`, `current`)
and never write it. A source also carries the asset owner and publish generation,
so a capture reloads when only local image bindings change. The editor's `Connection` wires them when the Rust renderer
is selected: `onPreview` captures the named timestamps on the offscreen
renderer, and `animator_screenshot` captures the current playhead, selected clip
and skin through the stage's own camera. A screenshot that asks for `bones` or
one of the supported overlays builds the renderer-independent Canvas2D
descriptions from that same seek, projects them with a device-pixel camera
derived from the capture target and paints them over the readback, so no
presented canvas is read. An overlay this path cannot draw is reported as
unsupported instead of drawn differently, and an unusable package or a missing
adapter reports its failure envelope rather than a second route. The
handlers read the live session, so an unsaved edit reaches the very next
capture without reopening the device, and the screenshot envelope keeps the
document revision.

## Verification

```sh
node --test tests/capture-request.mjs      # request, alpha, sheet, envelopes; no browser
node tests/capture-frame.mjs               # real offscreen pixels, seek and document state
AVENGINE_CAPTURE_BACKEND=webgl2 node tests/capture-frame.mjs  # same PNG and sheet checks, forced WebGL2
node tests/capture-handlers.mjs            # fitted camera, immediate seek, edit freshness
node --experimental-strip-types --test tests/capture-overlay.mjs  # overlay camera on a capture target
node tests/capture-bridge.mjs              # real editor, real bridge tool calls, WebGPU route
AVENGINE_CAPTURE_BACKEND=webgl2 node tests/capture-bridge.mjs  # same flow, forced WebGL2
AVENGINE_CAPTURE_DPR=2 node tests/capture-bridge.mjs           # same flow at device ratio 2
node tests/storyboard-bridge.mjs            # real editor and bridge: one storyboard sheet, cells, camera, map, handles and budgets
node tests/capture-export.mjs              # editor PNG archive and sheet, with a stub renderer
```

`tests/capture-frame.mjs` needs the built GPU package
(`animator/crates/wasm-render/pkg`, or `AVENGINE_WASM_RENDER_PKG`), Playwright
and a WebGPU adapter; without any of them it prints one `skip:` line and exits
zero. It serves the editor's own transpiled capture modules, the built package
and `examples/fabric`, then checks the readback: a seek back is byte identical,
a different time and a different camera differ, an opaque request is fully
opaque, a transparent request clears exactly the reported background pixels, and
a three-timestamp sheet keeps its requested cell order with an empty fourth
cell. The harness page exposes no `<canvas>`, so no check can pass by
snapshotting a presented surface. `AVENGINE_CAPTURE_BACKEND=webgl2` hides
`navigator.gpu`, serves `pkg-webgl` and asserts `session.backend` is `webgl2`
while the same PNGs, transparent cells and sheets keep their measured bytes.

`tests/capture-handlers.mjs` uses the same package and browser, but drives the
hosted handlers against a fake editor host. It checks that the fitted camera
centres artwork inside the preview padding, that a second request seeks the
same device with no reload and an exact receipt time, that an edit is reloaded
on that device and changes the next frame, and that the screenshot handler
returns the validated envelope with the same pixels as the preview at that
time. It also pins the unsupported bones/overlay rejection that keeps the
canvas path authoritative.

`tests/capture-bridge.mjs` runs the editor itself on a Vite dev server, the real
MCP server in bridge mode and the real `Connection`: the page is opened with
`?renderer=webgpu`, connected through the MCP panel and driven only by
`animator_view`, `animator_preview` and `animator_screenshot` tool calls. A
clean frame is recognised by the shared Rust clear colour, so a check cannot
pass from a copied canvas. It seeks the playhead, makes an unsaved inspector
edit, and checks that both captures change, that the screenshot envelope
revision follows the session, that a requested bones or motion-guide screenshot
changes a measurable number of decoded pixels over the clean capture while the
clear corner survives, that an unsupported overlay name is refused before any
capture, and that bones and overlay previews paint over the readback. It then
zooms and pans the
refuses a requested overlay with `unsupported`. It then zooms and pans the
stage, seeks and edits again, and compares each screenshot with the presented
canvas: the normalized
bounding box, coverage share and painted centroid must match, and the same
check runs after mirroring in Preview. Pixels are decoded only into text
metrics. Without a built package, Playwright or a GPU adapter it prints one
`skip:` line and exits zero.

`tests/storyboard-bridge.mjs` drives `animator_storyboard` over the same real
editor and MCP bridge, with the sheet rendered by the editor's clean capture
rather than a stub. It decodes each returned PNG and checks one budgeted
four-cell sheet for a decoded size equal to the fitted layout, a distinct cell
hash per cell and encoded bytes under the budget; that the same times in a 4- or
2-column layout keep byte-identical cells while a one-cell render fits its own
camera (so the sheet camera is shared, not per cell); that the frame map's
row-major cells, 24 fps frame numbers, labels and timestamps correspond to the
sheet and mark irregular intervals; that a one-sample request is one cell; that
a handle replays with no second image, goes stale after an edit and refuses an
unknown handle; and that an oversized render and a budget above the transport
ceiling are refused. It writes `runs/storyboard-bridge/sheet.png` and a
`receipt.json` of text metrics. The page needs the built WebGPU package at
`animator/crates/wasm-render/pkg` because that is the directory the editor's
Vite plugin serves, and it prints one `skip:` line when the package, Playwright
or an adapter is missing.

`AVENGINE_CAPTURE_BACKEND=webgl2` runs that whole flow again with
`navigator.gpu` hidden before any page script: the stage must report the WebGL2
backend and every clean preview and screenshot must still carry the Rust clear
colour, change after a seek, follow an unsaved edit and mirror with the canvas.
The same assertions therefore fail if a supported request silently drops to a
copied canvas instead of the capture readback, while the WebGPU run keeps the
WebGPU pixel receipts.
`AVENGINE_CAPTURE_DPR=2` runs the page at two device pixels per CSS pixel, so the
overlay camera is proven to carry the ratio and the uniform shrink instead of
the CSS grid.

### Measured result (two-renderer build)

Measured before the PixiJS removal (`3df7f2d`), so the `pixi switch` row records
the build that still had a second renderer; the removal dropped that row and
kept every other assertion in `tests/capture-bridge.mjs`.

Apple Silicon macOS, Playwright Chromium (headed-capable, headless run) with the
host WebGPU adapter, `examples/fabric`, package built through
`animator/crates/wasm-render/build.sh`:

```text
capture target:   320x160, coverage 3042 pixels, 31 colours, fully opaque
seek:             t=0 repeated byte for byte; t=0.5 differs by 5292 bytes;
                  camera 0.2/0.4 differs by 9486 bytes
receipts:         items 2, meshes 1, planned draws 2 at t=0, 0.5 and back to 0
request time:     receipt 0 and 0.5 exactly as requested, no lag
png:              opaque 2687 B, transparent 8628 B with 48169 cleared pixels
sheet:            320x160, 160x80 cells, timestamp cells differ by 1291 bytes,
                  repeated timestamp identical, 12052 / 12059 / 12052 background
canvas elements:  0 in the capture page
immutable state:  project fetched twice, one resident texture, source RON and
                  asset ids unchanged; an earlier frame keeps its own bytes
timings:          whole harness 1.2 s including five frames and two sheets
```

Forced WebGL2 offscreen frames, same project, `navigator.gpu` hidden and the
fallback package loaded:

```text
backend:          webgl2, ANGLE SwiftShader adapter
frame:            coverage 3042 pixels, 31 colours, fully opaque, same as WebGPU
seek and camera:  t=0 repeated byte for byte; t=0.5 differs by 5292 bytes;
                  camera 0.2/0.4 differs by 9486 bytes
png:              opaque 2687 B, transparent 8629 B, 48169 background pixels
sheet:            same 12052 / 12059 / 12052 background pixels, 1291-byte cells
canvas elements:  0; no presented canvas took part
```

Handler receipt, same platform and project:

```text
fit:         camera scale 0.9114, origin 160.0/144.7, margins 98/9/98/8 at padding 8
seek:        opens 1, reloads 0, t=0 reproduced byte for byte, t=0.5 differs
edit:        revision 2 reloaded on opens 1, edited frame differs from t=0.5
screenshot:  stage 320x160 at revision 2, then revision 3 after restore; one device
canvas:      0 elements in the handler page, 1.7 s for the whole harness
```

`tests/capture-request.mjs` passes 12 cases; `tsc --noEmit` is clean.

Bridge wiring, same platform, Chromium with the host WebGPU adapter, editor
served by Vite in dev, Orbit project:

```text
preview:      320x160, 2 flat colours, 18.2% non-uniform, corner 10/13/18/255
screenshot:   760x333 (stage backing store), t=0 and t=0.5 differ by hash
bones:        2864 pixels (1.1%) changed over the clean capture, clear corner kept
motion guide: 78 pixels changed, node "root" at the selected clip
refusal:      overlays:["silhouette"] -> parse_error, no image, no prompt
unsaved edit: r0 -> r1, screenshot hash changed, envelope revision matched
zoom+pan:     bbox 0.000/0.000/0.645/1.000, coverage 34.6%, canvas 16x16 grid matched
zoomed seek:  t=0.25 differs by hash, then an unsaved edit r2; centroid
              0.223/0.716 matched the canvas
mirror:       1024x467 preview pane, screenshot and canvas mirrored together
overlays:     bones and overlay previews render 489 colours on the canvas route
pixi switch:  760x363 stage pixels, 332 colours, corner 0/0/0/0, requested
              bones refused with unsupported
prompts:      7 screenshot permissions answered, no page errors
```

At `AVENGINE_CAPTURE_DPR=2` the same run measured a 1024x449 screenshot, 3476
bones pixels changed (0.8%), 78 motion-guide pixels and the same clear corner,
so the ratio and the uniform shrink both reach the overlay camera.

Forced WebGL2, same platform, `navigator.gpu` hidden before any page script and
the fallback package built through
`animator/crates/wasm-render/build-webgl.sh`:

```text
backend:      Gl, stage data-renderer-backend="webgl2"
preview:      320x160, 2 flat colours, 18.2% non-uniform, corner 10/13/18/255
screenshot:   760x318 (fallback backing store), t=0 and t=0.5 differ by hash
bones:        2871 pixels (1.2%) changed over the clean capture, clear corner kept
motion guide: 80 pixels changed at the selected clip
refusal:      an unsupported overlay name is refused before any capture
unsaved edit: r0 -> r1, screenshot and preview changed, envelope revision matched
zoom+pan:     bbox 0.000/0.000/0.645/1.000, coverage 35.3%, canvas grid matched
```

`AVENGINE_CAPTURE_DPR=2` on the fallback measured a 1024x428 screenshot, 3465
bones pixels changed and 80 motion-guide pixels, so requested overlays paint on
the WebGL2 readback too. The zoomed-seek canvas comparison below that point
still fails on this headless Chromium with the same bounding box on `main`
without these changes (canvas 0.020/0.000/0.810/1.000 against the screenshot
0.333/0.000/0.810/1.000), so the presented WebGL2 surface keeps left-edge pixels
the offscreen pass never drew; that stage-presentation defect is outside the
capture path and left to the stage owner.

### Deliberate gaps

  ghost layers or the reference backdrop, which have no Rust stage drawing and
  stay editor-side. A mirrored capture needs a package with
  `set_presentation`; an older package reports that it cannot honour the mirror.
- Preview overlays and bones are painted over the readback on every supported
  overlay, and a clean capture failure reports its envelope instead of a copy of
  the presented canvas.
- A screenshot supports `bones`, `motion_path`, `speed_path` and `speed` only.
  The balance and silhouette markers have no renderer-independent description,
  so those names are refused rather than approximated.
- The dialog's PNG sequence and sprite sheet actions and every video format use
  this path, so the shared reel settings in `video/exportVideo.ts` reach the
  capture without a second adapter to keep in step.
- A requested overlay is painted from its own seek and camera; edit handles,
  drafting drafts and the reference backdrop are never part of a capture.
- A fit probes the capture itself, so artwork larger than the probe target costs
  a few extra frames before the accepted camera. Bounds are not read from the
  document, so a pose that never appears in the requested times is not fitted.
- Transparent output is clear-colour keying, not an alpha clear in the pass.
- One device and one colour target per session at a time; concurrent captures
  need one session each.
