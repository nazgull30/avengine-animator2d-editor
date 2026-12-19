import type {
  AdvanceEventsRequest,
  BalanceEnvelope,
  BalanceRequest,
  AnticipationRequest,
  ApplyRequest,
  BreathingRequest,
  Command,
  ContactPointsEnvelope,
  ContactWindowsEnvelope,
  CrossfadeRequest,
  ExportEnvelope,
  FailureEnvelope,
  FollowThroughRequest,
  GeneratedClipResult,
  KeyframeEdit,
  KeyframeTarget,
  LoadEnvelope,
  MeshEnvelope,
  MeshTriangleDiagnosticsEnvelope,
  MeshTriangleDiagnosticsRequest,
  MeshTriangleDiagnosticsResult,
  MixEnvelope,
  MixRequest,
  MixResult,
  MotionDiagnosticsEnvelope,
  MotionDiagnosticsRequest,
  MotionDiagnosticsResult,
  MotionReportEnvelope,
  MotionReportRequest,
  MotionReportResult,
  EffectiveRotationLimitsEnvelope,
  MoveKeyframeCommand,
  LandmarkProposalsEnvelope,
  RigFromLandmarksEnvelope,
  RigSummaryEnvelope,
  MoveKeyframeTarget,
  MutationEnvelope,
  PlaybackEnvelope,
  PlaybackResult,
  PoseDiagnosticsEnvelope,
  PoseDiagnosticsResult,
  PoseDiagnosticRequest,
  ProceduralEnvelope,
  RemoveKeyframeCommand,
  RetargetEnvelope,
  RetargetRequest,
  RetargetResult,
  SampleEnvelope,
  SetKeyframeCommand,
  StartEventsRequest,
  EvaluationOrderEnvelope,
  WalkCycleRequest,
  WireError,
} from "./commands";
import {
  createBackendAnimator,
  ensureAnimatorRuntime,
  type BackendAnimator,
  type InitInput,
} from "./runtime";
import {
  planStagedCommands,
  previewCommand,
  previewVariants,
  type PreviewEnvelope,
  type StagedPlan,
  type VariantPreviewEnvelope,
  type VariantRequest,
} from "./preview";
import type {
  AnimDocument,
  EffectiveRotationLimits,
  EffectiveRotationLimitsRequest,
  LandmarkProposals,
  LandmarkProposalsRequest,
  RigFromLandmarksRequest,
  RigFromLandmarksResult,
  RigSummary,
  RigSummaryRequest,
  ExportFormat,
  ExportResult,
  BalanceReport,
  MeshDraw,
  Sample,
  SampleRequest,
  Snapshot,
  ConstraintEvaluationOrder,
  ContactPointsRequest,
  ContactPointsResult,
  ContactWindowsRequest,
  ContactWindowsResult,
} from "./types";

// Companion file only; never included in an AnimDocument or its history.
export type AnglePreset = {
  version: 1;
  clip: string;
  fade_fraction?: number;
  joints: { node: string; weight: number; min_deg: number; max_deg: number }[];
};

export type SessionErrorCode =
  | "stale_revision"
  | "invalid_argument"
  | "unknown_id"
  | "invalid_document"
  | "parse_error"
  | "unsupported_schema_version"
  | "not_loaded"
  | "sample_error"
  | "mesh_error"
  | "pose_error"
  | "playback_error"
  | "motion_error"
  | "mix_error"
  | "retarget_error"
  | "procedural_error"
  | "balance_error"
  | "disposed"
  | "invalid_response";

export type SessionErrorDetails = {
  revision: number;
  expected?: number;
  actual?: number;
  variant?: string;
  kind?: string;
  /** Structured field name for validation rejections; never reworded. */
  field?: string;
  clip?: string;
  skin?: string;
  pose?: string;
  mask?: string;
  layer?: number;
  sample_count?: number;
  min_samples?: number;
  max_samples?: number;
  duration_s?: number;
  required_samples?: number;
  window_index?: number;
  limit_index?: number;
  node?: string;
  reason?: string;
  document?: string;
  constraint?: string;
  source?: string;
  target?: string;
  attachment?: string;
  slot?: string;
  component?: string;
  channel?: string;
  sampling?: WireError;
  role?: string;
  first?: string;
  second?: string;
  parameter?: string;
  value?: number;
  min?: number;
  max?: number;
};

