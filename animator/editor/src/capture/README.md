# Clean capture path

A capture renders on the shared Rust offscreen renderer with an explicit camera,
time and alpha, without the editor stage and without a canvas snapshot. The
video workers, the PNG archive, the sprite sheet and the editor's own stage
capture all use it.

## Files

| File | Role |
| --- | --- |
| [`request.ts`](request.ts) | Closed capture request, camera, alpha and side bounds |
| [`alpha.ts`](alpha.ts) | Background alpha compositing |
| [`frame.ts`](frame.ts) | Frame rendering over the WASM renderer, `openCapture` |
| [`png.ts`](png.ts) | PNG sequence planning, encoding and decoding |
| [`sheet.ts`](sheet.ts) | Sprite-sheet planning and composition |
| [`preview.ts`](preview.ts) | Preview grid geometry and `capturePreviewPng` |
| [`fit.ts`](fit.ts) | Whole-clip camera fit |
| [`handler.ts`](handler.ts) | Long-lived handler and capture host shape |
| [`editor.ts`](editor.ts) | Editor document source for a capture |
| [`stageView.ts`](stageView.ts) | Editor stage camera, mirror and overlay projection |
| [`overlay.ts`](overlay.ts) | Shared Canvas2D painter over Rust readback |
| [`assets.ts`](assets.ts) | Bound images and their decoded texels |
| [`silhouette.ts`](silhouette.ts) | Rendered-alpha silhouette probe |
| [`export.ts`](export.ts) | PNG archive and sprite-sheet downloads |

## Editor exports

The dialog offers PNG sequence, sprite sheet, GIF, animated WebP, WebM and MP4.
`exportSelectedVideo` fits a camera from the capture and renders the committed
document with it; an editor Preview pose (mix layers, angle preset, mirroring)
is passed as a capture plan, so the posed preview exports through the same
session. There is no second renderer to fall back to.

Video export is a browser UI action only. No MCP tool encodes video or writes
video bytes to a path.

## Tests

From `animator/editor`, with the committed WASM package:

```sh
node --test tests/capture-request.mjs   # request, alpha, sheet and preview geometry
node --test tests/capture-frame.mjs     # frame source and renderer limits
node --test tests/capture-png.mjs       # PNG sequence bounds and names
node --test tests/capture-overlay.mjs   # overlay camera and painter
node --test tests/capture-export.mjs    # archive and sheet download plans
```

Browser suites (`video-ui.mjs`, `video-webm.mjs`, `video-webp.mjs`,
`video-gif.mjs`, `video-png.mjs`, `video-sheet.mjs`, `video-alpha.mjs`,
`video-mp4-playback.mjs`, `video-capture.mjs`) need Playwright, Chromium and,
for the WebGPU routes, a built renderer package. They measure the downloaded
artifacts rather than trusting the UI.
