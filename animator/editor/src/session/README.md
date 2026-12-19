# Animator session adapter

Typed browser-side wrapper around the generated `avengine-animator-wasm`
module. It owns one WASM `Animator` and therefore one Rust `DocumentStore` per
session; it does not validate documents, edit them, implement forward
kinematics or sample in JavaScript. All mutations use the canonical
`{ base_revision, command }` envelopes and every failure carries the
authoritative revision.

## Files

- `types.ts` — schema v1–v3 document, track, sample and wire result types, including `ParameterDriver` and `ParameterChannel` (rotation bounds in radians) and the optional per-slot `blend_mode` mirror. `Sample`
  is structurally compatible with `StageSample` from
  [`../sampleStage.ts`](../sampleStage.ts); `toStageSample(sample)` is a typed
  identity helper for the existing stage.
- `commands.ts` — canonical command, wire error and response envelope types.
- `session.ts` — `AnimatorSession`, `SessionError` and
  `createAnimatorSession()`.
- `runtime.ts` — initializes the generated ESM package once and creates one
  backend `Animator` per session. The four `wasm-bindgen` artifacts and the
  hand-written `package.json` in `animator/crates/wasm/pkg` are committed, so the
  editor works from a clean clone with Git LFS installed and a Rust rebuild is
  only needed after a Rust change; see the
  [WASM README](../../../crates/wasm/README.md). The editor imports
  `animator/crates/wasm/pkg` and does not use an external package fallback.

## Usage

```ts
import {
  AnimatorSession,
  SessionError,
  createAnimatorSession,
  type MotionDiagnosticsRequest,
  type SampleRequest,
} from "./session";

const session = await createAnimatorSession(); // one Animator/store
session.loadJson(orbitJson); // or loadRon(ronText) / load(text, format)
const snapshot = session.snapshot(); // { revision, document }
const request: SampleRequest = {
  clip: "wave",
  pose: null,
  skin: "orbit",
  time_s: 18 / 24,
};
const sample = session.sample(request);
// Render-ready mesh geometry in document space (Y-up, already skinned); never
// re-apply the slot attachment world. UVs are region-relative 0..=1.
const meshes = session.mesh(request);
const started = session.startEvents({ clip: "wave", base_revision: snapshot.revision });
const advanced = session.advanceEvents({
  clip: "wave",
  from_s: 0,
  to_s: 2.5,
  base_revision: snapshot.revision,
});
// advanced.batch.events carry absolute occurrence_s across loop wraps.
const motionRequest: MotionDiagnosticsRequest = {
  clip: "wave",
  pose: null,
  skin: "orbit",
  sample_count: 9,
  contact_windows: [
    { node: "forearm.R", start_s: 0, end_s: 1, max_slide_units: 0 },
  ],
  joint_limits: [{ node: "forearm.R", min_rad: -0.01, max_rad: 0.01 }],
  base_revision: snapshot.revision,
};
const motion = session.diagnoseMotion(motionRequest);
// motion.report carries per-node peaks/bounds/loop gaps, contacts and limits.
const mixed = session.mix({
  pose: null,
  skin: "orbit",
  discrete_policy: "topmost_active_layer",
  layers: [
    { clip: "wave", time_s: 0.5, weight: 1.0, mode: "override" },
  ],
  base_revision: snapshot.revision,
});
const faded = session.crossfade({
  from_clip: "idle",
  from_time_s: 0.5,
  to_clip: "walk",
  to_time_s: 0.5,
  blend: 0.5,
  pose: null,
  skin: "default",
  discrete_policy: "topmost_active_layer",
});
// mixed.sample / faded.sample use the shared Sample type, usable as StageSample.
const preview = session.retarget({
  source: sourceRonText,
  source_format: "ron",
  source_clip: "idle",
  target_clip: "idle_tall",
  node_map: { root: "root", body: "body" },
  translation_scale: { x: 1.2, y: 0.9 },
  slot_map: {},
  attachment_map: {},
  mask_map: {},
  base_revision: snapshot.revision,
});
const breathing = session.generateBreathing({
  clip: "breath_preview",
  torso: "body",
  duration_s: 2,
  torso_translation_units: { x: 0, y: 0.5 },
  torso_rotation_rad: 0.25,
  easing: { control1: { x: 0.37, y: 0 }, control2: { x: 0.63, y: 1 } },
  base_revision: snapshot.revision,
});
const walk = session.generateWalkCycle({
  clip: "walk_preview",
  bindings: {
    left_leg: "leg.L",
    right_leg: "leg.R",
    left_arm: "arm.L",
    right_arm: "arm.R",
    torso: "body",
  },
  duration_s: 1.2,
  leg_swing_rad: 0.5,
  arm_swing_rad: 0.3,
  torso_bob_units: { x: 0, y: 0.2 },
  phases: {
    leg_phase_offset_cycles: 0.5,
    arm_phase_offset_cycles: 0.5,
    torso_phase_offset_cycles: 0,
  },
  easing: { control1: { x: 0.37, y: 0 }, control2: { x: 0.63, y: 1 } },
  base_revision: snapshot.revision,
});
const nextDocument = {
  ...snapshot.document,
  clips: [
    ...snapshot.document.clips,
    preview.clip,
    breathing.clip,
    walk.clip,
  ],
};
const insertedRevision = session.apply(snapshot.revision, {
  type: "replace_document",
  document: nextDocument,
});

try {
  session.setKeyframe(snapshot.revision, {
    clip: "wave",
    node: "forearm.R",
    channel: "rotation",
    time_s: 0.75,
    value: 0.5,
    interpolation: { mode: "linear" },
  });
} catch (error) {
  if (error instanceof SessionError && error.code === "stale_revision") {
    // error.revision / error.expected / error.actual describe the store.
    const fresh = session.snapshot();
  }
}

session.undo(session.revision);
session.redo(session.revision);
session.batch(session.revision, [/* commands; atomic */]);
const ron = session.exportRon(); // { revision, format, document }
const json = session.exportJson();
session.dispose(); // frees the Rust handle; safe to call twice
```

