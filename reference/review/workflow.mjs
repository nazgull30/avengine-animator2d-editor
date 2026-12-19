// Independent visual review: measured triage, targeted frames, variant
// comparison and an accepted-change record.
//
// The review loop this module implements exists so a reviewer can judge an
// animation without re-reading the whole document and without guessing which
// frame matters:
//
//   1. metrics first — a compact triage of the aggregated motion report splits
//      findings into measured defects and findings that need a human eye, and
//      nothing is rendered yet;
//   2. targeted frames — only the ambiguous intervals become sheet candidates,
//      inside one bounded cell budget, so the render is small;
//   3. variants — proposals are compared at matching times, so a reviewer reads
//      what changed instead of looking for it;
//   4. decision — every accepted change names the finding it answers, the
//      evidence that supports it and the artistic rationale, or the change is
//      not accepted.
//
// It is pure and provider-neutral: it reads the JSON the MCP tools already
// returned and never opens a document, samples a clip or renders an image. A
// sheet handle is recorded when one exists, but planning does not need a
// renderer, so the same evidence works in a private standalone session, through
// the browser bridge and in a captured native run.
//
// The module is a review workflow, not a repair: it never generates or applies
// motion. A defect it classifies is a candidate for the repair path, and final
// artistic signoff stays with the reviewer who reads the evidence.

import { selectRepresentativePlan } from "../../animator/mcp/frame-selection.mjs";
import { compareVariantSamples, VARIANT_LIMITS } from "../../animator/mcp/preview.mjs";

/** Default ratio band below or above a threshold that counts as ambiguous. */
const DEFAULT_NEAR_THRESHOLD = 0.25;

/**
 * Finding kinds whose value is a measurement, never a stylistic choice.
 *
 * These are the `measured_only_kinds` of the motion-quality fixture, which
 * pins the runtime's own audit: a broken joint, an open seam, a sliding plant
 * and a pose under the floor are defects under any artistic direction. Speed,
 * rotation and jerk spikes are style-able and stay ambiguous.
 */
export const MEASURED_ONLY_KINDS = Object.freeze([
  "foot_slide",
  "joint_break",
  "loop_gap",
  "ground_penetration",
]);

/** Verdicts a triage can reach, in worsening order. */
export const REVIEW_VERDICT = Object.freeze({
  clean: "clean",
  ambiguous: "ambiguous",
  defect: "defect",
});

/** Decision statuses an accepted-change record can hold. */
export const DECISION_STATUS = Object.freeze(["accepted", "rejected", "deferred"]);

/** Bounds that keep one evidence page small enough to read in one pass. */
export const EVIDENCE_LIMITS = Object.freeze({
  max_ambiguous: 12,
  max_defects: 12,
  max_kinds: 12,
  max_changes: 12,
  max_evidence_refs: 6,
  max_note_chars: 240,
});

/** A refused review record. `code` is stable so a caller can branch on it. */
export class ReviewError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ReviewError";
    this.code = code;
  }
}

const isFiniteNumber = (value) => typeof value === "number" && Number.isFinite(value);

const round = (value, places = 3) => {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
};

const truncate = (text, limit) => {
  const value = String(text);
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
};

/**
 * Read a finding's intentional marker.
 *
 * The runtime annotates an accepted finding with the `MotionReportException`
 * that matched it, and older or hand-built fixtures may say `true`. Both mean
 * the author declared this deviation, so both keep the finding out of the
 * defect bucket; anything else leaves it unaccepted.
 *
 * @param {object} finding One report finding.
 * @returns {{reason: string, stylization: boolean}|null} The declaration, or null.
 */
export function intentionalOf(finding) {
  const value = finding?.intentional;
  if (value === true) return { reason: "intentional", stylization: false };
  if (value === null || typeof value !== "object") return null;
  return {
    reason: typeof value.reason === "string" ? value.reason : "intentional",
    stylization: value.stylization === true,
  };
}

