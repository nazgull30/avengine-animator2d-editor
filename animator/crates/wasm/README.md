# avengine-animator-wasm

Browser WASM/JS JSON adapter over the shared Rust [`DocumentStore`](../document/README.md)
and [`sample`](../runtime/README.md). The adapter owns exactly one Rust store
per JS `Animator` instance and never validates, mutates documents or samples
in JavaScript. Every method returns a JSON string envelope; failures leave the
store, document and revision unchanged and carry the current `revision`.

## Build (browser ES module)

`wasm32-unknown-unknown` std comes from the toolchain pinned by
[`rust-toolchain.toml`](../../../rust-toolchain.toml) at the project root
(channel `1.99.1`, target `wasm32-unknown-unknown`). No global Rust install
beyond that pin is needed.

The supported entry point is the wrapper, which runs Cargo from the project root
and then `wasm-bindgen`:

```sh
CARGO_TARGET_DIR="$PWD/runs/animator/target" \
AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" \
  animator/crates/wasm/build.sh animator/crates/wasm/pkg
```

Both directories are the script's documented external locations and both are
gitignored; the script requires them explicitly and bounds the Cargo step with a
600 s timeout. The equivalent steps by hand:

```sh
cargo build --manifest-path animator/Cargo.toml \
  -p avengine-animator-wasm --target wasm32-unknown-unknown --release

wasm-bindgen --target web \
  --out-dir animator/crates/wasm/pkg \
  "${CARGO_TARGET_DIR:-animator/target}/wasm32-unknown-unknown/release/avengine_animator_wasm.wasm"
```

`pkg/` is generated output and gitignored. `wasm-bindgen` must be the CLI
matching the pinned crate (`0.2.130`).

## JS API (React)

```js
import init, { Animator } from "./pkg/avengine_animator_wasm.js";

await init(); // default fetches ./avengine_animator_wasm_bg.wasm
const animator = new Animator();

const loaded = JSON.parse(animator.load_json(jsonText)); // or load_ron(ronText)
if (!loaded.ok) handleError(loaded.error); // { ok:false, revision, error }
```

Every call below returns a JSON string; `JSON.parse` it. On success:

| Method | Success envelope |
| --- | --- |
| `new Animator()` | unloaded handle, `is_loaded() === false`, `revision() === 0` |
| `load_json(text)` / `load_ron(text)` | `{ ok: true, revision: 0 }` |
| `snapshot_json()` | `{ ok: true, revision, document }` |
| `apply_command_json(request)` | `{ ok: true, revision }` |
| `undo(baseRevision)` / `redo(baseRevision)` | `{ ok: true, revision }` |
| `sample_json(request)` | `{ ok: true, revision, sample }` |
| `sample_angle_json(request)` | `{ ok: true, revision, sample }` |
| `start_events_json(request)` | `{ ok: true, revision, batch }` |
| `advance_events_json(request)` | `{ ok: true, revision, batch }` |
| `diagnose_motion_json(request)` | `{ ok: true, revision, report }` |
| `mix_json(request)` | `{ ok: true, revision, sample }` |
| `crossfade_json(request)` | `{ ok: true, revision, sample }` |
| `retarget_json(request)` | `{ ok: true, revision, clip }` |
| `generate_breathing_json(request)` | `{ ok: true, revision, clip }` |
| `generate_walk_cycle_json(request)` | `{ ok: true, revision, clip }` |
| `export_json()` | `{ ok: true, revision, format: "json", document: "<pretty JSON text>" }` |
| `export_ron()` | `{ ok: true, revision, format: "ron", document: "<RON text>" }` |

- `load_json` / `load_ron` parse and validate through the schema crate and
  replace the store at revision `0`. A parse or validation failure keeps the
  previous document and revision.
- `apply_command_json` takes the canonical document wire request
  `{ base_revision, command }` (see `animator/README.md`). Stale revisions
  return `stale_revision` with `expected`/`actual`; schema failures return
  `invalid_document` with `variant`; malformed requests return `parse_error`.
- `undo` / `redo` take the JS revision number as a `base_revision` check and
  return the canonical success/failure envelope. `revision` stays unchanged
  on failure. Non-integer, negative or unsafe numbers return `invalid_argument`.
