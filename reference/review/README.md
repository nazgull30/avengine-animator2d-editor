# Independent visual review

A review workflow for judging an animation from measurements first and a small
sheet second, so a reviewer reads one page instead of hunting frames. It uses
the tools the editor already exposes — `animator_analyze`, `animator_storyboard`,
`animator_sample`, `animator_compare` and `animator_variants` — and adds no
renderer, no tool and no document change.

Run the check from the repository root:

```sh
node --test reference/review.test.mjs
```

It needs no browser, Cargo build, network access or running editor. Nothing on
disk is edited: each fixture is opened from its committed text into an isolated
standalone session, and the only file written is the evidence page under
`runs/visual-review/`.

## Optional native review

With the [native preview](../../consumers/native-preview/README.md) sidecar built
under `runs/target/debug/` or set via `AVENGINE_ANIMATOR_NATIVE_PREVIEW`, run
`node --test reference/review-e2e.test.mjs`. The check skips without the binary.
It edits a scratch copy of the flawed fixture in a standalone MCP session and
writes `receipt.md` and the images under `runs/visual-review/e2e/`.

Inspect `sheet.png` and the onion overlay in `detail.png` for the intentional
0.08 s arm lift. In `compare.png`, the two rows should match during the lift
and at contact start (0.3 s). At 0.9 s the repaired tip should stay at its
0.3 s position instead of drifting right and down. The receipt records the
repair decision and checkpoint rollback; the fixture stays unchanged.

## Why measurements first

A rendered frame answers "how does this read" and costs a render. A motion report
answers "what is measured, where, against which limit" and costs one summary
read. The review therefore starts from the report and only renders what the
report left open, which is what keeps an independent review cheap:

| Stage | Question it answers | Cost |
| --- | --- | --- |
| Metrics | what is measured, and is this a defect or a style? | one `animator_analyze` report read |
| Targeted frames | which few times still need an eye? | one bounded sheet, planned from the findings |
| Variants | what changed between proposals at matching times? | samples at the sheet's own times |
| Decision | which change is accepted, and why? | text |

## 1. Metrics first

Read the aggregated report with an explicit profile. The thresholds are part of
the evidence, so the page always names the profile it judged against:

```json
{"clip": "limb_collapse", "skin": "bench", "sample_count": 65,
 "mode": "report",
 "thresholds": {"joint_break_units": 0.5, "loop_gap_units": 0.5,
                "loop_velocity_units_per_s": 1, "speed_units_per_s": 100,
                "rotation_rad_per_s": 5, "jerk_units_per_s3": 20000}}
```

`triageFindings` splits the returned `findings` into two buckets:

- a **defect** is a measurement-only kind (`foot_slide`, `joint_break`,
  `loop_gap`, `ground_penetration`, the runtime's own `measured_only_kinds`) or
  an error severity the author did not mark `intentional`;
- everything else is **ambiguous** — a style-able spike, a warning, a value
  inside the near-threshold band or a measurement wider than one sample — and
  that is exactly what a human eye is for.

The triage also counts malformed findings as `invalid` rather than dropping
them, and keeps a bounded per-kind summary so the page shows the worst value of
each kind instead of repeating nine rows.

Measured on the committed fixtures at 65 samples:

| Clip | Profile | Verdict | Findings | Ambiguous | Planned |
| --- | --- | --- | --- | --- | --- |
| `limb_collapse` | defect | `defect` | 8 (1 defect: `joint_break` `arm` at 30 units / 0.5) | 7 | 2 cells, none at the defect time |
| `stylized_snap` | polish | `ambiguous` | 9 | 9 | 4 cells (2 measured, 2 context) |
| `idle_breath` | defect | `clean` | 0 | 0 | 0 cells, no render |

## 2. Targeted frames only

`planReview` hands the ambiguous entries to the existing storyboard planner, so
the same bounded selection rules apply: a cell budget, a fixed category order
and an even-context reservation. A clean clip returns an empty plan, and a
defect-only clip plans no cell at all — a broken joint is a repair candidate,
not an art question.

The sheet is then one `animator_storyboard` request over the planned times. In a
private standalone session the planning half runs without a renderer; when a
preview owner exists the same envelope carries a revision-bound `handle`:

```json
{"handle": "sb-12-1a2b3c4d", "detail": {"kind": "crop", "cell": 1}}
```

The handle is the address of pixels already returned, so a crop or an onion skin
for one ambiguous cell costs no second render. It belongs to the revision it was
built from: `handle_stale` after an edit and `handle_expired` after 120 s. The
evidence page records a handle only when a capture really produced one and
otherwise says `none (planning only, render once for the reviewer)`, so the page
never implies a render that did not happen.

## 3. Variants at matching times

Two proposals are compared where the reviewer is already looking: at the sheet's
own times, in the sheet's own order. `compareProposals` reuses the variant
comparison and names the changed nodes and the first time each one changed, so a
proposal edit is read instead of searched for between frames. Two actions are
available depending on what is under review:

```sh
# Two clips of one document at shared seconds, or at normalized phase when the
# lengths differ.
node animator/launcher/call.mjs animator_compare \
  '{"project": "owl", "sides": [{"label": "before", "clip": "walk"}, {"label": "after", "clip": "walk_fixed"}]}'

# Deterministic motion variants previewed without mutating the document.
node animator/launcher/call.mjs animator_variants \
  '{"request": {"clip": "wave", "skin": "orbit", "seed": 5, "count": 2, "key_interval_s": 0.5}}'
```

The comparison is honest about propagation: a new key between existing keys
changes every sampled pose it spans, so the page reports the changed node and
every differing time rather than claiming a single affected frame.

## 4. Accepted-change record

The record is where human artistic direction is preserved. Each change carries a
status and a rationale, and an accepted change also needs at least one evidence
reference. `recordDecisions` refuses an accepted change without either, so a
decision cannot claim support the evidence does not have, and refuses a status
outside `accepted`, `rejected` and `deferred`.

```json
{"changes": [
  {"status": "accepted",
   "change": "keep the authored snap and its 0.08 s accent",
   "rationale": "the pose closes and the speed is the style the clip exists for",
   "evidence": [{"kind": "analysis", "ref": "analysis: stylized_snap@polish"},
                {"kind": "sheet", "ref": "sb-12-1a2b3c4d cells 0, 3"}]},
  {"status": "deferred",
   "change": "retune the loop seam velocity",
   "rationale": "the seam velocity is owned by the pending repair path",
   "evidence": [{"kind": "compare", "ref": "compare: phase 0..1"}]}]}
```

Evidence kinds are `analysis`, `sheet`, `compare` and `capture`. Rationales,
change text and reference text are bounded to 240 characters, at most six
references accompany one change, and at most twelve changes of each status reach
the page.

## The evidence page

`renderEvidence` returns deterministic Markdown: revision and verdict, the
per-kind metric table, the sheet's times, intervals and handle, the variant
comparison and the decision record. It holds no image bytes, so the page is
itself the hand-off — a reviewer (or a vision model) reads it next to the sheet
and does not need the process that produced it. The page for the stylized fixture
with its decisions stays under 2 KiB, and the check asserts that bound.

The check writes one page for `limb_collapse` to
`runs/visual-review/limb_collapse.md`. `runs/` stays out of commits.

## Scope and deferrals

This is an independent checkpoint, so two neighbours stay out of it:

- **automated repair** — a defect is classified and recorded, never generated or
  applied. Integrating the repair path (the bounded motion repair work in its own
  worktree) is a later task;
- **final visual signoff** — this process plans the sheet and records the
  decision structure, but the signoff itself belongs to the reviewer. The
  workflow never reads a rendered frame, so it cannot certify artwork.

Known gaps: the triage covers the motion report only, not mesh or texture
diagnostics; the plan is motion-driven and does not know where artwork overlaps;
and a provider that fails to render reports its own gap rather than shrinking the
sheet. Those limitations are reported, not worked around.
