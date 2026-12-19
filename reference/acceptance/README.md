# Independent acceptance checks

Two independent checks hand one authoring brief to a fresh client and then to a
fresh pair of eyes. Neither imports a production module it is checking, neither
edits the document format, and neither runs the launcher, the bridge or another
agent:

| Check | Runs on | Answers |
| --- | --- | --- |
| [MCP acceptance](../../animator/mcp/tests/acceptance-brief.mjs) | the real standalone stdio server, the committed `crates/wasm/pkg` module and the native preview sidecar | does a concrete brief survive authoring, diagnostics, repair, locking, undo, save and reopen, and what does it cost? |
| [Human UI polish](../../animator/editor/tests/acceptance-ui-polish.mjs) | the built editor bundle in Chromium, opened from the folder picker | can a person open the saved file, edit a key, undo and redo it, save and reopen the result on both Rust hosts, with no MCP or bridge connection? |

The first check writes the saved projects and the storyboard sheets the second
one opens and the visual review reads. Nothing in either check is committed
evidence: both write under `runs/acceptance/`, which stays out of the repository.

## Run the pair

The MCP check needs no build when the committed WebAssembly package is present.
The native sheet needs the preview sidecar, and the browser check needs a bundle,
Chromium and both Rust GPU packages. Build them once from the repository root:

```sh
CARGO_BUILD_JOBS=2 CARGO_TARGET_DIR="$PWD/runs/target" \
  cargo build --offline --manifest-path consumers/native-preview/Cargo.toml
npm --prefix animator/editor ci
CARGO_BUILD_JOBS=2 CARGO_TARGET_DIR="$PWD/runs/animator/target" \
  AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" \
  animator/crates/wasm-render/build.sh
CARGO_BUILD_JOBS=2 CARGO_TARGET_DIR="$PWD/runs/animator/target" \
  AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" \
  animator/crates/wasm-render/build-webgl.sh "$PWD/animator/crates/wasm-render/pkg-webgl"
npm --prefix animator/editor run build
```

The bundle carries `webgpu/` and `webgl2/` beside the page; the browser check
uses both. Without the packages the stage reports the localized missing-package
sentence, and the browser check records that as its documented gap rather than a
pixel result.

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
   the brief without writing, applies it, `animator_generate` composes the
   planted walk loop, `animator_analyze` reads the aggregated report and
   `animator_project` saves;
2. **reopen** — a new process opens the saved file, checks the recorded SHA-256
   and byte count, reads the walk back frame by frame through `animator_sample`,
   inspects the clips and renders two native storyboards;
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

The walk sheet is planned from six explicit times — the loop start, the passing
quarter, frame 13, the opposite stance, the opposite passing quarter and the
seam — instead of four `representative` frames, which clustered on frames 11–13
and never showed a contact or the seam.

## Measured on the recorded run

Recorded on the acceptance worktree with the humanoid reference rig, so the
numbers are a baseline rather than a threshold. The receipt below the run
repeats them.

| Scene | cold start ms | first call ms | warm calls | warm median ms | warm max ms | tool calls | text bytes | image bytes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| brief | 92.2 | 18.3 | 6 | 11.0 | 44.5 | 7 | 11 448 | 0 |
| reopen | 65.1 | 24.1 | 21 | 1.0 | 368.3 | 22 | 315 738 | 12 374 |
| repair | 61.7 | 15.0 | 13 | 0.8 | 36.3 | 14 | 52 827 | 0 |
| repair reopen | 65.4 | 17.0 | 2 | 4.4 | 7.2 | 3 | 2 899 | 0 |
| **total** | | | 42 | | | **46** | **382 912** | **12 374** |

Two saves came back atomic: `brief/animator.ron` at 122 141 bytes with the
briefed `wave_brief` and the generated `walk_brief`, and `repair/animator.ron` at
44 481 bytes with the repaired `sliding_plant`. Both reopened with the same
length and SHA-256 a later process recorded.

