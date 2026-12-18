# Native frame parity consumer

An isolated comparison between the two real renderers of one animator frame:
the production **browser** video stage the editor exports video with, captured in
Chromium, and the production **`avengine-animator-render`** draw list, rendered
through a host-owned Metal device. It is the differential half of
[`docs/native-render-contract.md`](../../docs/native-render-contract.md): the
editor is the reference the native host must agree with at fixed clip times.

It also carries `native-frame-bench`, a separate binary that measures the native
half of the same path on a host-owned Metal device: preparation, texture upload,
submission, readback, draw counts and memory, cold and warm. It reuses the parity
projects, clips and times and adds two synthetic dense meshes.

Nothing here is a reference image. Both products are reduced to the same small
text record — coverage, painted extent, mean painted colour and a 16x16 colour
grid — and compared under per-case tolerances that a **neighbouring frame and a
deliberately misaligned camera must fail**. Evidence PNGs and the report go to
the ignored `runs/native-parity/` directory of the worktree that runs them.

## Pieces

| Piece | Path | Role |
| --- | --- | --- |
| Browser capture | [`animator/editor/tests/native-frame-parity.mjs`](../../animator/editor/tests/native-frame-parity.mjs) | Drives the production video stage, writes browser PNGs and `cases.json` with the fitted camera |
| Browser module | [`animator/editor/tests/native-frame-parity.browser.ts`](../../animator/editor/tests/native-frame-parity.browser.ts) | Loads the project, samples the clip, fits one camera, paints and encodes the frames |
| Native comparison | `src/lib.rs` | Replays the same project, clip, times and camera on Metal, computes both metric sets, compares and reports |
| Frame benchmark | `src/bench.rs`, `src/bin/native-frame-bench.rs` | Measures sample, plan, prepare, upload, record, submit, readback and GPU pass time with draw and memory counts |
| Tests | `src/lib.rs` (`mod tests`), `tests/frames.rs` | Metric and tolerance rules without a device; the end-to-end receipt when a capture exists |
| Browser baseline | `src/browser.rs`, `src/bin/browser-frame-parity.rs` | Compares the WebGPU and WebGL2 packages against a committed native metric fixture, without Pixi |
| Browser manifest | [`reference/browser-parity/`](../../reference/browser-parity/README.md) | Committed cases, fitted cameras and the native metric baseline the browser runs are compared against |

The comparison tool is deliberately separate from the Android and render-host
consumers: it shares no source, no report and no build with either.

## Cases

One case per feature the task claims to cover. The camera is fitted once per
case over the artwork and joint origins of that case's frames, so both products
use the same numbers; `centerX`/`centerY` are document rig units and `zoom` is
pixels per rig unit (the stage `pixelsPerUnit` stays at `1`, like the exporter).

| Case | Project | Clip | Times (s) | Feature |
| --- | --- | --- | --- | --- |
| `sprites` | `examples/raptor` | `walk` | 0, 0.42, 0.84 | 24 textured image attachments (quad batches) |
| `tint` | `examples/raptor` | `roar` | 0, 0.7, 1.6 | `raptor-jaw-inside` slot tint 0.392 grey over a moving jaw |
| `meshes` | `examples/fabric` | `breeze` | 0.3, 0.6, 1.2 | Textured, skinned cloth mesh |
| `mask` | `reference/marionette` | `wave` | 0, 0.75, 1.4 | `upper` `SlotRangeMask` (CPU clip against a Pixi stencil) |
| `motion` | `examples/spineboy` | `run` | 0, 0.3, 0.6 | Second textured rig, distinct poses at distinct times |

## Commands

Run from the repository root. The browser capture needs Playwright, whose module
directory is external, as the editor guide explains.

