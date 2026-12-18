# Reference and ghost layers

Renderer-independent descriptions for the three editing guides that sit beneath
the artwork: the local reference image or video, the onion skins and the pinned
pose. The planners resolve placement, opacity, the paused seek target, the
sampled frame window and the layer order into plain data, so the current DOM and
PixiJS stages and a future WebGPU overlay encoder draw the same thing.

| Module | Responsibility |
| --- | --- |
| [`order.ts`](order.ts) | `GuideLayer`, the bottom-to-top order and its stable sort |
| [`media.ts`](media.ts) | Contain fit, offset/scale placement, opacity clamp, paused video seek and the device-pixel rect |
| [`ghosts.ts`](ghosts.ts) | Onion window and tints through an injected frame provider, pinned pose, shared joint marker |
| [`plan.ts`](plan.ts) | One plan from source settings, clock and frame provider; the guides-free export plan |
| [`render.ts`](render.ts) | Sink-driven rendering of the plan in layer order, plus the clean export entry point |

## Layer contract

`guideLayerOrder` is bottom to top: `reference`, `past`, `future`, `pinned`.
Reference media is the furthest layer behind the canvas, onion ghosts fade under
the current pose and the pinned pose draws directly beneath it, matching the
PixiJS stack (`motion.ghosts`, `ghostPose`, `sampled`). A renderer draws these
before the artwork; the plan never reorders them.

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

## Verification

```sh
cd animator/editor
node --experimental-strip-types --test tests/renderer-reference-media.mjs
node --experimental-strip-types --test tests/renderer-reference-ghosts.mjs
node --experimental-strip-types --test tests/renderer-reference-render.mjs
```

The tests need neither a browser nor a GPU. They check the contain fit and
placement against the DOM transform, opacity and scale clamping, offset, speed
and loop seeks, the onion window at the clip start, middle and end, wrapped
loops, widened per-side windows and a refusing frame provider, the pinned pose
keeping its captured sample, marker projection through the shared camera, the
bottom-to-top order and a guides-free export plan. Fixtures live in
[`tests/fixtures/webgpu-reference.mjs`](../../../tests/fixtures/webgpu-reference.mjs).

## Deliberate gaps

- Nothing here is wired into `Stage.tsx`, `main.tsx`, `preview/` or
  `renderer/WebGpuStage.tsx`; shared stage integration and browser acceptance
  belong to a follow-up task after the overlay work lands.
- No DOM, canvas or WebGPU draw call lives here: a sink is supplied by the
  caller, and the tests use a recording sink.
- The plan does not upload a decoded video frame; the renderer keeps owning
  texture uploads and the paused frame stays in the video element or an
  external frame provider.
- No browser acceptance was run for this milestone; only the focused Node tests
  above.
