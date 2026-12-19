# Motion authoring baseline over MCP

> Historical baseline. It records standalone stdio sessions from before the
> bridge retirement; the live-session references below are kept as evidence, not
> as current instructions. Current guidance is in `animator/mcp/README.md` and
> `docs/bridge-retirement-audit.md`.

This is a measured audit of what the local MCP server can do with motion on a
biped, a nonhuman and a mechanical rig, and where a caller still has to guess,
retry or read a document body. It records observations from real stdio sessions
only. It changes no example, adds no tool and proposes no implementation.

Everything below comes from three scratch copies of committed examples, driven
through the product server exactly as `npm run mcp` starts it:

| Archetype | Scratch project | Rig | Schema | Pose data | Constraints |
| --- | --- | --- | --- | --- | --- |
| Biped | `examples/spineboy` copy | 67 nodes, 11 clips, 52 slots | v9 | none | none |
| Nonhuman | `examples/owl` copy | 20 nodes, 6 clips, 27 slots | v2 | none | none |
| Mechanical | `examples/tank` copy | 74 nodes, 2 clips, 142 slots | v8 | none | one `ik` |

Each session opened one copied `animator.ron` with `animator_open`, then ran the
same ordered pass: discovery, document reads, sampling, diagnostics, variation,
generation, retarget-adjacent reach, corrections, targeted patching, preview,
checkpoint, export and the bridge-only names. The scripts live outside the
repository history under `runs/mcp-baseline/`; they spawn
`node animator/mcp/server.mjs`, speak newline-delimited JSON-RPC 2.0 over stdio
and time each `tools/call` round trip with a monotonic clock.

Environment: Node `v24.22.1`, committed WebAssembly package, no browser, no
launcher, no Rust build, no network. Server spawn to first `initialize` reply:
51 ms, 57 ms and 53 ms. `tools/list` is 58,385 B and advertises 15 standalone
tools in every session.

## What the session can and cannot reach

The private stdio session serves the fifteen standalone tools. On these three
rigs it did all of the following, with no browser:

- Read a summary, a full snapshot, bounded node, clip and slot pages, a rig
  summary, joint limits for one node, draw order, contact points at one time,
  clip-note pages and symmetric pairs.
- Sample poses, run motion analysis in summary and full mode, and preview
  deterministic motion variants without writing.
- Generate a `breathing` clip and bake procedural motion on it, then sample and
  analyze the new clip.
- Bake a motion variant into keys on an unconstrained clip.
- Add a two-bone IK target with `animator_reach`, batch the four correction
  commands, patch targets (`duplicate` a clip, annotate a node), preview a diff,
  save, compare and restore a checkpoint, undo and redo, and export RON and JSON.

Two feature areas are editor-only and unreachable in this session, measured as
`Unknown tool` JSON-RPC errors (`-32602`): `animator_preview`,
`animator_export_video`, `animator_view`, `animator_assets`,
`animator_library`, `animator_screenshot`. `animator_native_preview` is
advertised but answered `invalid_argument` for an empty request (`project must
be a nonempty string`), so it needs the sidecar configuration and its own
arguments rather than a default call.

Retargeting has no standalone entry point at all. The only MCP route into the
runtime's retargeting is `animator_library`'s transfer into a new clip, which is
a bridge-only tool. A private session therefore cannot retarget a clip between
rigs, and an editor session can. That is the largest capability gap for a
headless motion pipeline.

## Measured cost per step

Milliseconds are wall-clock round trips, bytes are the response line as sent
(canonical text envelope included). Lower is better; the same step on three
documents of different size is the point of the comparison.

