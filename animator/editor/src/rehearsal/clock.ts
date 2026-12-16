// Deterministic, read-only rehearsal clock for the Animator preview surface.
//
// It owns two preview models and nothing else:
//
// 1. A *transition sequence*: an ordered list of clip entries (repeats allowed)
//    where each interior boundary carries a crossfade length in seconds. The
//    clock maps one sequence time to exactly one `sample` call, or exactly one
//    `crossfade` call when that time is strictly inside a fade region. Cuts,
//    sequence loop/clamp endpoints and backwards seeks resolve to one definite
//    frame.
// 2. A *side-by-side comparison*: one shared playhead mapped onto two clips,
//    either by normalized progress or by the same seconds plus a signed offset
//    on the secondary clip.
//
// Both models are pure timing: they never mutate the document, the revision or
// the undo history, and they never oversample. The existing `Mixer` preview is
// unchanged; this module is a sibling primitive, not a replacement.
//
// The module has no runtime imports so the data-only Node test can load the
// shipped source directly.

import type {
  ClipId,
  MaskId,
  PoseId,
  Sample,
  SampleRequest,
  SkinId,
} from "../session/types";
import type {
  CrossfadeRequest,
  DiscreteTrackPolicy,
  MixResult,
} from "../session/commands";

/** Human-readable failures, all rejected before any sample is requested. */
export type RehearsalErrorCode =
  | "empty-sequence"
  | "invalid-clip"
  | "invalid-duration"
  | "invalid-fade"
  | "first-entry-fade"
  | "invalid-easing"
  | "non-finite-time"
  | "invalid-offset";

export class RehearsalError extends Error {
  readonly code: RehearsalErrorCode;
  /** Index of the offending entry, or null when the failure is sequence-wide. */
  readonly index: number | null;

  constructor(code: RehearsalErrorCode, message: string, index: number | null = null) {
    super(message);
    this.name = "RehearsalError";
    this.code = code;
    this.index = index;
  }
}

/** Blend curve applied to the crossfade progress of one boundary. */
export type RehearsalEasing = "linear" | "smooth";

/** Shared request fields for every preview sample in one sequence. */
export type RehearsalStage = {
  pose: PoseId | null;
  skin: SkinId;
  mask?: MaskId | null;
  discrete_policy?: DiscreteTrackPolicy;
};

/**
 * The two read-only session calls the clock may make. `AnimatorSession`
 * satisfies this type structurally; nothing else is required.
 */
export type RehearsalSampler = {
  sample(request: SampleRequest): Sample;
  crossfade(request: CrossfadeRequest): MixResult;
};

/** One clip slot on the sequence timeline. The same clip may repeat. */
export type RehearsalEntry = {
  clip: ClipId;
  /** Slot length in seconds; finite and strictly positive. */
  duration_s: number;
  /**
   * Crossfade length at the *start* of this entry, blending from the previous
   * entry. Omitted or `0` is a cut. The first entry may not crossfade.
   */
  fade_in_s?: number;
  /** Easing of that crossfade; defaults to `"linear"`. */
  easing?: RehearsalEasing;
};

/** Why a requested crossfade was shortened. */
export type RehearsalFadeLimit = "outgoing-entry" | "incoming-entry";

/** One interior boundary: `entries[index]` -> `entries[index + 1]`. */
export type RehearsalBoundary = {
  index: number;
  /** Absolute sequence time where the incoming entry starts. */
  at_s: number;
  /** Fade length the entry asked for, in seconds. */
  requested_s: number;
  /** Effective fade length after clamping; `0` means a cut. */
  fade_s: number;
  /** Empty when the request was not clamped. */
  limited_by: readonly RehearsalFadeLimit[];
  easing: RehearsalEasing;
};

/** Immutable compiled timeline. Pure data; safe to cache and diff. */
export type RehearsalSequence = {
  entries: readonly RehearsalEntry[];
  boundaries: readonly RehearsalBoundary[];
  /** Start time of every entry; `starts_s[0] === 0`. */
  starts_s: readonly number[];
  /** Sum of the entry durations in seconds. */
  duration_s: number;
  looping: boolean;
};

/** One contributing clip of a resolved frame. */
export type RehearsalLayer = {
  /** Entry index on the timeline. */
  index: number;
  clip: ClipId;
  /**
   * Local clip time in seconds as requested from the sampler. The runtime
   * normalizes it by the clip's own `looping` flag (wrap or clamp).
   */
  local_time_s: number;
  /** Blend weight; `1` for a single-layer frame. */
  weight: number;
};

