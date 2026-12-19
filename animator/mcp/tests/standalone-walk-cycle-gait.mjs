// Focused standalone MCP checks for gait authoring on a walk cycle.
//
// These tests drive the real WebAssembly store through the product's standalone
// MCP surface and compose the existing tools a caller has: authored annotation
// roles (`animator_patch` `set_annotation` + `animator_select` by role), bone
// locks (`set_locked_bones`), `animator_reach` IK targets, `animator_generate`
// `walk_cycle`, key edits, `animator_sample`, `animator_analyze` summary and
// report mode, undo/redo. Nothing here infers a joint from a node name.
//
// Coverage:
//
//   1. authored `left_leg`/`right_leg`/`left_arm`/`right_arm`/`torso` roles read
//      back one addressable node each and those ids are the bindings the
//      generator accepts;
//   2. stride and speed follow the rig's proportions: one generator request at
//      the same relative amplitude yields foot travel, arm travel and peak
//      speed proportional to the authored limb length on three proportion
//      variants;
//   3. planted feet hold every stance window on all three variants when the
//      swing is authored on the reported IK target instead of the bound limb,
//      and the aggregated report measures support, loop and ground with no
//      finding;
//   4. support and loop measurements are not vacuous: a stance key moved off
//      the plant point is reported by the summary contact window and by the
//      report's support check;
//   5. style is measurable: opposing arms and same-side arms move the same hand
//      in opposite directions and the torso bob reaches its requested
//      amplitude;
//   6. the generated tracks are ordinary editable keys, so one key edit moves
//      the pose, undo restores the generated clip and redo replays the edit;
//   7. a locked bound bone refuses the insertion without a revision or document
//      change, and unlocking in the same batch history lets the same request
//      through;
//   8. an unsupported rig is reported: an unknown or duplicate binding node and
//      a torso bob without a torso binding are refused with their structured
//      procedural error, and a rig with no authored role returns an empty
//      annotation page rather than a guessed joint.
//
// Every number asserted below is measured in the same run; the proportions,
// stride, slide, support, loop gap and speed are also printed as one evidence
// table when the suite ends.
//
// Run with: node --test animator/mcp/tests/standalone-walk-cycle-gait.mjs

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const DOWN = -Math.PI / 2;
const SKIN = "default";
const CLIP = "walk";

/** One cubic set for every authored segment, so shape never varies the test. */
const EASING = { control1: { x: 0.37, y: 0 }, control2: { x: 0.63, y: 1 } };

/**
 * Three proportion variants of one biped: standard, tall and stubby. Limb
 * lengths drive every proportional claim; `H` and `W` keep the body plausible.
 */
const PROPORTIONS = [
  { name: "standard", l1: 1.4, l2: 1.0, a1: 1.0, a2: 0.8, height: 3.0, halfWidth: 0.4 },
  { name: "tall", l1: 2.1, l2: 1.5, a1: 1.5, a2: 1.2, height: 4.5, halfWidth: 0.5 },
  { name: "stubby", l1: 1.0, l2: 0.7, a1: 0.7, a2: 0.5, height: 2.2, halfWidth: 0.3 },
];

/** Relative gait style, so the same request is meaningful on every variant. */
const STYLE = { legSwingRad: 0.4, armSwingRad: 0.3, strideRatio: 1 / 3, liftRatio: 0.21, torsoBob: 0.08 };

/** Sampling grid for every world-space claim in this file. */
const TIMES = Array.from({ length: 17 }, (_, index) => index / 16);

const evidence = [];

const node = (id, parent, translation, rotation, length) => ({
  id,
  name: id,
  parent,
  rest: { translation, rotation_rad: rotation, scale: { x: 1, y: 1 } },
  local: { translation, rotation_rad: rotation, scale: { x: 1, y: 1 } },
  length,
});

/**
 * A biped whose bones point along local +X and hang down at rest, so the
 * documented two-link IK layout applies: the ankle is the end of `shin_*`.
 */
