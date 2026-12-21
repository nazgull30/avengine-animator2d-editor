// Bounded background jobs for the standalone `animator_export_html` tool.
//
// One registry owns every export job of one MCP session: a small map keyed by
// job id, a concurrency bound (`maxConcurrentJobs`), a maximum runtime per job
// (`maxJobRuntimeMs`), a terminal retention window (`jobTtlMs`), a bounded
// cancel grace (`cancelGraceMs`) and a bounded set of recently expired ids so
// a stale id answers `job_expired` rather than looking unknown. Terminal jobs
// stay idempotent for cancel.
//
// A job runs one async task with an AbortSignal, a progress callback and a
// commit fence. The task observes the signal at its phase boundaries and cleans
// up any staging file it created. Cancelling aborts the task, releases its
// concurrency slot only when the task settles or the bounded grace expires, and
// waits for that cleanup before returning. An in-flight commit is never
// reported as cancelled: cancellation waits for the fence, and a successful
// commit ends as the normal terminal result so a cancelled response can never
// replace an output file. Timers are unref'd so the stdio process still exits
// on EOF when a caller leaves a job running.

import { randomBytes } from "node:crypto";

/** Error codes this module can raise directly. */
export const REVIEW_JOB_ERROR_CODES = Object.freeze([
  "concurrent_limit",
  "job_expired",
  "job_not_found",
  "cancelled",
]);

/** One stable job failure with shared error fields. */
export class ReviewJobError extends Error {
  /**
   * @param {string} code Stable review error code.
   * @param {string} message Human-readable explanation.
   * @param {object} [details] Extra fields merged into the error body.
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "ReviewJobError";
    this.code = code;
    this.details = details && typeof details === "object" ? details : {};
  }
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Normalize any thrown value into the stable error body shape. */
export function reviewErrorBody(error) {
  if (error instanceof Error) {
    const code =
      typeof error.code === "string"
        ? error.code
        : error.name === "AbortError"
          ? "cancelled"
          : "internal_error";
    const details = isPlainObject(error.details) ? { ...error.details } : {};
    return { code, message: error.message || code, ...details };
  }
  if (isPlainObject(error)) {
    const { code, message, ...rest } = error;
    return {
      code: typeof code === "string" ? code : "internal_error",
      message: typeof message === "string" ? message : String(message ?? ""),
      ...rest,
    };
  }
  return { code: "internal_error", message: String(error) };
}

function cancelledBody(message = "The review export job was cancelled") {
  return { code: "cancelled", message };
}

function mergeProgress(base, update) {
  if (!isPlainObject(update)) return { ...base };
  const next = { ...base };
  for (const [key, value] of Object.entries(update)) {
    if (key === "fraction") {
      if (typeof value === "number" && Number.isFinite(value)) {
        next.fraction = Math.min(1, Math.max(0, value));
      }
      continue;
    }
    if (key === "phase") {
      if (typeof value === "string" && value.length > 0) next.phase = value;
      continue;
    }
    if (
      key === "projectIndex" ||
      key === "projectCount" ||
      key === "clipIndex" ||
      key === "clipCount" ||
      key === "frameIndex" ||
      key === "frameCount"
    ) {
      if (Number.isSafeInteger(value) && value >= 0) next[key] = value;
    }
  }
  if (typeof next.fraction !== "number") next.fraction = 0;
  return next;
}

function initialProgress() {
  return {
    phase: "queued",
    projectIndex: 0,
    projectCount: 0,
    clipIndex: 0,
    clipCount: 0,
    frameIndex: 0,
    frameCount: 0,
    fraction: 0,
  };
}

/** One registry of bounded export jobs. */
export class ReviewJobRegistry {
  /**
   * @param {object} options Registry options.
   * @param {object} options.limits Resolved review limits.
   * @param {() => number} [options.now] Clock, injectable for tests.
   * @param {() => string} [options.createId] Id generator, injectable.
   */
  constructor({ limits, now = () => Date.now(), createId } = {}) {
    if (!isPlainObject(limits)) throw new TypeError("ReviewJobRegistry requires limits");
    this.limits = limits;
    this.now = now;
    this.createId =
      typeof createId === "function"
        ? createId
        : () => `rv-${randomBytes(9).toString("hex")}`;
    this.jobs = new Map();
    this.slots = new Set();
    this.expired = new Set();
    this.maxExpiredIds = 2048;
    this.closed = false;
  }

