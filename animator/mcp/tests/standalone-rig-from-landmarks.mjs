// Real stdio checks for the standalone `animator_rig` tool.
//
// Every step here goes through `server.mjs` and the committed WebAssembly
// package, so the envelopes are exactly what an MCP client receives; the
// planner behind them is the shared document crate. The inputs are the
// committed landmark fixtures, which pin hierarchy, pivots, exact integer
// lengths, slot bindings, optional inverse kinematics, an asymmetric run, a
// partial selection, a locked rerun and the state a refused request must leave.
//
// Coverage:
//
//   1. a symmetric preview plans the fixture parent-first with the exact pivots,
//      lengths, bindings and one IK constraint, and writes nothing;
//   2. the same request without links infers every parent from the role
//      vocabulary and marks each node `inferred_parent`;
//   3. one apply commits the plan as one revision and one undo removes it;
//   4. an asymmetric run keeps the surviving chains, binds only the surviving
//      arm slot and drops the missing-limb IK with `missing_landmark`;
//   5. an explicit selection plans every anchor but writes only the named
//      chain, its slot binding and its constraint;
//   6. a stale `base_revision` is refused with `expected`/`actual` and no write;
//   7. a locked rerun preserves the authored correction and recomputes the
//      child against the locked parent;
//   8. an empty selection, a missing apply revision, oversized lists, unknown
//      fields and wrong types are each refused before any write;
//   9. the Setup panel's real Orbit draft — positions only, no links and no
//      orientation — keeps every authored rest transform, so an apply cannot
//      re-aim the screen-right forearm artwork.
//
// Run with: node --test animator/mcp/tests/standalone-rig-from-landmarks.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, test } from "node:test";

import { openMcpServer } from "./stdio-client.mjs";

const REPO = new URL("../../../", import.meta.url);
const FIXTURES = new URL("./fixtures/rig-from-landmarks/", import.meta.url);
const read = (url) => JSON.parse(readFileSync(url, "utf8"));
const fixture = (name) => read(new URL(name, FIXTURES));

const BASE = read(new URL("animator/crates/schema/tests/fixtures/rig_v2.json", REPO));
const BASE_TEXT = JSON.stringify(BASE);
const SYMMETRIC = fixture("symmetric-humanoid.json");
const ASYMMETRIC = fixture("asymmetric-missing-limb.json");
const LOCKED = fixture("locked-rerun.json");

const REPLY_BOUND_BYTES = 64 * 1024;

const textOf = (reply) => (reply.content ?? []).map((part) => part.text ?? "").join("\n");
const envelopeOf = (reply) => JSON.parse(textOf(reply));

/// The preview/apply request body the symmetric fixture pins.
function rigBody(source, overrides = {}) {
  return {
    anchors: source.anchors,
    links: source.links,
    slots: source.expected.slots,
    constraints: source.expected.constraints,
    ...overrides,
  };
}

const nodeById = (plan) => new Map(plan.nodes.map((node) => [node.id, node]));
const documentNode = (document, id) => document.skeleton.nodes.find((node) => node.id === id);

