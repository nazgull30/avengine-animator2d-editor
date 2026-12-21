# Worked motion principles

Load this page when a request is about *how a motion should read* rather than
about one measurement: staging, timing, spacing, arcs, anticipation,
squash and stretch, follow-through, overlap, easing and exaggeration. It is a
reference, not a workflow: the session choice, revision rules and diagnostic
order stay in [SKILL.md](SKILL.md).

Every number below was measured through the standalone private session, so
none of it needs a browser, a launcher or a render. The fixtures are
`reference/motion-quality/{stylized,flawed}` (4 nodes, skin `bench`, 65
uniform samples) and `reference/chain` for poses; the anticipation and
follow-through samples come from clips those generators authored on the
`stylized` rig in a scratch session. The native review example that ties
authoring to a declared exception is `reference/review-e2e.test.mjs`.

## Judge first: defect or stylization

Two questions separate a mistake from a choice, and they are answered in this
order:

1. **Did a stated rule break?** `foot_slide`, `joint_break`, `loop_gap` and
   `ground_penetration` are measurement-only kinds: a planted contact that
   slides, a limb that leaves its parent, a loop that does not close, a node
   under the floor. They stay defects even when authored on purpose.
2. **Was the reading accepted, at which profile?** A speed, rotation, jerk,
   arc or stretch reading only exists because a threshold was configured, so it
   is a warning whose meaning the author decides. Declare it and it stays
   visible as intentional instead of disappearing.

| Fixture clip | Reading | Value | Verdict |
| --- | --- | --- | --- |
| `flawed/sliding_plant` | `foot_slide` `tip`, 0.3–0.9 s | 18.974 rig units (tolerance 1) | defect |
| `flawed/broken_loop` | `loop_gap` `arm` / `tip` at the seam | 7.987 / 29.621 units | defect |
| `flawed/limb_collapse` | `joint_break` `arm`, 0.6–1.0 s | 30 units (limit 0.5) | defect |
| `stylized/stylized_snap` | `speed_spike` `arm` / `tip` | 249.936 / 499.873 units/s | stylization |
| `stylized/stylized_snap` | `rotation_spike` `hips`/`arm`/`tip` | 6.25 rad/s | stylization |
| `stylized/stylized_snap` | `jerk_spike` `arm` / `tip` | 489,622.62 / 979,245.241 units/s³ | stylization |

The same document proves both directions: `stylized_snap` is clean under its
defect audit and reports those peaks only under the stricter polish profile,
while `sliding_plant` reports the same `foot_slide` reading under every profile
that configures the contact window.

## The ten principles

Each entry gives the judgement, one worked example with measured keys or values,
and the check that confirms it. Read the deepest one you need instead of the
whole page.

### Staging

One pose should read on its own, and the silhouette is what decides it. Stage
the extreme pose, not the pose halfway through a transition.

*Worked:* `stylized_snap` keeps its extreme readable by holding it: after the
0.08 s travel the `tip` stays below 0.5 units/s world speed from 0.12 s to
0.48 s. The hold, not the speed, is what lets an eye land. Without a browser,
read staging from `animator_sample`: `slots` carry `pivot`, `attachment_world`
and `visible`, `drawables` come in final draw order, and the full
`animator_analyze` report carries per-node component bounds. The committed
`reference/metrics.json` records those values per documented pose.

*Confirm:* `animator_storyboard` with `mode: "representative"` plans the extreme
poses and one cell per planned time; a planned cell that shows no readable pose
means the extreme is not staged, not that the sheet is wrong.

### Timing

Timing is where a change sits on the clock, not how fast it feels. Author the
fewest keys that put the action where it belongs, then read the clock back.

*Worked:* the verified accent of the review example is two rotation keys on
`arm`, `0 → 1.2` rad at `0 s` and `0.08 s`, `linear`. The same write through
`animator_apply` is one revision:

```json
{"base_revision": 0, "commands": [
  {"type": "set_keyframe", "clip": "sliding_plant", "node": "arm", "channel": "rotation",
   "time_s": 0, "value": 0, "interpolation": {"mode": "linear"}},
  {"type": "set_keyframe", "clip": "sliding_plant", "node": "arm", "channel": "rotation",
   "time_s": 0.08, "value": 1.2, "interpolation": {"mode": "linear"}}]}
```

*Confirm:* the summary `speed` peak and the per-node `velocity_peak_units_per_s`
with `velocity_peak_time_s`. The peak time is a grid sample: it is accurate to
one `sample_dt_s`, so quote the neighbourhood, not the millisecond. On the same
0.08 s accent the peak is 499.873 units/s at 0.013 s.

### Spacing

Spacing is how much travel each equal time step gets. Two keys with `linear`
interpolation split the travel evenly; asymmetric spacing needs either a
different key time or an eased segment, never a guess.

*Worked:* `idle_breath` rises in 0.25 s and settles in 0.6 s, and the measured
speed peak at 0.219 s stays inside the short rise. That is spacing stated as
data: same distance, different durations.

*Confirm:* sample the same node at even times and differ the world origins, or
read `velocity_peak_time_s` and `acceleration_bounds_units_per_s2`. If the peak
sits at the segment boundary instead of inside the intended segment, the
spacing and the timing disagree.

### Arcs

A joint rotates, so its child sweeps an arc; a straight interpolation across a
turn is what produces a corner. `path_turn` measures exactly that: per node, the
largest single-vertex turn `max_turn_rad` with `max_turn_time_s`, the total turn
`total_turn_rad`, and `corner_ratio = max_turn_rad / total_turn_rad`.

*Worked:* with `report.arc_corner_ratio: 0.5` and 65 samples, `sliding_plant`
reports three `arc_corner` findings at 0.9 s with `corner_ratio` 1 (a hard
corner), while `stylized_snap`'s authored path measures `corner_ratio` 0.772
with `max_turn_rad` 3.136 rad at 0.0875 s. A uniformly sampled smooth arc
measures about `1 / (sample_count - 2)`, i.e. 1/63 here, so the ceiling
separates arcs from corners rather than punishing speed.

*Confirm:* `animator_analyze { mode: "report", report: { arc_corner_ratio } }`.
Arc findings are warnings and stay out of `issues`, so a corner is published
evidence until an author accepts it.

### Anticipation

A short counter-move before the action reads as preparation. It goes opposite to
the action, is shorter than the action, and returns through the start.

*Worked:* one `animator_generate` call authors it; `node` is the moving node,
`rotation_rad`/`translation_units` is the delta at the prepared pose:

```json
{"base_revision": 0, "kind": "anticipation", "request": {
  "clip": "arm_anticipate", "node": "arm", "duration_s": 0.32,
  "translation_units": {"x": 0, "y": 0}, "rotation_rad": -0.35,
  "easing": {"control1": {"x": 0.4, "y": 0}, "control2": {"x": 0.2, "y": 1}}}}
```

Sampling the new clip at 0, 0.08, 0.16, 0.24 and 0.32 s returns `arm`
local rotation `0, -0.083, -0.271, -0.336, -0.35` rad: a slow start that lands
on the prepared pose instead of arriving with a jolt.

*Confirm:* it is one-shot and starts from the node's authored value, so sample
`0 s` and `duration_s` and read them back. Keep the counter-move inside your
`speed_units_per_s` and `jerk_units_per_s3` limits, or declare the accent.

### Squash and stretch

Squash and stretch is the `scale` channel, keyed along the direction of travel,
with volume roughly preserved (`{x: 0.9, y: 1.1}`), and returned to `{1, 1}` by
the settle.

*Worked:* the `reference/chain` `reach` pose already scales its third link, and
its measured tip is `(141.067, 53.047)` against `(150, 0)` at `hang`; a keyed
scale on `hips` moves every descendant's world origin the same way. The
documented command is `set_keyframe` with `"channel": "scale"` and a `{x, y}`
value, in the same batch as the rotation keys.

