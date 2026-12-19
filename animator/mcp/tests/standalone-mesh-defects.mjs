// Focused regression checks for mesh workflow output shapes: a bend, a twist,
// an extreme pose, a seam gap, a clipped part, a detached part, inverted
// triangles and unstable weights, each with a healthy control in the same
// pose.
//
// Every number comes from the committed WebAssembly package: `animator_sample`
// supplies the posed skeleton and attachment affines, `animator_inspect`
// supplies the document meshes, and `animator_analyze` supplies the existing
// triangle and self-intersection diagnostics. `mesh-defect-measure.mjs` only
// composes those with the bind math the schema documents, so a check measures
// the product's own evaluation instead of a second skinning implementation.
//
// Run with: node --test animator/mcp/tests/standalone-mesh-defects.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";

import { createStandalone } from "../standalone.mjs";
import {
  bindPose,
  islandSeparation,
  islands,
  maxEdgeStretch,
  maxSeamGap,
  maxWeightGradient,
  MESH_DEFECT_IDS,
  meshes,
  pose,
  seamPairs,
  signedArea,
  skinned,
  triangles,
  weightSums,
} from "./mesh-defect-measure.mjs";

const FIXTURE = new URL("./fixtures/mesh-defects/defect_mesh.ron", import.meta.url);
const RON = readFileSync(FIXTURE, "utf8");
const SKIN = MESH_DEFECT_IDS.skin;

const envelope = (result) => JSON.parse(result.content[0].text);

/// The clip that isolates each case; one bone moves, every other case rests.
const BEND = "bend_moderate";
const TWIST = "twist_roll";
const EXTREME = "extreme_pose";
const GAP = "gap_open";
const DETACH = "detach_open";
const CLIPPING = "clip_overlap";
const UNSTABLE = "unstable_weights";

/// Open one store over the committed package and resolve the fixture once.
async function openFixture() {
  const tools = await createStandalone();
  const opened = envelope(await tools.call("animator_open", { content: RON }));
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const document = await meshes(tools.call.bind(tools));
  const bind = await bindPose(tools.call.bind(tools), document.body);
  const of = (id) => {
    const mesh = document.meshes.get(id);
    assert.ok(mesh !== undefined, `fixture lost attachment ${id}`);
    return mesh;
  };
  const posed = async (clip, time_s) => pose(tools.call.bind(tools), { clip, time_s });
  const points = async (clip, time_s, id) => skinned(of(id), await posed(clip, time_s), bind);
  const restPoints = (id) => skinned(of(id), bind, bind);
  return { tools, document, bind, of, posed, points, restPoints };
}

/// The `animator_analyze` mesh summary for one clip on the uniform grid.
async function meshSummary(fixture, clip, sample_count = 3) {
  const result = await fixture.tools.call("animator_analyze", {
    clip,
    skin: SKIN,
    sample_count,
    target: "mesh",
  });
  const reply = envelope(result);
  assert.equal(result.isError, false, JSON.stringify(reply));
  return reply.summary;
}

/// The full bounded mesh report for one clip.
async function meshReport(fixture, clip, sample_count = 3) {
  const result = await fixture.tools.call("animator_analyze", {
    clip,
    skin: SKIN,
    sample_count,
    target: "mesh",
    mode: "full",
  });
  const reply = envelope(result);
  assert.equal(result.isError, false, JSON.stringify(reply));
  return reply.report;
}

/// The aggregated report, reusing the existing mesh and collision checks.
async function aggregate(fixture, clip, sample_count = 3) {
  const result = await fixture.tools.call("animator_analyze", {
    clip,
    skin: SKIN,
    sample_count,
    mode: "report",
    report: { mesh: true, collisions: true },
  });
  const reply = envelope(result);
  assert.equal(result.isError, false, JSON.stringify(reply));
  return reply.report;
}

/// Collision findings from the aggregated report, with their stable references.
function collisionFindings(report) {
  return report.findings.filter((finding) => finding.check === "collisions");
}