- `sample_json` takes `{ clip, pose, skin, time_s }` (same as runtime
  `SampleRequest`). Runtime failures return
  `{ ok:false, revision, error: { code:"sample_error", kind:"...", message, ... } }`
  where `kind` is the runtime `SampleError` tag (`unknown_clip`, `unknown_skin`,
  `unknown_pose`, `non_finite_time`, `invalid_constraint` with `constraint` and
  `reason`). `unsupported_constraint` remains as a serialized compatibility
  variant in the runtime and is no longer emitted; IK and transform constraints
  are solved by the shared runtime sampler.
- `sample_angle_json` takes `{ sample, preset, angle_deg }`, where `sample` is
  the ordinary `SampleRequest`, `preset` is a standalone
  `{ version: 1, clip, fade_fraction?, joints: [{ node, weight, min_deg, max_deg }] }`
  object and `angle_deg` is one scalar caller angle. It returns the same envelope
  as `sample_json`; the sample applies
  `clamp(angle_deg * weight, min_deg, max_deg)` degrees converted to radians on
  the listed nodes' fresh animated locals before the constraint pass, never
  accumulating. The optional `fade_fraction` (finite, `[0, 0.5]`; absent means
  `0`, while an explicit `null` is a `parse_error`) multiplies that offset by a
  smoothstep envelope that is `0` at both clip
  endpoints, ramps up over the first fraction and down over the last, and is `1`
  on the whole interior, using the same clamped/wrapped sample time as the
  sampler. `angle_deg === 0`, an empty `joints` list, a sampled clip
  other than `preset.clip` or a zero envelope factor returns a sample identical
  to `sample_json`.
  Failures return
  `{ ok:false, revision, error: { code:"sample_angle_error", kind:"...", message, ... } }`
  where `kind` is either a preset/angle tag (`unsupported_version`,
  `unknown_clip`, `non_finite_angle`, `non_finite_fade_fraction`,
  `fade_fraction_out_of_range`, `unknown_node`, `duplicate_node`,
  `non_finite_weight`, `weight_out_of_range`, `non_finite_limit`,
  `limit_out_of_range`, `inverted_limits`, `limits_not_enclosing_zero`) or an
  unchanged runtime `SampleError` tag. Malformed JSON, including unknown fields
  or missing ones, returns `parse_error`; the store, revision and history are
  never changed.
- `start_events_json` takes `{ clip, base_revision? }` and returns the runtime
  playback start batch at absolute time `0.0` (keys exactly at `0` once, sorted
  by `(occurrence_s, event_index)`). `advance_events_json` takes
  `{ clip, from_s, to_s, base_revision? }` and emits events over the absolute
  half-open interval `(from_s, to_s]`, including every loop wrap in one ordered
  batch; a non-looping clip clamps to `[0, duration_s]`. Both are read-only:
  they never mutate the document, change `revision` or add undo/redo history.
  The optional `base_revision` is checked against the store and returns
  canonical `stale_revision` (`expected`/`actual`) on mismatch, or
  `invalid_argument` when it is not a non-negative safe integer. Malformed
  requests return `parse_error`; runtime failures return
  `{ ok:false, revision, error:{ code:"playback_error", kind:"...", message, ... } }`
  where `kind` is the runtime `PlaybackError` tag (`non_finite_time`,
  `invalid_time_range`, `unknown_clip`, `invalid_clip_duration`,
  `invalid_event_time`, `event_limit_exceeded`, `advance_too_large`) with its
  structured fields and the unchanged revision.