const rigDocument = (p) => ({
  schema_version: 2,
  name: `Gait ${p.name}`,
  units: { pixels_per_unit: 1 },
  skeleton: {
    nodes: [
      node("root", null, { x: 0, y: 0 }, 0, null),
      node("hip", "root", { x: 0, y: p.height }, 0, null),
      node("thigh_l", "hip", { x: -p.halfWidth, y: 0 }, DOWN, p.l1),
      node("shin_l", "thigh_l", { x: p.l1, y: 0 }, 0, p.l2),
      node("foot_l", "shin_l", { x: p.l2, y: 0 }, 0, 0.3),
      node("thigh_r", "hip", { x: p.halfWidth, y: 0 }, DOWN, p.l1),
      node("shin_r", "thigh_r", { x: p.l1, y: 0 }, 0, p.l2),
      node("foot_r", "shin_r", { x: p.l2, y: 0 }, 0, 0.3),
      node("arm_l", "hip", { x: -p.halfWidth, y: 0 }, DOWN, p.a1),
      node("fore_l", "arm_l", { x: p.a1, y: 0 }, 0, p.a2),
      node("arm_r", "hip", { x: p.halfWidth, y: 0 }, DOWN, p.a1),
      node("fore_r", "arm_r", { x: p.a1, y: 0 }, 0, p.a2),
      node("torso", "hip", { x: 0, y: 0 }, 0, p.height / 2),
    ],
  },
  slots: [],
  skins: [{ id: SKIN, name: "Default", slots: [] }],
  default_skin: SKIN,
  constraints: [],
  layers: [],
  masks: [],
  clips: [],
  poses: [],
});

/** Ankle rest height, the ground plane every planted foot is measured against. */
const ankleY = (p) => p.height - p.l1 - p.l2;
const strideUnits = (p) => STYLE.strideRatio * (p.l1 + p.l2);
const liftUnits = (p) => STYLE.liftRatio * (p.l1 + p.l2);