describe("mesh defect fixture", () => {
  let fixture;
  before(async () => {
    fixture = await openFixture();
  });
  after(async () => {
    await fixture.tools.close();
  });

  test("pins every stable id the checks address", () => {
    assert.equal(fixture.document.body.document.name, "mesh_defects");
    const nodes = fixture.document.body.document.skeleton.nodes.map((node) => node.id);
    assert.deepEqual(nodes, MESH_DEFECT_IDS.nodes);
    const slots = fixture.document.body.document.skins[0].slots.map((group) => group.slot);
    assert.deepEqual(slots, MESH_DEFECT_IDS.slots);
    assert.deepEqual(
      [...fixture.document.meshes.keys()],
      MESH_DEFECT_IDS.attachments,
    );
    const clips = fixture.document.body.document.clips.map((clip) => clip.id);
    assert.deepEqual(clips, MESH_DEFECT_IDS.clips);
    assert.equal(fixture.document.body.document.default_skin, SKIN);
  });

  test("every weighted vertex sums to one and every rest triangle winds counter-clockwise", () => {
    for (const id of MESH_DEFECT_IDS.attachments) {
      const mesh = fixture.of(id);
      for (const [index, total] of weightSums(mesh).entries()) {
        const weighted = (mesh.bone_influences ?? []).length > 0;
        assert.ok(
          Math.abs(total - (weighted ? 1 : 0)) <= 1e-12,
          `${id} vertex ${index} sums to ${total}`,
        );
      }
      for (const row of mesh.bone_influences ?? []) {
        assert.equal(row.weights.length, mesh.vertices.length, `${id} ${row.bone} row length`);
        for (const weight of row.weights) {
          assert.ok(weight >= 0 && weight <= 1, `${id} ${row.bone} weight in range`);
        }
      }
      for (const [index, triangle] of triangles(mesh, fixture.restPoints(id)).entries()) {
        assert.ok(signedArea(triangle) > 0, `${id} rest triangle ${index} is clockwise`);
      }
    }
  });

  test("the bind pose is every mesh's rest geometry", async () => {
    const summary = await meshSummary(fixture, "rest_control");
    assert.equal(summary.collapsed_evaluations, 0);
    assert.equal(summary.inverted_evaluations, 0);
    assert.equal(summary.min_area_ratio, 1);
    assert.equal(summary.issue_count, 0);
    for (const id of MESH_DEFECT_IDS.attachments) {
      const rest = fixture.restPoints(id);
      const sampled = await fixture.points("rest_control", 0.5, id);
      for (const [index, point] of sampled.entries()) {
        assert.ok(Math.abs(point.x - rest[index].x) <= 1e-12, `${id} vertex ${index} x at rest`);
        assert.ok(Math.abs(point.y - rest[index].y) <= 1e-12, `${id} vertex ${index} y at rest`);
      }
    }
  });

  test("a bend keeps every body triangle convex and reports no defect", async () => {
    const summary = await meshSummary(fixture, BEND);
    assert.equal(summary.inverted_evaluations, 0, "a weighted bend must not fold a triangle");
    assert.equal(summary.collapsed_evaluations, 0);
    assert.equal(summary.issue_count, 0);
    const body = fixture.of("body_mesh");
    const minima = [];
    for (const time of [0, 0.5, 1]) {
      const areas = triangles(body, await fixture.points(BEND, time, "body_mesh")).map(signedArea);
      assert.ok(Math.min(...areas) > 0, `body triangle inverted at ${time}`);
      minima.push(Math.min(...areas));
    }
    assert.ok(minima[2] < minima[1] && minima[1] < minima[0], `area pinches with the bend: ${minima}`);
    assert.ok(minima[2] > 0.04 && minima[2] < 0.06, `the bent seam pinches to ${minima[2]}`);
    const rest = fixture.restPoints("body_mesh");
    const posed = await fixture.points(BEND, 1, "body_mesh");
    const stretch = maxEdgeStretch(body, rest, posed);
    assert.ok(stretch.ratio <= 1.001, `a weighted bend must not stretch, got ${stretch.ratio}`);
    assert.equal(collisionFindings(await aggregate(fixture, BEND)).length, 0);
  });

  test("a twist is rigid: exact area, exact stretch and an analytic rotation", async () => {
    const summary = await meshSummary(fixture, TWIST);
    assert.equal(summary.inverted_evaluations, 0);
    assert.equal(summary.collapsed_evaluations, 0);
    assert.equal(summary.min_area_ratio, 1, "a rigid twist preserves every area exactly");
    const sleeve = fixture.of("sleeve_mesh");
    const rest = fixture.restPoints("sleeve_mesh");
    const restAreas = triangles(sleeve, rest).map(signedArea);
    const angle = 0.35;
    for (const time of [0.5, 1]) {
      const posed = await fixture.points(TWIST, time, "sleeve_mesh");
      const areas = triangles(sleeve, posed).map(signedArea);
      for (const [index, area] of areas.entries()) {
        assert.ok(Math.abs(area - restAreas[index]) <= 1e-12, `sleeve triangle ${index} area`);
      }
      for (const [index, point] of posed.entries()) {
        const theta = angle * time;
        const expected = {
          x: rest[index].x * Math.cos(theta) - rest[index].y * Math.sin(theta),
          y: rest[index].x * Math.sin(theta) + rest[index].y * Math.cos(theta),
        };
        assert.ok(Math.abs(point.x - expected.x) <= 1e-12, `sleeve vertex ${index} x`);
        assert.ok(Math.abs(point.y - expected.y) <= 1e-12, `sleeve vertex ${index} y`);
      }
    }
    assert.equal(collisionFindings(await aggregate(fixture, TWIST)).length, 0);
  });

  test("an extreme pose collapses the scaled part and folds the bent seam", async () => {
    const summary = await meshSummary(fixture, EXTREME);
    assert.ok(summary.collapsed_evaluations >= 2, JSON.stringify(summary));
    assert.ok(summary.inverted_evaluations >= 7, JSON.stringify(summary));
    assert.ok(summary.orientation_undefined_samples >= 1, "a zero scale leaves winding undefined");
    const report = await meshReport(fixture, EXTREME);
    const tip = report.issues.filter((issue) => issue.slot === "tip");
    assert.deepEqual(
      tip.map((issue) => [issue.kind, issue.attachment, issue.triangle]),
      [
        ["collapsed", "tip_mesh", 0],
        ["collapsed", "tip_mesh", 1],
      ],
    );
    for (const area of triangles(fixture.of("tip_mesh"), await fixture.points(EXTREME, 1, "tip_mesh")).map(signedArea)) {
      assert.equal(area, 0, "a zero y scale flattens the tip triangles onto a line");
    }
    const body = await fixture.points(EXTREME, 1, "body_mesh");
    const worst = Math.min(...triangles(fixture.of("body_mesh"), body).map(signedArea));
    assert.ok(worst <= -0.35, `an extreme bend must fold the seam, got ${worst}`);
  });

  test("a seam gap opens on the moving island and stays sealed on the control", async () => {
    const gap = fixture.of("gap_mesh");
    const seal = fixture.of("seal_mesh");
    const gapRest = fixture.restPoints("gap_mesh");
    const sealRest = fixture.restPoints("seal_mesh");
    assert.deepEqual(seamPairs(gap, gapRest), [[1, 4], [2, 7]], "the seam is two coincident pairs");
    assert.deepEqual(seamPairs(seal, sealRest), [[1, 4], [2, 7]]);

    for (const [time, expected] of [[0, 0], [0.5, 0.7885], [1, 1.5647]]) {
      const gapGap = maxSeamGap(seamPairs(gap, gapRest), await fixture.points(GAP, time, "gap_mesh"));
      const sealGap = maxSeamGap(seamPairs(seal, sealRest), await fixture.points(GAP, time, "seal_mesh"));
      if (time === 0) {
        assert.equal(gapGap, 0, "a rest seam is exactly closed");
      } else {
        assert.ok(Math.abs(gapGap - expected) <= 1e-3, `gap ${time}: ${gapGap} != ${expected}`);
      }
      assert.equal(sealGap, 0, `the paired control keeps its seam closed at ${time}`);
    }
    const summary = await meshSummary(fixture, GAP);
    assert.equal(summary.inverted_evaluations, 0, "a seam gap is not a triangle defect");
    assert.equal(summary.collapsed_evaluations, 0);
    assert.equal(collisionFindings(await aggregate(fixture, GAP)).length, 0);
  });

  test("a detached island separates from its partner while the control holds", async () => {
    const detach = fixture.of("detach_mesh");
    const seal = fixture.of("seal_mesh");
    const groups = islands(detach);
    assert.equal(groups.length, 2, "the detached part is its own island");
    assert.deepEqual(seamPairs(detach, fixture.restPoints("detach_mesh")), [], "the parts do not touch");
    const restSeparation = islandSeparation(fixture.restPoints("detach_mesh"), groups[0], groups[1]);
    assert.equal(restSeparation, 2, "islands are two rig units apart at rest");
    assert.ok(
      Math.abs(islandSeparation(await fixture.points(DETACH, 0, "detach_mesh"), groups[0], groups[1]) - 2) <= 1e-12,
    );
    const posed = await fixture.points(DETACH, 1, "detach_mesh");
    const separation = islandSeparation(posed, groups[0], groups[1]);
    assert.ok(Math.abs(separation - 5.0259) <= 1e-3, `island separation ${separation}`);

    const sealGroups = islands(seal);
    for (const time of [0, 0.5, 1]) {
      const held = islandSeparation(await fixture.points(DETACH, time, "seal_mesh"), sealGroups[0], sealGroups[1]);
      assert.equal(held, 1, `the paired control keeps its islands together at ${time}`);
    }
    const summary = await meshSummary(fixture, DETACH);
    assert.equal(summary.issue_count, 0, "island separation is invisible to triangle diagnostics");
  });

  test("a swinging part clips the body and the control poses do not", async () => {
    const clipped = collisionFindings(await aggregate(fixture, CLIPPING));
    assert.equal(clipped.length, 10, JSON.stringify(clipped.map((finding) => [finding.slot, finding.triangle])));
    assert.deepEqual(
      [...new Set(clipped.map((finding) => finding.slot))],
      ["body"],
      "the moving sleeve overlaps body triangles, so the body triangles are reported",
    );
    assert.deepEqual(
      [...new Set(clipped.map((finding) => finding.triangle))].sort((a, b) => a - b),
      [8, 9, 10, 11, 14, 15],
    );
    const largest = Math.max(...clipped.map((finding) => finding.value));
    assert.ok(Math.abs(largest - 0.2362) <= 1e-3, `largest overlap ${largest}`);
    for (const clip of ["rest_control", BEND, TWIST, GAP, DETACH]) {
      assert.equal(collisionFindings(await aggregate(fixture, clip)).length, 0, clip);
    }
    const summary = await meshSummary(fixture, CLIPPING);
    assert.equal(summary.inverted_evaluations, 0, "clipping is not a triangle defect");
    assert.equal(summary.collapsed_evaluations, 0);
  });

  test("a deformation fold is one inverted triangle at a bounded index and time", async () => {
    const report = await meshReport(fixture, "fold_inverted");
    assert.equal(report.inverted_evaluations, 1);
    assert.equal(report.collapsed_evaluations, 0);
    assert.deepEqual(
      report.issues.map((issue) => [issue.kind, issue.slot, issue.attachment, issue.triangle, issue.time_s]),
      [["inverted", "fold", "fold_quad", 0, 1]],
    );
    assert.ok(report.issues[0].signed_area_units2 < 0);
  });

  test("unstable weights tear the surface where the smooth control stretches", async () => {
    const body = fixture.of("body_mesh");
    const hard = fixture.of("hard_mesh");
    assert.equal(maxWeightGradient(body).delta, 1, "the smooth ramp changes by half a weight per column");
    assert.equal(maxWeightGradient(hard).delta, 2, "the hard split changes by a full weight in one edge");
    assert.deepEqual(maxWeightGradient(hard).edge, [1, 2], "the tear sits on the split edge");

    const bodyStretch = maxEdgeStretch(
      body,
      fixture.restPoints("body_mesh"),
      await fixture.points(BEND, 1, "body_mesh"),
    );
    const hardStretch = maxEdgeStretch(
      hard,
      fixture.restPoints("hard_mesh"),
      await fixture.points(UNSTABLE, 1, "hard_mesh"),
    );
    assert.ok(bodyStretch.ratio <= 1.001, `the smooth control stretches ${bodyStretch.ratio}`);
    assert.ok(Math.abs(hardStretch.ratio - 3.9588) <= 1e-3, `the split tears to ${hardStretch.ratio}`);
    assert.deepEqual(hardStretch.edge, [1, 2]);

    const report = await meshReport(fixture, UNSTABLE);
    assert.equal(report.inverted_evaluations, 3);
    assert.deepEqual(
      [...new Set(report.issues.map((issue) => `${issue.kind}:${issue.attachment}:${issue.triangle}`))].sort(),
      ["inverted:hard_mesh:11", "inverted:hard_mesh:3"],
    );
  });
});