  /** Number of jobs that still occupy a concurrency slot. */
  activeCount() {
    return this.slots.size;
  }

  /** True when a new job can start under the concurrency bound. */
  canStart() {
    return !this.closed && this.activeCount() < this.limits.maxConcurrentJobs;
  }

  /**
   * Start one bounded background job.
   *
   * @param {object} spec Job specification.
   * @param {(context: {
   *   signal: AbortSignal,
   *   progress: (update: object) => void,
   *   commit: (work: () => Promise<any>) => Promise<any>
   * }) => Promise<object>} spec.run The task; resolves to the compact job result.
   * @param {object} [spec.initialProgress] Initial progress fields.
   * @returns {object} The live job record (internal shape).
   */
  start({ run, initialProgress: progressSeed } = {}) {
    if (this.closed) {
      throw new ReviewJobError("cancelled", "the MCP session is closing and no new review job can start");
    }
    if (typeof run !== "function") {
      throw new TypeError("ReviewJobRegistry.start requires a run function");
    }
    if (!this.canStart()) {
      throw new ReviewJobError(
        "concurrent_limit",
        `At most ${this.limits.maxConcurrentJobs} review export jobs may run at once`,
        { maxConcurrentJobs: this.limits.maxConcurrentJobs },
      );
    }

    const id = this.createId();
    if (this.jobs.has(id)) {
      throw new ReviewJobError("internal_error", "the review job id generator returned a duplicate id");
    }
    const controller = new AbortController();
    let resolveDone;
    const done = new Promise((resolve) => {
      resolveDone = resolve;
    });
    let resolveTaskSettled;
    const taskSettledPromise = new Promise((resolve) => {
      resolveTaskSettled = resolve;
    });
    const job = {
      id,
      state: "queued",
      progress: mergeProgress(initialProgress(), progressSeed),
      result: null,
      error: null,
      controller,
      createdAt: this.now(),
      startedAt: null,
      finishedAt: null,
      done,
      resolveDone,
      taskSettledPromise,
      resolveTaskSettled,
      taskSettledFlag: false,
      committing: false,
      committed: false,
      commitPromise: null,
      graceTimer: null,
      slotHeld: true,
      timers: new Set(),
      task: null,
    };
    this.jobs.set(id, job);
    this.slots.add(job);

    const progress = (update) => {
      if (job.state === "done" || job.state === "failed" || job.state === "cancelled") return;
      job.progress = mergeProgress(job.progress, update);
    };

    const finish = (state, body = {}) => {
      if (job.state === "done" || job.state === "failed" || job.state === "cancelled") return false;
      job.state = state;
      job.finishedAt = this.now();
      if (state === "done") {
        job.progress = { ...job.progress, phase: "done", fraction: 1 };
        job.result = body.result ?? null;
        job.error = null;
      } else if (state === "cancelled") {
        job.error = body.error ?? cancelledBody();
        job.result = null;
      } else {
        job.error = body.error ?? { code: "render_failed", message: "The review export job failed" };
        job.result = null;
      }
      this.clearRuntimeTimer(job);
      this.scheduleExpiry(job);
      job.resolveDone(job);
      return true;
    };
    job.finish = finish;

    this.scheduleRuntimeLimit(job);

    job.task = (async () => {
      try {
        if (job.state !== "queued") return;
        job.state = "running";
        job.startedAt = this.now();
        try {
          const result = await run({
            signal: controller.signal,
            progress,
            commit: (work) => this.runCommit(job, work),
          });
          if (controller.signal.aborted) {
            finish("cancelled", { error: cancelledBody() });
            return;
          }
          if (!isPlainObject(result)) {
            finish("failed", {
              error: { code: "internal_error", message: "The review job resolved to no result" },
            });
            return;
          }
          finish("done", { result });
        } catch (error) {
          if (
            controller.signal.aborted ||
            (error && (error.name === "AbortError" || error.code === "cancelled"))
          ) {
            finish("cancelled", { error: cancelledBody() });
            return;
          }
          finish("failed", { error: reviewErrorBody(error) });
        }
      } finally {
        job.taskSettledFlag = true;
        job.resolveTaskSettled(job);
        this.releaseSlot(job);
      }
    })();
    // Never leave an unhandled rejection if a task throws outside the catch.
    job.task.catch(() => undefined);
    return job;
  }

