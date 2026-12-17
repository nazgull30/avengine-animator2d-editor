// Focused standalone MCP checks for user-defined contact and support points.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store and runtime an agent reaches over
// this surface. Points are authored and removed with the ordinary revisioned
// `animator_apply` commands, read back from `animator_inspect` snapshots and
// resolved to world positions through `animator_inspect` `contact_points` mode.
//
// Coverage:
//
//   1. base-pose and clip-time world queries resolve local offsets through the
//      node's full world matrix while leaving the revision unchanged;
//   2. set/replace/remove commands stay canonical, version-neutral, undoable
//      and atomic in a batch;
//   3. malformed requests, unpaired clip/time, unknown fields, unknown nodes
//      and unknown points return stable error codes without writing.
//
// Run with: node --test animator/mcp/tests/standalone-contact-points.mjs

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const DOCUMENT = {
  schema_version: 1,
  name: "contact_points_mcp",
  units: { pixels_per_unit: 1.0 },
  skeleton: {
    nodes: [
      {
        id: "root",
        name: "Root",
        parent: null,
        rest: {
          translation: { x: 10.0, y: 20.0 },
          rotation_rad: 0.0,
          scale: { x: 2.0, y: 3.0 },
        },
        local: {
          translation: { x: 10.0, y: 20.0 },
          rotation_rad: 0.0,
          scale: { x: 2.0, y: 3.0 },
        },
        length: null,
      },
      {
        id: "child",
        name: "Child",
        parent: "root",
        rest: {
          translation: { x: 5.0, y: 0.0 },
          rotation_rad: 0.0,
          scale: { x: 1.0, y: 1.0 },
        },
        local: {
          translation: { x: 5.0, y: 0.0 },
          rotation_rad: 0.0,
          scale: { x: 1.0, y: 1.0 },
        },
        length: 1.0,
      },
    ],
  },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  default_skin: "default",
  layers: [
    { id: "base", name: "Base", visible: true, locked: false, mask: null },
  ],
  clips: [
    {
      id: "slide",
      name: "Slide",
      duration_s: 1.0,
      looping: false,
      transform_tracks: [
        {
          node: "root",
          translation: [
            { time_s: 0.0, value: { x: 10.0, y: 20.0 } },
            { time_s: 1.0, value: { x: 30.0, y: 20.0 } },
          ],
        },
      ],
    },
  ],
};

const bodyOf = (result) => JSON.parse(result.content[0].text);
const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return bodyOf(result);
};

