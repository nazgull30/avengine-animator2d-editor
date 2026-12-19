// Focused standalone MCP checks for the aggregated motion-quality report.
//
// `animator_analyze { mode: "report" }` returns one bounded report over the
// existing checks instead of a summary or the raw diagnostics. These tests send
// real tool requests through the standalone surface and the committed WASM
// package:
//
//   1. the flawed `limb_collapse` fixture reports measured findings with units,
//      nearest frames and timing uncertainty, and the reply stays bounded;
//   2. the stylized fixture keeps accepted stylization as annotated evidence
//      instead of deleting it, and a clean reference clip stays clean;
//   3. an absent floor, floor node, collision or balance source is reported as
//      not configured or unavailable with a reason, never as clean;
//   4. closed members, a mesh target, a report outside report mode and invalid
//      ranges are refused without changing the document or history.
//
// Byte counts are measured, not estimated: every reply is a compact text
// envelope and the largest one is printed with its size.
//
// Run with: node --test animator/mcp/tests/standalone-motion-report.mjs

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, describe, test } from "node:test";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createStandalone } from "../standalone.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const fixtures = join(repoRoot, "reference/motion-quality");

const FLAWED = await readFile(join(fixtures, "flawed/animator.ron"), "utf8");
const STYLIZED = await readFile(join(fixtures, "stylized/animator.ron"), "utf8");

/** Thresholds the flawed fixture records for its collapse clip. */
const COLLAPSE_THRESHOLDS = {
  joint_break_units: 1.0,
  speed_units_per_s: 300.0,
  ground_y_units: 0.0,
  ground_nodes: ["tip"],
};

/** The stylized fixture records this stricter profile for its accent clip. */
const POLISH_THRESHOLDS = {
  loop_gap_units: 0.5,
  loop_velocity_units_per_s: 0.5,
  speed_units_per_s: 100.0,
  rotation_rad_per_s: 3.0,
  jerk_units_per_s3: 500.0,
};

