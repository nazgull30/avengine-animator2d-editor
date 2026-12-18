# Release readiness audit

Independent audit of integrated `main` at commit `da2133f` (`da2133f22a5e8bbad704d3bc0a2f6414e84a8e15`,
2026-12-18 Asia/Krasnoyarsk), merged into this audit branch. Every result below was re-run in
this worktree from tracked sources with local dependencies only; nothing was fetched from a
network registry. Results first captured at `0abfb02` are retained where the merge did not
touch the code they cover.

Scope: the Rust workspace, the editor production build, the Node launcher, the MCP
server suites and a targeted Chromium smoke pass over reference pixels, the agent
workflow, the example menu and video export. This branch changes documentation only and
adds the three updated browser tests merged from `main`; no production code and no
`AGENTS.md` edits.

## Delivered capabilities and limitations by phase

The phases below are this audit's grouping of the delivered surface, not a tracked plan.

| Phase | Delivered | Limitations |
| --- | --- | --- |
| Foundation: schema, document, runtime, WASM, CLI | Original RON/JSON document format with versioned schema, validation, atomic revisioned edits with bounded undo/redo, pose sampling with constraints and modifier stacks, batch CLI and one shared WebAssembly store | No Spine exchange: no Spine JSON, atlas or binary importer. Skew and tint black are absent from the schema |
| Authoring editor | Rig setup, skins, slots, layers and masks, keys and curves, poses, IK and two-bone switching, editing locks, mesh vertices/influences/deformation, motion variants, motion library, autosave and recovery, in-app Help | Loose RON/JSON files keep image references only and need rebinding; recovery drafts live in one browser profile |
| Export and reference verification | GIF, animated WebP, MP4/WebM video with transparency, PNG sequence ZIP, sprite sheet, project folders and package ZIP; committed text pose metrics plus stage/PNG/WebM pixel metrics | Available video encoders vary by browser; `mesh` reference documents carry no texture bytes, so textured meshes are covered by `fabric` |
| Automation surfaces | Standalone MCP server with 14 tools, bridge mode with 20 tools, targeted `animator_select`/`animator_patch`, reach, checkpoint, variants, live view, asset and motion-library transfer, stage capture, launcher `call.mjs` | The GitHub Pages build has no MCP bridge; bridge-only tools need a connected local editor |
| Packaging and onboarding | One-command launcher, portable ZIP packer, static Pages build, ten example packs (the original Orbit, Fabric and Ribbon, plus the licensed Vine, Tank, Stretchyman, Spineboy, Raptor, Owl and Mix and Match with their `license.txt` beside `animator.ron`), Help content | The portable folder needs Node 22.12 and no Rust, but still runs only locally; both archives carry the bundled example rigs, their art and the notices, and ship one `examples/<pack>/license.txt` for every licensed pack |
| Verification and benchmarks | 1206 Rust tests, 135 launcher tests, 201 MCP tests, 33 reference fixture tests, 13 benchmark unit checks, reference pixel regression, large-project benchmark | Browser suites are not part of an npm script and need Playwright with an external `NODE_PATH`/`CHROMIUM_PATH`; the benchmark is measurement, not a threshold |

## Resolved blockers

No open release blocker remains. The three tracked Chromium acceptance tests that failed
at the previous audit commit `0abfb02` carried stale expectations, not product defects.
Commit `da2133f` on `main` updates those expectations to the shipped surface, and this
branch merges that commit. All three were re-run here from the tracked tests, on the
production build, with no patched copies:

- `animator/editor/tests/bridge.mjs` expects all 20 bridge tools; exit 0 with 22 assertions.
- `animator/editor/tests/aiflow.mjs` uses the same 20-name list; exit 0 end to end
  (authenticated bridge on the production editor, two authored clips, previews, analysis,
  RON export, two undos and a rejected stale edit).
- `animator/editor/tests/example-picker.mjs` expects `Fabric`, `Orbit` and `Ribbon` and the
  last-item focus; exit 0 over all three packs.

One tracked document claim was stale and is corrected on this branch: `animator/README.md`
described "the nineteen `tools/list` definitions" while `animator/mcp/tools.json` holds 20
(14 standalone, 20 bridged).

## Follow-ups, not blockers

- Run the remaining editor browser suites. This audit re-ran three of the six browser
  suites it originally covered on the production build after the merge; the others listed
  in the editor guide were not run here.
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

- Open one of the ten example packs, pose and key the rig, and export GIF, WebP, video,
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
| Rust workspace (isolated) | `CARGO_TARGET_DIR=$PWD/runs/target CARGO_INCREMENTAL=0 CARGO_PROFILE_TEST_DEBUG=0 cargo test --locked --manifest-path animator/Cargo.toml` | exit 0: 1206 passed, 0 failed, 0 ignored |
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
| Agent workflow | from `animator/editor`: `NODE_PATH=../../runs/node_modules CHROMIUM_PATH=<chrome-headless-shell> node tests/aiflow.mjs ../../runs/aiflow-rerun` | exit 0: 14 assertions including the 20-tool `tools/list`, two authored clips, previews, analysis, RON export, two undos and a rejected stale edit |
| Example menu | from `animator/editor`: `NODE_PATH=../../runs/node_modules CHROMIUM_PATH=<chrome-headless-shell> node tests/example-picker.mjs ../../runs/example-picker-rerun dist packs` | exit 0: `Fabric`, `Orbit` and `Ribbon` listed and opened, last-item focus verified |
| Bridge tools | from `animator/editor`: `NODE_PATH=../../runs/node_modules CHROMIUM_PATH=<chrome-headless-shell> node tests/bridge.mjs ../../runs/bridge-rerun` | exit 0: 22 assertions; 20-tool `tools/list`, authenticated browser peer, clean disconnect and no console errors |
| Packaging and archives | `node --test scripts/portable.test.mjs scripts/pack-web.test.mjs scripts/release-sums.test.mjs scripts/verify-web.test.mjs scripts/example-licenses.test.mjs`, then `node scripts/pack-editor.mjs` and `node scripts/pack-web.mjs` into `runs/release-verified` | exit 0: 33 passed, 1 skipped; both v0.1.0 ZIPs rebuilt from clean HEAD, seven `examples/<pack>/license.txt` byte-identical in each archive, manifests and `SHA256SUMS` verified |
| Extracted archives | `node tests/example-picker.mjs <captures> <extracted bundle> packs` on both extracts, `node scripts/verify-web.mjs <extracted web folder> <captures>` | exit 0: all ten packs open from **Examples** in both archives; Orbit and Tank play under the nested `/releases/v0.1.0/` prefix |

Skipped or not run, stated plainly: the differential parity suite (2 skipped for want of
an oracle build) and the editor browser suites outside the ones re-run above. The browser
evidence is targeted, not full coverage: it covers the agent workflow,
the bridge transport, the example menu, reference pixels, export profiles and WebM export,
and it does not exercise every editor workflow. Results quoted from committed documents
rather than re-measured here: the large-project benchmark tables, the reference snapshot
tolerances, and the sample-isolation figures.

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
