# Browser renderer baselines

Durable, Pixi-independent frame baselines for the two browser renderers the
editor keeps after the PixiJS stage is removed: the WebGPU package and its
WebGL2 fallback. Both packages carry the same shared Rust frame builder, draw
list, pipelines and readback that the native host does, so this comparison
isolates the host and back-end path rather than two independent rasterisers.

Nothing here is a reference image. The products are reduced to the same small
text record as [`../README.md`](../README.md): coverage, painted extent, mean
painted colour and a 16x16 painted/mean-RGB grid. One metric implementation
(`metrics_of` in `consumers/native-frame-parity/src/lib.rs`) reduces the native
frames and the browser captures, and per-case tolerances decide agreement.
Evidence PNGs and reports go to the ignored `runs/browser-frame-parity/`
directory of the worktree that runs them.

## Pieces

| Piece | Path | Role |
| --- | --- | --- |
| Case manifest | `cases.json` | Committed projects, clips, matched frame times, frame size, one fitted camera and the browser presentation it resolves to |
| Native baseline | `native-metrics.json` | Committed text metrics of every matched frame plus one panned-camera control, rendered on Metal |
| Native host | `consumers/native-frame-parity/src/browser.rs`, `src/bin/browser-frame-parity.rs` | `fit`, `baseline` and `compare`; reuses the metric, tolerance and rejection rules of the Pixi comparison |
| Browser harness | `animator/crates/wasm-render/tests/browser_frame_parity.mjs` | Renders the manifest through a browser package, proves the capture is reproducible, writes one PNG per frame |

## Cases

One case per feature: textured sprites, a keyed tint, skinned cloth, a slot
range mask and a second rig. Every frame is 320x320 with `pixelsPerUnit` left at
the document's own value, and the camera is fitted once per case over the
painted geometry of all of that case's frames, with the editor's exporter
padding rule. Both products therefore use one camera and one viewport.

| Case | Project | Clip | Times (s) | Feature |
| --- | --- | --- | --- | --- |
| `sprites` | `examples/raptor` | `walk` | 0, 0.42, 0.84 | 24 textured image attachments (quad batches) |
| `tint` | `examples/raptor` | `roar` | 0, 0.7, 1.6 | `raptor-jaw-inside` slot tint over a moving jaw |
| `meshes` | `examples/fabric` | `breeze` | 0.3, 0.6, 1.2 | Textured, skinned cloth mesh |
| `mask` | `reference/marionette` | `wave` | 0, 0.75, 1.4 | `upper` `SlotRangeMask` (CPU clip against a clip outline) |
| `motion` | `examples/spineboy` | `run` | 0, 0.3, 0.6 | Second textured rig, distinct poses at distinct times |
| `orbit` | `examples/orbit` | `wave` | 0, 0.5, 1.5 | Portable illustrated parts at three stepped poses |
| `shear` | `reference/shear` | `fold` | 0, 0.5, 1 | Keyed X/Y shear through a sprite, a child bone and a weighted mesh |

## Commands

Run from the repository root. The browser half needs Playwright with Chromium
and a built package; the editor guide explains the module directory.

```sh
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0
export CARGO_PROFILE_TEST_DEBUG=0

# Build both browser packages (once, and again after Rust changes).
animator/crates/wasm-render/build.sh      "$PWD/runs/wasm-render"
animator/crates/wasm-render/build-webgl.sh "$PWD/runs/wasm-render-webgl"

# Native baseline and the resolved browser presentation numbers.
cargo run  --offline --manifest-path consumers/native-frame-parity/Cargo.toml \
  --bin browser-frame-parity -- baseline runs/browser-frame-parity

# Browser captures, then the comparison, once per backend.
NODE_PATH="<playwright-modules>" node \
  animator/crates/wasm-render/tests/browser_frame_parity.mjs \
  runs/browser-frame-parity --renderer webgpu --package "$PWD/runs/wasm-render"
cargo run  --offline --manifest-path consumers/native-frame-parity/Cargo.toml \
  --bin browser-frame-parity -- compare webgpu runs/browser-frame-parity

NODE_PATH="<playwright-modules>" node \
  animator/crates/wasm-render/tests/browser_frame_parity.mjs \
  runs/browser-frame-parity --renderer webgl2 --package "$PWD/runs/wasm-render-webgl"
cargo run  --offline --manifest-path consumers/native-frame-parity/Cargo.toml \
  --bin browser-frame-parity -- compare webgl2 runs/browser-frame-parity
```

