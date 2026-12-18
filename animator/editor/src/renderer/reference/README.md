# Reference and ghost layers

Renderer-independent descriptions for the three editing guides that sit beneath
the artwork: the local reference image or video, the onion skins and the pinned
pose. The planners resolve placement, opacity, the paused seek target, the
sampled frame window and the layer order into plain data, so the guide canvas
and a future WebGPU overlay encoder draw the same thing.

| Module | Responsibility |
| --- | --- |
| [`order.ts`](order.ts) | `GuideLayer`, the bottom-to-top order and its stable sort |
| [`media.ts`](media.ts) | Contain fit, offset/scale placement, opacity clamp, paused video seek and the device-pixel rect |
| [`ghosts.ts`](ghosts.ts) | Onion window and tints through an injected frame provider, pinned pose, shared joint marker |
| [`plan.ts`](plan.ts) | One plan from source settings, clock and frame provider; the guides-free export plan |
| [`render.ts`](render.ts) | Sink-driven rendering of the plan in layer order, plus the clean export entry point |
| [`browser.ts`](browser.ts) | Isolated browser draw surface: canvas, reference image or paused video frame, tinted joint guides, seek, resize and disposal |
| [`StageGuides.tsx`](StageGuides.tsx) | Live wiring: measures the stage pane, drives the plan from the editor clock and camera and presents paused video frames |

## Layer contract

`guideLayerOrder` is bottom to top: `reference`, `past`, `future`, `pinned`.
Reference media is the furthest layer behind the canvas, onion ghosts fade under
the current pose and the pinned pose draws directly beneath it, matching the
layer stack the removed two-renderer stage drew (`motion.ghosts`, `ghostPose`,
`sampled`). A renderer draws these before the artwork; the plan never reorders
them.

Tints keep the existing values: past ghosts `#56caff` at body alpha `0.4`,
future ghosts `#ff799e` at `0.24`, the pinned pose `#9fe8ff` at `0.3`. The
overlay alpha doubles the body alpha, capped at `0.9`, as the stage does.

## Injected frame provider

`planOnionSkins(options, frames)` takes `frames(time_s) => StageSample |
undefined`, so sampling, caching and error handling stay with the caller
(`overlaySampler` today) and the plan is pure. The window matches the existing
onion skin: up to four frames back and forward, the farthest one per side by
default, wrapping when the clip loops and stopping at the clip edges otherwise.
A missing or throwing frame is skipped and reported in `error` instead of
interrupting the current pose. `ghosts_per_side` widens it to four.

The pinned pose is never resampled: `planPinnedPose` keeps the captured sample,
so scrubbing and playback leave the reference stationary, and preview or export
drops it entirely.

## Reference media and seek

`planReferenceMedia` reuses `mapSourceTime` from the editor's reference controls,
so a positive `offset_s` starts the reference later in its source, `speed`
scales the playhead and `loop` wraps it. A video plan carries `seek_s` only once
its duration is known, so an undecoded video never queues a decoder seek; an
image has no seek at all. Opacity is clamped to `0..1` and scale to
`0.01..100`, the same bounds as the controls.

`referenceRect` reproduces the DOM ghost geometry: contain fit inside the view,
then the user offset and scale about the view centre. The projection uses the
shared `ViewTransform` for the ghost joint marker, so no module here derives its
own camera math. `referenceRectInDevicePixels` gives the same rect on a
high-DPI surface.

## Clean exports

Reference media and the ghost and pinned layers are editing aids and never enter
a document, history, autosave draft or export. `withoutGuides()` returns the plan
an export may render, `renderReferenceExport` draws nothing, and a hidden or
zero-opacity reference is skipped even when the plan carries it.

The source and the paused frame stay in the video element or an
external frame provider.

## Browser drawing layer