/** Report checks in the runtime order the aggregation emits. */
const CHECK_ORDER = [
  "support",
  "loop",
  "joint_limits",
  "smoothness",
  "collisions",
  "mesh_distortion",
  "balance",
  "arcs",
  "ground_penetration",
];

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
const failureOf = (result) => {
  assert.equal(result.isError, true, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
const bytesOf = (result) => Buffer.byteLength(result.content[0].text, "utf8");
const stateOf = (report, check) =>
  report.checks.find((row) => row.check === check).availability.state;
const findingsOf = (report, check) =>
  report.findings.filter((finding) => finding.check === check);

let largest = { bytes: 0, label: "" };
const measure = (label, result) => {
  const bytes = bytesOf(result);
  if (bytes > largest.bytes) largest = { bytes, label };
  return bytes;
};

describe("standalone aggregated motion report", () => {
  let tools;

  const open = (content) => tools.call("animator_open", { content });
  const analyze = (args) => tools.call("animator_analyze", args);
  const snapshot = async () =>
    envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" }));

  before(async () => {
    tools = await createStandalone();
  });

  after(async () => {
    await tools.close();
    // The measurement is part of the check output: bounded output means a
    // measured byte count, not an assumption.
    console.log(
      `largest report reply: ${largest.bytes} bytes (${largest.label})`,
    );
  });

  test("reports the flawed collapse clip with frames and units", async () => {
    const opened = envelopeOf(await open(FLAWED));
    assert.equal(opened.revision, 0);
    const before = await snapshot();

    const result = await analyze({
      clip: "limb_collapse",
      pose: null,
      skin: "bench",
      sample_count: 65,
      thresholds: COLLAPSE_THRESHOLDS,
      mode: "report",
      report: { frame_rate: 24, arc_corner_ratio: 1 },
    });
    const body = envelopeOf(result);
    const bytes = measure("flawed limb_collapse", result);
    assert.ok(bytes > 0 && bytes < 8192, `report reply is ${bytes} bytes`);

    const report = body.report;
    assert.equal(body.revision, 0);
    assert.equal(report.clip, "limb_collapse");
    assert.equal(report.looping, false);
    assert.equal(report.frame_rate, 24);
    assert.deepEqual(
      report.checks.map((row) => row.check),
      CHECK_ORDER,
    );
    assert.equal(stateOf(report, "joint_limits"), "measured");
    assert.equal(stateOf(report, "smoothness"), "measured");
    assert.equal(stateOf(report, "ground_penetration"), "measured");
    assert.equal(stateOf(report, "loop"), "not_applicable");
    assert.equal(stateOf(report, "support"), "not_configured");
    // No opt-in source was asked for, so those checks stay explicitly absent.
    assert.equal(stateOf(report, "collisions"), "not_configured");
    assert.equal(stateOf(report, "balance"), "not_configured");
    assert.equal(stateOf(report, "mesh_distortion"), "not_configured");

    const ground = findingsOf(report, "ground_penetration")[0];
    assert.equal(ground.kind, "ground_penetration");
    assert.equal(ground.severity, "error");
    assert.equal(ground.node, "tip");
    assert.equal(ground.units, "rig_units");
    assert.equal(ground.threshold, 0);
    assert.equal(ground.uncertainty_s, report.sample_dt_s);
    assert.equal(ground.frame, Math.round(ground.time_s * 24));
    assert.equal(ground.intentional, null);
    assert.ok(report.affected_frames.includes(ground.frame));
    const speed = report.findings.find((finding) => finding.kind === "speed_spike");
    assert.ok(speed, "the collapse clip keeps its measured speed spike");
    assert.equal(speed.units, "rig_units_per_second");

    // Repeats are byte identical and the read keeps revision and history.
    const repeat = await analyze({
      clip: "limb_collapse",
      pose: null,
      skin: "bench",
      sample_count: 65,
      thresholds: COLLAPSE_THRESHOLDS,
      mode: "report",
      report: { frame_rate: 24, arc_corner_ratio: 1 },
    });
    assert.equal(repeat.content[0].text, result.content[0].text);
    assert.deepEqual(await snapshot(), before);
    assert.equal(body.revision, 0);
  });

  test("keeps accepted stylization as annotated evidence", async () => {
    envelopeOf(await open(STYLIZED));
    const before = await snapshot();
    const clean = envelopeOf(
      await analyze({
        clip: "idle_breath",
        pose: null,
        skin: "bench",
        sample_count: 65,
        thresholds: COLLAPSE_THRESHOLDS,
        mode: "report",
      }),
    );
    assert.equal(clean.report.findings.length, 0);
    assert.equal(stateOf(clean.report, "smoothness"), "measured");
    assert.equal(clean.report.intentional_finding_count, 0);

    const strict = {
      clip: "stylized_snap",
      pose: null,
      skin: "bench",
      sample_count: 65,
      thresholds: POLISH_THRESHOLDS,
      mode: "report",
    };
    const plain = envelopeOf(await analyze(strict));
    assert.ok(plain.report.findings.length > 0);
    assert.equal(plain.report.intentional_finding_count, 0);

    const accepted = envelopeOf(
      await analyze({
        ...strict,
        report: {
          exceptions: [
            {
              check: "smoothness",
              from_s: 0,
              to_s: 2,
              reason: "authored snap accent",
              stylization: true,
            },
          ],
        },
      }),
    );
    const report = accepted.report;
    // The exception annotates; it never deletes the measurement.
    assert.equal(report.findings.length, plain.report.findings.length);
    assert.ok(report.intentional_finding_count > 0);
    const annotated = report.findings.filter(
      (finding) => finding.intentional !== null,
    );
    assert.ok(annotated.length > 0);
    for (const finding of annotated) {
      assert.equal(finding.check, "smoothness");
      assert.equal(finding.intentional.reason, "authored snap accent");
      assert.equal(finding.intentional.stylization, true);
    }
    assert.deepEqual(await snapshot(), before);
  });

  test("marks a missing floor and missing evidence explicitly", async () => {
    envelopeOf(await open(FLAWED));
    const before = await snapshot();

    // No thresholds at all: every opt-in motion check is not configured.
    const bare = envelopeOf(
      await analyze({
        clip: "limb_collapse",
        pose: null,
        skin: "bench",
        sample_count: 65,
        mode: "report",
      }),
    );
    assert.equal(bare.report.findings.length, 0);
    assert.equal(stateOf(bare.report, "support"), "not_configured");
    assert.equal(stateOf(bare.report, "smoothness"), "not_configured");
    assert.equal(stateOf(bare.report, "ground_penetration"), "not_configured");
    const groundRow = bare.report.checks.find(
      (row) => row.check === "ground_penetration",
    );
    assert.match(groundRow.availability.reason, /floor and ground nodes/);

    // Opting into collision and balance evidence without a mesh or support
    // point reports that absence instead of a measured clean result.
    const asked = envelopeOf(
      await analyze({
        clip: "limb_collapse",
        pose: null,
        skin: "bench",
        sample_count: 65,
        mode: "report",
        report: { collisions: true, balance: true, mesh: true },
      }),
    );
    assert.equal(stateOf(asked.report, "collisions"), "unavailable");
    assert.equal(stateOf(asked.report, "balance"), "unavailable");
    assert.equal(stateOf(asked.report, "mesh_distortion"), "measured");
    for (const check of ["collisions", "balance"]) {
      const row = asked.report.checks.find((entry) => entry.check === check);
      assert.equal(row.finding_count, 0);
      assert.ok(row.availability.reason.length > 0);
      assert.equal(findingsOf(asked.report, check).length, 0);
    }
    assert.deepEqual(await snapshot(), before);
  });

  test("refuses closed members and invalid report values without writing", async () => {
    envelopeOf(await open(FLAWED));
    const before = await snapshot();

    const reports = [];
    for (const [label, args, code] of [
      [
        "mesh target",
        { clip: "limb_collapse", skin: "bench", sample_count: 65, mode: "report", target: "mesh" },
        "invalid_argument",
      ],
      [
        "report outside report mode",
        { clip: "limb_collapse", skin: "bench", sample_count: 65, report: { mesh: true } },
        "invalid_argument",
      ],
      [
        "unknown report member",
        {
          clip: "limb_collapse",
          skin: "bench",
          sample_count: 65,
          mode: "report",
          report: { invented: true },
        },
        "parse_error",
      ],
      [
        "non-object report",
        { clip: "limb_collapse", skin: "bench", sample_count: 65, mode: "report", report: 3 },
        "parse_error",
      ],
      [
        "zero frame rate",
        {
          clip: "limb_collapse",
          skin: "bench",
          sample_count: 65,
          mode: "report",
          report: { frame_rate: 0 },
        },
        "report_error",
      ],
      [
        "arc ratio above one",
        {
          clip: "limb_collapse",
          skin: "bench",
          sample_count: 65,
          mode: "report",
          report: { arc_corner_ratio: 1.5 },
        },
        "report_error",
      ],
      [
        "inverted exception",
        {
          clip: "limb_collapse",
          skin: "bench",
          sample_count: 65,
          mode: "report",
          report: {
            exceptions: [{ check: "loop", from_s: 1, to_s: 0, reason: "x" }],
          },
        },
        "report_error",
      ],
      [
        "stale revision",
        {
          clip: "limb_collapse",
          skin: "bench",
          sample_count: 65,
          mode: "report",
          base_revision: 4,
        },
        "stale_revision",
      ],
    ]) {
      const failure = failureOf(await analyze(args));
      assert.equal(failure.ok, false, label);
      assert.equal(failure.revision, 0, label);
      assert.equal(failure.error.code, code, `${label}: ${failure.error.message}`);
      assert.ok(failure.error.message.length > 0, label);
      reports.push(`${label}: ${failure.error.code}/${failure.error.kind ?? "-"}`);
    }
    assert.equal(reports.length, 8);
    assert.deepEqual(await snapshot(), before);
  });
});