| Step | Biped ms / B | Nonhuman ms / B | Mechanical ms / B |
| --- | --- | --- | --- |
| `animator_open` (RON) | 128 / 1,552 | 35 / 720 | 42 / 1,472 |
| `animator_inspect` summary | 41 / 1,533 | 5 / 701 | 5 / 1,453 |
| `animator_inspect` snapshot | 58 / 1,259,214 | 8 / 134,246 | 11 / 225,943 |
| `animator_select` node page | 72 / 26,324 | 11 / 8,008 | 14 / 31,162 |
| `animator_select` clip page | 57 / 3,973 | 6 / 2,221 | 11 / 1,371 |
| `animator_sample` (no `nodes`) | 7 / 101,252 | 6 / 77,628 | 9 / 162,474 |
| `animator_analyze` summary | 10 / 1,241 | 7 / 1,189 | 22 / 1,225 |
| `animator_analyze` full | 5 / 57,377 | 3 / 17,989 | 21 / 71,710 |
| `animator_variants` (2 variants) | 11 / 2,948 | 5 / 3,999 | 20 / 3,880 |
| `animator_generate` breathing | 47 / 275 | 14 / 286 | 17 / 275 |
| `bake_procedural_motion` | 6 / 242 | 2 / 242 | 2 / 292 |
| `bake_motion_variant` | 18 / 234 | 8 / 234 | refused |
| `animator_reach` 3-node chain | 91 / 398 | 19 / 395 | 31 / 398 |
| correction batch of three | 8 / 377 | 3 / 377 | 4 / 376 |
| `correct_contact_drift` | 1,939 / 262 | 926 / 273 | 3,617 / 261 |
| `animator_patch` (2 operations) | 92 / 471 | 27 / 492 | refused |
| `animator_apply` preview diff | 155 / 209 | 60 / 414 | refused |
| `animator_checkpoint` save | 14 / 324 | 5 / 321 | 4 / 321 |
| `animator_checkpoint` compare | 51 / 469 | 20 / 812 | 17 / 779 |
| `animator_checkpoint` restore | 24 / 328 | 7 / 325 | refused |
| `animator_undo` / `redo` | 1 / 119 | 1 / 119 | 1 / 118 |
| `animator_export` JSON | 112 / 3,659,565 | 39 / 1,110,922 | 29 / 834,076 |

Totals for the whole pass: 52 calls and 3,744 ms for the biped, 52 calls and
1,428 ms for the nonhuman, 53 calls and 4,155 ms for the mechanical rig. A write
that changes nothing but the revision answers in 118 to 262 bytes and under
20 ms; only `correct_contact_drift` is slow.

## Token use

Byte counts are measured; token figures are an **estimate** from the usual
`bytes / 4` heuristic for English and JSON. No tokenizer was run, so treat the
second column as a planning bound, not a measurement.

| Payload | Measured bytes | Estimated tokens |
| --- | --- | --- |
| `tools/list` (once per session) | 58,385 | ~14,600 |
| biped summary | 1,533 | ~380 |
| biped snapshot | 1,259,214 | ~314,800 |
| biped sample, all nodes | 101,252 | ~25,300 |
| biped analyze full | 57,377 | ~14,300 |
| biped export JSON | 3,659,565 | ~915,000 |
| nonhuman snapshot | 134,246 | ~33,600 |
| mechanical snapshot | 225,943 | ~56,500 |
| mechanical sample, all nodes | 162,474 | ~40,600 |
| whole biped pass | 10,038,453 | ~2,510,000 |

The workable budget is therefore the small envelopes: summary, clip page, rig
summary, analyze summary, variants preview and any write receipt all stay under
6 KB. A snapshot, an export and a default sample do not; they are document-sized
and cannot be placed in a model context for a rig of this size. `animator_sample`
with an explicit three-node `nodes` list still returned 79 KB on the biped,
because the reply also carries every drawable, so `nodes` does not bound it the
way a caller expects.

## Diagnostics, corrections and the feedback loop

`animator_analyze` in summary mode returns peaks (velocity, acceleration, jerk,
path turn), `issue_count` with error and warning counts, loop gaps, contacts,
joint limits and a `max_loop_gap`. Full mode returns `{ok, revision, report}`
with one entry per node and was 14 KB to 18 KB of estimates on these rigs. All
three clips reported `issue_count: 0` while `loop_gap_count` equalled the node
count (67, 20, 74), so the count of checks and the count of findings are easy to
confuse and neither fired a warning on these motions.

The measured refinement loop analyzed a looping clip, ran
`repair_clip_loop_seam`, and analyzed again at the same sample count:

| Rig / clip | Repaired keys | Max loop gap before | After |
| --- | --- | --- | --- |
| Biped `idle` | 32 | 1.2e-6 units | 1.1e-11 units |
| Nonhuman `blink` | 0 | 0 | 0 |
| Mechanical `drive` | 44 | 8.26e-3 units | 8.26e-3 units |

Two of the three outcomes carry no usable signal for a caller: one "repair"
rewrote 32 keys of an already negligible gap, and one reported 44 repaired keys
with an unchanged measured gap. The correction metrics describe what was
written, never whether the motion got better, so the only honest quality check
is the second `animator_analyze`, which costs another round trip and another
1.2 KB. Nothing reports a score, a pass/fail, or a comparison against a
reference pose.

## Recorded gaps

Each item is an observation from the runs above, not a proposal.

1. **No bounded read of a clip's keyframes.** `animator_select` reports track
   counts per clip and `animator_inspect` accepts `mode: "clip_notes"`,
   `"order"`, `"limits"`, `"contact_points"` and `"rig"` reads but no key list.
   The only complete read is `mode: "snapshot"`, which cost 1,259,214 B on the
   biped. Reading three keys therefore costs the whole document.
2. **The advertised schema accepts writes the parser rejects.**
   `tools.json` documents `animator_inspect` with an `objectRef` `target`
   (`{"target": {"kind": "clip", "clip": "idle"}}`); the server answers
   `parse_error: unknown field 'target', expected 'mode'`. The same file
   suggests `mode: "order"` takes `clip` and `limits` takes nothing, while the
   parser takes neither and requires `node` plus `rotation_rad` for limits.
3. **Preview and checkpoint compare truncate silently on a large document.**
   Every biped preview answered `truncated: true`, and a preview of a keyframe
   change on a generated clip returned `change_count: 0` with `changes: []` even
   though the same command committed successfully afterwards. On the two smaller
   documents the same call returned `change_count: 1`. A zero change count
   therefore cannot be trusted as "nothing changes" above roughly a megabyte.
4. **`correct_contact_drift` is slow and one of its writes is not storable.**
   It took 1,939 ms, 926 ms and 3,617 ms here, against 2 to 22 ms for the other
   corrections. On the mechanical rig, after the filter, simplify and loop-repair
   batch, it answered `ok` with 245 keys written and left key times that collide
   once serialized: `InvalidKeys: clips[0].transform_tracks[0].translation[230]:
   key times must be strictly increasing`. Every later structural write then
   failed with `invalid_document` (`animator_patch`, the preview path, the
   checkpoint restore) while a plain keyframe write still succeeded. The run
   reproduces on every attempt, and a matrix of shorter prefixes (drift alone,
   corrections then drift, reach then drift, generate then drift) did not
   reproduce it, so the trigger needs a longer prefix than the matrix covered.
5. **A motion variant cannot be baked into a constrained clip.**
   `bake_motion_variant` refused both mechanical clips with
   `variant bake of clip ... requires no active constraint`, so previewing
   variation on a rig whose pose is dominated by constraints stays a preview.
   The documented remedy is to disable the constraint first; the baseline did not
   verify that round trip.
6. **`walk_cycle` cannot infer joints.** `breathing` needs one torso id and
   worked on all three rigs. `walk_cycle` needs four explicit limb bindings and a
   gait with `leg_swing_rad`, `arm_swing_rad`, `torso_bob_units`, `phases` and
   bezier `easing`; it succeeded on the biped and refused the other two with
   `procedural_error: unknown left_leg binding node` because their ids are not
   legs. A generator call therefore needs rig-specific mapping that no tool
   provides.
7. **Unreachable IK targets are committed anyway.** `animator_reach` returned
   `ok: true` with `reached: false` and a residual of 58.9 units (biped 3-node
   chain), 210.9 units (nonhuman) and 212.8 units (mechanical), having already
   added the target node and the constraint. Only a caller reading `reached`
   knows the pose did not change as asked.
