# Independent acceptance checks

Two independent checks hand one authoring brief to a fresh client and then to a
fresh pair of eyes. Neither imports a production module it is checking, neither
edits the document format, and neither runs the launcher, a browser bridge or
another agent. The bridge was retired before the run recorded below, so the pair
also answers that question: neither check may import a bridge module (none is
left in the tree), and both fail on any request beyond the page's own origin or
on any socket the page opens:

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
   planted walk loop with `phases` omitted, generates the same loop again with
   the documented default object spelled out, `animator_analyze` reads the
   aggregated report and `animator_project` saves;
2. **reopen** — a new process opens the saved file, checks the recorded SHA-256
   and byte count, reads both walks back frame by frame through
   `animator_sample`, compares the omitted phases against the explicit ones,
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

Recorded on the acceptance worktree with the humanoid reference rig after the
bridge retirement was merged, so the numbers are a baseline rather than a
threshold and the receipt below the run repeats them. The host was compiling in
other worktrees during this run, so the two start figures carry load noise: the
brief scene's cold start is the first sandboxed process start of the run and its
warm maximum is the first native storyboard, not a steady-state call. The
receipt's ceilings are 20 000 ms for a cold start, 20 000 ms for a first call,
30 000 ms for one warm call, 70 tool calls, 500 000 text bytes and 400 000 image
bytes, and every scene stays inside them.

| Scene | cold start ms | first call ms | warm calls | warm median ms | warm max ms | tool calls | text bytes | image bytes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| brief | 293.8 | 11.6 | 7 | 8.9 | 281.5 | 8 | 11 722 | 0 |
| reopen | 66.5 | 25.5 | 24 | 1.4 | 826.0 | 25 | 393 194 | 12 170 |
| repair | 65.2 | 14.5 | 13 | 0.9 | 90.9 | 14 | 52 827 | 0 |
| repair reopen | 61.0 | 16.8 | 2 | 4.2 | 7.1 | 3 | 2 899 | 0 |
| **total** | | | 46 | | | **50** | **460 642** | **12 170** |

Two saves came back atomic: `brief/animator.ron` at 180 141 bytes with the
briefed `wave_brief`, the default walk `walk_brief` and its explicit-phase twin
`walk_explicit`, and `repair/animator.ron` at 44 481 bytes with the repaired
`sliding_plant`. Both reopened with the same length and SHA-256 a later process
recorded.

The two sheets are the hand-off for the visual review:
`sheets/walk-brief-sheet.png` (6 cells, 7 529 B) spans the whole cycle, and
`sheets/wave-brief-sheet.png` (4 cells, 4 641 B) samples the one-shot gesture.
Each has a frame map beside it with the planned frames, times, cells and the
painted labels read back out of the pixels.

## What the walk reading found

The brief omits `phases` entirely, so the generator's documented defaults have
to author the walk, and the same request with `leg = 0.5`, `arm = 0.5` and
`torso = 0.25` spelled out is generated beside it as `walk_explicit`. Both are
read back on a two-frame grid with a one-frame refinement around each foot's
lowest sample; every number comes from `animator_sample` on the saved clips.

| Reading | Measured | Expected |
| --- | --- | --- |
| opposing arm frames | 13 of 13 | every frame |
| arm swing rad (left / right) | 0.3 / 0.3 | 0.3 |
| foot lift units (left / right) | 1.96 / 1.96 | 1.5 |
| planted drift units in the locomotion frame | 0.01 / 0.01 | under 0.5 |
| footfall separation s | 0.5 | 0.5 |
| seam position gap units | 0 | under 0.5 |
| omitted phases vs the explicit object | 16 of 16 node samples equal | every sample |

The two planted windows are read at a quarter of the measured lift above each
foot's lowest sample and unwrapped across the seam:

| Foot | Lowest frame | Lift units | Planted window s | Window samples | Ground speed units/s | Stride units |
| --- | --- | --- | --- | --- | --- | --- |
| left | 0 | 1.96 | 0.167 | 5 | 49.83 | 49.83 |
| right | 12 | 1.96 | 0.167 | 5 | 49.83 | 49.83 |

One production reading still differs from the request, and the contact shape is
worth a reviewer's eye. The generator was not edited:

- **Lift.** The humanoid reference rig's legs are fully extended at rest, so the
  composed planted gait's default stride sits at the two-link reach limit. The
  reach clamp carries the ankle to a 1.96-unit lift on this sampling grid, 31 %
  above the requested 1.5 and down from the 3.72 the same request measured
  before the planted-leg pivot fix.
