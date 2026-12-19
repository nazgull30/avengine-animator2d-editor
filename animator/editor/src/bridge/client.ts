// Nonvisual browser MCP client over one caller-owned AnimatorSession.
//
// This module owns only the loopback WebSocket transport and the compact MCP
// tool envelopes. All document validation, edits, history, sampling and export
// stay inside the caller's WASM-backed AnimatorSession; no second store is
// created here.

import {
  SessionError,
  type AnimDocument,
  type AnimatorSession,
  type AnticipationRequest,
  type BreathingRequest,
  type Command,
  type ContactWindowsRequest,
  type GeneratedClipResult,
  type FollowThroughRequest,
  type MeshTriangleDiagnosticsReport,
  type MeshTriangleDiagnosticsRequest,
  type MeshTriangleDiagnosticsResult,
  type MotionDiagnosticsRequest,
  type MotionDiagnosticsResult,
  type MotionDiagnosticsReport,
  type MotionReportRequest,
  type MotionReportResult,
  type Sample,
  type SampleRequest,
  type VariantRequest,
  type WalkCycleRequest,
  type WireError,
} from "../session";
import { fps as timelineFps } from "../model";
import type { VideoOptions } from "../video/exportVideo";
import {
  VideoJobTable,
  executeVideoTool,
  videoFailure,
  videoToolResult,
} from "./video";
import { createAssets, type AssetHost } from "./assets";
import { executeCheckpoint, type CheckpointStore } from "./checkpoint";
import { executeLibrary } from "./library";
import { walkCycleFeedback } from "../../../mcp/generate-feedback.mjs";

export const BRIDGE_PROTOCOL = "avengine-animator-mcp-bridge-v1";

export const TOOL_NAMES = [
  "animator_open",
  "animator_inspect",
  "animator_apply",
  "animator_undo",
  "animator_redo",
  "animator_sample",
  "animator_analyze",
  "animator_export",
  "animator_generate",
  "animator_variants",
  "animator_checkpoint",
  "animator_preview",
  "animator_export_video",
  "animator_view",
  "animator_assets",
  "animator_library",
  "animator_screenshot",
] as const;

export type BridgeToolName = (typeof TOOL_NAMES)[number];

export type BridgeEnvelope =
  | { ok: true; revision: number; [key: string]: unknown }
  | { ok: false; revision: number; error: WireError };

export type BridgeToolResult = {
  content: (
    | { type: "text"; text: string }
    | { type: "image"; data: string; mimeType: "image/png" }
  )[];
  isError: boolean;
};

export type BridgePreviewRequest = {
  clip?: string;
  skin?: string;
  times_s: number[];
  /** Original frame indices when the caller used frames instead of times_s. */
  frames?: number[];
  cell_width: number;
  cell_height: number;
  columns: number;
  bones: boolean;
  /** Requested diagnostic overlays; absent keeps the clean default preview. */
  overlays?: string[];
  /** Document node for a requested motion path overlay. */
  node?: string;
};

export type BridgeScreenshotRequest = {
  /** Draw bones and joints over the captured artwork. */
  bones: boolean;
  /** Requested diagnostic overlays; empty keeps the clean default capture. */
  overlays: string[];
  /** Document node a requested motion path overlay follows. */
  node?: string;
};

/**
 * Bridge-only video export adapter. The caller binds the active editor (session
 * and image assets) and runs the editor's own `exportVideo`; the bridge only
 * validates the options, transfers the finished bytes and enforces the caps.
 */
export type BridgeVideoExport = (
  options: VideoOptions,
  signal: AbortSignal,
  progress: (fraction: number) => void,
) => Promise<Blob>;

export type BridgeSummary = {
  schema_version: number;
  name: string;
  pixels_per_unit: number;
  default_skin: string;
  node_count: number;
  slot_count: number;
  skin_count: number;
  clip_count: number;
  pose_count: number;
  layer_count: number;
  mask_count: number;
  constraint_count: number;
  node_ids: string[];
  clip_ids: string[];
};

export type BridgeOpenRequest = {
  content: string;
  format: "json" | "ron";
  session: AnimatorSession;
};

export type BridgeChangeEvent =
  | { type: "open"; revision: number; format: "json" | "ron" }
  | { type: "apply"; revision: number }
  | { type: "undo"; revision: number }
  | { type: "redo"; revision: number };

export type BridgeConnectionStatus =
  | { state: "idle" }
  | { state: "connecting" }
  | { state: "authenticating" }
  | { state: "connected" }
  | { state: "disconnected"; code: number; reason: string }
  | { state: "closed"; code: number; reason: string }
  | { state: "error"; message: string; code?: number };

export type BrowserMcpBridgeOptions = {
  /** Explicit loopback port; the client always connects to 127.0.0.1. */
  port: number;
  /** Per-session random secret held in memory until the auth frame is sent. */
  secret: string;
  /** Returns the caller's active session; the client never creates one. */
  getSession: () => AnimatorSession | null;
  /**
   * Returns the checkpoint namespace of the loaded document. The editor owns
   * it and replaces it with every open or reset, so the transport never keeps a
   * snapshot of a document that is no longer loaded.
   */
  getCheckpoints?: () => CheckpointStore | null;
  onView?: (args: Record<string, unknown>) => BridgeEnvelope;
  getSelectedClip?: () => string | null;
  assetHost?: AssetHost;
  /** Called after a successful MCP-driven open, apply, undo or redo. */
  onChange?: (event: BridgeChangeEvent) => void;
  /** Called on transport state transitions (never includes the secret). */
  onConnectionStatus?: (status: BridgeConnectionStatus) => void;
  /**
   * Approval callback for replacing an already loaded document.
   * Returning false (or omitting the callback) rejects the open and preserves
   * the current document and revision.
   */
  guardOpen?: (request: BridgeOpenRequest) => boolean | Promise<boolean>;
  /**
   * Optional bridge-only preview renderer. It receives a validated request with
   * defaults resolved and resolves to one raw base64 PNG string.
   */
  onPreview?: (request: BridgePreviewRequest) => Promise<string>;
  /**
   * Clean screenshot producer for `animator_screenshot`. It renders the
   * requested frame from the document text through the shared capture path, so
   * a seek or an unsaved edit reaches the very next call, and returns the same
   * envelope every request shape uses. Null means no visible stage is mounted.
   */
  onScreenshot?: (
    session: AnimatorSession,
    request: BridgeScreenshotRequest,
  ) => Promise<BridgeToolResult | null>;
  /**
   * Optional bridge-only video exporter for `animator_export_video`. Omitting it
   * makes that tool fail without touching the document or the encoder stack.
   */
  onVideoExport?: BridgeVideoExport;
  /** Idle timeout for one video transfer job; defaults to 60 s. */
  videoIdleTimeoutMs?: number;
  /** Test seam; defaults to the browser WebSocket constructor. */
  createWebSocket?: (url: string) => WebSocket;
};

const MIN_SECRET_BYTES = 16;
const MAX_PORT = 65535;
const MAX_BRIDGE_MESSAGE_BYTES = 8 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  const actual = Object.keys(value);
  return (
    actual.length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function validatePort(port: unknown): number {
  if (
    typeof port !== "number" ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > MAX_PORT
  ) {
    throw Error(
      `Animator bridge port must be an explicit integer 1..${MAX_PORT}`,
    );
  }
  return port;
}

function validateSecret(secret: unknown): string {
  if (typeof secret !== "string") {
    throw Error("Animator bridge secret must be a string");
  }
  const bytes = new TextEncoder().encode(secret).length;
  if (bytes < MIN_SECRET_BYTES) {
    throw Error(
      `Animator bridge secret must be at least ${MIN_SECRET_BYTES} bytes`,
    );
  }
  for (let i = 0; i < secret.length; i += 1) {
    const code = secret.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      throw Error("Animator bridge secret contains control characters");
    }
  }
  return secret;
}

export function bridgeWebSocketUrl(port: number): string {
  return `ws://127.0.0.1:${validatePort(port)}/mcp`;
}

export function summarizeDocument(document: AnimDocument): BridgeSummary {
  return {
    schema_version: document.schema_version,
    name: document.name,
    pixels_per_unit: document.units.pixels_per_unit,
    default_skin: document.default_skin,
    node_count: document.skeleton.nodes.length,
    slot_count: document.slots.length,
    skin_count: document.skins.length,
    clip_count: document.clips.length,
    pose_count: document.poses.length,
    layer_count: document.layers.length,
    mask_count: document.masks.length,
    constraint_count: document.constraints.length,
    node_ids: document.skeleton.nodes.map((node) => node.id),
    clip_ids: document.clips.map((clip) => clip.id),
  };
}

function failure(
  revision: number,
  code: string,
  message: string,
  extra: Partial<WireError> = {},
): BridgeEnvelope {
  const error: WireError = { code, message, ...extra };
  return { ok: false, revision, error };
}

