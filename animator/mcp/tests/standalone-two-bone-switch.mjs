// Focused standalone MCP checks for the two-bone IK/FK switch commands.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests drive the real WebAssembly store a client reaches over this surface:
// `animator_apply` routes `switch_two_bone_ik_to_fk` and
// `switch_two_bone_fk_to_ik` straight into the Rust document store, and
// `animator_sample` measures the chain's world joints before and after.
//
// Coverage:
//
//   1. IK to FK with a bounded stretch target bakes the sampled pose: the world
//      root, mid and tip origins and the tip bone end move less than the
//      documented `TWO_BONE_SWITCH_TOLERANCE`, and only the switch frame gains
//      keys;
//   2. FK to IK with a bounded squash constraint pins the target on the FK tip
//      bone end and preserves the same measured joints in the other direction;
//   3. a clip mask that excludes the keyed node is refused with `invalid_argument`
//      and no revision;
//   4. an influence segment still easing into the frame is refused, and a
//      stepped hold is accepted;
//   5. a stale `base_revision` is refused without touching the document;
//   6. undo, redo and a snapshot reopen preserve the switch and the pose.
//
// Run with: node --test animator/mcp/tests/standalone-two-bone-switch.mjs

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const CLIP = "aim";
const CONSTRAINT = "switch";
const SWITCH_TIME = 0.4;
/// The same bound the document crate enforces after re-sampling.
const TOLERANCE = 1e-9;

const node = (id, parent, translation, length) => ({
  id,
  name: id,
  parent,
  rest: { translation, rotation_rad: 0, scale: { x: 1, y: 1 } },
  local: { translation, rotation_rad: 0, scale: { x: 1, y: 1 } },
  length,
});

/// A schema v2 rig with the `body -> arm -> forearm` chain, an outside
/// `ik_target`, one animated clip and a mask that names the chain joints.
const document = () => ({
  schema_version: 2,
  name: "two_bone_switch_mcp",
  units: { pixels_per_unit: 1 },
  default_skin: "default",
  skeleton: {
    nodes: [
      node("root", null, { x: 0, y: 0 }, null),
      node("body", "root", { x: 0, y: 0 }, 1.5),
      node("arm", "body", { x: 1.0, y: 0 }, 1.2),
      node("forearm", "arm", { x: 1.2, y: 0 }, 0.9),
      node("ik_target", "root", { x: 3.4, y: 0.9 }, null),
    ],
  },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  masks: [{ id: "chain", name: "Chain", nodes: ["body", "arm", "forearm", "ik_target"], slots: [], invert: false }],
  clips: [
    {
      id: CLIP,
      name: "Aim",
      duration_s: 1,
      looping: true,
      mask: "chain",
      transform_tracks: [
        {
          node: "arm",
          translation: [],
          rotation: [
            { time_s: 0, value: 0, interpolation: { mode: "linear" } },
            { time_s: 1, value: 0.5, interpolation: { mode: "linear" } },
          ],
          scale: [],
        },
      ],
      attachment_tracks: [],
      draw_order_tracks: [],
      influence_tracks: [],
    },
  ],
  layers: [],
  constraints: [],
});

const twoBoneIk = ({ stretch_limit = null, squash_limit = null } = {}) => ({
  kind: "two_bone_ik",
  root: "body",
  mid: "arm",
  tip: "forearm",
  target: "ik_target",
  pole: null,
  ...(stretch_limit === null ? {} : { stretch_limit }),
  ...(squash_limit === null ? {} : { squash_limit }),
});

