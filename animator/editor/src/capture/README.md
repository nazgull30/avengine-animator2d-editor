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
| [`png.ts`](png.ts) | Bare base64 PNG from one frame or sheet, in an `OffscreenCanvas` |
| [`preview.ts`](preview.ts) | PNG worker entry point: one image, one or more timestamps |
| [`bridge.ts`](bridge.ts) | MCP adapters: `onPreview`-shaped capture and the screenshot envelope |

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

## Camera, time and alpha are explicit

- **Camera** is `{ scale, origin_px }` in target pixels and multiplies the
  document's `pixels_per_unit`. A capture never reads the editor's zoom or pan,
  so the same request renders the same frame in a browser and in a later run.
  Fitting artwork to a target needs document bounds, which the shared offscreen
  API does not expose yet; callers pass the camera they measured. The shared
  entry always flips around its own 160-pixel frame height, so this module
  shifts the caller's target-local origin back onto that axis and the browser
  check at a 160x80 target fails if the constant ever changes.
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

## MCP bridge

`bridge.ts` speaks the two envelopes the transport already owns:

- `captureBridgePreview` accepts an already validated `animator_preview`
  request plus an explicit camera and returns the bare base64 PNG the
  `onPreview` seam expects. Requests that ask for bones or diagnostic overlays
  are rejected as unsupported rather than silently rendered without them, so
  the canvas path stays authoritative for those until overlay integration.
- `bridgeScreenshotResult` builds the exact `animator_screenshot` result
  (`ok`, `revision`, `mode: "stage"`, bounded sides, one PNG item) from captured
  bytes, with the same 1024-pixel side and PNG budget limits the bridge
  validator enforces.

Neither adapter is wired into the editor default yet; doing so changes what the
studio sends to a connected MCP client and depends on the camera-fit and overlay
tasks. The interfaces above are the contract those integrations consume.

## Verification

```sh
node --test tests/capture-request.mjs      # request, alpha, sheet, envelopes; no browser
node tests/capture-frame.mjs               # real offscreen pixels, seek and document state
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

`tests/capture-request.mjs` passes 12 cases; `tsc --noEmit` is clean.

### Deliberate gaps

- Not wired into the editor preview or screenshot tools yet; both adapters exist
  and are tested, the switch needs camera fit and the overlay task.
- No bones, motion path, balance markers or other diagnostic overlays.
- No automatic artwork fit: the shared offscreen API returns counts, not bounds.
- Transparent output is clear-colour keying, not an alpha clear in the pass.
- One device and one colour target per session at a time; concurrent captures
  need one session each.