function failureFromError(error: unknown, fallbackRevision: number): BridgeEnvelope {
  if (error instanceof SessionError) {
    const extra: Partial<WireError> = {
      expected: error.expected,
      actual: error.actual,
      variant: error.variant,
      kind: error.kind,
      field: error.field,
    };
    for (const key of [
      "clip",
      "skin",
      "pose",
      "node",
      "reason",
      "role",
      "first",
      "second",
      "parameter",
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
      if (error[key] !== undefined) extra[key] = error[key];
    }
    if (error.sampling !== undefined) extra.error = error.sampling;
    return failure(error.revision, error.code, error.message, extra);
  }
  const message = error instanceof Error ? error.message : String(error);
  return failure(fallbackRevision, "invalid_argument", message);
}

function summarizeMotion(report: MotionDiagnosticsReport) {
  let velocityPeak: MotionDiagnosticsReport["nodes"][number] | null = null;
  let accelerationPeak: MotionDiagnosticsReport["nodes"][number] | null = null;
  let jerkPeak: MotionDiagnosticsReport["nodes"][number] | null = null;
  let pathTurnPeak: MotionDiagnosticsReport["nodes"][number] | null = null;
  let maxLoopGap: {
    node: MotionDiagnosticsReport["nodes"][number];
    gap: NonNullable<MotionDiagnosticsReport["nodes"][number]["loop_gap"]>;
  } | null = null;
  for (const node of report.nodes) {
    if (
      velocityPeak === null ||
      node.velocity_peak_units_per_s > velocityPeak.velocity_peak_units_per_s
    ) {
      velocityPeak = node;
    }
    if (
      accelerationPeak === null ||
      node.acceleration_peak_units_per_s2 >
        accelerationPeak.acceleration_peak_units_per_s2
    ) {
      accelerationPeak = node;
    }
    if (
      jerkPeak === null ||
      node.jerk_peak_units_per_s3 > jerkPeak.jerk_peak_units_per_s3
    ) {
      jerkPeak = node;
    }
    if (
      pathTurnPeak === null ||
      node.path_turn.max_turn_rad > pathTurnPeak.path_turn.max_turn_rad
    ) {
      pathTurnPeak = node;
    }
    if (
      node.loop_gap !== null &&
      (maxLoopGap === null ||
        node.loop_gap.world_translation_units >
          maxLoopGap.gap.world_translation_units)
    ) {
      maxLoopGap = { node, gap: node.loop_gap };
    }
  }
  let maxContactSlide: MotionDiagnosticsReport["contacts"][number] | null = null;
  for (const contact of report.contacts) {
    if (
      maxContactSlide === null ||
      contact.max_slide_units > maxContactSlide.max_slide_units
    ) {
      maxContactSlide = contact;
    }
  }
  let maxJointDeviation: MotionDiagnosticsReport["joint_limits"][number] | null = null;
  for (const limit of report.joint_limits) {
    if (
      maxJointDeviation === null ||
      limit.max_deviation_rad > maxJointDeviation.max_deviation_rad
    ) {
      maxJointDeviation = limit;
    }
  }
  return {
    clip: report.clip,
    looping: report.looping,
    duration_s: report.duration_s,
    sample_count: report.sample_count,
    sample_dt_s: report.sample_dt_s,
    samples_evaluated: report.samples_evaluated,
    node_count: report.nodes.length,
    velocity_peak: velocityPeak
      ? {
          node: velocityPeak.node,
          units_per_s: velocityPeak.velocity_peak_units_per_s,
          time_s: velocityPeak.velocity_peak_time_s,
        }
      : null,
    acceleration_peak: accelerationPeak
      ? {
          node: accelerationPeak.node,
          units_per_s2: accelerationPeak.acceleration_peak_units_per_s2,
          time_s: accelerationPeak.acceleration_peak_time_s,
        }
      : null,
    jerk_peak: jerkPeak
      ? {
          node: jerkPeak.node,
          units_per_s3: jerkPeak.jerk_peak_units_per_s3,
          time_s: jerkPeak.jerk_peak_time_s,
        }
      : null,
    path_turn_peak: pathTurnPeak
      ? {
          node: pathTurnPeak.node,
          max_turn_rad: pathTurnPeak.path_turn.max_turn_rad,
          time_s: pathTurnPeak.path_turn.max_turn_time_s,
          total_turn_rad: pathTurnPeak.path_turn.total_turn_rad,
          corner_ratio: pathTurnPeak.path_turn.corner_ratio,
        }
      : null,
    loop_gap_count: report.nodes.filter((node) => node.loop_gap !== null).length,
    max_loop_gap: maxLoopGap
      ? {
          node: maxLoopGap.node.node,
          world_translation_units: maxLoopGap.gap.world_translation_units,
          world_rotation_rad: maxLoopGap.gap.world_rotation_rad,
          world_scale: maxLoopGap.gap.world_scale,
        }
      : null,
    contact_count: report.contacts.length,
    contact_exceeded_count: report.contacts.filter(
      (contact) => contact.exceeds_tolerance === true,
    ).length,
    max_contact_slide: maxContactSlide
      ? {
          node: maxContactSlide.node,
          window_index: maxContactSlide.window_index,
          max_slide_units: maxContactSlide.max_slide_units,
          exceeds_tolerance: maxContactSlide.exceeds_tolerance,
        }
      : null,
    joint_limit_count: report.joint_limits.length,
    joint_limit_violated_count: report.joint_limits.filter(
      (limit) => limit.violated,
    ).length,
    max_joint_deviation: maxJointDeviation
      ? {
          node: maxJointDeviation.node,
          max_deviation_rad: maxJointDeviation.max_deviation_rad,
          violated: maxJointDeviation.violated,
        }
      : null,
    issue_count: report.issues.length,
    issue_error_count: report.issues.filter(
      (issue) => issue.severity === "error",
    ).length,
    issue_warning_count: report.issues.filter(
      (issue) => issue.severity === "warning",
    ).length,
    issues_truncated: report.truncated,
  };
}

function summarizeMesh(report: MeshTriangleDiagnosticsReport) {
  let minAreaRatio: number | null = null;
  for (const slot of report.slots) {
    if (
      slot.min_area_ratio !== null &&
      (minAreaRatio === null || slot.min_area_ratio < minAreaRatio)
    ) {
      minAreaRatio = slot.min_area_ratio;
    }
  }
  return {
    clip: report.clip,
    looping: report.looping,
    duration_s: report.duration_s,
    sample_count: report.sample_count,
    sample_dt_s: report.sample_dt_s,
    samples_evaluated: report.samples_evaluated,
    triangle_evaluations: report.triangle_evaluations,
    skipped_triangles: report.skipped_triangles,
    collapsed_evaluations: report.collapsed_evaluations,
    inverted_evaluations: report.inverted_evaluations,
    slot_count: report.slots.length,
    triangle_count: report.slots.reduce(
      (total, slot) => total + slot.triangle_count,
      0,
    ),
    mirrored_slot_count: report.slots.filter((slot) => slot.mirrored).length,
    orientation_undefined_samples: report.slots.reduce(
      (total, slot) => total + slot.orientation_undefined_samples,
      0,
    ),
    min_area_ratio: minAreaRatio,
    issue_count: report.issues.length,
    issues_truncated: report.truncated,
  };
}

function parseArgsFailure(revision: number, message: string): BridgeEnvelope {
  return failure(revision, "parse_error", `parse arguments: ${message}`);
}

/// Aggregated report members accepted by `mode: "report"`, in declaration
/// order. The adapter owns the numeric ranges and the exception shape, so the
/// bridge only enforces the closed member set and each member's JSON type.
const ANALYZE_REPORT_FIELDS = [
  "frame_rate",
  "arc_corner_ratio",
  "mesh",
  "collisions",
  "balance",
  "exceptions",
];

/// Validate the nested `report` member of one `animator_analyze` call.
function parseReportMembers(
  value: unknown,
  revision: number,
): { report: Record<string, unknown> } | BridgeEnvelope {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return parseArgsFailure(revision, "report must be an object");
  }
  const object = value as Record<string, unknown>;
  for (const key of Object.keys(object)) {
    if (!ANALYZE_REPORT_FIELDS.includes(key)) {
      return parseArgsFailure(revision, `unknown field ${key}`);
    }
  }
  const report: Record<string, unknown> = {};
  for (const key of ANALYZE_REPORT_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(object, key)) continue;
    const member = object[key];
    if (key === "frame_rate" || key === "arc_corner_ratio") {
      if (member !== null && typeof member !== "number") {
        return parseArgsFailure(revision, `${key} must be a number or null`);
      }
      report[key] = member;
    } else if (key === "mesh" || key === "collisions" || key === "balance") {
      if (typeof member !== "boolean") {
        return parseArgsFailure(revision, `${key} must be a boolean`);
      }
      report[key] = member;
    } else if (key === "exceptions") {
      if (!Array.isArray(member)) {
        return parseArgsFailure(revision, "exceptions must be an array");
      }
      report[key] = member;
    }
  }
  return { report };
}

