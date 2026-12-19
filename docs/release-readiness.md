# Release readiness audit

> Historical audit. It predates the editor bridge retirement, so its bridge and
> CLI coverage describes removed surfaces. Current checks and the standalone-only
> limits are in `docs/bridge-retirement-audit.md`.

## Closure after the bridge retirement

The surfaces this audit exercised are retired. Confirmed removals:

- Editor connection UI, browser MCP adapters, the stage-screenshot adapter and
  the bridge schema files.
- MCP bridge transport, its protocol/validators, bridge mode, secret handling
  and the simulated peer harness.
- Launcher bridge child, `POST /__animator/session`, the private IPC socket and
  the `call.mjs`/`export.mjs` CLI.
- Bridge-only tools `animator_preview`, `animator_export_video`,
  `animator_view`, `animator_library` and `animator_screenshot`.
- Bridge-only editor suites: `connect`, `aiflow`, `managed`,
  `connected-edit`, `connected-media`, `capture-bridge`, `assets-live`,
  `media-live`, `scope-bridge`, `mcp-session-parity`, the `*-bridge` motion,
  mesh, lock, checkpoint, storyboard and video suites, and `video-gif`'s CLI
  half.

Actually unsupported after retirement, not merely untested:

- Live editor view control and playback, zoom or pan over MCP.
- Diagnostic overlays (bones, motion path, speed, silhouette, balance) and the
  editor stage camera in a preview.
- Stage screenshots and any PNG or video bytes written to a caller path.
- In-tab video export over MCP, and portable ZIP or ghost-reference transfers.
- The browser motion catalogue, its IndexedDB data and browser checkpoint
  snapshots; no migration path exists.
- WebP to mesh conversion (PNG alpha only) and two concurrent writers on one
  project folder.

Current replacements for the stale command table below: the launcher suites are
`node --test animator/launcher/start.test.mjs animator/launcher/server.test.mjs`
(53 pass), the portable suite is `node --test scripts/portable.test.mjs`
(17 pass, 2 skip), the focused MCP retirement set is the protocol, targets,
scope, standalone project/asset/library/compare/storyboard suites (284 pass,
3 skip), and the editor bundle is `npm --prefix animator/editor run build`.
`docs/bridge-retirement-audit.md` carries the full handoff.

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


## Version 1.1.0 preparation

The release branch sets the shared version to `1.1.0` in `package.json`,
`animator/editor/package.json` and its lockfile, `animator/Cargo.toml` (so
`animator/Cargo.lock` follows) and the MCP server's `SERVER_VERSION`. The
editor header reads the root manifest at build time, so the displayed version
follows the same number. The version bump is the only Rust-side change, and it
changes the committed JSON adapter: a crate's version is part of its build
identity, so `animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm` was
regenerated through `animator/crates/wasm/build.sh` from an empty target
directory. Rebuilding the same tree reproduces byte-identical output, and
building the same source with `1.0.1` reproduces the previous committed hash.
The English `CHANGELOG.md` section for 1.1.0 covers everything since `v1.0.1`,
and the release body draft lives in `runs/`, which stays untracked.

Checks run on this release tree after merging `main` at `3c7b0c3`, with
`CARGO_BUILD_JOBS=2` and `CARGO_PROFILE_TEST_DEBUG=0`:

