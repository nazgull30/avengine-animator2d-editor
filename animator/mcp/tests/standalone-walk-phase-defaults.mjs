// Standalone stdio coverage for the walk-cycle phase defaults.
//
// The composed gait used to require an explicit `phases` object and, when one
// was supplied, solved each leg around the shared hip node origin instead of
// the leg's own thigh joint. Both were visible on the humanoid reference rig:
// omitting the object was a parse error (and passing zero offsets hopped), the
// two-link reach clamp carried the ankle well above the requested lift, and the
// two footfalls landed a quarter cycle apart instead of half.
//
// These checks spawn the real `animator/mcp/server.mjs` process and use only
// `animator_open`, `animator_generate`, `animator_sample`, `animator_inspect`,
// `animator_undo` and `animator_redo` over newline-delimited JSON-RPC, so they
// measure the shipped WebAssembly package, the advertised defaults and the
// answer bytes a host receives.
//
// Covered:
//
//   1. omitted phases author an alternating paired walk that is byte-identical
//      to the same request with the documented 0.5/0.5/0.25 object;
//   2. explicit phases, including zero, override the defaults per field;
//   3. the stance foot holds in the locomotion frame and the loop seam matches
//      in position and velocity;
//   4. the independent-swing path keeps alternate legs by default and an
//      explicit zero offset still produces the in-phase hop;
//   5. generation is one revision and one undo step.
//
// Run with: node --test animator/mcp/tests/standalone-walk-phase-defaults.mjs

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { openMcpServer } from "./stdio-client.mjs";

const DOWN = -Math.PI / 2;
const SKIN = "default";
const CLIP = "walk";
/** Rest knee bend, so the two-link leg has reach left for a stride. */
const KNEE = 0.35;
const EASING = { control1: { x: 0.37, y: 0 }, control2: { x: 0.63, y: 1 } };

/** One biped; every expected value below is derived from these lengths. */
const LIMB = { l1: 1.4, l2: 1.0, a1: 1.0, a2: 0.8, height: 3.0, halfWidth: 0.4 };

const legLength = LIMB.l1 + LIMB.l2;
const ankleY = LIMB.height - legLength * Math.cos(KNEE);
/** Documented defaults: half_span = one leg length; lift = an eighth of the span. */
const defaultStride = legLength;
const defaultLift = (2 * legLength) / 8;

const node = (id, parent, translation, rotation, length) => ({
  id,
  name: id,
  parent,
  rest: { translation, rotation_rad: rotation, scale: { x: 1, y: 1 } },
  local: { translation, rotation_rad: rotation, scale: { x: 1, y: 1 } },
  length,
});

