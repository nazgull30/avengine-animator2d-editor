// Deterministic representative frame selection from motion measurements.
//
// A storyboard that samples even intervals can miss the two or three frames a
// reviewer actually needs: the fastest pose, the frame where the timing breaks,
// the contact transition, the loop seam and the interval a check flagged. This
// module turns already-measured motion data into a bounded set of those frames
// and mixes them with evenly timed context, so a problem frame never replaces
// the rhythm that surrounds it.
//
// It is pure: it never reads a document, samples a clip or renders an image.
// The caller supplies the summary peaks, the aggregated motion-report findings
// and the contact windows it already read, plus the evenly timed context it
// wants kept. That keeps category mapping and budgeting testable without a
// renderer and keeps the storyboard planner the only place that forwards times.
//
// One `sample_count` is the cell budget. A plan always reserves evenly timed
// context (`representativeContextCount`) and spends the rest on candidates,
// one cell per category per round, so a single noisy check cannot crowd out
// extremes, contacts or the loop seam. A plan with fewer candidates than the
// budget returns fewer cells instead of padding with duplicate times.

/** Categories in the fixed order a selection round visits. */
export const REPRESENTATIVE_CATEGORIES = Object.freeze([
  "extreme",
  "timing",
  "contact",
  "loop",
  "flagged",
]);

/** Below this distance two planned times count as the same cell, seconds. */
const TIME_EPSILON_S = 1e-6;

/** Severity order used when two candidates compete for one cell. */
const SEVERITY_RANK = Object.freeze({ error: 2, warning: 1 });

/** Machine reason of an evenly timed context cell. */
export const CONTEXT_REASON = "context";

/** Categories a summary peak can belong to, or `null` for an unknown peak. */
const PEAK_CATEGORY = Object.freeze({
  velocity_peak: "extreme",
  path_turn_peak: "extreme",
  acceleration_peak: "timing",
  jerk_peak: "timing",
  loop_gap: "loop",
});

/** Report check and source kind to one selection category. */
function findingCategoryOf(check, kind) {
  if (check === "support") return "contact";
  if (check === "loop") return "loop";
  if (check === "arcs") return "extreme";
  if (check === "smoothness") {
    return kind === "jerk_spike" ? "timing" : "extreme";
  }
  return "flagged";
}

const isFiniteNumber = (value) => typeof value === "number" && Number.isFinite(value);

/**
 * Evenly timed context cells one sample budget reserves.
 *
 * Half of the cells keep the plan's rhythm, rounded down, always at least one,
 * and never the whole budget. A one-cell budget has no room for both, so the
 * caller's selection decides what that cell shows.
 *
 * @param {number} sampleCount Requested cell budget, 1..12.
 * @returns {number} Context cells to reserve.
 */
export function representativeContextCount(sampleCount) {
  const total =
    Number.isInteger(sampleCount) && sampleCount > 0 ? sampleCount : 1;
  if (total <= 1) return 0;
  return Math.max(1, Math.min(total - 1, Math.floor(total / 2)));
}

/** Ordering score of one candidate: defects before warnings, then magnitude. */
function candidateScore(entry) {
  return [
    SEVERITY_RANK[entry.severity] ?? 0,
    entry.intentional === true ? 0 : 1,
    isFiniteNumber(entry.value) ? entry.value : 0,
  ];
}

/** Sort candidates by severity, accepted-exception status and magnitude. */
function compareCandidates(left, right) {
  const a = candidateScore(left);
  const b = candidateScore(right);
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return b[index] - a[index];
  }
  if (left.time_s !== right.time_s) return left.time_s - right.time_s;
  return String(left.reason).localeCompare(String(right.reason));
}

/** One clean candidate record, dropping unknown categories. */
function candidateOf(entry) {
  if (!REPRESENTATIVE_CATEGORIES.includes(entry.kind)) return null;
  const time = entry.time_s;
  if (!isFiniteNumber(time) || time < 0) return null;
  return {
    time_s: time,
    kind: entry.kind,
    reason: typeof entry.reason === "string" ? entry.reason : entry.kind,
    ...(typeof entry.source === "string" ? { source: entry.source } : {}),
    ...(typeof entry.node === "string" ? { node: entry.node } : {}),
    ...(typeof entry.severity === "string" ? { severity: entry.severity } : {}),
    ...(typeof entry.check === "string" ? { check: entry.check } : {}),
    ...(typeof entry.value === "number" && Number.isFinite(entry.value)
      ? { value: entry.value }
      : {}),
    ...(typeof entry.uncertainty_s === "number" && Number.isFinite(entry.uncertainty_s)
      ? { uncertainty_s: entry.uncertainty_s }
      : {}),
    ...(entry.intentional === true ? { intentional: true } : {}),
  };
}