The two sheets are the hand-off for the visual review:
`sheets/walk-brief-sheet.png` (6 cells, 7 733 B) spans the whole cycle, and
`sheets/wave-brief-sheet.png` (4 cells, 4 641 B) samples the one-shot gesture.
Each has a frame map beside it with the planned frames, times, cells and the
painted labels read back out of the pixels.

## What the walk reading found

The brief now asks for alternating legs (`leg_phase_offset_cycles: 0.5`), which
is also what makes the phase-shifted arms swing against each other. The walk is
read back on a two-frame grid with a one-frame refinement around each foot's
lowest sample; every number comes from `animator_sample` on the saved clip.

| Reading | Measured | Expected |
| --- | --- | --- |
| opposing arm frames | 13 of 13 | every frame |
| arm swing rad (left / right) | 0.3 / 0.3 | 0.3 |
| foot lift units (left / right) | 3.72 / 3.72 | 1.5 |
| planted drift units in the locomotion frame | 0 / 0 | under 0.5 |
| footfall separation s | 0.25 | 0.5 |
| seam position gap units | 0 | under 0.5 |

Two production readings differ from the request and are reported rather than
asserted away. The generator was not edited:

- **Lift.** The humanoid reference rig's legs are fully extended at rest, so the
  composed planted gait's default stride is at the two-link reach limit. The
  reach clamp carries the ankle about 2.5× above the requested 1.5-unit lift.
- **Contact timing.** The same clamp shortens and distorts where the lowest
  sampled foot frame sits: the two footfalls are about a quarter cycle apart,
  not the half cycle the 0.5 leg phase requests. The receipt calls this a
  reading, not a verdict on the authored phase.

Related finding from the cross-rig review, checked here: opposite legs are a
request parameter with no helpful default. An ordinary request that omits
`leg_phase_offset_cycles` (or passes `0.0`) generates both legs and both arms in
phase — a symmetric hop rather than a walk. The acceptance brief sets the offset
explicitly and says why, and the production-side follow-up is a sensible default
or a refusal, not a silent non-walk.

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

The same page then edits a real key: it selects `upper_arm_l` in the walk clip,
moves the first rotation key one frame later with the lane's `Shift+→` command,
checks the footer's dirty state and revision, and undoes and redoes with
`Ctrl+Z` and `Ctrl+Shift+Z`. It exports the edited project through the editor's
own Export Package ZIP path, reopens it through Open Package and reads the key
lane back, so the moved time has to survive the save; the package lands beside
the receipt as `edited-project.zip`.

A second browser context shadows `navigator.gpu` so the WebGL2 fallback
presents. The check asserts the status names `webgl2`, a stage mounts, two walk
frames draw different pixels, and the page logs no error. The recorded run
mounted three canvases on each host and rendered six stage captures
(9 280–10 224 B) whose hashes agree between the WebGPU and WebGL2 hosts, which
is what one Rust renderer behind two browser hosts should do. Its receipt is
`runs/acceptance/ui/polish.md` beside the captures and the package.

## Gaps this pair keeps

- **Provider tokens.** The MCP check drives tools only. No model, judge or paid
  API is started, so billed tokens are `null` rather than derived from bytes.
- **Rig-only sheets.** The humanoid reference rig carries no artwork, so the
  sheets show silhouettes and joints. A textured project would add the artwork
  read that only the browser stage can answer anyway.
- **Timing is a baseline, not a gate.** The ceilings in the MCP check (20 s cold,
  30 s per warm call, 60 tool calls, 400 kB of each byte kind) are wide enough to
  catch a regression and too wide to claim a performance budget. The walk reading
  sits close to the text ceiling because each sampler reply carries the filtered
  store.
- **Final rerun.** These numbers are the hand-off baseline. The run should be
  repeated from a clean checkout before the acceptance is considered closed.