const rigDocument = () => ({
  schema_version: 2,
  name: "Phase defaults",
  units: { pixels_per_unit: 1 },
  skeleton: {
    nodes: [
      node("root", null, { x: 0, y: 0 }, 0, null),
      node("hip", "root", { x: 0, y: LIMB.height }, 0, null),
      node("thigh_l", "hip", { x: -LIMB.halfWidth, y: 0 }, DOWN + KNEE, LIMB.l1),
      node("shin_l", "thigh_l", { x: LIMB.l1, y: 0 }, -2 * KNEE, LIMB.l2),
      node("foot_l", "shin_l", { x: LIMB.l2, y: 0 }, 2 * KNEE, 0.3),
      node("thigh_r", "hip", { x: LIMB.halfWidth, y: 0 }, DOWN + KNEE, LIMB.l1),
      node("shin_r", "thigh_r", { x: LIMB.l1, y: 0 }, -2 * KNEE, LIMB.l2),
      node("foot_r", "shin_r", { x: LIMB.l2, y: 0 }, 2 * KNEE, 0.3),
      node("arm_l", "hip", { x: -LIMB.halfWidth, y: 0 }, DOWN, LIMB.a1),
      node("fore_l", "arm_l", { x: LIMB.a1, y: 0 }, 0, LIMB.a2),
      node("arm_r", "hip", { x: LIMB.halfWidth, y: 0 }, DOWN, LIMB.a1),
      node("fore_r", "arm_r", { x: LIMB.a1, y: 0 }, 0, LIMB.a2),
      node("torso", "hip", { x: 0, y: 0 }, 0, LIMB.height / 2),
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

/**
 * One walk request with no phase object and one composition control, so the
 * ordinary paired-walk defaults are what the generator actually uses.
 */
const walk = (overrides = {}) => ({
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
  leg_swing_rad: 0.4,
  arm_swing_rad: 0.3,
  torso_bob_units: { x: 0, y: 0.05 },
  easing: EASING,
  // `arm_counter_swing` alone selects the composed planted gait; stride,
  // support and lift stay at their documented defaults.
  arm_counter_swing: true,
  ...overrides,
});

/** The same request on the independent-swing path (no composition control). */
const swingOnly = (overrides = {}) => {
  const request = walk(overrides);
  delete request.arm_counter_swing;
  return request;
};

describe("standalone walk-cycle phase defaults", () => {
  let server;
  before(async () => {
    server = await openMcpServer();
  });
  after(async () => {
    await server.close();
  });

  const openRig = async () => {
    const opened = await server.call("animator_open", {
      content: JSON.stringify(rigDocument()),
    });
    assert.equal(opened.ok, true);
    return opened.revision;
  };

  const generate = async (baseRevision, request) => {
    const body = await server.call("animator_generate", {
      base_revision: baseRevision,
      kind: "walk_cycle",
      request,
    });
    assert.equal(body.ok, true, JSON.stringify(body));
    return body;
  };

  const snapshot = async () =>
    (await server.call("animator_inspect", { mode: "snapshot" })).document;

  const sampleAt = async (time_s, nodes) => {
    const body = await server.call("animator_sample", {
      clip: CLIP,
      skin: SKIN,
      time_s,
      nodes,
    });
    return Object.fromEntries(body.sample.nodes.map((entry) => [entry.id, entry]));
  };

  /** World and local tracks over a uniform grid of `steps` samples. */
  const track = async (nodes, steps = 128) => {
    const rows = new Map(nodes.map((id) => [id, { t: [], x: [], y: [], rot: [] }]));
    for (let index = 0; index <= steps; index += 1) {
      const time_s = index / steps;
      const sampled = await sampleAt(time_s, nodes);
      for (const id of nodes) {
        const entry = sampled[id];
        rows.get(id).t.push(time_s);
        rows.get(id).x.push(entry.world.tx);
        rows.get(id).y.push(entry.world.ty);
        rows.get(id).rot.push(entry.local.rotation_rad);
      }
    }
    return rows;
  };

  /** Time of a track's highest sample, folded into the half-open cycle. */
  const apexTime = (rows) => {
    const ys = rows.y;
    const index = ys.indexOf(Math.max(...ys));
    const time_s = rows.t[index];
    return time_s === 1 ? 0 : time_s;
  };

  /** Circular distance between two cycle times, in seconds. */
  const cycleGap = (left, right) => {
    const gap = Math.abs(left - right) % 1;
    return Math.min(gap, 1 - gap);
  };

  test("omitted phases author an ordinary alternating paired walk", async () => {
    const revision = await openRig();
    const generated = await generate(revision, walk());

    assert.equal(generated.revision, revision + 1);
    assert.deepEqual(generated.feedback, []);
    assert.equal(generated.track_count, 9);
    assert.deepEqual(
      [...generated.node_ids].sort(),
      [
        "arm_l",
        "arm_r",
        "foot_l",
        "foot_r",
        "shin_l",
        "shin_r",
        "thigh_l",
        "thigh_r",
        "torso",
      ].sort(),
    );

    const rows = await track(["foot_l", "foot_r", "arm_l", "arm_r", "torso"]);
    const rest = new Map(
      (await snapshot()).skeleton.nodes.map((entry) => [entry.id, entry.rest.rotation_rad]),
    );

    // Half a cycle apart: the right leg trails the left leg, never a hop.
    const leftApex = apexTime(rows.get("foot_l"));
    const rightApex = apexTime(rows.get("foot_r"));
    assert.ok(
      Math.abs(cycleGap(leftApex, rightApex) - 0.5) < 1e-9,
      `footfalls ${leftApex}s and ${rightApex}s are not half a cycle apart`,
    );

    // The requested lift is the measured apex above the rest ankle height.
    const liftOf = (id) => Math.max(...rows.get(id).y) - ankleY;
    for (const id of ["foot_l", "foot_r"]) {
      assert.ok(
        Math.abs(liftOf(id) - defaultLift) < 1e-6,
        `${id} apex ${liftOf(id)} instead of default ${defaultLift}`,
      );
    }

    // Default arm offset: the two arms oppose each other. The composed legs are
    // solved by IK, so the same-side comparison belongs to the independent-swing
    // path below, where the request amplitudes are the authored deltas.
    const atZero = await sampleAt(0, ["arm_l", "arm_r"]);
    const delta = (id) => atZero[id].local.rotation_rad - rest.get(id);
    assert.ok(delta("arm_l") * delta("arm_r") < 0, "the arms do not oppose each other");

    // Default torso bob trails the left contact by a quarter cycle.
    assert.ok(
      Math.abs(apexTime(rows.get("torso")) - 0.25) < 1e-9,
      `torso bob peaks at ${apexTime(rows.get("torso"))}s instead of 0.25s`,
    );

    // An explicit copy of the documented defaults is the same clip.
    const implicitClip = (await snapshot()).clips[0];
    const secondRevision = await openRig();
    const explicit = await generate(
      secondRevision,
      walk({
        phases: {
          leg_phase_offset_cycles: 0.5,
          arm_phase_offset_cycles: 0.5,
          torso_phase_offset_cycles: 0.25,
        },
      }),
    );
    const explicitClip = (await snapshot()).clips[0];
    assert.deepEqual(
      explicitClip,
      implicitClip,
      "explicit 0.5/0.5/0.25 must equal the omitted-phase default",
    );
    assert.equal(explicit.track_count, generated.track_count);
  });

  test("explicit phases override the defaults field by field", async () => {
    // Zero is a request for the in-phase hop, not a missing value.
    await openRig();
    await generate(0, walk({
      phases: {
        leg_phase_offset_cycles: 0,
        arm_phase_offset_cycles: 0,
        torso_phase_offset_cycles: 0,
      },
    }));
    const hop = await track(["foot_l", "foot_r", "arm_l", "arm_r", "torso"]);
    assert.equal(apexTime(hop.get("foot_l")), apexTime(hop.get("foot_r")));
    assert.equal(apexTime(hop.get("torso")), 0);
    const rest = new Map(
      (await snapshot()).skeleton.nodes.map((entry) => [entry.id, entry.rest.rotation_rad]),
    );
    const atZero = await sampleAt(0, ["arm_l", "arm_r"]);
    const armDelta = (id) => atZero[id].local.rotation_rad - rest.get(id);
    assert.ok(armDelta("arm_l") * armDelta("arm_r") > 0, "zero arm offset must not oppose");

    // A quarter-cycle leg offset keeps that spacing.
    await openRig();
    await generate(0, walk({
      phases: {
        leg_phase_offset_cycles: 0.25,
        arm_phase_offset_cycles: 0.5,
        torso_phase_offset_cycles: 0.5,
      },
    }));
    const quarter = await track(["foot_l", "foot_r", "torso"]);
    assert.ok(
      Math.abs(
        cycleGap(apexTime(quarter.get("foot_l")), apexTime(quarter.get("foot_r"))) - 0.25,
      ) < 1e-9,
    );
    assert.ok(Math.abs(apexTime(quarter.get("torso")) - 0.5) < 1e-9);

    // Only the leg offset is given; the arm and torso phases keep their
    // defaults instead of collapsing to zero.
    await openRig();
    await generate(0, walk({ phases: { leg_phase_offset_cycles: 0.25 } }));
    const partial = await track(["foot_l", "foot_r", "torso"]);
    assert.ok(
      Math.abs(
        cycleGap(apexTime(partial.get("foot_l")), apexTime(partial.get("foot_r"))) - 0.25,
      ) < 1e-9,
    );
    assert.ok(
      Math.abs(apexTime(partial.get("torso")) - 0.25) < 1e-9,
      "an omitted torso phase must keep the quarter-cycle default",
    );
  });

  test("the stance foot holds and the seam matches in position and velocity", async () => {
    const support = 0.6;
    const stride = 0.8;
    const lift = 0.35;
    await openRig();
    await generate(0, walk({
      stride_units: stride,
      support_fraction: support,
      lift_units: lift,
      weight_shift_units: 0.05,
    }));

    const nodes = ["foot_l", "foot_r", "shin_l", "arm_l", "hip", "torso"];
    const rows = await track(nodes, 256);
    const speed = stride / 1;

    // A planted foot keeps world_x + speed * time constant during its stance.
    const driftFor = (id, offset) => {
      let worst = 0;
      let run = [];
      for (let index = 0; index < rows.get(id).t.length; index += 1) {
        const time_s = rows.get(id).t[index];
        const phase = (time_s + support / 2 + offset) % 1;
        const planted = phase < support && Math.abs(rows.get(id).y[index] - ankleY) < 1e-6;
        if (planted) run.push(rows.get(id).x[index] + speed * time_s);
        else {
          if (run.length > 1) worst = Math.max(worst, Math.max(...run) - Math.min(...run));
          run = [];
        }
      }
      if (run.length > 1) worst = Math.max(worst, Math.max(...run) - Math.min(...run));
      return worst;
    };
    const drift = Math.max(driftFor("foot_l", 0), driftFor("foot_r", 0.5));
    assert.ok(drift < 1e-3, `planted stance drift ${drift} rig units`);

    // The swing apex reaches the requested lift above the rest ankle height.
    const apex = Math.max(...rows.get("foot_l").y) - ankleY;
    assert.ok(Math.abs(apex - lift) < 1e-6, `swing apex ${apex} instead of ${lift}`);

    const epsilon = 1 / 4096;
    const start = await sampleAt(0, nodes);
    const end = await sampleAt(1, nodes);
    for (const id of nodes) {
      assert.ok(Math.abs(start[id].world.tx - end[id].world.tx) < 1e-9, `${id} seam x`);
      assert.ok(Math.abs(start[id].world.ty - end[id].world.ty) < 1e-9, `${id} seam y`);
    }
    const afterStart = await sampleAt(epsilon, nodes);
    const beforeEnd = await sampleAt(1 - epsilon, nodes);
    let seamVelocity = 0;
    let interiorVelocity = 0;
    for (const id of nodes) {
      seamVelocity = Math.max(
        seamVelocity,
        Math.abs(
          afterStart[id].world.tx - start[id].world.tx - (end[id].world.tx - beforeEnd[id].world.tx),
        ),
      );
    }
    for (const time_s of [0.2, 0.45, 0.7]) {
      const left = await sampleAt(time_s, nodes);
      const right = await sampleAt(time_s + epsilon, nodes);
      for (const id of nodes) {
        interiorVelocity = Math.max(
          interiorVelocity,
          Math.abs(right[id].world.tx - left[id].world.tx),
        );
      }
    }
    assert.ok(
      seamVelocity <= Math.max(interiorVelocity * 0.35, 2e-3),
      `seam velocity step ${seamVelocity} against interior ${interiorVelocity}`,
    );
  });

  test("the independent-swing path keeps alternate legs and explicit offsets", async () => {
    // Without a composition control the generator keys limb rotations directly.
    // The omitted phase object still alternates the legs.
    await openRig();
    await generate(0, swingOnly());
    const rest = new Map(
      (await snapshot()).skeleton.nodes.map((entry) => [entry.id, entry.rest.rotation_rad]),
    );
    const defaulted = await sampleAt(0, ["thigh_l", "thigh_r", "arm_l", "arm_r"]);
    const legDelta = (sampled, id) => sampled[id].local.rotation_rad - rest.get(id);
    assert.ok(
      Math.abs(legDelta(defaulted, "thigh_l") - 0.4) < 1e-9 &&
        Math.abs(legDelta(defaulted, "thigh_r") + 0.4) < 1e-9,
      "omitted phases must alternate the independent-swing legs",
    );
    // Default arm offset relative to the same-side leg is still half a cycle.
    assert.ok(legDelta(defaulted, "arm_l") * legDelta(defaulted, "thigh_l") < 0);
    assert.ok(legDelta(defaulted, "arm_r") * legDelta(defaulted, "thigh_r") < 0);

    // An explicit zero stays an in-phase hop.
    await openRig();
    await generate(0, swingOnly({
      phases: {
        leg_phase_offset_cycles: 0,
        arm_phase_offset_cycles: 0,
        torso_phase_offset_cycles: 0,
      },
    }));
    const inPhase = await sampleAt(0, ["thigh_l", "thigh_r"]);
    assert.ok(Math.abs(legDelta(inPhase, "thigh_l") - 0.4) < 1e-9);
    assert.ok(Math.abs(legDelta(inPhase, "thigh_r") - 0.4) < 1e-9);
  });

  test("generation is one revision and one undo step", async () => {
    const revision = await openRig();
    const generated = await generate(revision, walk());
    assert.equal((await snapshot()).clips.length, 1);

    const undone = await server.call("animator_undo", { base_revision: generated.revision });
    assert.equal(undone.ok, true);
    assert.equal(undone.revision, generated.revision + 1);
    assert.equal((await snapshot()).clips.length, 0);

    const redone = await server.call("animator_redo", { base_revision: undone.revision });
    assert.equal(redone.ok, true);
    assert.equal(redone.revision, undone.revision + 1);
    assert.equal((await snapshot()).clips.length, 1);
  });
});
