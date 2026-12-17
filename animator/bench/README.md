# Large-project benchmark

Reproducible cost numbers for representative large animator projects: document
open and validation, per-frame pose sampling, edit latency, serialization, and
the memory held by duplicated `MeshGeometryBinding` snapshots across clips and
by the undo/redo history.

Everything runs in Node against the committed WebAssembly package
(`animator/crates/wasm/pkg`), which is the same Rust document store, sampler and
history the editor uses. No browser, launcher, port or Rust toolchain is needed,
and nothing is written outside `runs/` when you redirect the output.

## Run

```sh
node animator/bench/run.mjs            # table plus raw JSON
node animator/bench/run.mjs --json     # JSON only
node animator/bench/run.mjs --scenario edit --json
npm run bench:animator-project
```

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

Memory is read from the module export itself
(`exports.memory.buffer.byteLength` after `initSync`), so it is the real heap the
Rust store allocates from, not an estimate. The retainer is the document clone
that `DocumentStore::commit` pushes onto the undo stack
(`animator/crates/document/src/lib.rs`), so one history state costs one full
document including every clip's geometry snapshot.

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

## Limits and gaps

- No pass/fail thresholds. Timings move with machine load, so the script records
  the load average and CPU instead of asserting a limit. Memory is stable enough
  to compare across runs byte for byte.
- Rendering is not measured. Stage frame times with PixiJS on a real GPU need
  the editor build, Playwright and Chromium, none of which are installed in this
  environment; the `sample` scenario covers the Rust half of a frame. Use the
  browser suites in `animator/editor/README.md` on a host with Chromium when you
  need page-presented frame intervals.
- One project shape. The generator scales nodes, clips, mesh tracks, geometry and
  key counts but not rig topology, IK constraints, expressions or timeline
  length. Add a `--params` override when a different shape matters.