describe("standalone automatic rig from landmarks", () => {
  let server;

  before(async () => {
    server = await openMcpServer();
  });

  after(async () => {
    await server.close();
  });

  beforeEach(async () => {
    const opened = await server.call("animator_open", { content: BASE_TEXT });
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
  });

  async function snapshot() {
    const state = await server.call("animator_inspect", { mode: "snapshot" });
    assert.equal(state.ok, true);
    return state;
  }

  test("symmetric preview plans the fixture and writes nothing", async () => {
    const before = await snapshot();
    const reply = await server.call("animator_rig", {
      operation: "preview",
      ...rigBody(SYMMETRIC),
    });
    assert.equal(reply.ok, true);
    assert.equal(reply.revision, 0);

    const plan = reply.plan;
    const expected = SYMMETRIC.expected;
    assert.deepEqual(
      plan.nodes.map((node) => node.id),
      expected.create_order,
      "nodes are parent-first in request order",
    );
    const nodes = nodeById(plan);
    for (const id of expected.create_order) {
      const node = nodes.get(id);
      assert.equal(node.parent, expected.parents[id], `${id} parent`);
      assert.deepEqual(node.pivot, expected.pivots[id], `${id} pivot`);
      assert.equal(node.length, expected.lengths[id], `${id} length`);
      assert.equal(node.action, "create", `${id} action`);
      assert.equal(node.selected, true, `${id} selected`);
      assert.equal(node.inferred_parent, false, `${id} confirmed parent`);
      const parentPivot = expected.pivots[expected.parents[id]];
      if (parentPivot !== undefined) {
        assert.deepEqual(
          node.rest.translation,
          { x: expected.pivots[id].x - parentPivot.x, y: expected.pivots[id].y - parentPivot.y },
          `${id} local rest translation`,
        );
      }
      assert.deepEqual(node.rest.scale, { x: 1, y: 1 }, `${id} scale`);
      assert.equal(node.rest.rotation_rad, 0, `${id} rotation`);
    }

    assert.deepEqual(plan.slot_bindings, expected.slots);
    assert.equal(plan.constraints.length, 1);
    assert.equal(plan.constraints[0].id, "arm_l_ik");
    assert.equal(plan.constraints[0].action, "create");
    assert.deepEqual(plan.constraints[0].kind, expected.constraints[0].kind);
    assert.deepEqual(plan.omissions, []);

    const after = await snapshot();
    assert.deepEqual(after.document, before.document, "a preview never writes");
    assert.equal(after.revision, 0, "a preview never bumps the revision");
    assert.ok(
      textOf(await server.call("animator_rig", { operation: "preview", ...rigBody(SYMMETRIC) }))
        .length < REPLY_BOUND_BYTES,
      "one preview reply stays bounded",
    );
  });

  test("omitting links infers every parent from the role vocabulary", async () => {
    const reply = await server.call("animator_rig", {
      operation: "preview",
      ...rigBody(SYMMETRIC, { links: undefined }),
    });
    assert.equal(reply.ok, true);
    const nodes = nodeById(reply.plan);
    for (const id of SYMMETRIC.expected.create_order) {
      assert.equal(nodes.get(id).parent, SYMMETRIC.expected.parents[id], `${id} inferred parent`);
      assert.equal(nodes.get(id).inferred_parent, true, `${id} is marked inferred`);
    }
    assert.deepEqual(
      reply.plan.nodes.map((node) => node.id),
      SYMMETRIC.expected.create_order,
      "inference keeps the parent-first order",
    );
  });

  test("one apply is one revision and one undo", async () => {
    const before = await snapshot();
    const preview = await server.call("animator_rig", {
      operation: "preview",
      ...rigBody(SYMMETRIC),
    });
    const applied = await server.call("animator_rig", {
      operation: "apply",
      base_revision: preview.revision,
      ...rigBody(SYMMETRIC),
    });
    assert.equal(applied.ok, true);
    assert.equal(applied.revision, 1);
    assert.deepEqual(applied.plan, preview.plan, "apply re-plans the same result");

    const written = await snapshot();
    assert.equal(written.revision, 1);
    const forearm = documentNode(written.document, "forearm_l");
    assert.equal(forearm.parent, "arm_l");
    const hand = documentNode(written.document, "hand_l");
    assert.equal(hand.parent, "forearm_l");
    assert.equal(hand.length, SYMMETRIC.expected.lengths.hand_l);
    const slot = written.document.slots.find((entry) => entry.id === "body_slot");
    assert.equal(slot.bone, "torso");
    assert.ok(
      written.document.constraints.some((entry) => entry.id === "arm_l_ik"),
      "the optional IK constraint is written in the same batch",
    );

    const undone = await server.call("animator_undo", { base_revision: 1 });
    assert.equal(undone.ok, true);
    const restored = await snapshot();
    assert.deepEqual(restored.document, before.document, "one undo removes the whole rig");

    const redone = await server.call("animator_redo", { base_revision: undone.revision });
    assert.equal(redone.ok, true);
    assert.ok(documentNode((await snapshot()).document, "hand_l"));
  });

  test("an asymmetric run keeps the surviving chains and drops the missing IK", async () => {
    const reply = await server.call("animator_rig", {
      operation: "preview",
      ...rigBody(ASYMMETRIC, {
        constraints: [
          ...ASYMMETRIC.expected.constraints,
          ...ASYMMETRIC.expected.dropped_constraints,
        ],
      }),
    });
    assert.equal(reply.ok, true, "a missing limb is normal input, not an error");
    assert.deepEqual(
      reply.plan.nodes.map((node) => node.id),
      ASYMMETRIC.expected.create_order,
    );
    const planned = new Set(reply.plan.nodes.map((node) => node.id));
    for (const absent of ASYMMETRIC.expected.absent) {
      assert.equal(planned.has(absent), false, `${absent} must not be planned`);
    }
    assert.deepEqual(reply.plan.slot_bindings, ASYMMETRIC.expected.slots);
    assert.deepEqual(
      reply.plan.constraints.map((constraint) => constraint.id),
      ASYMMETRIC.expected.constraints.map((constraint) => constraint.id),
    );
    for (const dropped of ASYMMETRIC.expected.dropped_constraints) {
      assert.ok(
        reply.plan.omissions.some(
          (omission) =>
            omission.kind === "constraint" &&
            omission.id === dropped.id &&
            omission.reason === "missing_landmark",
        ),
        `${dropped.id} is reported as a missing-landmark omission`,
      );
    }
    assert.equal(reply.revision, 0);
  });

  test("a selection plans everything and writes only the named chain", async () => {
    const selected = ["arm_l"];
    const preview = await server.call("animator_rig", {
      operation: "preview",
      selection: selected,
      ...rigBody(SYMMETRIC),
    });
    assert.equal(preview.ok, true);
    assert.equal(preview.plan.nodes.length, SYMMETRIC.expected.create_order.length);
    const chosen = preview.plan.nodes
      .filter((node) => node.selected)
      .map((node) => node.id);
    // A selected root drags its ancestor path in so the apply can create every
    // parent it names; unrelated chains stay planned but unselected.
    assert.deepEqual(chosen, ["torso", "chest", "arm_l", "forearm_l", "hand_l"]);
    const omittedSlots = preview.plan.omissions.filter((omission) => omission.kind === "slot");
    assert.deepEqual(omittedSlots, [], "both bindings name selected bones");
    assert.deepEqual(preview.plan.slot_bindings, SYMMETRIC.expected.slots);

    const applied = await server.call("animator_rig", {
      operation: "apply",
      base_revision: preview.revision,
      selection: selected,
      ...rigBody(SYMMETRIC),
    });
    assert.equal(applied.ok, true);
    const written = await snapshot();
    for (const id of ["torso", "chest", "arm_l", "forearm_l", "hand_l"]) {
      assert.ok(documentNode(written.document, id), `${id} is written`);
    }
    for (const id of ["head", "leg_l", "foot_r", "arm_r"]) {
      assert.equal(documentNode(written.document, id), undefined, `${id} stays unwritten`);
    }
    assert.equal(
      written.document.slots.find((entry) => entry.id === "arm_slot").bone,
      "arm_l",
    );
    assert.equal(
      written.document.slots.find((entry) => entry.id === "body_slot").bone,
      "torso",
      "the selected ancestor chain is bound too",
    );
  });

  test("a stale base_revision writes nothing", async () => {
    const applied = await server.call("animator_rig", {
      operation: "apply",
      base_revision: 0,
      ...rigBody(SYMMETRIC),
    });
    assert.equal(applied.ok, true);
    const before = await snapshot();

    const reply = await server.callRaw("animator_rig", {
      operation: "apply",
      base_revision: 0,
      ...rigBody(SYMMETRIC),
    });
    assert.equal(reply.isError, true);
    const refused = envelopeOf(reply);
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "stale_revision");
    assert.equal(refused.error.expected, 0);
    assert.equal(refused.error.actual, before.revision);

    const after = await snapshot();
    assert.deepEqual(after.document, before.document);
    assert.equal(after.revision, before.revision);
  });

  test("a locked rerun preserves the correction and recomputes the child", async () => {
    const applied = await server.call("animator_rig", {
      operation: "apply",
      base_revision: 0,
      ...rigBody(SYMMETRIC),
    });
    assert.equal(applied.ok, true);
    const correction = LOCKED.corrections[0];
    const posed = await server.call("animator_apply", {
      base_revision: applied.revision,
      command: {
        type: "set_node_pose",
        node: correction.id,
        local: correction.rest,
        rest: correction.rest,
        length: correction.length,
        keep_world: false,
      },
    });
    assert.equal(posed.ok, true);

    const rerunAnchors = SYMMETRIC.anchors.map((anchor) =>
      anchor.id === "hand_l" ? { ...anchor, x: 56, y: 32 } : anchor,
    );
    const preview = await server.call("animator_rig", {
      operation: "preview",
      ...rigBody(SYMMETRIC, { anchors: rerunAnchors, locked: ["forearm_l"] }),
    });
    assert.equal(preview.ok, true);
    const nodes = nodeById(preview.plan);
    assert.equal(nodes.get("forearm_l").action, "preserve");
    assert.deepEqual(nodes.get("forearm_l").pivot, { x: 42, y: 32 });
    assert.equal(nodes.get("forearm_l").length, 24);
    assert.deepEqual(nodes.get("forearm_l").rest.translation, { x: 26, y: 0 });
    assert.deepEqual(nodes.get("hand_l").pivot, { x: 56, y: 32 });
    assert.deepEqual(nodes.get("hand_l").rest.translation, { x: 14, y: 0 });
    assert.equal(nodes.get("hand_l").length, 14);
    assert.ok(
      preview.plan.omissions.some(
        (omission) => omission.kind === "node" && omission.id === "forearm_l" && omission.reason === "locked",
      ),
      "the locked node is reported as preserved",
    );

    const rerun = await server.call("animator_rig", {
      operation: "apply",
      base_revision: preview.revision,
      ...rigBody(SYMMETRIC, { anchors: rerunAnchors, locked: ["forearm_l"] }),
    });
    assert.equal(rerun.ok, true);
    const written = await snapshot();
    assert.deepEqual(documentNode(written.document, "forearm_l").rest.translation, { x: 26, y: 0 });
    assert.equal(documentNode(written.document, "forearm_l").length, 24);
    assert.deepEqual(documentNode(written.document, "hand_l").rest.translation, { x: 14, y: 0 });
    assert.equal(documentNode(written.document, "hand_l").length, 14);
  });

  test("an empty selection is refused explicitly", async () => {
    const reply = await server.callRaw("animator_rig", {
      operation: "preview",
      selection: [],
      ...rigBody(SYMMETRIC),
    });
    assert.equal(reply.isError, true);
    const refused = envelopeOf(reply);
    assert.equal(refused.error.code, "invalid_argument");
    assert.match(refused.error.message, /selection must name at least one chain/);
    assert.equal(refused.revision, 0);
    assert.equal((await snapshot()).revision, 0);
  });

  test("malformed and oversized requests are refused before any write", async () => {
    const cases = [
      [{ operation: "preview" }, /missing field `anchors`/],
      [{ operation: "preview", anchors: [SYMMETRIC.anchors[0]], extra: true }, /unknown field `extra`/],
      [{ operation: "preview", anchors: {} }, /expected a sequence/],
      [
        { operation: "preview", anchors: Array.from({ length: 129 }, (_, index) => ({ id: `n${index}`, x: index, y: 0 })) },
        /at most 128 entries/,
      ],
      [{ operation: "preview", anchors: SYMMETRIC.anchors, links: "none" }, /expected a sequence/],
    ];
    for (const [args, pattern] of cases) {
      const reply = await server.callRaw("animator_rig", args);
      assert.equal(reply.isError, true, JSON.stringify(args).slice(0, 80));
      const refused = envelopeOf(reply);
      assert.equal(refused.error.code, "parse_error");
      assert.match(refused.error.message, pattern);
    }

    const missingRevision = await server.callRaw("animator_rig", {
      operation: "apply",
      ...rigBody(SYMMETRIC),
    });
    assert.equal(missingRevision.isError, true);
    assert.equal(envelopeOf(missingRevision).error.code, "invalid_argument");
    assert.match(envelopeOf(missingRevision).error.message, /apply requires base_revision/);

    const negativeRevision = await server.callRaw("animator_rig", {
      operation: "apply",
      base_revision: -1,
      ...rigBody(SYMMETRIC),
    });
    assert.equal(negativeRevision.isError, true);
    assert.equal(envelopeOf(negativeRevision).error.code, "parse_error");

    const after = await snapshot();
    assert.equal(after.revision, 0);
    assert.deepEqual(after.document, BASE);
  });

  // The Setup panel's real draft over the committed Orbit project: landmark
  // positions only, no links and no orientation. Applying it must not re-aim any
  // bone, so the forearm artwork that detached at 92 degrees stays authored.
  test("an Orbit panel apply keeps the authored rest pose and forearm orientation", async () => {
    const orbit = read(new URL("animator/editor/demo/orbit.json", REPO));
    const opened = await server.call("animator_open", { content: JSON.stringify(orbit) });
    assert.equal(opened.ok, true);
    const sample = async () =>
      (await server.call("animator_sample", { skin: orbit.default_skin, time_s: 0 })).sample;
    const before = await sample();
    const world = new Map(before.nodes.map((node) => [node.id, node.world]));
    const anchors = [];
    const seen = new Set();
    for (const slot of orbit.slots) {
      if (seen.has(slot.bone)) continue;
      seen.add(slot.bone);
      const origin = world.get(slot.bone);
      anchors.push({ id: slot.bone, x: origin.tx, y: origin.ty });
    }
    const preview = await server.call("animator_rig", { operation: "preview", anchors });
    assert.equal(preview.ok, true);
    const authored = (id) => documentNode(orbit, id).rest;
    for (const node of preview.plan.nodes) {
      assert.equal(node.action, "update", `${node.id} updates in place`);
      assert.ok(
        Math.abs(node.rest.rotation_rad - authored(node.id).rotation_rad) < 1e-12,
        `${node.id} keeps its authored ${authored(node.id).rotation_rad} rad rest rotation, got ${node.rest.rotation_rad}`,
      );
      assert.deepEqual(node.rest.scale, authored(node.id).scale, `${node.id} rest scale`);
    }
    const forearm = nodeById(preview.plan).get("forearm.R");
    assert.ok(
      Math.abs(forearm.rest.rotation_rad - 1.605702911834783) < 1e-12,
      `forearm.R keeps 1.6057 rad, got ${forearm.rest.rotation_rad}`,
    );
    assert.ok(
      Math.abs(forearm.rest.translation.y + 54) < 1e-9 && Math.abs(forearm.rest.translation.x) < 1e-9,
      `forearm.R keeps its (0, -54) link, got ${JSON.stringify(forearm.rest.translation)}`,
    );

    const applied = await server.call("animator_rig", {
      operation: "apply",
      base_revision: preview.revision,
      anchors,
    });
    assert.equal(applied.ok, true);
    const after = await sample();
    for (const node of before.nodes) {
      const now = after.nodes.find((entry) => entry.id === node.id);
      assert.ok(
        Math.abs(now.world.tx - node.world.tx) < 1e-9 && Math.abs(now.world.ty - node.world.ty) < 1e-9,
        `${node.id} keeps its rest origin`,
      );
      for (const key of ["m11", "m12", "m21", "m22"]) {
        assert.ok(
          Math.abs(now.world[key] - node.world[key]) < 1e-9,
          `${node.id} ${key} keeps its rest orientation`,
        );
      }
    }
    // Artwork hangs off its bone, so a preserved bone keeps its attachment
    // matrix: the 56.8 unit forearm shift the browser captures showed is zero.
    const drawn = (slot, list) => list.find((entry) => entry.slot === slot);
    for (const slot of before.drawables.map((entry) => entry.slot)) {
      const oldDraw = drawn(slot, before.drawables);
      const newDraw = drawn(slot, after.drawables);
      for (const key of ["tx", "ty", "m11", "m12", "m21", "m22"]) {
        assert.ok(
          Math.abs(newDraw.attachment_world[key] - oldDraw.attachment_world[key]) < 1e-9,
          `${slot} attachment ${key} stays authored`,
        );
      }
    }
  });
});