- **Contact timing.** The footfalls now land half a cycle apart, at frames 0 and
  12, which is the 0.5 leg phase the request asks for, so the earlier
  quarter-cycle skew is gone. Each foot still holds the planted window for only
  0.167 s of the second - a sixth of the cycle, not the half a walk's stance
  would take - because the same reach clamp lifts the ankle as soon as the
  stance target leaves the foot's own reach. The receipt calls this a reading,
  not a verdict on the authored phase.
- **Swing arc.** A denser probe shows each foot's height peaking twice per
  cycle with a dip between the peaks, roughly a quarter of the lift above the
  floor. That double hump is the clamp raising the ankle at both ends of the
  swing; it is on the sheet for the visual review rather than in the receipt's
  verdict column.


The earlier cross-rig finding is resolved here: opposite legs and
counter-swinging arms are now the documented defaults, so the omitted request
alternates without a phase argument, and the explicit `0.0` offsets still
compose the in-phase hop. The independent coverage for both directions lives
in `animator/mcp/tests/standalone-walk-phase-defaults.mjs`, which this run
leaves untouched and which still passes.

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
frames draw different pixels, and the page logs no error, and then runs the
same edit, undo, redo, export and reopen on that page, writing
`edited-project-webgl2.zip`, so the human path is proved on both browser hosts
rather than only the renderer being compared between them. The recorded run
mounted three canvases on each host and rendered six stage captures whose
hashes agree between the hosts (`7238f07aff7f8116` and `d363fd0dbb819658`),
which is what one Rust renderer behind two browser hosts should do. Both pages
logged no error, requested nothing beyond their own origin and opened no
socket. Its receipt is `runs/acceptance/ui/polish.md` beside the captures and
the two packages.

## Gaps this pair keeps

- **Provider tokens.** The MCP check drives tools only. No model, judge or paid
  API is started, so billed tokens are `null` rather than derived from bytes.
  The text and image byte columns above are what the tools moved over stdio, not
  tokens: a provider reading would need a directly observable provider, and the
  receipt records the reason instead of converting the bytes.
- **Rig-only sheets.** The humanoid reference rig carries no artwork, so the
  sheets show silhouettes and joints. A textured project would add the artwork
  read that only the browser stage can answer anyway.
- **One host, one run, one rig.** Each scene is sampled once, so the numbers
  above describe this machine under the load named in the section above rather
  than a distribution. Compared with the run taken before the merge, every
  warm median moved by under a millisecond and every byte column came back
  identical, while the cold start and the two warm maxima did not.
- **The cross-rig check is green again.** `standalone-cross-rig.mjs` moved with
  the gait correction into this merge and passes all 12 of its checks here,
  including the tall-rig sheet digest and the `longlegs` fitted centre x, so the
  earlier red gap is closed rather than carried.
- **Bridge retirement.** `animator/mcp/tests/standalone-review-cost.mjs` reads
  the advertised tool list, which the retirement trimmed from 26 tools to 21, so
  its committed baseline was re-recorded with `REVIEW_COST_UPDATE=1`; the five
  workflow budgets came back unchanged and only the discovery count and the
  78 619-byte schema moved.
- **Final rerun.** These numbers are the hand-off baseline. The run should be
  repeated from a clean checkout before the acceptance is considered closed.

## Three-archetype authoring

The pair above answers one humanoid brief. A second, independent pair answers
the same operations on three shapes, so nothing human-specific is assumed:

| Check | Runs on | Answers |
| --- | --- | --- |
| [MCP rigs](../../animator/mcp/tests/acceptance-rigs.mjs) | fresh standalone stdio server processes over the committed `crates/wasm/pkg` module | does a biped, a nonhuman quadruped and a mechanical arm open with the authored hierarchy and rest pose, accept a real key and joint, refuse a locked bone and attachment, undo and redo as one step, save, reopen in a cold process and export RON and JSON? |
| [Browser rigs](../../animator/editor/tests/acceptance-rig-ui.mjs) | the built editor bundle in Chromium and WebKit, opened from the folder picker | does a person see the same hierarchy and lock set, a different rest and authored pose, move and undo a real key, export and reopen the package, and do the packed sheet region and the individual image draw the same pixels? |

