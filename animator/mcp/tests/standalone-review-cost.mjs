// Review cost budgets for one rig, one brief and the existing MCP tools.
//
// The harness in `review-cost-harness.mjs` drives every workflow and measures
// the real tool envelopes. This suite fixes the numbers as regression budgets:
//
//   1. per-frame preview, one storyboard sheet, a cached storyboard replay,
//      focused inspection and a revision summary each stay under their
//      committed call, retry and byte ceilings;
//   2. the tradeoff is checked structurally: one sheet replaces one call per
//      frame, and the cached replay returns no image at all;
//   3. discovery stays one schema listing per session the benchmark uses only
//      tools `tools.json` already advertises;
//   4. seeded timing, silhouette and contact defects are still detected and a
//      declared intentional accent is kept as annotated evidence.
//
// Run with: node --test animator/mcp/tests/standalone-review-cost.mjs
// Refresh the budgets deliberately with REVIEW_COST_UPDATE=1 in the same
// command; the committed baseline records the measurement each ceiling came
// from, so a budget change is a reviewable diff rather than a silent drift.

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { after, before, describe, test } from "node:test";

import { budgetOf, runReviewCostBenchmark } from "./review-cost-harness.mjs";

const BASELINE = new URL("./review-cost-baseline.json", import.meta.url);

/** Workflows whose bytes are charged to the client and checked here. */
const BUDGETED = [
  "per_frame",
  "storyboard",
  "storyboard_replay",
  "focused_inspection",
  "revision_summary",
  "retry_probe",
  "reviewer_signal",
];

const SUMMARY_FIELDS = [
  "client_calls",
  "internal_calls",
  "retries",
  "failed_calls",
  "image_count",
  "image_wire_bytes",
  "image_png_bytes",
  "text_in_bytes",
  "text_out_bytes",
  "internal_text_bytes",
];

function summaryOf(workflow) {
  return Object.fromEntries(SUMMARY_FIELDS.map((field) => [field, workflow[field]]));
}

function baselineOf(receipt) {
  return {
    format: 1,
    note:
      "Measured review cost on one rig and one brief. Every budget is the " +
      "measurement with a tenth plus 256 B of byte headroom and no call, " +
      "image or retry headroom; regenerate with REVIEW_COST_UPDATE=1 and " +
      "review the diff.",
    brief: {
      document: receipt.brief.document,
      clip: receipt.brief.clip,
      skin: receipt.brief.skin,
      fps: receipt.brief.fps,
      first_frame: receipt.brief.first_frame,
      last_frame: receipt.brief.last_frame,
      cell_px: receipt.brief.cell_px,
      storyboard: receipt.brief.storyboard,
    },
    discovery: {
      tool_count: receipt.discovery.tool_count,
      schema_bytes: receipt.discovery.schema_bytes,
    },
    workflows: Object.fromEntries(
      BUDGETED.map((name) => [
        name,
        { measured: summaryOf(receipt.workflows[name]), budget: budgetOf(receipt.workflows[name]) },
      ]),
    ),
    signal: receipt.signal,
    estimates: receipt.estimates.text_tokens_per_workflow,
  };
}

let receipt;
let baseline;

before(async () => {
  receipt = await runReviewCostBenchmark();
  if (process.env.REVIEW_COST_UPDATE === "1") {
    baseline = baselineOf(receipt);
    await writeFile(BASELINE, `${JSON.stringify(baseline, null, 2)}\n`);
    return;
  }
  baseline = JSON.parse(await readFile(BASELINE, "utf8"));
});

after(() => {
  const rows = BUDGETED.map((name) => {
    const measured = summaryOf(receipt.workflows[name]);
    const budget = baseline.workflows[name].budget;
    return (
      `${name}: calls ${measured.client_calls}/${budget.client_calls}` +
      `, images ${measured.image_count}/${budget.image_count}` +
      `, image bytes ${measured.image_png_bytes}/${budget.image_png_bytes}` +
      `, text out ${measured.text_out_bytes}/${budget.text_out_bytes}` +
      `, retries ${measured.retries}/${budget.retries}`
    );
  });
  console.log(`review cost budgets (measured/ceiling)\n  ${rows.join("\n  ")}`);
});

