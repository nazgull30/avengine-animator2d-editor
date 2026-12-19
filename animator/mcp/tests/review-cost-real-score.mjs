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
export const DEFAULT_KEY = path.join(REVIEW_WORK, "answer-key.json");
export const DEFAULT_SCORE = path.join(REVIEW_WORK, "score.json");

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

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await runScore();
  process.stdout.write(`wrote ${path.relative(REPO, result.scorePath)}\n`);
  process.stdout.write(`${summarizeScore(result)}\n`);
}
