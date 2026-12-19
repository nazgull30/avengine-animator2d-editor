// Real stdio checks for pose defect diagnostics over the shipped MCP surface.
//
// `animator_analyze` with `target: "pose"` forwards the shared
// `avengine_animator_runtime::diagnose_pose_defects` request to the committed
// WebAssembly package, so every number here is the product's own evaluation.
// The fixture keeps one defect case per clip next to a healthy control in the
// same pose, and the page mode reuses `report.findings` without re-ranking it.
//
// Coverage:
//
//   1. a rest pose is healthy, reports complete zero counts and writes nothing;
//   2. the gap findings keep stable ids, their sample time and the seam
//      vertices, and one issues page bounds them without inventing ids;
//   3. a detached island and a clipped triangle pair carry their indices,
//      overlap area and evidence region;
//   4. inverted triangles come from the fold and the extreme pose, not from the
//      collapsed tip;
//   5. an unstable weight edge carries its vertices, gradient and stretch, and
//      the smooth sibling mesh in the same pose stays quiet;
//   6. explicit thresholds relax a detector and the finding list stays bounded
//      while the per-kind counts stay complete;
//   7. unknown clips, invalid thresholds, mesh-only members and stale
//      revisions are refused with no revision change;
//   8. persistent locks protect a correction, and two undos return the original
//      baseline report;
//   9. the reported times plan the existing native contact sheet for the bend,
//      twist and extreme clips instead of a second sheet format;
//  10. one sample evaluates exactly one pose at t=0 without a padded duplicate,
//      while a two-sample non-looping clip still covers both endpoints;
//  11. one locked or stale write is refused, a single key edit resolves one
//      clip's defects without touching its sibling, and one undo is exact;
//  12. a defect keyed at t=0 is reported by a single sample for every check and
//      for a looping clip, so the healthy t=0 fixture poses are not the proof;
//  13. the 64-finding bound shortens only the list: counts stay complete and a
//      dropped finding is still visible in its kind count.
//
// Run with: node --test animator/mcp/tests/standalone-pose-diagnostics.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, test } from "node:test";

import { parseStoryboardArgs } from "../storyboard.mjs";
import { openMcpServer } from "./stdio-client.mjs";

const FIXTURE = new URL("./fixtures/mesh-defects/defect_mesh.ron", import.meta.url);
const RON = readFileSync(FIXTURE, "utf8");
const SKIN = "default";
const POSE_THRESHOLDS = [
  "max_gap_units",
  "max_detachment_growth_units",
  "min_overlap_area_units2",
  "max_stretch_ratio",
  "max_weight_gradient",
];

const kindOf = (finding) => finding.kind;

function ids(findings) {
  return [...new Set(findings.map((finding) => finding.id))].sort();
}

function ofKind(findings, kind) {
  return findings.filter((finding) => kindOf(finding) === kind);
}