| Check | Command | Result |
| --- | --- | --- |
| Rust workspace | `CARGO_TARGET_DIR=$PWD/runs/animator/target cargo test --locked --manifest-path animator/Cargo.toml` | exit 0: 1441 passed, 0 failed, 0 ignored across 179 test binaries |
| Launcher | `npm run test:launcher` | exit 0: 53 passed, 0 failed |
| MCP protocol files | `node --test animator/mcp/tests/*.test.mjs` | exit 0: 103 passed, 0 failed |
| Reference fixtures | `node --test reference/projects.test.mjs` | exit 0: 38 passed, 0 failed |
| Packaging suites | `node --test scripts/portable.test.mjs scripts/pack-web.test.mjs scripts/release-sums.test.mjs scripts/verify-web.test.mjs` | exit 0: 31 passed, 2 skipped |
| Example licences | `node --test scripts/example-licenses.test.mjs` | exit 0: 8 passed, 0 failed |
| Clean standalone brief | `node --test animator/mcp/tests/acceptance-brief.mjs` | exit 0: 5 passed, 0 failed; authoring, diagnostics, repair, locking, undo, save and reopen stay inside the measured cost ceilings |
| Extracted portable release gate | `ANIMATOR_RELEASE_VERIFY=1 node --test animator/mcp/tests/standalone-portable-end-to-end.mjs` | exit 0: 6 passed, 0 failed; packs this checkout, extracts below a path with spaces and renders through the documented native helper |
| WebGPU stage acceptance | from `animator/editor`: `node tests/webgpu-stage.mjs ../../runs/webgpu-stage` | exit 0: canvas 760x397, 2545 colours, 18.2% non-uniform, 100% opaque, fallback copy, lost-surface recovery and the unrecoverable sentence |
| WebGL2 stage acceptance | from `animator/editor`: `node tests/webgl2-stage.mjs ../../runs/webgl2-stage` | exit 0: backend webgl2, canvas 760x395, 2458 colours, playback 0.000->0.083 s, resize, restore to generation 2 and an exported unsaved edit |
| Both packages in one browser | from `animator/editor`: `node tests/browser-renderer-compatibility.mjs ../../runs/browser-compatibility` | exit 0: default WebGPU start, remembered WebGL2, temporary fallback, device recovery, rapid remounts and the project-switch restore |
| English and Russian Help | from `animator/editor`: `node tests/help-language.mjs ../../runs/help-language` and `node tests/help.mjs ../../runs/help` | exit 0: 31 chapters with 31 translations, both editions searched and highlighted, persistence, blocked storage, F1 and Escape |
| Help and README figures | from `animator/editor`: `node tests/help-screenshots.mjs ../../runs/help-screenshots dist` | exit 0: all nine figures and `orbit-wave.gif` still match the production build on Chromium 160.0.8195.19 by dimension, control geometry and decoded pixels; nothing needed rewriting |

Browser checks ran on Chromium 160.0.8195.19 from this machine's Playwright
cache, served under a nested `/releases/v0.1.0/` path from the Pages build.

Gates still open when this section was written: the two archives and the
shared `SHA256SUMS` are built from the committed checkpoint but not published,
and the release body must still name the checks that were not run: the editor
browser suites outside the Help, stage, compatibility and acceptance checks
above (for example `example-picker.mjs`, `reference-pixels.mjs` and the export
suites), WebKit (no local build), the differential MCP parity suite (no
`ANIMATOR_MCP_ORACLE`) and native mobile rendering. No Android Vulkan path is
verified.

## Version 1.0.0 preparation

The release branch sets the shared version to `1.0.0` in `package.json`,
`animator/editor/package.json` and its lockfile, `animator/Cargo.toml` (so
`animator/Cargo.lock` follows) and the MCP server's `SERVER_VERSION`; the editor
header reads the root manifest at build time, so the displayed version follows
the same number. The English `CHANGELOG.md` section for 1.0.0 covers
everything since the `v0.1.0` tag, and the release body draft lives in
`runs/`, which stays untracked.

Checks run on this release tree after merging `main` at `29b4090`:

| Check | Command | Result |
| --- | --- | --- |
| Rust workspace (isolated) | `CARGO_TARGET_DIR=$PWD/runs/target CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0 CARGO_PROFILE_TEST_DEBUG=0 cargo test --locked --manifest-path animator/Cargo.toml` | exit 0: 1413 passed, 0 failed, 0 ignored across 174 test binaries |
| Launcher | `npm run test:launcher` | exit 0: 136 passed, 0 failed |
| MCP protocol files | `node --test animator/mcp/tests/*.test.mjs` | exit 0: 105 passed, 0 failed |
| MCP transport suites | `node --test animator/mcp/tests/protocol.test.mjs animator/mcp/tests/standalone.mjs animator/mcp/tests/standalone-checkpoint.mjs animator/mcp/tests/standalone-variants.mjs animator/mcp/tests/standalone-reach.mjs` | exit 0: the bridge peer suite is retired; these four and reach stay green |
| Reference fixtures | `node --test reference/projects.test.mjs` | exit 0: 38 passed, 0 failed |
| Packaging suites | `node --test scripts/portable.test.mjs scripts/pack-web.test.mjs scripts/release-sums.test.mjs scripts/verify-web.test.mjs scripts/example-licenses.test.mjs` | exit 0: 37 passed, 1 skipped |
| English and Russian Help | from `animator/editor`: `node tests/help-language.mjs ../../runs/help-language` and `node tests/help.mjs ../../runs/help` | exit 0: 31 chapters with 31 translations, both editions searched and highlighted, language persisted, blocked storage tolerated, F1 and Escape handled |
| Help and README figures | from `animator/editor`: `node tests/help-screenshots.mjs ../../runs/help-screenshots dist --write` | exit 0: nine figures regenerated from the production build on Chromium 160.0.8195.19 and re-verified by dimension, control geometry and decoded pixels |
| WebGPU package in the built editor | served the built bundle locally and recorded every package request, then `node tests/webgpu-stage.mjs ../../runs/webgpu-stage` from `animator/editor` | exit 0: `index.html`, `webgpu/manifest.json`, `webgl2/manifest.json`, both glue modules and the wasm module answer 200 with no failed request; the stage presents `WebGPU stage · Bgra8Unorm`, canvas 760x397, 2545 colours, 18.2% non-uniform, 100% opaque, and recovers a lost surface |
| WebGL2 fallback | from `animator/editor`: `node tests/webgl2-fallback.mjs ../../runs/webgl2-fallback` and `node tests/webgl2-stage.mjs ../../runs/webgl2-stage` | exit 0: the built fallback package selects after a refused WebGPU adapter, restores a lost context to generation 2 with the pre-loss frame, and the real editor presents 760x395, 2485 colours, playback 0.000->0.083 s, resize and an exported unsaved edit |

Remaining gates before the tag is cut: both archives are not built or
validated here, nothing is packaged, tagged or published, and the release body
must still state the checks that were not run: the editor browser suites
outside the Help, stage and fallback checks above (`example-picker.mjs`, `reference-pixels.mjs`, the export suites), WebKit (no
local build), the differential MCP parity suite (no
`ANIMATOR_MCP_ORACLE`) and native mobile rendering. No Android Vulkan path is
verified: the committed mobile evidence covers the `wgpu` GLES path on one
armv7 device and the host adapter baseline only.

## Delivered capabilities and limitations by phase

The phases below are this audit's grouping of the delivered surface, not a tracked plan.

