import { reviewError } from "./errors.mjs";

function finiteNonNegative(value, name) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw reviewError("invalid_argument", `${name} must be a finite non-negative number`, { name, value });
  }
  return value;
}

function positiveFinite(value, name) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw reviewError("invalid_argument", `${name} must be a finite positive number`, { name, value });
  }
  return value;
}

export function computeCycle({ durationMs, holdMs = 0, looping = false } = {}) {
  const motionMs = finiteNonNegative(durationMs, "durationMs");
  const hold = finiteNonNegative(holdMs, "holdMs");
  const cycleMs = motionMs + hold;
  const onceMs = motionMs;
  return {
    motionMs,
    holdMs: hold,
    cycleMs,
    onceMs,
    totalMs: looping ? cycleMs : onceMs,
  };
}

export function frameStepMs(fps) {
  return 1000 / positiveFinite(fps, "fps");
}

export function clipTimeState(clip, timeMs, options = {}) {
  const durationMs = finiteNonNegative(clip.durationMs, "durationMs");
  const holdMs = finiteNonNegative(clip.holdMs ?? 0, "holdMs");
  const loop = options.loop !== undefined ? Boolean(options.loop) : Boolean(clip.looping);
  const cycleMs = durationMs + holdMs;
  const totalMs = loop ? cycleMs : durationMs;
  const input = typeof timeMs === "number" && Number.isFinite(timeMs) ? timeMs : 0;
  let localTime;
  if (loop) {
    if (cycleMs <= 0) {
      localTime = 0;
    } else {
      localTime = ((input % cycleMs) + cycleMs) % cycleMs;
    }
  } else {
    localTime = Math.min(Math.max(input, 0), durationMs);
  }
  const inHold = loop && holdMs > 0 && localTime > durationMs;
  const poseTimeMs = inHold ? durationMs : localTime;
  return {
    timeMs: localTime,
    poseTimeMs,
    inHold,
    cycleMs,
    totalMs,
    loop,
  };
}

export function stepClipTime(clip, timeMs, deltaFrames, options = {}) {
  const fps = positiveFinite(options.fps ?? 50, "fps");
  const step = frameStepMs(fps);
  const durationMs = finiteNonNegative(clip.durationMs, "durationMs");
  const holdMs = finiteNonNegative(clip.holdMs ?? 0, "holdMs");
  const loop = options.loop !== undefined ? Boolean(options.loop) : Boolean(clip.looping);
  const totalMs = loop ? durationMs + holdMs : durationMs;
  const delta = Number.isFinite(deltaFrames) ? Math.trunc(deltaFrames) : 0;
  const input = typeof timeMs === "number" && Number.isFinite(timeMs) ? timeMs : 0;
  let base = loop
    ? totalMs > 0
      ? ((input % totalMs) + totalMs) % totalMs
      : 0
    : Math.min(Math.max(input, 0), durationMs);
  let next = base + delta * step;
  if (loop) {
    if (totalMs > 0) {
      next = ((next % totalMs) + totalMs) % totalMs;
      if (Math.abs(next - totalMs) < 1e-9) next = 0;
    } else {
      next = 0;
    }
  } else {
    next = Math.min(Math.max(next, 0), durationMs);
  }
  return next;
}

export function frameIndexAt(timeMs, fps, durationMs, loop = false, holdMs = 0) {
  const step = frameStepMs(fps);
  const duration = finiteNonNegative(durationMs, "durationMs");
  const hold = finiteNonNegative(holdMs, "holdMs");
  const count = Math.max(1, Math.ceil(duration / step - 1e-9));
  const total = loop ? duration + hold : duration;
  let t = typeof timeMs === "number" && Number.isFinite(timeMs) ? timeMs : 0;
  if (loop && total > 0) {
    t = ((t % total) + total) % total;
  } else {
    t = Math.min(Math.max(t, 0), duration);
  }
  const pose = loop && hold > 0 && t > duration ? duration : t;
  if (pose >= duration) return count - 1;
  return Math.min(count - 1, Math.max(0, Math.floor(pose / step + 1e-9)));
}

export function stepFrameIndex(index, delta, count, loop = true) {
  if (!Number.isInteger(count) || count <= 0) return -1;
  const step = Number.isFinite(delta) ? Math.trunc(delta) : 0;
  const start = Number.isFinite(index) ? Math.trunc(index) : 0;
  let next = start + step;
  if (loop) {
    next = ((next % count) + count) % count;
  } else {
    next = Math.min(Math.max(next, 0), count - 1);
  }
  return next;
}
