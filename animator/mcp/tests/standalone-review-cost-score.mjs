// Score checks for the blinded review against the separate answer key.
//
// Run with: node --test animator/mcp/tests/standalone-review-cost-score.mjs
//
// The first check is synthetic and always runs, so the criteria are pinned even
// on a clean clone: one case per outcome the score distinguishes. The second
// check scores the real review under `runs/` when it exists, and proves that
// scoring reads the review without rewriting it.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  DEFAULT_KEY,
  DEFAULT_REVIEW,
  DEFAULT_SCORE,
  runScore,
  scoreReview,
  summarizeScore,
} from "./review-cost-real-score.mjs";

const RESULTS = ["matched", "missed_defect", "incorrect_label", "false_positive", "accent_identified", "accent_preserved", "missing_answer", "unrecognized_label"];

function keyCase(id, category, defect) {
  return { id, category, expected: { defect } };
}

test("score: criteria keep missed defects, wrong labels, false positives and accents apart", () => {
  const key = {
    cases: [
      keyCase("c1", "silhouette", ["joint_break"]),
      keyCase("c2", "clean", []),
      keyCase("c3", "accent", []),
      keyCase("c4", "timing", ["loop_gap"]),
      keyCase("c5", "contact", ["foot_slide"]),
      keyCase("c6", "clean", []),
      keyCase("c7", "accent", []),
    ],
  };
  const review = {
    cases: [
      { id: "c1", classification: "Silhouette break", confidence: "high" },
      { id: "c2", classification: "silhouette break", confidence: "medium" },
      { id: "c3", classification: "no problem visible", confidence: "medium" },
      { id: "c4", classification: "no problem visible", confidence: "high" },
      { id: "c5", classification: "timing seam", confidence: "low" },
      { id: "c6", classification: "looks fine", confidence: "high" },
    ],
  };

  const { cases, summary } = scoreReview({ review, key });
  const byId = new Map(cases.map((entry) => [entry.id, entry]));
  assert.equal(byId.get("c1").outcome, "matched");
  assert.equal(byId.get("c2").false_positive, true);
  assert.equal(byId.get("c3").outcome, "accent_preserved");
  assert.equal(byId.get("c3").accent_identified, false);
  assert.equal(byId.get("c4").missed_defect, true);
  assert.equal(byId.get("c5").incorrect_label, true);
  assert.equal(byId.get("c5").missed_defect, true);
  assert.equal(byId.get("c6").outcome, "unrecognized_label");
  assert.equal(byId.get("c7").outcome, "missing_answer");
  for (const entry of cases) assert.ok(RESULTS.includes(entry.outcome), entry.outcome);

  assert.equal(summary.total, 7);
  assert.equal(summary.matched, 1);
  assert.equal(summary.false_positives, 1);
  assert.equal(summary.missed_defects, 2);
  assert.equal(summary.incorrect_labels, 1);
  assert.equal(summary.accents_total, 2);
  assert.equal(summary.accents_preserved, 1);
  assert.equal(summary.accents_identified, 0);
  assert.equal(summary.missing_answers, 1);
  assert.equal(summary.unrecognized_labels, 1);
  // Defect recall counts the contact case as missed, precision counts it as wrong.
  assert.equal(summary.expected_defect_cases, 3);
  assert.equal(summary.detected_defect_cases, 1);
  assert.equal(summary.defect_recall, 33.3);
  assert.equal(summary.defect_precision, 33.3);
  assert.match(summarizeScore({ summary }), /1\/7 matched/);
});

test("score: the real review is scored and left untouched", async (t) => {
  if (!existsSync(DEFAULT_REVIEW) || !existsSync(DEFAULT_KEY)) {
    t.skip("run animator/mcp/tests/review-cost-real-artwork.mjs first: the review and key are run artifacts");
    return;
  }
  const before = await readFile(DEFAULT_REVIEW);
  const result = await runScore();
  const after = await readFile(DEFAULT_REVIEW);
  assert.deepEqual(after, before, "scoring reads the review and never rewrites it");

  const key = JSON.parse(await readFile(DEFAULT_KEY, "utf8"));
  const score = JSON.parse(await readFile(DEFAULT_SCORE, "utf8"));
  assert.equal(result.scorePath, DEFAULT_SCORE);
  assert.equal(score.review, path.relative(process.cwd(), DEFAULT_REVIEW));
  assert.equal(score.key_separate, true);
  assert.ok(!path.resolve(DEFAULT_SCORE).startsWith(path.resolve(path.dirname(DEFAULT_KEY), "blinded")));
  assert.equal(score.cases.length, key.cases.length);
  assert.deepEqual(
    score.cases.map((entry) => entry.id).sort(),
    key.cases.map((entry) => entry.id).sort(),
  );
  const { summary } = score;
  assert.equal(summary.total, score.cases.length);
  assert.equal(summary.matched <= summary.total, true);
  assert.equal(summary.accents_preserved <= summary.accents_total, true);
  for (const entry of score.cases) assert.ok(RESULTS.includes(entry.outcome), entry.outcome);
  t.diagnostic(summarizeScore(result));
});