```sh
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0
export CARGO_PROFILE_TEST_DEBUG=0

# Browser half: Chromium captures, one PNG per frame and cases.json.
(cd animator/editor && NODE_PATH=<playwright-modules> \
  node tests/native-frame-parity.mjs ../../runs/native-parity)

# Native half: replay on Metal, compare, write the report and its PNGs.
cargo run  --offline --manifest-path consumers/native-frame-parity/Cargo.toml \
  --bin avengine-animator-native-frame-parity -- runs/native-parity
cargo test --offline --manifest-path consumers/native-frame-parity/Cargo.toml

# Frame-cost benchmark: release profile, 10 warmup and 40 measured frames per case.
cargo run --release --offline --manifest-path consumers/native-frame-parity/Cargo.toml \
  --bin native-frame-bench -- runs/native-bench
```

The binary exits non-zero when any aligned frame is outside its tolerance, when a
declared wrong frame passes, when a misaligned camera passes or when a repeat
native render differs. The test prints `skipped: no browser capture ...` when the
capture directory is missing and `skipped: no Metal adapter ...` on a machine
without Metal, exactly like the render crate's own GPU receipts.

## Measured result

Measured on an Apple M1 running macOS, Rust 1.99.1, `wgpu 30.0.1`, Chromium via
Playwright 1.66 in software WebGL. Frame size `320x320`, transparent background.

| Case | Coverage native/browser | Coverage drift | Grid L1 drift | Mean colour drift | Cell colour peak |
| --- | --- | --- | --- | --- | --- |
| `sprites` | 23636 / 23518 | 0.50 % | 0.58 % | 0 | 2 |
| `sprites` | 22766 / 22625 | 0.62 % | 0.66 % | 1 | 2 |
| `sprites` | 22912 / 22794 | 0.52 % | 0.60 % | 1 | 2 |
| `tint` | 15042 / 14969 | 0.49 % | 0.51 % | 1 | 2 |
| `tint` | 17435 / 17343 | 0.53 % | 0.57 % | 1 | 2 |
| `tint` | 16626 / 16558 | 0.41 % | 0.48 % | 1 | 2 |
| `meshes` | 66679 / 67194 | 0.77 % | 0.77 % | 5 | 59 |
| `meshes` | 66599 / 67095 | 0.74 % | 0.74 % | 5 | 59 |
| `meshes` | 66744 / 67245 | 0.75 % | 0.75 % | 5 | 59 |
| `mask` | 14436 / 15061 | 4.33 % | 4.33 % | (not compared) | (not compared) |
| `mask` | 14442 / 15058 | 4.27 % | 4.27 % | (not compared) | (not compared) |
| `mask` | 14430 / 15061 | 4.37 % | 4.37 % | (not compared) | (not compared) |
| `motion` | 12563 / 12383 | 1.43 % | 1.43 % | 2 | 2 |
| `motion` | 12918 / 12739 | 1.39 % | 1.43 % | 2 | 3 |
| `motion` | 13032 / 12828 | 1.57 % | 1.58 % | 2 | 2 |

Wrong-frame pairs rejected: 5 of 5. Misalignment controls rejected: 5 of 5.
Repeat native render byte identical: true.

## Per-case tolerances

The table lives in `Tolerance::for_case` and each entry is calibrated against the
measurement above with margin, while staying tighter than that case's declared
wrong frame. The report repeats the applied numbers next to every frame.

| Case | Coverage | Bbox (px) | Grid L1 | Mean | Cell colour | Cell peak |
| --- | --- | --- | --- | --- | --- | --- |
| `sprites` | 2 % | 3 | 2 % | 6 | 2.0 | 16 |
| `tint` | 2 % | 3 | 2 % | 6 | 2.0 | 16 |
| `meshes` | 2 % | 3 | 2 % | 8 | 4.0 | 64 |
| `mask` | 6 % | 4 | 6 % | — | — | — |
| `motion` | 3 % | 3 | 3 % | 8 | 3.0 | 24 |

Why these numbers:

- `sprites`, `tint`, `motion` differ only through anti-aliased artwork edges and
  premultiplied rounding, so a narrow coverage and grid bound covers the residual
  while a wrong pose moves the pipeline's coverage by 3–20 %.