Both halves read fixtures from
[`fixtures/authoring.py`](fixtures/authoring.py), which authors the three rigs
from plain numbers with its own affine math and writes them twice: once with
individual 8x8 PNG attachments and once with the same pixels as regions of one
packed 24x8 page. The MCP half writes `runs/acceptance/rigs/mcp.json` with the
readings it verified; the browser half reads that file and fails if the
hierarchy, the bone lock, the attachment lock or the clip set disagree with
what the page shows.

### Run the three-archetype pair

```sh
node --test animator/mcp/tests/acceptance-rigs.mjs
node animator/mcp/tests/acceptance-tokens.mjs --commit reference/acceptance/token-proxy.json
node reference/acceptance/compact-probe.mjs --commit reference/acceptance/compact-probe.json

cd animator/editor
NODE_PATH="<playwright-modules>" PLAYWRIGHT_BROWSERS_PATH="<browsers>" \
  CHROMIUM_PATH="<chromium>" node tests/acceptance-rig-ui.mjs
```

The token step reads the JSONL transcript the MCP run writes beside its receipt
and counts it with `tiktoken`'s `o200k_base` encoding. It reuses a Python that
already imports `tiktoken` through `AVENGINE_TIKTOKEN_PYTHON`; otherwise it
creates a throwaway virtual environment under the OS temp folder, caches the
encoding there and removes it when the count finishes. Only the vocabulary file
is downloaded and no measured payload leaves the machine.
The compact step replays the same transcript with bounded arguments and writes
the committed [`compact-probe.json`](compact-probe.json); its readings and what
they stop covering are in [Compact reading](#compact-reading) below.

The browser halves need the built bundle with both Rust GPU packages beside the
page (`webgpu/` and `webgl2/`), exactly as the polish check does. The MCP half
needs no build when the committed WebAssembly package is present. Each half
takes an optional directory argument for the fixtures, the evidence folder and
the bundle.

Nothing in either run is committed evidence: fixtures land under
`runs/acceptance/fixtures/`, the MCP receipt and saved projects under
`runs/acceptance/rigs/`, and the browser captures and packages under
`runs/acceptance/rigs/ui/`.

### Recorded on the run

All three archetypes passed every scene in both halves. The browser run mounted
the stage on Chromium through WebGPU and on WebKit through the WebGL2 fallback,
logged no page or console error, requested nothing beyond its own origin and
opened no socket. Each host moved one rotation key one frame later
(`Rotation key at 0s` to `Rotation key at 0.041666666666666664s`), undid and
redid it, and exported packages of the same byte size on both hosts (1965 B
biped, 1924 B nonhuman, 1804 B mechanical).

The packed-region check compared the stage capture of each project with its
`-packed` twin at the same clip and frame: the maximum channel delta was 0 and
no pixel differed on either host, so the packed region and the individual image
rendered identically rather than approximately.

### Token proxy

Neither half starts a model, judge or paid API, so no billed token count is
observable and both receipts keep `null` in their billing column. Instead both
halves count the text they actually serialized with a named tokenizer,
`tiktoken`'s `o200k_base` encoding, in a temporary environment; the numbers are
a reproducible proxy for text volume, not provider billing. Calls, wire bytes
and binary payloads stay in their own columns so nothing is folded together.

Methods: [`animator/mcp/tests/acceptance-tokens.mjs`](../../animator/mcp/tests/acceptance-tokens.mjs)
reads the exact JSON-RPC lines in the MCP run's `transcript/` and writes
`tokens.md`, `tokens.json` and the committed
[`token-proxy.json`](token-proxy.json);
[`tokenizer.mjs`](tokenizer.mjs) provisions the temporary environment;
[`acceptance-rig-ui.mjs`](../../animator/editor/tests/acceptance-rig-ui.mjs)
counts each page's same-origin request lines and the decoded text bodies the
static server sent it, with wasm, image and font bodies in the binary column.

| Archetype | Calls | Request bytes | Response bytes | Binary bytes | Request tokens | Response tokens | Total tokens |
| --- | --- | --- | --- | --- | --- | --- | --- |
| biped | 47 | 7 024 | 193 807 | 0 | 2 108 | 65 200 | 67 308 |
| nonhuman | 47 | 7 012 | 187 061 | 0 | 2 099 | 61 899 | 63 998 |
| mechanical | 47 | 7 027 | 144 510 | 0 | 2 100 | 47 231 | 49 331 |
| **total** | **141** | **21 063** | **525 378** | **0** | **6 307** | **174 330** | **180 637** |

| Host | Requests | Text bytes | Binary bytes | Request tokens | Response tokens |
| --- | --- | --- | --- | --- | --- |
| chromium | 27 | 1 789 537 | 10 778 702 | 582 | 1 846 713 |
| webkit | 24 | 1 841 674 | 14 647 842 | 546 | 1 898 646 |

The browser figures are dominated by the bundle the page loads, not by the
archetype files: the page opens each project from the OS folder picker, so the
project data never crosses HTTP. They are reported because they are what the
browser half actually serialized, not because they attribute authoring work.

### Compact reading

The exhaustive reading above is the reference, not the only reading an agent
needs. [`compact-probe.mjs`](compact-probe.mjs) replays every recorded tool call
through the real standalone server on private copies of the same fixtures and
counts three readings over the same 18 scenes with the same `o200k_base`
method: `full` (the transcript's own arguments), `summary` (`animator_inspect`
asks for `summary` instead of `snapshot`) and `compact` (the summary reading
plus `animator_sample` filtered to `nodes: [<moving bone>]` in the author scene
only). It asserts that the full replay reproduces the committed
[`token-proxy.json`](token-proxy.json) totals — 141 calls, 6 307 request and
174 330 response tokens — before it reports the other two, so the denominators
are verified against a reading the transcript already carries rather than
trusted from this probe.

| Reading | Calls | Request bytes | Response bytes | Request tokens | Response tokens | Total tokens |
| --- | --- | --- | --- | --- | --- | --- |
| full | 141 | 21 063 | 523 908 | 6 307 | 174 330 | 180 637 |
| summary | 141 | 21 024 | 314 365 | 6 307 | 104 396 | 110 703 |
| compact | 141 | 21 186 | 285 741 | 6 355 | 93 186 | 99 541 |

The compact response total is 81 144 tokens (46.6 %) below the full total, and
the total including request text falls by 81 096 tokens (44.9 %), from 180 637
to 99 541. The two figures differ because the compact request text grows by 48
tokens — `mode: "summary"` and `nodes: ["<bone>"]` serialize longer arguments
— so quoting only the response saving would overstate the whole exchange. The
response bytes are placeholder-stable UTF-8 lengths after the per-session path
and base64 image data are replaced, which is why they sit slightly under the
raw wire bytes in the table above. The committed
[`compact-probe.json`](compact-probe.json) carries the same readings per scene.

**What the compact reading stops verifying.** `summary` returns the revision,
name, schema version, default skin and counts plus the node, clip, skin and slot
id lists, but no parent edges, lock sets, slot defaults, clip keys, local or
world matrices, attachment geometry or textures. In this pair that leaves the
revision, count and id assertions and drops the hierarchy parents, both lock
sets, every slot default and every pose, rest-pose and world-matrix assertion.
A single-node `animator_sample` returns only that node's transforms and parent,
so it still proves the authored channel and its undo and redo, but not the
other nodes, the node count the acceptance comparison asserts, whole-rig rest
pose, sibling motion, cross-bone constraints, contact windows or attachment
world matrices.

**When each is enough.** Use the full reading when the question touches
parents, locks, defaults, keys, matrices, pivots, geometry or more than one
node — pose review, rest-pose comparison, constraint and contact checks and any
assertion about what a document *contains* beyond counts and ids. `summary` is
enough to navigate a rig by id, confirm the revision and schema version, count
clips, skins and slots and decide what to inspect next. A selected-node sample
is enough to confirm one edited channel at one time, including undo and redo on
that node. Reviewers should treat the compact figures as the cost of a bounded
check, not as evidence that the exhaustive assertions still hold.

### Gaps this pair keeps

- **Provider tokens.** Both halves keep billed tokens at `null` because no
  provider is directly observable. The proxy tables above are a tokenizer
  reading of the serialized text, labelled as such, and are not a billing
  comparison.
- **Rig-only art.** The art is an 8x8 solid tile per slot. It proves region
  sampling, pivot and draw order, not a textured character.
- **One machine, one capture per cell.** The pixel comparison is same-host and
  same-run; it does not compare Chromium against WebKit pixel for pixel, only
  each host's two attachment paths.
- **Final rerun.** These numbers belong to the merge that introduced the pair
  and should be repeated after later merges.
