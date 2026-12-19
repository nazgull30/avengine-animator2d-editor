# Motion quality fixtures

Small, deterministic, hand-authored animation documents that make motion quality
comparable across runs. They exist so a caller can tell a measured defect from an
artistic choice with numbers instead of opinion, and so a diagnostics or
constraint change can be exercised without touching an example project, the
editor or the product MCP server.

Run the check from the repository root:

```sh
node --test reference/motion-quality.test.mjs
```

It needs no browser, Cargo build, network access or running editor. Each document
is loaded through the committed WASM package and diagnosed with
`diagnose_motion_json`, the same runtime motion diagnostics the MCP `animator_analyze`
tool wraps, so the fixture measures the product code path and edits none of it.

## The two documents

| Document | Rig | Clips | Purpose |
| --- | --- | --- | --- |
| [`stylized`](stylized/animator.ron) | 4 nodes, 3 slots, one skin `bench` | `idle_breath`, `stylized_snap` | Reference motion: pauses, an overlapping secondary channel, asymmetric loop timing and a deliberate pose pop |
| [`flawed`](flawed/animator.ron) | same 4 nodes and skin | `broken_loop`, `sliding_plant`, `limb_collapse` | One clip per broken rule: an open loop seam, a planted contact that slides, and a limb that detaches, overspeeds and crosses the floor |

Both documents are synthetic: no artwork, no textures, no captured frames. The
rig is a root, hips, arm and tip chain with a 40-unit arm and a 40-unit tip, so
every world-space claim below stays readable.

## Measured defects against artistic judgment

Every clip declares a **defect audit**: one diagnostics request with explicit
thresholds and the findings that request must return. A finding is a defect only
when the clip breaks a stated rule, and each defect records the problem interval
its reported time has to fall into. A stylized clip may declare an **artistic
audit** at a stricter profile instead; those findings are intentional
stylization, they carry a rationale, and the same clip must be clean under its
defect audit.

Measured on the committed fixtures with 65 uniform samples:

| Clip | Defect audit | Measured finding and problem interval | Value |
| --- | --- | --- | --- |
| `stylized/idle_breath` | 0 findings | — (seam closes and every threshold holds) | — |
| `stylized/stylized_snap` | 0 findings | — (pose closes; the snap is authored) | — |
| `flawed/broken_loop` | 3 findings | `loop_gap` `arm` at the seam `[0, 0.05] s` | 7.987 units |
| | | `loop_gap` `tip` at the seam `[0, 0.05] s` | 29.621 units |
| | | `loop_velocity` `tip` at the seam `[0, 0.05] s` | 13.317 units/s (limit 10) |
| `flawed/sliding_plant` | 1 finding | `foot_slide` `tip` inside the contact window `[0.3, 0.9] s` | 18.974 units (tolerance 1) |
| `flawed/limb_collapse` | 4 findings | `joint_break` `arm` in `[0.6, 1.0] s` | 30 units |
| | | `speed_spike` `arm` in `[0.5, 0.7] s` | 648.694 units/s (limit 300) |
| | | `speed_spike` `tip` in `[0.5, 0.7] s` | 1,020.945 units/s |
| | | `ground_penetration` `tip` in `[0.5, 0.7] s` | -45.933 units (floor 0) |

`stylized/stylized_snap` under the strict polish profile reports nine findings,
all recorded as stylization rather than defects: `loop_velocity` on `arm` and
`tip` at the seam (316.58 and 633.161 units/s), `speed_spike` on `arm` and `tip`
inside `[0, 0.05] s` (249.936 and 499.873 units/s), `rotation_spike` on `hips`,
`arm` and `tip` inside `[0.03, 0.08] s` (6.25 rad/s) and `jerk_spike` on `arm`
and `tip` inside `[0.03, 0.08] s` (489,622.62 and 979,245.241 units/s³). The
distinction is the point: the same report is evidence of a style when the clip
closes its pose and the author accepted the speed, and evidence of a defect when
a stated rule is broken.

## Motion facts the fixture pins

