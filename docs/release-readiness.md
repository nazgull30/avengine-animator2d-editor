# Release readiness audit

Independent audit of integrated `main` at commit `0abfb02` (`0abfb02f36a42b6389038ffc75d140eb984f4072`,
2026-12-18 Asia/Krasnoyarsk). Every result below was re-run in this worktree from tracked
sources with local dependencies only; nothing was fetched from a network registry.

Scope: the Rust workspace, the editor production build, the Node launcher, the MCP
server suites and a targeted Chromium smoke pass over reference pixels, the agent
workflow, the example menu and video export. The audit changed documentation only: no
production code and no `AGENTS.md` edits.

## Delivered capabilities and limitations by phase

The phases below are this audit's grouping of the delivered surface, not a tracked plan.

| Phase | Delivered | Limitations |
| --- | --- | --- |
| Foundation: schema, document, runtime, WASM, CLI | Original RON/JSON document format with versioned schema, validation, atomic revisioned edits with bounded undo/redo, pose sampling with constraints and modifier stacks, batch CLI and one shared WebAssembly store | No Spine exchange: no Spine JSON, atlas or binary importer. Skew and tint black are absent from the schema |
| Authoring editor | Rig setup, skins, slots, layers and masks, keys and curves, poses, IK and two-bone switching, editing locks, mesh vertices/influences/deformation, motion variants, motion library, autosave and recovery, in-app Help | Loose RON/JSON files keep image references only and need rebinding; recovery drafts live in one browser profile |
| Export and reference verification | GIF, animated WebP, MP4/WebM video with transparency, PNG sequence ZIP, sprite sheet, project folders and package ZIP; committed text pose metrics plus stage/PNG/WebM pixel metrics | Available video encoders vary by browser; `mesh` reference documents carry no texture bytes, so textured meshes are covered by `fabric` |
| Automation surfaces | Standalone MCP server with 14 tools, bridge mode with 20 tools, targeted `animator_select`/`animator_patch`, reach, checkpoint, variants, live view, asset and motion-library transfer, stage capture, launcher `call.mjs` | The GitHub Pages build has no MCP bridge; bridge-only tools need a connected local editor |
| Packaging and onboarding | One-command launcher, portable ZIP packer, static Pages build, three example packs (Orbit, Fabric, Ribbon), Help content | The portable folder needs Node 22.12 and no Rust, but still runs only locally |
| Verification and benchmarks | 1138 Rust tests, 135 launcher tests, 201 MCP tests, 33 reference fixture tests, 13 benchmark unit checks, reference pixel regression, large-project benchmark | Browser suites are not part of an npm script and need Playwright with an external `NODE_PATH`/`CHROMIUM_PATH`; the benchmark is measurement, not a threshold |

## Release blockers

Three tracked Chromium acceptance tests fail at this commit because their expectations
did not follow the shipped surface. Each failure is a stale expectation, not a product
defect: the product behavior behind it is verified in the same run.

1. `animator/editor/tests/bridge.mjs` — expects an embedded list of 19 bridge tools;
   `tools/list` advertises 20 (`animator_variants` is missing from the list).
2. `animator/editor/tests/aiflow.mjs` — the same 19-name list, so the agent workflow
   smoke stops before authoring.
3. `animator/editor/tests/example-picker.mjs` — expects exactly `["Orbit"]`, and that
   `End` focuses `Orbit`; the build ships `Fabric`, `Orbit` and `Ribbon`.

Proof that only the expectations are stale: with `animator_variants` added to the
expected list, `aiflow.mjs` passes end to end (authenticated bridge on the production
editor, two authored clips, previews, analysis, RON export, two undos and a rejected
stale edit). With the three packs and the last-item focus, `example-picker.mjs` passes.
`bridge.mjs` was not re-run patched; its assertion is identical to the failing one in
`aiflow.mjs`.

One tracked document claim was stale and is corrected in this commit: `animator/README.md`
described "the nineteen `tools/list` definitions" while `animator/mcp/tools.json` holds 20
(14 standalone, 20 bridged).

## Follow-ups, not blockers

- Run the remaining editor browser suites; this audit ran six of them.
- `animator/mcp/tests/standalone.parity.mjs` skips without an externally built
  `ANIMATOR_MCP_ORACLE`; no differential Rust/Node parity evidence was produced here.
- Playwright is not a declared dependency of any package. The smoke pass installed
  `playwright@1.66.0` offline into `runs/node_modules` from the local npm cache, matching
  the cached `chromium-1259` revision (`chrome-headless-shell` 160.0.8195.19). A clean
  machine needs the same browser install before the browser checks are reproducible.
- Documented functional gaps: no Spine importer, no skew or tint black, `mesh` reference
  documents without texture bytes, `joint_limits` compared against the absolute local
  rotation rather than rest deviation, and pixel metrics that do not cover timing, audio
  or codec metadata.

## Supported workflows

- Open one of the three example packs, pose and key the rig, and export GIF, WebP, video,
  PNG sequence or sprite sheet.
