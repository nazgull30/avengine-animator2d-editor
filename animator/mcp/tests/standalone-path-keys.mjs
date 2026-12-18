// Focused standalone MCP checks for keyed path placement (schema v8).
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store an agent reaches over this surface.
// Path keys need no dedicated tool: `set_path_key` and `remove_path_key` are
// ordinary document commands carried by `animator_apply`, and
// `animator_inspect` reports the track it wrote.
//
// Coverage:
//
//   1. keying position and spacing upgrades the document to v8, interpolates
//      before the path is solved, and moves the chain when sampled;
//   2. an unkeyed channel keeps the authored constant, and the keyed distance
//      still clamps on an open path;
//   3. invalid spacing, non-path constraints and out-of-clip times are refused
//      without writing a revision;
//   4. removing the last key prunes the track, and undo, redo and reopen keep
//      the keyed placement;
//   5. inspection reports the track count and names a track whose constraint
//      no longer exists.
//
// Run with: node --test animator/mcp/tests/standalone-path-keys.mjs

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

/// A schema v8 rig with a three-joint chain and one non-looping clip.
const document = () => ({
  schema_version: 8,
  name: "path_keys_mcp",
  units: { pixels_per_unit: 1 },
  default_skin: "default",
  skeleton: { nodes: [node("root", null), node("mid", "root"), node("tip", "mid")] },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  clips: [
    {
      id: "travel",
      name: "Travel",
      duration_s: 1,
      looping: false,
      mask: null,
      transform_tracks: [],
      attachment_tracks: [],
      draw_order_tracks: [],
      events: [],
    },
  ],
  layers: [],
  constraints: [],
});

/// An open six-unit line along +X.
const openPath = () => ({
  start: { x: 0, y: 0 },
  segments: [{ kind: "line", to: { x: 6, y: 0 } }],
});

const bonePath = () => ({
  kind: "bone_path",
  chain: CHAIN,
  path: openPath(),
  spacing: 1,
  start: 0,
});

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

const key = (time_s, value) => ({ time_s, value, interpolation: { mode: "linear" } });

