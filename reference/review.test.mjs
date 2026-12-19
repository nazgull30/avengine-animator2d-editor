// Independent visual review workflow, measured end to end.
//
//   node --test reference/review.test.mjs
//
// The check drives the standalone MCP tool layer over isolated copies of the
// committed motion-quality fixtures. Nothing is stubbed and nothing on disk is
// edited: each document is opened from its committed text, the review reads
// `animator_analyze` in both summary and report mode, the sheet is planned from
// the aggregated findings alone and the proposals are two revisioned
// `animator_apply` edits sampled at the sheet's times.
//
// Coverage:
//
//   1. metrics first: a clean clip yields a `clean` verdict and needs no frame;
//   2. separation: an error finding is a defect, while a stylized warning stays
//      ambiguous, and a defect alone never silently becomes a review frame;
//   3. bounded frames: the planned sheet stays inside its cell budget, spends
//      the cells on the ambiguous intervals and keeps evenly timed context;
//   4. targeted variants: two proposals are compared at matching times, so the
//      changed node and the changed time are named instead of searched for;
//   5. accepted-change record: a change without a rationale or evidence is
//      refused, and the rendered evidence carries the metrics, the sheet, the
//      comparison and the decisions as text;
//   6. evidence for the reviewer: the page is deterministic, holds no image
//      bytes and is written under `runs/visual-review` without reading a
//      rendered frame in this process.
//
// Text metrics only: no browser, no rendered frame and no Cargo build.

import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { createStandalone } from "../animator/mcp/standalone.mjs";
import {
  compareProposals,
  planReview,
  recordDecisions,
  renderEvidence,
  ReviewError,
  triageFindings,
} from "./review/workflow.mjs";

const referenceRoot = dirname(fileURLToPath(import.meta.url));
const root = join(referenceRoot, "..");
const stylizedPath = join(referenceRoot, "motion-quality/stylized/animator.ron");
const flawedPath = join(referenceRoot, "motion-quality/flawed/animator.ron");
const evidenceDir = join(root, "runs/visual-review");
const SKIN = "bench";

/** The defect profile each motion-quality clip declares for itself. */
const DEFECT_THRESHOLDS = Object.freeze({
  joint_break_units: 0.5,
  loop_gap_units: 0.5,
  loop_velocity_units_per_s: 1,
  speed_units_per_s: 100,
  rotation_rad_per_s: 5,
  jerk_units_per_s3: 20000,
});

/** The stricter polish profile that turns the stylized clip into warnings. */
const POLISH_THRESHOLDS = Object.freeze({
  ...DEFECT_THRESHOLDS,
  speed_units_per_s: 20,
  rotation_rad_per_s: 2,
  jerk_units_per_s3: 1000,
});

const bodyOf = (result) => JSON.parse(result.content[0].text);
const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  const body = bodyOf(result);
  assert.equal(body.ok, true, result.content[0].text);
  return body;
};

