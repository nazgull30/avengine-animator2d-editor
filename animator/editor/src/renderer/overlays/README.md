# Editing overlays

Renderer-independent descriptions for the skeletal, path, mesh, balance and
weight overlays. The builders read world coordinates and the shared camera,
then return screen-space primitives, so the PixiJS stage and a future WebGPU
overlay encoder can draw the same data without a second projection path.

| Module | Responsibility |
| --- | --- |
| [`transform.ts`](transform.ts) | `ViewTransform`, world to screen, screen to world, screen lengths and the device-pixel equivalent |
| [`primitives.ts`](primitives.ts) | Line, polyline, polygon, circle and rect primitives with resolved stroke/fill defaults and bounds |
| [`skeletal.ts`](skeletal.ts) | Bones, joints, world axes and every editor handle kind |
| [`path.ts`](path.ts) | Authored bone paths, cubic flattening, anchor/control handles, the sampled motion guide and a guide-only overlay |
| [`live.ts`](live.ts) | Live bones, joints and guides from one sampled pose plus the authored bone lengths |
| [`balance.ts`](balance.ts) | Rendered silhouette rings, support points and centre of mass from one balance report |
| [`mesh.ts`](mesh.ts) | Triangle wireframe, influence-coloured vertices, weight locks, the selected vertex, brush feedback, corrective and deform accents and vertex hit testing |
| [`weightColors.ts`](weightColors.ts) | The five-stop influence palette shared with the PixiJS weight overlay |
| [`canvas.ts`](canvas.ts) | The single Canvas2D painter, device-pixel scaling and real font metrics for labels |
| [`StageOverlays.tsx`](StageOverlays.tsx) | The overlay canvas over the stage: pane sizing, `stageView`, DPR changes and repaint |
| [`MeshOverlays.tsx`](MeshOverlays.tsx) | The mesh and weight overlay canvas over the Rust stage, plus the existing mesh input components on the same centred camera |
| [`meshPreview.ts`](meshPreview.ts) | Read-only corrective blend and keyed deform vertices for the preview accents |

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

## Mesh and weight editing

`meshOverlay` takes the resolved document-space `positions`, the triangle list,
the shared `ViewTransform` and the concrete mesh's weight rows. It returns an
ordered primitive list: unique triangle edges, influence-coloured vertex
markers, a dark and light square around every locked vertex of the active bone,
a white ring on the selected vertex and the brush circle. A vertex without a
weight row is hidden unless `painting` is set, exactly like the PixiJS influence
overlay, and a missing bone row starts every weight at zero.

Marker radii, lock squares and the brush stay in screen pixels while the
artwork zooms. The brush input keeps its centre in world units and its radius in
screen pixels; `worldBrushRadius` converts that radius for `weightStroke`, so a
stroke paints the same screen area at any zoom. `meshVertexAt` picks the nearest
vertex within a screen-pixel radius through `screenToWorld`, which keeps drawing
and pointer hits aligned under pan, zoom, mirror and a device-pixel camera.

Two further accents describe geometry rather than weights, and neither needs an
active bone or a `painting` flag. `corrective` takes the offsets the current pose
blends as `{ vertex, offset }` pairs in the same document space as `positions`: a
dashed `CORRECTIVE_INK` spoke shows the applied offset and a dashed ghost ring of
`CORRECTIVE_RADIUS` marks where the shape lands, so a corrective preview and a
weight edit share one frame. `deform` takes the vertex indices a sampled keyed
deformation track moves and rings each in a `DEFORM_INK` diamond of
`DEFORM_RADIUS`. Both accents draw over the weight fills and leave every weight
colour, lock, selection and brush primitive untouched; `MeshOverlay.corrective`
and `MeshOverlay.deform` expose the drawn points for text-only pixel checks.

## Verification

```sh
cd animator/editor
node --experimental-strip-types --test tests/renderer-overlay-transform.mjs
node --experimental-strip-types --test tests/renderer-overlay-skeletal.mjs
node --experimental-strip-types --test tests/renderer-overlay-path.mjs
node --experimental-strip-types --test tests/renderer-overlay-mesh.mjs
node --experimental-strip-types --test tests/renderer-overlay-live.mjs
node --experimental-strip-types --test tests/renderer-overlay-canvas.mjs
./node_modules/.bin/tsc --noEmit
node --experimental-strip-types tests/renderer-overlay-mesh-preview.mjs
node tests/renderer-overlay-mesh-browser.mjs
node tests/renderer-overlay-canvas-browser.mjs
node tests/mesh-overlays-stage.mjs
```