function currentRevision(session: AnimatorSession | null): number {
  if (!session) return 0;
  try {
    return session.revision;
  } catch (error) {
    return error instanceof SessionError ? error.revision : 0;
  }
}

function isLoaded(session: AnimatorSession): boolean {
  return session.loaded;
}

function successText(envelope: BridgeEnvelope): BridgeToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(envelope) }],
    isError: !envelope.ok,
  };
}

type ToolEnvironment = {
  onView?: BrowserMcpBridgeOptions["onView"];
  getSelectedClip?: BrowserMcpBridgeOptions["getSelectedClip"];
  getSession: () => AnimatorSession | null;
  getCheckpoints?: BrowserMcpBridgeOptions["getCheckpoints"];
  onChange?: (event: BridgeChangeEvent) => void;
  guardOpen?: (request: BridgeOpenRequest) => boolean | Promise<boolean>;
  onPreview?: (request: BridgePreviewRequest) => Promise<string>;
  onScreenshot?: BrowserMcpBridgeOptions["onScreenshot"];
  video: VideoJobTable | null;
};

function notifyChange(env: ToolEnvironment, event: BridgeChangeEvent): void {
  try {
    env.onChange?.(event);
  } catch {
    // A caller refresh callback must not break the MCP wire response.
  }
}

async function executeTool(
  env: ToolEnvironment,
  name: Exclude<BridgeToolName, "animator_preview" | "animator_export_video" | "animator_assets" | "animator_screenshot">,
  args: Record<string, unknown>,
): Promise<BridgeEnvelope> {
  let session: AnimatorSession | null;
  try {
    session = env.getSession();
  } catch (error) {
    return failureFromError(error, 0);
  }
  if (!session) {
    return failure(0, "not_loaded", "no active animator session");
  }

  try {
    switch (name) {
      case "animator_open":
        return await toolOpen(env, session, args);
      case "animator_inspect":
        return toolInspect(session, args);
      case "animator_view":
        if (!isLoaded(session)) return failure(0, "not_loaded", "no document is loaded");
        return env.onView?.(args) ?? failure(currentRevision(session), "invalid_argument", "live view unavailable");
      case "animator_library": {
        const result = await executeLibrary(session, args, env.getSelectedClip?.() ?? null);
        if (result.ok && args.action === "transfer" && env.getSession() === session)
          notifyChange(env, { type: "apply", revision: result.revision });
        return result;
      }
      case "animator_apply":
        return toolApply(env, session, args);
      case "animator_undo":
        return toolHistory(env, session, args, "undo");
      case "animator_redo":
        return toolHistory(env, session, args, "redo");
      case "animator_sample":
        return toolSample(session, args);
      case "animator_analyze":
        return toolAnalyze(session, args);
      case "animator_export":
        return toolExport(session, args);
      case "animator_generate":
        return toolGenerate(env, session, args);
      case "animator_variants":
        return toolVariants(session, args);
      case "animator_checkpoint": {
        const store = env.getCheckpoints?.() ?? null;
        if (store === null) {
          return failure(
            currentRevision(session),
            "invalid_argument",
            "checkpoint store unavailable",
          );
        }
        const result = executeCheckpoint(session, args, store);
        if (result.ok && args.operation === "restore" && env.getSession() === session) {
          // A restore is a real revision; republish the snapshot so the stage,
          // inspectors and dirty flag follow it like any other apply.
          notifyChange(env, { type: "apply", revision: result.revision });
        }
        return result;
      }
    }
  } catch (error) {
    return failureFromError(error, currentRevision(session));
  }
}

type PreviewArgsResult =
  | { ok: true; request: BridgePreviewRequest }
  | { ok: false; message: string };

const PREVIEW_OVERLAYS = new Set([
  "bones",
  "motion_path",
  "speed_path",
  "speed",
  "silhouette_balance",
  "silhouette",
  "balance",
]);
function parsePreviewArgs(args: Record<string, unknown>): PreviewArgsResult {
  for (const key of Object.keys(args)) {
    if (
      key !== "clip" &&
      key !== "skin" &&
      key !== "times_s" &&
      key !== "frames" &&
      key !== "cell_width" &&
      key !== "cell_height" &&
      key !== "columns" &&
      key !== "bones" &&
      key !== "overlays" &&
      key !== "node"
    ) {
      return { ok: false, message: `unknown field ${key}` };
    }
  }
  if (args.clip !== undefined && typeof args.clip !== "string") {
    return { ok: false, message: "clip must be a string" };
  }
  if (args.skin !== undefined && typeof args.skin !== "string") {
    return { ok: false, message: "skin must be a string" };
  }
  if (args.times_s !== undefined && args.frames !== undefined) {
    return { ok: false, message: "pass either times_s or frames, not both" };
  }
  let frames: number[] | undefined;
  let times: number[] = [];
  if (args.frames !== undefined) {
    if (
      !Array.isArray(args.frames) ||
      args.frames.length < 1 ||
      args.frames.length > 12
    ) {
      return { ok: false, message: "frames must contain 1 to 12 frames" };
    }
    frames = [];
    for (const frame of args.frames) {
      if (
        typeof frame !== "number" ||
        !Number.isInteger(frame) ||
        frame < 0 ||
        frame > 1000000
      ) {
        return {
          ok: false,
          message: "frames must contain integers 0..1000000",
        };
      }
      frames.push(frame);
      times.push(frame / timelineFps);
    }
  } else {
    if (
      !Array.isArray(args.times_s) ||
      args.times_s.length < 1 ||
      args.times_s.length > 12
    ) {
      return { ok: false, message: "times_s must contain 1 to 12 times" };
    }
    for (const time of args.times_s) {
      if (
        typeof time !== "number" ||
        !Number.isFinite(time) ||
        time < 0
      ) {
        return {
          ok: false,
          message: "times_s must contain finite nonnegative numbers",
        };
      }
      times.push(time);
    }
  }
  let overlays: string[] | undefined;
  if (args.overlays !== undefined) {
    if (!Array.isArray(args.overlays) || args.overlays.length < 1 || args.overlays.length > 4) {
      return { ok: false, message: "overlays must contain 1 to 4 overlay names" };
    }
    const seen = new Set<string>();
    overlays = [];
    for (const name of args.overlays) {
      if (typeof name !== "string" || !PREVIEW_OVERLAYS.has(name)) {
        return { ok: false, message: `unknown preview overlay ${String(name)}` };
      }
      if (seen.has(name)) {
        return { ok: false, message: `duplicate preview overlay ${name}` };
      }
      seen.add(name);
      overlays.push(name);
    }
  }
  if (args.node !== undefined) {
    if (
      typeof args.node !== "string" ||
      args.node.length < 1 ||
      args.node.length > 128
    ) {
      return { ok: false, message: "node must be a nonempty string of at most 128 characters" };
    }
  }
  const readCell = (key: "cell_width" | "cell_height"): number | string => {
    const value = args[key];
    if (value === undefined) return 256;
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < 64 ||
      value > 512
    ) {
      return `${key} must be an integer 64..512`;
    }
    return value;
  };
  const cellWidth = readCell("cell_width");
  if (typeof cellWidth === "string") return { ok: false, message: cellWidth };
  const cellHeight = readCell("cell_height");
  if (typeof cellHeight === "string") return { ok: false, message: cellHeight };
  let columns = Math.min(4, times.length);
  if (args.columns !== undefined) {
    if (
      typeof args.columns !== "number" ||
      !Number.isInteger(args.columns) ||
      args.columns < 1 ||
      args.columns > 6
    ) {
      return { ok: false, message: "columns must be an integer 1..6" };
    }
    columns = args.columns;
  }
  if (args.bones !== undefined && typeof args.bones !== "boolean") {
    return { ok: false, message: "bones must be a boolean" };
  }
  const bones = args.bones === undefined ? false : args.bones;
  const clip = args.clip as string | undefined;
  const skin = args.skin as string | undefined;
  const request: BridgePreviewRequest = {
    ...(clip !== undefined ? { clip } : {}),
    ...(skin !== undefined ? { skin } : {}),
    times_s: times,
    ...(frames !== undefined ? { frames } : {}),
    cell_width: cellWidth,
    cell_height: cellHeight,
    columns,
    bones,
    ...(overlays !== undefined ? { overlays } : {}),
    ...(args.node !== undefined ? { node: args.node as string } : {}),
  };
  return { ok: true, request };
}

type ScreenshotArgsResult =
  | { ok: true; request: BridgeScreenshotRequest }
  | { ok: false; message: string };

/** Overlays the Rust stage can draw over one captured frame. */
const SCREENSHOT_OVERLAYS = new Set([
  "bones",
  "motion_path",
  "speed_path",
  "speed",
]);

/**
 * Parse one stage screenshot request.
 *
 * An empty object stays the clean capture. `bones` and the supported overlay
 * names ask the Rust stage to draw over the captured pixels; every other shape
 * is refused here, before any approval prompt or device work.
 */