describe("standalone contact and support points", () => {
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
      await tools.call("animator_open", { content: JSON.stringify(DOCUMENT) }),
    );
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
  });

  const snapshot = async () =>
    envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" }));

  const apply = async (baseRevision, command) =>
    bodyOf(await tools.call("animator_apply", { base_revision: baseRevision, command }));

  const pointsAt = async (args = {}) =>
    envelopeOf(
      await tools.call("animator_inspect", { mode: "contact_points", ...args }),
    );

  test("set, replace, remove, undo and redo stay revisioned and canonical", async () => {
    let result = await apply(0, {
      type: "set_contact_point",
      id: "toe.R",
      name: "Toe",
      node: "child",
      kind: "contact",
      local: { x: 2.0, y: -1.0 },
    });
    assert.deepEqual(result, { ok: true, revision: 1 });
    result = await apply(1, {
      type: "set_contact_point",
      id: "heel.R",
      node: "root",
      kind: "support",
      local: { x: 1.0, y: -1.0 },
    });
    assert.deepEqual(result, { ok: true, revision: 2 });
    let saved = (await snapshot()).document;
    assert.equal(saved.schema_version, 1);
    assert.deepEqual(saved.contact_points.map((entry) => entry.id), ["heel.R", "toe.R"]);
    assert.equal(saved.contact_points[0].name, undefined);

    result = await apply(2, {
      type: "set_contact_point",
      id: "heel.R",
      name: "Heel",
      node: "root",
      kind: "contact",
      local: { x: 0.0, y: 0.0 },
    });
    assert.deepEqual(result, { ok: true, revision: 3 });
    saved = (await snapshot()).document;
    assert.equal(saved.contact_points.length, 2);
    assert.equal(saved.contact_points[0].name, "Heel");
    assert.equal(saved.contact_points[0].kind, "contact");

    result = await apply(3, { type: "remove_contact_point", id: "toe.R" });
    assert.deepEqual(result, { ok: true, revision: 4 });
    saved = (await snapshot()).document;
    assert.deepEqual(saved.contact_points.map((entry) => entry.id), ["heel.R"]);

    assert.deepEqual(bodyOf(await tools.call("animator_undo", { base_revision: 4 })), {
      ok: true,
      revision: 5,
    });
    saved = (await snapshot()).document;
    assert.deepEqual(saved.contact_points.map((entry) => entry.id), ["heel.R", "toe.R"]);
    assert.deepEqual(bodyOf(await tools.call("animator_redo", { base_revision: 5 })), {
      ok: true,
      revision: 6,
    });
    saved = (await snapshot()).document;
    assert.deepEqual(saved.contact_points.map((entry) => entry.id), ["heel.R"]);
  });

  test("world queries resolve the authored and clip pose without writing", async () => {
    await apply(0, {
      type: "set_contact_point",
      id: "toe.R",
      name: "Toe",
      node: "child",
      kind: "contact",
      local: { x: 2.0, y: -1.0 },
    });
    await apply(1, {
      type: "set_contact_point",
      id: "heel.R",
      node: "root",
      kind: "support",
      local: { x: 1.0, y: -1.0 },
    });
    const before = await snapshot();

    const base = await pointsAt();
    assert.equal(base.ok, true);
    assert.equal(base.revision, 2);
    assert.equal(Object.hasOwn(base, "clip"), false);
    assert.equal(base.points.length, 2);
    // Root scale (2, 3) maps local (1, -1) to (12, 17).
    assert.deepEqual(base.points[0], {
      id: "heel.R",
      node: "root",
      kind: "support",
      local: { x: 1.0, y: -1.0 },
      world: { x: 12.0, y: 17.0 },
    });
    // Child origin (20, 20) plus scaled local (4, -3).
    assert.deepEqual(base.points[1].world, { x: 24.0, y: 17.0 });
    assert.equal(base.points[1].kind, "contact");

    const atClip = await pointsAt({ clip: "slide", time_s: 0.5 });
    assert.equal(atClip.ok, true);
    assert.equal(atClip.revision, 2);
    assert.equal(atClip.clip, "slide");
    assert.equal(atClip.time_s, 0.5);
    // Root translates to x=20 at t=0.5, so heel world is (22, 17).
    assert.deepEqual(atClip.points[0].world, { x: 22.0, y: 17.0 });

    // Read-only: snapshot and revision are unchanged.
    assert.deepEqual(await snapshot(), before);
  });

  test("invalid requests and edits fail without writing a revision", async () => {
    const unpaired = bodyOf(
      await tools.call("animator_inspect", { mode: "contact_points", clip: "slide" }),
    );
    assert.equal(unpaired.ok, false);
    assert.equal(unpaired.error.code, "invalid_argument");
    assert.equal(unpaired.revision, 0);
    const unpairedTime = bodyOf(
      await tools.call("animator_inspect", { mode: "contact_points", time_s: 0.5 }),
    );
    assert.equal(unpairedTime.error.code, "invalid_argument");
    const unknownField = bodyOf(
      await tools.call("animator_inspect", { mode: "contact_points", node: "root" }),
    );
    assert.equal(unknownField.ok, false, "cross-mode inspect fields stay closed");
    assert.equal(unknownField.error.code, "parse_error");
    assert.match(unknownField.error.message, /unknown field `node`/);

    const unknownNode = await apply(0, {
      type: "set_contact_point",
      id: "ghost",
      node: "missing",
      kind: "contact",
      local: { x: 0.0, y: 0.0 },
    });
    assert.equal(unknownNode.ok, false);
    assert.equal(unknownNode.error.code, "unknown_id");
    assert.equal(unknownNode.revision, 0);

    const parsed = await apply(0, {
      type: "set_contact_point",
      id: "toe.R",
      node: "root",
      kind: "pin",
      local: { x: 0.0, y: 0.0 },
    });
    assert.equal(parsed.ok, false);
    assert.equal(parsed.error.code, "parse_error");

    const missing = await apply(0, {
      type: "remove_contact_point",
      id: "toe.R",
    });
    assert.equal(missing.error.code, "unknown_id");

    // A failing batch rolls back its earlier point edit and keeps history.
    const batch = await apply(0, {
      type: "batch",
      commands: [
        {
          type: "set_contact_point",
          id: "toe.R",
          node: "child",
          kind: "contact",
          local: { x: 0.0, y: 0.0 },
        },
        { type: "remove_contact_point", id: "missing" },
      ],
    });
    assert.equal(batch.error.code, "unknown_id");
    assert.equal(batch.revision, 0);
    const saved = (await snapshot()).document;
    assert.equal(saved.contact_points, undefined);
    const undo = bodyOf(await tools.call("animator_undo", { base_revision: 0 }));
    assert.equal(undo.error.message, "nothing to undo");
  });
});
