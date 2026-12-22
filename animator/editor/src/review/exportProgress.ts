// Completed-work progress model for the browser Review Player export.
//
// The export percentage is not a timer or a hardcoded phase weight. It is one
// monotonic ratio `completedUnits / totalUnits`, where every unit is an actual
// countable step that the executed export path completes. Stages that are not
// executed (for example preloaded assets or an explicit fixed camera) contribute
// zero units, and starting a phase never advances the ratio.

export type ReviewUnitKind =
  | "collect-steps"
  | "runtime-steps"
  | "budget-checks"
  | "camera-samples"
  | "deck-steps"
  | "payloads"
  | "html-steps";

export type ReviewWorkPlan = {
  readonly textureCount: number;
  readonly uncachedTextureReads: number;
  readonly payloadCount: number;
  readonly collectUnits: number;
  readonly assetUnits: number;
  readonly estimateUnits: number;
  readonly cameraSamples: number;
  readonly deckUnits: number;
  readonly assembleUnits: number;
  readonly htmlUnits: number;
  readonly totalUnits: number;
};

export type ReviewWorkInput = {
  readonly textureCount: number;
  readonly uncachedTextureReads: number;
  readonly payloadCount: number;
  readonly assetUnits: number;
  readonly cameraSamples: number;
};

function workCount(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
  return value;
}

/**
 * Exact unit plan for the executed browser export path.
 *
 * - collect:  1 document snapshot/hash + one validation per texture + one file
 *             read per uncached texture. Preflight cache hits and, when a
 *             texture cache is supplied, a second asset bound to the same File
 *             skip the read; without a cache the same File is read again.
 * - assets:   loader steps actually executed: adapter wasm (1), renderer
 *             manifest + glue + wasm (3) and runtime validation/build (1).
 * - estimate: 1 budget/resolution check.
 * - camera:   one unit per pose sample across selected projects/clips; 0 for
 *             an explicit fixed camera because nothing is sampled.
 * - deck:     one unit per payload built/hashed + 1 deck validate/summarize.
 * - assemble: one unit per payload verified and base64-encoded.
 * - html:     one final encode/hash + Blob-ready step, reported only after the
 *             HTML bytes and Blob exist.
 */
export function planReviewWork(input: ReviewWorkInput): ReviewWorkPlan {
  const textureCount = workCount("textureCount", input.textureCount);
  const uncachedTextureReads = workCount("uncachedTextureReads", input.uncachedTextureReads);
  const payloadCount = workCount("payloadCount", input.payloadCount);
  const assetUnits = workCount("assetUnits", input.assetUnits);
  const cameraSamples = workCount("cameraSamples", input.cameraSamples);
  const collectUnits = 1 + textureCount + uncachedTextureReads;
  const estimateUnits = 1;
  const deckUnits = payloadCount + 1;
  const assembleUnits = payloadCount;
  const htmlUnits = 1;
  const totalUnits =
    collectUnits + assetUnits + estimateUnits + cameraSamples + deckUnits + assembleUnits + htmlUnits;
  return {
    textureCount,
    uncachedTextureReads,
    payloadCount,
    collectUnits,
    assetUnits,
    estimateUnits,
    cameraSamples,
    deckUnits,
    assembleUnits,
    htmlUnits,
    totalUnits,
  };
}

/** Clip facts and normalized selection fields used by the camera sampling plan. */
export type ReviewSamplingClip = {
  readonly id: string;
  readonly label: string;
  readonly durationMs: number;
  readonly holdMs: number;
  readonly looping: boolean;
  readonly still: boolean;
};

export type ReviewClipSelection = {
  readonly id: string;
  readonly label?: string;
  readonly holdMs?: number;
  readonly looping?: boolean;
};

/** Apply normalized request clip overrides exactly as resolveReviewProjects does. */
export function selectReviewClipFacts(
  rawClips: readonly ReviewSamplingClip[],
  selection: readonly ReviewClipSelection[] | null | undefined,
): ReviewSamplingClip[] {
  if (selection === null || selection === undefined) return rawClips.map((clip) => ({ ...clip }));
  const byId = new Map(rawClips.map((clip) => [clip.id, clip]));
  const selected: ReviewSamplingClip[] = [];
  for (const entry of selection) {
    const fact = byId.get(entry.id);
    if (!fact) continue;
    selected.push({
      ...fact,
      label: entry.label ?? fact.label,
      holdMs: entry.holdMs ?? fact.holdMs,
      looping: entry.looping ?? fact.looping,
    });
  }
  return selected;
}

/**
 * Count File reads actually executed by collection. A preflight cache hit or a
 * second asset bound to the same File is skipped only when a texture cache is
 * supplied; without a cache the collector reads the same File again.
 */
export function countUncachedTextureReads<T extends object>(
  textureAssets: readonly string[],
  fileFor: (asset: string) => T | null | undefined,
  textureCache?: { get(file: T): Uint8Array | undefined } | null,
): number {
  const cache = textureCache ?? null;
  const seenFiles = cache ? new Set<T>() : null;
  let reads = 0;
  for (const asset of textureAssets) {
    const file = fileFor(asset);
    if (cache && file) {
      if (cache.get(file) !== undefined || seenFiles!.has(file)) continue;
      seenFiles!.add(file);
    }
    reads += 1;
  }
  return reads;
}

export type ReviewProgressState = {
  readonly phase: string;
  readonly fraction: number;
  readonly completedUnits: number;
  readonly totalUnits: number;
  readonly phaseCompleted: number;
  readonly phaseTotal: number;
  readonly phaseUnit: ReviewUnitKind;
  readonly [key: string]: unknown;
};

