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
node animator/bench/browser-metrics.mjs --renderers webgpu,webgl2 --frames 60 --modes gpu
node animator/bench/browser-metrics.mjs --renderers webgpu --fixture examples/orbit/animator.ron --frames 20 --modes gpu
```

The app half defaults to whatever the studio chooses by itself, which is the
Rust stage, and reports the backend that actually presented (`webgpu` or
`webgl2`). `--renderers webgpu` asks for the Rust WebGPU stage; `--renderers
webgl2` asks for the same Rust renderer on a page without `navigator.gpu`, so its
WebGL2 fallback presents. Either explicit run needs the matching package built
into `animator/editor/dist` (`webgpu/` and `webgl2/`). A page that presents no
Rust stage reports `backend: null` with `backend_source: no-rust-stage`, so a
failed stage stays visible instead of being named after a renderer this branch
removed; `--renderers pixi` is rejected as an unknown renderer.

The frame-cost split needs no browser or build output; it runs the committed
WebAssembly package directly:

```sh
node animator/bench/sample-isolation.mjs             # frame-cost split, Node
node animator/bench/sample-isolation.mjs --json --frames 120
```

The matched skinning comparison needs the same Playwright install and hardware
Chromium, and writes nothing:

```sh
node animator/bench/skinning-match.mjs
node animator/bench/skinning-match.mjs --vertices 9216 --frames 40 --json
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

`npm run test:animator-bench` checks the generator and the frame controls: that
the project opens in the real store, that every clip repeats the same geometry
binding, that the default workload stays deterministic and bounded, and that a
heavier mesh load leaves the skeleton pose, the base-rig drawables and the
shared mesh's deformed vertices byte-identical. `npm run test:animator-bench`
also runs `animator/bench/tests/stage-report.test.mjs`, which checks the backend
mapping, the stage receipts, the placeholder batch count and the explicit
unavailable GPU timing without a browser. No timing is asserted.

## What is measured

| Scenario | Numbers |
| --- | --- |
| `open` | `animator_open` wall time over 5 fresh stores, snapshot size, RON and JSON export time and size, exact WebAssembly linear memory after open |
| `sample` | 120 timeline frames across one 2 s clip: `animator_sample` latency through the MCP surface and `Animator.sample_json` latency plus the caller's `JSON.parse` on the in-process path the editor uses |
| `edit` | 32 mesh deformation key edits, 32 transform key edits, 32 undo and 32 redo operations, snapshot cost after the edits |
| `scaling` | the same open measurement at 1, 8 and 32 clips, to price per-clip geometry duplication |
| `history` | edits at history depths 1, 8, 16, 32 and 64, with exact WebAssembly heap growth per retained history state |
| `browser-metrics.mjs` app | open to first stage paint, presented `requestAnimationFrame` intervals over three playback runs, rotation edit to store commit and to painted frames, JS heap used and reserved, RSS of the whole Chromium process tree, the backend that presented (`webgpu` or `webgl2`, or `null` when no Rust stage published one), its adapter and the stage's paint receipts; GPU execution time is reported as unavailable, never as zero |
| `browser-metrics.mjs` wasm | in-Chromium load time, frame sampling, store edits, snapshot serialization, exact reserved capacity before and after load and edits, capacity and per-state cost at history depths 8 and 64, memory still held after undoing every state |
| `browser-metrics.mjs --mesh-loads` | one row per representative mesh load: Rust sampling cost from `run.mjs`, presented intervals without tracing, then the same playback under a DevTools trace split into renderer-main and GPU-process task time per frame, the presenting backend and its paint count, and GPU execution time stated as unavailable because the probe asks for no context and no timestamp query |
| `skinning-match.mjs` | the same two-bone skinning workload on a CPU reference loop and a WebGL2 transform-feedback pass: microseconds per vertex from a two-size fit, fixed submission and readback cost, timer-query availability, and a vertex-by-vertex difference between the GPU buffer and the CPU reference |
| `sample-isolation.mjs` | the same frame grid in Node: `sample_json` and `JSON.parse` separately, `mesh_json`, deformation-track, pose-track and weighted-blending controls, envelope composition (deformed positions against UVs, triangles and the duplicated slot geometry), `diagnose` as a pose-plus-skinning upper bound, and the document serializer's byte rate |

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