function parseScreenshotArgs(args: Record<string, unknown>): ScreenshotArgsResult {
  for (const key of Object.keys(args)) {
    if (key !== "bones" && key !== "overlays" && key !== "node") {
      return { ok: false, message: `unknown field ${key}` };
    }
  }
  if (args.bones !== undefined && typeof args.bones !== "boolean") {
    return { ok: false, message: "bones must be a boolean" };
  }
  const overlays: string[] = [];
  if (args.overlays !== undefined) {
    if (
      !Array.isArray(args.overlays) ||
      args.overlays.length < 1 ||
      args.overlays.length > 4
    ) {
      return { ok: false, message: "overlays must contain 1 to 4 overlay names" };
    }
    const seen = new Set<string>();
    for (const name of args.overlays) {
      if (typeof name !== "string" || !SCREENSHOT_OVERLAYS.has(name)) {
        return { ok: false, message: `unknown screenshot overlay ${String(name)}` };
      }
      if (seen.has(name)) {
        return { ok: false, message: `duplicate screenshot overlay ${name}` };
      }
      seen.add(name);
      overlays.push(name);
    }
  }
  if (args.node !== undefined) {
    if (
      typeof args.node !== "string" ||
      args.node.length < 1 ||
      args.node.length > 128
    ) {
      return { ok: false, message: "node must be a nonempty string of at most 128 characters" };
    }
  }
  return {
    ok: true,
    request: {
      bones: args.bones === true,
      overlays,
      ...(args.node !== undefined ? { node: args.node as string } : {}),
    },
  };
}

function isValidPngBase64(value: string): boolean {
  return (
    value.length >= 12 &&
    value.length % 4 === 0 &&
    value.startsWith("iVBORw0KGg") &&
    /^[A-Za-z0-9+/]*={0,2}$/.test(value)
  );
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function resultRevision(result: BridgeToolResult): number {
  const first = result.content[0];
  if (!first || first.type !== "text") return 0;
  try {
    const envelope = JSON.parse(first.text) as { revision?: unknown };
    return typeof envelope.revision === "number" &&
      Number.isInteger(envelope.revision) &&
      envelope.revision >= 0
      ? envelope.revision
      : 0;
  } catch {
    return 0;
  }
}

async function executePreview(
  env: ToolEnvironment,
  args: Record<string, unknown>,
): Promise<BridgeToolResult> {
  let session: AnimatorSession | null;
  try {
    session = env.getSession();
  } catch (error) {
    return successText(failureFromError(error, 0));
  }
  if (!session) {
    return successText(failure(0, "not_loaded", "no active animator session"));
  }
  let revision: number;
  try {
    if (!isLoaded(session)) {
      return successText(failure(0, "not_loaded", "no document is loaded"));
    }
    revision = currentRevision(session);
  } catch (error) {
    return successText(failureFromError(error, 0));
  }
  const parsed = parsePreviewArgs(args);
  if (!parsed.ok) {
    return successText(
      failure(
        revision,
        "parse_error",
        `parse arguments: ${parsed.message}`,
      ),
    );
  }
  if (!env.onPreview) {
    return successText(
      failure(
        revision,
        "invalid_argument",
        "preview rejected: no onPreview callback",
      ),
    );
  }
  let png: string;
  try {
    png = await env.onPreview(parsed.request);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return successText(
      failure(revision, "invalid_argument", `preview failed: ${message}`),
    );
  }
  if (typeof png !== "string" || !isValidPngBase64(png)) {
    return successText(
      failure(
        revision,
        "invalid_argument",
        "preview returned invalid PNG base64",
      ),
    );
  }
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          ok: true,
          revision,
          times_s: parsed.request.times_s,
        }),
      },
      { type: "image", data: png, mimeType: "image/png" },
    ],
    isError: false,
  };
}

async function toolOpen(
  env: ToolEnvironment,
  session: AnimatorSession,
  args: Record<string, unknown>,
): Promise<BridgeEnvelope> {
  const revision = currentRevision(session);
  if (!hasExactKeys(args, ["content"])) {
    return parseArgsFailure(revision, "unknown or missing open arguments");
  }
  if (typeof args.content !== "string") {
    return parseArgsFailure(revision, "content must be a string");
  }
  const content = args.content;
  const trimmed = content.trimStart();
  if (trimmed.length === 0) {
    return failure(revision, "parse_error", "JSON parse error: document content is empty");
  }
  const format: "json" | "ron" = trimmed.startsWith("{") ? "json" : "ron";

  if (isLoaded(session)) {
    if (!env.guardOpen) {
      return failure(
        revision,
        "invalid_argument",
        "open rejected: no approval callback for replacing the loaded document",
      );
    }
    let approved = false;
    try {
      approved = await env.guardOpen({ content, format, session });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return failure(
        revision,
        "invalid_argument",
        `open rejected: approval callback failed: ${message}`,
      );
    }
    if (!approved) {
      return failure(
        revision,
        "invalid_argument",
        "open rejected: replacement would discard unapproved changes",
      );
    }
  }

  try {
    const loadedRevision =
      format === "json"
        ? session.loadJson(content)
        : session.loadRon(content);
    const snapshot = session.snapshot();
    const summary = summarizeDocument(snapshot.document);
    notifyChange(env, { type: "open", revision: loadedRevision, format });
    return {
      ok: true,
      revision: loadedRevision,
      format,
      summary,
    };
  } catch (error) {
    return failureFromError(error, revision);
  }
}

