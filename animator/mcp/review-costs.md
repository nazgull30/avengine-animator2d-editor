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
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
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

`tools/list` is 23 definitions and 78,684 bytes of schema (19,671 estimated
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
  and cannot claim a reviewer would notice them. That comparison belongs to the
  final workflow integration, which needs a provider run this benchmark
  deliberately avoids.
- **Synthetic artwork.** Image bytes measure the accounting, not a renderer's
  compression. Real captures are in the storyboard and comparison sections.
- **Standalone only.** The bridge owner has its own capture path and its own
  measured overhead; timing and browser bytes are not compared here, and no
  wall-clock budget is asserted because host load varies.
- **One rig, one brief.** The brief is fixed on purpose so the numbers are
  comparable between runs; a different clip or frame rate needs its own baseline
  rather than a widened tolerance.
