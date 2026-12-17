// Bridge-only `animator_export_video` transfer jobs.
//
// One browser-side job table per bridge connection. `begin` starts the editor's
// own `exportVideo` adapter (through the injected `run` callback) and returns
// immediately; `status`, `chunk` and `end` each stay short and bounded so the
// MCP tool calls never hold a transport open for a whole encode. The exported
// bytes never leave this module except as capped base64 chunks of the final
// file, and no arbitrary path is ever accepted here.
//
// Ownership rules honoured by this module: it never renders, captures pixels,
// edits the document, uploads anything or keeps a second document store. The
// document is only read for the revision staleness guard, which cancels a job
// whose document changed while it was running.

import type { AnimatorSession } from "../session";
import type { VideoOptions } from "../video/exportVideo";
import type { BridgeToolResult } from "./client";

/**
 * Exact success shapes accepted by the Rust bridge (`valid_video_export_tool_result`).
 * No `ok` or `revision` field is allowed on a success object.
 */
export type VideoSuccess =
  | { id: string; state: "running"; progress: number }
  | { id: string; state: "ready"; size: number; sha256: string; mime: string }
  | { id: string; state: "chunk"; offset: number; data: string }
  | { id: string; state: "ended" };

/** Exact failure envelope: `{ ok: false, error: { code, message } }` and nothing else. */
export type VideoFailure = {
  ok: false;
  error: { code: string; message: string };
};

export type VideoEnvelope = VideoSuccess | VideoFailure;

/** Raw bytes returned by one `chunk` call (standard base64 in the envelope). */
export const VIDEO_CHUNK_BYTES = 393216;
/** Hard export ceiling; `maxBytes` may only narrow it. */
export const VIDEO_MAX_BYTES = 67108864;
/** A job with no tool call for this long is cancelled and its bytes dropped. */
export const VIDEO_IDLE_TIMEOUT_MS = 60000;
export const VIDEO_MAX_REPEATS = 10;
/**
 * Unfinished export jobs one connection may hold. The MCP bridge tracks the
 * same number of transfers, so a `clips` batch of eight starts here and the
 * ninth job is refused. Only one encoder runs at a time; the rest wait in
 * order, so a tab never runs several exports at once.
 */
export const VIDEO_MAX_JOBS = 8;

const VIDEO_FORMATS = ["mp4", "webm", "gif", "webp"] as const;
const VIDEO_PRESETS = ["compact", "standard", "high"] as const;
const VIDEO_ID = /^[0-9a-f]{32}$/;
const VIDEO_COLOR = /^#[0-9A-Fa-f]{6}$/;
const MAX_ID_LENGTH = 128;

type VideoFormat = (typeof VIDEO_FORMATS)[number];

const VIDEO_MIME: Record<VideoFormat, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
  gif: "image/gif",
  webp: "image/webp",
};

/** Starts the editor's export adapter; wired by the caller, never imported here. */
export type VideoExportRun = (
  options: VideoOptions,
  signal: AbortSignal,
  progress: (fraction: number) => void,
) => Promise<Blob>;

export type VideoJobTableOptions = {
  run: VideoExportRun;
  /** Current session, used only for the identity/revision staleness guard. */
  live: () => AnimatorSession | null;
  idleTimeoutMs?: number;
};

type VideoJob = {
  id: string;
  options: VideoOptions;
  mime: string;
  session: AnimatorSession;
  revision: number;
  state: "running" | "ready" | "failed";
  failure: { code: string; message: string } | null;
  progress: number;
  blob: Blob | null;
  size: number;
  sha256: string;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout> | null;
  armedAt: number;
  /** Set when the job reached the encoder; queued jobs keep their slot instead. */
  started: boolean;
};

type VideoToolRequest =
  | { action: "begin"; options: VideoOptions }
  | { action: "status" | "end"; id: string }
  | { action: "chunk"; id: string; offset: number };

type VideoParseResult =
  | { ok: true; request: VideoToolRequest }
  | { ok: false; message: string };

export type VideoToolEnvironment = {
  getSession: () => AnimatorSession | null;
  video: VideoJobTable | null;
};

/** Keep a wire error code to the accepted lowercase snake-case token shape. */
function snakeCode(value: unknown, fallback: string): string {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 64 &&
    /^[a-z][a-z0-9_]*$/.test(value)
    ? value
    : fallback;
}

function fail(code: string, message: string): VideoFailure {
  return {
    ok: false,
    error: { code: snakeCode(code, "export_failed"), message: sanitizeVideoError(message) },
  };
}