describe("standalone pose defect diagnostics", () => {
  let server;

  before(async () => {
    server = await openMcpServer();
  });

  after(async () => {
    await server.close();
  });

  beforeEach(async () => {
    const opened = await server.call("animator_open", { content: RON });
    assert.equal(opened.ok, true, JSON.stringify(opened));
  });

  const analyze = async (args) => {
    const body = await server.call("animator_analyze", {
      skin: SKIN,
      sample_count: 3,
      target: "pose",
      ...args,
    });
    assert.equal(body.ok, true, JSON.stringify(body));
    return body;
  };

  const full = async (clip, args = {}) => {
    const body = await analyze({ clip, mode: "full", ...args });
    return body.report;
  };

  /// Call one tool that must be refused and return its error envelope.
  async function refusal(name, args) {
    const reply = await server.callRaw(name, args);
    assert.equal(reply.isError, true, "the request must be refused");
    return JSON.parse((reply.content ?? []).map((part) => part.text ?? "").join("\n"));
  }

  test("a rest pose is healthy and a read keeps the revision", async () => {
    const body = await analyze({ clip: "rest_control" });
    assert.equal(body.revision, 0);
    assert.equal(body.summary.healthy, true);
    assert.equal(body.summary.finding_count, 0);
    assert.equal(body.summary.samples_evaluated, 3);
    assert.equal(body.summary.sample_dt_s, 0.5);
    assert.equal(body.summary.clipping, true);
    for (const kind of ["gap", "detached_part", "clipping", "inverted_triangle", "unstable_weights"]) {
      assert.equal(body.summary[`${kind}_count`], 0, `${kind} count`);
    }

    const report = await full("rest_control");
    assert.equal(report.healthy, true);
    assert.deepEqual(report.findings, []);
    assert.equal(report.truncated, false);

    const inspected = await server.call("animator_inspect", { mode: "snapshot" });
    assert.equal(inspected.revision, 0, "diagnostics do not commit a revision");
  });

  test("gap findings keep stable ids, a sample time and their seam vertices", async () => {
    const report = await full("gap_open");
    const gaps = ofKind(report.findings, "gap");
    assert.deepEqual(ids(gaps), ["gap:gap:gap_mesh:1-4", "gap:gap:gap_mesh:2-7"]);
    assert.equal(gaps[0].time_s, 0.5);
    assert.equal(gaps[0].rest_distance_units, 0);
    assert.ok(Math.abs(gaps[0].posed_distance_units - 0.7885) < 0.01);
    assert.equal(gaps[0].threshold_units, 0.5);
    assert.ok(
      !report.findings.some(
        (finding) => finding.kind === "gap" && finding.time_s === 0 && finding.slot === "gap",
      ),
      "the seam is closed at time zero",
    );

    const page = await analyze({ clip: "gap_open", mode: "issues", limit: 1 });
    assert.equal(page.limit, 1);
    assert.equal(page.returned, 1);
    assert.equal(page.truncated, true);
    assert.equal(page.detail_base, "report.findings");
    assert.deepEqual(page.thresholds.provided, []);
    assert.deepEqual(page.thresholds.missing, POSE_THRESHOLDS);
    assert.equal(page.finding_metrics.available, true);
    const [first] = page.findings;
    assert.equal(first.detail, "report.findings[0]");
    assert.equal(first.id, "gap:gap:gap_mesh:1-4");
    assert.equal(first.kind, "gap");
    assert.equal(first.time_s, 0.5);
    assert.equal(first.slot, "gap");
    assert.equal(first.attachment, "gap_mesh");
    assert.deepEqual(first.vertices, [1, 4]);
    assert.equal(first.unit, "rig_units");
    assert.equal(first.threshold, 0.5);
  });

  test("a detached island and a clipped pair carry their indices and evidence", async () => {
    const detached = await full("detach_open");
    const islands = ofKind(detached.findings, "detached_part");
    assert.deepEqual(ids(islands), ["detached:detach:detach_mesh:0-1"]);
    const last = islands[islands.length - 1];
    assert.equal(last.time_s, 1);
    assert.equal(last.rest_separation_units, 2);
    assert.ok(Math.abs(last.posed_separation_units - 5.0259) < 0.01);
    assert.ok(last.growth_units > 3);

    const clipped = await full("clip_overlap");
    const clipping = ofKind(clipped.findings, "clipping");
    assert.ok(clipping.length > 0);
    let largest = 0;
    for (const finding of clipping) {
      assert.ok(finding.overlap_area_units2 >= finding.threshold_units2);
      assert.ok(Array.isArray(finding.region));
      assert.ok(finding.first.triangle !== undefined);
      assert.ok(finding.second.triangle !== undefined);
      largest = Math.max(largest, finding.overlap_area_units2);
    }
    assert.ok(Math.abs(largest - 0.2362) < 0.01, `largest overlap ${largest}`);

    const page = await analyze({ clip: "clip_overlap", mode: "issues", limit: 4 });
    const entry = page.findings.find((finding) => finding.kind === "clipping");
    assert.ok(entry !== undefined);
    assert.equal(entry.unit, "rig_units2");
    assert.ok(Array.isArray(entry.triangles));
    assert.ok(Array.isArray(entry.region));
  });

  test("inverted triangles come from the fold and the extreme pose, not the tip", async () => {
    const folded = await full("fold_inverted");
    const inverted = ofKind(folded.findings, "inverted_triangle");
    assert.deepEqual(ids(inverted), ["inverted:fold:fold_quad:0"]);
    assert.equal(inverted[0].time_s, 1);
    assert.ok(inverted[0].signed_area_units2 < 0);

    const extreme = await full("extreme_pose");
    const extremeInverted = ofKind(extreme.findings, "inverted_triangle");
    assert.ok(extremeInverted.some((finding) => finding.slot === "body"));
    assert.ok(!extremeInverted.some((finding) => finding.slot === "tip"));

    const page = await analyze({ clip: "extreme_pose", mode: "issues", limit: 64 });
    assert.equal(page.findings_truncated, true);
    assert.ok(page.finding_count <= 64, "the runtime caps the finding list at 64");
    assert.ok(page.truncated);
    const entry = page.findings.find((finding) => finding.kind === "inverted_triangle");
    assert.ok(entry !== undefined);
    assert.equal(entry.unit, "rig_units2");
    assert.equal(entry.threshold, null);
  });

  test("an unstable weight edge is located and the smooth sibling stays quiet", async () => {
    const report = await full("unstable_weights");
    const unstable = ofKind(report.findings, "unstable_weights");
    assert.ok(ids(unstable).includes("weights:hard:hard_mesh:1-2"));
    const edge = [...unstable].reverse().find((finding) => finding.id === "weights:hard:hard_mesh:1-2");
    const firstEdge = unstable.find((finding) => finding.id === "weights:hard:hard_mesh:1-2");
    assert.equal(edge.time_s, 1);
    assert.equal(edge.first_vertex, 1);
    assert.equal(edge.second_vertex, 2);
    assert.equal(edge.weight_gradient, 2);
    assert.ok(Math.abs(edge.stretch_ratio - 3.9588) < 0.001);
    assert.equal(edge.max_weight_gradient, 1.5);
    assert.equal(edge.max_stretch_ratio, 2);
    assert.ok(
      !unstable.some((finding) => finding.slot === "body"),
      "the smooth body mesh under the same pose is healthy",
    );

    const page = await analyze({ clip: "unstable_weights", mode: "issues", limit: 8 });
    const entry = page.findings.find((finding) => finding.id === "weights:hard:hard_mesh:1-2");
    assert.ok(entry !== undefined);
    assert.equal(entry.kind, "unstable_weights");
    assert.equal(entry.attachment, "hard_mesh");
    assert.deepEqual(entry.vertices, [1, 2]);
    assert.equal(entry.weight_gradient, 2);
    assert.equal(entry.unit, "fraction");
    assert.equal(entry.value, firstEdge.stretch_ratio);
  });

  test("explicit thresholds relax a detector while counts stay complete", async () => {
    const relaxed = await analyze({
      clip: "gap_open",
      thresholds: { max_gap_units: 2 },
    });
    assert.equal(relaxed.summary.gap_count, 0, "no seam is two units long in this clip");
    assert.equal(relaxed.summary.healthy, false, "detached islands still make the clip unhealthy");

    const dense = await full("clip_overlap", {
      sample_count: 64,
      thresholds: { min_overlap_area_units2: 0 },
    });
    assert.ok(dense.findings.length <= 64);
    assert.ok(dense.counts.clipping > dense.findings.length);
    assert.ok(dense.counts.clipping > 64);
    assert.equal(dense.truncated, true);
    assert.ok(dense.findings.every((finding) => finding.kind === "clipping"));

    const page = await analyze({
      clip: "clip_overlap",
      mode: "issues",
      sample_count: 64,
      limit: 4,
      thresholds: { min_overlap_area_units2: 0 },
    });
    assert.deepEqual(page.thresholds.provided, ["min_overlap_area_units2"]);
    assert.equal(page.returned, 4);
    assert.equal(page.truncated, true);
    assert.equal(page.findings_truncated, true);
  });

  test("invalid requests are refused and write nothing", async () => {
    const unknownClip = await refusal("animator_analyze", {
      clip: "missing",
      skin: SKIN,
      sample_count: 3,
      target: "pose",
    });
    assert.equal(unknownClip.ok, false);
    assert.equal(unknownClip.error.code, "pose_error");
    assert.equal(unknownClip.error.kind, "unknown_clip");

    const badThreshold = await refusal("animator_analyze", {
      clip: "rest_control",
      skin: SKIN,
      sample_count: 3,
      target: "pose",
      thresholds: { max_gap_units: -1 },
    });
    assert.equal(badThreshold.ok, false);
    assert.equal(badThreshold.error.kind, "invalid_threshold");

    const unknownThreshold = await refusal("animator_analyze", {
      clip: "rest_control",
      skin: SKIN,
      sample_count: 3,
      target: "pose",
      thresholds: { max_gap: 1 },
    });
    assert.equal(unknownThreshold.ok, false);
    assert.equal(unknownThreshold.error.code, "parse_error");
    assert.match(unknownThreshold.error.message, /max_gap/);

    const meshOnly = await refusal("animator_analyze", {
      clip: "rest_control",
      skin: SKIN,
      sample_count: 3,
      target: "pose",
      contact_windows: [],
    });
    assert.equal(meshOnly.ok, false);
    assert.equal(meshOnly.error.code, "invalid_argument");
    assert.match(meshOnly.error.message, /target "motion"/);

    const stale = await refusal("animator_analyze", {
      clip: "rest_control",
      skin: SKIN,
      sample_count: 3,
      target: "pose",
      base_revision: 7,
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "stale_revision");
    assert.equal(stale.error.expected, 7);
    assert.equal(stale.error.actual, 0);

    const inspected = await server.call("animator_inspect", { mode: "snapshot" });
    assert.equal(inspected.revision, 0);
  });

  test("locks protect a correction and two undos restore the baseline report", async () => {
    const baseline = await full("unstable_weights");
    const baselineIds = ids(baseline.findings);

    const locked = await server.call("animator_mesh", {
      operation: "locks",
      base_revision: 0,
      slot: "hard",
      attachment: "hard_mesh",
      locks: [{ bone: "split", vertices: [1, 2] }],
    });
    assert.equal(locked.ok, true, JSON.stringify(locked));
    assert.equal(locked.locked_cells, 2);

    const corrected = await server.call("animator_mesh", {
      operation: "correct",
      mode: "smooth",
      base_revision: locked.revision,
      slot: "hard",
      attachment: "hard_mesh",
      vertices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
      iterations: 2,
      strength: 0.5,
    });
    assert.equal(corrected.ok, true, JSON.stringify(corrected));
    assert.equal(corrected.changed, true);

    const afterCorrection = await full("unstable_weights");
    assert.ok(
      afterCorrection.findings.some((finding) => finding.id === "weights:hard:hard_mesh:1-2"),
      "the locked weight cells keep the hard split",
    );

    const firstUndo = await server.call("animator_undo", { base_revision: corrected.revision });
    assert.equal(firstUndo.ok, true);
    const secondUndo = await server.call("animator_undo", { base_revision: firstUndo.revision });
    assert.equal(secondUndo.ok, true);

    const restored = await full("unstable_weights");
    assert.deepEqual(ids(restored.findings), baselineIds);
    assert.deepEqual(restored.counts, baseline.counts);
    assert.deepEqual(
      restored.findings.map((finding) => [finding.id, finding.time_s]),
      baseline.findings.map((finding) => [finding.id, finding.time_s]),
    );
  });

  test("finding times plan the existing contact sheet for bends, twists and extremes", async () => {
    // The three review cases reuse `animator_storyboard`'s explicit-time plan,
    // so a reviewer can request one native contact sheet per clip from the same
    // times the diagnostics named instead of a second sheet format.
    const cases = ["bend_moderate", "twist_roll", "extreme_pose"];
    for (const clip of cases) {
      const report = await full(clip);
      const times = [...new Set(report.findings.map((finding) => finding.time_s))].slice(0, 12);
      const planned = parseStoryboardArgs({
        project: "mesh-defects",
        clip,
        times_s: times.length > 0 ? times : [0],
        layout: { columns: 1, cell_width: 128 },
      });
      assert.equal(planned.ok, true, JSON.stringify(planned));
      assert.equal(planned.request.clip, clip);
      assert.equal(planned.request.mode, "times");
    }
  });

  test("one sample evaluates one pose without padding", async () => {
    // The runtime accepts 1..=512 samples for pose diagnostics; one sample
    // must evaluate exactly t=0, not a duplicated or interpolated pose, and
    // must report a zero step so a caller cannot mistake it for a grid.
    const single = await analyze({ clip: "gap_open", sample_count: 1 });
    assert.equal(single.summary.samples_evaluated, 1);
    assert.equal(single.summary.sample_count, 1);
    assert.equal(single.summary.sample_dt_s, 0);
    assert.equal(single.summary.healthy, true, "t=0 is the closed seam");
    assert.equal(single.summary.finding_count, 0);

    const extremeOne = await analyze({ clip: "extreme_pose", sample_count: 1 });
    assert.equal(extremeOne.summary.healthy, true, "the extreme pose is not at t=0");
    const extremeGrid = await analyze({ clip: "extreme_pose", sample_count: 3 });
    assert.equal(extremeGrid.summary.healthy, false);
    assert.ok(extremeGrid.summary.clipping_count > 0);

    // A two-sample non-looping clip covers both endpoints, never a padded
    // midpoint, and matches the endpoint slice of the three-sample grid.
    const endpoints = await full("fold_inverted", { sample_count: 2 });
    assert.equal(endpoints.samples_evaluated, 2);
    assert.equal(endpoints.sample_dt_s, 1);
    assert.deepEqual(
      [...new Set(endpoints.findings.map((finding) => finding.time_s))],
      [1],
    );
    const grid = await full("fold_inverted", { sample_count: 3 });
    assert.deepEqual(
      endpoints.findings.map((finding) => [finding.id, finding.time_s]),
      grid.findings
        .filter((finding) => finding.time_s === 1)
        .map((finding) => [finding.id, finding.time_s]),
    );
  });

  test("a defect keyed at t=0 is reported by a single sample", async () => {
    // The fixture keeps its defects after t=0, so the healthy t=0 clips above
    // cannot prove the t=0 sample runs the checks. Move each defect value to
    // the t=0 key and ask for exactly one sample.
    const variants = [
      {
        clip: "gap_open",
        from: "[(time_s: 0.0, value: 0.0), (time_s: 1.0, value: 0.5)]",
        to: "[(time_s: 0.0, value: 0.5), (time_s: 1.0, value: 0.5)]",
        kinds: ["gap", "detached_part"],
      },
      {
        clip: "clip_overlap",
        from: "[(time_s: 0.0, value: 0.0), (time_s: 1.0, value: 1.6)]",
        to: "[(time_s: 0.0, value: 1.6), (time_s: 1.0, value: 1.6)]",
        kinds: ["clipping"],
      },
      {
        clip: "unstable_weights",
        from:
          'node: "split",\n                rotation: [(time_s: 0.0, value: 0.0), (time_s: 1.0, value: 0.6)]',
        to:
          'node: "split",\n                rotation: [(time_s: 0.0, value: 0.6), (time_s: 1.0, value: 0.6)]',
        kinds: ["unstable_weights"],
      },
      {
        clip: "fold_inverted",
        from: "(time_s: 0.0, offsets: []),",
        to: "(time_s: 0.0, offsets: [(vertex: 2, offset: (x: 0.0, y: -2.0))]),",
        kinds: ["inverted_triangle"],
      },
    ];
    for (const variant of variants) {
      const opened = await server.call("animator_open", {
        content: RON.replace(variant.from, variant.to),
      });
      assert.equal(opened.ok, true, JSON.stringify(opened));
      const report = await full(variant.clip, { sample_count: 1 });
      assert.equal(report.healthy, false, `${variant.clip} owns a t=0 defect`);
      assert.deepEqual(
        [...new Set(report.findings.map((finding) => finding.time_s))],
        [0],
        `${variant.clip} reports the t=0 sample time`
      );
      for (const kind of variant.kinds) {
        assert.ok(report.counts[kind] > 0, `${variant.clip} counts ${kind} at t=0`);
        assert.ok(
          report.findings.some((finding) => finding.kind === kind && finding.time_s === 0),
          `${variant.clip} lists ${kind} at t=0`
        );
      }
    }

    // A looping clip keeps t=0 in its grid and wraps instead of sampling the
    // duration end, so its defect still appears at the first sample.
    const looping = RON.replace(
      'id: "gap_open",\n            name: "gap_open",\n            duration_s: 1.0,\n            looping: false,',
      'id: "gap_open",\n            name: "gap_open",\n            duration_s: 1.0,\n            looping: true,'
    ).replace(
      "[(time_s: 0.0, value: 0.0), (time_s: 1.0, value: 0.5)]",
      "[(time_s: 0.0, value: 0.5), (time_s: 1.0, value: 0.5)]"
    );
    const opened = await server.call("animator_open", { content: looping });
    assert.equal(opened.ok, true, JSON.stringify(opened));
    const single = await full("gap_open", { sample_count: 1 });
    assert.equal(single.looping, true);
    assert.equal(single.healthy, false);
    assert.deepEqual([...new Set(single.findings.map((finding) => finding.time_s))], [0]);
    const pair = await full("gap_open", { sample_count: 2 });
    assert.deepEqual(
      [...new Set(pair.findings.map((finding) => finding.time_s))].sort((left, right) => left - right),
      [0, 0.5],
      "a looping grid wraps instead of sampling the duration end"
    );
  });

  test("the 64-finding bound keeps counts and only shortens the list", async () => {
    // Truncation is a list bound, not lost evidence: the dropped findings stay
    // in their kind counts, so a caller reads `truncated` and the counts.
    const report = await full("extreme_pose", { sample_count: 3 });
    assert.equal(report.truncated, true);
    assert.equal(report.findings.length, 64);
    assert.equal(report.counts.clipping, 60);
    assert.equal(report.counts.inverted_triangle, 7);
    const listed = { clipping: 0, inverted_triangle: 0 };
    for (const finding of report.findings) listed[finding.kind] += 1;
    assert.deepEqual(listed, { clipping: 60, inverted_triangle: 4 });
    assert.deepEqual(
      [...new Set(report.findings.map((finding) => finding.time_s))].sort((left, right) => left - right),
      [0.5, 1]
    );

    const page = await analyze({ clip: "extreme_pose", sample_count: 3, mode: "issues", limit: 64 });
    assert.equal(page.finding_count, 64);
    assert.equal(page.findings.length, 64);
    assert.equal(page.findings_truncated, true);
    assert.equal(page.truncated, true);
  });

  test("a locked or stale write is refused and one selective edit resolves one clip", async () => {
    const baseline = await full("gap_open");
    const baselineIds = ids(baseline.findings);
    const sibling = await full("clip_overlap");
    const siblingIds = ids(sibling.findings);
    assert.ok(baselineIds.length > 0, "the gap clip owns detected defects");

    const locked = await server.call("animator_apply", {
      base_revision: 0,
      command: {
        type: "set_locked_keys",
        keys: [{ clip: "gap_open", node: "gap_bone", channel: "rotation", time_s: 1 }],
      },
    });
    assert.equal(locked.ok, true, JSON.stringify(locked));
    assert.equal(locked.revision, 1);

    const edit = {
      type: "set_keyframe",
      clip: "gap_open",
      node: "gap_bone",
      channel: "rotation",
      time_s: 1,
      value: 0.1,
    };
    const lockedWrite = await refusal("animator_apply", { base_revision: 1, command: edit });
    assert.equal(lockedWrite.error.code, "invalid_argument");
    assert.match(lockedWrite.error.message, /is locked; unlock it with set_locked_keys/);
    assert.equal(lockedWrite.revision, 1);
    assert.deepEqual(ids((await full("gap_open")).findings), baselineIds);

    const staleWrite = await refusal("animator_apply", { base_revision: 0, command: edit });
    assert.equal(staleWrite.error.code, "stale_revision");
    assert.equal(staleWrite.error.expected, 0);
    assert.equal(staleWrite.error.actual, 1);
    assert.deepEqual(ids((await full("gap_open")).findings), baselineIds);

    const unlocked = await server.call("animator_apply", {
      base_revision: 1,
      command: { type: "set_locked_keys", keys: [] },
    });
    assert.equal(unlocked.ok, true, JSON.stringify(unlocked));
    assert.equal(unlocked.revision, 2);
    const beforeEdit = await server.call("animator_inspect", { mode: "snapshot" });

    const applied = await server.call("animator_apply", { base_revision: 2, command: edit });
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.revision, 3);

    const resolved = await full("gap_open");
    assert.equal(resolved.healthy, true, "the selective edit closes the seam");
    assert.deepEqual(resolved.findings, []);
    assert.deepEqual(resolved.counts, {
      gap: 0,
      detached_part: 0,
      clipping: 0,
      inverted_triangle: 0,
      unstable_weights: 0,
    });

    const siblingAfter = await full("clip_overlap");
    assert.deepEqual(ids(siblingAfter.findings), siblingIds, "the sibling clip is untouched");
    assert.deepEqual(siblingAfter.counts, sibling.counts);
    assert.deepEqual(
      siblingAfter.findings.map((finding) => [finding.id, finding.time_s]),
      sibling.findings.map((finding) => [finding.id, finding.time_s]),
    );

    const undone = await server.call("animator_undo", { base_revision: 3 });
    assert.equal(undone.ok, true);
    assert.equal(undone.revision, 4);
    const restoredDocument = await server.call("animator_inspect", { mode: "snapshot" });
    assert.deepEqual(restoredDocument.document, beforeEdit.document, "one undo restores the document exactly");

    const restored = await full("gap_open");
    assert.deepEqual(ids(restored.findings), baselineIds);
    assert.deepEqual(restored.counts, baseline.counts);
    assert.deepEqual(
      restored.findings.map((finding) => [finding.id, finding.time_s]),
      baseline.findings.map((finding) => [finding.id, finding.time_s]),
    );
    assert.equal(restored.samples_evaluated, baseline.samples_evaluated);
    assert.equal(restored.sample_dt_s, baseline.sample_dt_s);
  });


});