- `diagnose_motion_json` takes `{ clip, pose?, skin, sample_count,
  contact_windows?, joint_limits?, thresholds?, base_revision? }` and returns the runtime
  `MotionDiagnosticsReport` under `report`: clip/looping/duration and sampling
  header, per-node velocity/acceleration peaks, component bounds and optional
  loop gap, explicit contact-window sliding diagnostics, local joint-limit
  deviations, and the bounded `issues` list with its `truncated` flag.
  `thresholds` is optional and each member is opt-in, using exactly the runtime
  `MotionIssueThresholds` names: `joint_break_units`, `loop_gap_units`,
  `loop_velocity_units_per_s`, `speed_units_per_s`, `rotation_rad_per_s`,
  `ground_y_units` and `ground_nodes`. Omitting it keeps the previous
  measurement-only report (`issues: []`, `truncated: false`) and cannot produce
  a threshold finding; without any threshold a finding appears only for an
  explicit contact tolerance that is exceeded. Unknown threshold members are
  rejected with `parse_error`, and so are non-finite limits and negative limits
  other than the signed `ground_y_units` world Y floor. `sample_count` is the
  inclusive uniform grid count (`3..=4096`); each contact window adds two
  sampler evaluations and the total must stay within `4096`. Like playback, it
  is read-only: it never mutates the
  document, changes `revision` or adds undo/redo history. The optional
  `base_revision` is checked against the store and returns canonical
  `stale_revision` (`expected`/`actual`) on mismatch, or `invalid_argument`
  when it is not a non-negative safe integer. Malformed requests (including
  unknown fields or non-finite numbers) return `parse_error`; runtime failures
  return `{ ok:false, revision, error:{ code:"motion_error", kind:"...",
  message, ... } }` where `kind` is the runtime `MotionDiagnosticsError` tag
  (`unknown_clip`, `unknown_skin`, `unknown_pose`, `invalid_sample_count`,
  `invalid_duration`, `sample_budget_exceeded`, `unknown_contact_node`,
  `invalid_contact_window`, `unknown_joint_limit_node`, `invalid_joint_limit`,
  `duplicate_joint_limit`, `invalid_issue_threshold`, `unknown_ground_node`,
  `sampling`) with its structured fields (for example
  `required_samples`/`max_samples`, `window_index`, `node` or `reason`) and the
  unchanged revision.
- `mix_json` takes `{ pose?, skin, layers, discrete_policy, base_revision? }`
  where each layer is `{ clip, time_s, weight, mode, mask? }`, `mode` is
  `override` or `additive`, and `discrete_policy` is `topmost_active_layer` or
  `bottommost_active_layer`. `crossfade_json` takes `{ from_clip, from_time_s,
  to_clip, to_time_s, blend, mask?, pose?, skin, discrete_policy,
  base_revision? }`. Success returns the shared runtime `Sample` (with
  `clip: null`, `time_s: 0.0`, and the request `pose`/`skin`), exactly the same
  shape and `StageSample` compatibility as `sample_json`. Both are read-only:
  they never mutate the document, change `revision` or add undo/redo history.
  The optional `base_revision` is checked against the store and returns
  canonical `stale_revision` (`expected`/`actual`) on mismatch, or
  `invalid_argument` when it is not a non-negative safe integer. Malformed
  requests return `parse_error`; runtime failures return `{ ok:false, revision,
  error:{ code:"mix_error", kind:"...", message, ... } }` where `kind` is the
  runtime `MixError` tag (`unknown_skin`, `unknown_pose`, `unknown_clip` with
  `layer`/`clip`, `unknown_mask` with `layer`/`mask`, `non_finite_time` or
  `invalid_weight` with `layer`, `invalid_blend`, `sampling` with nested
  `error`) and the unchanged revision.