*Confirm:* `animator_sample` reads back `local.scale`, and `joint_break` catches
the side effect: it compares the sampled parent-child world-origin distance with
the rest distance, so a 20% squash on a 40-unit segment moves the child 8 units
against an unadjusted 0.5-unit `joint_break_units`. Either keep the stretch
small, key it for one frame, or declare it (see below). The runtime's own
`segment_stretch` / `stretch_tolerances` report measures
`length / rest_length - 1` with `max_length_time_s`, but no MCP analyze member
exposes it yet, so inside an MCP session the scale value and the joint distance
are the honest evidence.

### Follow-through

Follow-through is the trailing part continuing after its driver stops, damping
toward rest. Two things make it read: the stop time and the decay.

*Worked:* `follow_through` names the trailing node, the time the lead stops, the
first extremum amplitude, the oscillation count and a damping factor strictly
between 0 and 1:

```json
{"base_revision": 1, "kind": "follow_through", "request": {
  "clip": "arm_settle", "node": "arm", "duration_s": 1.2, "lead_stop_s": 0.3,
  "translation_units": {"x": 0, "y": 0}, "rotation_rad": 0.3,
  "oscillations": 2, "damping": 0.5,
  "easing": {"control1": {"x": 0.4, "y": 0}, "control2": {"x": 0.2, "y": 1}}}}
```

Sampled at 0, 0.3, 0.45, 0.6, 0.9 and 1.2 s, `arm` local rotation reads
`0, 0, 0.262, -0.143, 0.065, 0`: it starts at the lead stop, alternates sign and
returns exactly to the authored value.

*Confirm:* sample the last time and get the baseline back, then check the
neighbouring peak order. Both generators make a **new one-shot clip** for one
node; neither edits an existing clip, so retime or merge with `set_keyframe`
when the clip already exists.

### Overlap

Overlap is the same lag seen as an interval between two parts. The driver stops,
the follower keeps going, and the difference is the offset you authored.

*Worked:* `idle_breath` puts the arm hold 0.17 s after the torso hold, and the
`tip` settles at 0.531 s, 0.231 s after the `hips` stop at 0.3 s. That is the
offset to reuse: one trailing key, later than the driver's last key, which is
also what `follow_through`'s `lead_stop_s` encodes.

*Confirm:* sample the driver and the follower at the same times and compare the
settle times; `animator_compare` puts two clips on one page at matching times
when the question is which overlap reads better.

### Easing

Easing shapes one segment and nothing else: `linear` for a constant rate,
`stepped` for a hold, `cubic_bezier` for acceleration inside the segment.
Control points are normalized with `x` in `0..=1` and `y` free.

*Worked:* the anticipation above uses `control1 {x: 0.4, y: 0}`, `control2
{x: 0.2, y: 1}` and covers 24% of its travel at 25% of the segment time and 77%
at the halfway sample, so it eases in, moves fast in the middle and lands. The
`stepped` mode is what keeps a held pose held; the last key's interpolation is
ignored.

*Confirm:* `jerk_spike` is the kink detector. It reports the earliest grid time
attaining the peak within one sample interval, so read it as the neighbourhood
of a kink. A segment whose eased start and end still kink means the easing is
attached to the wrong key.

### Exaggeration

Pushing a pose past what is physically plausible is how a small motion reads at
a small size. Do it deliberately, measure it, and declare it.

*Worked:* `stylized_snap` travels its whole distance in 0.08 s. Under the
fixture's polish profile (`speed_units_per_s` 100, `rotation_rad_per_s` 3,
`jerk_units_per_s3` 500, `loop_velocity_units_per_s` 0.5) it reports
`speed_spike` 249.936 units/s on `arm` and 499.873 on `tip`,
`rotation_spike` 6.25 rad/s, `jerk_spike` up to 979,245.241 units/s³ and
`loop_velocity` up to 633.161 units/s, and its defect audit still returns
nothing because the pose closes exactly.

*Confirm:* the defect audit first, the accepted reading second. A clip that
reports a defect is not exaggerated, it is broken; the sequence is always
"measure, then decide", never "raise the threshold".

## Keeping an accepted deviation

