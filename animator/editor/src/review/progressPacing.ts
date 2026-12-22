// Elapsed-work pacing for Review Player camera progress.
//
// Camera fitting runs many short pose samples back-to-back. Painting every
// progress bucket floods Safari with task yields, while never yielding leaves
// the dialog frozen and delays abort. Keep the latest bucket in memory and
// yield only after a bounded amount of work since the browser last resumed;
// phase boundaries still reset the clock after their own forced yield.

export const CAMERA_PROGRESS_YIELD_INTERVAL_MS = 100;

export type CameraProgressEntry<T> = {
  readonly fraction: number;
  readonly update: T;
};

export type CameraProgressPacerOptions<T> = {
  readonly report: (fraction: number, update: T) => void;
  readonly yieldTask: () => Promise<void>;
  readonly checkAbort: () => void;
  readonly intervalMs?: number;
  readonly now?: () => number;
};

export type CameraProgressPacer<T> = {
  /** Store the newest camera progress update until the next due yield. */
  readonly post: (fraction: number, update: T) => void;
  /** Abort-check, flush the latest pending update and yield when due. */
  readonly yieldIfDue: () => Promise<boolean>;
  /** Mark that the browser resumed; drop stale pending updates and restart the clock. */
  readonly markResumed: () => void;
  /** Abort-check and synchronously flush the latest pending update without yielding. */
  readonly flush: () => void;
};

export function createCameraProgressPacer<T>(
  options: CameraProgressPacerOptions<T>,
): CameraProgressPacer<T> {
  const intervalMs = options.intervalMs ?? CAMERA_PROGRESS_YIELD_INTERVAL_MS;
  const now = options.now ?? (() => Date.now());
  let resumedAt = now();
  let pending: CameraProgressEntry<T> | null = null;

  const markResumed = () => {
    pending = null;
    resumedAt = now();
  };

  return {
    post(fraction, update) {
      pending = { fraction, update };
    },
    async yieldIfDue() {
      options.checkAbort();
      if (now() - resumedAt < intervalMs) return false;
      if (pending) {
        const next = pending;
        pending = null;
        options.report(next.fraction, next.update);
      }
      await options.yieldTask();
      markResumed();
      return true;
    },
    flush() {
      options.checkAbort();
      if (!pending) return;
      const next = pending;
      pending = null;
      options.report(next.fraction, next.update);
    },
    markResumed,
  };
}