`generateWalkCycle` keeps the generator defaults when `phases` or any field in
it is omitted: `0.5` leg, `0.5` arm and `0.25` torso offsets, so an ordinary
paired walk alternates its legs and counter-swings its arms without a special
argument. Explicit offsets, including `0`, are sent verbatim.

Methods: `loadJson`, `loadRon`, `load`, `snapshot`, `sample`, `startEvents`,
`advanceEvents`, `diagnoseMotion`, `diagnoseMeshTriangles`,
`diagnosePoseDefects`, `mix`, `crossfade`, `retarget`,
`generateBreathing`, `generateWalkCycle`, `apply`,
`setKeyframe`, `moveKeyframe`, `removeKeyframe`, `batch`, `undo`, `redo`,
`exportJson`, `exportRon`, `export`, `dispose`.
`revision`, `loaded` and `disposed` are read-only getters.

`diagnosePoseDefects(request)` takes the shared runtime
`PoseDiagnosticRequest` (`clip`, `pose`, `skin`, `sample_count`, optional
`thresholds`, `intersections` and `clipping`) and returns `{ revision, report }`
with the runtime's `PoseDiagnosticReport`. The request is forwarded verbatim and
carries **no** `base_revision`: the call is read-only, so the document, revision
and undo/redo history never change and no stale-revision refusal is needed.
Seam gaps, detached islands, posed clipping, inverted triangles and torn hard
weight splits are the runtime's findings, with their stable ids, measurements
and thresholds, and the complete per-kind counts stay readable when the finding
list was shortened. Runtime failures raise `SessionError` with code
`pose_error`, `kind` set to the runtime `PoseDiagnosticError` tag and its
structured fields (`clip`, `skin`, `pose`, `sample_count`, `duration_s`,
`min_samples`, `max_samples`, `field`, `reason` or nested `sampling`); malformed
requests raise `parse_error`.

`startEvents({ clip, base_revision? })` returns `{ revision, batch }` for
playback start at absolute time `0.0`; `advanceEvents({ clip, from_s, to_s,
base_revision? })` returns the ordered event batch for `(from_s, to_s]` across
any number of loop wraps. Both are read-only: they never mutate the document,
change `revision` or add undo/redo history. The optional `base_revision` is
checked against the store and raises `SessionError` `stale_revision` on
mismatch. Malformed requests raise `parse_error`; runtime failures raise
`SessionError` with code `playback_error` and `kind` set to the runtime
`PlaybackError` tag.

`diagnoseMotion(request)` returns `{ revision, report }` with the typed
`MotionDiagnosticsReport` (sampling header, per-node velocity/acceleration
peaks and component bounds, optional looping `loop_gap`, explicit contact
sliding diagnostics and local joint-limit diagnostics). It checks the optional
`base_revision` against the store (raising `stale_revision` with
`expected`/`actual` on mismatch or `invalid_argument` for a non-integer,
negative or unsafe number), is read-only (no document, revision or history
change), and raises `SessionError` with code `motion_error`, `kind` set to the
runtime `MotionDiagnosticsError` tag and its structured fields (`clip`, `skin`,
`pose`, `sample_count`, `min_samples`, `max_samples`, `duration_s`,
`required_samples`, `window_index`, `limit_index`, `field`, `node`, `reason`
and `sampling`). `field` is the rejected member name carried by validation
failures such as `invalid_issue_threshold`; it is forwarded unchanged from the
WASM envelope so callers never have to parse a message. Invalid sample budgets (`sample_budget_exceeded`) are rejected
before sampling.

