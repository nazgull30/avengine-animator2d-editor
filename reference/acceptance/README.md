# Independent acceptance checks

Two independent checks hand one authoring brief to a fresh client and then to a
fresh pair of eyes. Neither imports a production module it is checking, neither
edits the document format, and neither runs the launcher, the bridge or another
agent:

| Check | Runs on | Answers |
| --- | --- | --- |
| [MCP acceptance](../../animator/mcp/tests/acceptance-brief.mjs) | the real standalone stdio server, the committed `crates/wasm/pkg` module and the native preview sidecar | does a concrete brief survive authoring, diagnostics, repair, locking, undo, save and reopen, and what does it cost? |
| [Human UI polish](../../animator/editor/tests/acceptance-ui-polish.mjs) | the built editor bundle in Chromium, opened from the folder picker | does the saved file present, name itself, play its keys and keep its chrome, with no MCP or bridge connection? |

The first check writes the saved projects and the storyboard sheets the second
one opens and the visual review reads. Nothing in either check is committed
evidence: both write under `runs/acceptance/`, which stays out of the repository.

## Run the pair

The MCP check needs no build when the committed WebAssembly package is present.
The native sheet needs the preview sidecar, and the browser check needs a bundle
and a Chromium. Build them once from the repository root:

```sh
CARGO_BUILD_JOBS=2 CARGO_TARGET_DIR="$PWD/runs/target" \
  cargo build --offline --manifest-path consumers/native-preview/Cargo.toml
npm --prefix animator/editor ci
npm --prefix animator/editor run build
```

The stage needs the opt-in Rust GPU package beside the bundle. Without it the
editor reports the localized missing-package sentence, and the browser check
records that as its documented gap rather than a pixel result:

```sh
CARGO_BUILD_JOBS=2 CARGO_TARGET_DIR="$PWD/runs/animator/target" \
  AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" \
  animator/crates/wasm-render/build.sh
npm --prefix animator/editor run build
```

Then run both, the second with Playwright and Chromium available outside the
editor package:

```sh
node --test animator/mcp/tests/acceptance-brief.mjs

cd animator/editor
NODE_PATH="<playwright-modules>" CHROMIUM_PATH="<chromium>" \
  node tests/acceptance-ui-polish.mjs
```

The MCP check accepts `AVENGINE_ANIMATOR_ACCEPTANCE_ROOT` and the browser check
takes `[project-dir] [evidence-dir] [dist-dir]`, so a reviewer can point them at
another saved file or another bundle. The browser check must run headed: a
headless Chromium reports a lost GPU device before the first frame on this
machine, which would be indistinguishable from a renderer defect.

## What the MCP check does

Four cold server processes, no warm reuse between them, so every scene measures
its own start:

1. **brief** — `animator_motion` lists the templates the rig supports, previews
   the brief without writing, applies it, `animator_generate` adds a walk loop,
   `animator_analyze` reads the aggregated report and `animator_project` saves;
2. **reopen** — a new process opens the saved file, checks the recorded SHA-256
   and byte count, inspects the clips and renders two native storyboards;
3. **repair** — the flawed motion-quality fixture reports one measured foot
   slide, one bounded scoped repair removes it, a bone lock refuses the same
   repair without writing or advancing the revision, and two undos restore the
   repaired and then the authored document exactly;
4. **repair reopen** — a new process opens the saved repair and reports no foot
   slide.

Every request is measured on its own: cold start, first call, warm call times,
tool calls, text bytes and image bytes. Provider tokens are recorded only when a
provider is directly observable, which it is not in a tool-only run, so the
receipt records `null` with its reason instead of estimating a number.

## Measured on the recorded run

Recorded on `f88deb8` with the humanoid reference rig, so the numbers are a
baseline rather than a threshold. The receipt below the run repeats them.

| Scene | cold start ms | first call ms | warm calls | warm median ms | warm max ms | tool calls | text bytes | image bytes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| brief | 69.0 | 12.2 | 6 | 9.4 | 50.1 | 7 | 10 924 | 0 |
| reopen | 60.7 | 22.0 | 3 | 153.2 | 594.9 | 4 | 39 099 | 10 581 |
| repair | 59.5 | 14.0 | 13 | 0.7 | 86.0 | 14 | 52 827 | 0 |
| repair reopen | 63.4 | 16.2 | 2 | 4.1 | 7.1 | 3 | 2 899 | 0 |
| **total** | | | 24 | | | **28** | **105 749** | **10 581** |

Two saves came back atomic: `brief/animator.ron` at 118 758 bytes with the
briefed `wave_brief` and the generated `walk_brief`, and `repair/animator.ron` at
44 481 bytes with the repaired `sliding_plant`. Both reopened with the same
length and SHA-256 a later process recorded.

The two 1024×296 sheets are the hand-off for the visual review:
`sheets/walk-brief-sheet.png` (5 940 B) plans the loop seam, and
`sheets/wave-brief-sheet.png` (4 641 B) samples the one-shot gesture. Each has a
frame map beside it with the planned frames, times, cells and the painted labels
read back out of the pixels.

## What the browser check does

The check proves the human path is independent of the automation path: the page
is served from the built bundle by a static preview server, every request that
leaves the page's own origin is refused and counted, and the browser opens the
saved folder through the OS picker. It then asserts the document name, that both
authored clips are offered, that no alert, missing asset or dirty marker is
shown, that the ruler, the clip list, the viewport and the footer stay visible
after a clip switch and a seek, and that the stage draws a different pose at two
frames of each clip. It fails on a page error, a console error, an external
request, a bridge or MCP socket, or a renderer failure other than the documented
missing package.

The recorded run mounted three canvases, rendered four distinct stage captures
(9 034–9 783 B) and opened no socket. Its receipt is `runs/acceptance/ui/polish.md`
beside the six captures.

## Gaps this pair keeps

- **Provider tokens.** The MCP check drives tools only. No model, judge or paid
  API is started, so billed tokens are `null` rather than derived from bytes.
- **One backend.** The build step above emits the WebGPU host. The WebGL2
  fallback package (`animator/crates/wasm-render/build-webgl.sh`) is not part of
  this run, so the browser check covers one host, not the fallback path.
- **Rig-only sheets.** The humanoid reference rig carries no artwork, so the
  sheets show silhouettes and joints. A textured project would add the artwork
  read that only the browser stage can answer anyway.
- **Timing is a baseline, not a gate.** The ceilings in the MCP check (20 s cold,
  30 s per warm call, 60 tool calls, 400 kB of each byte kind) are wide enough to
  catch a regression and too wide to claim a performance budget.
- **Final rerun.** These numbers are the pre-handoff baseline. The run is meant
  to be repeated after the bridge retirement and the package verification, from
  a clean checkout, before the acceptance is considered closed.
