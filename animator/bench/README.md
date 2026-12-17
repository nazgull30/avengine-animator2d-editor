# Large-project benchmark

Reproducible cost numbers for representative large animator projects: document
open and validation, per-frame pose sampling, edit latency, serialization, and
the memory held by duplicated `MeshGeometryBinding` snapshots across clips and
by the undo/redo history.

`run.mjs` measures the Rust store in Node against the committed WebAssembly
package (`animator/crates/wasm/pkg`), which is the same document store, sampler
and history the editor uses; no browser, launcher, port or Rust toolchain is
needed. `browser-metrics.mjs` measures the same fixture inside Chromium: the
production editor bundle for playback frame intervals and UI edit latency, and a
plain page for exact WebAssembly memory and in-browser store latency. Both write
only under `runs/`.

## Run

```sh
node animator/bench/run.mjs            # Node table plus raw JSON
node animator/bench/run.mjs --json     # JSON only
node animator/bench/run.mjs --scenario edit --json
npm run bench:animator-project
```

The Chromium half needs an editor build and a local Playwright install, both
kept in ignored directories:

```sh
npm --prefix animator/editor ci
npm --prefix animator/editor run build
mkdir -p runs/pw && cd runs/pw && npm init -y && npm i playwright
npx playwright install chromium   # skipped when the cached build already matches
cd - && node animator/bench/browser-metrics.mjs      # both launch modes
node animator/bench/browser-metrics.mjs --modes gpu --frames 300 --json
node animator/bench/browser-metrics.mjs --mesh-loads   # mesh-load sweep, hardware
node animator/bench/browser-metrics.mjs --mesh-loads default,max --modes swiftshader --json
```

`PLAYWRIGHT_MODULE` overrides where Playwright is resolved from. The script
serves `animator/editor/dist` for the app and a read-only repository server for
the WebAssembly harness page, both on loopback with ephemeral ports.

Each top-level scenario runs in its own child process, so WebAssembly memory
growth belongs to one scenario and cannot leak into the next measurement. The
default project is bounded at 32 clips, 60 nodes, 384 mesh deformation tracks,
1152 rest vertices in 12 grid meshes, 4 keys per mesh track and 8 transform keys
per track; the document is about 3.1 MiB of JSON. Use `--params
'{"clips":8}'` to override any workload field.

`npm run test:animator-bench` checks the generator only: that the project opens
in the real store, that every clip repeats the same geometry binding, and that
the default workload stays deterministic and bounded. No timing is asserted.

## What is measured

| Scenario | Numbers |
| --- | --- |
| `open` | `animator_open` wall time over 5 fresh stores, snapshot size, RON and JSON export time and size, exact WebAssembly linear memory after open |
| `sample` | 120 timeline frames across one 2 s clip: `animator_sample` latency through the MCP surface and `Animator.sample_json` latency on the in-process path the editor uses |
| `edit` | 32 mesh deformation key edits, 32 transform key edits, 32 undo and 32 redo operations, snapshot cost after the edits |
| `scaling` | the same open measurement at 1, 8 and 32 clips, to price per-clip geometry duplication |
| `history` | edits at history depths 1, 8, 16, 32 and 64, with exact WebAssembly heap growth per retained history state |
| `browser-metrics.mjs` app | open to first stage paint, presented `requestAnimationFrame` intervals over three playback runs, rotation edit to store commit and to painted frames, JS heap used and reserved, RSS of the whole Chromium process tree, canvas renderer string |
| `browser-metrics.mjs` wasm | in-Chromium load time, frame sampling, store edits, snapshot serialization, exact reserved capacity before and after load and edits, capacity and per-state cost at history depths 8 and 64, memory still held after undoing every state |
| `browser-metrics.mjs --mesh-loads` | one row per representative mesh load: Rust sampling cost from `run.mjs`, presented intervals without tracing, then the same playback under a DevTools trace split into renderer-main and GPU-process task time per frame, plus whether `EXT_disjoint_timer_query_webgl2` ever returned a value |

Memory is read from the module export itself
(`exports.memory.buffer.byteLength` after `initSync`). It is reported as three
separate things and never called "heap usage":