/** One resolved preview frame: one sample, or two during a crossfade. */
export type RehearsalFrame = {
  /** Time as the caller requested it. */
  requested_s: number;
  /** Effective sequence time after loop or clamp resolution. */
  time_s: number;
  /** True when loop resolution wrapped the requested time. */
  wrapped: boolean;
  /** Owning entry index at `time_s`. */
  index: number;
  /** Boundary index when two clips blend, otherwise null. */
  boundary: number | null;
  /**
   * Effective (eased) blend of `layers[1]`. Exactly `0` for a single-layer
   * frame and strictly between `0` and `1` when two layers are present.
   */
  blend: number;
  layers: readonly [RehearsalLayer] | readonly [RehearsalLayer, RehearsalLayer];
  /** The produced sample; read-only runtime data. */
  sample: Sample;
};

const EASINGS: Record<RehearsalEasing, (progress: number) => number> = {
  linear: (progress) => progress,
  smooth: (progress) => progress * progress * (3 - 2 * progress),
};

/** Apply a boundary easing to a `0..1` progress value. */
export function easeBlend(easing: RehearsalEasing, progress: number): number {
  const curve = EASINGS[easing];
  if (!curve) {
    throw new RehearsalError("invalid-easing", `Unknown easing "${easing}"`);
  }
  if (!Number.isFinite(progress)) {
    throw new RehearsalError("non-finite-time", "Blend progress must be finite");
  }
  return curve(Math.min(Math.max(progress, 0), 1));
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function requireDuration(value: number, index: number, what: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RehearsalError(
      "invalid-duration",
      `Entry ${index} has an invalid ${what}; expected a finite value > 0`,
      index,
    );
  }
}

/**
 * Compile ordered clip entries into a timeline. Boundary crossfades are clamped
 * so no fade region overlaps another: each fade is at most one slot long, which
 * keeps every resolved time to at most two contributing clips. Pure: it reads
 * only the entries and returns new data.
 */
export function compileSequence(
  entries: readonly RehearsalEntry[],
  options: { looping?: boolean } = {},
): RehearsalSequence {
  if (entries.length === 0) {
    throw new RehearsalError(
      "empty-sequence",
      "A rehearsal sequence needs at least one clip entry",
    );
  }
  const normalized: RehearsalEntry[] = entries.map((entry, index) => {
    if (typeof entry.clip !== "string" || entry.clip.length === 0) {
      throw new RehearsalError(
        "invalid-clip",
        `Entry ${index} has no clip id`,
        index,
      );
    }
    requireDuration(entry.duration_s, index, "duration_s");
    const fade = entry.fade_in_s ?? 0;
    if (!Number.isFinite(fade) || fade < 0) {
      throw new RehearsalError(
        "invalid-fade",
        `Entry ${index} has an invalid fade_in_s; expected a finite value >= 0`,
        index,
      );
    }
    if (index === 0 && fade > 0) {
      throw new RehearsalError(
        "first-entry-fade",
        "The first entry has nothing to crossfade from",
        index,
      );
    }
    const easing = entry.easing ?? "linear";
    if (!EASINGS[easing]) {
      throw new RehearsalError(
        "invalid-easing",
        `Entry ${index} has an unknown easing "${String(easing)}"`,
        index,
      );
    }
    return {
      clip: entry.clip,
      duration_s: entry.duration_s,
      fade_in_s: fade,
      easing,
    };
  });

  const starts_s: number[] = [];
  let cursor = 0;
  for (const entry of normalized) {
    starts_s.push(cursor);
    cursor += entry.duration_s;
  }

  const boundaries: RehearsalBoundary[] = [];
  for (let index = 0; index + 1 < normalized.length; index += 1) {
    const outgoing = normalized[index];
    const incoming = normalized[index + 1];
    const requested = incoming.fade_in_s ?? 0;
    const limit = Math.min(outgoing.duration_s, incoming.duration_s);
    const fade_s = Math.min(requested, limit);
    const limited_by: RehearsalFadeLimit[] = [];
    if (fade_s < requested) {
      if (outgoing.duration_s <= requested) limited_by.push("outgoing-entry");
      if (incoming.duration_s <= requested) limited_by.push("incoming-entry");
    }
    boundaries.push({
      index,
      at_s: starts_s[index + 1],
      requested_s: requested,
      fade_s,
      limited_by,
      easing: incoming.easing ?? "linear",
    });
  }

  return {
    entries: normalized,
    boundaries,
    starts_s,
    duration_s: cursor,
    looping: options.looping === true,
  };
}

