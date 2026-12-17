// Focused standalone MCP checks for the bone path constraint surface.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store an agent reaches over this surface.
// BonePath needs no dedicated command: it is authored, patched and removed with
// the existing `add_constraint`, `update_constraint` and `delete_constraint`
// commands, and its `kind` payload is the closed schema in `tools.json`.
//
// Coverage:
//
//   1. an open path placing joint i at start + i * spacing, with clamping past
//      the end, then `update_constraint` changing spacing and start;
//   2. a closed path wrapping distances with `rem_euclid`, including a corner
//      tangent;
//   3. invalid spacing, chains, starts and paths refused as `invalid_document`
//      without writing a revision;
//   4. `delete_constraint` releasing the chain back to its rest pose;
//   5. undo, redo and a reopen round-trip preserving the constraint and pose.
//
// Run with: node --test animator/mcp/tests/standalone-bone-path.mjs

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const CHAIN = ["root", "mid", "tip"];

const node = (id, parent) => ({
  id,
  name: id,
  parent,
  rest: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  local: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  length: 1,
});

/// A schema v2 rig with a three-joint contiguous chain and no authored motion.
const document = () => ({
  schema_version: 2,
  name: "bone_path_mcp",
  units: { pixels_per_unit: 1 },
  default_skin: "default",
  skeleton: { nodes: [node("root", null), node("mid", "root"), node("tip", "mid")] },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  clips: [],
  layers: [],
  constraints: [],
});

/// An open three-unit line along +X.
const openPath = () => ({
  start: { x: 0, y: 0 },
  segments: [{ kind: "line", to: { x: 3, y: 0 } }],
});

/// A closed square of perimeter eight; the closing edge is implicit.
const closedPath = () => ({
  start: { x: 0, y: 0 },
  segments: [
    { kind: "line", to: { x: 2, y: 0 } },
    { kind: "line", to: { x: 2, y: 2 } },
    { kind: "line", to: { x: 0, y: 2 } },
  ],
  closed: true,
});