export type ReviewProgressEmitter = (fraction: number, update: ReviewProgressState) => void;

export type ReviewProgressTracker = {
  /** Complete `units` incremental steps in `phase`. Never reaches 1 before finish(). */
  readonly advance: (
    phase: string,
    units: number,
    phaseTotal: number,
    phaseUnit: ReviewUnitKind,
    extra?: Readonly<Record<string, unknown>>,
  ) => ReviewProgressState;
  /** Set absolute completed steps for `phase` (camera sample updates are absolute). */
  readonly progressTo: (
    phase: string,
    phaseCompleted: number,
    phaseTotal: number,
    phaseUnit: ReviewUnitKind,
    extra?: Readonly<Record<string, unknown>>,
  ) => ReviewProgressState;
  /** Final HTML/Blob-ready unit; the only call that may report fraction 1. */
  readonly finish: (
    phase: string,
    phaseTotal: number,
    phaseUnit: ReviewUnitKind,
    extra?: Readonly<Record<string, unknown>>,
  ) => ReviewProgressState;
  readonly completedUnits: number;
  readonly totalUnits: number;
};

export function createReviewProgressTracker(options: {
  readonly plan: ReviewWorkPlan;
  readonly emit: ReviewProgressEmitter;
}): ReviewProgressTracker {
  const { plan, emit } = options;
  if (!plan || !Number.isSafeInteger(plan.totalUnits) || plan.totalUnits < plan.htmlUnits + 1) {
    throw new RangeError("Review work plan must reserve a final HTML unit");
  }
  const phaseTotals = new Map<string, number>();
  let completedUnits = 0;
  let lastFraction = 0;
  let lastPhase = "";
  let finished = false;

  const emitState = (
    phase: string,
    phaseCompleted: number,
    phaseTotal: number,
    phaseUnit: ReviewUnitKind,
    extra: Readonly<Record<string, unknown>>,
  ): ReviewProgressState => {
    const fraction = finished ? 1 : Math.min(lastFraction, 1);
    lastFraction = Math.max(lastFraction, fraction);
    const state: ReviewProgressState = {
      ...extra,
      phase,
      fraction: lastFraction,
      completedUnits,
      totalUnits: plan.totalUnits,
      phaseCompleted,
      phaseTotal,
      phaseUnit,
    };
    emit(lastFraction, state);
    lastPhase = phase;
    return state;
  };

  const cappedCompleted = (next: number) =>
    Math.min(Math.max(0, plan.totalUnits - plan.htmlUnits), Math.max(completedUnits, next));

  return {
    get completedUnits() {
      return completedUnits;
    },
    get totalUnits() {
      return plan.totalUnits;
    },
    advance(phase, units, phaseTotal, phaseUnit, extra = {}) {
      if (finished) throw new Error("Review export progress already finished");
      const step = workCount("units", units);
      const total = workCount("phaseTotal", phaseTotal);
      if (step === 0) {
        return {
          ...extra,
          phase,
          fraction: lastFraction,
          completedUnits,
          totalUnits: plan.totalUnits,
          phaseCompleted: phaseTotals.get(phase) ?? 0,
          phaseTotal: total,
          phaseUnit,
        };
      }
      const previous = phaseTotals.get(phase) ?? 0;
      const phaseCompleted = Math.max(previous, Math.min(previous + step, total));
      const delta = phaseCompleted - previous;
      if (delta === 0) {
        return {
          ...extra,
          phase,
          fraction: lastFraction,
          completedUnits,
          totalUnits: plan.totalUnits,
          phaseCompleted,
          phaseTotal: total,
          phaseUnit,
        };
      }
      phaseTotals.set(phase, phaseCompleted);
      completedUnits = cappedCompleted(completedUnits + delta);
      const fraction = completedUnits / plan.totalUnits;
      lastFraction = Math.max(lastFraction, fraction);
      return emitState(phase, phaseCompleted, total, phaseUnit, extra);
    },
    progressTo(phase, phaseCompletedInput, phaseTotal, phaseUnit, extra = {}) {
      if (finished) throw new Error("Review export progress already finished");
      const target = workCount("phaseCompleted", phaseCompletedInput);
      const total = workCount("phaseTotal", phaseTotal);
      const previous = phaseTotals.get(phase) ?? 0;
      const phaseCompleted = Math.max(previous, Math.min(target, total));
      const delta = phaseCompleted - previous;
      if (delta === 0) {
        // Keep the phase label visible when entering a phase without claiming
        // that any work completed; the fraction stays unchanged.
        if (lastPhase !== phase) {
          return emitState(phase, phaseCompleted, total, phaseUnit, extra);
        }
        return {
          ...extra,
          phase,
          fraction: lastFraction,
          completedUnits,
          totalUnits: plan.totalUnits,
          phaseCompleted,
          phaseTotal: total,
          phaseUnit,
        };
      }
      phaseTotals.set(phase, phaseCompleted);
      completedUnits = cappedCompleted(completedUnits + delta);
      const fraction = completedUnits / plan.totalUnits;
      lastFraction = Math.max(lastFraction, fraction);
      return emitState(phase, phaseCompleted, total, phaseUnit, extra);
    },
    finish(phase, phaseTotal, phaseUnit, extra = {}) {
      if (finished) throw new Error("Review export progress already finished");
      const total = workCount("phaseTotal", phaseTotal);
      finished = true;
      completedUnits = plan.totalUnits;
      lastFraction = 1;
      phaseTotals.set(phase, total);
      return emitState(phase, total, total, phaseUnit, extra);
    },
  };
}
