// Focused standalone MCP checks for constraint evaluation order.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store an agent reaches over this surface.
// An agent authors, reorders and keys constraints with the existing
// `add_constraint`, `move_constraint` and `set_influence_key` commands, reads
// the stored order back from the `animator_inspect` snapshot, and measures the
// result through `animator_sample`.
//
// Coverage:
//
//   1. the snapshot lists constraints in evaluation order, and
//      `move_constraint` reverses the stored order and the sampled pose of two
//      constraints whose order is observable (a bone path and a transform);
//   2. a keyed per-clip influence blends the later constraint between its
//      solved and pre-solve pose at the authored keys;
//   3. a `parameter_driver` evaluates before the document-ordered stack even
//      when it is stored after a consumer, and `move_constraint` changes only
//      the stored order, not the sample;
//   4. a keyed influence weight applies to the driver before its consumer;
//   5. undo, redo and a snapshot reopen preserve the stored order and the
//      sampled pose.
//
// Run with: node --test animator/mcp/tests/standalone-constraint-order.mjs

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const CHAIN = ["root", "mid", "tip"];
const CLIP = "hold";
const DURATION = 2;

const node = (id, parent) => ({
  id,
  name: id,
  parent,
  rest: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  local: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  length: 1,
});

/// A schema v3 rig whose clip keys `root.rotation` from 0 to 1 rad.
const document = () => ({
  schema_version: 3,
  name: "constraint_order_mcp",
  units: { pixels_per_unit: 1 },
  default_skin: "default",
  skeleton: { nodes: [node("root", null), node("mid", "root"), node("tip", "mid")] },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  clips: [
    {
      id: CLIP,
      name: "Hold",
      duration_s: DURATION,
      looping: false,
      mask: null,
      transform_tracks: [
        {
          node: "root",
          translation: [],
          rotation: [
            { time_s: 0, value: 0, interpolation: { mode: "linear" } },
            { time_s: DURATION, value: 1, interpolation: { mode: "linear" } },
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

/// An open three-unit line along +X; every chain joint gets rotation zero.
const openPath = () => ({
  start: { x: 0, y: 0 },
  segments: [{ kind: "line", to: { x: 3, y: 0 } }],
});

const bonePath = () => ({
  kind: "bone_path",
  chain: CHAIN,
  path: openPath(),
  spacing: 1,
  start: 0,
});

/// Copy `mid`'s rotation onto `tip` with a half-radian offset. The runtime
/// applies the offset on the world side, so a solved tip reads -0.5 rad.
const copyRotation = () => ({
  kind: "transform",
  node: "tip",
  target: "mid",
  translation: false,
  rotation: true,
  scale: false,
  offset: {
    translation: { x: 0, y: 0 },
    rotation_rad: 0.5,
    scale: { x: 1, y: 1 },
  },
});

/// Map `root.rotation` (0..1) onto `mid.rotation` (0..2).
const rootToMid = () => ({
  kind: "parameter_driver",
  driver: "root",
  driver_channel: "rotation",
  driver_from: 0,
  driver_to: 1,
  target: "mid",
  target_channel: "rotation",
  target_from: 0,
  target_to: 2,
});

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

const angleOf = (world) => Math.atan2(world.m12, world.m11);

const closeTo = (actual, expected, tolerance, context) => {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${context}: expected ${expected}, got ${actual}`,
  );
};

describe("standalone constraint evaluation order", () => {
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

  const order = async () => (await snapshot()).document.constraints.map((entry) => entry.id);

  const apply = async (baseRevision, command) =>
    envelopeOf(await tools.call("animator_apply", { base_revision: baseRevision, command }));

  const add = (revision, id, kind) =>
    apply(revision, { type: "add_constraint", id, name: id, enabled: true, kind });

  const sampleAt = async (time_s) =>
    envelopeOf(
      await tools.call("animator_sample", { clip: CLIP, skin: "default", time_s }),
    ).sample;

  const tipAngle = async (time_s) => {
    const { nodes } = await sampleAt(time_s);
    return angleOf(nodes.find((entry) => entry.id === "tip").world);
  };

  const setInfluence = (revision, constraint, time_s, value) =>
    apply(revision, {
      type: "set_influence_key",
      clip: CLIP,
      constraint,
      time_s,
      value,
      interpolation: { mode: "linear" },
    });

  test("the snapshot reports evaluation order and move_constraint changes it", async () => {
    // The bone path pins the whole chain to rotation zero, then the transform
    // copies the solved mid rotation onto the tip with its offset.
    assert.deepEqual(await add(0, "path_pin", bonePath()), { ok: true, revision: 1 });
    assert.deepEqual(await add(1, "copy", copyRotation()), { ok: true, revision: 2 });
    assert.deepEqual(await order(), ["path_pin", "copy"]);
    closeTo(await tipAngle(0), -0.5, 1e-12, "transform after the path");

    // Moving the transform before the path makes the path overwrite it, so
    // both the stored order and the sampled pose change.
    assert.deepEqual(
      await apply(2, { type: "move_constraint", id: "copy", direction: -1 }),
      { ok: true, revision: 3 },
    );
    assert.deepEqual(await order(), ["copy", "path_pin"]);
    const angle = await tipAngle(0);
    assert.ok(Math.abs(angle) < 1e-12, `path overwrites the transform, got ${angle}`);

    // Moving it back restores the first order and pose exactly.
    assert.deepEqual(
      await apply(3, { type: "move_constraint", id: "copy", direction: 1 }),
      { ok: true, revision: 4 },
    );
    assert.deepEqual(await order(), ["path_pin", "copy"]);
    closeTo(await tipAngle(0), -0.5, 1e-12, "restored order");
  });

  test("a keyed influence blends the later constraint at its authored keys", async () => {
    assert.deepEqual(await add(0, "path_pin", bonePath()), { ok: true, revision: 1 });
    assert.deepEqual(await add(1, "copy", copyRotation()), { ok: true, revision: 2 });
    assert.deepEqual(await setInfluence(2, "copy", 0, 1), { ok: true, revision: 3 });
    assert.deepEqual(await setInfluence(3, "copy", DURATION, 0), { ok: true, revision: 4 });

    // Full influence at the first key, half at the midpoint, released at the
    // last key, all measured through the real sampler.
    closeTo(await tipAngle(0), -0.5, 1e-12, "full influence");
    closeTo(await tipAngle(DURATION / 2), -0.25, 1e-12, "half influence");
    const released = await tipAngle(DURATION);
    assert.ok(Math.abs(released) < 1e-12, `released pose, got ${released}`);

    const saved = (await snapshot()).document;
    assert.deepEqual(saved.clips[0].influence_tracks, [
      {
        constraint: "copy",
        keys: [
          { time_s: 0, value: 1, interpolation: { mode: "linear" } },
          { time_s: DURATION, value: 0, interpolation: { mode: "linear" } },
        ],
      },
    ]);
  });

  test("a driver evaluates before the stack regardless of its array position", async () => {
    // The consumer is stored first; the driver runs before the stack anyway,
    // so the transform reads the driven mid rotation.
    assert.deepEqual(await add(0, "copy", copyRotation()), { ok: true, revision: 1 });
    assert.deepEqual(await add(1, "drv", rootToMid()), { ok: true, revision: 2 });
    assert.deepEqual(await order(), ["copy", "drv"]);
    // t=1: root 0.5 rad -> mid 1 rad -> tip world -1.5 rad + offset -0.5.
    const driven = await tipAngle(1);
    closeTo(driven, -2, 1e-12, "driver before the stack");

    // Reversing the array changes the reported order but never the sample,
    // because drivers still resolve in dependency order before the stack.
    assert.deepEqual(
      await apply(2, { type: "move_constraint", id: "drv", direction: -1 }),
      { ok: true, revision: 3 },
    );
    assert.deepEqual(await order(), ["drv", "copy"]);
    closeTo(await tipAngle(1), driven, 1e-12, "same sample after reorder");
  });

  test("a keyed influence weights the driver before its consumer", async () => {
    assert.deepEqual(await add(0, "copy", copyRotation()), { ok: true, revision: 1 });
    assert.deepEqual(await add(1, "drv", rootToMid()), { ok: true, revision: 2 });
    assert.deepEqual(await setInfluence(2, "drv", 0, 1), { ok: true, revision: 3 });
    assert.deepEqual(await setInfluence(3, "drv", DURATION, 0.5), { ok: true, revision: 4 });

    // t=2: root 1 rad, driver maps to 2 rad but the key halves it to 1 rad;
    // the transform still reads that blended value, so the tip reads -2.5.
    closeTo(await tipAngle(DURATION), -2.5, 1e-12, "weighted driver");
    // t=1: the interpolation puts the weight at 0.75, so the mapped 1 rad
    // becomes 0.75 rad and the transform's offset lands the tip on -1.75.
    closeTo(await tipAngle(1), -1.75, 1e-12, "interpolated driver weight");
  });

  test("undo, redo and reopen preserve order and the sampled pose", async () => {
    assert.deepEqual(await add(0, "path_pin", bonePath()), { ok: true, revision: 1 });
    assert.deepEqual(await add(1, "copy", copyRotation()), { ok: true, revision: 2 });
    assert.deepEqual(
      await apply(2, { type: "move_constraint", id: "copy", direction: -1 }),
      { ok: true, revision: 3 },
    );
    assert.deepEqual(await order(), ["copy", "path_pin"]);
    const reversed = await tipAngle(0);

    assert.deepEqual(
      envelopeOf(await tools.call("animator_undo", { base_revision: 3 })),
      { ok: true, revision: 4 },
    );
    assert.deepEqual(await order(), ["path_pin", "copy"]);
    closeTo(await tipAngle(0), -0.5, 1e-12, "undo restores order and pose");

    assert.deepEqual(
      envelopeOf(await tools.call("animator_redo", { base_revision: 4 })),
      { ok: true, revision: 5 },
    );
    assert.deepEqual(await order(), ["copy", "path_pin"]);
    closeTo(await tipAngle(0), reversed, 1e-12, "redo restores order and pose");

    // A snapshot round-trips the array order and the pose through reopen.
    const saved = (await snapshot()).document;
    const reopened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(saved) }),
    );
    assert.equal(reopened.revision, 0);
    assert.deepEqual(await order(), ["copy", "path_pin"]);
    closeTo(await tipAngle(0), reversed, 1e-12, "reopened pose");
  });
});