/**
 * Explain why one finding is ambiguous rather than a defect.
 *
 * A finding is ambiguous when the author marked it intentional, when its check
 * only warned, when the measured value sits inside the near-threshold band, or
 * when the sampling uncertainty is wider than one sample. A measurement-only
 * kind stays a defect unless the author marked it intentional, because those
 * kinds are not style.
 */
function ambiguityReasons(finding, { near, uncertainSamples, sampleDt }) {
  const reasons = [];
  if (intentionalOf(finding) !== null) reasons.push("intentional");
  if (finding.severity === "warning") reasons.push("warning_severity");
  const value = isFiniteNumber(finding.value) ? finding.value : null;
  const threshold = isFiniteNumber(finding.threshold) ? finding.threshold : null;
  if (value !== null && threshold !== null && threshold !== 0) {
    const ratio = Math.abs(value) / Math.abs(threshold);
    if (ratio >= 1 - near && ratio <= 1 + near) reasons.push("near_threshold");
  }
  if (isFiniteNumber(finding.uncertainty_s) && sampleDt > 0) {
    if (finding.uncertainty_s >= uncertainSamples * sampleDt) reasons.push("wide_uncertainty");
  }
  return reasons;
}

/**
 * Compact metric-first triage of an aggregated motion report.
 *
 * Only `findings` are classified; the caller keeps the analyse summary for the
 * worst-value context it already carries. Bounds cut the listed entries and set
 * `truncated`, never the counts.
 *
 * @param {{findings?: object[], duration_s?: number, sample_dt_s?: number,
 *   near_threshold?: number, uncertainty_samples?: number}} request
 * @returns {{verdict: string, counts: object, defects: object[],
 *   ambiguous: object[], by_kind: object[], truncated: boolean}}
 */
export function triageFindings({
  findings = [],
  duration_s: duration = 0,
  sample_dt_s: sampleDt = 0,
  near_threshold: near = DEFAULT_NEAR_THRESHOLD,
  uncertainty_samples: uncertainSamples = 1,
} = {}) {
  const defects = [];
  const ambiguous = [];
  const kinds = new Map();
  let invalid = 0;

  for (const finding of findings) {
    if (!finding || typeof finding !== "object" || !isFiniteNumber(finding.time_s)) {
      invalid += 1;
      continue;
    }
    const check = typeof finding.check === "string" ? finding.check : "";
    const kind = typeof finding.kind === "string" ? finding.kind : check || "unknown";
    const severity = typeof finding.severity === "string" ? finding.severity : "warning";
    const value = isFiniteNumber(finding.value) ? round(finding.value) : null;
    const threshold = isFiniteNumber(finding.threshold) ? round(finding.threshold) : null;
    const reasons = ambiguityReasons(finding, { near, uncertainSamples, sampleDt });
    const measuredOnly = MEASURED_ONLY_KINDS.includes(kind);
    const declared = intentionalOf(finding);
    const intentional = declared !== null;
    const entry = {
      check,
      kind,
      node: typeof finding.node === "string" ? finding.node : null,
      severity,
      time_s: round(finding.time_s),
      value,
      threshold,
      ...(value !== null && threshold !== null && threshold !== 0
        ? { ratio: round(value / threshold, 2) }
        : {}),
      ...(isFiniteNumber(finding.uncertainty_s) ? { uncertainty_s: finding.uncertainty_s } : {}),
      ...(declared !== null
        ? { intentional: true, intentional_reason: truncate(declared.reason, 120) }
        : {}),
      reasons,
    };
    const isDefect = severity === "error" && !intentional
      ? true
      : measuredOnly && !intentional;
    const bucket = isDefect ? defects : ambiguous;
    if (isDefect) entry.reasons = reasons.includes("near_threshold") ? reasons : [...reasons, "measured_only"];
    bucket.push({ ...entry, verdict: isDefect ? "defect" : "ambiguous" });

    const current = kinds.get(kind);
    if (current === undefined) {
      kinds.set(kind, { check, kind, count: 1, worst: entry });
    } else {
      current.count += 1;
      const worst = current.worst;
      const magnitude = (item) => (isFiniteNumber(item.value) ? Math.abs(item.value) : 0);
      if (magnitude(entry) > magnitude(worst)) current.worst = entry;
    }
  }

  const sortByTime = (left, right) => left.time_s - right.time_s;
  defects.sort(sortByTime);
  ambiguous.sort(sortByTime);
  const byKind = [...kinds.values()].sort((left, right) => right.count - left.count);
  const truncated =
    defects.length > EVIDENCE_LIMITS.max_defects ||
    ambiguous.length > EVIDENCE_LIMITS.max_ambiguous ||
    byKind.length > EVIDENCE_LIMITS.max_kinds;

  return {
    verdict:
      defects.length > 0
        ? REVIEW_VERDICT.defect
        : ambiguous.length > 0
          ? REVIEW_VERDICT.ambiguous
          : REVIEW_VERDICT.clean,
    counts: {
      total: defects.length + ambiguous.length + invalid,
      defects: defects.length,
      ambiguous: ambiguous.length,
      intentional: [...defects, ...ambiguous].filter((entry) => entry.intentional === true).length,
      invalid,
    },
    defects: defects.slice(0, EVIDENCE_LIMITS.max_defects),
    ambiguous: ambiguous.slice(0, EVIDENCE_LIMITS.max_ambiguous),
    by_kind: byKind.slice(0, EVIDENCE_LIMITS.max_kinds),
    truncated,
  };
}