`mix(request)` takes the typed layered-mix request (`pose`, `skin`,
`discrete_policy`, ordered `layers` with `clip`/`time_s`/`weight`/`mode`,
optional `enabled` (default `true`) and optional `mask`, plus optional
`base_revision`) and returns `{ revision,
 sample }` where `sample` is the shared runtime `Sample` (compatible with
`toStageSample`; composite `clip: null`, `time_s: 0.0`). `crossfade(request)`
takes `{ from_clip, from_time_s, to_clip, to_time_s, blend, mask?, pose, skin,
discrete_policy, base_revision? }` and returns the same result shape. Both are
read-only: they never mutate the document, change `revision` or add undo/redo
history. `base_revision` raises canonical `stale_revision` with
`expected`/`actual` on mismatch and `invalid_argument` for a non-integer,
negative or unsafe number. Malformed requests raise `parse_error`; runtime
failures raise `SessionError` with code `mix_error`, `kind` set to the runtime
`MixError` tag and its structured fields (`layer`, `clip`, `mask`, `skin`,
`pose` or nested `sampling` error).

`retarget(request)` takes external RON/JSON source content (`source` plus
`source_format`), explicit `node_map`, `translation_scale`, optional `slot_map`,
`attachment_map`, `mask_map` and optional `base_revision`. The current session
document is the target; the method returns `{ revision, clip }` with an editable
typed `Clip`. It is a read-only preview: the document, revision and undo/redo
history never change, and it adds no extra validation. Insert the clip through
`apply(baseRevision, { type: "replace_document", document })` to keep insertion
as one undoable edit. Stale or invalid base revisions raise `stale_revision`
(`expected`/`actual`) or `invalid_argument`; malformed requests raise
`parse_error`; runtime and retarget failures raise `SessionError` with code
`retarget_error`, `kind` set to the `RetargetError` tag and structured fields
(`clip`, `document`, `constraint`, `node`, `source`, `target`, `slot`,
`attachment`, `mask`, `component`, `channel` or `reason`) as supplied by WASM.

`generateBreathing(request)` and `generateWalkCycle(request)` take the typed
runtime request shapes (`clip`, optional `name`, explicit node bindings,
`duration_s`, amplitudes, phases, cubic `easing` and optional `base_revision`)
and return `{ revision, clip }` with an editable typed `Clip`. Both are
read-only previews: the document, revision and undo/redo history never change.
The optional `base_revision` raises `stale_revision` with `expected`/`actual`
on mismatch and `invalid_argument` otherwise; unknown request fields raise
`parse_error`. Runtime failures raise `SessionError` with code
`procedural_error`, `kind` set to the runtime `ProceduralError` tag and its
structured fields (`clip`, `role`, `node`, `first`, `second`, `parameter`,
`value`, `min`, `max`, `duration_s` or `message`). Insert generated clips
through `apply(baseRevision, { type: "replace_document", document })` to keep
insertion as one undoable edit; only non-zero channels are authored.

`loadJson`/`loadRon` reset the store to revision 0 on success and leave the
existing document and revision untouched on parse or validation failure.
`undo`/`redo`/key edits require an explicit base revision. `SessionError`
exposes `code`, `revision` and, when supplied by WASM, `expected`, `actual`,
`variant`, `kind` and structured runtime error fields such as `required_samples`,
`window_index` or `node`. Calling a method after `dispose()` raises
`SessionError` with code `disposed` and the revision at disposal.

## Checks

`npm run build` type-checks the editor (including this module) and builds the
Vite bundle. With Playwright/Chromium supplied externally, run the real browser
WASM check from `animator/editor`:

```sh
NODE_PATH=/path/to/node_modules \
CHROMIUM_PATH=/path/to/chromium-headless-shell \
node tests/session.mjs
```

Build the generated package first with `animator/crates/wasm/build.sh` as
described in the [WASM README](../../../crates/wasm/README.md); the session
check uses only `animator/crates/wasm/pkg` and stops with missing-build
guidance when it is absent. The check loads `demo/orbit.json` through the
generated WASM module in Chromium via Vite, samples frame 18, edits a key,
rejects stale revisions and invalid loads without losing edits, rolls back a
failed batch, verifies undo/redo and JSON/RON export/reimport, and checks typed
playback `startEvents`/`advanceEvents` for zero-time ties, sorted tied events,
multiple loop wraps, stale/invalid input and unchanged revision/history. It
also checks typed `diagnoseMotion` for Orbit peaks, bounds, loop gaps, contact
slip, joint-limit violation, invalid sample budget, structured `motion_error`
fields, stale/invalid input and unchanged revision/history. It also checks
typed `mix` override weights, additive layer mask, both discrete policies,
invalid weight/mask/clip structured errors, stale/invalid base revisions and
unchanged revision/history, plus `crossfade` two-clip endpoints, midpoint,
invalid blend and unchanged history. It also checks typed `retarget` external
JSON/RON sources on distinct proportions with fractional keys, stale revision,
bad maps, enabled constraint structured errors, unchanged revision/history,
and `replace_document` insertion with sampling, export and undo before closing
its browser and Vite server. It also checks typed `generateBreathing` and
`generateWalkCycle` previews in a production session: rest-relative peak and
loop seam, five walk tracks with torso bob, collision `duplicate_clip`, unknown
and duplicate bindings, torso bob without a binding, invalid easing and range,
stale base revisions, parse errors, unchanged revision/snapshot/history, then
one `replace_document` insertion, sampling both clips, undo/redo, JSON/RON
export and reopen sampling.