/**
 * Resolve a requested sequence time onto the timeline. Looping sequences wrap
 * with a non-negative remainder (so backwards seeks wrap too); otherwise the
 * time clamps into `[0, duration_s]`, and `duration_s` itself resolves to the
 * last entry's end.
 */
export function resolveSequenceTime(
  sequence: RehearsalSequence,
  requested_s: number,
): { time_s: number; wrapped: boolean } {
  if (!Number.isFinite(requested_s)) {
    throw new RehearsalError("non-finite-time", "Sequence time must be finite");
  }
  const duration = sequence.duration_s;
  if (sequence.looping) {
    const wrapped = requested_s < 0 || requested_s >= duration;
    const time_s = ((requested_s % duration) + duration) % duration;
    return { time_s: time_s === 0 ? 0 : time_s, wrapped };
  }
  const time_s = Math.min(Math.max(requested_s, 0), duration);
  return { time_s, wrapped: false };
}

/** Owning entry index: the last entry that starts at or before `time_s`. */
function entryIndexAt(sequence: RehearsalSequence, time_s: number): number {
  const starts = sequence.starts_s;
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid] <= time_s) low = mid;
    else high = mid - 1;
  }
  return low;
}

function singleFrame(
  sequence: RehearsalSequence,
  requested_s: number,
  resolved: { time_s: number; wrapped: boolean },
  index: number,
  stage: RehearsalStage,
  sampler: RehearsalSampler,
): RehearsalFrame {
  const local_time_s = resolved.time_s - sequence.starts_s[index];
  const entry = sequence.entries[index];
  const sample = sampler.sample({
    clip: entry.clip,
    pose: stage.pose,
    skin: stage.skin,
    time_s: local_time_s,
  });
  return {
    requested_s,
    time_s: resolved.time_s,
    wrapped: resolved.wrapped,
    index,
    boundary: null,
    blend: 0,
    layers: [{ index, clip: entry.clip, local_time_s, weight: 1 }],
    sample,
  };
}

/**
 * Resolve one sequence time to one preview frame. Exactly one `sample` call is
 * made outside a fade region and exactly one `crossfade` call strictly inside
 * it; a fade endpoint that lands on a pure clip degrades to `sample`. The
 * outgoing clip keeps its own local time (the runtime clamps or wraps it), the
 * incoming clip starts at local `0`.
 */
export function frameAt(
  sequence: RehearsalSequence,
  requested_s: number,
  stage: RehearsalStage,
  sampler: RehearsalSampler,
): RehearsalFrame {
  const resolved = resolveSequenceTime(sequence, requested_s);
  const index = entryIndexAt(sequence, resolved.time_s);
  const boundary = index > 0 ? sequence.boundaries[index - 1] : null;
  if (boundary && boundary.fade_s > 0) {
    const fade_start_s = sequence.starts_s[index];
    if (resolved.time_s < fade_start_s + boundary.fade_s) {
      const progress = (resolved.time_s - fade_start_s) / boundary.fade_s;
      const blend = easeBlend(boundary.easing, progress);
      if (blend > 0 && blend < 1) {
        const from = sequence.entries[index - 1];
        const to = sequence.entries[index];
        const from_time_s = resolved.time_s - sequence.starts_s[index - 1];
        const to_time_s = resolved.time_s - fade_start_s;
        const result = sampler.crossfade({
          from_clip: from.clip,
          from_time_s,
          to_clip: to.clip,
          to_time_s,
          blend,
          mask: stage.mask ?? null,
          pose: stage.pose,
          skin: stage.skin,
          discrete_policy: stage.discrete_policy ?? "topmost_active_layer",
        });
        return {
          requested_s,
          time_s: resolved.time_s,
          wrapped: resolved.wrapped,
          index,
          boundary: boundary.index,
          blend,
          layers: [
            { index: index - 1, clip: from.clip, local_time_s: from_time_s, weight: 1 - blend },
            { index, clip: to.clip, local_time_s: to_time_s, weight: blend },
          ],
          sample: result.sample,
        };
      }
      // A fade endpoint is a pure clip: sample it directly, never mix. At
      // progress `0` the outgoing clip owns the instant (it is still at full
      // weight); the incoming clip takes over only past its own local `0`.
      if (blend <= 0) {
        return singleFrame(sequence, requested_s, resolved, index - 1, stage, sampler);
      }
      return singleFrame(sequence, requested_s, resolved, index, stage, sampler);
    }
  }
  return singleFrame(sequence, requested_s, resolved, index, stage, sampler);
}