| Phase | Delivered | Limitations |
| --- | --- | --- |
| Foundation: schema, document, runtime, WASM, CLI | Original RON/JSON document format with versioned schema, validation, atomic revisioned edits with bounded undo/redo, pose sampling with constraints and modifier stacks, batch CLI and one shared WebAssembly store | No Spine exchange: no Spine JSON, atlas or binary importer |
| Authoring editor | Rig setup, skins, slots, layers and masks, keys and curves, poses, IK and two-bone switching, editing locks, mesh vertices/influences/deformation, motion variants, motion library, autosave and recovery, in-app Help | Loose RON/JSON files keep image references only and need rebinding; recovery drafts live in one browser profile |
| Export and reference verification | GIF, animated WebP, MP4/WebM video with transparency, PNG sequence ZIP, sprite sheet, project folders and package ZIP; committed text pose metrics plus stage/PNG/WebM pixel metrics | Available video encoders vary by browser; `mesh` reference documents carry no texture bytes, so textured meshes are covered by `fabric` |
| Automation surfaces (historical) | Standalone MCP server with 14 tools and bridge mode with 20 tools, targeted `animator_select`/`animator_patch`, reach, checkpoint, variants, live view, asset and motion-library transfers, stage capture and the launcher `call.mjs`. The bridge half is retired; the current server advertises 21 standalone tools | The GitHub Pages build has no MCP server; retired bridge capabilities are listed in the closure above. |
| Packaging and onboarding | One-command launcher, portable ZIP packer, static Pages build, ten example packs (the original Orbit, Fabric and Ribbon, plus the licensed Vine, Tank, Stretchyman, Spineboy, Raptor, Owl and Mix and Match with their `license.txt` beside `animator.ron`), Help content | The portable folder needs Node 22.12 and no Rust, but still runs only locally; both archives carry the bundled example rigs, their art and the notices, and ship one `examples/<pack>/license.txt` for every licensed pack |
| Verification and benchmarks | 1206 Rust tests, 135 launcher tests, 201 MCP tests, 33 reference fixture tests, 13 benchmark unit checks, reference pixel regression, large-project benchmark | Browser suites are not part of an npm script and need Playwright with an external `NODE_PATH`/`CHROMIUM_PATH`; the benchmark is measurement, not a threshold |

## Resolved blockers

No open release blocker remains. The three tracked Chromium acceptance tests that failed
at the previous audit commit `0abfb02` carried stale expectations, not product defects.
Commit `da2133f` on `main` updates those expectations to the shipped surface, and this
branch merges that commit. All three were re-run here from the tracked tests, on the
production build, with no patched copies:

- The historical `tests/bridge.mjs` and `tests/aiflow.mjs` checks measured the
  20-tool bridge surface and are retired with it. The editor now proves its own
  UI paths directly, and the standalone tool surface is checked by the MCP
  protocol and standalone suites.
  (Historical detail: authenticated bridge on the production editor, two
  authored clips, previews, analysis, RON export, two undos and a rejected stale edit.)
- `animator/editor/tests/example-picker.mjs` expects `Fabric`, `Orbit` and `Ribbon` and the
  last-item focus; exit 0 over all three packs.

One tracked document claim was stale and is corrected on this branch: `animator/README.md`
described "the nineteen `tools/list` definitions" while `animator/mcp/tools.json`
holds 20 in that historical snapshot (14 standalone, 20 bridged). The current
file holds the 21 standalone definitions.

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
- Documented functional gaps: no Spine importer, `mesh` reference
  documents without texture bytes, `joint_limits` compared against the absolute local
  rotation rather than rest deviation, and pixel metrics that do not cover timing, audio
  or codec metadata.

## Supported workflows

- Open one of the ten example packs, pose and key the rig, and export GIF, WebP, video,
  PNG sequence or sprite sheet.
- Author a rig from scratch, bind artwork in slots, save a project folder or package ZIP,
  and reopen either without a Rust toolchain.
- Drive a document through the standalone stdio server, with project roots for
  files, assets and motion snapshots and the native sidecar for previews.
- Build the static Pages site, or pack an offline portable folder and start it with Node
  alone.

## Verification commands and actual results

Run from the repository root unless a step changes directory.