/**
 * Plan one small sheet over the ambiguous intervals only.
 *
 * The candidates are the ambiguous findings, so a clean clip needs no render
 * and a defect-only clip shows its defects through the comparison stage
 * instead. Evenly timed context keeps the rhythm around each interval, and the
 * cell budget bounds the sheet exactly as it does for the storyboard planner.
 *
 * @param {{triage: object, duration_s?: number, looping?: boolean,
 *   sample_count?: number, context_times?: number[], contact_windows?: object[],
 *   peaks?: object[], start_s?: number, end_s?: number}} request
 * @returns {{times: number[], counts: object, selected_count: number,
 *   context_count: number, candidate_count: number, intervals: object[],
 *   candidates: object[]}}
 */
export function planReview({
  triage,
  duration_s: duration = 0,
  looping = false,
  sample_count: sampleCount = 4,
  context_times: contextTimes = [],
  contact_windows: contactWindows = [],
  peaks = [],
  start_s: start,
  end_s: end,
} = {}) {
  // A clean triage needs no frame at all: the review exists to resolve
  // ambiguity, so a clean clip returns an empty plan instead of a render.
  // The seam and the contact windows become candidates only when the metrics
  // already found something to look at.
  if (triage?.verdict === REVIEW_VERDICT.clean) {
    return {
      times: [],
      counts: {
        extreme: 0,
        timing: 0,
        contact: 0,
        loop: 0,
        flagged: 0,
        context: 0,
      },
      selected_count: 0,
      context_count: 0,
      candidate_count: 0,
      requested_sample_count:
        Number.isInteger(sampleCount) && sampleCount > 0 ? sampleCount : 1,
      intervals: [],
      candidates: [],
    };
  }
  const ambiguous = Array.isArray(triage?.ambiguous) ? triage.ambiguous : [];
  const candidates = ambiguous.map((entry) => ({
    time_s: entry.time_s,
    check: entry.check,
    kind: entry.kind,
    ...(entry.node ? { node: entry.node } : {}),
    ...(entry.severity ? { severity: entry.severity } : {}),
    ...(isFiniteNumber(entry.value) ? { value: entry.value } : {}),
    ...(isFiniteNumber(entry.uncertainty_s) ? { uncertainty_s: entry.uncertainty_s } : {}),
    ...(entry.intentional === true ? { intentional: true } : {}),
  }));
  const plan = selectRepresentativePlan({
    duration_s: duration,
    looping,
    sample_count: sampleCount,
    context_times: contextTimes,
    peaks,
    findings: candidates,
    contact_windows: contactWindows,
    ...(isFiniteNumber(start) ? { start_s: start } : {}),
    ...(isFiniteNumber(end) ? { end_s: end } : {}),
  });
  return {
    times: plan.times,
    counts: plan.counts,
    selected_count: plan.selected_count,
    context_count: plan.context_count,
    candidate_count: plan.candidate_count,
    requested_sample_count: plan.requested_sample_count,
    intervals: plan.intervals,
    candidates: plan.selected,
  };
}