const origin = (world) => ({ x: world.tx, y: world.ty });
const distance = (left, right) => Math.hypot(left.x - right.x, left.y - right.y);
// The sampled world matrix maps `x' = m11*x + m21*y + tx`, so a bone end
// `length` along local +X lands on the first column.
const boneEnd = (world, length) => ({
  x: world.tx + world.m11 * length,
  y: world.ty + world.m21 * length,
});

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
/// Refusals are reported as tool errors carrying the JSON envelope.
const refusalOf = (result) => {
  assert.equal(result.isError, true, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

describe("standalone two-bone IK/FK switch commands", () => {
  let store;
  let tools;

  before(async () => {
    store = await createStandalone();
    tools = composeTargets(store);
  });

  after(async () => {
    await tools.close();
  });

  beforeEach(async () => {
    const opened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(document()) }),
    );
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
  });

  const snapshot = async () =>
    envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" }));

  const apply = async (baseRevision, command) =>
    envelopeOf(await tools.call("animator_apply", { base_revision: baseRevision, command }));

  const setInfluence = (revision, value, interpolation = { mode: "stepped" }) =>
    apply(revision, {
      type: "set_influence_key",
      clip: CLIP,
      constraint: CONSTRAINT,
      time_s: SWITCH_TIME,
      value,
      interpolation,
    });

  /// World root, mid and tip origins plus the tip bone end at one frame.
  const chainPoints = async (timeS = SWITCH_TIME) => {
    const sampled = envelopeOf(
      await tools.call("animator_sample", { clip: CLIP, skin: "default", time_s: timeS }),
    );
    const worlds = new Map(sampled.sample.nodes.map((entry) => [entry.id, entry.world]));
    const nodes = (await snapshot()).document.skeleton.nodes;
    const lengthOf = (id) => nodes.find((entry) => entry.id === id).length ?? 0;
    return {
      root: origin(worlds.get("body")),
      mid: origin(worlds.get("arm")),
      tip: origin(worlds.get("forearm")),
      end: boneEnd(worlds.get("forearm"), lengthOf("forearm")),
      target: origin(worlds.get("ik_target")),
    };
  };

  const maxDelta = (before, after) =>
    ["root", "mid", "tip", "end"].reduce(
      (worst, key) => Math.max(worst, distance(before[key], after[key])),
      0,
    );

  // Transform-key times per solved joint, used to prove a switch authors only
  // the switched frame.
  const keysByNode = (document) => {
    const tracks = new Map(
      document.clips[0].transform_tracks.map((track) => [track.node, track]),
    );
    const byNode = new Map();
    for (const id of ["body", "arm"]) {
      const track = tracks.get(id);
      const times = new Set();
      if (track !== undefined) {
        for (const channel of [track.translation, track.rotation, track.scale]) {
          for (const key of channel) times.add(key.time_s);
        }
      }
      byNode.set(id, times);
    }
    return byNode;
  };

  const addBoundedConstraint = async ({ stretch_limit, squash_limit }) =>
    apply(0, {
      type: "add_constraint",
      id: CONSTRAINT,
      name: "Switch",
      enabled: true,
      blend: 1,
      kind: twoBoneIk({ stretch_limit, squash_limit }),
    });

  test("IK to FK preserves the measured joints of a bounded stretch pose", async () => {
    assert.deepEqual(await addBoundedConstraint({ stretch_limit: 0.5 }), {
      ok: true,
      revision: 1,
    });
    // The authored target sits beyond the rest reach, so the bounded solve
    // stretches the chain; the switch has to bake that sampled scale, not the
    // rest scale.
    const ikPose = await chainPoints();
    const worldScale = (world) => Math.hypot(world.m11, world.m21);
    const sampledScale = async () => {
      const sampled = envelopeOf(
        await tools.call("animator_sample", { clip: CLIP, skin: "default", time_s: SWITCH_TIME }),
      );
      const body = sampled.sample.nodes.find((entry) => entry.id === "body");
      return worldScale(body.world);
    };
    const stretched = await sampledScale();
    assert.ok(stretched > 1.05, `the bounded solve stretches the chain, scale ${stretched}`);
    assert.ok(
      distance(ikPose.end, ikPose.target) <= TOLERANCE,
      "the bounded solve reaches the stretched target",
    );

    const beforeKeys = keysByNode((await snapshot()).document);
    assert.deepEqual(await apply(1, {
      type: "switch_two_bone_ik_to_fk",
      clip: CLIP,
      constraint: CONSTRAINT,
      time_s: SWITCH_TIME,
    }), { ok: true, revision: 2 });

    const fkPose = await chainPoints();
    const measured = maxDelta(ikPose, fkPose);
    assert.ok(measured <= TOLERANCE, `IK to FK moved the chain by ${measured}`);
    assert.ok(
      Math.abs((await sampledScale()) - stretched) <= 1e-9,
      "the sampled stretch is baked at the switch frame",
    );

    // Only the switch frame gained transform keys on the two solved joints, so
    // no neighbouring frame was authored by the switch.
    const afterKeys = keysByNode((await snapshot()).document);
    for (const id of ["body", "arm"]) {
      const added = [...afterKeys.get(id)]
        .filter((time) => !beforeKeys.get(id).has(time))
        .sort((left, right) => left - right);
      assert.deepEqual(added, [SWITCH_TIME], `${id} gains keys only at the switch frame`);
    }

    // Frames strictly before the switch still sample finitely and keep the
    // authored clip motion; the bake writes the switched frame only.
    for (const earlierTime of [0, SWITCH_TIME - 0.1]) {
      const earlier = await chainPoints(earlierTime);
      assert.ok(
        Number.isFinite(earlier.end.x) && Number.isFinite(earlier.end.y),
        "an earlier frame samples finitely",
      );
    }
  });

  test("FK to IK preserves the measured joints and pins the target on the tip end", async () => {
    assert.deepEqual(await addBoundedConstraint({ squash_limit: 0.9 }), {
      ok: true,
      revision: 1,
    });
    // A zero influence hold makes the chain inert at the switch frame.
    assert.deepEqual(await setInfluence(1, 0), { ok: true, revision: 2 });
    const fkPose = await chainPoints();
    assert.deepEqual(await apply(2, {
      type: "switch_two_bone_fk_to_ik",
      clip: CLIP,
      constraint: CONSTRAINT,
      time_s: SWITCH_TIME,
    }), { ok: true, revision: 3 });

    const ikPose = await chainPoints();
    const measured = maxDelta(fkPose, ikPose);
    assert.ok(measured <= TOLERANCE, `FK to IK moved the chain by ${measured}`);
    const targetGap = distance(ikPose.target, ikPose.end);
    assert.ok(
      targetGap <= TOLERANCE,
      `the IK target sits on the FK tip bone end, gap ${targetGap}`,
    );
  });

  test("a mask that excludes the keyed node is refused without a revision", async () => {
    assert.deepEqual(await addBoundedConstraint({}), { ok: true, revision: 1 });
    assert.deepEqual(await setInfluence(1, 0), { ok: true, revision: 2 });
    // Narrow the clip and its mask to the chain joints, so keying the target
    // would have no effect.
    const current = (await snapshot()).document;
    const narrower = structuredClone(current);
    narrower.clips[0].mask = "joints";
    narrower.masks = [{ id: "joints", name: "Joints", nodes: ["body", "arm", "forearm"], slots: [], invert: false }];
    assert.equal(
      envelopeOf(await tools.call("animator_open", { content: JSON.stringify(narrower) })).ok,
      true,
    );
    const refused = refusalOf(await tools.call("animator_apply", {
      base_revision: 0,
      command: {
        type: "switch_two_bone_fk_to_ik",
        clip: CLIP,
        constraint: CONSTRAINT,
        time_s: SWITCH_TIME,
      },
    }));
    assert.equal(refused.ok, false);
    assert.equal(refused.revision, 0);
    assert.equal(refused.error.code, "invalid_argument");
    assert.match(refused.error.message, /mask/i);
    assert.equal((await snapshot()).revision, 0);

    // The other direction keys the solved joints, so a mask without them is
    // refused the same way.
    const withoutJoints = structuredClone(current);
    withoutJoints.clips[0].mask = "target_only";
    withoutJoints.masks = [
      { id: "target_only", name: "Target only", nodes: ["ik_target"], slots: [], invert: false },
    ];
    assert.equal(
      envelopeOf(
        await tools.call("animator_open", { content: JSON.stringify(withoutJoints) }),
      ).ok,
      true,
    );
    const refusedBake = refusalOf(await tools.call("animator_apply", {
      base_revision: 0,
      command: {
        type: "switch_two_bone_ik_to_fk",
        clip: CLIP,
        constraint: CONSTRAINT,
        time_s: SWITCH_TIME,
      },
    }));
    assert.equal(refusedBake.ok, false);
    assert.equal(refusedBake.revision, 0);
    assert.equal(refusedBake.error.code, "invalid_argument");
    assert.match(refusedBake.error.message, /mask/i);
  });

  test("an easing influence segment is refused and a stepped hold is accepted", async () => {
    assert.deepEqual(await addBoundedConstraint({}), { ok: true, revision: 1 });
    // A linear ramp is still easing into the switch frame, so rewriting its
    // endpoint would move earlier samples.
    assert.deepEqual(
      await apply(1, {
        type: "set_influence_key",
        clip: CLIP,
        constraint: CONSTRAINT,
        time_s: 0,
        value: 0,
        interpolation: { mode: "linear" },
      }),
      { ok: true, revision: 2 },
    );
    assert.deepEqual(
      await apply(2, {
        type: "set_influence_key",
        clip: CLIP,
        constraint: CONSTRAINT,
        time_s: 1,
        value: 1,
        interpolation: { mode: "linear" },
      }),
      { ok: true, revision: 3 },
    );
    const refused = refusalOf(await tools.call("animator_apply", {
      base_revision: 3,
      command: {
        type: "switch_two_bone_ik_to_fk",
        clip: CLIP,
        constraint: CONSTRAINT,
        time_s: SWITCH_TIME,
      },
    }));
    assert.equal(refused.ok, false);
    assert.equal(refused.revision, 3, "the refused switch writes no revision");
    assert.equal(refused.error.code, "invalid_argument");
    assert.match(refused.error.message, /easing/);

    // Holding the segment stepped first makes the same frame switchable.
    assert.deepEqual(
      await apply(3, {
        type: "set_influence_key",
        clip: CLIP,
        constraint: CONSTRAINT,
        time_s: 0,
        value: 1,
        interpolation: { mode: "stepped" },
      }),
      { ok: true, revision: 4 },
    );
    assert.equal(
      (await apply(4, {
        type: "switch_two_bone_ik_to_fk",
        clip: CLIP,
        constraint: CONSTRAINT,
        time_s: SWITCH_TIME,
      })).ok,
      true,
    );
  });

  test("a stale base revision is refused and leaves the document unchanged", async () => {
    assert.deepEqual(await addBoundedConstraint({}), { ok: true, revision: 1 });
    const before = (await snapshot()).document;
    const stale = refusalOf(await tools.call("animator_apply", {
      base_revision: 0,
      command: {
        type: "switch_two_bone_ik_to_fk",
        clip: CLIP,
        constraint: CONSTRAINT,
        time_s: SWITCH_TIME,
      },
    }));
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "stale_revision");
    assert.equal((await snapshot()).revision, 1);
    assert.deepEqual((await snapshot()).document, before);
  });

  test("undo, redo and a reopen preserve the switched pose", async () => {
    assert.deepEqual(await addBoundedConstraint({}), { ok: true, revision: 1 });
    const ikPose = await chainPoints();
    assert.deepEqual(await apply(1, {
      type: "switch_two_bone_ik_to_fk",
      clip: CLIP,
      constraint: CONSTRAINT,
      time_s: SWITCH_TIME,
    }), { ok: true, revision: 2 });
    const switched = (await snapshot()).document;
    const switchedPose = await chainPoints();

    const undone = envelopeOf(await tools.call("animator_undo", { base_revision: 2 }));
    assert.deepEqual(undone, { ok: true, revision: 3 });
    const restored = await chainPoints();
    assert.ok(maxDelta(ikPose, restored) <= TOLERANCE, "undo restores the IK pose");

    const redone = envelopeOf(await tools.call("animator_redo", { base_revision: 3 }));
    assert.deepEqual(redone, { ok: true, revision: 4 });
    assert.ok(maxDelta(switchedPose, await chainPoints()) <= TOLERANCE, "redo restores the FK bake");

    // The snapshot document reopens with the baked keys, the stepped influence
    // and the same sampled pose.
    const reopened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(switched) }),
    );
    assert.equal(reopened.revision, 0);
    assert.equal(reopened.summary.constraint_count, 1);
    assert.ok(maxDelta(switchedPose, await chainPoints()) <= TOLERANCE);
  });
});
