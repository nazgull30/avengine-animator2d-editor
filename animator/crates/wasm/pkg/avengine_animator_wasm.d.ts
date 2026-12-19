/* tslint:disable */
/* eslint-disable */

export interface DecodedWebp {
    width: number;
    height: number;
    rgba: Uint8Array;
}



/**
 * JS-facing handle around at most one Rust [`DocumentStore`].
 *
 * Construct with `new Animator()`, then load a validated document with
 * `loadJson` or `loadRon`. Every method returns a JSON string envelope.
 */
export class Animator {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Emit playback events over `(from_s, to_s]` for a `{ clip, from_s, to_s,
     * base_revision? }` JSON request. Read-only: the store, revision and
     * history are unchanged. Success returns `{ ok, revision, batch }`;
     * runtime failures return a `playback_error` envelope with the runtime
     * error `kind`.
     */
    advance_events_json(request_json: string): string;
    /**
     * Apply `{ base_revision, command }` JSON through the shared store.
     */
    apply_command_json(request_json: string): string;
    /**
     * Evaluate the shared runtime balance report for a sampled pose.
     *
     * The request is `{ clip?, pose?, skin?, time_s? }`. `clip` and
     * `time_s` are optional but must be supplied together. The runtime
     * sampler evaluates the full pose, including the modifier stack, and
     * `evaluate_balance` compares its center of mass with the authored
     * support region. Success returns `{ ok, revision, clip?, pose?, skin,
     * time_s, report }`; failures use a structured `balance_error` envelope
     * carrying the runtime error `kind` and message. Read-only: revision and
     * history are unchanged.
     */
    balance_json(request_json: string): string;
    /**
     * Resolve every user-defined contact and support point to document space.
     *
     * The request is `{ clip?, time_s? }`; the pair is optional but must be
     * supplied together. With both, points are resolved at that clip-local
     * time through the authored animation path (`sample_skeleton`, so before
     * the modifier stack and without an active skin); with neither, at the
     * authored base pose. Success returns `{ ok, revision, clip?, time_s?,
     * points }` with each point carrying `id`, `node`, `kind`, authored
     * `local` and evaluated `world` in rig units. Read-only: revision and
     * history are unchanged.
     */
    contact_points_json(request_json: string): string;
    /**
     * Report bounded temporal contact windows in clip seconds.
     *
     * The request is `{ clip, sample_count?, max_slide_units?, limit? }`.
     * `sample_count` is the uniform grid used for inference (default 64, valid
     * `3..=4096`), `max_slide_units` is the finite non-negative radius a point
     * may drift while staying in one window (default `0.0`, exact stationarity)
     * and `limit` bounds each returned list to `1..=256` (default 64).
     *
     * Windows come from two existing sources and are never invented: an
     * `explicit` window is one authored `foot_lock` interval that lies inside
     * the requested clip, and an `inferred` window is a maximal run of at least
     * two uniform samples in which one authored contact or support point stays
     * within `max_slide_units` of its run anchor, resolved through the shared
     * `sample_skeleton` and `contact_points_in` path. A node carrying an
     * authored `foot_lock` keeps only its explicit windows, so a contact point
     * never double-reports; its ids appear in that window's `points`. Entries
     * that cannot produce a window land in `unsupported` with reason
     * `out_of_clip_range` or `no_evidence` instead of a guessed interval.
     * Read-only: revision and history never change.
     */
    contact_windows_json(request_json: string): string;
    /**
     * Crossfade two clips with a `{ from_clip, from_time_s, to_clip,
     * to_time_s, blend, mask?, pose?, skin, discrete_policy, base_revision? }`
     * JSON request. Read-only: the store, revision and history are unchanged.
     * Success returns `{ ok, revision, sample }`; runtime failures return a
     * `mix_error` envelope with the runtime error `kind` and fields.
     */
    crossfade_json(request_json: string): string;
    /**
     * Diagnose evaluated mesh triangles for one clip with a `{ clip, pose?,
     * skin, sample_count, thresholds?, base_revision? }` JSON request.
     * Read-only: the store, revision and history are unchanged. Success
     * returns `{ ok, revision, report }`; the report carries bounded
     * `issues` with triangle indices and sample times plus complete counts and
     * a `truncated` flag. Runtime failures return a `mesh_error` envelope with
     * the runtime error `kind` and fields.
     */
    diagnose_mesh_triangles_json(request_json: string): string;
    /**
     * Diagnose motion for one clip with a `{ clip, pose?, skin, sample_count,
     * contact_windows?, joint_limits?, thresholds?, base_revision? }` JSON
     * request. Read-only: the store, revision and history are unchanged.
     * Success returns `{ ok, revision, report }`; the report always carries a
     * bounded `issues` list and a `truncated` flag, both empty/false unless a
     * threshold or an explicit contact tolerance applies. Runtime failures
     * return a `motion_error` envelope with the runtime error `kind` and
     * fields.
     */
    diagnose_motion_json(request_json: string): string;
    /**
     * Return the effective constraint evaluation order without sampling or
     * mutating anything.
     *
     * Success returns `{ ok, revision, order }` where `order` carries the
     * `parameter_driver` pre-pass in dependency order followed by the
     * document-ordered stack. The order is the sampler's own resolution, so a
     * document the sampler would reject for a duplicate writer or a driver
     * cycle returns `code: "sample_error"` with the unchanged revision.
     */
    evaluation_order_json(): string;
    /**
     * Export the current document as pretty-printed JSON in an envelope:
     * `{ ok, revision, format: "json", document: "<json text>" }`.
     */
    export_json(): string;
    /**
     * Export the current document as pretty-printed RON in an envelope:
     * `{ ok, revision, format: "ron", document: "<ron text>" }`.
     */
    export_ron(): string;
    /**
     * Generate an editable one-shot anticipation (preparatory motion) clip
     * for the current session document from `{ clip, name?, node,
     * duration_s, translation_units, rotation_rad, easing, base_revision? }`.
     * Read-only preview: the store, revision and history are unchanged; the
     * returned clip is an editable typed value. Success returns
     * `{ ok, revision, clip }`; runtime failures return a `procedural_error`
     * envelope with the runtime error `kind` and fields.
     */
    generate_anticipation_json(request_json: string): string;
    /**
     * Generate an editable breathing clip for the current session document
     * from `{ clip, name?, torso, duration_s, torso_translation_units,
     * torso_rotation_rad, easing, base_revision? }`. Read-only preview: the
     * store, revision and history are unchanged; the returned clip is an
     * editable typed value. Success returns `{ ok, revision, clip }`; runtime
     * failures return a `procedural_error` envelope with the runtime error
     * `kind` and fields.
     */
    generate_breathing_json(request_json: string): string;
    /**
     * Generate an editable one-shot follow-through (damped trailing motion)
     * clip for the current session document from `{ clip, name?, node,
     * duration_s, lead_stop_s, translation_units, rotation_rad, oscillations,
     * damping, easing, base_revision? }`. Read-only preview: the store,
     * revision and history are unchanged; the returned clip is an editable
     * typed value. Success returns `{ ok, revision, clip }`; runtime failures
     * return a `procedural_error` envelope with the runtime error `kind` and
     * fields.
     */
    generate_follow_through_json(request_json: string): string;
    /**
     * Generate an editable walk-cycle clip for the current session document
     * from `{ clip, name?, bindings, duration_s, leg_swing_rad,
     * arm_swing_rad, torso_bob_units, phases, easing, base_revision? }`.
     * Read-only preview: the store, revision and history are unchanged; the
     * returned clip is an editable typed value. Success returns
     * `{ ok, revision, clip }`; runtime failures return a `procedural_error`
     * envelope with the runtime error `kind` and fields.
     */
    generate_walk_cycle_json(request_json: string): string;
    /**
     * Whether a validated document is currently loaded.
     */
    is_loaded(): boolean;
    /**
     * Parse and validate a JSON document, replacing the loaded store on
     * success. A failed load leaves the existing store and revision untouched.
     */
    load_json(input: string): string;
    /**
     * Parse and validate a RON document, replacing the loaded store on
     * success. A failed load leaves the existing store and revision untouched.
     */
    load_ron(input: string): string;
    /**
     * Sample render-ready mesh drawables for an angle-modifier pose.
     *
     * The request is exactly `sample_angle_json`'s `{ sample, preset,
     * angle_deg }` object, so one pose drives both envelopes. The pose is
     * evaluated by the runtime angle modifier and its drawables come from the
     * production [`mesh_drawables`] helper on that evaluated sample, never
     * from a rest- or clip-only evaluation. Positions therefore already carry
     * the modifier's offsets, skinning and the attachment transform.
     *
     * Success returns `{ ok, revision, meshes }`; modifier or sampler failures
     * carry the unchanged revision and the same `sample_angle_error` envelope
     * as `sample_angle_json`, and unresolvable meshes return `mesh_error`.
     * Read-only: the store, revision and history are unchanged.
     */
    mesh_angle_json(request_json: string): string;
    /**
     * Sample render-ready mesh drawables for a crossfaded pose.
     *
     * The request is exactly `crossfade_json`'s `{ from_clip, from_time_s,
     * to_clip, to_time_s, blend, mask?, pose?, skin, discrete_policy,
     * base_revision? }` object. Geometry comes from the production runtime
     * [`mesh_drawables`] helper on the evaluated crossfade sample, so blended
     * world transforms reach the mesh without duplicating skinning in JS.
     *
     * Success returns `{ ok, revision, meshes }`; crossfade failures keep the
     * `mix_error` envelope and staged revisions, and unresolvable meshes return
     * `mesh_error`. Read-only: the store, revision and history are unchanged.
     */
    mesh_crossfade_json(request_json: string): string;
    /**
     * Sample the current document into render-ready mesh drawables.
     *
     * The request is an ordinary [`SampleRequest`]. Success returns
     * `{ ok, revision, meshes }` with one entry per visible mesh drawable in
     * the sample's back-to-front order, failures carry the unchanged revision.
     *
     * Each entry carries `slot`, `attachment`, `layer`, `draw_order`, `asset`,
     * `region`, `positions`, `uvs`, `indices` and the explicit
     * `position_space: "document"` and `uv_space: "region"` labels.
     * `positions` are document-space rig units, Y-up, already resolved by the
     * runtime `skin_mesh_slot` helper for rigid and weighted meshes, so a
     * renderer must not apply `attachment_world` again. `uvs` are
     * region-relative `0..=1` coordinates, Y down from the region's top-left,
     * and `indices` are flattened counter-clockwise triangle triples. Non-mesh
     * drawables are omitted; their existing wire format is unchanged.
     *
     * Read-only: the store, revision and history are unchanged. A sampling or
     * binding failure returns a `sample_error` or `mesh_error` envelope.
     */
    mesh_json(request_json: string): string;
    /**
     * Sample render-ready mesh drawables for a composed mix pose.
     *
     * The request is exactly `mix_json`'s `{ pose?, skin, layers,
     * discrete_policy, base_revision? }` object, so the mixed pose and its mesh
     * geometry come from one evaluation. Positions use the production runtime
     * [`mesh_drawables`] helper on the mix result, so blended locals reach the
     * geometry without a second sampler call.
     *
     * Success returns `{ ok, revision, meshes }`; mix failures keep the
     * `mix_error` envelope and staged revisions, and unresolvable meshes return
     * `mesh_error`. Read-only: the store, revision and history are unchanged.
     */
    mesh_mix_json(request_json: string): string;
    /**
     * Compose ordered clip layers with a `{ pose?, skin, layers,
     * discrete_policy, base_revision? }` JSON request. Each layer is `{ clip,
     * time_s, weight, mode, enabled?, mask? }`, where `enabled` defaults to
     * `true` and a disabled layer contributes nothing. Read-only: the store,
     * revision and history are unchanged. Success returns
     * `{ ok, revision, sample }`; runtime failures return a `mix_error`
     * envelope with the runtime error `kind` and fields.
     */
    mix_json(request_json: string): string;
    /**
     * Build the aggregated motion-quality report for one clip with a
     * `{ clip, pose?, skin, sample_count, contact_windows?, joint_limits?,
     * stretch_tolerances?, thresholds?, frame_rate?, arc_corner_ratio?,
     * mesh?, collisions?, balance?, exceptions?, base_revision? }` JSON
     * request. Read-only: the store, revision and history are unchanged.
     *
     * The wrapper never invents evidence. It reuses `diagnose_motion` for the
     * motion categories and, only when the request opts in, measures mesh
     * distortion with `diagnose_mesh_triangles`, posed collisions with
     * `mesh_self_intersections` and per-sample balance with
     * `evaluate_balance` on the same uniform grid. A document without mesh
     * attachments or support points supplies an empty series, so the
     * aggregation reports that check as `unavailable` instead of clean. Every
     * check states whether it was measured, not configured, not applicable or
     * unavailable.
     *
     * Success returns `{ ok, revision, report }`, where `report` carries one
     * row per check, findings ordered by time and bounded by
     * [`avengine_animator_runtime::MAX_MOTION_REPORT_FINDINGS`], the affected
     * frames and the truncation flags. Runtime motion and mesh failures keep
     * their `motion_error` and `mesh_error` envelopes; an invalid aggregation
     * member returns a `report_error` envelope with the runtime error `kind`.
     */
    motion_report_json(request_json: string): string;
    /**
     * Create an unloaded handle. Load a document before sampling or editing.
     */
    constructor();
    /**
     * Diagnose pose defects for one clip with a serialized runtime
     * [`avengine_animator_runtime::PoseDiagnosticRequest`]: `{ clip, pose,
     * skin, sample_count, thresholds?, intersections?, clipping? }`. The
     * shared runtime decides what a defect is, so this adapter adds no
     * geometry. Read-only: the store, revision and history are unchanged.
     * Success returns `{ ok, revision, report }` carrying the shared
     * `PoseDiagnosticReport` with complete counts, stable ids and at most
     * [`avengine_animator_runtime::MAX_POSE_DIAGNOSTIC_FINDINGS`] findings plus
     * its `truncated` flag. Malformed requests return `parse_error`; runtime
     * failures return a `pose_error` envelope with the runtime error `kind`
     * and fields.
     */
    pose_diagnostics_json(request_json: string): string;
    /**
     * Preview deterministic motion variants of the loaded document.
     *
     * Input is `{ request, times_s?, nodes? }`; `request` is the closed
     * `MotionVariantsRequest`. Read-only: the store, revision and history stay
     * unchanged. Each variant reports its derived seed, offsets and support
     * drift, plus the local transforms a bake would write at every requested
     * `time_s` (bounded and filtered by `nodes`, which defaults to the offset
     * channels). Failures return a `motion_variant_error` body with the
     * runtime error `kind` and fields.
     */
    preview_motion_variants_json(request_json: string): string;
    /**
     * Redo the last undone mutation if `base_revision` matches.
     */
    redo(base_revision: number): string;
    /**
     * Retarget one clip from external RON/JSON source content onto the
     * current session document. Read-only preview: the store, revision and
     * history are unchanged; the returned clip is an editable typed value.
     * Success returns `{ ok, revision, clip }`; runtime failures return a
     * `retarget_error` envelope with the runtime error `kind` and fields.
     */
    retarget_json(request_json: string): string;
    /**
     * Current authoritative revision, or `0` while unloaded.
     */
    revision(): number;
    /**
     * Apply one landmark rig as one atomic, revision-checked, undoable batch.
     *
     * The request is the preview request plus a required `base_revision`.
     * Only nodes inside `selection` (every node when it is empty), their slot
     * bindings and constraints that name only selected nodes are written,
     * through the existing `AddNode`, `SetNodePose`, `SetSlotBone` and
     * `AddConstraint`/`UpdateConstraint` commands joined into one batch. A
     * `stale_revision` refusal leaves the document, revision and history
     * untouched; locked nodes are preserved and reported in the echoed plan.
     */
    rig_from_landmarks_apply_json(request_json: string): string;
    /**
     * Preview one opt-in auto-rig from confirmed or inferred landmarks.
     *
     * The request is `{ anchors, links?, slots?, constraints?, locked?,
     * selection? }`. `anchors` are `{ id, x, y, rotation_rad?, scale? }` in
     * document space; with no `links`, parent links are inferred from the
     * shared joint-role vocabulary and the document's single root. The reply
     * is `{ ok, revision, plan }` where `plan` carries parent-first nodes with
     * their pivots, rest transforms, lengths, create/update/preserve action and
     * selection, plus slot bindings, constraints and omissions. Read-only: the
     * document, revision and both history stacks never change.
     */
    rig_from_landmarks_preview_json(request_json: string): string;
    /**
     * Propose one landmark per assembled layer, read-only and opt-in.
     *
     * The request is `{ hints?, max_distance?, tie_epsilon?, limit? }`. Layers
     * are the document's slots in document order: a layer is the slot id, its
     * name is the slot name or its default attachment's name, and its placement
     * is the reference-pose anchor of that attachment's pivot. Landmarks are the
     * skeleton nodes as the authored rest pose places them, so no clip, sample
     * time or packed cell is read. `max_distance` is the finite non-negative
     * radius geometry may propose inside and defaults to `0.0`, which disables
     * the geometry tier until the caller opts in. `limit` bounds each returned
     * list to `1..=256` (default 64) while totals stay complete.
     *
     * `hints` are explicit layer-to-landmark assignments; a persisted slot
     * annotation role `landmark:<node id>` supplies the same evidence, and a
     * request hint wins over an annotation. A hint naming an unknown layer or
     * landmark, repeating a layer, or touching a locked attachment or a locked
     * bone is refused in `rejected_hints` instead of being silently applied.
     * Ties are reported in `ambiguous` with stable node ids and never settled by
     * table or input order. Read-only: revision and history never change.
     */
    rig_landmark_proposals_json(request_json: string): string;
    /**
     * Return a compact, bounded, deterministic rig summary without mutation.
     *
     * The request is `{ limit? }` with closed members; `limit` bounds each
     * returned list to 1..=256 entries (default 64). `roles` lists every
     * annotation role assignment sorted by role label then `ObjectRef`;
     * `symmetric_pairs` lists explicit pairs in document order; `chains` lists
     * maximal root-to-leaf kinematic chains in depth-first sibling order;
     * `secondary_chains` lists the chains that carry no authored contact or
     * support point, so follow-through appendages separate from load-bearing
     * limbs; `contact_chains` lists each authored point with the structural
     * root-to-node chain it terminates, which is rig structure and never a
     * clip time interval; `role_hints` suggests a role, side,
     * rank, basis and fixed confidence for skeleton nodes that carry no
     * annotation role, and `ambiguous_role_hints` reports nodes whose id or
     * name fits two different roles instead of choosing one; `unknown` lists
     * skeleton nodes with no annotation role in skeleton array order, so a
     * node there that appears in neither hint list is unsupported. Each list
     * reports its complete total and one shared `truncated` flag says whether
     * any list was cut. Authored annotations always win over a hint. Read-only:
     * revision and history never change.
     */
    rig_summary_json(request_json: string): string;
    /**
     * Return a node's effective `rotation_limit` entries without sampling or
     * mutating anything.
     *
     * The request is `{ node, clip?, time_s?, rotation_rad? }`. `clip` and
     * `time_s` must appear together and select the clip-local time whose keyed
     * influence applies; omitting both reports the static influence a sample
     * without a clip resolves. `rotation_rad` is an optional raw authored local
     * angle: when present every entry reports `accepts`, the sampler's own
     * full-turn-aware verdict for that angle, so a caller never reimplements
     * the predicate.
     *
     * Success returns `{ ok, revision, node, clip?, time_s?, rotation_rad?,
     * limits }` where each entry carries the authored `min_rad..=max_rad` in
     * radians, `document_index`, `enabled`, the resolved `influence`, `keyed`,
     * `span_inside_one_turn` and `enforced`. Read-only: the store, revision and
     * history are unchanged. An unknown node yields an empty `limits` list,
     * and a request that names only one of `clip`/`time_s` fails with
     * `invalid_argument` at the unchanged revision.
     */
    rotation_limits_json(request_json: string): string;
    /**
     * Sample the current document and apply one standalone additive pose-angle
     * modifier preset with a `{ sample, preset, angle_deg }` JSON request.
     *
     * `sample` is an ordinary [`SampleRequest`], `preset` is a standalone
     * `{ version: 1, clip, joints: [{ node, weight, min_deg, max_deg }] }`
     * object and `angle_deg` is the one caller angle driving every listed
     * joint. Read-only: the store, revision and history are unchanged.
     *
     * Success returns the `sample_json` envelope `{ ok, revision, sample }`;
     * failures carry the unchanged revision and a `sample_angle_error` code
     * with the modifier or sampler error `kind` and fields.
     */
    sample_angle_json(request_json: string): string;
    /**
     * Sample the current document with a `SampleRequest` JSON object.
     *
     * Success returns `{ ok, revision, sample }`; failures carry the unchanged
     * store revision and a `sample_error` code with the runtime error `kind`.
     */
    sample_json(request_json: string): string;
    /**
     * Return `{ ok, revision, document }` for the current validated document.
     */
    snapshot_json(): string;
    /**
     * Emit playback start events for a `{ clip, base_revision? }` JSON
     * request. Read-only: the store, revision and history are unchanged.
     * Success returns `{ ok, revision, batch }`; runtime failures return a
     * `playback_error` envelope with the runtime error `kind`.
     */
    start_events_json(request_json: string): string;
    /**
     * Inspect explicit symmetric pairs and resolve one optional target without
     * mutation.
     *
     * The request is `{ target?, suffixes?, candidates?, limit? }` with closed
     * members. `limit` bounds the explicit pair list to 1..=256 entries
     * (default 64) and reports `total_pairs` plus `truncated`. Each suffix is
     * `{ from, to }`; at most 32 suffix pairs and 256 explicit candidate
     * references are accepted. When `target` is present its identity must
     * resolve in the document, and `resolution` reports `status`, `source`,
     * `counterpart` and `candidates`. An explicit pair always wins; otherwise
     * `candidates` and suffix-inferred references form one pool filtered to
     * existing objects, sorted and deduplicated by `ObjectRef` order, so one
     * survivor is `inferred`, two or more are `ambiguous` in deterministic
     * order and none is `unpaired`. Read-only: the store, revision and history
     * never change.
     */
    symmetry_json(request_json: string): string;
    /**
     * Undo the last accepted mutation if `base_revision` matches.
     */
    undo(base_revision: number): string;
}