/**
 * Plan representative frames inside one cell budget.
 *
 * Candidates come from three measured sources:
 *
 * - summary peaks, so the fastest pose and the sharpest timing break appear
 *   even when no threshold is configured;
 * - aggregated motion-report findings, which carry severity, a stable kind and
 *   the sampling uncertainty that turns a flagged frame into an interval;
 * - contact windows, whose start and end are the contact transitions.
 *
 * A looping clip also offers its seam as a loop candidate. Every candidate
 * inside the requested range competes for the cells the context reservation
 * leaves; round-robin across categories keeps the sheet representative. Times
 * already covered by a candidate are never duplicated by a context cell.
 *
 * @param {object} request Selection request.
 * @param {number} [request.duration_s] Clip duration, seconds.
 * @param {boolean} [request.looping] Whether the clip loops.
 * @param {number} [request.start_s] Range start, seconds.
 * @param {number} [request.end_s] Range end, seconds.
 * @param {number} [request.sample_count] Cell budget, 1..12.
 * @param {number[]} [request.context_times] Evenly timed context the caller
 *   wants kept, already restricted to the range and the reserved count.
 * @param {object[]} [request.peaks] Summary peaks with `reason` and `time_s`.
 * @param {object[]} [request.findings] Aggregated motion-report findings.
 * @param {object[]} [request.contact_windows] Contact windows with a node and
 *   `start_s`/`end_s`.
 * @returns {object} Selected and context cells, counts, intervals and drops.
 */