/** Revision-aware failure raised by a session call. */
export class SessionError extends Error {
  readonly code: SessionErrorCode;
  readonly revision: number;
  readonly expected?: number;
  readonly actual?: number;
  readonly variant?: string;
  readonly kind?: string;
  readonly field?: string;
  readonly clip?: string;
  readonly skin?: string;
  readonly pose?: string;
  readonly mask?: string;
  readonly layer?: number;
  readonly sample_count?: number;
  readonly min_samples?: number;
  readonly max_samples?: number;
  readonly duration_s?: number;
  readonly required_samples?: number;
  readonly window_index?: number;
  readonly limit_index?: number;
  readonly node?: string;
  readonly reason?: string;
  readonly document?: string;
  readonly constraint?: string;
  readonly source?: string;
  readonly target?: string;
  readonly attachment?: string;
  readonly slot?: string;
  readonly component?: string;
  readonly channel?: string;
  readonly sampling?: WireError;
  readonly role?: string;
  readonly first?: string;
  readonly second?: string;
  readonly parameter?: string;
  readonly value?: number;
  readonly min?: number;
  readonly max?: number;

  constructor(
    code: SessionErrorCode,
    message: string,
    details: SessionErrorDetails,
  ) {
    super(message);
    this.name = "SessionError";
    this.code = code;
    this.revision = details.revision;
    if (details.expected !== undefined) this.expected = details.expected;
    if (details.actual !== undefined) this.actual = details.actual;
    if (details.variant !== undefined) this.variant = details.variant;
    if (details.kind !== undefined) this.kind = details.kind;
    if (details.field !== undefined) this.field = details.field;
    if (details.clip !== undefined) this.clip = details.clip;
    if (details.skin !== undefined) this.skin = details.skin;
    if (details.pose !== undefined) this.pose = details.pose;
    if (details.mask !== undefined) this.mask = details.mask;
    if (details.layer !== undefined) this.layer = details.layer;
    if (details.sample_count !== undefined) this.sample_count = details.sample_count;
    if (details.min_samples !== undefined) this.min_samples = details.min_samples;
    if (details.max_samples !== undefined) this.max_samples = details.max_samples;
    if (details.duration_s !== undefined) this.duration_s = details.duration_s;
    if (details.required_samples !== undefined) {
      this.required_samples = details.required_samples;
    }
    if (details.window_index !== undefined) this.window_index = details.window_index;
    if (details.limit_index !== undefined) this.limit_index = details.limit_index;
    if (details.node !== undefined) this.node = details.node;
    if (details.role !== undefined) this.role = details.role;
    if (details.first !== undefined) this.first = details.first;
    if (details.second !== undefined) this.second = details.second;
    if (details.parameter !== undefined) this.parameter = details.parameter;
    if (details.value !== undefined) this.value = details.value;
    if (details.min !== undefined) this.min = details.min;
    if (details.max !== undefined) this.max = details.max;
    if (details.reason !== undefined) this.reason = details.reason;
    if (details.document !== undefined) this.document = details.document;
    if (details.constraint !== undefined) this.constraint = details.constraint;
    if (details.source !== undefined) this.source = details.source;
    if (details.target !== undefined) this.target = details.target;
    if (details.attachment !== undefined) this.attachment = details.attachment;
    if (details.slot !== undefined) this.slot = details.slot;
    if (details.component !== undefined) this.component = details.component;
    if (details.channel !== undefined) this.channel = details.channel;
    if (details.sampling !== undefined) this.sampling = details.sampling;
  }
}

