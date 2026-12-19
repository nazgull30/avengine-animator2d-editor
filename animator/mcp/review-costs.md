# Review cost budgets

A review pass can look at every frame of a clip, at one storyboard sheet, at a few
bounded text reads, or at one proposed diff. This benchmark measures what each of
those choices costs through the existing MCP tools on one rig, one clip and one
brief, and fixes the result as a regression budget.

It starts no model, no judge and no paid API. Every number below is measured from
real tool envelopes except the labelled token estimates, which are derived from
text bytes and are never reported as provider usage.

```sh
node animator/mcp/tests/review-cost-harness.mjs          # print one receipt as JSON
node --test animator/mcp/tests/standalone-review-cost.mjs # check the budgets
REVIEW_COST_UPDATE=1 node --test animator/mcp/tests/standalone-review-cost.mjs
```

The last form rewrites [`tests/review-cost-baseline.json`](tests/review-cost-baseline.json).
Refresh it only with the diff in hand: the committed file records both the
measurement and the ceiling each budget came from.

## The fixed brief

Everything shares one rig and one clip: `reference/motion-quality/flawed`,
`limb_collapse`, skin `bench`, 25 frames at 24 fps, 256 px cells. The storyboard
asks for eight representative cells in a four-column sheet. The inspection asks
for one summary, one 12-key page and the issue list. The revision summary
previews one rotation key at 0.5 s. The reviewer check reads the committed
motion-quality audits for `broken_loop`, `limb_collapse`, `sliding_plant` and
`stylized_snap`.