- Author a rig from scratch, bind artwork in slots, save a project folder or package ZIP,
  and reopen either without a Rust toolchain.
- Drive the open browser project over MCP bridge mode, or a document in its own session
  through the standalone server and `animator:call`.
- Build the static Pages site, or pack an offline portable folder and start it with Node
  alone.

## Verification commands and actual results

Run from the repository root unless a step changes directory.

| Check | Command | Result |
| --- | --- | --- |
| Rust workspace (isolated) | `CARGO_TARGET_DIR=$PWD/runs/target CARGO_INCREMENTAL=0 CARGO_PROFILE_TEST_DEBUG=0 cargo test --locked --manifest-path animator/Cargo.toml` | exit 0: 1138 passed, 0 failed, 0 ignored |
| Editor dependencies and build | `npm --prefix animator/editor ci` then `npm --prefix animator/editor run build` | `ci` exit 0; build exit 0 (`tsc --noEmit` plus Vite, 3.62 s, one chunk-size warning above 500 kB) |
| Launcher | `npm run test:launcher` | exit 0: 135 passed, 0 failed, 0 skipped |
| MCP documented suites | `node --test animator/mcp/tests/protocol.test.mjs animator/mcp/tests/standalone.mjs animator/mcp/tests/standalone-checkpoint.mjs animator/mcp/tests/standalone-variants.mjs animator/mcp/tests/bridge-simulated-peer.mjs animator/mcp/tests/targets.test.mjs animator/mcp/tests/targets-tools.test.mjs` | exit 0: 177 passed, 0 failed, 0 skipped |
| MCP protocol files | `node --test animator/mcp/tests/*.test.mjs` | exit 0: 104 passed, 0 failed, 0 skipped (80 overlap the row above, so 201 distinct MCP tests) |
| MCP differential parity | `node --test animator/mcp/tests/standalone.parity.mjs` | skipped (no `ANIMATOR_MCP_ORACLE`): 2 skipped, 0 failed |
| Reference fixtures | `node --test reference/projects.test.mjs` | exit 0: 33 passed, 0 failed |
| Benchmark unit checks | `npm run test:animator-bench` | exit 0: 13 passed, 0 failed |
| Reference pixels | from `animator/editor`: `NODE_PATH=../../runs/node_modules CHROMIUM_PATH=<chrome-headless-shell> node tests/reference-pixels.mjs ../../runs/reference-pixels` | exit 0: `gate`, `chain` and `fabric`; 33 frames inside tolerance, neighbouring frames rejected, 9 PNG/WebM pairs agree |
| WebM export | from `animator/editor`: `node tests/video-webm.mjs ../../runs/video-webm dist` | exit 0: compact 360×360/48 frames, standard 512×512/60, high 720×720/120, three repeats 144 frames/6 s, transparent 48 frames with `alphaMode=1` and decoded clear/opaque counts 87275/38145 |
| Export profiles | from `animator/editor`: `node tests/export-profiles.mjs ../../runs/export-profiles` | exit 0: validation, sprite-sheet profile reload and WebP profile verified |
| Agent workflow | from `animator/editor`: `node tests/aiflow.mjs ../../runs/aiflow` | exit 1: stale 19-tool list; the same run with `animator_variants` added passes |
| Example menu | from `animator/editor`: `node tests/example-picker.mjs ../../runs/example-picker dist packs` | exit 1: expected `["Orbit"]`, got `["Fabric","Orbit","Ribbon"]`; the same run with the three packs passes |
| Bridge tools | from `animator/editor`: `node tests/bridge.mjs ../../runs/bridge` | exit 1: the same 19-tool list |

Skipped or not run, stated plainly: the differential parity suite (2 skipped for want of
an oracle build), the remaining editor browser suites, and the portable packer. Results
quoted from committed documents rather than re-measured here: the large-project benchmark
tables, the reference snapshot tolerances, and the sample-isolation figures.

## Benchmark caveats

- The benchmark measures wall-clock work on one shared host; it is not a pass/fail gate.
  Committed numbers were taken at load 5.7-7.3 and the same command varied 137 ms to
  376 ms across loads, so treat them as upper bounds for a quiet machine of that class.
- The matched skinning comparison is a **synthetic JavaScript CPU loop against a WebGL2
  workload in headless Chromium**. It is not the Rust sampler and it is not the end-to-end
  editor: the JS side never calls the shared crate, and the GPU side resolves no hardware
  execution time, because timer queries are advertised and never resolve.
  `EXT_disjoint_timer_query_webgl2` yields no milliseconds here, so the GPU figure is
  GPU-process task time and a lower bound.
- Frame sampling through the public store always serializes a JSON envelope, so skinning
  and serialization are not separable; the reported split comes from matched controls.
- Only headless Chromium on one hardware ANGLE path is measured, with one project shape
  (scaled node, clip, mesh and key counts rather than new rig topology). No compositor,
  window-server or headed-browser behaviour is covered.

Reproduce any row above from this checkout; capture files and logs from this audit are
under `runs/`, which stays untracked.