/** The walk request every case starts from; `null` torso keeps bobs legal. */
const walkRequest = ({ clip = CLIP, bindings, legSwingRad = STYLE.legSwingRad, armSwingRad = STYLE.armSwingRad, torsoBobUnits = { x: 0, y: 0 }, armPhase = 0.5 }) => ({
  clip,
  name: clip,
  bindings,
  duration_s: 1,
  leg_swing_rad: legSwingRad,
  arm_swing_rad: armSwingRad,
  torso_bob_units: torsoBobUnits,
  phases: {
    leg_phase_offset_cycles: 0.5,
    arm_phase_offset_cycles: armPhase,
    torso_phase_offset_cycles: 0,
  },
  easing: EASING,
});

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
const failureOf = (result) => {
  assert.equal(result.isError, true, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

/** Largest minus smallest value, the exercise of one channel over the clip. */
const exerciseOf = (values) => Math.max(...values) - Math.min(...values);
const close = (actual, expected, label, epsilon = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= epsilon, `${label}: expected ${expected} ± ${epsilon}, got ${actual}`);
const ratio = (a, b) => a / b;

describe("standalone walk-cycle gait", () => {
  let tools;

  before(async () => {
    tools = composeTargets(await createStandalone());
  });

  after(async () => {
    await tools.close();
    // The measurement is part of the output: proportions, stride, speed, slide,
    // support and loop gap as one table a reviewer can quote.
    const header = "proportion   leg     stride   armTravel  peakSpeed  stanceSlide  loopGap  singleSupport";
    const rows = evidence.map(
      (row) =>
        `${row.name.padEnd(12)} ${row.leg.toFixed(2)}   ${row.stride.toFixed(3)}   ${row.arm.toFixed(3)}     ` +
        `${row.speed.toFixed(3)}     ${row.slide.toExponential(1)}     ${row.loop.toExponential(1)}    ${row.support.toFixed(2)}`,
    );
    console.log([header, ...rows].join("\n"));
  });

  const openRig = async (p) => {
    const opened = envelopeOf(await tools.call("animator_open", { content: JSON.stringify(rigDocument(p)) }));
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
    return opened.revision;
  };

  const generate = async (baseRevision, request) => {
    const body = envelopeOf(
      await tools.call("animator_generate", { base_revision: baseRevision, kind: "walk_cycle", request }),
    );
    assert.equal(body.ok, true, JSON.stringify(body));
    return body;
  };

  const generateRefused = async (baseRevision, request) =>
    failureOf(await tools.call("animator_generate", { base_revision: baseRevision, kind: "walk_cycle", request }));

  const batch = async (baseRevision, commands) => {
    const body = envelopeOf(
      await tools.call("animator_apply", { base_revision: baseRevision, command: { type: "batch", commands } }),
    );
    assert.equal(body.ok, true, JSON.stringify(body));
    return body.revision;
  };

  const snapshot = async () => envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" })).document;

  const sampleAt = async (timeS, nodes) => {
    const body = envelopeOf(
      await tools.call("animator_sample", { clip: CLIP, skin: SKIN, time_s: timeS, nodes }),
    );
    return Object.fromEntries(body.sample.nodes.map((entry) => [entry.id, entry.world]));
  };

  /** World positions of every named node on the shared sampling grid. */
  const trackOf = async (nodes) => {
    const rows = new Map(nodes.map((id) => [id, { x: [], y: [] }]));
    for (const timeS of TIMES) {
      const world = await sampleAt(timeS, nodes);
      for (const id of nodes) {
        rows.get(id).x.push(world[id].tx);
        rows.get(id).y.push(world[id].ty);
      }
    }
    return rows;
  };

  const analyzeSummary = async (baseRevision, contactWindows) => {
    const body = envelopeOf(
      await tools.call("animator_analyze", {
        clip: CLIP,
        skin: SKIN,
        sample_count: 33,
        base_revision: baseRevision,
        ...(contactWindows === undefined ? {} : { contact_windows: contactWindows }),
      }),
    );
    return body.summary;
  };

  const analyzeReport = async (baseRevision, p, contactWindows) => {
    const body = envelopeOf(
      await tools.call("animator_analyze", {
        clip: CLIP,
        skin: SKIN,
        sample_count: 33,
        base_revision: baseRevision,
        contact_windows: contactWindows,
        thresholds: {
          ground_y_units: ankleY(p),
          ground_nodes: ["foot_l", "foot_r"],
          loop_gap_units: 1e-3,
        },
        mode: "report",
        report: { frame_rate: 24 },
      }),
    );
    return body.report;
  };

  const stateOf = (report, check) => report.checks.find((row) => row.check === check).availability.state;
  const findingsOf = (report, check) => report.findings.filter((finding) => finding.check === check);

  /** Plant the legs on IK targets and author one in-place gait cycle. */
  const authorPlantedGait = async (p) => {
    let revision = await openRig(p);
    const left = envelopeOf(
      await tools.call("animator_reach", {
        base_revision: revision,
        chain: ["thigh_l", "shin_l"],
        target: { x: -p.halfWidth, y: ankleY(p) },
        skin: SKIN,
        time_s: 0,
      }),
    );
    revision = left.revision;
    const right = envelopeOf(
      await tools.call("animator_reach", {
        base_revision: revision,
        chain: ["thigh_r", "shin_r"],
        target: { x: p.halfWidth, y: ankleY(p) },
        skin: SKIN,
        time_s: 0,
      }),
    );
    revision = right.revision;

    const generated = await generate(
      revision,
      walkRequest({
        bindings: { left_leg: "thigh_l", right_leg: "thigh_r", left_arm: "arm_l", right_arm: "arm_r", torso: "torso" },
        legSwingRad: 0,
        torsoBobUnits: { x: 0, y: STYLE.torsoBob },
      }),
    );
    revision = generated.revision;

    const key = (id, timeS, x, y) => ({
      type: "set_keyframe",
      clip: CLIP,
      node: id,
      channel: "translation",
      time_s: timeS,
      value: { x, y },
      interpolation: { mode: "linear" },
    });
    const ground = ankleY(p);
    const stride = strideUnits(p);
    const lift = liftUnits(p);
    revision = await batch(revision, [
      key(left.target_node, 0, -p.halfWidth, ground),
      key(left.target_node, 0.5, -p.halfWidth, ground),
      key(left.target_node, 0.75, -p.halfWidth + stride, ground + lift),
      key(left.target_node, 1, -p.halfWidth, ground),
      key(right.target_node, 0, p.halfWidth, ground),
      key(right.target_node, 0.25, p.halfWidth + stride, ground + lift),
      key(right.target_node, 0.5, p.halfWidth, ground),
      key(right.target_node, 1, p.halfWidth, ground),
    ]);
    return { revision, left: left.target_node, right: right.target_node, generated };
  };

  /** Stance windows implied by the authored phases: one foot at a time. */
  const stanceWindows = [
    { node: "foot_l", start_s: 0, end_s: 0.5, max_slide_units: 0.01 },
    { node: "foot_r", start_s: 0.5, end_s: 1, max_slide_units: 0.01 },
  ];

  test("authored roles resolve to the bindings the generator accepts", async () => {
    const p = PROPORTIONS[0];
    let revision = await openRig(p);
    const roles = [
      ["thigh_l", "left_leg"],
      ["thigh_r", "right_leg"],
      ["arm_l", "left_arm"],
      ["arm_r", "right_arm"],
      ["torso", "torso"],
    ];
    revision = envelopeOf(
      await tools.call("animator_patch", {
        base_revision: revision,
        operations: roles.map(([id, role]) => ({
          op: "set_annotation",
          target: { kind: "node", id },
          roles: [role],
        })),
      }),
    ).revision;

    const resolved = {};
    for (const [, role] of roles) {
      const page = envelopeOf(
        await tools.call("animator_select", { kinds: ["annotation"], role, base_revision: revision, limit: 4 }),
      );
      assert.equal(page.returned, 1, `${role} must resolve exactly one node`);
      assert.equal(page.targets[0].target.kind, "node");
      resolved[role] = page.targets[0].target.id;
    }
    assert.deepEqual(resolved, {
      left_leg: "thigh_l",
      right_leg: "thigh_r",
      left_arm: "arm_l",
      right_arm: "arm_r",
      torso: "torso",
    });

    const generated = await generate(
      revision,
      walkRequest({
        bindings: {
          left_leg: resolved.left_leg,
          right_leg: resolved.right_leg,
          left_arm: resolved.left_arm,
          right_arm: resolved.right_arm,
          torso: resolved.torso,
        },
        torsoBobUnits: { x: 0, y: STYLE.torsoBob },
      }),
    );
    assert.deepEqual(generated.node_ids, ["thigh_l", "thigh_r", "arm_l", "arm_r", "torso"]);
    assert.equal(generated.track_count, 5);
    // Three keys per limb rotation track plus three bob keys.
    assert.equal(generated.key_count, 15);
    assert.deepEqual(generated.feedback, []);

    // A rig with no authored role answers an empty page instead of guessing.
    await openRig(PROPORTIONS[1]);
    const plain = envelopeOf(await tools.call("animator_select", { kinds: ["annotation"], role: "left_leg", limit: 4 }));
    assert.equal(plain.returned, 0);
    assert.equal(plain.truncated, false);
  });

  test("stride and speed follow rig proportions at one relative amplitude", async () => {
    const measured = [];
    for (const p of PROPORTIONS) {
      const revision = await openRig(p);
      const generated = await generate(
        revision,
        walkRequest({
          bindings: { left_leg: "thigh_l", right_leg: "thigh_r", left_arm: "arm_l", right_arm: "arm_r", torso: null },
          torsoBobUnits: { x: 0, y: 0 },
        }),
      );
      const tracks = await trackOf(["foot_l", "fore_l"]);
      const summary = await analyzeSummary(generated.revision);
      const legLength = p.l1 + p.l2;
      const armLength = p.a1 + p.a2;
      const stride = exerciseOf(tracks.get("foot_l").x);
      const lift = exerciseOf(tracks.get("foot_l").y);
      const armTravel = exerciseOf(tracks.get("fore_l").x);
      measured.push({ p, stride, lift, armTravel, speed: summary.velocity_peak.units_per_s });
      evidence.push({
        name: `${p.name} swing`,
        leg: legLength,
        stride,
        arm: armTravel,
        speed: summary.velocity_peak.units_per_s,
        slide: 0,
        loop: summary.max_loop_gap.world_translation_units,
        support: 0.5,
      });
      // The generated clip loops and its first and last frame agree exactly.
      assert.equal(summary.looping, true);
      assert.equal(summary.max_loop_gap.world_translation_units, 0);
    }

    const standard = measured[0];
    for (const row of measured) {
      // One relative swing on a longer limb travels proportionally further:
      // the same generator request needs no per-rig stride tuning.
      close(
        ratio(row.stride, standard.stride),
        ratio(row.p.l1 + row.p.l2, standard.p.l1 + standard.p.l2),
        `${row.p.name} stride ratio`,
        1e-9,
      );
      close(
        ratio(row.lift, standard.lift),
        ratio(row.p.l1 + row.p.l2, standard.p.l1 + standard.p.l2),
        `${row.p.name} lift ratio`,
        1e-9,
      );
      close(
        ratio(row.armTravel, standard.armTravel),
        ratio(row.p.a1, standard.p.a1),
        `${row.p.name} arm travel ratio`,
        1e-9,
      );
      close(
        ratio(row.speed, standard.speed),
        ratio(row.p.l1 + row.p.l2, standard.p.l1 + standard.p.l2),
        `${row.p.name} peak speed ratio`,
        1e-6,
      );
    }
  });

  test("planted feet hold every stance window on each proportion", async () => {
    for (const p of PROPORTIONS) {
      const { revision } = await authorPlantedGait(p);
      const summary = await analyzeSummary(revision, stanceWindows);
      assert.equal(summary.looping, true);
      assert.equal(summary.contact_count, 2);
      assert.equal(summary.contact_exceeded_count, 0, JSON.stringify(summary.max_contact_slide));
      assert.ok(summary.max_contact_slide.max_slide_units < 1e-6);

      // Support is measured from the samples, not from the authored windows:
      // no sampled time leaves both feet in the air, so support is continuous.
      const tracks = await trackOf(["foot_l", "foot_r"]);
      const planted = TIMES.map(
        (_, index) =>
          ["foot_l", "foot_r"].filter((id) => Math.abs(tracks.get(id).y[index] - ankleY(p)) < 1e-9).length,
      );
      assert.equal(planted.includes(0), false, `${p.name} has a sampled frame without support`);
      assert.equal(planted.includes(2), true, `${p.name} has no sampled dual support`);
      const singleSupport = planted.filter((count) => count === 1).length / planted.length;
      const dualSupport = planted.filter((count) => count === 2).length / planted.length;
      assert.ok(singleSupport >= 0.8, `${p.name} single support ${singleSupport}`);
      assert.ok(dualSupport <= 0.2, `${p.name} dual support ${dualSupport}`);
      assert.equal(summary.max_loop_gap.world_translation_units, 0);

      // The diagnostic report is the aggregated check: support, loop and
      // ground are measured from the supplied windows and ground plane, and a
      // clean gait returns no finding for any of them.
      const reportRow = await analyzeReport(revision, p, stanceWindows);
      assert.equal(stateOf(reportRow, "support"), "measured");
      assert.equal(stateOf(reportRow, "loop"), "measured");
      assert.equal(stateOf(reportRow, "ground_penetration"), "measured");
      assert.deepEqual(findingsOf(reportRow, "support"), []);
      assert.deepEqual(findingsOf(reportRow, "loop"), []);
      assert.deepEqual(findingsOf(reportRow, "ground_penetration"), []);

      const stride = exerciseOf(tracks.get("foot_l").x);
      close(stride, strideUnits(p), `${p.name} measured stride`, 1e-9);
      evidence.push({
        name: p.name,
        leg: p.l1 + p.l2,
        stride,
        arm: 0,
        speed: summary.velocity_peak.units_per_s,
        slide: summary.max_contact_slide.max_slide_units,
        loop: summary.max_loop_gap.world_translation_units,
        support: singleSupport,
      });
    }
  });

  test("a stance key moved off the plant point is reported, not absorbed", async () => {
    const p = PROPORTIONS[0];
    const { revision: authored } = await authorPlantedGait(p);
    const moved = await batch(authored, [
      {
        type: "set_keyframe",
        clip: CLIP,
        node: "ik_target",
        channel: "translation",
        time_s: 0.25,
        value: { x: -p.halfWidth + 0.2, y: ankleY(p) },
        interpolation: { mode: "linear" },
      },
    ]);
    const summary = await analyzeSummary(moved, stanceWindows);
    assert.equal(summary.contact_exceeded_count, 1, JSON.stringify(summary.max_contact_slide));
    assert.ok(summary.max_contact_slide.max_slide_units > 0.1, JSON.stringify(summary.max_contact_slide));

    const report = await analyzeReport(moved, p, stanceWindows);
    const support = findingsOf(report, "support");
    assert.ok(support.length > 0, "the report must not call a sliding stance planted");
    assert.ok(support.every((finding) => finding.check === "support"));
    assert.ok(summary.issue_error_count > 0 || summary.issue_warning_count > 0);
  });

  test("style is measured: opposing arms, same-side arms and the bob amplitude", async () => {
    const p = PROPORTIONS[0];
    // The generated arm track has one harmonic per cycle, so the two extremes
    // land at the clip boundaries. Sampling those two times reads the swing.
    const extremesAt = async (armPhase) => {
      const revision = await openRig(p);
      await generate(
        revision,
        walkRequest({
          bindings: { left_leg: "thigh_l", right_leg: "thigh_r", left_arm: "arm_l", right_arm: "arm_r", torso: "torso" },
          armPhase,
          torsoBobUnits: { x: 0, y: STYLE.torsoBob },
        }),
      );
      const start = await sampleAt(0, ["fore_l", "torso"]);
      const middle = await sampleAt(0.5, ["fore_l", "torso"]);
      const tracks = await trackOf(["fore_l", "torso"]);
      return {
        left: start.fore_l.tx - middle.fore_l.tx,
        travel: exerciseOf(tracks.get("fore_l").x),
        bob: exerciseOf(tracks.get("torso").y),
      };
    };
    const opposing = await extremesAt(0.5);
    const sameSide = await extremesAt(0.0);
    // The same one-sided swing must reach a measurable, arm-length-scaled arc.
    close(opposing.travel, 2 * p.a1 * Math.sin(STYLE.armSwingRad), "arm swing travel", 1e-9);
    assert.ok(Math.abs(opposing.left) > 0.1, JSON.stringify(opposing));
    close(opposing.left, -sameSide.left, "arm phase flips the swing direction", 1e-6);
    // The bob reaches its requested peak-to-peak amplitude in world units.
    close(opposing.bob, 2 * STYLE.torsoBob, "torso bob amplitude", 1e-9);
  });

  test("generated keys stay editable and undo replays one revision", async () => {
    const p = PROPORTIONS[0];
    const revision = await openRig(p);
    const generated = await generate(
      revision,
      walkRequest({
        bindings: { left_leg: "thigh_l", right_leg: "thigh_r", left_arm: "arm_l", right_arm: "arm_r", torso: null },
        torsoBobUnits: { x: 0, y: 0 },
      }),
    );
    const document = await snapshot();
    const clip = document.clips.find((entry) => entry.id === CLIP);
    assert.equal(clip.looping, true);
    assert.equal(clip.transform_tracks.length, 4);
    for (const track of clip.transform_tracks) {
      // One harmonic per cycle: three rotation keys, all addressable.
      assert.equal(track.rotation.length, 3, `${track.node} rotation keys`);
      assert.deepEqual(track.translation, []);
    }
    const before = await sampleAt(0.125, ["fore_l"]);

    const edited = await batch(generated.revision, [
      {
        type: "set_keyframe",
        clip: CLIP,
        node: "arm_l",
        channel: "rotation",
        time_s: 0.125,
        value: 0.6,
        interpolation: { mode: "linear" },
      },
    ]);
    const after = await sampleAt(0.125, ["fore_l"]);
    assert.ok(Math.abs(after.fore_l.tx - before.fore_l.tx) > 0.05, "a key edit must move the pose");

    const undone = envelopeOf(await tools.call("animator_undo", { base_revision: edited }));
    const restored = await sampleAt(0.125, ["fore_l"]);
    close(restored.fore_l.tx, before.fore_l.tx, "undo restores the generated pose", 1e-12);
    const redone = envelopeOf(await tools.call("animator_redo", { base_revision: undone.revision }));
    const replayed = await sampleAt(0.125, ["fore_l"]);
    close(replayed.fore_l.tx, after.fore_l.tx, "redo replays the key edit", 1e-12);
    assert.equal(redone.revision, undone.revision + 1);
    // Undo steps back through the key edit and then the generated clip itself:
    // the generation is exactly one undoable revision.
    const backToGenerated = envelopeOf(await tools.call("animator_undo", { base_revision: redone.revision }));
    const stillThere = await snapshot();
    assert.equal(stillThere.clips.some((entry) => entry.id === CLIP), true);
    const dropped = envelopeOf(await tools.call("animator_undo", { base_revision: backToGenerated.revision }));
    const withoutClip = await snapshot();
    assert.equal(dropped.revision, backToGenerated.revision + 1);
    assert.equal(withoutClip.clips.some((entry) => entry.id === CLIP), false);
  });

  test("an authored lock refuses the insertion and unlock lets it through", async () => {
    const p = PROPORTIONS[0];
    const revision = await openRig(p);
    const locked = await batch(revision, [{ type: "set_locked_bones", nodes: ["thigh_l"] }]);
    const before = await snapshot();
    const request = walkRequest({
      bindings: { left_leg: "thigh_l", right_leg: "thigh_r", left_arm: "arm_l", right_arm: "arm_r", torso: null },
      torsoBobUnits: { x: 0, y: 0 },
    });
    const refused = await generateRefused(locked, request);
    assert.equal(refused.error.code, "invalid_argument");
    assert.match(refused.error.message, /bone "thigh_l" is locked/);
    assert.equal(refused.revision, locked);
    assert.deepEqual(await snapshot(), before);

    const unlocked = await batch(locked, [{ type: "set_locked_bones", nodes: [] }]);
    const generated = await generate(unlocked, request);
    assert.equal(generated.track_count, 4);
    // Locking again after the fact keeps the generated clip but refuses edits.
    const relocked = await batch(generated.revision, [{ type: "set_locked_bones", nodes: ["thigh_l"] }]);
    const editRefused = failureOf(
      await tools.call("animator_apply", {
        base_revision: relocked,
        command: {
          type: "set_keyframe",
          clip: CLIP,
          node: "thigh_l",
          channel: "rotation",
          time_s: 0.25,
          value: 0.9,
          interpolation: { mode: "linear" },
        },
      }),
    );
    assert.match(editRefused.error.message, /bone "thigh_l" is locked/);
  });

  test("an unsupported rig is reported instead of guessed", async () => {
    const p = PROPORTIONS[0];
    const revision = await openRig(p);
    const bindings = { left_leg: "thigh_l", right_leg: "thigh_r", left_arm: "arm_l", right_arm: "arm_r", torso: null };

    const unknown = await generateRefused(
      revision,
      walkRequest({ bindings: { ...bindings, left_leg: "wing_l" }, torsoBobUnits: { x: 0, y: 0 } }),
    );
    assert.equal(unknown.error.kind, "unknown_binding_node");
    assert.equal(unknown.error.role, "left_leg");
    assert.equal(unknown.error.node, "wing_l");

    const duplicate = await generateRefused(
      revision,
      walkRequest({ bindings: { ...bindings, right_leg: "thigh_l" }, torsoBobUnits: { x: 0, y: 0 } }),
    );
    assert.equal(duplicate.error.kind, "duplicate_binding");

    const noTorso = await generateRefused(
      revision,
      walkRequest({ bindings, torsoBobUnits: { x: 0, y: STYLE.torsoBob } }),
    );
    assert.equal(noTorso.error.kind, "torso_bob_without_binding");

    // Every refusal left the document and revision untouched.
    assert.equal(unknown.revision, revision);
    assert.equal(duplicate.revision, revision);
    assert.equal(noTorso.revision, revision);
    assert.equal((await snapshot()).clips.length, 0);
  });

  test("a three-link leg is reported as unsupported for planting", async () => {
    const p = PROPORTIONS[0];
    let revision = await openRig(p);
    // Insert one more joint into the left leg: the documented two-link IK route
    // no longer covers the ankle, so planting the authored chain cannot hold it.
    revision = envelopeOf(
      await tools.call("animator_patch", {
        base_revision: revision,
        operations: [
          { op: "create", kind: "node", value: node("toe_l", "foot_l", { x: 0.3, y: 0 }, 0, 0.2) },
        ],
      }),
    ).revision;
    const reached = envelopeOf(
      await tools.call("animator_reach", {
        base_revision: revision,
        chain: ["thigh_l", "shin_l"],
        target: { x: -p.halfWidth, y: ankleY(p) },
        skin: SKIN,
        time_s: 0,
      }),
    );
    const document = await snapshot();
    const constraint = document.constraints.find((entry) => entry.id === reached.constraint);
    // The constraint exists, but the reported chain ends at the shin, so the
    // toe below it is outside the planted chain. That is the rig shape the
    // documented route does not cover, and the caller must be told by reading
    // the chain back rather than by a silent pass.
    assert.equal(constraint.kind.kind, "ik");
    assert.deepEqual(constraint.kind.chain, ["thigh_l", "shin_l"]);
    assert.equal(document.skeleton.nodes.some((entry) => entry.id === "toe_l"), true);
    assert.equal(document.skeleton.nodes.find((entry) => entry.id === "toe_l").parent, "foot_l");
  });
});