function parseEnvelope<T>(text: string, revision: number): T {
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    throw new SessionError(
      "invalid_response",
      "WASM adapter returned unreadable JSON",
      { revision, kind: error instanceof Error ? error.message : undefined },
    );
  }
}

function fromFailure(failure: FailureEnvelope): SessionError {
  const error: WireError = failure.error;
  const details: SessionErrorDetails = {
    revision: failure.revision,
    expected: typeof error.expected === "number" ? error.expected : undefined,
    actual: typeof error.actual === "number" ? error.actual : undefined,
    variant: typeof error.variant === "string" ? error.variant : undefined,
    kind: typeof error.kind === "string" ? error.kind : undefined,
  };
  for (const key of [
    "clip",
    "skin",
    "pose",
    "mask",
    "node",
    "role",
    "first",
    "second",
    "parameter",
    "reason",
    "document",
    "constraint",
    "source",
    "target",
    "attachment",
    "slot",
    "component",
    "channel",
    "field",
  ] as const) {
    if (typeof error[key] === "string") details[key] = error[key];
  }
  for (const key of [
    "layer",
    "sample_count",
    "min_samples",
    "max_samples",
    "duration_s",
    "required_samples",
    "window_index",
    "limit_index",
    "value",
    "min",
    "max",
  ] as const) {
    if (typeof error[key] === "number") details[key] = error[key];
  }
  if (typeof error.error === "object" && error.error !== null) {
    details.sampling = error.error as WireError;
  }
  return new SessionError(
    error.code as SessionErrorCode,
    error.message ?? error.code,
    details,
  );
}

/**
 * One session owns exactly one WASM Animator and therefore one Rust
 * DocumentStore. All validation, edits, history and sampling stay in Rust.
 */
export class AnimatorSession {
  private backend: BackendAnimator | null;
  private disposedRevision = 0;

  constructor(backend: BackendAnimator) {
    this.backend = backend;
  }

  get disposed(): boolean {
    return this.backend === null;
  }

  get loaded(): boolean {
    return this.alive().is_loaded();
  }

  get revision(): number {
    return this.alive().revision();
  }

  private alive(): BackendAnimator {
    if (!this.backend) {
      throw new SessionError("disposed", "Animator session has been disposed", {
        revision: this.disposedRevision,
      });
    }
    return this.backend;
  }

  private revisionOrZero(): number {
    return this.backend ? this.backend.revision() : this.disposedRevision;
  }

  private mutation(envelope: string): number {
    return this.mutationWithMetrics(envelope).revision;
  }