The tests need no browser and no GPU. They compare projected primitives against
the camera at several pans, zooms and mirrored views, check that handle radii
stay constant in screen pixels, compare a flattened cubic against its analytic
midpoint, verify every handle kind has a shape and that the draw description is
plain serializable data. `renderer-overlay-live.mjs` derives bones and joints
from a live sample and checks a missing length or a degenerate axis. The mesh
suite additionally checks edge deduplication, influence colours and locks per
bone, screen-constant brush and marker radii, vertex hit rounding at five
cameras, mirror symmetry, device-pixel double projection and stateless
undo/redo/cancellation descriptions. The two `*-browser.mjs` fixtures need
Playwright, Chromium and esbuild instead: they bundle the modules in memory,
paint the descriptions with the shared Canvas2D painter at device-pixel ratios 1
and 2, and assert on numeric `getImageData` pixels. The mesh fixture covers the
influence palette, per-bone locks, selection and brush rings and the corrective
and deform accents, and it checks that the pixel under every drawn vertex is the
vertex `meshVertexAt` picks under five cameras. Fixtures live in
[`tests/fixtures/webgpu-overlays.mjs`](../../../tests/fixtures/webgpu-overlays.mjs).

The painter browser check bundles the painter into Chromium and reads numeric
pixels at one and two device pixels per CSS pixel:

```sh
NODE_PATH=<playwright-modules> node tests/renderer-overlay-canvas-browser.mjs
```

## Stage integration

`main.tsx` renders `StageOverlays` inside the Rust stage pane, above the shared
renderer canvas, only while that renderer presents. The layer reads the same
`StageView` through `stageView` and `overlayTransform`, so bones, joints, gizmo
handles and the motion guide keep the artwork's origin, scale, mirror and device
pixel ratio.

Handles are DOM targets placed by `worldToScreen` on that same transform. A drag
keeps its grab offset, samples the command on a scratch session and hands that
draft document to the Rust stage, so its artwork and the overlay follow the
pose before the pointer is released. Release commits the same command once;
Escape or a lost pointer capture drops the draft and restores the original
pose and revision. The canvas behind them takes no pointer input, so a click on
artwork stays with the renderer's own pick. The PixiJS stage remains mounted for
an instant switch but out of flow, so the Rust pane owns the size and pointer
input.

`MeshOverlays` paints the mesh wireframe accents, influence-coloured vertices,
per-bone locks and the corrective and deform previews on that same camera, from
`meshOverlay`. `meshPreview.ts` reads the same document data the runtime reads:
a positive directed degree arc with a smoothstep blend, and the vertices of the
keys bracketing the sampled deform time. The canvas takes no pointer input, so
`MeshSetup` and `WeightBrush` keep owning vertex dragging, geometry commands and
the weight stroke; they receive the centred camera the Rust pane uses, which
keeps their input aligned under zoom and a device-pixel pane.

A clean stage screenshot has no canvas to read, so
[`../../capture/overlay.ts`](../../capture/overlay.ts) consumes the same
descriptions: it derives a device-pixel `ViewTransform` from the capture target,
builds the bones and motion guide from the capture's own seek and paints them
with the shared Canvas2D painter over the Rust readback. `animator_screenshot`
therefore keeps its requested overlays on the captured frame without mounting or
reading a PixiJS stage.

## Stage overlay checks

```sh
cd animator/editor
node --experimental-strip-types --test tests/renderer-overlay-live.mjs
./node_modules/.bin/tsc --noEmit
```

With a built Rust package, `tests/webgpu-viewport.mjs` also reads the overlay
canvas in headed Chromium at device ratio 1 and 2: primitive count, painted
alpha coverage, the device-pixel backing size, the scale against the stage
receipt, a gizmo target whose centre lands on painted overlay pixels, and a
drag that changes the Rust artwork before pointer-up, commits exactly one
revision, and is restored by one Undo or by Escape. A capture of the artwork
canvas is unchanged when the overlay layer is hidden, so clean captures carry
no gizmos.

## Deliberate gaps

- The draft document is serialized and re-parsed in Rust on each pointer move.
  A draft truncated to the edited pose would be smaller, but the full document
  keeps IK, paths, masks and mesh deformation exactly as the release commits
  them.
- Labels carry position and text only; the renderer supplies the font metrics.
- Bone input is explicit `from`/`to` world points, so the caller derives the
  bone segment from the sampled node frame and its authored length.
- The mesh builder draws the authored, corrective and deform positions it is
  given; it does not re-triangulate a corrected mesh. Vertex picking is
  implemented, triangle and edge picking are not, and undo/redo remain document
  history rather than overlay state.