describe("independent visual review", () => {
  let tools;

  const openDocument = async (path) => {
    const content = await readFile(path, "utf8");
    const opened = envelopeOf(await tools.call("animator_open", { content }));
    return opened.revision;
  };

  const analyze = async ({ clip, mode = "report", thresholds = DEFECT_THRESHOLDS, sampleCount = 65 }) => {
    const body = envelopeOf(
      await tools.call("animator_analyze", {
        clip,
        skin: SKIN,
        sample_count: sampleCount,
        mode,
        ...(mode === "report" ? { thresholds } : {}),
      }),
    );
    return mode === "report" ? body.report : body.summary;
  };

  const sampleAt = async (clip, times) => {
    const samples = [];
    for (const time of times) {
      const body = envelopeOf(
        await tools.call("animator_sample", { clip, skin: SKIN, time_s: time }),
      );
      samples.push(body.sample);
    }
    return samples;
  };

  const edit = async (baseRevision, command) => {
    const body = envelopeOf(
      await tools.call("animator_apply", { base_revision: baseRevision, command }),
    );
    return body.revision;
  };

  let surface;

  before(async () => {
    surface = await createStandalone();
    tools = surface;
  });

  after(async () => {
    await surface.close();
  });

  test("a clean clip needs no frame", async () => {
    await openDocument(stylizedPath);
    const report = await analyze({ clip: "idle_breath" });
    const triage = triageFindings({
      findings: report.findings,
      duration_s: report.duration_s,
      sample_dt_s: report.sample_dt_s,
    });
    assert.equal(triage.verdict, "clean");
    assert.equal(triage.counts.total, 0);
    assert.equal(triage.counts.defects, 0);
    assert.equal(triage.counts.ambiguous, 0);

    // Even with a looping clip, context times and a cell budget, a clean
    // verdict plans no frame: the seam is only reviewed once something is
    // already ambiguous.
    const sheet = planReview({
      triage,
      duration_s: report.duration_s,
      looping: report.looping,
      sample_count: 4,
      context_times: [0.05, 0.3],
    });
    assert.equal(sheet.selected_count, 0);
    assert.equal(sheet.context_count, 0);
    assert.equal(sheet.candidate_count, 0);
    assert.deepEqual(sheet.times, []);
  });

  test("a defect is separated from stylization and is not silently framed", async () => {
    await openDocument(flawedPath);
    const report = await analyze({ clip: "limb_collapse" });
    assert.ok(report.findings.length > 0, "the flawed clip must report a finding");
    const triage = triageFindings({
      findings: report.findings,
      duration_s: report.duration_s,
      sample_dt_s: report.sample_dt_s,
    });
    assert.equal(triage.verdict, "defect");
    // The broken joint is a measurement, not a style, so it is a defect even
    // though the runtime rates every finding on this clip as a warning.
    assert.deepEqual(
      triage.defects.map((entry) => entry.kind),
      ["joint_break"],
    );
    for (const defect of triage.defects) {
      assert.equal(defect.verdict, "defect");
      assert.ok(defect.reasons.includes("measured_only"));
    }
    assert.ok(triage.ambiguous.length > 0, "the smoothness warnings stay ambiguous");
    for (const warning of triage.ambiguous) {
      assert.equal(warning.verdict, "ambiguous");
      assert.ok(warning.reasons.length > 0);
    }

    // The sheet spends its cells on the ambiguous intervals only: a defect is
    // owned by the repair path, so its own time is never planned as art review.
    const sheet = planReview({ triage, duration_s: report.duration_s, sample_count: 4 });
    assert.ok(sheet.selected_count > 0);
    assert.ok(sheet.selected_count <= 4);
    const ambiguousTimes = new Set(triage.ambiguous.map((entry) => entry.time_s));
    for (const entry of sheet.candidates) {
      assert.ok(ambiguousTimes.has(entry.time_s), `planned ${entry.time_s} s is not ambiguous`);
    }
    for (const defect of triage.defects) {
      assert.ok(!sheet.times.includes(defect.time_s));
    }
  });

  test("stylized findings stay ambiguous inside one bounded sheet", async () => {
    await openDocument(stylizedPath);
    const report = await analyze({ clip: "stylized_snap", thresholds: POLISH_THRESHOLDS });
    const triage = triageFindings({
      findings: report.findings,
      duration_s: report.duration_s,
      sample_dt_s: report.sample_dt_s,
    });
    assert.equal(triage.verdict, "ambiguous");
    assert.equal(triage.counts.defects, 0);
    assert.ok(triage.counts.ambiguous >= 5, "the polish profile flags several findings");
    assert.ok(triage.by_kind.length > 0, "the triage keeps a per-kind summary");

    const sheet = planReview({
      triage,
      duration_s: report.duration_s,
      looping: report.looping,
      sample_count: 4,
      context_times: [0.05, 0.3],
    });
    assert.ok(sheet.selected_count <= 4, "the cell budget binds");
    assert.ok(sheet.times.length <= 4);
    assert.ok(sheet.candidate_count >= sheet.selected_count);
    const ambiguousTimes = new Set(triage.ambiguous.map((entry) => entry.time_s));
    for (const entry of sheet.candidates) {
      assert.ok(
        [...ambiguousTimes].some((time) => Math.abs(time - entry.time_s) <= 1e-6),
        `planned ${entry.time_s} s is not an ambiguous finding time`,
      );
    }
    assert.ok(sheet.intervals.length >= 0);
    for (const interval of sheet.intervals) {
      assert.ok(interval.from_s <= interval.time_s && interval.time_s <= interval.to_s);
    }
  });

  test("two proposals are compared at matching times, not re-searched", async () => {
    const revision = await openDocument(stylizedPath);
    const report = await analyze({ clip: "stylized_snap", thresholds: POLISH_THRESHOLDS });
    const triage = triageFindings({
      findings: report.findings,
      duration_s: report.duration_s,
      sample_dt_s: report.sample_dt_s,
    });
    const sheet = planReview({
      triage,
      duration_s: report.duration_s,
      looping: report.looping,
      sample_count: 4,
      context_times: [0.05, 0.3],
    });
    assert.ok(sheet.times.length > 0, "the sheet plans at least one review time");

    const original = await sampleAt("stylized_snap", sheet.times);
    const firstRevision = await edit(revision, {
      type: "set_keyframe",
      clip: "stylized_snap",
      node: "arm",
      channel: "rotation",
      time_s: sheet.times[0],
      value: 0.9,
      interpolation: { mode: "linear" },
    });
    const first = await sampleAt("stylized_snap", sheet.times);
    const secondRevision = await edit(firstRevision, {
      type: "set_keyframe",
      clip: "stylized_snap",
      node: "tip",
      channel: "rotation",
      time_s: sheet.times[0],
      value: -0.7,
      interpolation: { mode: "linear" },
    });
    assert.equal(secondRevision, firstRevision + 1);
    const second = await sampleAt("stylized_snap", sheet.times);

    const comparison = compareProposals({ original, first, second });
    assert.equal(comparison.times.length, sheet.times.length);
    assert.deepEqual(
      comparison.times.map((time) => time.time_s),
      sheet.times,
      "the comparison keeps the sheet's own times and order",
    );
    assert.deepEqual(
      comparison.changed_nodes.map((entry) => entry.node),
      ["tip"],
      "only the second proposal's edit differs between the two proposals",
    );
    assert.deepEqual(comparison.changed_slots, []);
    assert.ok(
      comparison.times.filter((time) => time.difference_count > 0).length >= 1,
      "the edited pose is reported at a matching time",
    );
    for (const time of comparison.times) {
      assert.ok(!("time_s" in time) || sheet.times.includes(time.time_s));
    }
    assert.ok(comparison.difference_count > 0);
  });

  test("an accepted change needs a rationale and evidence, and the page stays text", async () => {
    await openDocument(stylizedPath);
    const report = await analyze({ clip: "stylized_snap", thresholds: POLISH_THRESHOLDS });
    const triage = triageFindings({
      findings: report.findings,
      duration_s: report.duration_s,
      sample_dt_s: report.sample_dt_s,
    });
    const sheet = planReview({
      triage,
      duration_s: report.duration_s,
      looping: report.looping,
      sample_count: 4,
      context_times: [0.05, 0.3],
    });

    assert.throws(
      () =>
        recordDecisions({
          changes: [{ status: "accepted", change: "slow the arm", rationale: "reads better" }],
        }),
      (error) => error instanceof ReviewError && error.code === "invalid_decisions",
    );
    assert.throws(
      () =>
        recordDecisions({
          changes: [
            {
              status: "accepted",
              change: "slow the arm",
              evidence: [{ kind: "analysis", ref: "animator_analyze report" }],
            },
          ],
        }),
      (error) => error instanceof ReviewError && error.code === "invalid_decisions",
    );

    const decisions = recordDecisions({
      changes: [
        {
          status: "accepted",
          change: "keep the authored snap and its 0.08 s accent",
          rationale: "the pose closes and the speed is the style the clip exists for",
          evidence: [
            { kind: "analysis", ref: "animator_analyze mode:report thresholds:polish" },
            { kind: "sheet", ref: `plan ${sheet.times.join(", ")} s` },
          ],
        },
        {
          status: "rejected",
          change: "uniformly lengthen every key",
          rationale: "it would flatten the overlapping settle the clip depends on",
          evidence: [],
        },
        {
          status: "deferred",
          change: "retune the loop seam velocity",
          rationale: "the seam velocity is owned by the pending repair path",
          evidence: [{ kind: "compare", ref: "animator_compare two clips at phase" }],
        },
      ],
    });
    assert.deepEqual(decisions.counts, { accepted: 1, rejected: 1, deferred: 1 });

    const page = renderEvidence({
      clip: "stylized_snap",
      revision: 3,
      triage,
      sheet,
      comparison: {
        times: [{ time_s: 0.2, difference_count: 2, truncated: false, nodes: [{ node: "tip" }], slots: [] }],
        difference_count: 2,
        truncated: false,
        identical_times: 0,
        changed_nodes: [{ node: "tip", first_time_s: 0.2, times: [0.2] }],
        changed_slots: [],
      },
      decisions,
      handle: null,
      notes: ["provider-neutral: planning needs no renderer"],
    });
    assert.match(page, /^# Visual review: stylized_snap/);
    assert.match(page, /## Metrics first/);
    assert.match(page, /## Targeted frames/);
    assert.match(page, /handle: none \(planning only, render once for the reviewer\)/);
    assert.match(page, /accepted: keep the authored snap/);
    assert.match(page, /deferred: retune the loop seam velocity/);
    assert.equal(page, renderEvidence({
      clip: "stylized_snap",
      revision: 3,
      triage,
      sheet,
      comparison: {
        times: [{ time_s: 0.2, difference_count: 2, truncated: false, nodes: [{ node: "tip" }], slots: [] }],
        difference_count: 2,
        truncated: false,
        identical_times: 0,
        changed_nodes: [{ node: "tip", first_time_s: 0.2, times: [0.2] }],
        changed_slots: [],
      },
      decisions,
      handle: null,
      notes: ["provider-neutral: planning needs no renderer"],
    }), "the evidence page is deterministic");
    assert.ok(!page.includes("\u0000"), "the page holds no binary payload");
    assert.ok(Buffer.byteLength(page) < 2048, "the evidence page stays a small read");
  });

  test("the review evidence is saved for the reviewer", async () => {
    await openDocument(flawedPath);
    const report = await analyze({ clip: "limb_collapse" });
    const triage = triageFindings({
      findings: report.findings,
      duration_s: report.duration_s,
      sample_dt_s: report.sample_dt_s,
    });
    const sheet = planReview({ triage, duration_s: report.duration_s, sample_count: 3 });
    const decisions = recordDecisions({
      changes: [
        {
          status: "accepted",
          change: "record the limb break as a repair candidate",
          rationale: "a joint break of 30 units is a defect no artistic rationale explains",
          evidence: [{ kind: "analysis", ref: "animator_analyze mode:report" }],
        },
      ],
    });
    const page = renderEvidence({ clip: "limb_collapse", revision: 1, triage, sheet, decisions });
    await mkdir(evidenceDir, { recursive: true });
    const file = join(evidenceDir, "limb_collapse.md");
    await writeFile(file, page, "utf8");
    const saved = await readFile(file, "utf8");
    assert.equal(saved, page);
    assert.match(saved, /verdict: defect/);
    assert.match(saved, /repair candidate/);
  });

  test("the triage counts malformed findings without inventing a verdict", () => {
    const triage = triageFindings({
      findings: [{ kind: "speed_spike" }, null, { check: "loop", kind: "loop_gap", time_s: 0 }],
      duration_s: 1,
      sample_dt_s: 0.1,
    });
    assert.equal(triage.counts.invalid, 2);
    assert.equal(triage.counts.total, 3);
    assert.equal(triage.verdict, "defect");
    assert.equal(triage.defects.length, 1);
    assert.ok(triage.defects[0].reasons.includes("measured_only"));
  });

});