/**
 * Compare the original and two proposals at matching sampled times.
 *
 * The arrays are the `sample` bodies `animator_sample` returned, one per time,
 * in the sheet's order. The result reuses the variant comparison and adds what
 * a reviewer reads first: which nodes changed, at which time each node changed,
 * and how many times the proposals are identical.
 *
 * @param {{original?: object[], first?: object[], second?: object[], limits?: object}} request
 * @returns {{times: object[], difference_count: number, truncated: boolean,
 *   changed_nodes: Array<{node: string, first_time_s: number, times: number[]}>,
 *   changed_slots: Array<{slot: string, first_time_s: number, times: number[]}>,
 *   identical_times: number}}
 */
export function compareProposals({
  original = [],
  first = [],
  second = [],
  limits = {},
} = {}) {
  const options = { ...VARIANT_LIMITS, ...limits };
  const compared = compareVariantSamples(original, first, second, options);
  const nodes = new Map();
  const slots = new Map();
  let identical = 0;
  for (const time of compared.times) {
    const timeValue = isFiniteNumber(time.time_s) ? time.time_s : null;
    if (time.difference_count === 0) identical += 1;
    const collect = (entries, target, field) => {
      for (const entry of entries) {
        const id = field === "node" ? entry.node : entry.slot;
        if (typeof id !== "string") continue;
        const current = target.get(id);
        if (current === undefined) {
          target.set(id, { [field]: id, first_time_s: timeValue, times: timeValue === null ? [] : [timeValue] });
        } else if (timeValue !== null && !current.times.includes(timeValue)) {
          current.times.push(timeValue);
        }
      }
    };
    collect(time.nodes ?? [], nodes, "node");
    collect(time.slots ?? [], slots, "slot");
  }
  return {
    ...compared,
    changed_nodes: [...nodes.values()],
    changed_slots: [...slots.values()],
    identical_times: identical,
  };
}

/** Normalize one evidence reference into a bounded, readable form. */
function evidenceRef(ref, index) {
  if (!ref || typeof ref !== "object") {
    throw new ReviewError("invalid_evidence", `evidence[${index}] must be an object`);
  }
  const kind = ref.kind;
  if (!["analysis", "sheet", "compare", "capture"].includes(kind)) {
    throw new ReviewError(
      "invalid_evidence",
      `evidence[${index}].kind must be analysis, sheet, compare or capture`,
    );
  }
  const name = typeof ref.ref === "string" ? ref.ref.trim() : "";
  if (name === "") {
    throw new ReviewError("invalid_evidence", `evidence[${index}].ref is required`);
  }
  return { kind, ref: truncate(name, EVIDENCE_LIMITS.max_note_chars) };
}

/**
 * Normalize the accepted-change record.
 *
 * Artistic direction is not inferred. An accepted change without a rationale or
 * without at least one evidence reference is refused, so the record cannot
 * claim a decision that the evidence does not support. Rejections and deferrals
 * also need a rationale: a silent rejection loses the reason the review exists.
 *
 * @param {{changes?: object[]}} request
 * @returns {{accepted: object[], rejected: object[], deferred: object[],
 *   counts: {accepted: number, rejected: number, deferred: number}}}
 */
