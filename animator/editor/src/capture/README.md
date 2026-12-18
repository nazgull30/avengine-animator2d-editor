# Clean capture

An independent capture path for PNG and video workers: one offscreen
`BrowserRenderer` from the shared Rust WASM renderer, an explicit camera, an
explicit playhead and an explicit background alpha. Nothing in this directory
touches the editor stage, the PixiJS scene, the presentation canvas, the
document or its history.

A presented canvas can lag the pose that was just requested, which is why the
editor's canvas snapshot is not a capture contract. This path has no canvas to
snapshot: the frame is encoded by the shared Rust sampler, recorded into a
renderer-owned colour target and copied back. The pixels a caller receives are
the frame the request named.

| Module | Responsibility |
| --- | --- |
| [`request.ts`](request.ts) | Explicit, validated request: size, clip, skin, pose, time, camera, alpha |
| [`frame.ts`](frame.ts) | One offscreen session: load once, upload once, seek and read back |
| [`alpha.ts`](alpha.ts) | Background alpha over the shared clear colour, with the matched count |
| [`sheet.ts`](sheet.ts) | Deterministic row-major cells for a multi-timestamp sheet |
| [`fit.ts`](fit.ts) | Artwork bounds from a readback, and the camera that fits them |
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
document edit replaces the text through `session.reload(source)`; the device and
its uploaded textures for unchanged ids are the only state a session keeps.

## Shared editor entry

`editorCaptureSource(editor)` and `editorCaptureHost(current)` are the one place a
mounted editor becomes a capture source: RON text from `session.exportRon()`,
asset ids and blobs from `ImageAssets`, and the live revision and clip/skin
selection. The video dialog and the `animator_export_video` bridge reach it
through [`../video/capture/select.ts`](../video/capture/select.ts), which is also
the single renderer decision.

The PNG preview and screenshot branch should reuse the same two functions when it
wires its handlers into `Connection.tsx`, instead of rebuilding a host inline.
That is the only shared entry change it needs on this side.

## Camera, time and alpha are explicit

- **Camera** is `{ scale, origin_px }` in target pixels and multiplies the
  document's `pixels_per_unit`. A capture never reads the editor's zoom or pan,
  so the same request renders the same frame in a browser and in a later run.
  The shared offscreen API exposes counts rather than bounds, so [`fit.ts`](fit.ts)
  measures artwork from one opaque readback: pixels that differ from the clear
  colour form a union, and a probe that reaches an edge shrinks and repeats
  before it is trusted. The fitted camera centres that union and leaves the
  same padding the editor preview uses. The shared entry always flips around
  its own 160-pixel frame height, so this module shifts the caller's
  target-local origin back onto that axis and the browser check at a 160x80
  target fails if the constant ever changes.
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
fill behind padding and unused cells therefore match the PixiJS adapters
exactly. A reel that spans several clips names a clip per frame, so the session
re-installs its plan only when the clip changes.

`captureSelected()` resolves the renderer the same way startup does (explicit
`?renderer=` query, then the remembered choice, PixiJS otherwise). A capture
that cannot run reports `captureUnavailable()` and the dialog falls back to the
stage adapter, which is the same recovery the stage offers; a request the
document cannot honour stays an error. An active editor Preview pose (mix
layers, angle preset, mirroring) keeps the stage adapter, because a capture plan
carries none of those editor-only inputs.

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
  the text on that same device before the next seek, so a request never sees a
  stale pose. Requests that ask for bones or diagnostic overlays are rejected
  as unsupported rather than silently rendered without them, so the canvas path
  stays authoritative for those until overlay integration.
- `createScreenshotHandler(host)` seeks the requested playhead, fits when no
  camera is given and returns that same screenshot envelope.

Both handlers take the document from a host (`source`, `revision`, `current`)
and never write it. They are not yet wired into the editor default: that switch
changes what the studio sends to a connected MCP client and waits for the
viewport wiring. The interfaces above are the contract that integration
consumes.

## Verification

```sh
node --test tests/capture-request.mjs      # request, alpha, sheet, envelopes; no browser
node tests/capture-frame.mjs               # real offscreen pixels, seek and document state
node tests/capture-handlers.mjs            # fitted camera, immediate seek, edit freshness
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
snapshotting a presented surface.

`tests/capture-handlers.mjs` uses the same package and browser, but drives the
hosted handlers against a fake editor host. It checks that the fitted camera
centres artwork inside the preview padding, that a second request seeks the
same device with no reload and an exact receipt time, that an edit is reloaded
on that device and changes the next frame, and that the screenshot handler
returns the validated envelope with the same pixels as the preview at that
time. It also pins the unsupported bones/overlay rejection that keeps the
canvas path authoritative.

### Measured result

Apple Silicon macOS, Playwright Chromium (headed-capable, headless run) with the
host WebGPU adapter, `examples/fabric`, package built through
`animator/crates/wasm-render/build.sh`:

```text
capture target:   320x160, coverage 3042 pixels, 28 colours, fully opaque
seek:             t=0 repeated byte for byte; t=0.5 differs by 5294 bytes;
                  camera 0.2/0.4 differs by 9486 bytes
receipts:         items 2, meshes 1, planned draws 2 at t=0, 0.5 and back to 0
request time:     receipt 0 and 0.5 exactly as requested, no lag
png:              opaque 2172 B, transparent 7405 B with 48169 cleared pixels
sheet:            320x160, 160x80 cells, timestamp cells differ by 1301 bytes,
                  repeated timestamp identical, 12052 / 12057 / 12052 background
canvas elements:  0 in the capture page
immutable state:  project fetched twice, one resident texture, source RON and
                  asset ids unchanged; an earlier frame keeps its own bytes
timings:          whole harness 1.2 s including five frames and two sheets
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

### Deliberate gaps

- Not wired into the editor preview or screenshot tools yet; both handlers exist
  and are tested, the switch waits for the viewport wiring.
- Only the dialog's PNG sequence and sprite sheet actions use this path. The
  video formats still render through the stage adapter, so a change to the shared
  reel settings in `video/exportVideo.ts` must be mirrored in `export.ts` until
  the video worker switches too.
- No bones, motion path, balance markers or other diagnostic overlays.
- A fit probes the capture itself, so artwork larger than the probe target costs
  a few extra frames before the accepted camera. Bounds are not read from the
  document, so a pose that never appears in the requested times is not fitted.
- Transparent output is clear-colour keying, not an alpha clear in the pass.
- One device and one colour target per session at a time; concurrent captures
  need one session each.