The harness composes the same modules the stdio server composes
(`composeScope` → `composeTargets` → `composeStoryboard`) over
`createStandalone()`. A stub renderer answers preview requests with a
deterministic synthetic PNG of exactly the requested grid, so the run needs no
browser, GPU, sidecar or network. The image bytes therefore measure the
accounting a workflow causes, not the artwork a real renderer compresses; the
[storyboard](README.md#measured-overhead) and
[comparison](README.md#comparing-two-sides-of-one-document) sections carry the
real-artwork figures.

## Measured tradeoffs

One run on the committed fixtures:

| Workflow | Client calls | Internal reads | Images | PNG bytes | Base64 bytes | Text in | Text out | Estimated tokens | Retries |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `per_frame` (one preview per frame) | 25 | 0 | 25 | 2,389,073 | 3,185,468 | 3,276 | 1,251 | 1,132 | 0 |
| `storyboard` (one representative sheet) | 1 | 4 | 1 | 208,081 | 277,444 | 157 | 3,620 | 945 | 0 |
| `storyboard_replay` (cached handle) | 1 | 1 | 0 | 0 | 0 | 26 | 3,596 | 906 | 0 |
| `focused_inspection` (summary + keys + issues) | 3 | 0 | 0 | 0 | 0 | 145 | 2,456 | 651 | 0 |
| `revision_summary` (read-only diff) | 2 | 0 | 0 | 0 | 0 | 203 | 807 | 253 | 0 |
| `retry_probe` (refused write, corrected retry) | 2 | 0 | 0 | 0 | 0 | 370 | 596 | 242 | 1 |
| `reviewer_signal` (five diagnostic reports on two rigs) | 7 | 0 | 0 | 0 | 0 | 28,135 | 12,315 | 10,113 | 0 |

The tradeoffs are:

- **One sheet replaces 24 of 25 calls and 91% of the image bytes.** The
  per-frame pass transfers 3.19 MB of base64 for 25 captures; the sheet transfers
  277 KB once. The sheet spends 4 internal reads (two `animator_analyze`, two
  `animator_inspect`) and 3.6 KB of text to choose those eight cells.
- **A cached replay is the cheapest way to revisit a sheet.** It re-reads one
  revision summary, returns no image and 3.6 KB of text, so a crop or an onion
  skin costs no second render.
- **Text-only inspection is the cheapest way to answer a key or issue question.**
  Three reads cost 2.6 KB of text and 651 estimated tokens, against 3.19 MB of
  base64 for the frame sweep — but it never shows a silhouette.
- **A revision summary costs 1.0 KB of text.** Previewing one key is 253
  estimated tokens, so proposing and reading a diff is cheaper than rendering it.
- **A retry costs one extra call and 0.6 KB.** The refused write still returns a
  measured error envelope, so retries are visible in the ledger instead of hidden.
- **The reviewer signal is text.** Five reports over two rigs cost 40 KB of text
  and no image, which is why the diagnostics, not the sheet, decide whether a
  seeded defect is present.

## Discovery overhead

`tools/list` is 25 definitions and 83,311 bytes of schema (20,828 estimated
tokens) once per session. Every workflow above reuses it, and composed tools
report their own reads in their reply's `discovery` field rather than re-listing
schemas. So discovery is about 0.4% of the per-frame sweep's base64 and about
2.5x the whole focused inspection, which is the number to watch when a new tool
is added: a session that only inspects pays for the schemas of every tool it
never calls.

Compatibility is checked by construction: every tool the harness calls must be
advertised in [`tools.json`](tools.json), including the composed
`animator_storyboard` and the standalone `animator_native_preview`. A tool
rename, removal or argument change that breaks a workflow fails the suite before
the budgets are compared.

## Reviewer signal

The harness asks the read-only diagnostics a reviewer consumes whether the
seeded problems are still visible, using the audits already committed in
`reference/motion-quality/expected.json`:

| Seeded problem | Rig and clip | Expected finding kinds | Measured |
| --- | --- | --- | --- |
| Timing: open loop seam | `flawed/broken_loop` | `loop_gap`, `loop_velocity` | both, 3 findings |
| Silhouette: detached, overspeeding chain through the floor | `flawed/limb_collapse` | `joint_break`, `ground_penetration` | both plus `speed_spike`, 4 findings |
| Contact: planted tip sliding | `flawed/sliding_plant` | `foot_slide` | `foot_slide`, 1 finding |
| Intentional accent: authored snap | `stylized/stylized_snap` | defect profile clean, polish findings annotated | 0 defect findings, 9 intentional findings, both reasons preserved |

The accent check matters as much as the defects: a declared exception annotates a
finding with its reason and `stylization: true` and never deletes the
measurement, so a reviewer can tell a deliberate accent from an unflagged
defect. The fixtures carry no artwork or mesh, so `collisions` and `balance`
report `unavailable`, never clean; silhouette evidence here is the kinematic
chain, not posed mesh self-intersection.

## Real artwork on a scratch rig

The budgets above run without a browser, a GPU or textures, so their PNG bytes
measure the accounting a workflow causes. `review-cost-real-artwork.mjs` measures
the same two methods with the production native preview sidecar over a scratch
copy of the committed Orbit project: 11 real PNG parts, 10 authored clips at
1 s and 24 fps, 256 px cells, the same 25-frame grid, and a sheet over eight of
those same timestamps. The scratch document keeps the real skeleton, skin and
textures, drops the two IK helper nodes that rest-relative checks always flag,
and authors timing, contact, silhouette and accent motion over a static base so
each clip carries one problem.

Build the sidecar once and measure:

```sh
export CARGO_TARGET_DIR="$PWD/runs/animator/target" CARGO_BUILD_JOBS=2 CARGO_PROFILE_TEST_DEBUG=0
cargo build --offline --manifest-path consumers/native-preview/Cargo.toml
node animator/mcp/tests/review-cost-real-artwork.mjs
node --test animator/mcp/tests/standalone-review-cost-real.mjs
```

One run on an Apple M1 over ten clips:

| Method | Calls | Images | PNG bytes | Base64 bytes | Text in | Text out | Internal reads | Internal text |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `per_frame` (25 per clip) | 250 | 250 | 6,717,904 | 8,957,480 | 5,110 | 15,110 | 0 | 0 |
| `storyboard` (8 cells per clip) | 10 | 10 | 807,937 | 1,077,264 | 530 | 24,475 | 10 | 130,280 |

- **One sheet per clip saves 88% of the real PNG bytes**, 5.9 MB across ten
  clips; per clip the saving runs from 76% to 94%. The timing-seam sheets are
  the smallest win because two body positions paint more of the canvas.
- **The sheet saves 240 of 250 render calls but costs 9.4 KB more client text**
  (24.5 KB against 15.1 KB): the sheet envelope carries the layout, labels and
  eight cells, while each per-frame reply is a short envelope around one image.
- **The planner's metadata reads are internal.** Ten `animator_analyze` summary
  reads cost 130 KB that the composed tool does not charge to the client, so
  the text cost of choosing eight cells is real even when it stays hidden.
- **Timing follows the artwork.** Measured runs took roughly 25-31 s for the
  sweep (about 1.0-1.2 s per frame including one sidecar spawn) and 4.5-5.4 s
  for the sheets; wall clock varies with host load, so no time budget is set.

The sheet is 1024×592 including two 40 px caption bands, so it paints 606,208
pixels against 1,638,400 for the sweep; the byte saving is not a pixel
trick. Each run also names its own PNG size in `receipt.json`.

The same run writes the blinded review set: ten `case-NN.png` sheets at the
shared eight timestamps under `runs/review-cost-real/blinded/`, a category-free
`manifest.json`, and a separate `runs/review-cost-real/answer-key.json` that
names each case's category, clip, expected findings and analyzer evidence.
There are two cases per category (timing seam, contact slide, silhouette break,
intentional accent) and two clean controls; accent cases keep a clean defect
profile and annotate their polish findings with the declared reason and
`stylization: true`. The key stays outside the review folder, and the run
starts no model and no paid API, so no image leaves the host.

## Real standalone review run

The same harness runs the metrics-first review from
[the review workflow](../../reference/review/README.md) on those ten clips:
`triageFindings` and `planReview` read the same `animator_analyze` report, and
one bounded storyboard sheet is rendered only where the plan asks for frames.
Three cases the blinded review left open get one compact follow-up each: one
160 px row around the disputed interval, under `runs/review-cost-real/followups/`
with a separate `followups-key.json` outside that folder. Nothing is uploaded.

One run on an Apple M1 over the ten clips and the shared eight sheet times:

| Method | Calls | Images | PNG bytes | Base64 bytes | Text in | Text out |
| --- | --- | --- | --- | --- | --- | --- |
| `review` (triage + planned sheet) | 16 | 6 | 138,053 | 184,076 | 2,158 | 26,858 |
| `followups` (three ambiguous cases) | 3 | 3 | 106,347 | 141,800 | 129 | 249 |
| `review` plus follow-ups | 19 | 9 | 244,400 | 325,876 | 2,287 | 27,107 |
| `per_frame` (context) | 250 | 250 | 6,717,904 | 8,957,480 | 5,110 | 15,110 |

- **The review spends text, not images.** Against the 250-call sweep it uses 19
  calls, 9 images and 96.4% fewer PNG bytes, but 27.1 KB of client text out
  against 15.1 KB. The saving is image bytes, not provider tokens.
- **Most clips need no render.** The triage planned a sheet for 6 of 10 clips
  (one or two 256 px cells each); both clean controls and both accent clips
  rendered nothing at all.
- **Follow-ups cover ambiguity only.** Three cases, three 640x160 sheets and
  106 KB of PNG, kept apart from the key and the main blinded set.
- **The review stage sees no accent.** It triages against the defect profile, so
  an intentional accent reads clean and nothing names it; the key's accent
  evidence comes from the separate polish profile, which is a text read.

## Blinded review score

The review in `runs/blind-sheet-review.json` is scored against the separate
`answer-key.json` by [`review-cost-real-score.mjs`](tests/review-cost-real-score.mjs),
which writes `runs/review-cost-real/score.json` and only ever reads the review.
The criteria separate four failures: a **missed defect** (an expected defect is
not reported), an **incorrect label** (another defect family is reported, also a
missed defect), a **false positive** (a clean control or accent is reported as a
defect) and an **accent** that is preserved but not identified.

One scoring of the ten sheets:

| Measure | Result |
| --- | --- |
| Labels matching or preserving the key | 8/10 cases; 80% label accuracy (6 exact matches) |
| Defect recall | 83.3% (5 of 6 expected defects detected) |
| Defect precision | 71.4% (5 of 7 reported defects were expected) |
| Missed defects | 1 (`case-10` timing seam) |
| Incorrect labels | 1 (`case-10` reported a contact slide) |
| False positives | 1 (`case-09` clean control read as a silhouette break) |
| Accents preserved / identified | 2 of 2 preserved; 0 identified |

Both accent cases were reported as "no problem visible": that preserves the
stylization without naming it. `case-07` named the seam correctly at medium
confidence and is not charged. The follow-ups target exactly `case-07`,
`case-09` and `case-10`, so a second pass can test whether the compact evidence
changes those three answers.

## Follow-up score

`runs/blind-followup-review.json` revisits only the three cases the first pass
left at medium or low confidence, or got wrong. The same scoring module with
`--followup` layers those three answers over the first pass, keeps the other
seven decisions, and writes `runs/review-cost-real/followup-score.json`:

```sh
node animator/mcp/tests/review-cost-real-score.mjs --followup
node --test animator/mcp/tests/standalone-review-cost-score.mjs
```

| Measure | First pass | After follow-up |
| --- | --- | --- |
| Matched labels | 6/10 | 7/10 |
| Label accuracy | 80% | 90% |
| Defect recall | 83.3% (5/6) | 100% (6/6) |
| Defect precision | 71.4% (5/7) | 85.7% (6/7) |
| Missed defects | 1 | 0 |
| Incorrect labels | 1 | 0 |
| False positives | 1 | 1 |
| Accents preserved / identified | 2/2, 0 | 2/2, 0 |

`case-10` moves from contact slide to timing seam and becomes an exact match;
`case-07` keeps the correct timing seam, and `case-09` remains a false positive:
the follow-up reasserts the clean sway's overlap as a silhouette break. Both
accent clips stay preserved but are still not named.

The increment is measured on the same receipt as the run, not derived from the
score: three calls, three images, 106,347 PNG bytes, 141,800 base64 bytes, 129
text bytes in and 249 text bytes out, on top of the review's 16 calls, 6 images,
138,053 PNG bytes, 184,076 base64 bytes, 2,158 text in and 26,858 text out. The
combined stage is 19 calls, 9 images, 244,400 PNG bytes and 325,876 base64
bytes. These are call and byte counts, not token counts; no image token or
provider usage is inferred from them.

The remaining uncertainty is concrete: `case-09` could be an intentional
overlap that the fixed criteria must still mark as a false positive; the
`case-10` wrap is read from four 160 px cells without a ground or camera
reference, so a framing shift could explain part of it; and one reviewer read
both passes, so a second reader may split the ambiguous cells differently.

Known limits of the numbers:

- **No paired provider run.** Nothing is sent to a provider, so there are no
  billed or token counts for either method. Text figures are measured bytes and
  `bytes / 4` estimates only; no token saving is claimed from byte totals.
- **Images stay local.** The blinded sheets and follow-ups are prepared for a
  vision reader, but this harness uploads none of them.
- **One reviewer, one pass.** The score reflects a single reading of ten sheets;
  a second reviewer may split the ambiguous cases differently.
- **Follow-ups show only the disputed interval.** A 640x160 row is enough to
  revisit a wrap or an overlap, but it cannot show a full cycle, and it adds
  image bytes without proving that any model reads them for fewer tokens.
- **The review stage reads the defect profile.** Accent identification therefore
  depends on the separate polish read, not on the triage below.

## Regression budgets

Each budget is the measurement with a tenth plus 256 bytes of headroom for
envelope formatting, and no headroom for calls, images, retries or internal
reads. The suite fails when any of the following grows past its ceiling:

| Workflow | Client calls | Internal reads | Images | PNG bytes | Base64 bytes | Text in | Text out | Retries |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `per_frame` | 25 | 0 | 25 | 2,628,237 | 3,504,271 | 3,860 | 1,633 | 0 |
| `storyboard` | 1 | 4 | 1 | 229,146 | 305,445 | 429 | 4,239 | 0 |
| `storyboard_replay` | 1 | 1 | 0 | 0 | 0 | 285 | 4,212 | 0 |
| `focused_inspection` | 3 | 0 | 0 | 0 | 0 | 416 | 2,958 | 0 |
| `revision_summary` | 2 | 0 | 0 | 0 | 0 | 480 | 1,144 | 0 |
| `retry_probe` | 2 | 0 | 0 | 0 | 0 | 664 | 912 | 1 |
| `reviewer_signal` | 7 | 0 | 0 | 0 | 0 | 31,205 | 13,803 | 0 |

The suite also asserts the structure the numbers rely on: one sheet call for the
whole clip, one image per frame in the sweep, zero images for a replay and for
text-only reads, one retry on the probe, one schema listing per session, no
unknown tools and a byte-identical second run.

The ceilings are not provider budgets. No provider runs here, `provider.calls` is
`0`, `provider.billed_tokens` is `null`, and `image_tokens` is left `null` because
the byte-to-token conversion belongs to whichever model would read the sheet.
Text token figures are `bytes / 4` estimates and are reported separately in every
receipt.

## Known gaps

- **Reviewer comparison is deferred.** The harness proves the seeded problems and
  the intentional accent are still measurable; it does not run a reviewing model
  and cannot claim a reviewer would notice them. The blinded samples prepared
  for Astra review are the hand-off for that comparison; final workflow
  integration, which needs a provider run, is still pending. The local score in
  `score.json` judges one review of those samples, not a provider comparison.
- **Synthetic artwork in the budgets.** The budget suite stays synthetic so a
  clean clone needs no GPU; its numbers measure accounting. The scratch-rig
  harness covers real renderer compression, but its receipts stay under
  `runs/` and are regenerated rather than committed.
- **Standalone transport only.** One stdio server is the only transport since
  the bridge retirement, so timing and browser bytes have nothing to be
  compared against here, and no wall-clock budget is asserted because host
  load varies. The byte columns are tool envelopes, never provider tokens: a
  provider reading would need a directly observable provider.
- **One rig, one brief.** The brief is fixed on purpose so the numbers are
  comparable between runs; a different clip or frame rate needs its own baseline
  rather than a widened tolerance.