export function recordDecisions({ changes = [] } = {}) {
  if (!Array.isArray(changes)) {
    throw new ReviewError("invalid_decisions", "changes must be an array");
  }
  const accepted = [];
  const rejected = [];
  const deferred = [];
  changes.forEach((change, index) => {
    if (!change || typeof change !== "object") {
      throw new ReviewError("invalid_decisions", `changes[${index}] must be an object`);
    }
    const status = change.status;
    if (!DECISION_STATUS.includes(status)) {
      throw new ReviewError(
        "invalid_decisions",
        `changes[${index}].status must be accepted, rejected or deferred`,
      );
    }
    const what = typeof change.change === "string" ? change.change.trim() : "";
    if (what === "") {
      throw new ReviewError("invalid_decisions", `changes[${index}].change must be a non-empty string`);
    }
    const rationale = typeof change.rationale === "string" ? change.rationale.trim() : "";
    if (rationale === "") {
      throw new ReviewError("invalid_decisions", `changes[${index}].rationale is required`);
    }
    const refs = Array.isArray(change.evidence) ? change.evidence : [];
    if (status === "accepted" && refs.length === 0) {
      throw new ReviewError("invalid_decisions", `changes[${index}].evidence is required when accepted`);
    }
    if (refs.length > EVIDENCE_LIMITS.max_evidence_refs) {
      throw new ReviewError(
        "invalid_decisions",
        `changes[${index}].evidence holds more than ${EVIDENCE_LIMITS.max_evidence_refs} references`,
      );
    }
    const entry = {
      change: truncate(what, EVIDENCE_LIMITS.max_note_chars),
      rationale: truncate(rationale, EVIDENCE_LIMITS.max_note_chars),
      evidence: refs.map((ref, refIndex) => evidenceRef(ref, refIndex)),
      ...(typeof change.finding === "string" ? { finding: change.finding } : {}),
      ...(isFiniteNumber(change.time_s) ? { time_s: round(change.time_s) } : {}),
    };
    if (status === "accepted") accepted.push(entry);
    else if (status === "rejected") rejected.push(entry);
    else deferred.push(entry);
  });
  const cap = (list) => list.slice(0, EVIDENCE_LIMITS.max_changes);
  return {
    accepted: cap(accepted),
    rejected: cap(rejected),
    deferred: cap(deferred),
    counts: { accepted: accepted.length, rejected: rejected.length, deferred: deferred.length },
  };
}

/** One finding line: kind, node, time and the measured value against its limit. */
function findingLine(entry) {
  const node = entry.node ? ` ${entry.node}` : "";
  const measured =
    entry.value === null
      ? ""
      : `${entry.value}${entry.threshold === null ? "" : ` / ${entry.threshold}`}`;
  const reasons = entry.reasons?.length ? ` (${entry.reasons.join(", ")})` : "";
  return `${entry.kind}${node} at ${entry.time_s} s: ${measured}${reasons}`;
}

/**
 * Render the review evidence as text.
 *
 * The page is the artefact a reviewer reads, so it is deterministic and holds
 * no image bytes: the metrics, the sheet's times and handle, the variant
 * comparison and the decision record. A handle line appears only when a capture
 * really produced one, and the page never implies a capture that did not happen.
 *
 * @param {{clip: string, revision?: number, verdict?: string, triage?: object,
 *   sheet?: object, comparison?: object, decisions?: object, handle?: string|null,
 *   notes?: string[]}} evidence
 * @returns {string} Markdown text.
 */