/** Build the exact failure envelope for a tool-level rejection. */
export function videoFailure(code: string, message: string): VideoFailure {
  return fail(code, message);
}

/** Wrap one envelope as the tool's single text content item. */
export function videoToolResult(envelope: VideoEnvelope): BridgeToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(envelope) }],
    isError: "ok" in envelope && envelope.ok === false,
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Keep an encoder error useful without leaking a filesystem path or any
 * control characters into the agent-facing text.
 */
export function sanitizeVideoError(message: string): string {
  const cleaned = message
    .replace(/[A-Za-z]:\\[^\s"']*/g, "<path>")
    .replace(/\/[^\s"']*\/[^\s"']*/g, "<path>")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  return cleaned.length > 0 ? cleaned : "video export failed";
}

function revisionOf(session: AnimatorSession | null): number {
  if (!session) return 0;
  try {
    return session.revision;
  } catch {
    return 0;
  }
}

function randomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let id = "";
  for (const byte of bytes) id += byte.toString(16).padStart(2, "0");
  return id;
}

async function sha256Hex(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  let hex = "";
  for (const byte of new Uint8Array(digest)) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += step) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + step));
  }
  return btoa(binary);
}

function readClip(
  value: unknown,
  key: string,
): { ok: true; value: string | null } | { ok: false; message: string } {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== "string") {
    return { ok: false, message: `${key} must be a string or null` };
  }
  if (value.length === 0 || value.length > MAX_ID_LENGTH) {
    return {
      ok: false,
      message: `${key} must be 1..${MAX_ID_LENGTH} characters or null`,
    };
  }
  return { ok: true, value };
}

function parseOptions(value: unknown): VideoOptions | string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "options must be an object";
  }
  const options = value as Record<string, unknown>;
  for (const key of Object.keys(options)) {
    if (
      key !== "clip" &&
      key !== "skin" &&
      key !== "format" &&
      key !== "preset" &&
      key !== "background" &&
      key !== "repeats" &&
      key !== "maxBytes"
    ) {
      return `unknown options field ${key}`;
    }
  }
  for (const key of [
    "clip",
    "skin",
    "format",
    "preset",
    "background",
    "repeats",
  ]) {
    if (
      !Object.prototype.hasOwnProperty.call(options, key) ||
      options[key] === undefined
    ) {
      return `${key} is required`;
    }
  }
  const clip = readClip(options.clip, "clip");
  if (!clip.ok) return clip.message;
  const skin = readClip(options.skin, "skin");
  if (!skin.ok) return skin.message;
  if (
    typeof options.format !== "string" ||
    !(VIDEO_FORMATS as readonly string[]).includes(options.format)
  ) {
    return "format must be mp4, webm, gif or webp";
  }
  const format = options.format as VideoFormat;
  if (
    typeof options.preset !== "string" ||
    !(VIDEO_PRESETS as readonly string[]).includes(options.preset)
  ) {
    return "preset must be compact, standard or high";
  }
  if (typeof options.background !== "string") {
    return "background must be #RRGGBB or transparent";
  }
  const background = options.background;
  if (background !== "transparent" && !VIDEO_COLOR.test(background)) {
    return "background must be #RRGGBB or transparent";
  }
  if (background === "transparent" && format === "mp4") {
    return "mp4 does not support a transparent background";
  }
  if (
    typeof options.repeats !== "number" ||
    !Number.isInteger(options.repeats) ||
    options.repeats < 1 ||
    options.repeats > VIDEO_MAX_REPEATS
  ) {
    return `repeats must be an integer 1..${VIDEO_MAX_REPEATS}`;
  }
  let maxBytes: number | undefined;
  if (options.maxBytes !== undefined) {
    if (
      typeof options.maxBytes !== "number" ||
      !Number.isInteger(options.maxBytes) ||
      options.maxBytes < 1 ||
      options.maxBytes > VIDEO_MAX_BYTES
    ) {
      return `maxBytes must be an integer 1..${VIDEO_MAX_BYTES}`;
    }
    maxBytes = options.maxBytes;
  }
  return {
    clip: clip.value,
    skin: skin.value,
    format,
    preset: options.preset as VideoOptions["preset"],
    background,
    repeats: options.repeats,
    ...(maxBytes !== undefined ? { maxBytes } : {}),
  };
}