function toolInspect(
  session: AnimatorSession,
  args: Record<string, unknown>,
): BridgeEnvelope {
  if (!isLoaded(session)) {
    return failure(0, "not_loaded", "no document is loaded");
  }
  const revision = currentRevision(session);
  for (const key of Object.keys(args)) {
    if (
      key !== "mode" &&
      key !== "node" &&
      key !== "clip" &&
      key !== "time_s" &&
      key !== "rotation_rad" &&
      key !== "sample_count" &&
      key !== "max_slide_units" &&
      key !== "limit"
    ) {
      return parseArgsFailure(revision, `unknown field ${key}`);
    }
  }
  const mode = args.mode === undefined ? "summary" : args.mode;
  if (
    mode !== "summary" &&
    mode !== "snapshot" &&
    mode !== "order" &&
    mode !== "limits" &&
    mode !== "contact_points" &&
    mode !== "rig" &&
    mode !== "contact_windows"
  ) {
    return parseArgsFailure(
      revision,
      "mode must be summary, snapshot, order, limits, contact_points, rig or contact_windows",
    );
  }
  if (
    mode !== "rig" &&
    mode !== "contact_windows" &&
    args.limit !== undefined
  ) {
    return parseArgsFailure(revision, "unknown field limit");
  }
  if (mode === "rig") {
    for (const key of Object.keys(args)) {
      if (key !== "mode" && key !== "limit") {
        return parseArgsFailure(revision, `unknown field ${key}`);
      }
    }
    if (
      args.limit !== undefined &&
      (typeof args.limit !== "number" ||
        !Number.isInteger(args.limit) ||
        args.limit < 0)
    ) {
      return parseArgsFailure(revision, "limit must be a non-negative integer");
    }
    const summary = session.rigSummary(args.limit === undefined ? {} : { limit: args.limit });
    return {
      ok: true,
      revision,
      roles: summary.roles,
      total_roles: summary.total_roles,
      symmetric_pairs: summary.symmetric_pairs,
      total_symmetric_pairs: summary.total_symmetric_pairs,
      chains: summary.chains,
      total_chains: summary.total_chains,
      secondary_chains: summary.secondary_chains,
      total_secondary_chains: summary.total_secondary_chains,
      contact_chains: summary.contact_chains,
      total_contact_chains: summary.total_contact_chains,
      role_hints: summary.role_hints,
      total_role_hints: summary.total_role_hints,
      ambiguous_role_hints: summary.ambiguous_role_hints,
      total_ambiguous_role_hints: summary.total_ambiguous_role_hints,
      unknown: summary.unknown,
      total_unknown: summary.total_unknown,
      truncated: summary.truncated,
    };
  }
  if (mode === "contact_windows") {
    for (const key of Object.keys(args)) {
      if (
        key !== "mode" &&
        key !== "clip" &&
        key !== "sample_count" &&
        key !== "max_slide_units" &&
        key !== "limit"
      ) {
        return parseArgsFailure(revision, `unknown field ${key}`);
      }
    }
    if (typeof args.clip !== "string" || args.clip === "") {
      return parseArgsFailure(revision, "clip must be a non-empty string");
    }
    if (
      args.sample_count !== undefined &&
      (typeof args.sample_count !== "number" ||
        !Number.isInteger(args.sample_count) ||
        args.sample_count < 0)
    ) {
      return parseArgsFailure(
        revision,
        "sample_count must be a non-negative integer",
      );
    }
    if (
      args.max_slide_units !== undefined &&
      (typeof args.max_slide_units !== "number" ||
        !Number.isFinite(args.max_slide_units) ||
        args.max_slide_units < 0)
    ) {
      return parseArgsFailure(
        revision,
        "max_slide_units must be a finite non-negative number",
      );
    }
    if (
      args.limit !== undefined &&
      (typeof args.limit !== "number" ||
        !Number.isInteger(args.limit) ||
        args.limit < 0)
    ) {
      return parseArgsFailure(revision, "limit must be a non-negative integer");
    }
    const request: ContactWindowsRequest = { clip: args.clip };
    if (args.sample_count !== undefined) request.sample_count = args.sample_count;
    if (args.max_slide_units !== undefined) {
      request.max_slide_units = args.max_slide_units;
    }
    if (args.limit !== undefined) request.limit = args.limit;
    const windows = session.contactWindows(request);
    return { ok: true, revision, ...windows };
  }
  if (mode === "order") {
    return {
      ok: true,
      revision,
      order: session.evaluationOrder(),
    };
  }
  if (mode === "limits") {
    if (typeof args.node !== "string") {
      return parseArgsFailure(revision, "node must be a string");
    }
    const clip = args.clip === null ? undefined : args.clip;
    if (clip !== undefined && typeof clip !== "string") {
      return parseArgsFailure(revision, "clip must be a string or null");
    }
    if (
      args.time_s !== undefined &&
      (typeof args.time_s !== "number" || !Number.isFinite(args.time_s))
    ) {
      return parseArgsFailure(revision, "time_s must be a finite number");
    }
    if (
      args.rotation_rad !== undefined &&
      (typeof args.rotation_rad !== "number" || !Number.isFinite(args.rotation_rad))
    ) {
      return parseArgsFailure(revision, "rotation_rad must be a finite number");
    }
    if ((clip === undefined) !== (args.time_s === undefined)) {
      return failure(
        revision,
        "invalid_argument",
        "clip and time_s must be provided together",
      );
    }
    const limits = session.effectiveRotationLimits({
      node: args.node,
      ...(clip === undefined ? {} : { clip }),
      ...(args.time_s === undefined ? {} : { time_s: args.time_s }),
      ...(args.rotation_rad === undefined ? {} : { rotation_rad: args.rotation_rad }),
    });
    return {
      ok: true,
      revision,
      node: limits.node,
      ...(limits.clip === undefined ? {} : { clip: limits.clip }),
      ...(limits.time_s === undefined ? {} : { time_s: limits.time_s }),
      ...(limits.rotation_rad === undefined ? {} : { rotation_rad: limits.rotation_rad }),
      limits: limits.limits,
    };
  }
  if (mode === "contact_points") {
    for (const key of Object.keys(args)) {
      if (key !== "mode" && key !== "clip" && key !== "time_s") {
        return parseArgsFailure(revision, `unknown field ${key}`);
      }
    }
    const clip = args.clip === null ? undefined : args.clip;
    if (clip !== undefined && typeof clip !== "string") {
      return parseArgsFailure(revision, "clip must be a string or null");
    }
    if (
      args.time_s !== undefined &&
      (typeof args.time_s !== "number" || !Number.isFinite(args.time_s))
    ) {
      return parseArgsFailure(revision, "time_s must be a finite number");
    }
    if ((clip === undefined) !== (args.time_s === undefined)) {
      return failure(
        revision,
        "invalid_argument",
        "clip and time_s must be provided together",
      );
    }
    const points = session.contactPoints(
      clip === undefined ? {} : { clip, time_s: args.time_s as number },
    );
    return {
      ok: true,
      revision,
      ...(points.clip === undefined ? {} : { clip: points.clip }),
      ...(points.time_s === undefined ? {} : { time_s: points.time_s }),
      points: points.points,
    };
  }
  const snapshot = session.snapshot();
  if (mode === "snapshot") {
    return {
      ok: true,
      revision: snapshot.revision,
      document: snapshot.document,
    };
  }
  return {
    ok: true,
    revision: snapshot.revision,
    summary: summarizeDocument(snapshot.document),
  };
}

const VARIANT_SAMPLE_FIELDS = ["clip", "nodes", "pose", "skin", "times_s"] as const;
const VARIANT_MAX_TIMES = 16;
const VARIANT_MAX_NODES = 32;

class VariantArgumentError extends Error {}

function expectVariantArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  throw new VariantArgumentError("invalid type: expected a sequence");
}

function expectVariantString(value: unknown): string {
  if (typeof value === "string") return value;
  throw new VariantArgumentError("invalid type: expected a string");
}

function expectVariantOptionalId(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return expectVariantString(value);
}

function parseVariantBatches(value: unknown): unknown[][] {
  const batches = expectVariantArray(value);
  if (batches.length !== 2) {
    throw new VariantArgumentError(
      `invalid length ${batches.length}, expected a sequence of two batches`,
    );
  }
  return batches.map((batch) => {
    const commands = expectVariantArray(batch);
    if (commands.length === 0) {
      throw new VariantArgumentError("a variant batch needs at least one command");
    }
    return commands;
  });
}

function parseVariantSample(value: unknown): VariantRequest["sample"] {
  if (!isRecord(value)) throw new VariantArgumentError("invalid type: expected a map");
  for (const key of Object.keys(value)) {
    if (!(VARIANT_SAMPLE_FIELDS as readonly string[]).includes(key)) {
      throw new VariantArgumentError(`unknown field \`${key}\``);
    }
  }
  if (!Object.hasOwn(value, "times_s")) {
    throw new VariantArgumentError("missing field `times_s`");
  }
  const rawTimes = expectVariantArray(value.times_s);
  if (rawTimes.length === 0) throw new VariantArgumentError("times_s must not be empty");
  if (rawTimes.length > VARIANT_MAX_TIMES) {
    throw new VariantArgumentError(
      `times_s must have at most ${VARIANT_MAX_TIMES} entries`,
    );
  }
  const times_s = rawTimes.map((time) => {
    if (typeof time !== "number") {
      throw new VariantArgumentError("invalid type: expected f64");
    }
    if (!Number.isFinite(time)) {
      throw new VariantArgumentError(`invalid value: ${time}, expected a finite time_s`);
    }
    return time;
  });
  let nodes: string[] | null = null;
  if (Object.hasOwn(value, "nodes") && value.nodes !== null) {
    const listed = expectVariantArray(value.nodes).map(expectVariantString);
    if (listed.length > VARIANT_MAX_NODES) {
      throw new VariantArgumentError(`nodes must have at most ${VARIANT_MAX_NODES} entries`);
    }
    nodes = listed;
  }
  const clip = Object.hasOwn(value, "clip") ? expectVariantOptionalId(value.clip) : null;
  const pose = Object.hasOwn(value, "pose") ? expectVariantOptionalId(value.pose) : null;
  if (!Object.hasOwn(value, "skin")) {
    throw new VariantArgumentError("missing field `skin`");
  }
  const skin = expectVariantString(value.skin);
  return { clip, pose, skin, times_s, nodes };
}