- `retarget_json` takes `{ source, source_format, source_clip,
  target_clip, node_map, translation_scale, slot_map?, attachment_map?,
  mask_map?, speed?, amplitude?, mirror?, included_nodes?, target_stack?,
  base_revision? }`
  where `source` is external RON or JSON document
  text selected by `source_format` (`"ron"` or `"json"`). The current session
  document is the target and the explicit maps/scale follow the runtime
  `RetargetRequest` contract. The optional motion options are `speed`
  (`0.1..=4.0`, default `1.0`, dividing the clip duration and every transform,
  discrete and event key time), `amplitude` (`0.0..=2.0`, default `1.0`,
  scaling rest-relative motion deltas around the target rest pose), `mirror`
  (default `false`, negating horizontal translation and rotation deltas with no
  implicit side remapping) and `included_nodes` (default absent: full body;
  otherwise a non-empty, duplicate-free list of source joint ids that
  transfers only those transform tracks and drops attachment/draw-order
  tracks and events, and rejects a masked source clip). Omitting all four is
  byte-identical to the previous request shape. The optional `target_stack`
  decides what an enabled target modifier stack means: omitted keeps the strict
  rejection, `"live"` accepts it and returns a clip with no influence tracks so
  the target stack evaluates on it normally, and `"suppress"` accepts it and
  returns one zero influence key per target constraint id (disabled entries
  included), making the stack inert for that clip only. Neither mode mutates
  the document, its constraint flags or any other clip, and an empty target
  stack is a no-op. Success returns the editable typed `Clip` under
  `clip` plus `schema_version`, the minimum document `schema_version` the
  target must declare after inserting the clip (`2` when the clip carries
  influence tracks, otherwise the target's own version); a scratch document
  staged for preview must declare at least that value. The document, revision
  and history are unchanged (read-only preview).
  The optional `base_revision` returns canonical `stale_revision` on mismatch
  or `invalid_argument` for a non-integer, negative or unsafe number. Malformed
  requests return `parse_error`. Runtime and retarget failures return
  `{ ok:false, revision, error:{ code:"retarget_error", kind:"...", message,
  ... } }` where `kind` is the `RetargetError` tag (for example
  `invalid_source_document`, `unknown_source_node`, `unknown_target_node`,
  `duplicate_target_node`, `unmapped_track_node`, `unknown_source_slot`,
  `unmapped_attachment`, `unmapped_mask`, `mask_mismatch`, `degenerate_source_scale`,
  `non_finite_result`, `non_finite_speed`, `speed_out_of_range` with `speed`,
  `non_finite_amplitude`, `amplitude_out_of_range` with `amplitude`,
  `empty_included_nodes`, `duplicate_included_node`/`unknown_included_node` with
  `node`, `subset_mask_unsupported` with `mask`, `unsupported_influence_track`
  with `constraint` for nonzero keyed influence, `unsupported_constraint` with
  `document`/`constraint` for an enabled source entry that keeps a nonzero
  constant blend or an enabled target entry when `target_stack` is omitted, or
  `invalid_result`) plus its structured fields and unchanged revision. Insert the
  returned clip through the existing `replace_document` command to keep
  insertion as one undoable edit; preview performs no mutation or extra clip
  validation. A baked source clip (`schema_version` 2, the whole modifier stack
  still enabled, one track per constraint carrying a single zero key, mask
  cleared) is accepted: the tracks and their source-local constraint ids are
  left behind because every enabled entry is proven inert on that clip, so the
  returned `clip` has no `influence_tracks` member.
- `generate_breathing_json` takes `{ clip, name?, torso, duration_s,
  torso_translation_units, torso_rotation_rad, easing, base_revision? }` where
  `easing` is `{ control1: { x, y }, control2: { x, y } }`. It generates an
  editable looping breathing clip for the explicitly bound `torso` using the
  runtime procedural generator. Success returns the editable typed `Clip` under
  `clip`; the document, revision and history are unchanged (read-only preview).
- `generate_walk_cycle_json` takes `{ clip, name?, bindings: { left_leg,
  right_leg, left_arm, right_arm, torso? }, duration_s, leg_swing_rad,
  arm_swing_rad, torso_bob_units, phases: { leg_phase_offset_cycles,
  arm_phase_offset_cycles, torso_phase_offset_cycles }, easing,
  base_revision? }`. It generates an editable looping walk-cycle clip for the
  explicitly bound limbs and optional torso bob. Success and read-only preview
  semantics are the same as `generate_breathing_json`.
- Both procedural methods check the optional `base_revision` against the store
  and return canonical `stale_revision` (`expected`/`actual`) on mismatch, or
  `invalid_argument` when it is not a non-negative safe integer. Malformed
  requests (including unknown fields) return `parse_error`. Runtime generator
  failures return `{ ok:false, revision, error:{ code:"procedural_error",
  kind:"...", message, ... } }` where `kind` is the `ProceduralError` tag
  (`invalid_document`, `invalid_clip_id`, `duplicate_clip`,
  `unknown_binding_node` with `role`/`node`, `duplicate_binding` with
  `first`/`second`/`node`, `non_finite_parameter` with `parameter`,
  `invalid_duration` with `duration_s`, `parameter_out_of_range` with
  `parameter`/`value`/`min`/`max`, `invalid_easing` with `parameter`,
  `torso_bob_without_binding`, or `invalid_result`) plus its structured fields
  and unchanged revision. Roles serialize as `torso`, `left_leg`, `right_leg`,
  `left_arm` and `right_arm`. The returned clip is inserted through the existing
  `replace_document` command to keep insertion as one undoable edit.
- Any method called before a successful load returns
  `{ ok:false, revision:0, error:{ code:"not_loaded", message } }`.
- `export_json`/`export_ron` return the serialized document text inside
  `document`; pass it directly to `load_json`/`load_ron` on another handle to
  reimport.

React usage is a plain `useRef`/`useState` wrapper:

```js
const load = (text, ron = false) =>
  JSON.parse(ron ? animator.load_ron(text) : animator.load_json(text));
const playback = JSON.parse(
  animator.advance_events_json(
    JSON.stringify({ clip: "wave", from_s: 0, to_s: 2.5, base_revision: 0 }),
  ),
);
const edit = (revision, command) => {
  const response = JSON.parse(
    animator.apply_command_json(JSON.stringify({ base_revision: revision, command })),
  );
  if (!response.ok && response.error.code === "stale_revision") {
    // discard optimistic edits and reload from animator.snapshot_json()
  }
  return response;
};
const crossfade = JSON.parse(
  animator.crossfade_json(
    JSON.stringify({
      from_clip: "idle",
      from_time_s: 0.5,
      to_clip: "walk",
      to_time_s: 0.5,
      blend: 0.25,
      pose: null,
      skin: "default",
      discrete_policy: "topmost_active_layer",
      base_revision: 0,
    }),
  ),
);
```

Keep the `Animator` handle for the lifetime of the component (or app), not in
render state; recreate it on unmount. Vite/bundler users can serve `pkg/` as
static assets or import the ES module directly.

## Checks

Host tests cover the exact envelopes (`cargo test --manifest-path
animator/Cargo.toml`), including optional `diagnose_motion_json` issue
thresholds: exact runtime member names, old requests without `thresholds`, the
`issues`/`truncated` report fields, unknown threshold members and invalid
threshold values. The browser module can be exercised in Node after the
build above:

```sh
node animator/crates/wasm/tests/browser_acceptance.mjs \
  animator/crates/wasm/pkg \
  animator/editor/demo/orbit.json \
  animator/crates/schema/tests/fixtures/rig_v1.json \
  animator/crates/schema/tests/fixtures/rig_v1.ron
```

The script imports the generated ES module, initializes the WASM binary and
checks Orbit frame 18 pose, key edit, stale rejection, undo/redo and RON
reimport. It also exercises read-only motion diagnostics (`diagnose_motion_json`)
for peaks, bounds, loop gaps, contact slip, joint-limit violation, invalid
sample budget, structured errors, stale revisions and unchanged history. It
also loads the unmodified `rig_v1.json` and `rig_v1.ron` fixtures,
checks the idle t0 arm tip is within `0.001` of `ik_target` on both, and checks
the structured `sample_error` / `invalid_constraint` mapping. It also loads an
Orbit copy with event keys and checks `start_events_json` zero-time ties,
`advance_events_json` sorted ties and multiple loop wraps, stale/invalid
playback input envelopes, unchanged revision/snapshot and that playback adds no
undo history. It also checks `mix_json` override weights, additive layer
masks, both discrete policies, invalid weight structured errors, revision
checks and unchanged history, plus `crossfade_json` endpoints, midpoint,
invalid blend and unchanged history. It also checks `retarget_json` external
JSON/RON sources on distinct proportions with fractional keys, structured
stale/bad-map/enabled-constraint errors, unchanged revision/history during
preview, and insertion through `replace_document` with sampling, export and
undo. It also checks `generate_breathing_json` and `generate_walk_cycle_json`
typed looping clips, collision, unknown and duplicate bindings, stale/invalid
revision guards, structured errors, unchanged revision/snapshot during
previews, and insertion via `replace_document` with sampling, export and undo.
The two rig paths are optional arguments and default to the schema test
fixtures in this checkout.