function parseArgs(args: Record<string, unknown>): VideoParseResult {
  const action = args.action;
  if (action === "begin") {
    for (const key of Object.keys(args)) {
      if (key !== "action" && key !== "options") {
        return { ok: false, message: `unknown field ${key}` };
      }
    }
    if (!Object.prototype.hasOwnProperty.call(args, "options")) {
      return { ok: false, message: "options is required" };
    }
    const options = parseOptions(args.options);
    if (typeof options === "string") return { ok: false, message: options };
    return { ok: true, request: { action: "begin", options } };
  }
  if (action === "status" || action === "end") {
    for (const key of Object.keys(args)) {
      if (key !== "action" && key !== "id") {
        return { ok: false, message: `unknown field ${key}` };
      }
    }
    if (typeof args.id !== "string" || !VIDEO_ID.test(args.id)) {
      return { ok: false, message: "id must be 32 lowercase hex characters" };
    }
    return { ok: true, request: { action, id: args.id } };
  }
  if (action === "chunk") {
    for (const key of Object.keys(args)) {
      if (key !== "action" && key !== "id" && key !== "offset") {
        return { ok: false, message: `unknown field ${key}` };
      }
    }
    if (typeof args.id !== "string" || !VIDEO_ID.test(args.id)) {
      return { ok: false, message: "id must be 32 lowercase hex characters" };
    }
    if (
      typeof args.offset !== "number" ||
      !Number.isInteger(args.offset) ||
      args.offset < 0
    ) {
      return { ok: false, message: "offset must be an integer >= 0" };
    }
    return {
      ok: true,
      request: { action: "chunk", id: args.id, offset: args.offset },
    };
  }
  return {
    ok: false,
    message: "action must be begin, status, chunk or end",
  };
}

/**
 * Up to `VIDEO_MAX_JOBS` jobs per connection, each addressed by its own id.
 * One encoder runs at a time and the next job starts when the running one
 * settles, so begin/status/chunk/end stay per-job while a batch of clips can
 * start in one call. Progress is monotonic and only ever moves forward while a
 * job runs; the finished file is held once, and every chunk reads a bounded
 * slice of it.
 */
export class VideoJobTable {
  private readonly run: VideoExportRun;
  private readonly live: () => AnimatorSession | null;
  private readonly idleTimeoutMs: number;
  private readonly jobs = new Map<string, VideoJob>();
  private running: VideoJob | null = null;

  constructor(options: VideoJobTableOptions) {
    this.run = options.run;
    this.live = options.live;
    this.idleTimeoutMs = options.idleTimeoutMs ?? VIDEO_IDLE_TIMEOUT_MS;
    if (!Number.isInteger(this.idleTimeoutMs) || this.idleTimeoutMs < 1) {
      throw Error("video idle timeout must be a positive integer");
    }
  }

  /** Id of the job the encoder is working on, if any. */
  get activeId(): string | null {
    return this.running?.id ?? null;
  }

  begin(session: AnimatorSession, options: VideoOptions): VideoSuccess | VideoFailure {
    this.pruneFailed();
    if (this.jobs.size >= VIDEO_MAX_JOBS) {
      return fail(
        "invalid_argument",
        `at most ${VIDEO_MAX_JOBS} unfinished video exports on one connection`,
      );
    }
    const revision = revisionOf(session);
    if (!Object.hasOwn(VIDEO_MIME, options.format)) {
      return fail("invalid_argument", "format must be mp4, webm, gif or webp");
    }
    const mime = VIDEO_MIME[options.format as VideoFormat];
    const missing = missingSelection(session, options);
    if (missing !== null) return fail(missing.code, missing.message);
    const job: VideoJob = {
      id: randomId(),
      options,
      mime,
      session,
      revision,
      state: "running",
      failure: null,
      progress: 0,
      blob: null,
      size: 0,
      sha256: "",
      controller: new AbortController(),
      timer: null,
      armedAt: 0,
      started: false,
    };
    this.jobs.set(job.id, job);
    this.pump();
    return { id: job.id, state: "running", progress: 0 };
  }

  status(id: string): VideoSuccess | VideoFailure {
    const found = this.current(id);
    if (!found.ok) return found.envelope;
    const job = found.job;
    if (this.checkStale(job)) return this.failureEnvelope(job);
    if (job.state === "failed") return this.failureEnvelope(job);
    this.touch(job);
    if (job.state === "running") {
      return { id: job.id, state: "running", progress: job.progress };
    }
    return {
      id: job.id,
      state: "ready",
      size: job.size,
      sha256: job.sha256,
      mime: job.mime,
    };
  }