  /** Run one output commit only when cancellation has not already won. */
  async runCommit(job, work) {
    if (job.controller.signal.aborted) {
      const reason = job.controller.signal.reason;
      if (reason && typeof reason === "object" && typeof reason.code === "string") {
        throw new ReviewJobError(
          reason.code,
          reason.message ?? "The review export was cancelled",
          isPlainObject(reason.details) ? reason.details : {},
        );
      }
      throw new ReviewJobError("cancelled", "The review export job was cancelled");
    }
    if (job.committed) {
      throw new ReviewJobError("internal_error", "the review export already committed its output");
    }
    let resolveCommit;
    const commitPromise = new Promise((resolve) => {
      resolveCommit = resolve;
    });
    job.committing = true;
    job.commitPromise = commitPromise;
    try {
      const value = await work();
      job.committed = true;
      return value;
    } finally {
      job.committing = false;
      job.commitPromise = null;
      resolveCommit();
    }
  }

  /** Keep a cancelled or timed-out job in its slot until cleanup settles or grace expires. */
  holdSlotUntilCleanup(job) {
    if (job.taskSettledFlag) {
      this.releaseSlot(job);
      return;
    }
    if (!job.slotHeld || job.graceTimer !== null) return;
    const graceMs = this.cancelGraceMs();
    const timer = setTimeout(() => {
      job.graceTimer = null;
      this.releaseSlot(job);
    }, graceMs);
    timer.unref?.();
    job.graceTimer = timer;
  }

  cancelGraceMs() {
    const value = this.limits.cancelGraceMs;
    return Number.isSafeInteger(value) && value > 0 ? value : 5000;
  }

  releaseSlot(job) {
    if (job.graceTimer !== null) {
      clearTimeout(job.graceTimer);
      job.graceTimer = null;
    }
    if (!job.slotHeld) return;
    job.slotHeld = false;
    this.slots.delete(job);
  }