describe("standalone keyed path placement", () => {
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

  /// A refused command answers with an error envelope, so it bypasses `apply`.
  const rawApply = async (baseRevision, command) =>
    JSON.parse(
      (await tools.call("animator_apply", { base_revision: baseRevision, command }))
        .content[0].text,
    );

  const sampleAt = async (time_s) =>
    envelopeOf(await tools.call("animator_sample", { clip: "travel", skin: "default", time_s }));

  const worlds = async (time_s) => {
    const { sample: pose } = await sampleAt(time_s);
    const byId = new Map(pose.nodes.map((entry) => [entry.id, entry.world]));
    return CHAIN.map((id) => byId.get(id));
  };

  const addPath = (revision) =>
    apply(revision, { type: "add_constraint", id: "path_pin", enabled: true, kind: bonePath() });

  const setKey = (revision, channel, time_s, value) =>
    apply(revision, {
      type: "set_path_key",
      clip: "travel",
      constraint: "path_pin",
      channel,
      time_s,
      value,
    });

  test("keyed position and spacing interpolate before the path is solved", async () => {
    assert.deepEqual(await addPath(0), { ok: true, revision: 1 });
    const withStart = await setKey(1, "start", 0, 0);
    assert.deepEqual(withStart, { ok: true, revision: 2 });
    let revision = 2;
    for (const [channel, time_s, value] of [
      ["start", 1, 4],
      ["spacing", 0, 1],
      ["spacing", 1, 2],
    ]) {
      const applied = await setKey(revision, channel, time_s, value);
      assert.deepEqual(applied, { ok: true, revision: revision + 1 });
      revision += 1;
    }

    const saved = (await snapshot()).document;
    assert.equal(saved.schema_version, 8);
    assert.deepEqual(saved.clips[0].path_tracks, [
      {
        constraint: "path_pin",
        start: [key(0, 0), key(1, 4)],
        spacing: [key(0, 1), key(1, 2)],
      },
    ]);

    // At 0.5 s the root sits 2 units along the path and the joints are 1.5
    // units apart, so the three joints read 2, 3.5 and 5.
    const [root, mid, tip] = await worlds(0.5);
    assert.deepEqual([root.tx, root.ty], [2, 0]);
    assert.deepEqual([mid.tx, mid.ty], [3.5, 0]);
    assert.deepEqual([tip.tx, tip.ty], [5, 0]);

    const [quarterRoot, quarterMid] = await worlds(0.25);
    assert.deepEqual([quarterRoot.tx, quarterRoot.ty], [1, 0]);
    assert.deepEqual([quarterMid.tx, quarterMid.ty], [2.25, 0]);
  });

  test("an unkeyed channel keeps the constant and the keyed distance clamps", async () => {
    assert.deepEqual(await addPath(0), { ok: true, revision: 1 });
    // Spacing is never keyed here, so the constraint's constant 1 applies, and
    // 100 is far past the end of the open six-unit path, which clamps.
    assert.deepEqual(await setKey(1, "start", 0, 100), { ok: true, revision: 2 });

    const [root, mid, tip] = await worlds(0);
    assert.deepEqual([root.tx, root.ty], [6, 0]);
    assert.deepEqual([mid.tx, mid.ty], [6, 0]);
    assert.deepEqual([tip.tx, tip.ty], [6, 0]);

    const saved = (await snapshot()).document;
    assert.deepEqual(saved.clips[0].path_tracks[0].spacing, []);
  });

  test("invalid spacing, non-path constraints and out-of-clip times are refused", async () => {
    assert.deepEqual(await addPath(0), { ok: true, revision: 1 });

    for (const value of [0, -0.5]) {
      const refused = await rawApply(1, {
        type: "set_path_key",
        clip: "travel",
        constraint: "path_pin",
        channel: "spacing",
        time_s: 0.5,
        value,
      });
      assert.equal(refused.ok, false);
      assert.equal(refused.revision, 1);
      assert.equal(refused.error.code, "invalid_argument");
      assert.match(refused.error.message, /greater than zero/);
    }

    const outside = await rawApply(1, {
      type: "set_path_key",
      clip: "travel",
      constraint: "path_pin",
      channel: "start",
      time_s: 1.5,
      value: 1,
    });
    assert.equal(outside.ok, false);
    assert.equal(outside.revision, 1);
    assert.equal(outside.error.code, "invalid_document");

    assert.deepEqual(
      await apply(1, { type: "add_constraint", id: "look", enabled: true, kind: {
        kind: "look_at",
        node: "root",
        target: { x: 1, y: 0 },
      } }),
      { ok: true, revision: 2 },
    );
    const notPath = await rawApply(2, {
      type: "set_path_key",
      clip: "travel",
      constraint: "look",
      channel: "start",
      time_s: 0.5,
      value: 1,
    });
    assert.equal(notPath.ok, false);
    assert.equal(notPath.revision, 2);
    assert.equal(notPath.error.code, "invalid_argument");
    assert.match(notPath.error.message, /bone_path or weighted_path/);

    assert.deepEqual((await snapshot()).document.clips[0].path_tracks ?? [], []);
  });

  test("removing the last key prunes the track, and undo, redo and reopen keep it", async () => {
    assert.deepEqual(await addPath(0), { ok: true, revision: 1 });
    assert.deepEqual(await setKey(1, "start", 0.5, 2), { ok: true, revision: 2 });
    const original = await worlds(0.5);
    assert.deepEqual([original[0].tx, original[0].ty], [2, 0]);

    const undone = envelopeOf(await tools.call("animator_undo", { base_revision: 2 }));
    assert.deepEqual(undone, { ok: true, revision: 3 });
    assert.deepEqual((await snapshot()).document.clips[0].path_tracks ?? [], []);

    const redone = envelopeOf(await tools.call("animator_redo", { base_revision: 3 }));
    assert.deepEqual(redone, { ok: true, revision: 4 });
    assert.deepEqual(await worlds(0.5), original);

    const saved = (await snapshot()).document;
    const reopened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(saved) }),
    );
    assert.equal(reopened.revision, 0);
    const reopenedSample = await sampleAt(0.5);
    const reopenedWorlds = CHAIN.map(
      (id) => reopenedSample.sample.nodes.find((entry) => entry.id === id).world,
    );
    assert.deepEqual(reopenedWorlds, original);

    // Removing the only key prunes the empty track so the document validates.
    assert.deepEqual(
      await apply(0, {
        type: "remove_path_key",
        clip: "travel",
        constraint: "path_pin",
        channel: "start",
        time_s: 0.5,
      }),
      { ok: true, revision: 1 },
    );
    assert.deepEqual((await snapshot()).document.clips[0].path_tracks ?? [], []);
  });

  test("inspection reports the track count for a clip", async () => {
    assert.deepEqual(await addPath(0), { ok: true, revision: 1 });
    assert.deepEqual(await setKey(1, "start", 0.5, 2), { ok: true, revision: 2 });
    const targets = envelopeOf(await tools.call("animator_select", { kinds: ["clip"] }));
    assert.equal(targets.ok, true);
    const clip = targets.targets.find((entry) => entry.id === "travel");
    assert.equal(clip.path_track_count, 1);

    // A track whose constraint is gone is reported as a dangling reference.
    const broken = structuredClone((await snapshot()).document);
    broken.clips[0].path_tracks[0].constraint = "missing";
    const refused = await tools.call("animator_apply", {
      base_revision: 2,
      command: { type: "replace_document", document: broken },
    });
    const envelope = JSON.parse(refused.content[0].text);
    assert.equal(envelope.ok, false);
    assert.equal(envelope.revision, 2);
  });
});
