# Independent video capture

The video frame source every export uses. Every frame is rendered
by the shared Rust offscreen renderer through
[`openCapture`](../../capture/frame.ts) and then handed to the existing browser
encoders. Nothing here touches the editor stage, its camera, a presented canvas
or a DOM scene, so a seek cannot lag the pose the export asked for.

[`../exportVideo.ts`](../exportVideo.ts) and [`select.ts`](select.ts) both render
through this path, so the dialog, the CLI and the bridge share one reel plan and
one fitted camera and never read a presented canvas.

| Module | Responsibility |
| --- | --- |
| [`source.ts`](source.ts) | One capture session, reel-to-time mapping, canvas compositing |
| [`export.ts`](export.ts) | Video options, reel plan, one encoder pass, session cleanup |
| [`select.ts`](select.ts) | Shared export route for the dialog and the CLI/MCP bridge |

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
  camera,            // optional; omitted probes and fits the reel's artwork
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

The same harness also calls the production selector twice, compares the two
files byte for byte with an auto-fitted camera, decodes the first frame, and
aborts a third run. The selector has no second renderer to fall back to and the
harness compiles no canvas adapter, so a passing run proves the capture route
was used.
`tests/video-cli.mjs` covers the other end: a production build with the WebGPU
package, the real launcher, bridge and CLI transfer, and it asserts the package
manifest was resolved during the export.

## Selection and integration

`exportSelectedVideo` in [`select.ts`](select.ts) is the one route the editor
dialog and the `animator_export_video` bridge share. It keeps the existing
`VideoOptions` request and `EncodedVideo` result and renders on this path:

- **Camera fit**: an omitted camera is fitted through [`../../capture/fit.ts`](../../capture/fit.ts)
  by probing the reel's own artwork. Every clip of a multi-clip reel contributes
  samples to one probe union, so an all-clips export keeps one camera and never
  jumps between clips.
- **One renderer**: video files and PNG sequences both capture here. A browser
  without WebGPU opens the same session on the WebGL2 fallback package, so a
  missing adapter is a capture error, not a reason to switch renderers.
- **Preview pose**: the dialog's `Use Preview` export installs the plan
  [`preview.ts`](preview.ts) builds from the live Preview settings - the mix
  layer stack, the crossfade, the angle modifier preset and the mirrored
  surface - and reflects it once on X, so the posed preview renders through
  the same session as the committed document without mutating it.
- **Document by default**: without that plan a capture evaluates the
  committed RON, so an export renders that revision.
- **CLI and MCP**: both now reach the same selector, so their envelopes, caps,
  progress and cancellation shapes are unchanged.

The shared editor-to-capture source lives in [`../../capture/editor.ts`](../../capture/editor.ts),
and the PNG sequence and sprite sheet exports in [`../../capture/export.ts`](../../capture/export.ts)
build their sessions from it too, so the dialog, the bridge and the PNG worker
read one revision, one asset list and one texture identity.