/**
 * Decode one static WebP buffer into dimensions and straight RGBA8 bytes.
 *
 * Returns `{ width, height, rgba }` on success. Invalid, animated, truncated
 * or oversized inputs throw an `Error` whose `code` property is the stable
 * [`ImageDecodeError::code`] value.
 */
export function decode_webp(bytes: Uint8Array | number[]): DecodedWebp;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_animator_free: (a: number, b: number) => void;
    readonly animator_advance_events_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_apply_command_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_balance_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_contact_points_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_contact_windows_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_crossfade_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_diagnose_mesh_triangles_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_diagnose_motion_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_evaluation_order_json: (a: number) => [number, number];
    readonly animator_export_json: (a: number) => [number, number];
    readonly animator_export_ron: (a: number) => [number, number];
    readonly animator_generate_anticipation_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_generate_breathing_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_generate_follow_through_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_generate_walk_cycle_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_is_loaded: (a: number) => number;
    readonly animator_load_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_load_ron: (a: number, b: number, c: number) => [number, number];
    readonly animator_mesh_angle_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_mesh_crossfade_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_mesh_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_mesh_mix_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_mix_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_motion_report_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_new: () => number;
    readonly animator_pose_diagnostics_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_preview_motion_variants_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_redo: (a: number, b: number) => [number, number];
    readonly animator_retarget_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_revision: (a: number) => number;
    readonly animator_rig_from_landmarks_apply_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_rig_from_landmarks_preview_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_rig_landmark_proposals_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_rig_summary_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_rotation_limits_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_sample_angle_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_sample_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_snapshot_json: (a: number) => [number, number];
    readonly animator_start_events_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_symmetry_json: (a: number, b: number, c: number) => [number, number];
    readonly animator_undo: (a: number, b: number) => [number, number];
    readonly decode_webp: (a: number, b: number) => [number, number, number];
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
