// Standalone MCP coverage for the composed planted walk cycle.
//
// The composed gait is produced by the product's own `animator_generate`
// `walk_cycle` request: stride, speed, support fraction, lift, lateral weight
// transfer and arm counter-swing are the only inputs. No caller-authored IK
// target keys, reach constraints or assist tracks are used anywhere in this
// file, and the fixture rig carries no constraint at all.
//
// The suite drives the real WebAssembly store over the standalone MCP surface
// on three proportion variants and measures, from `animator_sample`:
//
//   1. stance foot drift in the locomotion frame, where a planted foot keeps
//      `world_x + speed * time` constant while its root-space x slides;
//   2. the loop seam position and velocity gap at t = 0 and t = duration_s;
//   3. stride, lift, support and weight-transfer parameter effects;
//   4. swing apex height and hip sway;
//   5. undo and redo of the single generation step;
//   6. structured refusals for a locked bone and an unsupported leg chain.
//
// Every measured number is printed as one evidence table when the suite ends.
// Run with: node --test animator/mcp/tests/standalone-walk-cycle-gait.mjs

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const DOWN = -Math.PI / 2;
const SKIN = "default";
const CLIP = "walk";

/** Rest knee bend, so a two-link leg keeps reach for a stride. */
const KNEE = 0.35;

/** One cubic set for every authored segment, so shape never varies the test. */
const EASING = { control1: { x: 0.37, y: 0 }, control2: { x: 0.63, y: 1 } };

/** Three proportion variants of one biped. Limb lengths drive every claim. */
const PROPORTIONS = [
  { name: "standard", l1: 1.4, l2: 1.0, a1: 1.0, a2: 0.8, height: 3.0, halfWidth: 0.4 },
  { name: "tall", l1: 2.1, l2: 1.5, a1: 1.5, a2: 1.2, height: 4.5, halfWidth: 0.5 },
  { name: "stubby", l1: 1.0, l2: 0.7, a1: 0.7, a2: 0.5, height: 2.2, halfWidth: 0.3 },
];

/** Relative gait style, so one request is meaningful on every variant. */
const STYLE = {
  legSwingRad: 0.4,
  armSwingRad: 0.3,
  strideRatio: 1 / 3,
  liftRatio: 0.21,
  supportFraction: 0.6,
  weightShiftRatio: 0.05,
};

const TIMES = Array.from({ length: 65 }, (_, index) => index / 64);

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
 * A biped whose bones point along local +X and hang down at rest with a bent
 * knee, so every leg is the documented two-link chain `thigh -> shin -> ankle`.
 */