function toolApply(
  env: ToolEnvironment,
  session: AnimatorSession,
  args: Record<string, unknown>,
): BridgeEnvelope {
  if (!isLoaded(session)) {
    return failure(0, "not_loaded", "no document is loaded");
  }
  const revision = currentRevision(session);
  for (const key of Object.keys(args)) {
    if (
      key !== "base_revision" &&
      key !== "command" &&
      key !== "commands" &&
      key !== "preview" &&
      key !== "sample" &&
      key !== "variants"
    ) {
      return parseArgsFailure(revision, `unknown field ${key}`);
    }
  }
  if (!isNonNegativeInteger(args.base_revision)) {
    return parseArgsFailure(revision, "base_revision must be an integer >= 0");
  }
  if (args.preview !== undefined && typeof args.preview !== "boolean") {
    return parseArgsFailure(revision, "preview must be a boolean");
  }
  const baseRevision = args.base_revision;
  const command = args.command === null ? undefined : args.command;
  const commands = args.commands === null ? undefined : args.commands;
  const preview = args.preview === true;
  let variants: unknown[][] | undefined;
  let sample: VariantRequest["sample"] | undefined;
  try {
    variants =
      Object.hasOwn(args, "variants") && args.variants !== null
        ? parseVariantBatches(args.variants)
        : undefined;
    sample =
      Object.hasOwn(args, "sample") && args.sample !== null
        ? parseVariantSample(args.sample)
        : undefined;
  } catch (error) {
    if (!(error instanceof VariantArgumentError)) throw error;
    return parseArgsFailure(revision, error.message);
  }

  if (command !== undefined && commands !== undefined) {
    return failure(
      revision,
      "invalid_argument",
      "provide either command or commands, not both",
    );
  }
  if (command === undefined && commands === undefined && variants === undefined) {
    // A stray `sample` reports its own reason before the missing batch.
    return failure(
      revision,
      "invalid_argument",
      sample === undefined ? "command or commands is required" : "sample is only valid with variants",
    );
  }
  if (variants !== undefined) {
    if (command !== undefined || commands !== undefined) {
      return failure(
        revision,
        "invalid_argument",
        "provide either command, commands or variants, not both",
      );
    }
    if (!preview) {
      return failure(revision, "invalid_argument", "variants requires preview: true");
    }
    if (sample === undefined) {
      return failure(revision, "invalid_argument", "variants requires a sample request");
    }
    return session.previewVariants(baseRevision, variants, sample);
  }
  if (sample !== undefined) {
    return failure(revision, "invalid_argument", "sample is only valid with variants");
  }

  if (preview) {
    // Same validators as the commit path, on a throwaway store: the live
    // document, revision, UI and both history stacks stay untouched.
    if (command !== undefined) {
      if (!isRecord(command)) {
        return parseArgsFailure(revision, "command must be an object");
      }
      return session.preview(baseRevision, command as unknown as Command);
    }
    if (!Array.isArray(commands) || !commands.every((item) => isRecord(item))) {
      return parseArgsFailure(revision, "commands must be an array of objects");
    }
    return session.preview(baseRevision, {
      type: "batch",
      commands: commands as unknown as Command[],
    });
  }

  let nextRevision: number;
  let metrics: Record<string, unknown>[] = [];
  try {
    if (command !== undefined) {
      if (!isRecord(command)) {
        return parseArgsFailure(revision, "command must be an object");
      }
      const applied = session.applyWithMetrics(
        baseRevision,
        command as unknown as Command,
      );
      nextRevision = applied.revision;
      metrics = applied.metrics;
    } else {
      if (!Array.isArray(commands) || !commands.every((item) => isRecord(item))) {
        return parseArgsFailure(revision, "commands must be an array of objects");
      }
      const applied = session.applyWithMetrics(baseRevision, {
        type: "batch",
        commands: commands as unknown as Command[],
      });
      nextRevision = applied.revision;
      metrics = applied.metrics;
    }
  } catch (error) {
    return failureFromError(error, revision);
  }
  notifyChange(env, { type: "apply", revision: nextRevision });
  return {
    ok: true,
    revision: nextRevision,
    ...(metrics.length === 0 ? {} : { metrics }),
  };
}

function toolHistory(
  env: ToolEnvironment,
  session: AnimatorSession,
  args: Record<string, unknown>,
  action: "undo" | "redo",
): BridgeEnvelope {
  if (!isLoaded(session)) {
    return failure(0, "not_loaded", "no document is loaded");
  }
  const revision = currentRevision(session);
  if (!hasExactKeys(args, ["base_revision"])) {
    return parseArgsFailure(revision, "base_revision is required");
  }
  if (!isNonNegativeInteger(args.base_revision)) {
    return parseArgsFailure(revision, "base_revision must be an integer >= 0");
  }
  let nextRevision: number;
  try {
    nextRevision =
      action === "undo"
        ? session.undo(args.base_revision)
        : session.redo(args.base_revision);
  } catch (error) {
    return failureFromError(error, revision);
  }
  notifyChange(env, { type: action, revision: nextRevision });
  return { ok: true, revision: nextRevision };
}

function toolSample(
  session: AnimatorSession,
  args: Record<string, unknown>,
): BridgeEnvelope {
  if (!isLoaded(session)) {
    return failure(0, "not_loaded", "no document is loaded");
  }
  const revision = currentRevision(session);
  for (const key of Object.keys(args)) {
    if (
      key !== "clip" &&
      key !== "pose" &&
      key !== "skin" &&
      key !== "time_s" &&
      key !== "nodes"
    ) {
      return parseArgsFailure(revision, `unknown field ${key}`);
    }
  }
  if (typeof args.skin !== "string") {
    return parseArgsFailure(revision, "skin must be a string");
  }
  if (typeof args.time_s !== "number" || !Number.isFinite(args.time_s)) {
    return parseArgsFailure(revision, "time_s must be a finite number");
  }
  if (
    args.clip !== undefined &&
    args.clip !== null &&
    typeof args.clip !== "string"
  ) {
    return parseArgsFailure(revision, "clip must be a string or null");
  }
  if (
    args.pose !== undefined &&
    args.pose !== null &&
    typeof args.pose !== "string"
  ) {
    return parseArgsFailure(revision, "pose must be a string or null");
  }
  let filter: string[] | null = null;
  if (args.nodes !== undefined && args.nodes !== null) {
    if (
      !Array.isArray(args.nodes) ||
      !args.nodes.every((node) => typeof node === "string")
    ) {
      return parseArgsFailure(revision, "nodes must be an array of strings or null");
    }
    filter = args.nodes as string[];
  }
  const request: SampleRequest = {
    clip: (args.clip as string | null | undefined) ?? null,
    pose: (args.pose as string | null | undefined) ?? null,
    skin: args.skin,
    time_s: args.time_s,
  };
  let sample: Sample;
  try {
    sample = session.sample(request);
  } catch (error) {
    return failureFromError(error, revision);
  }
  if (filter !== null) {
    const available = new Set(sample.nodes.map((node) => node.id));
    for (const node of filter) {
      if (!available.has(node)) {
        return failure(revision, "unknown_id", `unknown node ${node}`);
      }
    }
    const selected = new Set(filter);
    sample = {
      ...sample,
      nodes: sample.nodes.filter((node) => selected.has(node.id)),
    };
  }
  return { ok: true, revision, sample };
}

function toolAnalyze(
  session: AnimatorSession,
  args: Record<string, unknown>,
): BridgeEnvelope {
  if (!isLoaded(session)) {
    return failure(0, "not_loaded", "no document is loaded");
  }
  const revision = currentRevision(session);
  for (const key of Object.keys(args)) {
    if (
      key !== "clip" &&
      key !== "pose" &&
      key !== "skin" &&
      key !== "sample_count" &&
      key !== "contact_windows" &&
      key !== "joint_limits" &&
      key !== "thresholds" &&
      key !== "base_revision" &&
      key !== "mode" &&
      key !== "target" &&
      key !== "report"
    ) {
      return parseArgsFailure(revision, `unknown field ${key}`);
    }
  }
  const mode = args.mode === undefined ? "summary" : args.mode;
  if (mode !== "summary" && mode !== "full" && mode !== "report") {
    return parseArgsFailure(revision, "mode must be summary, full or report");
  }
  const target = args.target === undefined ? "motion" : args.target;
  if (target !== "motion" && target !== "mesh") {
    return parseArgsFailure(revision, "target must be motion or mesh");
  }
  if (
    args.base_revision !== undefined &&
    args.base_revision !== null &&
    typeof args.base_revision !== "number"
  ) {
    return parseArgsFailure(revision, "base_revision must be a number");
  }
  if (target === "mesh" && mode === "report") {
    return failure(
      revision,
      "invalid_argument",
      'target "mesh" applies only to mode "summary" and "full"',
    );
  }
  if (target === "mesh") {
    for (const key of ["contact_windows", "joint_limits"]) {
      if (Object.prototype.hasOwnProperty.call(args, key)) {
        return failure(
          revision,
          "invalid_argument",
          `${key} applies only to target "motion"`,
        );
      }
    }
  }
  let report: Record<string, unknown> | undefined;
  if (mode === "report" && Object.prototype.hasOwnProperty.call(args, "report")) {
    const parsed = parseReportMembers(args.report, revision);
    if ("ok" in parsed) return parsed;
    report = parsed.report;
  } else if (mode !== "report" && Object.prototype.hasOwnProperty.call(args, "report")) {
    return failure(revision, "invalid_argument", 'report applies only to mode "report"');
  }
  const request: Record<string, unknown> = {};
  for (const key of [
    "clip",
    "pose",
    "skin",
    "sample_count",
    "thresholds",
  ] as const) {
    if (Object.prototype.hasOwnProperty.call(args, key)) {
      request[key] = args[key];
    }
  }
  if (target === "motion") {
    for (const key of ["contact_windows", "joint_limits"] as const) {
      if (Object.prototype.hasOwnProperty.call(args, key)) {
        request[key] = args[key];
      }
    }
  }
  if (args.base_revision !== undefined && args.base_revision !== null) {
    request.base_revision = args.base_revision;
  }
  if (mode === "report") {
    for (const key of ["contact_windows", "joint_limits"] as const) {
      if (Object.prototype.hasOwnProperty.call(args, key)) {
        request[key] = args[key];
      }
    }
    Object.assign(request, report ?? {});
    let aggregated: MotionReportResult;
    try {
      aggregated = session.motionReport(request as unknown as MotionReportRequest);
    } catch (error) {
      return failureFromError(error, revision);
    }
    return {
      ok: true,
      revision: aggregated.revision,
      report: aggregated.report,
    };
  }
  if (target === "mesh") {
    let mesh: MeshTriangleDiagnosticsResult;
    try {
      mesh = session.diagnoseMeshTriangles(
        request as unknown as MeshTriangleDiagnosticsRequest,
      );
    } catch (error) {
      return failureFromError(error, revision);
    }
    if (mode === "full") {
      return { ok: true, revision: mesh.revision, report: mesh.report };
    }
    return {
      ok: true,
      revision: mesh.revision,
      summary: summarizeMesh(mesh.report),
    };
  }
  let result: MotionDiagnosticsResult;
  try {
    result = session.diagnoseMotion(
      request as unknown as MotionDiagnosticsRequest,
    );
  } catch (error) {
    return failureFromError(error, revision);
  }
  if (mode === "full") {
    return { ok: true, revision: result.revision, report: result.report };
  }
  return {
    ok: true,
    revision: result.revision,
    summary: summarizeMotion(result.report),
  };
}

