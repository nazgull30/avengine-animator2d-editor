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
//      sampled pose;
//   6. `animator_inspect { mode: "order" }` reports the effective two-phase
//      order the sampler runs: an out-of-order multi-hop driver chain resolves
//      into a dependency-ordered pre-pass, two bone paths (open, then closed)
//      report their document order, a reorder moves only the stack and an
//      inspection never changes the revision.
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

/// Second hop: map `mid.rotation` (0..2) onto `tip.rotation` (0..-2).
const midToTip = () => ({
  kind: "parameter_driver",
  driver: "mid",
  driver_channel: "rotation",
  driver_from: 0,
  driver_to: 2,
  target: "tip",
  target_channel: "rotation",
  target_from: 0,
  target_to: -2,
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

  const localAngle = async (time_s, node) => {
    const { nodes } = await sampleAt(time_s);
    return nodes.find((entry) => entry.id === node).local.rotation_rad;
  };

  /// `animator_inspect` in its read-only order mode.
  const effectiveOrder = async () =>
    envelopeOf(await tools.call("animator_inspect", { mode: "order" }));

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

  test("inspect order reports an out-of-order multi-hop driver pre-pass", async () => {
    assert.deepEqual(await effectiveOrder(), {
      ok: true,
      revision: 0,
      order: { driver_prepass: [], constraint_stack: [] },
    });
    // Store the consumer before its writer: array order says midToTip first.
    assert.deepEqual(await add(0, "midToTip", midToTip()), { ok: true, revision: 1 });
    assert.deepEqual(await add(1, "rootToMid", rootToMid()), { ok: true, revision: 2 });
    assert.deepEqual(await order(), ["midToTip", "rootToMid"]);

    // The reported pre-pass is the dependency order the sampler runs, and the
    // stack is empty because both entries are drivers.
    assert.deepEqual(await effectiveOrder(), {
      ok: true,
      revision: 2,
      order: {
        driver_prepass: [
          { id: "rootToMid", document_index: 1, driver_depth: 0 },
          { id: "midToTip", document_index: 0, driver_depth: 1 },
        ],
        constraint_stack: [],
      },
    });
    // t=1: root 0.5 -> mid 1 -> tip -1, measured on the driven local.
    closeTo(await localAngle(1, "tip"), -1, 1e-12, "second hop");

    // Inspection is read-only: the revision stays put and the reported base is
    // still accepted by a later edit.
    assert.deepEqual(await effectiveOrder(), {
      ok: true,
      revision: 2,
      order: {
        driver_prepass: [
          { id: "rootToMid", document_index: 1, driver_depth: 0 },
          { id: "midToTip", document_index: 0, driver_depth: 1 },
        ],
        constraint_stack: [],
      },
    });
    assert.deepEqual(
      await apply(2, { type: "move_constraint", id: "rootToMid", direction: -1 }),
      { ok: true, revision: 3 },
    );

    // Reordering an array that now reads rootToMid, midToTip keeps the
    // pre-pass order and the sample, and only the reported positions change.
    const reordered = await effectiveOrder();
    assert.equal(reordered.revision, 3);
    assert.deepEqual(
      reordered.order.driver_prepass.map((step) => [step.id, step.document_index, step.driver_depth]),
      [
        ["rootToMid", 0, 0],
        ["midToTip", 1, 1],
      ],
    );
    closeTo(await localAngle(1, "tip"), -1, 1e-12, "reordered sample");
    // The store stayed valid for the edit above at the inspected revision.
    assert.deepEqual(await add(3, "pin", copyRotation()), { ok: true, revision: 4 });
    assert.deepEqual((await effectiveOrder()).order.constraint_stack, [
      { id: "pin", document_index: 2 },
    ]);
  });

  test("inspect order follows open then closed path storage and undo", async () => {
    const pin = (path) => ({ kind: "bone_path", chain: CHAIN, path, spacing: 1, start: 2 });
    assert.deepEqual(await add(0, "open_pin", pin(openPath())), { ok: true, revision: 1 });
    assert.deepEqual(await add(1, "closed_pin", pin(closedPath())), { ok: true, revision: 2 });

    // Both entries are stack entries in document order, so the closed path runs
    // last and its solved pose wins.
    assert.deepEqual((await effectiveOrder()).order, {
      driver_prepass: [],
      constraint_stack: [
        { id: "open_pin", document_index: 0 },
        { id: "closed_pin", document_index: 1 },
      ],
    });
    const closedWins = angleOf((await sampleAt(0)).nodes.find((entry) => entry.id === "root").world);
    // The closed square wraps to its corner tangent, so the root heads -Y.
    closeTo(closedWins, -Math.PI / 2, 1e-12, "closed path wins last");

    // Moving the closed path first swaps the reported stack and the pose.
    assert.deepEqual(
      await apply(2, { type: "move_constraint", id: "closed_pin", direction: -1 }),
      { ok: true, revision: 3 },
    );
    assert.deepEqual((await effectiveOrder()).order, {
      driver_prepass: [],
      constraint_stack: [
        { id: "closed_pin", document_index: 0 },
        { id: "open_pin", document_index: 1 },
      ],
    });
    const openWins = angleOf((await sampleAt(0)).nodes.find((entry) => entry.id === "root").world);
    // The open line along +X then wins, so the root heads +X.
    closeTo(openWins, 0, 1e-12, "open path wins last");
    assert.ok(
      Math.abs(closedWins - openWins) > 1e-6,
      `open and closed pins must differ, got ${closedWins} and ${openWins}`,
    );

    // Undo restores the reported order, redo restores the reordered one.
    assert.deepEqual(
      envelopeOf(await tools.call("animator_undo", { base_revision: 3 })),
      { ok: true, revision: 4 },
    );
    assert.deepEqual((await effectiveOrder()).order.constraint_stack, [
      { id: "open_pin", document_index: 0 },
      { id: "closed_pin", document_index: 1 },
    ]);
    assert.deepEqual(
      envelopeOf(await tools.call("animator_redo", { base_revision: 4 })),
      { ok: true, revision: 5 },
    );
    assert.deepEqual((await effectiveOrder()).order.constraint_stack, [
      { id: "closed_pin", document_index: 0 },
      { id: "open_pin", document_index: 1 },
    ]);
    assert.equal((await effectiveOrder()).revision, 5);
  });
});