export function selectRepresentativePlan({
  duration_s: duration = 0,
  looping = false,
  start_s: start = 0,
  end_s: end,
  sample_count: sampleCount = 1,
  context_times: contextTimes = [],
  peaks = [],
  findings = [],
  contact_windows: contactWindows = [],
} = {}) {
  const rangeStart = isFiniteNumber(start) ? start : 0;
  const rangeEnd = isFiniteNumber(end) ? end : Math.max(rangeStart, duration);
  const inRange = (time) =>
    isFiniteNumber(time) &&
    time >= rangeStart - TIME_EPSILON_S &&
    time <= rangeEnd + TIME_EPSILON_S;
  const total =
    Number.isInteger(sampleCount) && sampleCount > 0 ? sampleCount : 1;

  const candidates = [];
  for (const peak of peaks) {
    if (!isFiniteNumber(peak?.time_s)) continue;
    const kind = PEAK_CATEGORY[peak.reason];
    if (kind === undefined) continue;
    candidates.push(
      candidateOf({
        time_s: peak.time_s,
        kind,
        reason: peak.reason,
        source: "motion_summary",
        ...(typeof peak.node === "string" ? { node: peak.node } : {}),
        ...(typeof peak.value === "number" ? { value: peak.value } : {}),
      }),
    );
  }
  for (const finding of findings) {
    if (!isFiniteNumber(finding?.time_s)) continue;
    const check = typeof finding.check === "string" ? finding.check : "";
    const kind = findingCategoryOf(
      check,
      typeof finding.kind === "string" ? finding.kind : "",
    );
    candidates.push(
      candidateOf({
        time_s: finding.time_s,
        kind,
        reason: String(finding.kind ?? check ?? kind),
        source: "motion_report",
        ...(check ? { check } : {}),
        ...(typeof finding.node === "string" ? { node: finding.node } : {}),
        ...(typeof finding.severity === "string" ? { severity: finding.severity } : {}),
        ...(typeof finding.value === "number" ? { value: finding.value } : {}),
        ...(typeof finding.uncertainty_s === "number"
          ? { uncertainty_s: finding.uncertainty_s }
          : {}),
        ...(finding.intentional ? { intentional: true } : {}),
      }),
    );
  }
  for (const window of contactWindows) {
    if (!isFiniteNumber(window?.start_s) || !isFiniteNumber(window?.end_s)) continue;
    if (window.end_s <= window.start_s) continue;
    const node = typeof window.node === "string" ? window.node : undefined;
    for (const [time, reason] of [
      [window.start_s, "contact_start"],
      [window.end_s, "contact_end"],
    ]) {
      candidates.push(
        candidateOf({
          time_s: time,
          kind: "contact",
          reason,
          source: "contact_windows",
          ...(node ? { node } : {}),
        }),
      );
    }
  }
  if (looping) {
    candidates.push(
      candidateOf({
        time_s: rangeStart,
        kind: "loop",
        reason: "loop_seam",
        source: "clip_timeline",
      }),
    );
  }

  // Keep one candidate per time, in range, and remember how many competed.
  const byTime = new Map();
  let candidateCount = 0;
  for (const candidate of candidates) {
    if (candidate === null || !inRange(candidate.time_s)) continue;
    candidateCount += 1;
    const key = Math.round(candidate.time_s / TIME_EPSILON_S);
    const current = byTime.get(key);
    if (current === undefined || compareCandidates(candidate, current) < 0) {
      byTime.set(key, candidate);
    }
  }
  const ordered = [...byTime.values()].sort(compareCandidates);

  const contextCount = representativeContextCount(total);
  const selectionBudget = total === 1 && ordered.length === 0 ? 0 : total === 1 ? 1 : total - contextCount;

  // Round-robin by category so one noisy check cannot take the whole budget.
  // A one-cell budget has no room for balance, so it shows the worst defect.
  const perCategory = new Map(
    REPRESENTATIVE_CATEGORIES.map((category) => [
      category,
      ordered.filter((candidate) => candidate.kind === category),
    ]),
  );
  const selected = [];
  const taken = new Set();
  if (selectionBudget === 1 && ordered.length > 0) {
    selected.push(ordered[0]);
    taken.add(ordered[0]);
  }
  let round = 0;
  while (selected.length < selectionBudget && selectionBudget > 1) {
    let added = false;
    for (const category of REPRESENTATIVE_CATEGORIES) {
      if (selected.length >= selectionBudget) break;
      const next = perCategory.get(category)[round];
      if (next === undefined) continue;
      taken.add(next);
      selected.push(next);
      added = true;
    }
    if (!added) break;
    round += 1;
  }
  const dropped = ordered.filter((candidate) => !taken.has(candidate));

  const selectedTimes = selected.map((candidate) => candidate.time_s);
  const nearSelected = (time) =>
    selectedTimes.some((selectedTime) => Math.abs(selectedTime - time) <= TIME_EPSILON_S);
  const context = [];
  for (const time of contextTimes) {
    if (!isFiniteNumber(time) || !inRange(time)) continue;
    if (nearSelected(time)) continue;
    if (context.length >= contextCount) break;
    context.push({ time_s: time, kind: "context", reason: CONTEXT_REASON });
  }

  const entries = [...selected, ...context].sort(
    (left, right) => left.time_s - right.time_s,
  );

  const counts = Object.fromEntries(
    REPRESENTATIVE_CATEGORIES.map((category) => [category, 0]),
  );
  for (const entry of selected) counts[entry.kind] += 1;
  counts.context = context.length;

  const intervals = [];
  for (const entry of selected) {
    if (!isFiniteNumber(entry.uncertainty_s) || entry.uncertainty_s <= 0) continue;
    const from = Math.max(0, entry.time_s - entry.uncertainty_s);
    const to =
      duration > 0
        ? Math.min(duration, entry.time_s + entry.uncertainty_s)
        : entry.time_s + entry.uncertainty_s;
    intervals.push({
      kind: entry.kind,
      reason: entry.reason,
      time_s: Number(entry.time_s.toFixed(3)),
      from_s: Number(from.toFixed(3)),
      to_s: Number(to.toFixed(3)),
      uncertainty_s: Number(entry.uncertainty_s.toFixed(3)),
    });
  }

  return {
    entries,
    times: entries.map((entry) => entry.time_s),
    selected,
    context,
    context_count: context.length,
    selected_count: selected.length,
    candidate_count: candidateCount,
    requested_sample_count: total,
    counts,
    intervals,
    dropped,
    dropped_count: dropped.length,
  };
}