describe("mesh defect workflow output", () => {
  let tools;
  let call;
  before(async () => {
    tools = await createStandalone();
    call = tools.call.bind(tools);
    const opened = envelope(await call("animator_open", { content: RON }));
    assert.equal(opened.ok, true, JSON.stringify(opened));
  });
  after(async () => {
    await tools.close();
  });

  const hardMesh = async () => (await meshes(call)).meshes.get("hard_mesh");

  const apply = async (args) => {
    const reply = envelope(
      await call("animator_mesh", { base_revision: tools.revision(), slot: "hard", attachment: "hard_mesh", ...args }),
    );
    assert.equal(reply.ok, true, JSON.stringify(reply));
    return reply;
  };

  test("normalize repairs the sums but cannot smooth a hard weight split", async () => {
    const normalized = await apply({ operation: "normalize" });
    assert.equal(normalized.changed, true);
    assert.equal(normalized.revision, 1);
    assert.equal(normalized.vertex_count, 15);
    assert.equal(normalized.triangle_count, 16);
    assert.deepEqual(normalized.bones, ["root", "split"]);
    const mesh = await hardMesh();
    assert.deepEqual(weightSums(mesh).map((sum) => Number(sum.toFixed(12))), Array(15).fill(1));
    assert.equal(maxWeightGradient(mesh).delta, 2, "normalizing keeps the authored split");
  });

  test("a smooth correction lowers the weight gradient and keeps the sums", async () => {
    const smoothed = await apply({ operation: "correct", mode: "smooth", iterations: 2, strength: 0.5 });
    assert.equal(smoothed.changed, true);
    assert.equal(smoothed.revision, 2);
    const mesh = await hardMesh();
    const gradient = maxWeightGradient(mesh).delta;
    assert.ok(
      Math.abs(gradient - 1.0138888888888888) <= 1e-12,
      `the smoothed gradient is ${gradient}`,
    );
    assert.ok(gradient < 2, "a smooth correction lowers the hard split");
    for (const sum of weightSums(mesh)) {
      assert.ok(Math.abs(sum - 1) <= 1e-12, `vertex sums to ${sum}`);
    }
    assert.deepEqual(
      mesh.bone_influences.map((row) => row.bone),
      ["root", "split"],
      "the workflow keeps the stable bone ids",
    );
  });
});