function toolExport(
  session: AnimatorSession,
  args: Record<string, unknown>,
): BridgeEnvelope {
  if (!isLoaded(session)) {
    return failure(0, "not_loaded", "no document is loaded");
  }
  const revision = currentRevision(session);
  for (const key of Object.keys(args)) {
    if (key !== "format") return parseArgsFailure(revision, `unknown field ${key}`);
  }
  const format = args.format === undefined ? "json" : args.format;
  if (format !== "json" && format !== "ron") {
    return parseArgsFailure(revision, "format must be json or ron");
  }
  try {
    const result =
      format === "ron" ? session.exportRon() : session.exportJson();
    return {
      ok: true,
      revision: result.revision,
      format: result.format,
      document: result.document,
    };
  } catch (error) {
    return failureFromError(error, revision);
  }
}

type GenerateKind =
  | "breathing"
  | "walk_cycle"
  | "anticipation"
  | "follow_through";

function generateSummary(
  kind: GenerateKind,
  request: Record<string, unknown>,
  clip: GeneratedClipResult["clip"],
  document: AnimDocument | undefined,
  revision: number,
): BridgeEnvelope {
  const nodeIds = clip.transform_tracks.map((track) => track.node);
  return {
    ok: true,
    revision,
    clip: clip.id,
    kind,
    name: clip.name,
    duration_s: clip.duration_s,
    looping: clip.looping,
    node_ids: nodeIds,
    track_count: clip.transform_tracks.length,
    key_count: clip.transform_tracks.reduce(
      (total, track) =>
        total +
        track.translation.length +
        track.rotation.length +
        track.scale.length,
      0,
    ),
    // The standalone tool layer applies the same shared rule, so both
    // surfaces report identical entries for the same document and request.
    ...(kind === "walk_cycle"
      ? { feedback: walkCycleFeedback(kind, request, clip, document) }
      : {}),
  };
}

function toolGenerate(
  env: ToolEnvironment,
  session: AnimatorSession,
  args: Record<string, unknown>,
): BridgeEnvelope {
  if (!isLoaded(session)) {
    return failure(0, "not_loaded", "no document is loaded");
  }
  const revision = currentRevision(session);
  for (const key of Object.keys(args)) {
    if (key !== "base_revision" && key !== "kind" && key !== "request") {
      return parseArgsFailure(revision, `unknown field ${key}`);
    }
  }
  if (!isNonNegativeInteger(args.base_revision)) {
    return parseArgsFailure(revision, "base_revision must be an integer >= 0");
  }
  const baseRevision = args.base_revision;
  const kind = args.kind;
  if (
    kind !== "breathing" &&
    kind !== "walk_cycle" &&
    kind !== "anticipation" &&
    kind !== "follow_through"
  ) {
    return parseArgsFailure(
      revision,
      "kind must be breathing, walk_cycle, anticipation or follow_through",
    );
  }
  if (!isRecord(args.request)) {
    return parseArgsFailure(revision, "request must be an object");
  }
  const request = args.request;
  if (Object.prototype.hasOwnProperty.call(request, "base_revision")) {
    return parseArgsFailure(
      revision,
      "request must not contain base_revision; use the tool base_revision",
    );
  }
  if (baseRevision !== revision) {
    return failure(
      revision,
      "stale_revision",
      `base_revision ${baseRevision} does not match current revision ${revision}`,
      { expected: baseRevision, actual: revision },
    );
  }

  let generated: GeneratedClipResult;
  try {
    generated =
      kind === "breathing"
        ? session.generateBreathing(request as unknown as BreathingRequest)
        : kind === "walk_cycle"
          ? session.generateWalkCycle(request as unknown as WalkCycleRequest)
          : kind === "anticipation"
            ? session.generateAnticipation(request as unknown as AnticipationRequest)
            : session.generateFollowThrough(request as unknown as FollowThroughRequest);
  } catch (error) {
    return failureFromError(error, revision);
  }

  let nextRevision: number;
  let document: AnimDocument | undefined;
  try {
    const snapshot = session.snapshot();
    document = snapshot.document;
    const next: AnimDocument = {
      ...snapshot.document,
      clips: [...snapshot.document.clips, generated.clip],
    };
    nextRevision = session.apply(baseRevision, {
      type: "replace_document",
      document: next,
    });
  } catch (error) {
    return failureFromError(error, revision);
  }
  notifyChange(env, { type: "apply", revision: nextRevision });
  return generateSummary(kind, request, generated.clip, document, nextRevision);
}

function toolVariants(
  session: AnimatorSession,
  args: Record<string, unknown>,
): BridgeEnvelope {
  if (!isLoaded(session)) {
    return failure(0, "not_loaded", "no document is loaded");
  }
  const revision = currentRevision(session);
  for (const key of Object.keys(args)) {
    if (key !== "request" && key !== "times_s" && key !== "nodes") {
      return parseArgsFailure(revision, `unknown field ${key}`);
    }
  }
  if (!isRecord(args.request)) {
    return parseArgsFailure(revision, "request must be an object");
  }
  if (
    args.times_s !== undefined &&
    (!Array.isArray(args.times_s) ||
      args.times_s.length > 16 ||
      !args.times_s.every((time) => typeof time === "number" && Number.isFinite(time)))
  ) {
    return parseArgsFailure(revision, "times_s must be at most 16 finite numbers");
  }
  if (
    args.nodes !== undefined &&
    (!Array.isArray(args.nodes) ||
      args.nodes.length > 32 ||
      !args.nodes.every((node) => typeof node === "string"))
  ) {
    return parseArgsFailure(revision, "nodes must be at most 32 strings");
  }
  let preview: {
    ok: boolean;
    revision: number;
    variants?: unknown;
    error?: unknown;
  };
  try {
    preview = session.previewMotionVariants({
      request: args.request,
      ...(args.times_s !== undefined ? { times_s: args.times_s as number[] } : {}),
      ...(args.nodes !== undefined ? { nodes: args.nodes as string[] } : {}),
    });
  } catch (error) {
    return failureFromError(error, revision);
  }
  if (!preview.ok) {
    const error = preview.error;
    return {
      ok: false,
      revision:
        typeof preview.revision === "number" ? preview.revision : revision,
      error: isRecord(error)
        ? (error as unknown as WireError)
        : {
            code: "motion_variant_error",
            message: "motion variant preview failed",
          },
    };
  }
  return {
    ok: true,
    revision: preview.revision,
    variants: preview.variants,
  };
}

/** Browser-side peer for the opt-in `avengine-animator-mcp-bridge-v1` wire. */
export class BrowserMcpBridgeClient {
  private readonly port: number;
  private secret: string | null;
  private readonly env: ToolEnvironment;
  private readonly onConnectionStatus?: (
    status: BridgeConnectionStatus,
  ) => void;
  private readonly createWebSocket: (url: string) => WebSocket;
  private socket: WebSocket | null = null;
  private state: BridgeConnectionStatus = { state: "idle" };
  private connected = false;
  private userClosed = false;
  private protocolError: string | null = null;
  private work: Promise<void> = Promise.resolve();
  private connectResolve: (() => void) | null = null;
  private connectReject: ((error: Error) => void) | null = null;
  private connectPromise: Promise<void> | null = null;
  private closeResolve: (() => void) | null = null;
  private closePromise: Promise<void> | null = null;

  private readonly video: VideoJobTable | null;
  private readonly assetHost?: AssetHost;
  private assets?: ReturnType<typeof createAssets>;

  constructor(options: BrowserMcpBridgeOptions) {
    this.port = validatePort(options.port);
    this.secret = validateSecret(options.secret);
    this.env = {
      getSession: options.getSession,
      getCheckpoints: options.getCheckpoints,
      onChange: options.onChange,
      guardOpen: options.guardOpen,
      onPreview: options.onPreview,
      onScreenshot: options.onScreenshot,
      onView: options.onView,
      getSelectedClip: options.getSelectedClip,
      video: options.onVideoExport
        ? new VideoJobTable({
            run: options.onVideoExport,
            live: options.getSession,
            ...(options.videoIdleTimeoutMs !== undefined
              ? { idleTimeoutMs: options.videoIdleTimeoutMs }
              : {}),
          })
        : null,
    };
    this.video = this.env.video;
    this.assetHost = options.assetHost;
    this.onConnectionStatus = options.onConnectionStatus;
    this.createWebSocket =
      options.createWebSocket ??
      ((url: string) => new WebSocket(url));
  }

