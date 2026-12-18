# Editing overlays

Renderer-independent descriptions for the skeletal and path overlays. The
builders read world coordinates and the shared camera, then return screen-space
primitives, so the PixiJS stage and a future WebGPU overlay encoder can draw the
same data without a second projection path.

| Module | Responsibility |
| --- | --- |
| [`transform.ts`](transform.ts) | `ViewTransform`, world to screen, screen to world, screen lengths and the device-pixel equivalent |
| [`primitives.ts`](primitives.ts) | Line, polyline, polygon, circle and rect primitives with resolved stroke/fill defaults and bounds |
| [`skeletal.ts`](skeletal.ts) | Bones, joints, world axes and every editor handle kind |
| [`path.ts`](path.ts) | Authored bone paths, cubic flattening, anchor/control handles, the sampled motion guide and a guide-only overlay |
| [`live.ts`](live.ts) | Live bones, joints and guides from one sampled pose plus the authored bone lengths |
| [`canvas.ts`](canvas.ts) | The single Canvas2D painter, device-pixel scaling and real font metrics for labels |
| [`StageOverlays.tsx`](StageOverlays.tsx) | The overlay canvas over the stage: pane sizing, `stageView`, DPR changes and repaint |

## Camera contract

`ViewTransform` is the editor's existing `view` prop: `x`/`y` are the screen
position of the world origin, `scale` is screen pixels per world unit and
`mirror` reflects X for the mirrored preview. World Y points up, screen Y points
down. `devicePixels(view, ratio)` returns the same camera on a device-pixel
canvas, and projecting with it equals projecting with the CSS camera and scaling
the result, so high DPI surfaces need no separate overlay path.

Sizes in the builders are screen pixels: a handle keeps its radius while the
artwork zooms, and a bone arrowhead keeps its screen shape. World lengths still
use `screenLength`.

## Preserved editing surfaces

The skeletal builder covers the handle kinds the editor already exposes:
`joint`, `target`, `aim`, `lock`, `pole`, `anchor`, `control` and `point`. It
imports the editor's `Handle` type, so adding a kind fails type checking until
the overlay gets a shape. Labels are data (`OverlayLabel`), not text primitives,
so the renderer measures the real font in the browser.

The path builder keeps the existing handle ids (`start`, `1 to`,
`1 control1`, ...), the cubic flattening, the implicit closing line for a closed
route, live drafts for a dragged point and the per-segment speed colours of the
motion guide.

## Verification

```sh
cd animator/editor
node --experimental-strip-types --test tests/renderer-overlay-transform.mjs
node --experimental-strip-types --test tests/renderer-overlay-skeletal.mjs
node --experimental-strip-types --test tests/renderer-overlay-path.mjs
node --experimental-strip-types --test tests/renderer-overlay-live.mjs
node --experimental-strip-types --test tests/renderer-overlay-canvas.mjs
./node_modules/.bin/tsc --noEmit
```

The tests need no browser and no GPU. They compare projected primitives against
the camera at several pans, zooms and mirrored views, check that handle radii
stay constant in screen pixels, compare a flattened cubic against its analytic
midpoint, verify every handle kind has a shape and that the draw description is
plain serializable data. `renderer-overlay-live.mjs` derives bones and joints
from a live sample and checks a missing length or a degenerate axis. Fixtures
live in
[`tests/fixtures/webgpu-overlays.mjs`](../../../tests/fixtures/webgpu-overlays.mjs).

The browser check bundles the painter into Chromium and reads numeric pixels at
one and two device pixels per CSS pixel:

```sh
NODE_PATH=<playwright-modules> node tests/renderer-overlay-canvas-browser.mjs
```

## Stage integration

`Stage.tsx` mounts `StageOverlays` when `rustOverlays` is set, which `main.tsx`
does while the Rust renderer presents. The PixiJS stage stays mounted for an
instant switch, but under a Rust stage only its painting canvas is hidden: its
DOM axes, reference backdrop, gizmo handles and the new overlay canvas remain on
top, so pan, zoom and mirror show the same editing surfaces on both renderers.
The overlay takes no pointer input. Selection stays with the active renderer's
hit test, which inverts the same `stageView` numbers.

## Deliberate gaps

- The overlay canvas paints bones, joints and guides; interactive handle drags
  still route through the PixiJS gizmo, whose live draft sample only the PixiJS
  stage consumes.
- Labels carry position and text only; the renderer supplies the font metrics.
- Bone input is explicit `from`/`to` world points, and `live.ts` derives that
  segment from the sampled node frame and its authored length.