A deviation is preserved by declaring it on the measurement, not by hiding it:

- `animator_analyze { mode: "report" }` and the `motion_repair` object in
  `animator_apply` take `report.exceptions`: `check`, optional `kind` and
  `node`, an inclusive `from_s`/`to_s` interval, a non-empty `reason` and
  `stylization`.
  `check` is one of `support`, `loop`, `joint_limits`, `smoothness`,
  `collisions`, `mesh_distortion`, `balance`, `arcs`, `ground_penetration`;
  motion kinds map to them (`joint_break` and `segment_stretch` to
  `joint_limits`, the three spikes to `smoothness`).
- A match never deletes a finding: it gains `intentional` with the reason, and
  `intentional_finding_count` counts it. Send the same exceptions on every read,
  including the reads a `motion_repair` performs, or the repair is free to
  "improve" the accent away.
- `motion_repair` therefore treats a declared stylization as neither a defect
  nor a reward: only unaccepted errors decide the step, unaccepted warnings only
  break a tie. Name the accent node in `protected_nodes` and a clip-wide
  correction is refused with `locked` before any write instead of rewriting it.
- A declared exception changes the reading, not the rule. The review triage in
  `reference/review/README.md` still counts a measurement-only kind and any
  unaccepted error as a defect, so `foot_slide`, `joint_break`, `loop_gap` and
  `ground_penetration` are never "stylized away"; keep them fixed.

The verified end-to-end example is
[`reference/review-e2e.test.mjs`](../../../reference/review-e2e.test.mjs). It
opens a scratch copy of the `flawed` fixture (skin `bench`), duplicates
`sliding_plant` into `sliding_plant_fix`, and authors the same 0.08 s `arm`
accent (`0 → 1.2` rad) in both halves, so a comparison isolates the repair
rather than the accent. The declared exception is
`{check: "smoothness", node: "arm", from_s: 0, to_s: 0.12,
reason: "authored 0.08 s arm accent", stylization: true}`. The planted `tip`
slide stays an unaccepted defect at 18.974 units against its 1-unit tolerance;
one `correct_contact_drift` over 0.3–0.9 s is accepted, the accent keys are
unchanged before and after, and a rejection stop restores the checkpoint.
The check needs the native preview sidecar and prints that gap, then skips,
when the binary is not built.

## Deferrals

Three areas are named in the guides but not verified by examples here, so they
stay out of this page rather than appear as plausible JSON:

- **preset generators for arcs and squash/stretch** — the MCP guide records them
  as runtime requests with no generator kind yet; only `breathing`, `walk_cycle`,
  `anticipation` and `follow_through` are generator kinds;
- **retargeting** — `animator_motion_library` `apply` retargets onto the open
  rig through its joint-map suggestion, but this page has no worked transfer
  example;
- **file and asset APIs** — `animator_assets`, `animator_project` and
  `animator_motion_library` need a configured root, `animator_native_preview`
  needs a configured sidecar, and stage screenshots and video export stay in
  the editor tab, which this page deliberately does not depend on. Interactive
  Review Player HTML export is documented in [the MCP guide](../../../animator/mcp/README.md#review-player-html-export).

Add a verified example for any of these only after a check proves it.

## Sources

- [`reference/motion-quality/README.md`](../../../reference/motion-quality/README.md) and
  [`expected.json`](../../../reference/motion-quality/expected.json) hold the
  measured defects, stylized peaks and motion facts quoted above, checked by
  `node --test reference/motion-quality.test.mjs`.
- [`reference/README.md`](../../../reference/README.md) documents the committed
  poses and `metrics.json`; `reference/review/README.md` documents the triage,
  planning and decision record.
- The tool arguments and envelopes are in
  [`animator/mcp/README.md`](../../../animator/mcp/README.md), the diagnostic
  definitions in
  [`animator/crates/runtime/README.md`](../../../animator/crates/runtime/README.md),
  and the measured session costs and capability gaps in
  [`docs/motion-mcp-baseline.md`](../../../docs/motion-mcp-baseline.md).
