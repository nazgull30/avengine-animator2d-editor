// Focused standalone MCP checks for the weighted path constraint surface.
//
// A weighted path is authored, patched and removed with the existing
// `add_constraint`, `update_constraint` and `delete_constraint` commands; its
// `kind` payload is the closed schema in `tools.json`. Driver bones are bound
// in bind-local coordinates, so the bind pose reproduces the authored curve.
//
// Run with: node --test animator/mcp/tests/standalone-weighted-path.mjs

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const CHAIN = ["mid", "tip"];

const node = (id, parent, x = 0) => ({
  id,
  name: id,
  parent,
  rest: { translation: { x, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  local: { translation: { x, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  length: 1,
});

const document = () => ({
  schema_version: 6,
  name: "weighted_path_mcp",
  units: { pixels_per_unit: 1 },
  default_skin: "default",
  skeleton: {
    nodes: [
      node("root", null),
      node("mid", "root"),
      node("tip", "mid", 1),
      node("d1", "root", 0.5),
      node("d2", "root", 1.5),
      node("d3", "root", 2.5),
      node("d4", "root", 3.5),
    ],
  },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  clips: [],
  layers: [],
  constraints: [],
});

const bound = (x, y, node, weight = 1) => ({ point: { x, y }, influences: [{ node, weight }] });
const free = (x, y) => ({ point: { x, y } });

const curve = () => ({
  start: bound(0, 0, "d1"),
  segments: [
    {
      kind: "cubic",
      control1: bound(1, 2, "d2"),
      control2: bound(2, 2, "d3"),
      to: bound(3, 0, "d4"),
    },
  ],
});

const weightedPath = (path = curve(), spacing = 1, start = 0) => ({
  kind: "weighted_path",
  chain: CHAIN,
  path,
  spacing,
  start,
});

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

const angleOf = (world) => Math.atan2(world.m12, world.m11);

describe("standalone weighted path constraint", () => {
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

  const sample = async () =>
    envelopeOf(await tools.call("animator_sample", { skin: "default", time_s: 0 }));

  const worlds = async () => {
    const { sample: pose } = await sample();
    const byId = new Map(pose.nodes.map((entry) => [entry.id, entry.world]));
    return CHAIN.map((id) => byId.get(id));
  };

  const add = (revision, kind) =>
    apply(revision, { type: "add_constraint", id: "weighted_pin", enabled: true, kind });

  test("the bind pose reproduces the authored curve", async () => {
    assert.deepEqual(await add(0, weightedPath()), { ok: true, revision: 1 });

    const [mid, tip] = await worlds();
    assert.deepEqual([mid.tx, mid.ty], [0, 0]);
    // The second joint advances one unit of arc length and stays on the curve.
    assert.ok(tip.tx > 0 && tip.tx < 1.5, `tip x ${tip.tx}`);
    assert.ok(tip.ty > 0, `tip y ${tip.ty}`);

    const authored = (await snapshot()).document.constraints[0];
    assert.equal(authored.kind.kind, "weighted_path");
    assert.equal(authored.kind.path.start.influences[0].node, "d1");
  });

  test("update_constraint re-seats the chain on the patched curve", async () => {
    assert.deepEqual(await add(0, weightedPath()), { ok: true, revision: 1 });
    assert.deepEqual(
      await apply(1, {
        type: "update_constraint",
        id: "weighted_pin",
        kind: weightedPath(
          {
            start: bound(1, 0, "d1"),
            segments: [curve().segments[0]],
          },
          1,
          0,
        ),
      }),
      { ok: true, revision: 2 },
    );
    const [mid] = await worlds();
    assert.deepEqual([mid.tx, mid.ty], [1, 0]);
  });

  test("a point shared between drivers normalizes to one", async () => {
    assert.deepEqual(
      await add(0, weightedPath({
        start: { point: { x: 0, y: 0 }, influences: [
          { node: "d1", weight: 0.5 },
          { node: "root", weight: 0.5 },
        ] },
        segments: [curve().segments[0]],
      })),
      { ok: true, revision: 1 },
    );
    const [mid] = await worlds();
    assert.deepEqual([mid.tx, mid.ty], [0, 0]);
  });

  test("invalid weights, references, cycles and spacing are refused without a revision", async () => {
    const cases = [
      [weightedPath({ ...curve(), start: { point: { x: 0, y: 0 }, influences: [
        { node: "d1", weight: 0.6 }, { node: "d2", weight: 0.6 }] } }), /sum to 1/],
      [weightedPath({ ...curve(), start: bound(0, 0, "ghost") }), /unknown node/],
      [weightedPath({ ...curve(), start: bound(0, 0, "mid") }), /chain member|descendant/],
      [weightedPath(curve(), 0, 0), /spacing: must be greater than zero/],
      [{ ...weightedPath(), chain: ["mid", "d1"] }, /must be contiguous/],
      [weightedPath({ start: free(1, 1), segments: [{ kind: "line", to: free(1, 1) }] }),
        /collapses to a single point/],
    ];
    for (const [kind, message] of cases) {
      const refused = JSON.parse(
        (await tools.call("animator_apply", {
          base_revision: 0,
          command: { type: "add_constraint", id: "weighted_pin", enabled: true, kind },
        })).content[0].text,
      );
      assert.equal(refused.ok, false, message.source);
      assert.equal(refused.revision, 0);
      assert.equal(refused.error.code, "invalid_document");
      assert.match(refused.error.message, message);
    }
    assert.deepEqual((await snapshot()).document.constraints, []);
  });

  test("delete_constraint releases the chain to its rest pose", async () => {
    assert.deepEqual(await add(0, weightedPath()), { ok: true, revision: 1 });
    assert.deepEqual(
      await apply(1, { type: "delete_constraint", id: "weighted_pin" }),
      { ok: true, revision: 2 },
    );
    assert.deepEqual((await snapshot()).document.constraints, []);
    const rest = await worlds();
    assert.deepEqual([rest[0].tx, rest[0].ty], [0, 0]);
    assert.deepEqual([rest[1].tx, rest[1].ty], [1, 0]);
    assert.ok(Math.abs(angleOf(rest[0])) < 1e-12);
  });

  test("undo, redo and reopen preserve the constraint and the sampled pose", async () => {
    assert.deepEqual(await add(0, weightedPath()), { ok: true, revision: 1 });
    const original = await worlds();

    const undone = envelopeOf(await tools.call("animator_undo", { base_revision: 1 }));
    assert.deepEqual(undone, { ok: true, revision: 2 });
    assert.deepEqual((await snapshot()).document.constraints, []);

    const redone = envelopeOf(await tools.call("animator_redo", { base_revision: 2 }));
    assert.deepEqual(redone, { ok: true, revision: 3 });
    assert.deepEqual(await worlds(), original);

    const saved = (await snapshot()).document;
    const reopened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(saved) }),
    );
    assert.equal(reopened.revision, 0);
    assert.equal(reopened.summary.constraint_count, 1);
    const pose = await sample();
    const reopenedWorlds = CHAIN.map(
      (id) => pose.sample.nodes.find((entry) => entry.id === id).world,
    );
    assert.deepEqual(reopenedWorlds, original);
  });

  test("chain_scale is authored, inspected and spans the sampled curve", async () => {
    assert.deepEqual(await add(0, weightedPath()), { ok: true, revision: 1 });
    const tangent = await worlds();

    assert.deepEqual(
      await apply(1, {
        type: "update_constraint",
        id: "weighted_pin",
        kind: { ...weightedPath(), mode: "chain_scale" },
      }),
      { ok: true, revision: 2 },
    );
    const authored = (await snapshot()).document.constraints[0];
    assert.equal(authored.kind.mode, "chain_scale");

    // Chain scale keeps each joint on the same sampled point as tangent mode,
    // and the first bone's sampled scale now spans the chord to the second.
    const scaled = await worlds();
    for (const [index, world] of tangent.entries()) {
      assert.ok(Math.abs(scaled[index].tx - world.tx) < 1e-9, `joint ${index} x`);
      assert.ok(Math.abs(scaled[index].ty - world.ty) < 1e-9, `joint ${index} y`);
    }
    const { sample: pose } = await sample();
    const mid = pose.nodes.find((entry) => entry.id === "mid");
    assert.ok(mid, "mid sampled");
    assert.notEqual(mid.local.scale.x, 1);
  });

  test("omitting the mode keeps tangent placement and an unknown mode is refused", async () => {
    assert.deepEqual(await add(0, weightedPath()), { ok: true, revision: 1 });
    const authored = (await snapshot()).document.constraints[0];
    assert.equal(authored.kind.mode, undefined);

    const refused = await tools.call("animator_apply", {
      base_revision: 1,
      command: { type: "add_constraint", id: "bad_mode", enabled: true,
        kind: { ...weightedPath(), mode: "stretch" } },
    });
    assert.equal(refused.isError, true);
    const body = JSON.parse(refused.content[0].text);
    assert.match(body.error.message, /mode|unknown variant/);
  });
});