| Check | Command | Result |
| --- | --- | --- |
| Rust workspace (isolated) | `CARGO_TARGET_DIR=$PWD/runs/target CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0 CARGO_PROFILE_TEST_DEBUG=0 cargo test --locked --manifest-path animator/Cargo.toml` | exit 0: 1289 passed, 0 failed, 0 ignored across 157 test binaries |
| Editor dependencies and build | `npm --prefix animator/editor ci` then `npm --prefix animator/editor run build` | `ci` exit 0; build exit 0 (`tsc --noEmit` plus Vite, 7.5 s cold and 3.8 s warm, one chunk-size warning above 500 kB) |
| Launcher | `npm run test:launcher` | exit 0: 136 passed, 0 failed, 0 skipped |
| MCP documented suites | `node --test animator/mcp/tests/protocol.test.mjs animator/mcp/tests/protocol-tools.mjs animator/mcp/tests/targets-tools.test.mjs animator/mcp/tests/targets-select-mesh.test.mjs animator/mcp/tests/standalone-reach.mjs animator/mcp/tests/scope.test.mjs animator/mcp/tests/standalone-project.mjs animator/mcp/tests/standalone-compare.mjs animator/mcp/tests/standalone-storyboard.mjs animator/mcp/tests/standalone-motion-library.mjs animator/mcp/tests/standalone.mjs animator/mcp/tests/standalone-assets.mjs` | exit 0: 284 passed, 3 skipped |
| MCP protocol files | `node --test animator/mcp/tests/*.test.mjs` | exit 0: 104 passed, 0 failed, 0 skipped (the protocol-file set, overlapping the row above) |
| MCP differential parity | `node --test animator/mcp/tests/standalone.parity.mjs` | skipped (no `ANIMATOR_MCP_ORACLE`): 2 skipped, 0 failed |
| Reference fixtures | `node --test reference/projects.test.mjs` | exit 0: 33 passed, 0 failed |
| Benchmark unit checks | `npm run test:animator-bench` | exit 0: 23 passed, 0 failed |
| Independent host crates | `cargo test --offline --manifest-path consumers/native-preview/Cargo.toml` and `consumers/native-frame-parity/Cargo.toml` | exit 0: preview 6 passed (Metal sidecar), frame parity 14 passed (device-free rules) |
| Native preview through MCP | `AVENGINE_ANIMATOR_NATIVE_PREVIEW=runs/target/debug/avengine-animator-native-preview AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT=examples node --test animator/mcp/tests/standalone-native-preview.mjs` | exit 0: 9 passed, 0 failed |
| Reference pixels | from `animator/editor`: `NODE_PATH=../../runs/node_modules CHROMIUM_PATH=<chrome-headless-shell> node tests/reference-pixels.mjs ../../runs/reference-pixels` | exit 0: `gate`, `chain` and `fabric`; 33 frames inside tolerance, neighbouring frames rejected, 9 PNG/WebM pairs agree |
| WebM export | from `animator/editor`: `node tests/video-webm.mjs ../../runs/video-webm dist` | exit 0: compact 360×360/48 frames, standard 512×512/60, high 720×720/120, three repeats 144 frames/6 s, transparent 48 frames with `alphaMode=1` and decoded clear/opaque counts 87275/38145 |
| Export profiles | from `animator/editor`: `node tests/export-profiles.mjs ../../runs/export-profiles` | exit 0: validation, sprite-sheet profile reload and WebP profile verified |
| Agent workflow (retired) | the former `tests/aiflow.mjs` bridge flow is removed; the standalone stdio suites cover agent workflows | n/a |
| Example menu | from `animator/editor`: `NODE_PATH=../../runs/node_modules CHROMIUM_PATH=<chrome-headless-shell> node tests/example-picker.mjs ../../runs/example-picker-rerun dist packs` | exit 0: `Fabric`, `Orbit` and `Ribbon` listed and opened, last-item focus verified |
| Bridge tools (retired) | the former `tests/bridge.mjs` flow is removed with the transport; `protocol.test.mjs` and `protocol-tools.mjs` cover the 21-tool standalone surface | n/a |
| Packaging and archives | `node --test scripts/portable.test.mjs scripts/pack-web.test.mjs scripts/release-sums.test.mjs scripts/verify-web.test.mjs scripts/example-licenses.test.mjs`, then `node scripts/pack-editor.mjs` and `node scripts/pack-web.mjs` into `runs/release` | exit 0: 37 passed, 1 skipped; both v0.1.0 ZIPs rebuilt from this checkout (portable 12,313,776 B sha256 `d089dcbe…`, web 10,787,827 B sha256 `aa3f80e5…`), seven `examples/<pack>/license.txt` byte-identical in each archive |
| Extracted archives | `node tests/example-picker.mjs <captures> <extracted bundle> packs` on both extracts, `node scripts/verify-web.mjs <extracted web folder> <captures>` | exit 0: all ten packs open from **Examples** in both archives; Orbit and Tank play under the nested `/releases/v0.1.0/` prefix |
| Renderer packages | `CARGO_TARGET_DIR=$PWD/runs/target AVENGINE_BUILD_SLOTS=$PWD/runs/build-slots animator/crates/wasm-render/build.sh`, `build-webgl.sh`, then `animator/crates/wasm/build.sh $PWD/runs/wasm-json` | exit 0: WebGPU module 2,548,363 B sha256 `5d0d9722…`, WebGL2 6,416,845 B sha256 `77ac4b0c…`, JSON adapter identical to the committed `crates/wasm/pkg` (sha256 `695b2bb3…`), so the remapped builds reproduce across machines |
| Renderer packaging gate | `node scripts/pack-web.mjs …` with `crates/wasm-render/pkg-webgl` moved away, and `node --test scripts/pack-web.test.mjs scripts/portable.test.mjs` | exit 0: both packers share `scripts/gpu-packages.mjs` and refuse a bundle whose `webgpu/` or `webgl2/` package is absent, incomplete, inconsistent with its emitted manifest, different from the prebuilt directory, or carrying an extra file; 9 web packer tests and 5 portable renderer cases pass |
| Browser renderer matrix | from `animator/editor`: `NODE_PATH=<playwright> CHROMIUM_PATH=<chromium> node tests/browser-renderer-compatibility.mjs ../../runs/browser-compatibility` | exit 0 on Chromium 141: WebGPU `metal-3` adapter (2545 colours, frames p50 16.7 ms p95 18.1 ms), WebGL2 via ANGLE over Metal (2545 colours, p50 16.7 ms p95 18 ms), stalled adapter, neither backend with retry, lost and restored device, six project switches per backend (+0.3/+0.4 MiB heap), no uncaught page error |
| Stage chrome and production pixels | from `animator/editor`: `node tests/rust-stage-grid.mjs ../../runs/rust-stage-grid` and `node tests/webgpu-stage.mjs` | exit 0: backdrop, grid phase and axes follow pan, zoom and device scaling on both backends; the shipped WebGPU canvas presents 760×397, 2545 colours, 18.2% non-uniform and 100% opaque, with the fallback copy present on WebGL2 |
| Renderer unit suites | from `animator/editor`: `node --test tests/renderer-choice.mjs tests/mesh-stage.mjs tests/video-render.mjs tests/preview-pose-plan.mjs` | exit 0: 15 passed, 0 failed |
| Extracted portable folder | `unzip -q runs/release/avengine-animator-portable-v0.1.0.zip` then `node start.mjs --no-build --no-open --port 4317` | exit 0: 227 files, 12,313,776 B, sha256 `d089dcbe…`; the launcher serves `index.html`, both four-file renderer packages (`webgpu/manifest.json` and the 6,416,845 B `webgl2` module included), and those modules are byte-identical to `crates/wasm-render/pkg` and `pkg-webgl` |

Skipped or not run, stated plainly: the differential parity suite (2 skipped for want of
an oracle build), WebKit (the local Playwright cache holds no WebKit build, so
only Chromium 141 was measured), and the editor browser suites outside the ones
re-run above. The browser evidence is targeted, not full coverage: it covers the
renderer matrix, production stage pixels and chrome on both backends, the
published web bundle under a nested prefix, the standalone agent transport, the
example menu, reference pixels, export profiles and WebM export, and it does not
exercise every editor workflow. Results quoted from committed documents rather
than re-measured here: the large-project benchmark tables, the reference
snapshot tolerances, and the sample-isolation figures.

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