  async waitForSettle(job, waitMs) {
    if (job.taskSettledFlag) return job;
    if (!(waitMs > 0)) return job;
    let timer = null;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve("timeout"), waitMs);
    });
    try {
      await Promise.race([job.taskSettledPromise.then(() => "settled"), timeout]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
    return job;
  }

  scheduleRuntimeLimit(job) {
    const timer = setTimeout(() => {
      job.timers.delete(timer);
      if (job.state !== "running" && job.state !== "queued") return;
      const error = {
        code: "budget_exceeded",
        message: `The review export job exceeded the ${this.limits.maxJobRuntimeMs} ms runtime limit`,
        maxJobRuntimeMs: this.limits.maxJobRuntimeMs,
      };
      job.controller.abort(error);
      job.finish("failed", { error });
      this.holdSlotUntilCleanup(job);
    }, this.limits.maxJobRuntimeMs);
    timer.unref?.();
    job.timers.add(timer);
  }

  clearRuntimeTimer(job) {
    for (const timer of job.timers) {
      clearTimeout(timer);
      clearInterval(timer);
    }
    job.timers.clear();
  }

  scheduleExpiry(job) {
    const timer = setTimeout(() => {
      job.timers.delete(timer);
      if (this.jobs.get(job.id) === job) {
        this.jobs.delete(job.id);
        this.expired.add(job.id);
        while (this.expired.size > this.maxExpiredIds) {
          const oldest = this.expired.values().next().value;
          this.expired.delete(oldest);
        }
      }
    }, this.limits.jobTtlMs);
    timer.unref?.();
    job.timers.add(timer);
  }

  /** Look up one job, distinguishing expired ids from unknown ones. */
  get(jobId) {
    if (typeof jobId !== "string" || jobId.length === 0) {
      throw new ReviewJobError("invalid_argument", "job_id must be a non-empty string", { path: "job_id" });
    }
    const job = this.jobs.get(jobId);
    if (job !== undefined) return job;
    if (this.expired.has(jobId)) {
      throw new ReviewJobError("job_expired", `Review job ${jobId} has expired`, { jobId });
    }
    throw new ReviewJobError("job_not_found", `No review job with id ${jobId}`, { jobId });
  }

  /** Terminal state check. */
  isTerminal(job) {
    return job.state === "done" || job.state === "failed" || job.state === "cancelled";
  }

  /**
   * Wait for a job up to `waitMs`; resolves to the current job record either way.
   *
   * @param {object} job Live job record.
   * @param {number} waitMs Non-negative millisecond bound; 0 returns immediately.
   * @returns {Promise<object>} The job record.
   */
  async wait(job, waitMs = 0) {
    if (waitMs <= 0 || this.isTerminal(job)) return job;
    let timer = null;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve("timeout"), waitMs);
      timer.unref?.();
    });
    try {
      await Promise.race([job.done.then(() => "done"), timeout]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
    return job;
  }

  /**
   * Cancel one job. Terminal jobs are returned unchanged (idempotent). An
   * in-flight commit is allowed to finish and report its own terminal state;
   * otherwise cancellation aborts the task and waits up to the cancel grace for
   * its cleanup before returning.
   *
   * @param {object} job Live job record.
   * @returns {Promise<object>} The job record after cancellation.
   */
  async cancel(job) {
    if (this.isTerminal(job)) return job;
    if (job.committing && job.commitPromise !== null) {
      await job.commitPromise;
      if (this.isTerminal(job)) return job;
      if (job.committed) {
        await this.waitForSettle(job, this.cancelGraceMs());
        return job;
      }
    }
    if (job.committed) {
      await this.waitForSettle(job, this.cancelGraceMs());
      return job;
    }
    if (this.isTerminal(job)) return job;
    const error = cancelledBody();
    job.controller.abort(error);
    job.finish("cancelled", { error });
    this.holdSlotUntilCleanup(job);
    await this.waitForSettle(job, this.cancelGraceMs());
    return job;
  }

  /** Plain status snapshot of one job. */
  snapshot(job) {
    const body = {
      job_id: job.id,
      state: job.state,
      progress: { ...job.progress },
    };
    if (job.state === "done") body.result = job.result;
    else if (job.state === "failed" || job.state === "cancelled") body.error = job.error;
    return body;
  }

  /** Abort every active job, wait bounded for cleanup and drop all timers. */
  async close() {
    this.closed = true;
    const jobs = [...this.jobs.values()];
    const pending = [];
    for (const job of jobs) {
      if (!this.isTerminal(job)) {
        const error = cancelledBody("The MCP session closed before the review export finished");
        job.controller.abort(error);
        job.finish("cancelled", { error });
        this.holdSlotUntilCleanup(job);
      }
      if (!job.taskSettledFlag) pending.push(this.waitForSettle(job, this.cancelGraceMs()));
    }
    if (pending.length > 0) await Promise.all(pending);
    for (const job of jobs) {
      this.clearRuntimeTimer(job);
      if (job.graceTimer !== null) {
        clearTimeout(job.graceTimer);
        job.graceTimer = null;
      }
    }
    this.jobs.clear();
    this.expired.clear();
    this.slots.clear();
  }
}