The stylized clips are only useful if their intent survives edits, so each one
records facts that are measured from the sampler on the same 65-sample grid:

| Clip | Fact | Measured |
| --- | --- | --- |
| `idle_breath` | Pause: `tip` is still in `[0.52, 0.79] s` and again in `[1.63, 2.0] s` | world speed below 0.5 units/s |
| `idle_breath` | Alive: the same node moves in `[0.06, 0.44] s` | peak 62.395 units/s |
| `idle_breath` | Overlap: the arm hold starts 0.17 s after the torso hold, so `tip` settles late | settles at 0.531 s, 0.231 s after the leader |
| `idle_breath` | Asymmetric loop: rise 0.25 s, settle 0.6 s | speed peak at 0.219 s, inside the rise |
| `idle_breath` | Seam: the loop closes its pose and its velocity | world gap 0 units |
| `stylized_snap` | Stylized snap: travel happens inside the 0.08 s accent | peak 499.873 units/s at 0.013 s |
| `stylized_snap` | Pause: the hold after the snap is a real stop | world speed below 0.5 units/s in `[0.12, 0.48] s` |
| `stylized_snap` | Seam: the pose closes even though its velocity steps | world gap 0 units |

A pause test that only checked quiet samples would pass on a dead clip, so the
same node also has to move outside the pause, and a strict threshold that fires
on the stylized clip never turns into a defect finding.

## Format

[`expected.json`](expected.json) holds the whole benchmark as data:

```text
format: 1
documents: { "<id>": { dir, skin, intent, summary } }
clips: [
  { id, document, clip, duration_s, looping, summary,
    defect_audit: { request: { <diagnose request> }, defects: [ <finding> ] },
    artistic_audit: null | { request, profile, findings: [ <finding with rationale> ] },
    motion: [ <pause | alive | overlap | asymmetric | stylized_snap | seam fact> ] }
]
defect_kinds: [ ... ]        # every finding kind the runtime can report
measured_only_kinds: [ ... ] # kinds that are always a defect, never a style
```

A finding is `{ kind, severity, node, interval, value }`; the artistic variant
adds `rationale`. Interval bounds are inclusive, values are rounded to three
decimals and compared with a `0.01` bound.

## Aggregated report reuse

The Rust test `animator/crates/runtime/tests/motion_report.rs` loads the same
`flawed` document and feeds its `diagnose_motion` output into
`aggregate_motion_report`. It reuses these clips to pin the aggregated check
categories, affected frames, units, severity, timing uncertainty and
intentional-exception behavior, so the benchmark and the product aggregation
cannot drift apart while the fixtures stay the single source of the measured
defects. No fixture, example or snapshot is edited by that check.

## Aggregated report through the product path

`animator_analyze { mode: "report" }` returns the same clips through one ordered
report. `animator/mcp/tests/standalone-motion-report.mjs` sends the recorded
collapse thresholds with an explicit floor and frame rate to the
`flawed/limb_collapse` clip, checks the measured categories, units, nearest
frames and timing uncertainty, and prints the reply byte count. It also opts
into collision and balance evidence on a fixture that has no mesh attachment or
support point, which must report those checks `unavailable` with a reason
instead of clean, and applies a declared exception to the stylized accent clip
to show that accepted stylization is annotated and never deleted.
`animator/editor/tests/motion-report-bridge.mjs` sends the same request through
the real Chromium bridge and compares the reply with the standalone surface.

## Adding a fixture

1. Add a clip (or a document) with hand-authored keys and no external assets.
2. Run the diagnostics request you intend to publish and read the report.
3. Record each finding with the interval the problem actually covers, not just
   its reported time, and give every stylistic finding a rationale.
4. Add at least one motion fact that would fail if the clip stopped being the
   motion the summary claims.
5. Run `node --test reference/motion-quality.test.mjs`.

The check asserts that a defect audit returns exactly its recorded findings in
report order, that each time lies inside its interval, that the threshold in the
report equals the threshold in the request, that reference clips return no
finding at all, and that repeated requests are byte-identical. Truncated reports
fail the check, so a fixture that overflows the 64-finding cap has to split.