`createGuideBrowserLayer({host, view, ratio, camera})` appends one absolutely
positioned canvas to a positioned host and draws a plan through
`renderReferenceLayers`, so the bottom-to-top order and the hidden and
zero-opacity skips are the same code the Node tests exercise. The reference
image or paused video frame is composited into `plan.media.rect` at the planned
opacity, then every ghost and pinned node is projected with the shared
`ViewTransform` into a tinted dot and the selected marker into its screen-space
circle. Body and mesh painting stays with the overlay painters; the layer draws
only the plain guide primitives. `resize(view, ratio)` follows the pane and
`setCamera(view)` reprojects the joint guides; neither rebuilds the canvas nor
releases the media element, so a layout or camera change keeps the decoder.

`createGuideMedia(source)` builds the detached media element and the layer owns
it. `present(plan)` waits for the decode, seeks a paused video once to
`plan.media.seek_s` (clamped to the duration), waits two frames and redraws, so
a plan time maps to the presented frame. `setMedia` releases the previous
element. `dispose()` marks the layer disposed, settles pending decode and seek
waits as `false`, pauses the video, removes its source, reloads the decoder,
clears and removes the canvas: a project switch leaves no canvas, no playing
video and no late draw behind.

`renderExport()` clears the surface and renders `withoutGuides()`; an export
sink receives nothing.

## Verification

```sh
cd animator/editor
node --experimental-strip-types --test tests/renderer-reference-media.mjs
node --experimental-strip-types --test tests/renderer-reference-ghosts.mjs
node --experimental-strip-types --test tests/renderer-reference-render.mjs
node tests/reference-draw.mjs
```

The Node tests need neither a browser nor a GPU. They check the contain fit and
placement against the DOM transform, opacity and scale clamping, offset, speed
and loop seeks, the onion window at the clip start, middle and end, wrapped
loops, widened per-side windows and a refusing frame provider, the pinned pose
keeping its captured sample, marker projection through the shared camera, the
bottom-to-top order and a guides-free export plan. Fixtures live in
[`tests/fixtures/webgpu-reference.mjs`](../../../tests/fixtures/webgpu-reference.mjs).

`tests/reference-draw.mjs` runs in loopback Chromium with Playwright. It draws a
real PNG and a generated WebM on the canvas and checks pixels, not screenshots
of intent: the contain fit and the `0.5` opacity alpha, a hidden and a
zero-opacity reference drawing nothing, the ghost, pin and reference order at a
shared world point against the tint composition, the presented video frame for
speed, offset and loop seeks, the released decoder and seek wait on disposal, a
clean export canvas, and one Chromium screenshot decoded in Node to confirm the
layer paints the page at the planned opacity. Install Playwright and Chromium
for the browser suite; the Node tests above need neither a browser nor a GPU.

## Deliberate gaps

- `StageGuides.tsx` mounts the layer in the Rust stage pane (`main.tsx`) and is
  the only live consumer today. It measures the pane, rebuilds and resizes one
  canvas, reprojects on camera changes, presents the paused video frame for the
  plan's `seek_s` and releases the media element and canvas on unmount.
- `StageGuides.tsx` is the only guide layer this build mounts, so the guides are
  never drawn twice; the browser suites that still drive the removed stage
  (`reference-ui.mjs`, `reference-video.mjs`) are retargeted by their owners.
- The Rust pane clears its canvas opaquely, so the guides composite above the
  artwork there, under the editing overlays. Once the mesh renderer draws the
  guides in its own pass they can move behind the artwork.
- No WebGPU draw call lives here: the layer is Canvas2D only, and its sink can
  be replaced by an overlay encoder that consumes the same `ReferencePlan`.
- The plan does not upload a decoded video frame; the renderer keeps owning
  texture uploads and the paused frame stays in the video element or an
  external frame provider.
- The layer draws ghost and pinned joint dots and the selected marker, not the
  tinted body artwork; the body painter belonged to the removed PixiJS stage, so
  a ghost body needs its own encoder step.