8. **Bridge-only features leave a headless pipeline without pictures.**
   No session-level preview image, contact sheet, stage capture, video, or
   retarget is available without a connected editor, so verifying a motion
   means text metrics only.
9. **Export is not saving.** `animator_export` returned 3.6 MB JSON and 4.7 MB
   RON for the biped, and reopening the text starts again at revision 0 with
   fresh history: `animator_undo` then answers `invalid_argument`. A round trip
   is a reimport, never a save.
10. **Motion quality has no feedback channel.** All three clips reported zero
    issues while carrying loop-gap checks, one repair improved a gap by five
    orders of magnitude and another changed nothing, and nothing in any envelope
    distinguishes the two outcomes.

## Human refinement friction seen in the pass

- Four calls failed on request shape before the first success: bezier `easing`
  is `control1`/`control2` rather than a mode name, `walk_cycle` requires four
  swing and phase fields plus four bindings, `bake_motion_variant` requires a
  `support` point, and `animator_generate` refuses an existing clip id with
  `procedural_error: clip ... already exists`. Each reply names one missing field
  at a time, so a wrong generator request costs several round trips.
- A stale revision is cheap to recover from: the deliberate stale call cost
  0.3 ms and 252 B, and the retry succeeded on the next attempt.
- The pipeline has no way to see a pose. Without `animator_preview`, judging
  whether a generated walk is acceptable means reading 25 KB of sample numbers or
  exporting the document and looking at it in the editor.
- Mechanics with many serial joints take the same code path as limbs: the
  mechanical rig's deepest chain is 37 nodes, so `animator_reach` on "the
  chain" resolves to 37 IK joints and one call exceeds a document-sized chain
  budget unless the caller truncates it.

## Storyboard needs observed

Nothing in the MCP surface plans a sequence: there is no tool for shot order,
clip timing across clips, camera or staging notes, and the only multi-clip
output is `animator_export_video` with `clips`, which is bridge-only. A
storyboard pass over these three rigs would have to be assembled by the caller
from clip durations, the analyze summary and a text report of its own.

## Independent next tasks

Each of these can be picked up alone; none depends on the others.

1. Add a bounded read of one clip's transform keys so a caller can inspect three
   keys without the 1.2 MB snapshot, and cover it with a standalone test.
2. Reconcile `tools.json` with the `animator_inspect` parser: `target`, `clip`
   on `order` and the limits arguments either parse or stop being advertised,
   and `protocol-tools.mjs` asserts every advertised field is accepted.
3. Fix `correct_contact_drift` writing key times that collide after
   serialization, and add a regression that runs the correction on the
   mechanical rig's 37-joint chain and then performs a structural write.
4. Decide and implement how a preview or checkpoint compare reports an
   exhausted diff scan on a large document, instead of answering
   `change_count: 0` with `truncated: true`.
5. Measure the documented constraint-disable remedy for `bake_motion_variant`
   on a constrained rig, and record whether the round trip is acceptable.
6. Map annotation roles to `walk_cycle` bindings so a generator can address a
   limb on a rig whose ids are not leg names, starting from `mode: "rig"`.
7. Add before/after motion metrics to the correction envelopes so a caller can
   tell a no-op repair from a fix without a second `animator_analyze`.
8. Establish a headless visual check through `animator_native_preview` with the
   sidecar configured, on the same three scratch projects.
9. Record or close the retargeting gap: retarget stays editor-only through
   `animator_library`, or a standalone path is specified.


### Follow-ups closed since this baseline

Two of the gaps above are no longer accurate for the current surface; the
measurements themselves are unchanged and stand as recorded.

- Gap 1, "No bounded read of a clip's keyframes", is closed by
  `animator_inspect { mode: "clip_keys", clip, node?, channels?, cursor?,
  limit? }`: one page of one clip's transform keys with node, channel, time,
  value, interpolation and lock state, bounded at 128 keys and 16 KiB, with a
  per-channel range summary. Covered by
  `node --test animator/mcp/tests/standalone-clip-keys.mjs` on the Orbit fixture
  and a generated 3,200-key rig.
