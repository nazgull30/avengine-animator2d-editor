# Independent video capture

An opt-in video frame source on the clean capture path. Every frame is rendered
by the shared Rust offscreen renderer through
[`openCapture`](../../capture/frame.ts) and then handed to the existing browser
encoders. Nothing here touches the editor stage, its camera, a presented canvas
or the PixiJS scene, so a seek cannot lag the pose the export asked for.

The PixiJS adapter in [`../exportVideo.ts`](../exportVideo.ts) stays the editor
default. This path is separate until the final integration chooses it: a caller
that cannot open a capture session keeps using `exportVideo` unchanged.

| Module | Responsibility |
| --- | --- |
| [`source.ts`](source.ts) | One capture session, reel-to-time mapping, canvas compositing |
| [`export.ts`](export.ts) | Video options, reel plan, one encoder pass, session cleanup |

## Frame source

```ts
const frames = await openCaptureVideoFrames(
  { ron, assets },                    // current RON text and image assets
  {
    size: 360,                        // square, even, 32..2160
    reel,                             // planReel(document, clip, fps, repeats)
    skin: "fabric",
    camera: { scale: 0.4, origin_px: [180, 220] },
    background: "#1d2b36",            // or "transparent"
    signal,
  },
);
try {
  await encodeVideo({ format, size: 360, fps, frameCount: reel.frameCount, ...,
    draw: frames.draw });
} finally {
  frames.close();
}
```

`draw` is asynchronous because each frame is one encode, one record and one
readback on the offscreen renderer. The encoders await the draw callback, so the
rest of the encoder contract is unchanged. One session keeps the device and its
resident textures for the whole reel; a document edit needs a new source and a
new session.

The capture always clears to transparent; `source.ts` composites that frame over
the caller colour (or leaves it clear) on the encoder's own canvas. A capture
therefore carries the same alpha whether the output background is opaque or
transparent.

## Export entry point

```ts
const blob = await exportCaptureVideo(
  { ron, assets },
  document,          // the same ReelDocument shape exportVideo plans from
  options,           // VideoOptions without png
  camera,            // explicit; the offscreen API reports counts, not bounds
  signal,
  progress,
);
```

The options, preset sizes, repeats, rejection codes and file-size ladder are the
production ones from [`../render/plan.ts`](../render/plan.ts) and
[`../encode.ts`](../encode.ts). Cancellation closes the capture session in the
`finally` path and rejects with the encoder's `AbortError`.

## Verification

```sh
AVENGINE_WASM_RENDER_PKG=<built pkg> \
  NODE_PATH=<editor node_modules> CHROMIUM_PATH=<chromium> \
  node tests/video-capture.mjs
```

The check renders `examples/fabric` through the built GPU package and encodes
GIF, WebP, WebM and MP4: opaque and transparent variants where the format allows
it. It parses the produced containers for frame counts, per-frame delays and
total duration, decodes GIF/WebP frames and seeks WebM/MP4 video to prove motion,
checks the WebM alpha layer and decoded GIF/WebP alpha, aborts an export in
progress, and runs two full exports of the same reel to compare bytes and the
decoded first frame. MP4 decode is reported as skipped where the browser has no
H.264 decoder; the container check still runs. Without the built package,
Playwright, Chromium or a WebGPU adapter the suite prints one `skip:` line and
exits zero.

## Integration dependencies

- **Camera fit**: the shared offscreen API returns draw counts, not artwork
  bounds, so a caller must measure the fit. The PNG capture milestone owns the
  fit helper this path will consume.
- **Renderer choice**: the dialog should try this path only when the WebGPU
  package is present and an adapter opens, then fall back to `exportVideo`. A
  missing package, adapter or device must never fail an export that PixiJS can
  still produce.
- **Preview pose**: `exportVideo` can evaluate the editor's unsaved preview
  pose. A clean capture reads RON only, so a dialog export that has a matching
  preview pose should stay on the PixiJS path (or the preview must be written
  into a temporary document first).
- **CLI and MCP**: both still drive `exportVideo`, so their envelopes, caps and
  error codes are unchanged by this module. Wiring the dialog later must keep
  the same request and result shapes, especially bounded progress and
  cancellation.