`fit` rewrites the manifest's cameras from scratch and is a deliberate,
reviewable step; every other run only reads them. `baseline` re-derives the
browser presentation numbers from the committed camera and refuses to run when
the two disagree, and it refuses a fixture whose declared neighbouring frame or
panned camera is indistinguishable from the aligned one. `compare` never opens
a device: it reads the committed fixture and a capture directory.

## Measured differences

Checkpoint on the machine this fixture was recorded on: Apple Metal for the
native side, Chromium's WebGPU for the WebGPU capture, and ANGLE/SwiftShader
(software) for the WebGL2 capture. Both backends matched all 21 committed
frames; the same tolerances rejected all 7 declared neighbouring frames and all
7 panned-camera controls.

The fixture was re-recorded on that machine after the shared placeholder texel
changed from opaque white to the editor's silhouette blue `#89b6ff`. Only the
mean and cell colours of the two untextured cases moved; coverage, painted
extent and the occupancy grid stayed identical, so the native geometry did not
change. `shear` keeps its colour bound, and both sides now report the same
placeholder blue `[137, 182, 255]` on every frame.

Worst difference per case across its three frames, identical for both backends:

| Case | Coverage (px) | Grid L1 (px) | Mean colour (levels, worst channel) | Tolerance |
| --- | --- | --- | --- | --- |
| `sprites` | 27 of ~22 000 | 27 | 1 | coverage 2%, grid 2%, mean 6, cell 2/16 |
| `tint` | 15 of ~15 000 | 17 | 1 | coverage 2%, grid 2%, mean 6, cell 2/16 |
| `meshes` | 0 of ~66 000 | 0 | 0 | coverage 2%, grid 2%, mean 8, cell 4/64 |
| `mask` | 0 of ~18 600 | 0 | 0 | coverage 6%, bbox 4, grid 6%, colour ignored |
| `motion` | 4 of ~24 000 | 16 | 0 | coverage 3%, grid 3%, mean 8, cell 3/24 |
| `orbit` | 0 of ~31 000 | 0 | 0 | coverage 2%, grid 2%, mean 6, cell 2/16 |
| `shear` | 0 of ~20 500 | 0 | 0 | coverage 3%, grid 3%, mean 8, cell 3/24 |

The remaining coverage drift is anti-aliased and texture-sampling edges; the
tint case stays inside one colour level because the multiplier reaches the GPU
in both products. The mask case compares geometry only (`colour: false`) and
matches it exactly. The shear case matches its native coverage exactly on both
backends, which is the expected result for one shared skewed-triangle path, and
its declared neighbouring frame and pan control are still rejected. The orbit
case samples the shipped portable parts at three distinct stepped poses and
compares colour as well as geometry, so the placeholder envelope fallback that
predated the artwork would fail its colour bound.

## Limitations

- Backdrop and alpha are matched deliberately: the native baseline clears to the
  browser host's own opaque `[10, 13, 18, 255]`, so both products carry an
  identical alpha channel. Transparency is therefore not compared frame by
  frame; it is covered by the editor's own stage tests.
- The WebGL2 run used Chromium's ANGLE/SwiftShader software GL on this host, not
  a native GL driver. It proves the fallback path shares the Rust frame, not the
  speed or precision of a vendor driver.
- One frame size (320x320) and one fitted camera per case. Other sizes, device
  pixel ratios and camera moves are outside the fixture.
- The fit uses painted draw-list geometry; it does not include joint origins or
  art outside the painted extent, so it can differ from a hand-framed shot.
- The browser decodes project PNGs with `createImageBitmap`, and the native host
  with the `png` crate. Both upload straight-alpha RGBA8, and the measured
  palette invariants agree, but byte-for-byte decode parity is not asserted.
- The comparison is the browser renderers against one native backend (Metal on
  this host). Other native backends are the render-host consumer's concern.
- The comparison is the whole parity matrix: it replaced the PixiJS capture and
  replay path that `animator/editor/tests/native-frame-parity.mjs` and the
  retired `avengine-animator-native-frame-parity` capture binary formed. The
  metric, tolerance and rejection rules are the same ones, so the committed
  tolerances and negative controls keep their values.
