# Native frame parity consumer

An isolated comparison between the two real renderers of one animator frame:
the production **Pixi** stage the editor exports video with, captured in
Chromium, and the production **`avengine-animator-render`** draw list, rendered
through a host-owned Metal device. It is the differential half of
[`docs/native-render-contract.md`](../../docs/native-render-contract.md): the
editor is the reference the native host must agree with at fixed clip times.

Nothing here is a reference image. Both products are reduced to the same small
text record — coverage, painted extent, mean painted colour and a 16x16 colour
grid — and compared under per-case tolerances that a **neighbouring frame and a
deliberately misaligned camera must fail**. Evidence PNGs and the report go to
the ignored `runs/native-parity/` directory of the worktree that runs them.

## Pieces

| Piece | Path | Role |
| --- | --- | --- |
| Browser capture | [`animator/editor/tests/native-frame-parity.mjs`](../../animator/editor/tests/native-frame-parity.mjs) | Drives the production video stage, writes Pixi PNGs and `cases.json` with the fitted camera |
| Browser module | [`animator/editor/tests/native-frame-parity.browser.ts`](../../animator/editor/tests/native-frame-parity.browser.ts) | Loads the project, samples the clip, fits one camera, paints and encodes the frames |
| Native comparison | `src/lib.rs` | Replays the same project, clip, times and camera on Metal, computes both metric sets, compares and reports |
| Tests | `src/lib.rs` (`mod tests`), `tests/frames.rs` | Metric and tolerance rules without a device; the end-to-end receipt when a capture exists |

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

# Pixi half: Chromium captures, one PNG per frame and cases.json.
(cd animator/editor && NODE_PATH=<playwright-modules> \
  node tests/native-frame-parity.mjs ../../runs/native-parity)

# Native half: replay on Metal, compare, write the report and its PNGs.
cargo run  --offline --manifest-path consumers/native-frame-parity/Cargo.toml -- runs/native-parity
cargo test --offline --manifest-path consumers/native-frame-parity/Cargo.toml
```

The binary exits non-zero when any aligned frame is outside its tolerance, when a
declared wrong frame passes, when a misaligned camera passes or when a repeat
native render differs. The test prints `skipped: no browser capture ...` when the
capture directory is missing and `skipped: no Metal adapter ...` on a machine
without Metal, exactly like the render crate's own GPU receipts.

## Measured result

Measured on an Apple M1 running macOS, Rust 1.99.1, `wgpu 30.0.1`, Chromium via
Playwright 1.66 in software WebGL. Frame size `320x320`, transparent background.

| Case | Coverage native/pixi | Coverage drift | Grid L1 drift | Mean colour drift | Cell colour peak |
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

## Retained reports

`runs/native-parity/` holds `cases.json`, `pixi/`, `native/`,
`native-parity-report.json` (every metric, tolerance, reason and PNG path) and
`native-parity-report.md` (the table above). Nothing under `runs/` is committed.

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