Frame sampling is the CPU half of a frame only, and it is not just skinning: pose
evaluation, modifiers, mesh deformation, Rust serialization of the sample envelope
and the `JSON.parse` the caller then performs. The in-process path (what
`Session.sample` in `animator/editor/src/session/session.ts` calls) is about 3.5x cheaper than the
MCP tool path, whose extra envelope and argument parsing dominate. At 2.49 ms
median this rig samples about 400 frames per second on one thread, and the
browser adds stage drawing on the GPU to that. The split between serialization
and skinning is measured in [What one sampled frame contains](#what-one-sampled-frame-contains).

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

## Mesh load: CPU sampling against GPU rendering

Measured 2026-12-17 on the same host with the same Playwright 1.66 and Chrome
for Testing 160.0.8195.19, hardware ANGLE Metal, two full sweeps at 1-minute load
averages 3.17 and 3.34. Each load changes only mesh count and grid density; the
skeleton, clips and key counts stay the default fixture. `CPU sample` is the
in-process Rust sample from `run.mjs --scenario sample`, which times
`sample_json` **and** the `JSON.parse` of the returned envelope, so it is a
frame's transport plus compute, not skinning alone;
`sample-isolation.mjs` splits that number below. `Paced interval` is a
180-frame `requestAnimationFrame` window with tracing off. `Renderer main` and
`GPU process` are task-level trace durations from a second, traced window
divided by its frame count.

| Load | Meshes | Rest vertices | CPU sample | Paced interval | p95 | Frames over 25 ms | Renderer main | GPU process |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lean | 2 | 96 | 0.41 ms | 16.7 ms | 16.9-18.5 ms | 0 of 179 | 4.3 / 3.8 ms | 0.7 ms |
| default | 12 | 1152 | 2.4-2.7 ms | 16.6-16.7 ms | 17.0 ms | 0 of 179 | 5.7 / 5.4 ms | 0.7 ms |
| wide | 48 | 4608 | 8.9-9.5 ms | 16.5 ms | 24.7-25.1 ms | 5-9 of 179 | 14.9 / 11.9 ms | 0.9-1.3 ms |
| dense | 12 | 9216 | 17.6-18.0 ms | 13.5-16.6 ms | 28.2-33.8 ms | 52-72 of 179 | 13.5 / 12.9 ms | 0.9-1.0 ms |
| max | 48 | 36864 | 73.6-75.4 ms | 104.9-110.4 ms | 213.7-319.6 ms | 149-159 of 179 | 102.4 / 111.7 ms | 2.7-3.1 ms |

The `CPU sample` column grows linearly at about 2.0-2.3 us per rest vertex, but
that slope is the price of the sampled envelope, not of deformation: at 9216
vertices `sample_json` takes 8.9 ms and parsing its result takes 8.6 ms, and
removing every deformation track changes the call by 0.06 ms. Renderer
main-thread time tracks the same cost because the editor runs both halves on
that thread: the `FunctionCall` slice is 2.6 ms at 96 vertices and 98.4 ms at
36864. GPU-process task time, which covers command buffer translation and raster
work, stays between 0.7 and 3.1 ms per frame on the hardware path; it is not GPU
execution time and it is not a GPU skinning benchmark.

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

### Stage backend and GPU timing in the Chromium probe

The app probe assumes no stage renderer. It reads the one the editor presents,
the Rust stage: the container's `data-renderer-backend`, the canvas backing store
and the status line, whose trailing segment names the adapter (for example
`WebGL2 stage · ANGLE (Apple, M3)`). No check calls `getContext` and none mutates
a canvas: asking a presented WebGPU canvas for a WebGL2 context would create a
second context, and beginning a timer query on the stage's own context would
mutate its state mid-playback.

The wait for the first paint now names the Rust container's canvas with a
published backend. A page that never presents one fails the probe rather than
being measured as a blank canvas, because the PixiJS stage this probe used to
fall back on no longer exists.

Frame timing is therefore the presented `requestAnimationFrame` cadence, plus
the stage's own paint counter bracketed around the same window, which separates
"the compositor offered a frame" from "the stage painted one". GPU execution time
stays an explicit `unavailable` with a reason: the Rust renderer exposes no
timestamp query, and the probe invents neither a context nor a duration. The
`renderer` object in the JSON became `stage`, with `backend`,
`backend_source`, `adapter_or_format` and `gpu_timing`; the timing and memory
numbers keep their earlier field names and meaning, so the recorded numbers stay
comparable with the tables above. A record with no published backend keeps
`backend: null` and `backend_source: no-rust-stage`; it is never filled in with
a renderer guess.

Both Rust backends are reproducible on the same command: `--renderers webgpu`
requests the WebGPU package and `--renderers webgl2` shadows `navigator.gpu`
before navigation, so the studio's own backend order reaches the WebGL2 package.
The `Renderer` setting is untouched: the probe never changes a stored renderer
choice, and `--renderers auto` adds no query parameter, so the default run
measures the studio's own backend order. The PixiJS renderer name is no longer
accepted at all, so an older command that still asks for it fails loudly instead
of reporting a stage that does not exist.

The generated large fixture now presents on both Rust backends. Its mesh
attachments name three artwork assets no host uploads, which used to trap the
WASM host; the stage draws them as placeholder silhouettes and the report keeps
that state in `stage.missing_textures`. A run therefore states `webgpu` or
`webgl2` with `backend_matches: true`, plus its paint, mesh and placeholder
counts. `--fixture <project file>` still points the app measurement at another
project, for example `examples/orbit/animator.ron`, and the edit step falls back
from the fixture's generated bone to the first tree node with a rotation field.
The probe reports what it observed either way; it never rewrites the editor state
to make a backend appear.

### What one sampled frame contains

`node animator/bench/sample-isolation.mjs` measures the same fixture on a
120-frame grid without a browser, so each scenario runs in one process and the
numbers are cheap to repeat. Measured 2026-12-17 at 1-minute load average 3.69,
medians of 120 frames:

| Load | Meshes | Rest vertices | `sample_json` | `JSON.parse` | Call + parse | Share of a 16.7 ms frame |
| --- | --- | --- | --- | --- | --- | --- |
| grid-96 | 12 | 1152 | 1.22 ms | 1.23 ms | 2.45 ms | 15% |
| grid-384 | 12 | 4608 | 4.63 ms | 4.59 ms | 9.22 ms | 55% |
| grid-768 | 12 | 9216 | 8.89 ms | 8.57 ms | 17.46 ms | 105% |
| wide-96 | 48 | 4608 | 4.42 ms | 4.50 ms | 8.92 ms | 53% |
| wide-768 | 48 | 36864 | 35.97 ms | 38.73 ms | 74.70 ms | 448% |

The `CPU sample` column of the browser table is this last column plus the
editor's own work, which is why it matches: 9.5 ms against 9.22 ms at 4608,
17.6 ms against 17.46 ms at 9216, 75.4 ms against 74.70 ms at 36864. The
estimate the earlier revision gave for "CPU deformation" was therefore the
price of producing and parsing a frame envelope, and only a minority of it can
be deformation.

Matched controls remove one part at a time while keeping the envelope size within
3% of the full document, so their deltas are compute at constant payload:

| Load | Deformation tracks removed | Pose tracks removed | Weighted blending removed |
| --- | --- | --- | --- |
| grid-96 | 0.03 ms | 0.03 ms | 0.14 ms |
| grid-384 | 0.15 ms | -0.16 ms | 0.55 ms |
| grid-768 | 0.06 ms | -0.07 ms | 0.58 ms |
| wide-96 | 0.07 ms | 0.05 ms | 0.35 ms |
| wide-768 | -0.02 ms | -1.92 ms | 1.37 ms |

Negative entries are noise: removing work cannot cost time, and these controls
run in separate stores. The largest measurable compute effect is weighted
blending, and even at 36864 vertices it is 1.37 ms of a 36 ms call.

The envelope itself says where the time goes. At 9216 vertices one frame is 1.99
MiB: deformed positions are 0.23 MiB (11.5%), UVs 0.40 MiB, triangles 0.22 MiB,
the copy of the same mesh geometry carried inside each slot's `kind` is 0.97
MiB (49%), and the rest is slot metadata and nodes. The same shares hold at
36864 vertices (0.92 MiB of 7.87 MiB positions, 11.6%). Only that positions
slice changes per frame; the UVs, triangles and slot copies are invariant.

Serialization and skinning cannot be separated through this API: every store
call returns a JSON string, so there is no call that skins without serializing,
no call that isolates allocation or copying, and no way to tell base geometry
evaluation from envelope serialization by removing tracks. What the controls do
establish is a ceiling on the parts they remove: deformation tracks at most
0.15 ms, pose tracks within noise, and weighted blending at most 1.37 ms of the
call. The rest of the call — pose evaluation, base geometry evaluation,
skinning, allocation, copying and serialization — is reported here as one
combined cost and is not apportioned. An earlier revision of this note divided
it with a serialization floor derived from the document serializer's byte rate;
that floor is withdrawn because it assumed a rate for a payload the crate never
measured, so no per-part serialization or skinning figure follows from these
numbers.

Budget at 60 fps, 16.67 ms per frame. The pace column is the measured
`requestAnimationFrame` median for the matching load from the hardware sweep,
not a model:

| Load | Rest vertices | Call + parse | Median paced interval | Frames over 25 ms |
| --- | --- | --- | --- | --- |
| lean | 96 | 0.41-0.42 ms | 16.7 ms | 0 of 179 |
| default | 1152 | 2.45 ms | 16.6-16.7 ms | 0 of 179 |
| wide | 4608 | 8.92-9.22 ms | 16.5 ms | 5-9 of 179 |
| dense | 9216 | 17.46 ms | 13.5-16.6 ms | 52-72 of 179 |
| max | 36864 | 74.70 ms | 104.9-110.4 ms | 149-159 of 179 |

The transport alone crosses the 60 fps budget between 4608 and 9216 vertices,
which is why `dense` misses deadlines while `wide` is marginal. Vsync masks
everything below roughly 14 ms per frame, so pacing only separates the loads
above that point.

### CPU against GPU on a matched skinning workload

`node animator/bench/skinning-match.mjs` runs one small skinning problem through
both sides: two weighted bones over an affine transform, the same vertices, the
same weights and the same matrices, with the GPU pass in a WebGL2
transform-feedback vertex shader on ANGLE Metal and the CPU pass as a JavaScript
loop in the same page. The CPU loop is the reference: its output is compared
vertex by vertex with the buffer the GPU wrote.

Timing this driver honestly needed three measurement decisions, all of them
recorded because each was found by probing:

- timer queries are advertised on this driver and never resolve, so they are
  counted and not used;
- a completion fence returned immediately for 124 million vertices, so
  completion is forced with a readback of the transform-feedback buffer instead;
- repeated draws inside one transform feedback pass do not execute on this
  driver: a 512-iteration shader cost 10 ms for one draw and 12.6 ms for 256
  identical draws. Each measurement therefore draws one vertex set per pass, and
  the vertex set is repeated to two sizes so a two-point fit separates the
  per-vertex cost from the fixed cost of submission and readback.

Measured 2026-12-17 at 1-minute load average 3.18, 20 frames per point, medians
of those frames:

| Load | Vertex sets measured | CPU us/vertex | GPU us/vertex | CPU/GPU | Fixed cost per pass | Max vertex difference |
| --- | --- | --- | --- | --- | --- | --- |
| 1152 | 262656 / 1049472 | 0.00208 | 0.00102 | 2.05 | 0.43 ms | 7.6e-6 |
| 9216 | 267264 / 1050624 | 0.00209 | 0.00102 | 2.05 | 0.43 ms | 7.6e-6 |
| 36864 | 294912 / 1069056 | 0.00212 | 0.00090 | 2.35 | 0.53 ms | 7.6e-6 |

The GPU is about twice as fast per vertex as this CPU loop, so the whole
skinning difference at the fixture's largest load is about 40 us per frame. The fixed
cost per measured pass, 0.43-0.53 ms, is the readback synchronisation and
submission, not vertex work, and it is the floor this harness can resolve.

Limits of that experiment: the CPU side is a JavaScript loop, not the Rust
sampler, so it shows how much the math costs in the same language and hardware
class rather than what the editor pays; the vertices are repeated to reach a
measurable batch, so memory locality differs from a real mesh; buffers are
uploaded once, so a renderer's per-frame upload is excluded; one transform
feedback pass is not a renderer, which adds state, blending, textures and buffer
management; and headless ANGLE is not a headed browser. It is a bounded
comparison of the skinning math, not a GPU skinning benchmark for the editor.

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

Keep CPU skinning as the default. That is a decision about where the frame goes,
not a verdict on GPU acceleration: this benchmark does not apportion the sampler
and cannot measure GPU execution, so nothing here says a GPU skinning path would
be slow or fast. What the numbers do say is where the frame goes. At 9216
deforming vertices a frame is 17.46 ms, and the parts the controls can remove
(weighted blending, track sampling) account for under 1 ms of it, so the frame
is dominated by the combined pose, geometry, skinning and serialization cost,
plus 8.6 ms of `JSON.parse`. At 36864 vertices the frame is 74.70 ms with 38.7
ms of parse and the same combined cost on the other side. A GPU skinning path
would replace only the skinning part of that combined cost, unless it also
removed the per-frame envelope, which is 88% invariant geometry at every load.

A separate bounded experiment asks how much skinning math is even there (see
[CPU against GPU on a matched skinning workload](#cpu-against-gpu-on-a-matched-skinning-workload)):
the same two-bone skin costs about 2.1 ns per vertex in a CPU loop and about
1.0 ns per vertex on the GPU, so at 36864 vertices the entire skinning
difference between the two paths is roughly 40 us. That is two orders of
magnitude below the 74.70 ms frame, which is why a GPU skinning change cannot be
justified by this evidence. It is also why no vertex-count threshold is
published here: the transport crosses the whole 60 fps budget between 4608 and
9216 vertices, and a skinning threshold derived from an unmeasured split would
be a guess.

What would settle the question, and is still open, is a measurement of the Rust
sampler without its envelope, for example a store export that returns a sample
without serializing it, plus a renderer-shaped GPU skinning path timed with
resolved GPU timestamps rather than the matched microbenchmark. Neither exists
in this tree.

Cheaper options to evaluate before any renderer change keep the sampler's
output identical: caching rest-pose transform blocks, dropping the duplicated
mesh geometry in the slot envelope, not resending UVs and indices every frame,
or moving only the vertex loop to a worker.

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
- Skinning is not separable from serialization through the public store API.
  Every call returns a JSON string, so the split in this note comes from matched
  controls and the payload composition, the residual is reported as one combined
  cost, and no per-part serialization or skinning figure is claimed for the
  sampler. A store export that returns a sample without serializing it would
  settle the split.
- The matched skinning comparison measures a JavaScript CPU loop, not the Rust
  sampler, and it resolves no GPU execution time: the per-vertex GPU figure comes
  from readback-forced completion on a two-size fit, so it includes submission and
  the two-point fit only keeps the fixed cost out. Timer queries are advertised
  and never resolve, a completion fence returned immediately for 124 million
  vertices, and repeated draws inside one transform feedback pass do not execute
  on this driver; those three observations are why the method looks the way it
  does, and they are also why this is not a renderer benchmark.
- The isolation numbers are Node measurements on the committed WebAssembly
  package at load 3.69, 120 frames. The `-1.92 ms` pose-track entry at 36864
  vertices is noise from separate stores and is reported as it came out rather
  than clipped.