- `meshes` adds bilinear stripe sampling on a deforming cloth: the cell mean can
  move by two to three levels and the worst cell by the width of one stripe edge
  (59 levels), which is why its colour peak bound is 64 while its coverage stays
  at 2 %.
- `mask` compares geometry only. The reference rigs carry no document colour —
  the editor draws their shapes from a placeholder palette with rounded corners —
  so a colour claim there would be false. The clipped silhouette still has to
  match: a missing mask almost doubles the coverage.
- A wrong frame must be rejected by the same table. Each case declares its wrong
  frame: the next stride (`sprites`), the open jaw (`tint`), the far fold
  (`meshes`), the raised arm (`mask`) and the next stride (`motion`).
- A misalignment control pans the camera by `width / 50 / zoom` rig units (about
  6.4 output pixels) for the first frame of every case and must be rejected.

## Frame-cost benchmark

`native-frame-bench` measures the production draw list and host path one phase
at a time on a fresh device per case. Times are host wall-clock milliseconds
except `gpu`, which is the span between two timestamp writes inside the render
pass. `sample` is runtime sampling and draw-list build, `plan` is the CPU frame
plan, `prepare` creates device buffers and the target, `record` encodes the
pass, `submit` is `Queue::submit` alone, and `readback` is the staging copy,
device poll, map and un-premultiply, so it includes GPU completion.

Measured on macOS 15.1 (24B83), Apple M1 (8 cores, 8 GiB), Rust 1.99.1,
`wgpu 30.0.1`, release profile, shared host at 1-minute load 2.2 and 22 logged-in
users. Target `512x512` `Rgba8Unorm`, 10 warmup frames, 40 measured frames per
case. A repeat run reproduced every median within about 5 %; the cold first
frame moved up to 15 % (`tint` 5.7–6.7 ms), so treat it as an order of magnitude.

| Case | Draws | Quads | Mesh tri | Cold wall | Warm wall median/p95 | Sample | Prepare | Record | Submit | Readback | GPU |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `sprites` | 36 | 0 | 776 | 5.160 | 2.938 / 3.025 | 1.456 | 0.056 | 0.338 | 0.012 | 1.064 | 0.075 |
| `tint` | 35 | 0 | 753 | 6.719 | 4.084 / 4.332 | 2.668 | 0.053 | 0.317 | 0.012 | 0.993 | 0.083 |
| `mesh` | 2 | 1 | 24 | 1.566 | 0.927 / 0.974 | 0.012 | 0.080 | 0.035 | 0.010 | 0.787 | 0.032 |
| `mask` | 2 | 2 | 210 | 1.779 | 0.939 / 1.009 | 0.066 | 0.053 | 0.037 | 0.009 | 0.761 | 0.031 |
| `motion` | 18 | 0 | 343 | 2.477 | 1.468 / 1.737 | 0.378 | 0.043 | 0.165 | 0.011 | 0.855 | 0.039 |
| `dense-4k` | 1 | 0 | 7 938 | 1.774 | 1.049 / 1.160 | — | 0.129 | 0.036 | 0.009 | 0.872 | 0.048 |
| `dense-16k` | 1 | 0 | 32 258 | 2.009 | 1.298 / 1.370 | 0.052 | 0.274 | 0.036 | 0.010 | 0.926 | 0.099 |

| Case | Textures | Resident texture bytes | Frame geometry bytes | Cold upload |
| --- | ---: | ---: | ---: | ---: |
| `sprites` | 38 | 7 059 100 | 19 984 | 1.829 |
| `tint` | 38 | 7 059 100 | 19 308 | 1.517 |
| `mesh` | 1 | 65 536 | 656 | 0.040 |
| `mask` | 0 | 0 | 6 312 | 0.001 |
| `motion` | 1 | 1 048 576 | 8 532 | 0.213 |
| `dense-4k` | 1 | 65 536 | 160 792 | 0.034 |
| `dense-16k` | 1 | 65 536 | 649 240 | 0.034 |