- **reserved capacity**: `memory.buffer.byteLength`, the WebAssembly pages the
  linear memory reserves; the allocator cannot return them to the host;
- **capacity increment**: how much that reservation grew because of a load or
  the edits that left history states behind, which is the usage that forced new
  pages;
- **live document**: the serialized document payload (`snapshot_json`), which is
  the data actually held, not allocator overhead.

Process RSS and the CDP JS heap are separate lines again: RSS covers the whole
Chromium tree (browser, renderer, GPU and utility processes, including all
WebAssembly reservations), and the JS heap has its own used and reserved split.
The retainer for history is the document clone that `DocumentStore::commit`
pushes onto the undo stack (`animator/crates/document/src/lib.rs`), so one
history state costs one full document including every clip's geometry snapshot.

## Results

Measured 2026-12-17 on `darwin/arm64`, Node `v24.22.1`, Apple M1 (8 cores, 8 GiB),
shared host with 21 logged-in users. Three full runs at 1-minute load averages
7.27, 6.57 and 5.73; times below are the median of the three run medians,
memory values were byte-identical in every run. There was real contention: the
same command at load 3.6 reported 376 ms instead of 137 ms for the same open, so
treat the times as an upper bound for a quiet machine of this class and never as
a pass/fail threshold.

Project: 32 clips, 60 nodes, 384 mesh tracks, 1152 rest vertices, 3.09 MiB compact JSON,
14.85 MiB RON, 3.11 MiB snapshot. `animator_export` pretty-prints, so its JSON
is 13.96 MiB and its RON is 14.85 MiB for the same document.

| Cost | Median | p95 | Max |
| --- | --- | --- | --- |
| open project (32 clips) | 137.25 ms | 173.19 ms | 193.67 ms |
| open 1 clip | 14.04 ms | 33.24 ms | 50.76 ms |
| open 8 clips | 45.88 ms | 74.17 ms | 88.66 ms |
| open 32 clips | 140.82 ms | 189.43 ms | 232.68 ms |
| frame sample through MCP (120 frames) | 8.68 ms | 14.55 ms | 23.39 ms |
| frame sample in-process (120 frames) | 2.49 ms | 3.24 ms | 7.77 ms |
| mesh deformation key edit | 10.47 ms | 16.78 ms | 18.49 ms |
| transform key edit | 19.30 ms | 25.98 ms | 28.69 ms |
| undo | 0.01 ms | 0.02 ms | 0.32 ms |
| redo | 0.00 ms | 0.01 ms | 0.15 ms |
| snapshot serialize | 181.97 ms | | |
| RON export | 818.21 ms | | |
| JSON export | 731.40 ms | | |

Frame sampling is the CPU half of a frame only: pose evaluation, modifiers and
skinning in Rust. The in-process path (what `Session.sample` in
`animator/editor/src/session/session.ts` calls) is about 3.5x cheaper than the
MCP tool path, whose envelope serialization and argument parsing dominate. At
2.49 ms median the CPU samples about 400 frames per second for this rig; the
browser adds PixiJS drawing on the GPU to that.

Duplicated geometry and clip count. `Single geometry` is the 12 mesh bindings
once; `Duplicated geometry` is the same bytes as stored once per clip, and the
WebAssembly heap after open is measured, not modelled:

| Clips | Single geometry | Duplicated geometry | Wasm heap after open | Heap increment |
| --- | --- | --- | --- | --- |
| 1 | 0.05 MiB | 0.05 MiB | 2.00 MiB | 0.81 MiB |
| 8 | 0.05 MiB | 0.38 MiB | 3.94 MiB | 2.75 MiB |
| 32 | 0.05 MiB | 1.53 MiB | 11.06 MiB | 9.88 MiB |

The increment is about 3.2 times the 3.09 MiB JSON document because the store
holds the parsed document plus the serialized open and validation buffers; the
duplication itself is linear in clips and is about half of the 3.09 MiB JSON
document at 32 clips.

History depth, measured after `depth` mesh deformation key edits on the 32-clip
project under the default 64-state history limit:

| History depth | Wasm heap after edits | Heap increment | Per retained history state |
| --- | --- | --- | --- |
| 1 | 11.06 MiB | 0.00 MiB | page granularity |
| 8 | 21.38 MiB | 10.31 MiB | 1.29 MiB |
| 16 | 38.88 MiB | 27.80 MiB | 1.74 MiB |
| 32 | 73.88 MiB | 62.94 MiB | 1.96 MiB |
| 64 | 143.75 MiB | 132.79 MiB | 2.07 MiB |

A full 64-state history of this project is 13 times the heap after open
(143.75 MiB against 11.06 MiB) and adds 132.79 MiB of linear memory. The
per-state cost settles near 2 MiB, the in-memory size of the parsed document
(the JSON is 3.09 MiB); the first edit can fit in pages the allocator already
allocator reserved at open, and every later edit costs one clone.
Undo and redo are pointer swaps, which is why they measure 0.01 ms while the
edit that fills the stack pays for the clone.


### Chromium

Measured the same day on the same host with Playwright 1.66 and Chrome for
Testing 160.0.8195.19 from the cached `ms-playwright` install. Three full runs at
1-minute load averages 10.33, 9.55 and 7.86; numbers below are medians of the
three run medians, ranges are given where the shared host moved them. Both modes
are headless; the first is software rasterization through SwiftShader, the second
is hardware through ANGLE Metal on the Apple M1.

| Mode | Open to first stage paint | Playback interval median | p95 | Long frames over 25 ms | UI edit to commit | UI edit to painted frames |
| --- | --- | --- | --- | --- | --- | --- |
| headless, ANGLE Metal (Apple M1) | 190 ms | 16.7 ms | 16.8 ms | 0 of 897 (0%) | 127.5 ms | 130.4 ms |
| headless, SwiftShader | 244 ms (241-540) | 16.7 ms | 16.8 ms (max 83-267) | 3.6% (2.9-9.6%) | 123.3 ms | 146.3 ms |

Playback is vsync-limited at 16.7 ms in both modes, so the median interval alone
does not separate them: the software renderer misses 3-10% of frame deadlines
with single stalls up to 267 ms, while the Metal path never exceeded 17 ms across
all 897 intervals of the three runs. The UI edit number is the rotation commit
counted from the `r<revision>` footer marker, so it includes the store apply, the
document snapshot the editor rebuilds after every commit, and the React render;
it is about 13x the 9.6 ms in-browser store edit below, which means the large
project's UI cost is snapshot and UI work rather than the Rust edit.

Memory for the same run. JS heap comes from CDP `Performance.getMetrics`, RSS sums
the whole Chromium process tree of that launch (marker switch plus parent links):

| Mode | JS heap used after load | JS heap reserved after load | JS heap used after edits | RSS after load | RSS after edits |
| --- | --- | --- | --- | --- | --- |
| ANGLE Metal | 26.8 MiB | 39.4 MiB | 127.4 MiB | 431 MiB | 560 MiB |
| SwiftShader | 27.4 MiB | 39.4 MiB | 127.6 MiB | 445 MiB | 698 MiB |

Five UI edits alone raise the used JS heap from 27 MiB to 127 MiB because each
commit rebuilds a snapshot of the 32-clip document and the old one stays
reachable during the render; RSS includes the WebAssembly reservation, the
renderer, the GPU or SwiftShader process and the snapshot strings, so it is much
larger than either heap and is never a WASM usage number.

### WebAssembly in Chromium

The plain harness page loads the committed package directly, so these are the
same Rust numbers as the Node run but inside Chromium and without a Vite bundle:

| Cost | Median | p95 | Max |
| --- | --- | --- | --- |
| in-store frame sample | 1.9 ms | 2.3 ms | 2.6 ms |
| store edit | 9.6 ms | 10.4 ms | 11.5 ms |
| snapshot serialize | 13.3 ms | | |

| Point | Reserved capacity | Increment | Live document |
| --- | --- | --- | --- |
| before load | 1.19 MiB | | |
| after load | 7.00 MiB | 5.81 MiB | 3.11 MiB |
| after 32 edits | 73.88 MiB | 66.88 MiB | 3.11 MiB |