  private mutationWithMetrics(envelope: string): {
    revision: number;
    metrics: Record<string, unknown>[];
  } {
    const response = parseEnvelope<MutationEnvelope>(
      envelope,
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return { revision: response.revision, metrics: response.metrics ?? [] };
  }

  /** Parse, validate and replace the document at revision 0. */
  loadJson(text: string): number {
    return this.load(text, "json");
  }

  /** Parse, validate and replace the document at revision 0. */
  loadRon(text: string): number {
    return this.load(text, "ron");
  }

  load(text: string, format: ExportFormat): number {
    const backend = this.alive();
    const revision = this.revisionOrZero();
    const envelope =
      format === "ron" ? backend.load_ron(text) : backend.load_json(text);
    const response = parseEnvelope<LoadEnvelope>(envelope, revision);
    if (!response.ok) throw fromFailure(response);
    return response.revision;
  }

  /** Current typed snapshot; revision and document come from one WASM call. */
  snapshot(): Snapshot {
    const backend = this.alive();
    const response = parseEnvelope<
      { ok: true; revision: number; document: AnimDocument } | FailureEnvelope
    >(backend.snapshot_json(), this.revisionOrZero());
    if (!response.ok) throw fromFailure(response);
    return { revision: response.revision, document: response.document };
  }

  /**
   * Effective constraint evaluation order: the dependency-ordered
   * `parameter_driver` pre-pass, then the document-ordered stack. Reuses the
   * sampler's own resolution; never mutates the store or revision.
   */
  evaluationOrder(): ConstraintEvaluationOrder {
    const backend = this.alive();
    const response = parseEnvelope<EvaluationOrderEnvelope>(
      backend.evaluation_order_json(),
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return response.order;
  }

  /**
   * Effective `rotation_limit` entries for one node, in document order.
   *
   * Reuses the sampler's own intervals, influence resolution and full-turn
   * acceptance predicate; never mutates the store, revision or history. With a
   * `clip` and `time_s` the keyed influence of that clip-local time applies;
   * without them the reading is static. An optional `rotation_rad` reports the
   * sampler's `accepts` verdict for that raw authored angle on every entry.
   */
  effectiveRotationLimits(
    request: EffectiveRotationLimitsRequest,
  ): EffectiveRotationLimits {
    const backend = this.alive();
    const response = parseEnvelope<EffectiveRotationLimitsEnvelope>(
      backend.rotation_limits_json(JSON.stringify(request)),
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return {
      node: response.node,
      clip: response.clip,
      time_s: response.time_s,
      rotation_rad: response.rotation_rad,
      limits: response.limits,
    };
  }

  /**
   * Every user-defined contact and support point resolved to document space
   * for the current document, or for one clip and time. Read-only; reuses the
   * WASM adapter's resolution and never mutates the store or revision.
   */
  contactPoints(request: ContactPointsRequest = {}): ContactPointsResult {
    const backend = this.alive();
    const response = parseEnvelope<ContactPointsEnvelope>(
      backend.contact_points_json(JSON.stringify(request)),
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return {
      clip: response.clip,
      time_s: response.time_s,
      points: response.points,
    };
  }

  /**
   * Compact deterministic rig summary: sorted role assignments, explicit
   * symmetric pairs, kinematic chains, secondary chains, contact intervals,
   * derived role hints with ambiguous ones reported separately, and
   * unannotated skeleton nodes, each bounded by `limit`. Read-only; reuses the
   * WASM adapter's ordering.
   */
  rigSummary(request: RigSummaryRequest = {}): RigSummary {
    const backend = this.alive();
    const response = parseEnvelope<RigSummaryEnvelope>(
      backend.rig_summary_json(JSON.stringify(request)),
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return {
      roles: response.roles,
      total_roles: response.total_roles,
      symmetric_pairs: response.symmetric_pairs,
      total_symmetric_pairs: response.total_symmetric_pairs,
      chains: response.chains,
      total_chains: response.total_chains,
      secondary_chains: response.secondary_chains,
      total_secondary_chains: response.total_secondary_chains,
      contact_chains: response.contact_chains,
      total_contact_chains: response.total_contact_chains,
      role_hints: response.role_hints,
      total_role_hints: response.total_role_hints,
      ambiguous_role_hints: response.ambiguous_role_hints,
      total_ambiguous_role_hints: response.total_ambiguous_role_hints,
      unknown: response.unknown,
      total_unknown: response.total_unknown,
      truncated: response.truncated,
    };
  }

  /**
   * Read-only landmark proposals for the current document, one per layer.
   *
   * A layer is one draw slot in document order and a landmark is a skeleton
   * node in the authored rest pose, so no clip, sample time or packed cell is
   * ever read as a placement. Name and role evidence always apply; geometry
   * stays off until `max_distance` names a positive radius in rig units.
   * Explicit hints win over persisted `landmark:<node>` slot annotations, and
   * an unknown, repeated or locked assignment is reported as refused instead
   * of being applied. Never mutates the store, revision or history.
   */
  landmarkProposals(
    request: LandmarkProposalsRequest = {},
  ): LandmarkProposals {
    const backend = this.alive();
    const response = parseEnvelope<LandmarkProposalsEnvelope>(
      backend.rig_landmark_proposals_json(JSON.stringify(request)),
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return {
      proposals: response.proposals,
      total_proposals: response.total_proposals,
      ambiguous: response.ambiguous,
      total_ambiguous: response.total_ambiguous,
      missing: response.missing,
      total_missing: response.total_missing,
      rejected_hints: response.rejected_hints,
      total_rejected_hints: response.total_rejected_hints,
      truncated: response.truncated,
    };
  }

  /**
   * Read-only auto-rig preview from confirmed or inferred landmarks.
   *
   * `anchors` are the confirmed landmarks in document space and optional
   * `links` confirm their parents; without links the planner infers parent
   * chains from the shared joint-role vocabulary and joins each chain to the
   * document's single root. The reply is the exact parent-first plan an apply
   * would commit: pivots, rest transforms, lengths, create/update/preserve
   * actions, per-chain selection, slot bindings, constraints and omissions.
   * The document, revision and both history stacks never change.
   */
  rigFromLandmarksPreview(
    request: RigFromLandmarksRequest,
  ): RigFromLandmarksResult {
    const backend = this.alive();
    const response = parseEnvelope<RigFromLandmarksEnvelope>(
      backend.rig_from_landmarks_preview_json(JSON.stringify(request)),
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return { revision: response.revision, plan: response.plan };
  }

  /**
   * Apply one landmark auto-rig as one atomic, revision-checked, undoable batch.
   *
   * The request must carry `base_revision`; a stale revision leaves the
   * document, revision and history untouched. Locked joints are preserved and
   * reported in the echoed plan, and an explicitly empty `selection` is refused
   * instead of widening to every chain.
   */
  rigFromLandmarksApply(
    request: RigFromLandmarksRequest,
  ): RigFromLandmarksResult {
    const backend = this.alive();
    const response = parseEnvelope<RigFromLandmarksEnvelope>(
      backend.rig_from_landmarks_apply_json(JSON.stringify(request)),
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return { revision: response.revision, plan: response.plan };
  }

  /**
   * Bounded temporal contact windows for one clip: authored `foot_lock`
   * intervals stay explicit and stationary authored contact/support points
   * become inferred windows, while entries without evidence are reported as
   * unsupported. Read-only; revision and history never change.
   */
  contactWindows(request: ContactWindowsRequest): ContactWindowsResult {
    const backend = this.alive();
    const response = parseEnvelope<ContactWindowsEnvelope>(
      backend.contact_windows_json(JSON.stringify(request)),
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    const { ok: _ok, revision: _revision, ...result } = response;
    return result;
  }

  /** Sample the current document; never mutates the store or revision. */
  sample(request: SampleRequest): Sample {
    const backend = this.alive();
    const response = parseEnvelope<SampleEnvelope>(
      backend.sample_json(JSON.stringify(request)),
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return response.sample;
  }

  /**
   * Sample render-ready mesh geometry; never mutates the store or revision.
   *
   * Positions come back in document rig units (Y-up) already skinned, so the
   * caller must not apply the slot attachment world again. UVs are
   * region-relative 0..=1 and `region` selects the source texture frame.
   */
  mesh(request: SampleRequest): MeshDraw[] {
    return this.meshEnvelope(this.alive().mesh_json(JSON.stringify(request)));
  }

  /**
   * Mesh geometry for an angle-modifier pose; never mutates the store.
   *
   * The same `{ sample, preset, angle_deg }` object is an exact
   * `sampleAngle` request, so geometry follows that evaluated pose. See `mesh`
   * for the coordinate spaces.
   */
  meshAngle(sample: SampleRequest, preset: AnglePreset, angle_deg: number): MeshDraw[] {
    return this.meshEnvelope(
      this.alive().mesh_angle_json(JSON.stringify({ sample, preset, angle_deg })),
    );
  }

  /**
   * Mesh geometry for a composed mix pose; never mutates the store.
   *
   * The request is an exact `mix` request, so geometry follows the mix result.
   */
  meshMix(request: MixRequest): MeshDraw[] {
    return this.meshEnvelope(this.alive().mesh_mix_json(JSON.stringify(request)));
  }

  /**
   * Mesh geometry for a crossfaded pose; never mutates the store.
   *
   * The request is an exact `crossfade` request, so geometry follows the blend.
   */
  meshCrossfade(request: CrossfadeRequest): MeshDraw[] {
    return this.meshEnvelope(this.alive().mesh_crossfade_json(JSON.stringify(request)));
  }

  private meshEnvelope(envelope: string): MeshDraw[] {
    const response = parseEnvelope<MeshEnvelope>(envelope, this.revisionOrZero());
    if (!response.ok) throw fromFailure(response);
    return response.meshes;
  }

  sampleAngle(sample: SampleRequest, preset: AnglePreset, angle_deg: number): Sample {
    const backend = this.alive();
    const response = parseEnvelope<SampleEnvelope>(
      backend.sample_angle_json(JSON.stringify({ sample, preset, angle_deg })),
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return response.sample;
  }

  /** Emit playback start events at absolute time 0; never mutates history. */
  startEvents(request: StartEventsRequest): PlaybackResult {
    return this.playback(
      this.alive().start_events_json(JSON.stringify(request)),
    );
  }

  /** Emit events over absolute (from_s, to_s]; never mutates history. */
  advanceEvents(request: AdvanceEventsRequest): PlaybackResult {
    return this.playback(
      this.alive().advance_events_json(JSON.stringify(request)),
    );
  }

  private playback(envelope: string): PlaybackResult {
    const response = parseEnvelope<PlaybackEnvelope>(
      envelope,
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return { revision: response.revision, batch: response.batch };
  }

  /**
   * Evaluate the shared runtime balance report for one sampled pose; never
   * mutates the store, revision or history.
   */
  balance(request: BalanceRequest): BalanceReport {
    const response = parseEnvelope<BalanceEnvelope>(
      this.alive().balance_json(JSON.stringify(request)),
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return response.report;
  }

  /** Diagnose clip motion; never mutates the store, revision or history. */
  diagnoseMotion(request: MotionDiagnosticsRequest): MotionDiagnosticsResult {
    const response = parseEnvelope<MotionDiagnosticsEnvelope>(
      this.alive().diagnose_motion_json(JSON.stringify(request)),
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return { revision: response.revision, report: response.report };
  }

  /**
   * Aggregate every motion-quality check into one bounded report; never
   * mutates the store, revision or history.
   *
   * The report is a read-only view: it reuses the same motion diagnostics and,
   * when the request opts in, measures mesh distortion, posed collisions and
   * balance from the loaded document. A check without evidence is reported as
   * `not_configured`, `not_applicable` or `unavailable` with a reason, never as
   * clean.
   */
  motionReport(request: MotionReportRequest): MotionReportResult {
    const response = parseEnvelope<MotionReportEnvelope>(
      this.alive().motion_report_json(JSON.stringify(request)),
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return { revision: response.revision, report: response.report };
  }

  /** Diagnose evaluated mesh triangles; never mutates the store, revision or history. */
  diagnoseMeshTriangles(
    request: MeshTriangleDiagnosticsRequest,
  ): MeshTriangleDiagnosticsResult {
    const response = parseEnvelope<MeshTriangleDiagnosticsEnvelope>(
      this.alive().diagnose_mesh_triangles_json(JSON.stringify(request)),
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return { revision: response.revision, report: response.report };
  }

  /**
   * Diagnose pose defects from the shared runtime; read-only.
   *
   * The request is forwarded verbatim, so seam gaps, detached islands, posed
   * clipping, inverted triangles and torn hard weight splits are measured by
   * the runtime's own evaluated geometry. The call is read-only: the document,
   * revision and undo/redo history never change, and no base revision is
   * needed or accepted.
   */
  diagnosePoseDefects(request: PoseDiagnosticRequest): PoseDiagnosticsResult {
    const response = parseEnvelope<PoseDiagnosticsEnvelope>(
      this.alive().pose_diagnostics_json(JSON.stringify(request)),
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return { revision: response.revision, report: response.report };
  }

  /** Compose ordered clip layers; never mutates the store, revision or history. */
  mix(request: MixRequest): MixResult {
    const response = parseEnvelope<MixEnvelope>(
      this.alive().mix_json(JSON.stringify(request)),
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return { revision: response.revision, sample: response.sample };
  }

  /** Crossfade two clips; never mutates the store, revision or history. */
  crossfade(request: CrossfadeRequest): MixResult {
    const response = parseEnvelope<MixEnvelope>(
      this.alive().crossfade_json(JSON.stringify(request)),
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return { revision: response.revision, sample: response.sample };
  }

  /** Retarget an external clip onto this document; read-only preview. */
  retarget(request: RetargetRequest): RetargetResult {
    const payload = JSON.stringify({
      ...request,
      speed: request.speed === 1 ? undefined : request.speed,
      amplitude: request.amplitude === 1 ? undefined : request.amplitude,
      mirror: request.mirror === false ? undefined : request.mirror,
    });
    const response = parseEnvelope<RetargetEnvelope>(
      this.alive().retarget_json(payload),
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return {
      revision: response.revision,
      clip: response.clip,
      schema_version: response.schema_version,
    };
  }

  /** Generate a read-only breathing preview; never mutates revision or history. */
  generateBreathing(request: BreathingRequest): GeneratedClipResult {
    return this.generate(
      this.alive().generate_breathing_json(JSON.stringify(request)),
    );
  }

  /** Generate a read-only walk-cycle preview; never mutates revision or history. */
  generateWalkCycle(request: WalkCycleRequest): GeneratedClipResult {
    return this.generate(
      this.alive().generate_walk_cycle_json(JSON.stringify(request)),
    );
  }

  /** Generate a read-only anticipation preview; never mutates revision or history. */
  generateAnticipation(request: AnticipationRequest): GeneratedClipResult {
    return this.generate(
      this.alive().generate_anticipation_json(JSON.stringify(request)),
    );
  }

  /** Generate a read-only follow-through preview; never mutates revision or history. */
  generateFollowThrough(request: FollowThroughRequest): GeneratedClipResult {
    return this.generate(
      this.alive().generate_follow_through_json(JSON.stringify(request)),
    );
  }

  /**
   * Preview deterministic seeded motion variants of one clip. Read-only: the
   * revision, document and history stay unchanged.
   */
  previewMotionVariants(input: {
    request: Record<string, unknown>;
    times_s?: number[];
    nodes?: string[];
  }): {
    ok: boolean;
    revision: number;
    variants?: unknown;
    error?: unknown;
  } {
    return JSON.parse(
      this.alive().preview_motion_variants_json(JSON.stringify(input)),
    ) as {
      ok: boolean;
      revision: number;
      variants?: unknown;
      error?: unknown;
    };
  }

  private generate(envelope: string): GeneratedClipResult {
    const response = parseEnvelope<ProceduralEnvelope>(
      envelope,
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return { revision: response.revision, clip: response.clip };
  }

  /** Apply one canonical document-store command against an explicit base. */
  apply(baseRevision: number, command: Command): number {
    return this.applyWithMetrics(baseRevision, command).revision;
  }

  /**
   * Apply one command and keep the measured correction metrics the store
   * reports; omitted for commands that produce none.
   */
  applyWithMetrics(
    baseRevision: number,
    command: Command,
  ): { revision: number; metrics: Record<string, unknown>[] } {
    const backend = this.alive();
    const request: ApplyRequest = { base_revision: baseRevision, command };
    return this.mutationWithMetrics(
      backend.apply_command_json(JSON.stringify(request)),
    );
  }

  /** Insert or replace one transform keyframe atomically. */
  setKeyframe(baseRevision: number, edit: KeyframeEdit): number {
    const command = { type: "set_keyframe", ...edit } as SetKeyframeCommand;
    return this.apply(baseRevision, command);
  }

  /** Move one transform keyframe, preserving its value and interpolation. */
  moveKeyframe(baseRevision: number, target: MoveKeyframeTarget): number {
    const command: MoveKeyframeCommand = { type: "move_keyframe", ...target };
    return this.apply(baseRevision, command);
  }

  /** Remove one transform keyframe at an exact time. */
  removeKeyframe(baseRevision: number, target: KeyframeTarget): number {
    const command: RemoveKeyframeCommand = { type: "remove_keyframe", ...target };
    return this.apply(baseRevision, command);
  }

  /** Apply several commands as one atomic revision; failures roll back all. */
  batch(baseRevision: number, commands: Command[]): number {
    return this.apply(baseRevision, { type: "batch", commands });
  }

  /**
   * Plan a conversion and its weighting as one atomic revision.
   *
   * `first` runs on a throwaway store loaded from this session's snapshot, so
   * `plan` reads exactly the document the batch would commit while this
   * session's document, revision and both history stacks stay untouched. The
   * caller applies the returned commands with `batch`, which is one history
   * step; a refusal from the store or from `plan` writes nothing at all.
   */
  stagePlan(
    baseRevision: number,
    first: Command,
    plan: (document: AnimDocument) => Command[] | { error: string },
  ): StagedPlan {
    const staged = planStagedCommands({
      create: createBackendAnimator,
      live: this.alive(),
      base_revision: baseRevision,
      command: first,
      plan,
    });
    return staged;
  }

  /**
   * Propose one command or batch without writing it.
   *
   * The proposal runs on a throwaway WASM store loaded from this session's
   * snapshot, so it faces the same validation, revision check and rollback as a
   * commit while this store's document, revision and both history stacks stay
   * untouched. The answer is a bounded diff instead of a new revision.
   */
  preview(baseRevision: number, command: Command): PreviewEnvelope {
    return previewCommand({
      create: createBackendAnimator,
      live: this.alive(),
      base_revision: baseRevision,
      command,
    });
  }

  /**
   * Compare two proposed batches against one throwaway baseline and one
   * throwaway store per proposal, without writing this session.
   *
   * Each copy runs through the same WASM deserializer, revision check, atomic
   * batch commit and sampler as a real write, while the live document, revision,
   * undo/redo stacks and staged entries stay untouched on every path.
   */
  previewVariants(
    baseRevision: number,
    variants: unknown[][],
    sample: VariantRequest["sample"],
  ): VariantPreviewEnvelope {
    return previewVariants({
      create: createBackendAnimator,
      live: this.alive(),
      base_revision: baseRevision,
      variants,
      sample,
    });
  }

  /** Undo against the caller's revision; returns the new revision. */
  undo(baseRevision: number): number {
    return this.mutation(this.alive().undo(baseRevision));
  }

  /** Redo against the caller's revision; returns the new revision. */
  redo(baseRevision: number): number {
    return this.mutation(this.alive().redo(baseRevision));
  }

  exportJson(): ExportResult {
    return this.export("json");
  }

  exportRon(): ExportResult {
    return this.export("ron");
  }

  export(format: ExportFormat): ExportResult {
    const backend = this.alive();
    const envelope =
      format === "ron" ? backend.export_ron() : backend.export_json();
    const response = parseEnvelope<ExportEnvelope>(
      envelope,
      this.revisionOrZero(),
    );
    if (!response.ok) throw fromFailure(response);
    return {
      revision: response.revision,
      format: response.format,
      document: response.document,
    };
  }

  /** Release the Rust store and WASM handle. Safe to call more than once. */
  dispose(): void {
    const backend = this.backend;
    if (!backend) return;
    this.disposedRevision = backend.revision();
    this.backend = null;
    backend.free();
  }
}

export type CreateSessionOptions = {
  moduleOrPath?: InitInput;
};

/**
 * Initialize the shared WASM runtime if needed and return a new session with
 * its own Animator/store. Call `dispose()` when the owner unmounts.
 */
export async function createAnimatorSession(
  options: CreateSessionOptions = {},
): Promise<AnimatorSession> {
  if (options.moduleOrPath !== undefined) {
    await ensureAnimatorRuntime(options.moduleOrPath);
  } else {
    await ensureAnimatorRuntime();
  }
  return new AnimatorSession(createBackendAnimator());
}