  get status(): BridgeConnectionStatus {
    return this.state;
  }

  get url(): string {
    return bridgeWebSocketUrl(this.port);
  }

  private setStatus(status: BridgeConnectionStatus): void {
    this.state = status;
    try {
      this.onConnectionStatus?.(status);
    } catch {
      // Status observers are passive; keep the transport robust.
    }
  }

  private failConnect(message: string): void {
    const reject = this.connectReject;
    this.connectResolve = null;
    this.connectReject = null;
    if (reject) reject(Error(message));
  }

  /** Open the loopback WebSocket and complete bridge authentication. */
  connect(): Promise<void> {
    if (this.connectPromise) return this.connectPromise;
    if (this.state.state !== "idle") {
      return Promise.reject(Error("bridge client can only connect once"));
    }
    const url = bridgeWebSocketUrl(this.port);
    this.setStatus({ state: "connecting" });
    this.connectPromise = new Promise<void>((resolve, reject) => {
      this.connectResolve = resolve;
      this.connectReject = reject;
    });

    let socket: WebSocket;
    try {
      socket = this.createWebSocket(url);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus({ state: "error", message: "WebSocket connect failed" });
      this.failConnect(`WebSocket connect failed: ${message}`);
      return this.connectPromise;
    }
    this.socket = socket;

    socket.onopen = () => {
      if (this.userClosed) {
        socket.close(1000, "client closing");
        return;
      }
      this.setStatus({ state: "authenticating" });
      const secret = this.secret;
      if (secret === null) {
        this.failConnect("bridge secret was already cleared");
        socket.close(1008, "unauthorized");
        return;
      }
      try {
        socket.send(
          JSON.stringify({
            type: "bridge_auth",
            protocol: BRIDGE_PROTOCOL,
            secret,
          }),
        );
      } catch {
        this.failConnect("bridge authentication send failed");
        socket.close(1002, "send failed");
        return;
      } finally {
        this.secret = null;
      }
    };

    socket.onmessage = (event: MessageEvent) => {
      this.handleMessage(event.data);
    };

    socket.onerror = () => {
      if (!this.connected) {
        this.failConnect("bridge WebSocket error before authentication");
      }
    };

    socket.onclose = (event: CloseEvent) => {
      this.socket = null;
      this.connected = false;
      // A lost session cannot finish or hand over bytes: cancel and free them.
      this.video?.dispose();
      this.assets?.close();
      const code = event.code;
      const reason = event.reason;
      if (this.userClosed) {
        this.setStatus({ state: "closed", code, reason });
      } else if (this.protocolError !== null) {
        this.setStatus({
          state: "error",
          message: this.protocolError,
          code,
        });
      } else if (this.state.state === "connected") {
        this.setStatus({ state: "disconnected", code, reason });
      } else {
        this.failConnect(
          `bridge connection closed before authentication (code ${code})`,
        );
        this.setStatus({
          state: "error",
          message: `WebSocket closed before authentication (code ${code})`,
          code,
        });
      }
      const resolve = this.closeResolve;
      this.closeResolve = null;
      if (resolve) resolve();
    };

    return this.connectPromise;
  }

  private handleMessage(data: unknown): void {
    const socket = this.socket;
    if (!socket || this.userClosed || this.protocolError !== null) return;
    if (typeof data !== "string") {
      this.failProtocol("binary frame is not supported");
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(data);
    } catch {
      this.failProtocol("malformed JSON message");
      return;
    }
    if (!isRecord(message)) {
      this.failProtocol("message must be a JSON object");
      return;
    }
    if (!this.connected) {
      if (
        !hasExactKeys(message, ["type", "protocol"]) ||
        message.type !== "bridge_auth_ok" ||
        message.protocol !== BRIDGE_PROTOCOL
      ) {
        this.failProtocol("invalid bridge authentication acknowledgement");
        return;
      }
      this.connected = true;
      if (this.assetHost) this.assets = createAssets(this.assetHost);
      const resolve = this.connectResolve;
      this.connectResolve = null;
      this.connectReject = null;
      this.setStatus({ state: "connected" });
      if (resolve) resolve();
      return;
    }

    if (
      !hasExactKeys(message, ["type", "id", "name", "arguments"]) ||
      message.type !== "tool_request" ||
      typeof message.id !== "string" ||
      message.id.length === 0 ||
      typeof message.name !== "string" ||
      !(TOOL_NAMES as readonly string[]).includes(message.name) ||
      !isRecord(message.arguments)
    ) {
      this.failProtocol("invalid tool request message");
      return;
    }
    const id = message.id;
    const name = message.name as BridgeToolName;
    const args = message.arguments;
    this.work = this.work.then(
      () => this.runRequest(id, name, args),
      () => this.runRequest(id, name, args),
    );
  }

  private async runRequest(
    id: string,
    name: BridgeToolName,
    args: Record<string, unknown>,
  ): Promise<void> {
    let result: BridgeToolResult;
    if (name === "animator_assets") {
      result = this.assets ? await this.assets.call(args) : {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: "Live assets unavailable" }) }],
      };
    } else if (name === "animator_screenshot") {
      const session = this.env.getSession();
      const parsed = parseScreenshotArgs(args);
      if (!parsed.ok) {
        let revision = 0;
        try {
          revision = session && isLoaded(session) ? currentRevision(session) : 0;
        } catch {}
        result = successText(
          failure(revision, "parse_error", `parse arguments: ${parsed.message}`),
        );
      } else {
        try {
          // The shared capture path renders the requested frame and overlays
          // from the document, so it answers every valid request shape without
          // a presented canvas to copy.
          const clean =
            session && isLoaded(session)
              ? await this.env.onScreenshot?.(session, parsed.request)
              : null;
          if (clean) {
            result = clean;
          } else {
            let revision = 0;
            try {
              revision = session && isLoaded(session) ? currentRevision(session) : 0;
            } catch {}
            result = successText(
              session && isLoaded(session)
                ? failure(
                    revision,
                    "stage_unavailable",
                    "a single visible editor stage is required",
                  )
                : failure(0, "not_loaded", "no active animator session"),
            );
          }
        } catch (error) {
          result = successText(failureFromError(error, 0));
        }
      }
    } else if (name === "animator_preview") {
      result = await executePreview(this.env, args);
      const message = JSON.stringify({ type: "tool_result", id, result });
      if (utf8ByteLength(message) > MAX_BRIDGE_MESSAGE_BYTES) {
        result = successText(
          failure(
            resultRevision(result),
            "invalid_argument",
            "preview result exceeds bridge message limit",
          ),
        );
      }
    } else if (name === "animator_export_video") {
      // One bounded validation/transfer step per call; the encode itself runs
      // as a browser-side job and never blocks this tool response. Successes are
      // the exact `{id,state,...}` objects the Rust bridge accepts, failures are
      // exactly `{ok:false,error:{code,message}}`; this tool never carries a
      // revision.
      result = videoToolResult(await executeVideoTool(this.env, args));
      const message = JSON.stringify({ type: "tool_result", id, result });
      if (utf8ByteLength(message) > MAX_BRIDGE_MESSAGE_BYTES) {
        result = videoToolResult(
          videoFailure(
            "invalid_argument",
            "video result exceeds bridge message limit",
          ),
        );
      }
    } else {
      const envelope = await executeTool(this.env, name, args);
      result = successText(envelope);
    }
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(
        JSON.stringify({
          type: "tool_result",
          id,
          result,
        }),
      );
    } catch {
      // A closed transport drops the response; the peer reports unavailable.
    }
  }

  private failProtocol(message: string): void {
    this.assets?.close();
    this.protocolError = message;
    const socket = this.socket;
    if (!socket) return;
    if (!this.connected) {
      this.failConnect(`bridge protocol error: ${message}`);
    }
    try {
      socket.close(1002, "protocol error");
    } catch {
      // Socket may already be closed.
    }
  }

  /**
   * Gracefully close the peer. Clean server EOF may also have closed it first.
   */
  close(code = 1000, reason = "client closing"): Promise<void> {
    this.userClosed = true;
    this.assets?.close();
    this.video?.dispose();
    if (this.closePromise) return this.closePromise;
    const socket = this.socket;
    if (!socket || socket.readyState === WebSocket.CLOSED) {
      this.closePromise = Promise.resolve();
      return this.closePromise;
    }
    this.closePromise = new Promise<void>((resolve) => {
      this.closeResolve = resolve;
      try {
        socket.close(code, reason);
      } catch {
        this.closeResolve = null;
        resolve();
      }
    });
    return this.closePromise;
  }
}

export async function connectBrowserMcpBridge(
  options: BrowserMcpBridgeOptions,
): Promise<BrowserMcpBridgeClient> {
  const client = new BrowserMcpBridgeClient(options);
  await client.connect();
  return client;
}