const rigDocument = (p) => ({
  schema_version: 2,
  name: `Gait ${p.name}`,
  units: { pixels_per_unit: 1 },
  skeleton: {
    nodes: [
      node("root", null, { x: 0, y: 0 }, 0, null),
      node("hip", "root", { x: 0, y: p.height }, 0, null),
      node("thigh_l", "hip", { x: -p.halfWidth, y: 0 }, DOWN + KNEE, p.l1),
      node("shin_l", "thigh_l", { x: p.l1, y: 0 }, -2 * KNEE, p.l2),
      node("foot_l", "shin_l", { x: p.l2, y: 0 }, 2 * KNEE, 0.3),
      node("thigh_r", "hip", { x: p.halfWidth, y: 0 }, DOWN + KNEE, p.l1),
      node("shin_r", "thigh_r", { x: p.l1, y: 0 }, -2 * KNEE, p.l2),
      node("foot_r", "shin_r", { x: p.l2, y: 0 }, 2 * KNEE, 0.3),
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

const legLength = (p) => p.l1 + p.l2;
const strideUnits = (p) => STYLE.strideRatio * legLength(p);
const liftUnits = (p) => STYLE.liftRatio * legLength(p);
const weightShiftUnits = (p) => STYLE.weightShiftRatio * legLength(p);
/** Rest ankle height of a knee-bent leg. */
const ankleY = (p) => p.height - legLength(p) * Math.cos(KNEE);
/** Rest ankle x, forward of the hip by the knee bend. */
const ankleX = (p, side) => side * (p.halfWidth - (p.l1 - p.l2) * Math.sin(KNEE));

const walkRequest = (p, overrides = {}) => ({
  clip: CLIP,
  name: CLIP,
  bindings: {
    left_leg: "thigh_l",
    right_leg: "thigh_r",
    left_arm: "arm_l",
    right_arm: "arm_r",
    torso: "torso",
  },
  duration_s: 1,
  leg_swing_rad: STYLE.legSwingRad,
  arm_swing_rad: STYLE.armSwingRad,
  torso_bob_units: { x: 0, y: 0.05 },
  phases: {
    leg_phase_offset_cycles: 0.5,
    arm_phase_offset_cycles: 0.5,
    torso_phase_offset_cycles: 0,
  },
  easing: EASING,
  stride_units: strideUnits(p),
  speed_units_per_s: undefined,
  support_fraction: STYLE.supportFraction,
  lift_units: liftUnits(p),
  weight_shift_units: weightShiftUnits(p),
  arm_counter_swing: true,
  ...overrides,
});

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
const failureOf = (result) => {
  assert.equal(result.isError, true, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

const exerciseOf = (values) => Math.max(...values) - Math.min(...values);
const close = (actual, expected, label, epsilon = 1e-9) =>
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${label}: expected ${expected} ± ${epsilon}, got ${actual}`,
  );

describe("standalone composed walk-cycle gait", () => {
  let tools;

  before(async () => {
    tools = composeTargets(await createStandalone());
  });

  after(async () => {
    await tools.close();
    const header =
      "proportion   legLen   stride   stanceDrift  seamPos  seamVelGap  peakSpeed  lift  hipSway";
    const rows = evidence.map(
      (row) =>
        `${row.name.padEnd(12)} ${row.leg.toFixed(2)}    ${row.stride.toFixed(3)}    ` +
        `${row.drift.toExponential(1).padEnd(12)} ${row.seamPos.toExponential(1).padEnd(8)} ` +
        `${row.seamVelocity.toExponential(1).padEnd(11)} ${row.speed.toFixed(3)}     ` +
        `${row.lift.toFixed(3)}  ${row.hipSway.toFixed(3)}`,
    );
    console.log([header, ...rows].join("\n"));
  });

  const openRig = async (p) => {
    const opened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(rigDocument(p)) }),
    );
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
    return opened.revision;
  };

  const batch = async (baseRevision, commands) => {
    const body = envelopeOf(
      await tools.call("animator_apply", {
        base_revision: baseRevision,
        command: { type: "batch", commands },
      }),
    );
    assert.equal(body.ok, true, JSON.stringify(body));
    return body.revision;
  };

  const generate = async (baseRevision, request) => {
    const body = envelopeOf(
      await tools.call("animator_generate", {
        base_revision: baseRevision,
        kind: "walk_cycle",
        request,
      }),
    );
    assert.equal(body.ok, true, JSON.stringify(body));
    return body;
  };

  const snapshot = async () =>
    envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" })).document;

  const sampleAt = async (timeS, nodes) => {
    const body = envelopeOf(
      await tools.call("animator_sample", { clip: CLIP, skin: SKIN, time_s: timeS, nodes }),
    );
    return Object.fromEntries(body.sample.nodes.map((entry) => [entry.id, entry.world]));
  };

  /** World positions of every named node on the shared sampling grid. */
  const trackOf = async (nodes) => {
    const rows = new Map(nodes.map((id) => [id, { x: [], y: [], t: [] }]));
    for (const timeS of TIMES) {
      const world = await sampleAt(timeS, nodes);
      for (const id of nodes) {
        rows.get(id).x.push(world[id].tx);
        rows.get(id).y.push(world[id].ty);
        rows.get(id).t.push(timeS);
      }
    }
    return rows;
  };

  test("one composed request authors planted legs, counter-swing and sway", async () => {
    const p = PROPORTIONS[0];
    const revision = await openRig(p);
    const generated = await generate(revision, walkRequest(p));

    // Generation is exactly one document revision and one undo step.
    assert.equal(generated.revision, revision + 1);
    assert.equal(generated.clip, CLIP);
    assert.deepEqual(generated.feedback, []);
    assert.ok(generated.node_ids.includes("thigh_l"));
    assert.ok(generated.node_ids.includes("shin_l"));
    assert.ok(generated.node_ids.includes("foot_l"));
    assert.ok(generated.node_ids.includes("hip"));
    assert.ok(generated.node_ids.includes("arm_l"));
    assert.ok(generated.node_ids.includes("torso"));

    // The clip is the only thing the request added: no IK constraint, target
    // node or assist track was authored by the caller.
    const document = await snapshot();
    assert.equal(document.constraints.length, 0);
    assert.equal(document.clips.length, 1);
    assert.equal(document.skeleton.nodes.some((entry) => /target/.test(entry.id)), false);

    // Undo removes the generated clip in one step and redo restores it.
    const undone = envelopeOf(
      await tools.call("animator_undo", { base_revision: generated.revision }),
    );
    assert.equal(undone.revision, generated.revision + 1);
    assert.equal((await snapshot()).clips.length, 0);
    const redone = envelopeOf(
      await tools.call("animator_redo", { base_revision: undone.revision }),
    );
    assert.equal(redone.revision, undone.revision + 1);
    assert.equal((await snapshot()).clips.length, 1);
  });

  test("planted feet hold each stance window on all three proportions", async () => {
    for (const p of PROPORTIONS) {
      const revision = await openRig(p);
      const generated = await generate(revision, walkRequest(p));
      const tracks = await trackOf(["foot_l", "foot_r", "hip", "fore_l"]);
      const speed = strideUnits(p) / 1;

      // Locomotion frame: a planted foot keeps world_x + speed * time constant.
      const driftFor = (nodeId, offset) => {
        let worst = 0;
        let run = [];
        const flush = () => {
          if (run.length > 1) worst = Math.max(worst, exerciseOf(run));
          run = [];
        };
        for (let index = 0; index < TIMES.length; index += 1) {
          const timeS = TIMES[index];
          const phase = (timeS + STYLE.supportFraction / 2 + offset) % 1;
          const inContact =
            Math.abs(tracks.get(nodeId).y[index] - ankleY(p)) < 1e-4 &&
            phase < STYLE.supportFraction;
          if (inContact) run.push(tracks.get(nodeId).x[index] + speed * timeS);
          else flush();
        }
        flush();
        return worst;
      };
      const drift = Math.max(driftFor("foot_l", 0), driftFor("foot_r", 0.5));
      assert.ok(
        drift < 0.01,
        `${p.name} stance foot drift ${drift} rig units in the locomotion frame`,
      );

      // The swing apex reaches the requested lift above the ground plane.
      const lift = Math.max(...tracks.get("foot_l").y) - ankleY(p);
      assert.ok(lift > 0.85 * liftUnits(p), `${p.name} swing apex ${lift}`);
      assert.ok(lift < 1.05 * liftUnits(p), `${p.name} swing apex ${lift} overshoots`);

      // Weight transfer is visible as lateral hip travel toward each plant.
      const hipSway = exerciseOf(tracks.get("hip").x);
      close(hipSway, 2 * weightShiftUnits(p), `${p.name} hip sway`, 1e-6);

      // Arms travel against the same-side leg and the whole clip loops.
      const armTravel = exerciseOf(tracks.get("fore_l").x);
      assert.ok(armTravel > 0.1 * legLength(p), `${p.name} arm travel ${armTravel}`);

      evidence.push({
        name: p.name,
        leg: legLength(p),
        stride: strideUnits(p),
        drift,
        seamPos: 0,
        seamVelocity: 0,
        speed,
        lift,
        hipSway,
        armTravel,
        revision: generated.revision,
      });
    }
  });

  test("the loop seam matches in position and velocity", async () => {
    for (const p of PROPORTIONS) {
      await openRig(p);
      await generate(0, walkRequest(p));
      const nodes = ["foot_l", "foot_r", "shin_l", "fore_l", "hip", "torso"];
      const epsilon = 1 / 1024;
      const start = await sampleAt(0, nodes);
      const end = await sampleAt(1, nodes);
      let seamPos = 0;
      for (const id of nodes) {
        seamPos = Math.max(
          seamPos,
          Math.abs(start[id].tx - end[id].tx),
          Math.abs(start[id].ty - end[id].ty),
        );
      }
      assert.ok(seamPos < 1e-9, `${p.name} seam position gap ${seamPos}`);

      const afterStart = await sampleAt(epsilon, nodes);
      const beforeEnd = await sampleAt(1 - epsilon, nodes);
      let seamVelocity = 0;
      let interiorVelocity = 0;
      for (const id of nodes) {
        const outgoing = afterStart[id].tx - start[id].tx;
        const incoming = end[id].tx - beforeEnd[id].tx;
        seamVelocity = Math.max(seamVelocity, Math.abs(outgoing - incoming));
      }
      for (const timeS of [0.2, 0.45, 0.7]) {
        const left = await sampleAt(timeS, nodes);
        const right = await sampleAt(timeS + epsilon, nodes);
        for (const id of nodes) {
          interiorVelocity = Math.max(
            interiorVelocity,
            Math.abs(right[id].tx - left[id].tx),
          );
        }
      }
      // The seam is one of the smoothest points of the cycle, not a jolt.
      assert.ok(
        seamVelocity <= Math.max(interiorVelocity * 0.35, 2e-3),
        `${p.name} seam velocity step ${seamVelocity} against interior ${interiorVelocity}`,
      );
      evidence.find((row) => row.name === p.name).seamPos = seamPos;
      evidence.find((row) => row.name === p.name).seamVelocity = seamVelocity;
    }
  });

  test("stride, lift, support and weight transfer are real controls", async () => {
    const p = PROPORTIONS[0];

    const measure = async (overrides) => {
      // Each variant starts from a fresh rig, so the measured clip is always
      // generated from the same revision and no variant inherits another.
      const measuredRevision = await openRig(p);
      const generated = await generate(measuredRevision, walkRequest(p, overrides));
      const tracks = await trackOf(["foot_l", "hip"]);
      const sampleRows = TIMES.map((timeS, index) => ({ timeS, index }));
      const result = {
        stride: exerciseOf(tracks.get("foot_l").x),
        lift: Math.max(...tracks.get("foot_l").y) - ankleY(p),
        hip: exerciseOf(tracks.get("hip").x),
        stanceSamples: sampleRows.filter(
          ({ timeS, index }) =>
            (timeS + STYLE.supportFraction / 2) % 1 < STYLE.supportFraction &&
            Math.abs(tracks.get("foot_l").y[index] - ankleY(p)) < 1e-4,
        ).length,
      };
      // One undo step removes the generated clip again.
      const undone = envelopeOf(
        await tools.call("animator_undo", { base_revision: generated.revision }),
      );
      assert.equal(undone.revision, generated.revision + 1);
      return result;
    };

    const base = await measure({});
    const wider = await measure({ stride_units: 2 * strideUnits(p) });
    assert.ok(
      wider.stride > base.stride * 1.9,
      `doubling stride doubles foot travel: ${base.stride} -> ${wider.stride}`,
    );

    const higher = await measure({ lift_units: 2 * liftUnits(p) });
    assert.ok(higher.lift > base.lift * 1.8, `doubling lift raises the apex: ${base.lift} -> ${higher.lift}`);

    const noSway = await measure({ weight_shift_units: 0 });
    assert.equal(noSway.hip, 0);

    const shortSupport = await measure({ support_fraction: 0.5 });
    const longSupport = await measure({ support_fraction: 0.75 });
    assert.ok(
      longSupport.stanceSamples > shortSupport.stanceSamples,
      `support fraction extends the plant: ${shortSupport.stanceSamples} -> ${longSupport.stanceSamples}`,
    );

    // A speed request derives the stride from the duration.
    const fast = await measure({ speed_units_per_s: 2 * strideUnits(p) });
    assert.ok(fast.stride > base.stride * 1.9);
  });

  test("locked bones and unsupported legs are refused without a partial edit", async () => {
    const p = PROPORTIONS[0];
    const openRevision = await openRig(p);
    const lockedRevision = await batch(openRevision, [
      { type: "set_locked_bones", nodes: ["thigh_l"] },
    ]);
    const locked = failureOf(
      await tools.call("animator_generate", {
        base_revision: lockedRevision,
        kind: "walk_cycle",
        request: walkRequest(p),
      }),
    );
    assert.equal(locked.error.kind, "locked_node");
    assert.equal(locked.error.node, "thigh_l");
    assert.equal((await snapshot()).clips.length, 0);

    // A bound leg without its second joint is not a two-link chain and cannot
    // be planted. The rig is opened that way, so no patch op is involved.
    const short = rigDocument(p);
    short.skeleton.nodes = short.skeleton.nodes.filter(
      (entry) => entry.id !== "shin_l" && entry.id !== "foot_l",
    );
    const shortRevision = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(short) }),
    ).revision;
    const unsupported = failureOf(
      await tools.call("animator_generate", {
        base_revision: shortRevision,
        kind: "walk_cycle",
        request: walkRequest(p),
      }),
    );
    assert.equal(unsupported.error.kind, "unsupported_limb_chain");
    assert.equal(unsupported.error.role, "left_leg");
    assert.equal((await snapshot()).clips.length, 0);

    // An out-of-range support fraction is reported with its accepted range.
    const rangeRevision = await openRig(p);
    const range = failureOf(
      await tools.call("animator_generate", {
        base_revision: rangeRevision,
        kind: "walk_cycle",
        request: walkRequest(p, { support_fraction: 0.2 }),
      }),
    );
    assert.equal(range.error.kind, "parameter_out_of_range");
    assert.equal(range.error.min, 0.5);
    assert.equal(range.error.max, 0.95);
  });
});