export function renderEvidence({
  clip,
  revision,
  verdict,
  triage,
  sheet,
  comparison,
  decisions,
  handle = null,
  notes = [],
} = {}) {
  if (typeof clip !== "string" || clip === "") {
    throw new ReviewError("invalid_evidence", "clip is required");
  }
  const lines = [];
  lines.push(`# Visual review: ${clip}`, "");
  lines.push(`- revision: ${isFiniteNumber(revision) ? revision : "unknown"}`);
  lines.push(`- verdict: ${verdict ?? triage?.verdict ?? "unknown"}`);
  if (triage?.counts) {
    lines.push(
      `- findings: ${triage.counts.total} total, ${triage.counts.defects} defect, ` +
        `${triage.counts.ambiguous} ambiguous, ${triage.counts.intentional} intentional`,
    );
  }
  lines.push("");

  lines.push("## Metrics first", "");
  if (!triage?.counts) {
    lines.push("No motion report was triaged, so no defect was inferred.");
  } else {
    lines.push("| kind | check | count | worst |", "| --- | --- | --- | --- |");
    for (const row of triage.by_kind ?? []) {
      lines.push(
        `| ${row.kind} | ${row.check || "-"} | ${row.count} | ${findingLine(row.worst)} |`,
      );
    }
    if ((triage.by_kind ?? []).length === 0) {
      lines.push("| - | - | 0 | no findings reported |");
    }
    if (triage.truncated) lines.push("", "The triage is truncated; narrow the clip or the profile.");
  }
  lines.push("");

  lines.push("## Targeted frames", "");
  if (!sheet) {
    lines.push("No sheet was planned, so no frame needs review.");
  } else {
    lines.push(
      `- sheet: ${sheet.requested_sample_count ?? sheet.times?.length ?? 0} requested, ` +
        `${sheet.selected_count ?? 0} measured, ${sheet.context_count ?? 0} context`,
    );
    lines.push(`- times: ${(sheet.times ?? []).map((time) => `${time} s`).join(", ") || "none"}`);
    for (const interval of sheet.intervals ?? []) {
      lines.push(
        `- interval: ${interval.kind} ${interval.reason} ${interval.from_s}..${interval.to_s} s`,
      );
    }
    lines.push(`- handle: ${handle ?? "none (planning only, render once for the reviewer)"}`);
  }
  lines.push("");

  lines.push("## Variants", "");
  if (!comparison) {
    lines.push("No variants were compared.");
  } else {
    lines.push(
      `- comparison: ${comparison.difference_count} field differences over ` +
        `${comparison.times?.length ?? 0} times, ${comparison.identical_times ?? 0} identical`,
    );
    const nodes = comparison.changed_nodes ?? [];
    lines.push(`- changed nodes: ${nodes.map((entry) => entry.node).join(", ") || "none"}`);
    for (const time of comparison.times ?? []) {
      if (time.difference_count === 0) continue;
      const names = [
        ...(time.nodes ?? []).map((entry) => entry.node),
        ...(time.slots ?? []).map((entry) => entry.slot),
      ];
      lines.push(`- ${time.time_s} s: ${time.difference_count} differences on ${names.join(", ") || "-"}`);
    }
    if (comparison.truncated) lines.push("- the comparison is truncated; narrow the times.");
  }
  lines.push("");

  lines.push("## Decisions", "");
  if (!decisions || (decisions.counts?.accepted ?? 0) + (decisions.counts?.rejected ?? 0) + (decisions.counts?.deferred ?? 0) === 0) {
    lines.push("No change was accepted or rejected.");
  } else {
    for (const entry of decisions.accepted ?? []) {
      lines.push(`- accepted: ${entry.change} — ${entry.rationale}`);
    }
    for (const entry of decisions.rejected ?? []) {
      lines.push(`- rejected: ${entry.change} — ${entry.rationale}`);
    }
    for (const entry of decisions.deferred ?? []) {
      lines.push(`- deferred: ${entry.change} — ${entry.rationale}`);
    }
  }
  if (notes.length > 0) {
    lines.push("", "## Notes", "");
    for (const note of notes) lines.push(`- ${truncate(note, EVIDENCE_LIMITS.max_note_chars)}`);
  }
  lines.push("");
  return lines.join("\n");
}