| History depth | Capacity after edits | History increment | Per state | Still held after full undo |
| --- | --- | --- | --- | --- |
| 8 | 21.38 MiB | 14.38 MiB | 1.80 MiB | 14.38 MiB |
| 64 | 143.75 MiB | 136.75 MiB | 2.14 MiB | 136.75 MiB |

The 32 edits reserve 66.88 MiB of history while the live document stays 3.11
MiB. Undoing all of them releases nothing: every undone state moves to the redo
stack and keeps its clone, so the reservation is unchanged until the redo stack is
cleared by a new edit. The reserved capacity is 47 times the live document at
depth 64 and matches the Node run byte for byte (143.75 MiB), which is the
strongest evidence that the memory cost is the store's clone history and not the
runtime.

## Mesh load: CPU deformation against GPU rendering

Measured 2026-12-17 on the same host with the same Playwright 1.66 and Chrome
for Testing 160.0.8195.19, hardware ANGLE Metal, two full sweeps at 1-minute load
averages 3.17 and 3.34. Each load changes only mesh count and grid density; the
skeleton, clips and key counts stay the default fixture. `CPU sample` is the
in-process Rust sample from `run.mjs --scenario sample`, the same call the editor
makes per frame. `Paced interval` is a 180-frame `requestAnimationFrame` window
with tracing off. `Renderer main` and `GPU process` are task-level trace durations
from a second, traced window divided by its frame count.

| Load | Meshes | Rest vertices | CPU sample | Paced interval | p95 | Frames over 25 ms | Renderer main | GPU process |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lean | 2 | 96 | 0.41 ms | 16.7 ms | 16.9-18.5 ms | 0 of 179 | 4.3 / 3.8 ms | 0.7 ms |
| default | 12 | 1152 | 2.4-2.7 ms | 16.6-16.7 ms | 17.0 ms | 0 of 179 | 5.7 / 5.4 ms | 0.7 ms |
| wide | 48 | 4608 | 8.9-9.5 ms | 16.5 ms | 24.7-25.1 ms | 5-9 of 179 | 14.9 / 11.9 ms | 0.9-1.3 ms |
| dense | 12 | 9216 | 17.6-18.0 ms | 13.5-16.6 ms | 28.2-33.8 ms | 52-72 of 179 | 13.5 / 12.9 ms | 0.9-1.0 ms |
| max | 48 | 36864 | 73.6-75.4 ms | 104.9-110.4 ms | 213.7-319.6 ms | 149-159 of 179 | 102.4 / 111.7 ms | 2.7-3.1 ms |

CPU deformation is linear in rest vertices at about 2.0-2.3 us per vertex per
frame (75 ms for 36864 vertices, 17.6 ms for 9216, 2.5 ms for 1152). Sampling
alone, before JavaScript drawing, React or layout, already costs more than the
16.7 ms budget at 9216 vertices, and 4608 vertices uses 9.5 ms of it. Renderer
main-thread time tracks that cost: the `FunctionCall` slice is 2.6 ms at 96
vertices and 98.4 ms at 36864, so the majority of a heavy frame is the Rust
sampler rather than drawing code. GPU-process task time, which covers command
buffer translation and raster work, stays between 0.7 and 3.1 ms per frame on
the hardware path.

The software rasterizer for the same fixture bounds rasterization cost, but only
as an upper bound because SwiftShader rasterizes on the CPU inside the GPU
process:

| Load | Mode | Paced interval | p95 | Frames over 25 ms | Renderer main | GPU process |
| --- | --- | --- | --- | --- | --- | --- |
| default | ANGLE Metal | 16.6-16.7 ms | 17.0 ms | 0 of 179 | 5.4-5.7 ms | 0.7 ms |
| default | SwiftShader | 16.4 ms | 19.9 ms | 0 of 179 | 9.9 ms | 4.4 ms |
| max | ANGLE Metal | 104.9-110.4 ms | 213.7-319.6 ms | 149-159 of 179 | 102.4-111.7 ms | 2.7-3.1 ms |
| max | SwiftShader | 136.9 ms | 216.5 ms | 178 of 179 | 132.2 ms | 34.7 ms |