  async chunk(id: string, offset: number): Promise<VideoSuccess | VideoFailure> {
    const found = this.current(id);
    if (!found.ok) return found.envelope;
    const job = found.job;
    if (this.checkStale(job)) return this.failureEnvelope(job);
    if (job.state === "failed") return this.failureEnvelope(job);
    if (job.state !== "ready" || job.blob === null) {
      return fail("invalid_argument", "video export is not ready");
    }
    if (offset >= job.size) {
      return fail("invalid_argument", "offset must be less than size");
    }
    const end = Math.min(offset + VIDEO_CHUNK_BYTES, job.size);
    const bytes = new Uint8Array(
      await job.blob.slice(offset, end).arrayBuffer(),
    );
    this.touch(job);
    return {
      id: job.id,
      state: "chunk",
      offset,
      data: toBase64(bytes),
    };
  }

  end(id: string): VideoSuccess | VideoFailure {
    const found = this.current(id);
    if (!found.ok) return found.envelope;
    const job = found.job;
    const endedId = job.id;
    this.jobs.delete(endedId);
    if (this.running === job) this.running = null;
    this.clear(job);
    this.pump();
    return { id: endedId, state: "ended" };
  }

  /** Abort every job and drop its bytes; used on disconnect and unmount. */
  dispose(): void {
    for (const job of this.jobs.values()) this.clear(job);
    this.jobs.clear();
    this.running = null;
  }

  private current(
    id: string,
  ): { ok: true; job: VideoJob } | { ok: false; envelope: VideoFailure } {
    const job = this.jobs.get(id);
    if (!job) {
      return {
        ok: false,
        envelope: fail("unknown_id", "no such video export"),
      };
    }
    return { ok: true, job };
  }

  private failureEnvelope(job: VideoJob): VideoFailure {
    const failure = job.failure ?? {
      code: "export_failed",
      message: "video export failed",
    };
    return fail(failure.code, failure.message);
  }

  private async export(job: VideoJob): Promise<void> {
    try {
      const blob = await this.run(job.options, job.controller.signal, (value) =>
        this.progress(job, value),
      );
      if (!this.started(job) || job.state !== "running") {
        this.settle(job);
        return;
      }
      if (!(blob instanceof Blob)) {
        throw Error("video export did not return a Blob");
      }
      if (blob.type !== job.mime) {
        const error = Error(
          `video export returned ${blob.type || "no mime type"} instead of ${job.mime}`,
        );
        (error as Error & { code?: string }).code = "wrong_format";
        throw error;
      }
      if (!Number.isInteger(blob.size) || blob.size < 1) {
        throw Error("video export returned an empty file");
      }
      if (blob.size > VIDEO_MAX_BYTES) {
        throw Object.assign(
          Error(`video export is ${blob.size} bytes, above ${VIDEO_MAX_BYTES}`),
          { code: "byte_cap_exceeded" },
        );
      }
      const sha256 = await sha256Hex(blob);
      if (!this.started(job) || job.state !== "running") {
        this.settle(job);
        return;
      }
      job.blob = blob;
      job.size = blob.size;
      job.sha256 = sha256;
      job.state = "ready";
      job.progress = 1;
      this.touch(job);
    } catch (error) {
      this.setFailure(job, error);
    }
    this.settle(job);
  }

  private progress(job: VideoJob, value: number): void {
    if (!this.started(job) || job.state !== "running") return;
    const fraction =
      typeof value === "number" && Number.isFinite(value)
        ? Math.min(1, Math.max(0, value))
        : 0;
    if (fraction > job.progress) job.progress = fraction;
    // Re-arm at most a few times per idle window so a per-frame progress report
    // cannot thrash timers, while a stalled encoder still expires.
    if (job.timer === null || Date.now() - job.armedAt >= this.idleTimeoutMs >> 2) {
      this.touch(job);
    }
    // Abort mid-encode as soon as the document under the job changes; the
    // encoder rejects and the agent gets one clear stale_document error.
    this.checkStale(job);
  }

  private checkStale(job: VideoJob): boolean {
    if (job.state === "failed") return true;
    let live: AnimatorSession | null = null;
    try {
      live = this.live();
    } catch {
      live = null;
    }
    const stale =
      live !== job.session ||
      job.session.disposed === true ||
      revisionOf(job.session) !== job.revision;
    if (!stale) return false;
    this.setFailure(
      job,
      Object.assign(Error("document changed during video export"), {
        code: "stale_document",
      }),
    );
    return true;
  }