- Gap 3's false zero-change answer is fixed: a diff whose scan budget or depth
  bound stops the walk now compares the remaining subtree as one value and
  reports a coarse `changed` entry (`"detail": "coarse"`), so an exhausted
  scan of a large document can no longer answer `change_count: 0` for a real
  change. A preview also carries the compact `changed_node_ids` and per-clip
  `channels`, time ranges, `node_ids` and `detail` references that a checkpoint
  comparison reports. Covered by the same suite, including a 40-node, 3,200-key
  document whose only change sits past the 20,000-value scan budget.
- The `animator_inspect` schema no longer advertises modes it does not parse:
  every advertised field belongs to exactly one closed mode set, and the
  suite asserts both that each advertised field is accepted by its mode and
  that a foreign field is refused.
- Next-task item 7, "Add before/after motion metrics to the correction
  envelopes", is closed by `animator_apply { ..., motion_delta: {
  sample_count, skin?, pose?, thresholds?, contact_windows?, joint_limits? }
  }`: the reply carries `before_revision`, `after_revision`, threshold
  coverage, `issue_metrics_available`, `issues_truncated` and one `{ detail,
  unit, before, after, delta }` row per existing `animator_analyze` summary
  metric. A row without both measured sides, and a finding count without
  caller-supplied thresholds, reports `available: false` with its reason
  instead of a zero, and no row invents a composite score. The same baseline's
  gap 10 ("Motion quality has no feedback channel") also gains an on-demand
  read: `animator_analyze { mode: "issues", limit? }` returns a bounded prefix
  of the same bounded `issues` list in the runtime's fixed order, with a
  stable `report.issues[N]` detail per entry, `provided`/`missing` threshold
  coverage and `truncated`/`issues_truncated` flags, so an empty list without
  thresholds is never presented as a clean verdict. On the flawed
  motion-quality fixture the full report was 3547 B and the two-finding page
  813 B (all three 980 B); one `correct_contact_drift` apply with a delta was
  2071 B against 87 B without it, and the bounded page plus the delta's closed
  shape added 355 B to each advertised `tools/list` projection (legacy 40895 to
  41250 B, bridge 65257 to 65612 B), which raised both ceilings by 1 KiB.

- Gap 10's remaining half, "nothing closes the loop from a finding back to a
  bounded edit", is closed by `animator_apply { ..., motion_repair }`: one
  candidate list is applied step by step against the same aggregated report, a
  step that raises unaccepted errors or warnings, loses measured check coverage
  or changes no count is undone in the same call, and the loop stops on
  `exhausted`, `budget`, `regression`, `no_improvement`, `locked`,
  `stale_revision` or `error`. Locks and `protected_nodes` refuse the whole
  repair before the first write, a stale `base_revision` is refused the same
  way, `report.exceptions` keep accepted findings out of both counts, and an
  optional `checkpoint`/`restore` pair rolls an unexpected failure back as one
  undoable revision. Measured on the flawed motion-quality fixture, the
  accepted `correct_contact_drift` step turned 1 unaccepted error into 0 with
  two new warnings and reported 1544 B before and 1833 B after bridged report
  evidence inside a 1903 B reply (87 B without the switch); the rejected
  `broken_loop` correction was undone inside its reply at revision 2, so the
  document stayed byte-identical. The advertised `motion_repair` member added
  274 B to each `tools/list` projection, which the compact description kept
  inside the existing 42 KiB and 66 KiB ceilings. Covered by
  `node --test animator/mcp/tests/standalone-motion-repair.mjs` and
  `node animator/editor/tests/motion-repair-bridge.mjs` over the real Chromium
  bridge.
The remaining follow-ups and every measured cost still apply, except that the
second analyze round trip above can now be folded into the correction apply.

## Verification

Measured with `node runs/mcp-baseline/baseline.mjs` (three archetypes, 157 tool
calls), `node runs/mcp-baseline/refine-loop.mjs` (loop-repair deltas) and
`node runs/mcp-baseline/drift-cases.mjs` (drift-prefix matrix). All three
completed; the findings are the failures and costs those runs recorded, not test
failures. The repository suites were not changed by this audit.
