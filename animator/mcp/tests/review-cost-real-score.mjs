// Score a blinded review against the separate answer key.
//
// The review under `runs/blind-sheet-review.json` answers the prompt in
// `blinded/manifest.json` with one label per case. This module compares those
// labels with `answer-key.json` using criteria written down here, so a reader
// can recompute every figure and disagree with the buckets rather than guess
// how the score was formed.
//
// The criteria separate four failures that a single accuracy number hides:
//
//   missed_defect     the key expects a defect and the review reports none;
//   incorrect_label   the review reports a defect of another family
//                     (also counted as a missed defect, because the expected
//                     measurement was never named);
//   false_positive    the key expects no defect (clean control or intentional
//                     accent) and the review reports one;
//   accent_preserved  an accent case that the review did not report as a
//                     defect, whether or not it named the accent.
//
// Accent identification is a separate, softer count: an accent that reads as
// "no problem visible" is preserved but not identified. Nothing here scores the
// quality of the written evidence, only the label and, for accents, whether the
// stylization was recognised.
//
// No model, image or network is touched: both inputs are committed JSON under
// `runs/`, and the review file is read, never rewritten.
//
// Run with: node animator/mcp/tests/review-cost-real-score.mjs

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
export const REVIEW_WORK = path.join(REPO, "runs", "review-cost-real");
export const DEFAULT_REVIEW = path.join(REPO, "runs", "blind-sheet-review.json");
export const DEFAULT_FOLLOWUP = path.join(REPO, "runs", "blind-followup-review.json");
export const DEFAULT_KEY = path.join(REVIEW_WORK, "answer-key.json");
export const DEFAULT_SCORE = path.join(REVIEW_WORK, "score.json");
export const DEFAULT_FOLLOWUP_SCORE = path.join(REVIEW_WORK, "followup-score.json");
export const DEFAULT_RECEIPT = path.join(REVIEW_WORK, "receipt.json");

/** One review label and the defect family it claims, or null for no defect. */
export const REVIEW_LABELS = Object.freeze({
  "silhouette break": Object.freeze({ domain: "silhouette", defect: "joint_break" }),
  "contact slide": Object.freeze({ domain: "contact", defect: "foot_slide" }),
  "timing seam": Object.freeze({ domain: "timing", defect: "loop_gap" }),
  "intentional accent": Object.freeze({ domain: "accent", defect: null }),
  "no problem visible": Object.freeze({ domain: "clean", defect: null }),
});

/** The key category the review label should match. */
const CATEGORY_LABEL = Object.freeze({
  silhouette: "silhouette break",
  contact: "contact slide",
  timing: "timing seam",
  clean: "no problem visible",
});

