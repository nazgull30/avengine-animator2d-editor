// Focused standalone MCP checks for the schema v3 parameter driver surface.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store an agent reaches over this surface.
// A parameter driver needs no dedicated command: it is authored, reordered and
// removed with the existing `add_constraint`, `move_constraint`,
// `update_constraint` and `delete_constraint` commands, and its `kind` payload
// is the closed schema in `tools.json`.
//
// Coverage:
//
//   1. a keyed clip channel driving another local channel through the shared
//      sampling path, with untouched components left alone;
//   2. clamping at both ends of the driver range instead of extrapolating;
//   3. a two-hop chain resolving the same sample after `move_constraint`
//      reverses the stored order;
//   4. a cycle, a second writer and a self-drive refused as `invalid_document`
//      without writing a revision or changing the document;
//   5. undo and redo of the authored driver around the sampled pose;
//   6. a snapshot reopening to the same pose and constraint payload;
//   7. a v1 document upgraded to v3 by the driver, with v1 and v2 documents
//      without a driver left at their declared version.
//
// Run with: node --test animator/mcp/tests/standalone-parameter-driver.mjs

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const CHAIN = ["a", "b", "c"];

const node = (id, parent, x) => ({
  id,
  name: id,
  parent,
  rest: { translation: { x, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  local: { translation: { x, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  length: null,
});

/// A rig whose clip keys `a.rotation` from 0 to 1 rad over two seconds.
const document = (schema_version = 3) => ({
  schema_version,
  name: "parameter_driver_mcp",
  units: { pixels_per_unit: 1 },
  default_skin: "default",
  skeleton: { nodes: [node("a", null, 0), node("b", "a", 1), node("c", "b", 2)] },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  clips: [
    {
      id: "turn",
      name: "Turn",
      duration_s: 2,
      looping: false,
      mask: null,
      transform_tracks: [
        {
          node: "a",
          rotation: [
            { time_s: 0, value: 0, interpolation: { mode: "linear" } },
            { time_s: 2, value: 1, interpolation: { mode: "linear" } },
          ],
        },
      ],
    },
  ],
  layers: [],
  constraints: [],
});

/// `driver.driver_channel -> target.target_channel` over one linear range.
const driver = (id, driverId, driverChannel, targetId, targetChannel, from = -1, to = 1, targetFrom = 0, targetTo = 10) => ({
  kind: "parameter_driver",
  driver: driverId,
  driver_channel: driverChannel,
  driver_from: from,
  driver_to: to,
  target: targetId,
  target_channel: targetChannel,
  target_from: targetFrom,
  target_to: targetTo,
});

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

const closeTo = (actual, expected, tolerance, context) => {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${context}: expected ${expected}, got ${actual}`,
  );
};

describe("standalone parameter driver constraint", () => {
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

  const refused = async (baseRevision, command) =>
    JSON.parse(
      (
        await tools.call("animator_apply", {
          base_revision: baseRevision,
          command,
        })
      ).content[0].text,
    );

  const sampleAt = async (time_s) =>
    envelopeOf(await tools.call("animator_sample", { clip: "turn", skin: "default", time_s })).sample;

  const localAt = async (time_s, id) =>
    (await sampleAt(time_s)).nodes.find((entry) => entry.id === id).local;

  const add = (revision, id, kind) =>
    apply(revision, { type: "add_constraint", id, name: id, enabled: true, kind });

  test("a keyed clip channel drives another local channel", async () => {
    const added = await add(
      0,
      "a_to_b",
      driver("a_to_b", "a", "rotation", "b", "translation_x"),
    );
    assert.deepEqual(added, { ok: true, revision: 1 });

    // a.rotation runs 0 -> 1 rad, so 0.5 at the midpoint and 0.25 at a quarter.
    const mid = await localAt(1, "b");
    closeTo(mid.translation.x, 7.5, 1e-12, "mapped midpoint");
    // Untouched components and the driver's own channel keep their samples.
    closeTo(mid.translation.y, 0, 0, "untouched y");
    closeTo(mid.rotation_rad, 0, 0, "untouched rotation");
    closeTo((await localAt(1, "a")).rotation_rad, 0.5, 1e-12, "driver value");
    closeTo((await localAt(0.5, "b")).translation.x, 6.25, 1e-12, "quarter sample");
    closeTo((await localAt(0, "b")).translation.x, 5, 1e-12, "clip start");
  });

  test("the mapping clamps at both ends instead of extrapolating", async () => {
    const added = await add(
      0,
      "a_to_b",
      // The keyed value leaves 0.25..0.75 at both ends of the clip.
      driver("a_to_b", "a", "rotation", "b", "translation_x", 0.25, 0.75),
    );
    assert.deepEqual(added, { ok: true, revision: 1 });

    closeTo((await localAt(0, "b")).translation.x, 0, 0, "clamped low end");
    closeTo((await localAt(2, "b")).translation.x, 10, 0, "clamped high end");
    closeTo((await localAt(1, "b")).translation.x, 5, 1e-12, "inside the range");
  });

  test("a two-hop chain samples the same after move_constraint reverses it", async () => {
    assert.deepEqual(
      await add(0, "a_to_b", driver("a_to_b", "a", "rotation", "b", "translation_x")),
      { ok: true, revision: 1 },
    );
    assert.deepEqual(
      await add(
        1,
        "b_to_c",
        driver("b_to_c", "b", "translation_x", "c", "rotation", 0, 10, 0, -2),
      ),
      { ok: true, revision: 2 },
    );

    const forward = await sampleAt(1);
    // Closed form: a.rotation 0.5 -> b.x 7.5 -> c.rotation -1.5.
    closeTo(
      forward.nodes.find((entry) => entry.id === "c").local.rotation_rad,
      -1.5,
      1e-12,
      "second hop",
    );

    // `move_constraint` stores the consumer before its writer; dependency order
    // still resolves the writer first, so the whole sample is unchanged.
    assert.deepEqual(
      await apply(2, { type: "move_constraint", id: "b_to_c", direction: -1 }),
      { ok: true, revision: 3 },
    );
    const reversed = await sampleAt(1);
    assert.deepEqual(reversed.nodes, forward.nodes);
    assert.deepEqual(
      (await snapshot()).document.constraints.map((entry) => entry.id),
      ["b_to_c", "a_to_b"],
    );
  });

  test("a cycle, a second writer and a self-drive are refused without a revision", async () => {
    assert.deepEqual(
      await add(0, "a_to_b", driver("a_to_b", "a", "rotation", "b", "translation_x")),
      { ok: true, revision: 1 },
    );

    // Closing the chain a -> b -> c -> a would loop, so the whole batch is
    // refused and nothing is staged: the revision and document stay put.
    assert.deepEqual(
      await add(
        1,
        "b_to_c",
        driver("b_to_c", "b", "translation_x", "c", "rotation", 0, 10, 0, -2),
      ),
      { ok: true, revision: 2 },
    );
    const before = await snapshot();
    const cycle = await refused(2, {
      type: "add_constraint",
      id: "c_to_a",
      name: "c_to_a",
      enabled: true,
      kind: driver("c_to_a", "c", "rotation", "a", "rotation", -2, 0, -1, 1),
    });
    assert.equal(cycle.ok, false);
    assert.equal(cycle.revision, 2);
    assert.equal(cycle.error.code, "invalid_document");
    assert.match(cycle.error.message, /form a cycle/);
    assert.deepEqual(await snapshot(), before);

    const secondWriter = await refused(2, {
      type: "add_constraint",
      id: "a_to_b_again",
      name: "a_to_b_again",
      enabled: true,
      kind: driver("a_to_b_again", "a", "rotation", "b", "translation_x"),
    });
    assert.equal(secondWriter.ok, false);
    assert.equal(secondWriter.revision, 2);
    assert.equal(secondWriter.error.code, "invalid_document");
    assert.match(secondWriter.error.message, /already driven/);

    const selfDrive = await refused(2, {
      type: "add_constraint",
      id: "a_self",
      name: "a_self",
      enabled: true,
      kind: driver("a_self", "a", "rotation", "a", "rotation"),
    });
    assert.equal(selfDrive.ok, false);
    assert.equal(selfDrive.revision, 2);
    assert.equal(selfDrive.error.code, "invalid_document");
    assert.match(selfDrive.error.message, /cannot drive itself/);
    assert.deepEqual(await snapshot(), before);

    // A rejected write never enters history, so undo still targets revision 2.
    assert.deepEqual(
      envelopeOf(await tools.call("animator_undo", { base_revision: 2 })),
      { ok: true, revision: 3 },
    );
    assert.deepEqual(
      (await snapshot()).document.constraints.map((entry) => entry.id),
      ["a_to_b"],
    );
  });

  test("undo and redo restore the sampled driver pose", async () => {
    const plain = await sampleAt(1);
    assert.deepEqual(
      await add(0, "a_to_b", driver("a_to_b", "a", "rotation", "b", "translation_x")),
      { ok: true, revision: 1 },
    );
    const driven = await sampleAt(1);
    assert.notDeepEqual(driven.nodes, plain.nodes);

    assert.deepEqual(
      envelopeOf(await tools.call("animator_undo", { base_revision: 1 })),
      { ok: true, revision: 2 },
    );
    assert.deepEqual((await sampleAt(1)).nodes, plain.nodes);
    assert.deepEqual((await snapshot()).document.constraints, []);

    assert.deepEqual(
      envelopeOf(await tools.call("animator_redo", { base_revision: 2 })),
      { ok: true, revision: 3 },
    );
    assert.deepEqual((await sampleAt(1)).nodes, driven.nodes);
  });

  test("a snapshot round-trips the driver and keeps the sampled pose", async () => {
    assert.deepEqual(
      await add(0, "a_to_b", driver("a_to_b", "a", "rotation", "b", "translation_x")),
      { ok: true, revision: 1 },
    );
    const before = await sampleAt(1);
    const saved = (await snapshot()).document;

    const reopened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(saved) }),
    );
    assert.equal(reopened.revision, 0);
    assert.equal(reopened.summary.constraint_count, 1);
    assert.deepEqual((await sampleAt(1)).nodes, before.nodes);
    assert.deepEqual((await snapshot()).document.constraints, saved.constraints);
  });

  test("a driver upgrades a v1 or v2 document to v3 and leaves others alone", async () => {
    for (const version of [1, 2]) {
      const opened = envelopeOf(
        await tools.call("animator_open", { content: JSON.stringify(document(version)) }),
      );
      assert.equal(opened.ok, true);
      assert.equal(opened.summary.schema_version, version);
      assert.deepEqual(
        await add(0, "a_to_b", driver("a_to_b", "a", "rotation", "b", "translation_x")),
        { ok: true, revision: 1 },
      );
      const upgraded = await snapshot();
      assert.equal(upgraded.document.schema_version, 3);
      assert.equal(upgraded.document.constraints.length, 1);
      closeTo((await localAt(1, "b")).translation.x, 7.5, 1e-12, `v${version} upgrade`);
    }

    // A v2 document without a driver keeps its declared version and samples
    // exactly as before, so the gate only moves when the driver lands.
    const opened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(document(2)) }),
    );
    assert.equal(opened.summary.schema_version, 2);
    const untouched = await snapshot();
    assert.equal(untouched.document.schema_version, 2);
    assert.deepEqual(untouched.document.constraints, []);
    closeTo((await localAt(1, "a")).rotation_rad, 0.5, 1e-12, "v2 sample");
  });
});