const bonePath = (path, spacing, start) => ({
  kind: "bone_path",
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

describe("standalone bone path constraint", () => {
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
    apply(revision, { type: "add_constraint", id: "path_pin", enabled: true, kind });

  test("an open path pins start + i * spacing and clamps past the end", async () => {
    assert.deepEqual(await add(0, bonePath(openPath(), 1, 0.5)), { ok: true, revision: 1 });

    const [root, mid, tip] = await worlds();
    assert.deepEqual([root.tx, root.ty], [0.5, 0]);
    assert.deepEqual([mid.tx, mid.ty], [1.5, 0]);
    assert.deepEqual([tip.tx, tip.ty], [2.5, 0]);
    for (const world of [root, mid, tip]) assert.ok(Math.abs(angleOf(world)) < 1e-12);

    // `update_constraint` replaces the serialized `kind`, so the whole bone
    // path travels again; the last two joints clamp onto the open end at x = 3.
    assert.deepEqual(
      await apply(1, {
        type: "update_constraint",
        id: "path_pin",
        kind: bonePath(openPath(), 1, 2),
      }),
      { ok: true, revision: 2 },
    );
    const [clampedRoot, clampedMid, clampedTip] = await worlds();
    assert.deepEqual([clampedRoot.tx, clampedRoot.ty], [2, 0]);
    assert.deepEqual([clampedMid.tx, clampedMid.ty], [3, 0]);
    assert.deepEqual([clampedTip.tx, clampedTip.ty], [3, 0]);
  });

  test("a closed path wraps distances and follows the corner tangent", async () => {
    assert.deepEqual(await add(0, bonePath(closedPath(), 1, 7.5)), { ok: true, revision: 1 });

    // 7.5 lies on the implicit closing edge going down; 8.5 wrapped to 0.5 and
    // 9.5 wrapped to 1.5 lie on the bottom edge going right.
    const [root, mid, tip] = await worlds();
    assert.deepEqual([root.tx, root.ty], [0, 0.5]);
    // `nearest_equivalent` keeps the authored rotation when the tangent and
    // the rest rotation differ by exactly a half turn, so the sign of the
    // vertical tangent is a tie; the alignment magnitude is not.
    assert.ok(Math.abs(Math.abs(angleOf(root)) - Math.PI / 2) < 1e-12);
    assert.deepEqual([mid.tx, mid.ty].map((value) => Math.round(value * 1e12) / 1e12), [0.5, 0]);
    assert.ok(Math.abs(angleOf(mid)) < 1e-12);
    assert.deepEqual([tip.tx, tip.ty].map((value) => Math.round(value * 1e12) / 1e12), [1.5, 0]);
    assert.ok(Math.abs(angleOf(tip)) < 1e-12);
  });

  test("invalid spacing, chains and paths are refused without a revision", async () => {
    const cases = [
      [bonePath(openPath(), 0, 0), /spacing: must be greater than zero/],
      [{ ...bonePath(openPath(), 1, 0), chain: [] }, /chain must not be empty/],
      [{ ...bonePath(openPath(), 1, 0), chain: ["root", "tip"] }, /must be contiguous/],
      [
        bonePath({ start: { x: 1, y: 1 }, segments: [{ kind: "line", to: { x: 1, y: 1 } }] }, 1, 0),
        /collapses to a single point/,
      ],
      [
        bonePath({ start: { x: 0, y: 0 }, segments: [] }, 1, 0),
        /segments must not be empty/,
      ],
    ];
    for (const [kind, message] of cases) {
      const refused = JSON.parse(
        (await tools.call("animator_apply", {
          base_revision: 0,
          command: { type: "add_constraint", id: "path_pin", enabled: true, kind },
        })).content[0].text,
      );
      assert.equal(refused.ok, false, message.source);
      assert.equal(refused.revision, 0);
      assert.equal(refused.error.code, "invalid_document");
      assert.match(refused.error.message, message);
    }

    // Nothing was staged, so undo still has no history entry.
    const undo = JSON.parse(
      (await tools.call("animator_undo", { base_revision: 0 })).content[0].text,
    );
    assert.equal(undo.error.code, "invalid_argument");
    assert.equal(undo.error.message, "nothing to undo");
    assert.deepEqual((await snapshot()).document.constraints, []);
  });

  test("delete_constraint releases the chain to its rest pose", async () => {
    assert.deepEqual(await add(0, bonePath(openPath(), 1, 0.5)), { ok: true, revision: 1 });
    assert.deepEqual(
      await apply(1, { type: "delete_constraint", id: "path_pin" }),
      { ok: true, revision: 2 },
    );

    assert.deepEqual((await snapshot()).document.constraints, []);
    for (const world of await worlds()) {
      assert.deepEqual([world.tx, world.ty], [0, 0]);
      assert.ok(Math.abs(angleOf(world)) < 1e-12);
    }
  });

  test("undo, redo and reopen preserve the constraint and the sampled pose", async () => {
    assert.deepEqual(await add(0, bonePath(openPath(), 1, 0.5)), { ok: true, revision: 1 });
    const original = await worlds();

    const undone = envelopeOf(await tools.call("animator_undo", { base_revision: 1 }));
    assert.deepEqual(undone, { ok: true, revision: 2 });
    assert.deepEqual((await snapshot()).document.constraints, []);

    const redone = envelopeOf(await tools.call("animator_redo", { base_revision: 2 }));
    assert.deepEqual(redone, { ok: true, revision: 3 });
    assert.deepEqual(await worlds(), original);
    assert.equal((await snapshot()).document.constraints.length, 1);

    // A snapshot round-trips through `animator_open` and still pins the chain.
    const saved = (await snapshot()).document;
    const reopened = envelopeOf(await tools.call("animator_open", { content: JSON.stringify(saved) }));
    assert.equal(reopened.revision, 0);
    assert.equal(reopened.summary.constraint_count, 1);
    const pose = await sample();
    assert.equal(pose.revision, 0);
    const reopenedWorlds = CHAIN.map(
      (id) => pose.sample.nodes.find((entry) => entry.id === id).world,
    );
    assert.deepEqual(reopenedWorlds, original);
  });
});