function normalizeLabel(value) {
  if (typeof value !== "string") return null;
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Look up a review label, reporting unknown wording instead of guessing. */
export function labelOf(value) {
  const label = normalizeLabel(value);
  if (label === null) return { label: null, known: false, domain: null, defect: null };
  const entry = REVIEW_LABELS[label];
  if (entry === undefined) return { label, known: false, domain: null, defect: null };
  return { label, known: true, domain: entry.domain, defect: entry.defect };
}

/**
 * Score one review against one key.
 *
 * @param {{review: object, key: object}} input
 * @returns {{criteria: object, cases: object[], summary: object}}
 */
export function scoreReview({ review, key } = {}) {
  const reviewCases = Array.isArray(review?.cases) ? review.cases : [];
  const keyCases = Array.isArray(key?.cases) ? key.cases : [];
  const reviewById = new Map(reviewCases.map((entry) => [entry.id, entry]));
  const cases = [];

  for (const expected of keyCases) {
    const answer = reviewById.get(expected.id) ?? null;
    const expectedDefects = Array.isArray(expected.expected?.defect) ? expected.expected.defect : [];
    const reported = labelOf(answer?.classification);
    const reportedDefect = reported.defect;
    const expectsDefect = expectedDefects.length > 0;
    const reportsDefect = reportedDefect !== null;
    const accent = expected.category === "accent";

    const missedDefect = expectsDefect && !expectedDefects.includes(reportedDefect);
    const incorrectLabel = expectsDefect && reportsDefect && reportedDefect !== expectedDefects[0];
    const falsePositive = !expectsDefect && reportsDefect;
    const accentPreserved = accent && answer !== null && reported.known && !reportsDefect;
    const accentIdentified = accent && reported.label === "intentional accent";
    const labelMatches =
      (expectsDefect && reportedDefect === expectedDefects[0]) ||
      (!expectsDefect && (reported.label === "no problem visible" || (accent && accentPreserved)));

    let outcome;
    if (!answer) outcome = "missing_answer";
    else if (!reported.known) outcome = "unrecognized_label";
    else if (falsePositive) outcome = "false_positive";
    else if (incorrectLabel) outcome = "incorrect_label";
    else if (missedDefect) outcome = "missed_defect";
    else if (accent) outcome = accentIdentified ? "accent_identified" : "accent_preserved";
    else if (labelMatches) outcome = "matched";
    else outcome = "incorrect_label";

    cases.push({
      id: expected.id,
      category: expected.category,
      expected_label: accent ? "intentional accent" : CATEGORY_LABEL[expected.category] ?? null,
      expected_defects: expectedDefects,
      review_label: reported.label,
      review_defects: reportsDefect ? [reportedDefect] : [],
      confidence: typeof answer?.confidence === "string" ? answer.confidence : null,
      outcome,
      missed_defect: missedDefect,
      incorrect_label: incorrectLabel,
      false_positive: falsePositive,
      accent_preserved: accentPreserved,
      accent_identified: accentIdentified,
      label_matches: labelMatches,
    });
  }

  const count = (predicate) => cases.filter(predicate).length;
  const expectedDefectCases = cases.filter((entry) => entry.expected_defects.length > 0);
  const reportedDefectCases = cases.filter((entry) => entry.review_defects.length > 0);
  const correctDefectCases = expectedDefectCases.filter(
    (entry) => entry.review_defects[0] === entry.expected_defects[0],
  );
  const accentCases = cases.filter((entry) => entry.category === "accent");
  const total = cases.length;

  return {
    criteria: {
      source_of_truth: "answer-key.json expected.defect and category",
      label_map: REVIEW_LABELS,
      matched:
        "the reported family equals the expected defect family, or a clean control reports no problem",
      missed_defect: "expected defects are not all reported; also true when another family is reported",
      incorrect_label: "a defect is reported but not the expected family; counted as a missed defect too",
      false_positive: "no defect is expected (clean control or intentional accent) but one is reported",
      accent_preserved: "an accent case reports no defect, whether or not the accent is named",
      accent_identified: "an accent case uses the intentional-accent label",
      label_accuracy:
        "share of cases whose label matches the key family, counting a preserved accent as acceptable",
      not_scored: "evidence wording, timing precision and confidence are recorded, never scored",
    },
    cases,
    summary: {
      total,
      matched: count((entry) => entry.outcome === "matched"),
      label_accuracy:
        total === 0 ? null : Math.round((count((entry) => entry.label_matches) / total) * 1000) / 10,
      expected_defect_cases: expectedDefectCases.length,
      detected_defect_cases: correctDefectCases.length,
      defect_recall:
        expectedDefectCases.length === 0
          ? null
          : Math.round((correctDefectCases.length / expectedDefectCases.length) * 1000) / 10,
      reported_defect_cases: reportedDefectCases.length,
      defect_precision:
        reportedDefectCases.length === 0
          ? null
          : Math.round((correctDefectCases.length / reportedDefectCases.length) * 1000) / 10,
      missed_defects: count((entry) => entry.missed_defect),
      incorrect_labels: count((entry) => entry.incorrect_label),
      false_positives: count((entry) => entry.false_positive),
      accents_total: accentCases.length,
      accents_preserved: count((entry) => entry.accent_preserved),
      accents_identified: count((entry) => entry.accent_identified),
      missing_answers: count((entry) => entry.outcome === "missing_answer"),
      unrecognized_labels: count((entry) => entry.outcome === "unrecognized_label"),
    },
  };
}

/**
 * Layer a follow-up review over the first pass without touching other cases.
 *
 * Both reviews answer the same prompt. Only a revisited case is replaced by the
 * follow-up entry; every other first-pass decision stands. A case that is not
 * in the key or not in the first pass is reported in `ignored` rather than
 * silently added, so a typo cannot change the score.
 */
export function layerFollowupReview({ review, followup, key } = {}) {
  const reviewCases = Array.isArray(review?.cases) ? review.cases : [];
  const followupCases = Array.isArray(followup?.cases) ? followup.cases : [];
  const keyIds = new Set((Array.isArray(key?.cases) ? key.cases : []).map((entry) => entry.id));
  const firstPass = new Map(reviewCases.map((entry) => [entry.id, entry]));
  const applied = [];
  const ignored = [];

  for (const entry of followupCases) {
    if (!keyIds.has(entry.id)) {
      ignored.push({ id: entry.id, reason: "case is not in the answer key" });
      continue;
    }
    if (!firstPass.has(entry.id)) {
      ignored.push({ id: entry.id, reason: "case was not in the first pass" });
      continue;
    }
    applied.push({
      id: entry.id,
      before: firstPass.get(entry.id).classification ?? null,
      after: entry.classification ?? null,
    });
    firstPass.set(entry.id, { ...firstPass.get(entry.id), ...entry });
  }

  return {
    review: { ...review, cases: reviewCases.map((entry) => firstPass.get(entry.id)) },
    applied,
    ignored,
  };
}

/** Actual call, image and byte increments recorded for the follow-up stage. */
export function followupCost(receipt) {
  const review = receipt?.review ?? null;
  const followup = receipt?.followups ?? null;
  if (review === null || followup === null) return null;
  const fields = ["calls", "images", "png_bytes", "wire_bytes", "text_in_bytes", "text_out_bytes"];
  const increment = Object.fromEntries(fields.map((name) => [name, followup[name] ?? 0]));
  const combined = Object.fromEntries(
    fields.map((name) => [name, (review[name] ?? 0) + (followup[name] ?? 0)]),
  );
  return { review, followup, combined, increment };
}

/** Read both inputs, score them and write the score next to the key. */
export async function runScore({ reviewPath = DEFAULT_REVIEW, keyPath = DEFAULT_KEY, scorePath = DEFAULT_SCORE } = {}) {
  const review = JSON.parse(await readFile(reviewPath, "utf8"));
  const key = JSON.parse(await readFile(keyPath, "utf8"));
  const scored = scoreReview({ review, key });
  const blinded = path.resolve(REVIEW_WORK, "blinded");
  const separate = !path.resolve(scorePath).startsWith(`${blinded}${path.sep}`);
  if (!separate) throw new Error("the score must stay outside the blinded review inputs");
  const output = {
    format: 1,
    note:
      "Scores the blinded review against the separate answer key. Reads the review, never writes it. " +
      "No model, image or provider token count is involved.",
    review: path.relative(REPO, reviewPath),
    key: path.relative(REPO, keyPath),
    key_separate: separate,
    ...scored,
  };
  await writeFile(scorePath, `${JSON.stringify(output, null, 2)}\n`);
  return { ...scored, review: path.relative(REPO, reviewPath), key: path.relative(REPO, keyPath), scorePath };
}

/** One line a report or a test failure can quote. */
export function summarizeScore(result) {
  const { summary } = result;
  return (
    `review score: ${summary.matched}/${summary.total} matched, ` +
    `${summary.label_accuracy}% labels, recall ${summary.defect_recall}%, ` +
    `precision ${summary.defect_precision}%, ${summary.missed_defects} missed, ` +
    `${summary.incorrect_labels} wrong label, ${summary.false_positives} false positive, ` +
    `${summary.accents_preserved}/${summary.accents_total} accents preserved, ` +
    `${summary.accents_identified} identified`
  );
}

/** Score the first pass, layer the follow-up and record both results. */
export async function runFollowupScore({
  reviewPath = DEFAULT_REVIEW,
  followupPath = DEFAULT_FOLLOWUP,
  keyPath = DEFAULT_KEY,
  scorePath = DEFAULT_FOLLOWUP_SCORE,
  receiptPath = DEFAULT_RECEIPT,
} = {}) {
  const review = JSON.parse(await readFile(reviewPath, "utf8"));
  const followup = JSON.parse(await readFile(followupPath, "utf8"));
  const key = JSON.parse(await readFile(keyPath, "utf8"));
  const before = scoreReview({ review, key });
  const layered = layerFollowupReview({ review, followup, key });
  const after = scoreReview({ review: layered.review, key });

  let costs = null;
  try {
    costs = followupCost(JSON.parse(await readFile(receiptPath, "utf8")));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const blinded = path.resolve(REVIEW_WORK, "blinded");
  const separate = !path.resolve(scorePath).startsWith(`${blinded}${path.sep}`);
  if (!separate) throw new Error("the score must stay outside the blinded review inputs");
  const output = {
    format: 1,
    note:
      "Scores the first pass and the follow-up layer against the separate answer key. " +
      "Reads both reviews, never writes them. No model, image or provider token count is involved.",
    review: path.relative(REPO, reviewPath),
    followup: path.relative(REPO, followupPath),
    key: path.relative(REPO, keyPath),
    key_separate: separate,
    applied: layered.applied,
    ignored: layered.ignored,
    before,
    after,
    costs,
  };
  await writeFile(scorePath, `${JSON.stringify(output, null, 2)}\n`);
  return {
    before,
    after,
    applied: layered.applied,
    ignored: layered.ignored,
    costs,
    review: path.relative(REPO, reviewPath),
    followup: path.relative(REPO, followupPath),
    key: path.relative(REPO, keyPath),
    scorePath,
  };
}

/** One line that compares the first pass with the follow-up layer. */
export function summarizeFollowupScore(result) {
  const { before, after, costs } = result;
  const delta = after.summary.matched - before.summary.matched;
  const cost =
    costs === null
      ? "cost receipt missing"
      : `follow-up cost +${costs.increment.calls} calls, +${costs.increment.images} images, ` +
        `+${costs.increment.png_bytes} PNG bytes, +${costs.increment.wire_bytes} base64 bytes, ` +
        `+${costs.increment.text_in_bytes} text in, +${costs.increment.text_out_bytes} text out`;
  return (
    `follow-up score: ${before.summary.matched}/${before.summary.total} -> ` +
    `${after.summary.matched}/${after.summary.total} matched (+${delta}), ` +
    `recall ${before.summary.defect_recall}% -> ${after.summary.defect_recall}%, ` +
    `precision ${before.summary.defect_precision}% -> ${after.summary.defect_precision}%, ` +
    `false positives ${before.summary.false_positives} -> ${after.summary.false_positives}; ${cost}`
  );
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const followup = process.argv.includes("--followup");
  const result = followup ? await runFollowupScore() : await runScore();
  process.stdout.write(`wrote ${path.relative(REPO, result.scorePath)}\n`);
  process.stdout.write(`${followup ? summarizeFollowupScore(result) : summarizeScore(result)}\n`);
}