The cold frame is the first measured frame after the device, pipelines and
textures exist; it excludes device creation and shader pipeline compilation but
includes first use of them. Warm wall is the whole frame including `sample`, so
the phase columns approximately add up to it. `dense-4k` and `dense-16k` are one textured grid
mesh over `examples/fabric`'s committed PNG with 4 096 and 16 384 vertices;
they are synthetic draw lists, not documents, because no committed project has a
dense mesh. The five rig cases use the parity projects, clips and times but a
fixed camera, not the browser-fitted parity camera.

## Retained reports

`runs/native-parity/` holds `cases.json`, `browser/`, `native/`,
`native-parity-report.json` (every metric, tolerance, reason and PNG path) and
`native-parity-report.md` (the table above). `runs/native-bench/` holds
`native-bench-report.json` and `native-bench-report.md` with every phase summary
and the cold frame. Nothing under `runs/` is committed.

## Scope and limitations

- The comparison is differential and read-only: it renders committed projects
  and writes ignored evidence. It changes no document, no renderer and no editor
  behaviour.
- Both rasterisers run on this machine: Metal for the host — the same production
  draw list an Apple or mobile host uses — and Chromium's software WebGL for Pixi.
  A different GPU or driver may move edge pixels; the tolerances are bounds, not
  exact pixels, but they were measured here.
- Coverage and the colour grid cannot distinguish two poses whose silhouettes
  coincide. That is why each case declares a wrong frame the document moves
  clearly away from, instead of claiming every cross-time pair is rejected.
- `reference/mesh` cannot be a case: its mesh names an `atlas` asset with no
  texture bytes, so the video exporter refuses the frame. The textured
  `examples/fabric` mesh covers that path instead.
- The editor's reference shape artwork is a placeholder palette with rounded
  corners, so shape-only cases compare geometry only and their bound is wider
  (6 % instead of 2–3 %).
- `mask` and `motion` use one rig each; no case combines a mask with textured
  artwork because no committed fixture does.
- The benchmark has no adapter allocator statistic: wgpu 30 exposes no resident
  allocation query. Its memory rows are the uploaded texture bytes it can count
  from the decoded images and the CPU geometry bytes a prepared frame holds.
- The readback column includes GPU completion because mapping waits; `gpu` is
  the pass span from timestamp queries and is absent on an adapter without
  `TIMESTAMP_QUERY`. Neither number is an engine-level vsync or frame-pacing
  measurement.
- `sprites` and `tint` record no instanced quads at this camera and pose: a
  rotated attachment is published as a triangle mesh, so their draw count is
  the mesh path. `mesh` and `mask` cover quads.

## Browser renderer baseline

`src/browser.rs` reuses the metric, tolerance and rejection rules above for the
renderers the editor keeps after the PixiJS stage: the WebGPU package and its
WebGL2 fallback. It does not need Pixi, a Pixi capture or an editor build. The
committed manifest in [`reference/browser-parity/`](../../reference/browser-parity/README.md)
names the cases, one fitted camera each and the browser presentation that camera
resolves to; `baseline` renders the native side and writes the committed
fixture, and `compare` reads a browser capture directory and a device-free
fixture.

```sh
# Fit cameras (a reviewable step, rewrites reference/browser-parity/cases.json).
cargo run --offline --manifest-path consumers/native-frame-parity/Cargo.toml \
  --bin browser-frame-parity -- fit

# Native baseline and the browser presentation it resolves to.
cargo run --offline --manifest-path consumers/native-frame-parity/Cargo.toml \
  --bin browser-frame-parity -- baseline runs/browser-frame-parity

# One comparison per browser backend, after the browser harness captured it.
cargo run --offline --manifest-path consumers/native-frame-parity/Cargo.toml \
  --bin browser-frame-parity -- compare webgpu runs/browser-frame-parity
```

The baseline uses the browser host's own opaque backdrop, so both products share
one clear colour and one alpha channel; the aligned comparison keeps its transparent
one. `tests/browser_baseline.rs` checks the manifest, the camera-to-presentation
math and the fixture shape without a device.