describe("review cost budgets", () => {
  test("every workflow stays under its committed budget", () => {
    assert.deepEqual(Object.keys(baseline.workflows).sort(), [...BUDGETED].sort());
    for (const name of BUDGETED) {
      const budget = baseline.workflows[name].budget;
      const measured = summaryOf(receipt.workflows[name]);
      assert.deepEqual(
        Object.keys(measured).sort(),
        Object.keys(budget).sort(),
        `${name}: budget fields match the measurement`,
      );
      for (const field of SUMMARY_FIELDS) {
        assert.ok(
          measured[field] <= budget[field],
          `${name}.${field}: ${measured[field]} over the committed budget ${budget[field]}`,
        );
      }
    }
  });

  test("the sheet replaces one call per frame and the replay returns no image", () => {
    const frames = receipt.brief.last_frame - receipt.brief.first_frame + 1;
    assert.equal(receipt.workflows.per_frame.client_calls, frames);
    assert.equal(receipt.workflows.per_frame.image_count, frames);
    assert.equal(receipt.workflows.storyboard.client_calls, 1);
    assert.equal(receipt.workflows.storyboard.image_count, 1);
    assert.ok(
      receipt.workflows.storyboard.image_png_bytes < receipt.workflows.per_frame.image_png_bytes,
      "one sheet must be smaller than one capture per frame",
    );
    // The plan's own reads are real calls, but they are not client bytes.
    assert.ok(receipt.workflows.storyboard.internal_calls >= 3);
    assert.equal(receipt.workflows.storyboard_replay.image_count, 0);
    assert.ok(receipt.workflows.storyboard_replay.cached_calls >= 1);
    assert.equal(receipt.workflows.focused_inspection.image_count, 0);
    assert.equal(receipt.workflows.revision_summary.image_count, 0);
    assert.equal(receipt.workflows.revision_summary.failed_calls, 0);
    assert.equal(receipt.workflows.retry_probe.retries, 1);
  });

  test("discovery stays one listing and every used tool is advertised", () => {
    assert.equal(receipt.discovery.schema_calls_per_session, 1);
    assert.deepEqual(receipt.discovery.tool_count, baseline.discovery.tool_count);
    assert.deepEqual(receipt.discovery.schema_bytes, baseline.discovery.schema_bytes);
    assert.deepEqual(receipt.compatibility.unknown_tools, []);
    assert.ok(receipt.compatibility.tools_used.includes("animator_storyboard"));
    assert.ok(receipt.compatibility.tools_used.includes("animator_native_preview"));
    assert.equal(receipt.provider.measured, false);
    assert.equal(receipt.provider.provider_calls, 0);
    assert.equal(receipt.provider.billed_tokens, null);
    assert.equal(receipt.estimates.image_tokens, null);
  });

  test("seeded defects stay detected and an intentional accent stays annotated", () => {
    const { timing, silhouette, contact, accent } = receipt.signal;
    for (const [name, signal] of Object.entries({ timing, silhouette, contact })) {
      assert.equal(signal.ok, true, `${name}: ${signal.detected.join(", ")}`);
      assert.deepEqual(signal.detected, baseline.signal[name].detected);
      assert.deepEqual(signal.expected, baseline.signal[name].expected);
    }
    assert.equal(accent.preserved, true);
    assert.equal(accent.defect_clean, true);
    assert.ok(accent.intentional_findings > 0);
    assert.equal(accent.stylized, true);
    assert.deepEqual(accent.reasons, baseline.signal.accent.reasons);
  });

  test("a second run measures the same calls and bytes", async () => {
    const repeat = await runReviewCostBenchmark();
    for (const name of BUDGETED) {
      assert.deepEqual(
        summaryOf(repeat.workflows[name]),
        summaryOf(receipt.workflows[name]),
        `${name}: the measurement is reproducible`,
      );
    }
    assert.deepEqual(repeat.signal, receipt.signal);
    assert.deepEqual(repeat.compatibility.tools_used, receipt.compatibility.tools_used);
  });
});