Frame pacing and GPU time are kept apart deliberately. Pacing is presented
cadence at the compositor's 60 Hz vsync, so any per-frame cost below roughly
14 ms is invisible in it: every load up to 4608 vertices sits at 16.5-16.7 ms
with a different long-frame count. The trace attribution is what separates the
loads. Hardware GPU execution time could not be measured: the stage context
advertises `EXT_disjoint_timer_query_webgl2` on ANGLE Metal but no query ever
resolved, in the app or in an isolated 64-draw probe, and SwiftShader does not
advertise it at all. The sweep therefore reports GPU-process task time and
counts resolved timer queries instead of reporting a GPU duration it does not
have.

### Frame consistency

The comparison is only valid if a heavier load leaves earlier frames unchanged.
`animator/bench/tests/mesh-consistency.test.mjs` samples five fixed clip times
through the committed WebAssembly store at 96 and 288 rest vertices and asserts
an identical skeleton pose, identical base-rig drawables, identical deformed
vertices for the mesh both loads share, identical output when one frame is
sampled twice, and a drawable count that follows the mesh count. The documented
reference poses stay valid as well: `node --test reference/projects.test.mjs`
passes all 20 checks.

### Recommendation on GPU skinning

Keep CPU skinning as the default. It is exact, deterministic and already compared
against text metrics, and below about 5000 deforming rest vertices per frame it
costs a small part of the budget (2.5 ms at 1152 vertices, 9.5 ms at 4608).
Above that the sampler becomes the frame: 17.6 ms at 9216 vertices and 75 ms at
36864, which matches the traced renderer time on those loads. A GPU skinning
path would only pay for itself there, and its payoff is capped by the measured
renderer script slice, while it would add per-frame buffer uploads, lose the
straightforward text-metric comparison this benchmark and the reference suite
rely on, and make CPU-side silhouette bounds stale. This evidence does not
justify a renderer migration; if the heavy-load case becomes real, the cheaper
options to evaluate first are caching rest-pose transform blocks, splitting
deformation across frames, or moving only the vertex loop to a worker, all of
which keep the sampler's output identical.

## Limits and gaps

- No pass/fail thresholds. Timings move with machine load, so the script records
  the load average and CPU instead of asserting a limit. Memory is stable enough
  to compare across runs byte for byte.
- Only headless Chromium is measured. The Metal run is hardware ANGLE inside
  headless Chrome, not a headed desktop browser with its compositor and window
  server, so presented intervals under 16.7 ms and compositor stalls are out of
  scope. Measured frame intervals are honest for headless CI-style rendering.
- Frame intervals are wall-clock `requestAnimationFrame` spacing, which is the
  presented cadence; the mesh-load sweep adds a DevTools trace for the split
  into renderer-main and GPU-process work, but it is a second playback window
  because tracing itself perturbs the code being measured, and a trace adds
  overhead to the very task durations it reports.
- One project shape. The generator scales nodes, clips, mesh tracks, geometry and
  key counts but not rig topology, IK constraints, expressions or timeline
  length. Add a `--params` override when a different shape matters.
- No hardware GPU execution time. `EXT_disjoint_timer_query_webgl2` is
  advertised on the ANGLE Metal path but never resolved a query here, and
  SwiftShader does not offer it, so GPU cost is reported as GPU-process task
  time: command translation and raster work on the CPU side of the boundary.
  Treat it as a lower bound for what the GPU does, never as GPU milliseconds.
- The mesh-load sweep covers five loads and two hardware sweeps on a shared
  host at load 3.2-3.3. The `dense` row reported a 13.5 ms median interval in
  one sweep, below the 16.7 ms vsync cadence, so short-window pacing on this
  host cannot be read to better than a few milliseconds. The CPU sampling
  column moved within about 8% between sweeps.
- The software comparison runs only two loads and one of its renderer probes
  returned no canvas, so its row is a raster bound rather than a full matched
  set.