/** How the shared playhead is mapped onto the two comparison clips. */
export type ComparisonTiming =
  | { mode: "normalized" }
  | { mode: "seconds"; offset_s?: number };

/** One side of a comparison: a clip and its own length in seconds. */
export type ComparisonClip = {
  clip: ClipId;
  duration_s: number;
  /** Wrap the local time instead of clamping it; defaults to `false`. */
  looping?: boolean;
};

/** Resolved comparison pair. Pure data; one entry per side. */
export type ComparisonPlan = {
  mode: ComparisonTiming["mode"];
  /** The shared playhead in seconds, as requested. */
  playhead_s: number;
  /** Signed offset applied to the secondary clip in `"seconds"` mode. */
  offset_s: number;
  primary: { clip: ClipId; time_s: number; progress: number };
  secondary: { clip: ClipId; time_s: number; progress: number };
};

function resolveClipTime(
  duration_s: number,
  requested_s: number,
  looping: boolean,
): number {
  if (looping) {
    const wrapped = ((requested_s % duration_s) + duration_s) % duration_s;
    return wrapped === 0 ? 0 : wrapped;
  }
  return Math.min(Math.max(requested_s, 0), duration_s);
}

/**
 * Map one shared playhead onto two clips.
 *
 * `"normalized"`: both clips sit at the same progress, so a shorter clip plays
 * proportionally faster. `"seconds"`: both clips use the same local seconds and
 * the secondary adds one signed offset; negative offsets clamp to the clip
 * start (or wrap for a looping clip).
 */
export function comparePlayhead(
  primary: ComparisonClip,
  secondary: ComparisonClip,
  playhead_s: number,
  timing: ComparisonTiming = { mode: "normalized" },
): ComparisonPlan {
  requireDuration(primary.duration_s, 0, "primary duration_s");
  requireDuration(secondary.duration_s, 1, "secondary duration_s");
  if (!Number.isFinite(playhead_s)) {
    throw new RehearsalError("non-finite-time", "Comparison playhead must be finite");
  }
  if (timing.mode === "normalized") {
    const progress = clamp01(playhead_s / primary.duration_s);
    const primary_time_s = progress * primary.duration_s;
    const secondary_time_s = progress * secondary.duration_s;
    return {
      mode: "normalized",
      playhead_s,
      offset_s: 0,
      primary: {
        clip: primary.clip,
        time_s: primary_time_s,
        progress: clamp01(primary_time_s / primary.duration_s),
      },
      secondary: {
        clip: secondary.clip,
        time_s: secondary_time_s,
        progress: clamp01(secondary_time_s / secondary.duration_s),
      },
    };
  }
  const offset_s = timing.offset_s ?? 0;
  if (!Number.isFinite(offset_s)) {
    throw new RehearsalError("invalid-offset", "Comparison offset must be finite");
  }
  const primary_time_s = resolveClipTime(
    primary.duration_s,
    playhead_s,
    primary.looping === true,
  );
  const secondary_time_s = resolveClipTime(
    secondary.duration_s,
    primary_time_s + offset_s,
    secondary.looping === true,
  );
  return {
    mode: "seconds",
    playhead_s,
    offset_s,
    primary: {
      clip: primary.clip,
      time_s: primary_time_s,
      progress: clamp01(primary_time_s / primary.duration_s),
    },
    secondary: {
      clip: secondary.clip,
      time_s: secondary_time_s,
      progress: clamp01(secondary_time_s / secondary.duration_s),
    },
  };
}

/** The two independent samples a side-by-side view shows. */
export type ComparisonSamples = { primary: Sample; secondary: Sample };

/**
 * Sample both sides of a resolved comparison plan. Exactly two `sample` calls,
 * no crossfade and no mutation.
 */
export function sampleComparison(
  plan: ComparisonPlan,
  stage: RehearsalStage,
  sampler: RehearsalSampler,
): ComparisonSamples {
  return {
    primary: sampler.sample({
      clip: plan.primary.clip,
      pose: stage.pose,
      skin: stage.skin,
      time_s: plan.primary.time_s,
    }),
    secondary: sampler.sample({
      clip: plan.secondary.clip,
      pose: stage.pose,
      skin: stage.skin,
      time_s: plan.secondary.time_s,
    }),
  };
}