  private setFailure(job: VideoJob, error: unknown): void {
    if (job.state === "failed") return;
    job.state = "failed";
    job.blob = null;
    job.size = 0;
    job.sha256 = "";
    job.progress = 0;
    const rawCode = (error as { code?: unknown } | null)?.code;
    const aborted =
      error instanceof Error &&
      (error.name === "AbortError" || job.controller.signal.aborted);
    job.failure = {
      code: snakeCode(rawCode, aborted ? "aborted" : "export_failed"),
      message: aborted
        ? "video export was cancelled"
        : sanitizeVideoError(messageOf(error)),
    };
    try {
      job.controller.abort();
    } catch {
      // The signal is already aborted or the runtime refuses a second abort.
    }
    this.clearTimer(job);
  }

  private arm(job: VideoJob): void {
    this.clearTimer(job);
    job.armedAt = Date.now();
    job.timer = setTimeout(() => this.expire(job), this.idleTimeoutMs);
  }

  private touch(job: VideoJob): void {
    this.arm(job);
  }

  private expire(job: VideoJob): void {
    job.timer = null;
    if (this.running !== job) return;
    this.setFailure(
      job,
      Object.assign(Error("video export expired after inactivity"), {
        code: "timeout",
      }),
    );
    this.settle(job);
  }

  private clearTimer(job: VideoJob): void {
    if (job.timer !== null) {
      clearTimeout(job.timer);
      job.timer = null;
    }
  }

  private clear(job: VideoJob): void {
    this.clearTimer(job);
    try {
      job.controller.abort();
    } catch {
      // Already settled.
    }
    job.blob = null;
    job.size = 0;
    job.sha256 = "";
  }

  /** True while this job owns the encoder slot. */
  private started(job: VideoJob): boolean {
    return this.running === job;
  }

  /** Hand the encoder slot to the next queued job, or release it. */
  private settle(job: VideoJob): void {
    if (this.running !== job) return;
    this.running = null;
    this.pump();
  }

  private pump(): void {
    if (this.running !== null) return;
    for (const job of this.jobs.values()) {
      if (job.started || job.state !== "running") continue;
      job.started = true;
      this.running = job;
      this.arm(job);
      void this.export(job);
      return;
    }
  }

  /** Drop jobs that already failed so their slots are free for a begin. */
  private pruneFailed(): void {
    for (const [id, job] of this.jobs) {
      if (job.state !== "failed") continue;
      this.jobs.delete(id);
      if (this.running === job) this.running = null;
      this.clear(job);
    }
  }
}

/**
 * Refuse a clip or skin id the loaded document does not have before a job is
 * created, so one clip in a batch reports its own failure immediately instead
 * of starting a job that can only die later.
 */
function missingSelection(
  session: AnimatorSession,
  options: VideoOptions,
): { code: string; message: string } | null {
  if (options.clip === null && options.skin === null) return null;
  let document: {
    clips?: Array<{ id: string }>;
    skins?: Array<{ id: string }>;
  };
  try {
    document = session.snapshot().document as typeof document;
  } catch {
    return null;
  }
  if (
    options.clip !== null &&
    !(document.clips ?? []).some((clip) => clip.id === options.clip)
  ) {
    return {
      code: "unknown_clip",
      message: `no clip named ${JSON.stringify(options.clip)}`,
    };
  }
  if (
    options.skin !== null &&
    !(document.skins ?? []).some((skin) => skin.id === options.skin)
  ) {
    return {
      code: "unknown_skin",
      message: `no skin named ${JSON.stringify(options.skin)}`,
    };
  }
  return null;
}

/**
 * Validate and run one `animator_export_video` call. Successes are exactly one
 * of the four `VideoSuccess` shapes; every rejection is exactly
 * `{ ok: false, error: { code, message } }`.
 */
export async function executeVideoTool(
  env: VideoToolEnvironment,
  args: Record<string, unknown>,
): Promise<VideoSuccess | VideoFailure> {
  let session: AnimatorSession | null;
  try {
    session = env.getSession();
  } catch (error) {
    return fail("invalid_argument", messageOf(error));
  }
  if (!session) return fail("not_loaded", "no active animator session");
  if (!session.loaded) {
    return fail("not_loaded", "no document is loaded");
  }
  const parsed = parseArgs(args);
  if (!parsed.ok) {
    return fail("parse_error", `parse arguments: ${parsed.message}`);
  }
  const jobs = env.video;
  if (!jobs) {
    return fail("invalid_argument", "video export rejected: no onVideoExport callback");
  }
  const request = parsed.request;
  switch (request.action) {
    case "begin":
      return jobs.begin(session, request.options);
    case "status":
      return jobs.status(request.id);
    case "chunk":
      return await jobs.chunk(request.id, request.offset);
    case "end":
      return jobs.end(request.id);
  }
}
