// Focused standalone MCP checks for keyed path knot and handle deformation
// (schema v8).
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store an agent reaches over this surface.
// Deformation needs no dedicated tool: `set_path_deform_key` and
// `remove_path_deform_key` are ordinary document commands carried by
// `animator_apply`, and `animator_select` reports the sparse key it wrote.
//
// Coverage:
//
//   1. a batch of knot and handle offsets is one atomic revision that changes
//      the sampled chain, and undo/redo reverse and replay it;
//   2. stepped interpolation is stored per key and an empty sparse key is a
//      keyed rest state;
//   3. out-of-range points, duplicate indices, non-path constraints and
//      out-of-clip times are refused without writing a revision;
//   4. removing every deformation key prunes the block and the track while
//      keyed start and spacing survive, and a save/reopen keeps both;
//   5. the compact read reports the deformation keys and the validator names a
//      binding that no longer matches the curve.
//
// Run with: node --test animator/mcp/tests/standalone-path-deform.mjs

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
  name: "path_deform_mcp",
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

/// One cubic curve with a start knot and two handles: four authored points.
const curvePath = () => ({
  start: { x: 0, y: 0 },
  segments: [
    {
      kind: "cubic",
      control1: { x: 1, y: 1 },
      control2: { x: 2, y: -1 },
      to: { x: 4, y: 0 },
    },
  ],
});

const bonePath = () => ({
  kind: "bone_path",
  chain: CHAIN,
  path: curvePath(),
  spacing: 1,
  start: 0,
});

const offset = (point, x, y) => ({ point, offset: { x, y } });

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

describe("standalone keyed path deformation", () => {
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

  const deformKey = (revision, time_s, offsets, interpolation) =>
    apply(revision, {
      type: "set_path_deform_key",
      clip: "travel",
      constraint: "path_pin",
      time_s,
      offsets,
      ...(interpolation ? { interpolation } : {}),
    });

  test("a batched knot and handle edit moves the chain and undoes as one step", async () => {
    assert.deepEqual(await addPath(0), { ok: true, revision: 1 });
    const placed = await apply(1, {
      type: "batch",
      commands: [
        { type: "set_path_key", clip: "travel", constraint: "path_pin", channel: "start", time_s: 0, value: 1.5 },
        {
          type: "set_path_key",
          clip: "travel",
          constraint: "path_pin",
          channel: "spacing",
          time_s: 0,
          value: 0.5,
        },
      ],
    });
    assert.deepEqual(placed, { ok: true, revision: 2 });
    const placement = await worlds(0);

    // The start knot and one handle move in the same batch, which is one
    // revision and therefore one undo step.
    const deformed = await apply(2, {
      type: "batch",
      commands: [
        {
          type: "set_path_deform_key",
          clip: "travel",
          constraint: "path_pin",
          time_s: 0,
          offsets: [offset(0, 0, 3)],
        },
        {
          type: "set_path_deform_key",
          clip: "travel",
          constraint: "path_pin",
          time_s: 0.5,
          offsets: [offset(1, 0, 2), offset(3, 0, 1)],
        },
      ],
    });
    assert.deepEqual(deformed, { ok: true, revision: 3 });
    const raised = await worlds(0);
    assert.ok(
      raised[0].ty > placement[0].ty + 0.5,
      `the deformed curve lifts the chain: ${JSON.stringify([raised[0], placement[0]])}`
    );

    // Assigning the same key time again replaces the offsets in place.
    const replaced = await deformKey(3, 0.5, [offset(1, 0, 2)]);
    assert.deepEqual(replaced, { ok: true, revision: 4 });
    assert.equal(
      (await snapshot()).document.clips[0].path_tracks[0].deform.keys.length,
      2
    );

    const undo = envelopeOf(await tools.call("animator_undo", { base_revision: 4 }));
    assert.equal(undo.revision, 5);
    const undone = await worlds(0);
    assert.deepEqual(undone, raised, "undo reverses only the replaced key");
    const redo = envelopeOf(await tools.call("animator_redo", { base_revision: 5 }));
    assert.equal(redo.revision, 6);
    const replayed = (await snapshot()).document.clips[0].path_tracks[0].deform.keys[1];
    assert.equal(replayed.offsets.length, 1, "redo replays the replacement");
  });

  test("stepped interpolation and an empty sparse key stay authored", async () => {
    assert.deepEqual(await addPath(0), { ok: true, revision: 1 });
    assert.deepEqual(await deformKey(1, 0, [offset(0, 0, 2)]), { ok: true, revision: 2 });
    assert.deepEqual(
      await deformKey(2, 0.5, [offset(1, 1, 0)], { mode: "stepped" }),
      { ok: true, revision: 3 },
    );
    assert.deepEqual(await deformKey(3, 1, []), { ok: true, revision: 4 });
    const track = (await snapshot()).document.clips[0].path_tracks[0];
    assert.equal(track.deform.keys.length, 3);
    assert.equal(track.deform.keys[1].interpolation.mode, "stepped");
    assert.deepEqual(track.deform.keys[2].offsets, []);
    assert.equal(track.deform.topology.points.length, 4);
  });

  test("invalid deformation is refused without writing a revision", async () => {
    assert.deepEqual(await addPath(0), { ok: true, revision: 1 });
    for (const offsets of [[offset(9, 0, 0)], [offset(1, 0, 0), offset(1, 1, 0)]]) {
      const envelope = await rawApply(1, {
        type: "set_path_deform_key",
        clip: "travel",
        constraint: "path_pin",
        time_s: 0.5,
        offsets,
      });
      assert.equal(envelope.ok, false);
      assert.equal(envelope.revision, 1);
      assert.equal(envelope.error.code, "invalid_argument");
    }
    const beyond = await rawApply(1, {
      type: "set_path_deform_key",
      clip: "travel",
      constraint: "path_pin",
      time_s: 9,
      offsets: [offset(0, 0, 0)],
    });
    assert.equal(beyond.ok, false);
    assert.equal(beyond.revision, 1);
    const target = await rawApply(1, {
      type: "add_constraint",
      id: "look",
      enabled: true,
      kind: {
        kind: "look_at",
        node: "mid",
        target: { x: 1, y: 0 },
        offset_rad: 0,
        max_angle_rad: null,
      },
    });
    assert.equal(target.ok, true);
    const wrongKind = await rawApply(target.revision, {
      type: "set_path_deform_key",
      clip: "travel",
      constraint: "look",
      time_s: 0.5,
      offsets: [],
    });
    assert.equal(wrongKind.ok, false);
    assert.equal(wrongKind.error.code, "invalid_argument");
    const unchanged = await snapshot();
    assert.equal(unchanged.document.clips[0].path_tracks, undefined);
  });

  test("removal keeps keyed placement and a save/reopen keeps both", async () => {
    assert.deepEqual(await addPath(0), { ok: true, revision: 1 });
    for (const command of [
      { type: "set_path_key", clip: "travel", constraint: "path_pin", channel: "start", time_s: 0, value: 1.5 },
      { type: "set_path_key", clip: "travel", constraint: "path_pin", channel: "spacing", time_s: 0, value: 0.5 },
      { type: "set_path_deform_key", clip: "travel", constraint: "path_pin", time_s: 0, offsets: [offset(0, 0, 2)] },
      { type: "set_path_deform_key", clip: "travel", constraint: "path_pin", time_s: 0.5, offsets: [offset(1, 1, 0)] },
    ]) {
      const result = await apply(store.revision(), command);
      assert.equal(result.ok, true, JSON.stringify(result));
    }
    const saved = await snapshot();
    const track = saved.document.clips[0].path_tracks[0];
    assert.equal(track.start.length, 1);
    assert.equal(track.spacing.length, 1);
    assert.equal(track.deform.keys.length, 2);

    // Reopen the exported document in a fresh session: both placement channels
    // and the sparse deformation survive.
    const exported = envelopeOf(await tools.call("animator_export", { format: "json" }));
    const reopened = await createStandalone();
    const opened = envelopeOf(await reopened.call("animator_open", { content: exported.document }));
    assert.equal(opened.ok, true);
    const reTrack = (await reopened.call("animator_inspect", { mode: "snapshot" }));
    const reDocument = JSON.parse(reTrack.content[0].text).document;
    await reopened.close();
    assert.deepEqual(reDocument.clips[0].path_tracks[0], track);

    const revision = store.revision();
    const removed = await apply(revision, {
      type: "remove_path_deform_key",
      clip: "travel",
      constraint: "path_pin",
      time_s: 0,
    });
    assert.equal(removed.ok, true);
    const removedLast = await apply(removed.revision, {
      type: "remove_path_deform_key",
      clip: "travel",
      constraint: "path_pin",
      time_s: 0.5,
    });
    assert.equal(removedLast.ok, true);
    const pruned = (await snapshot()).document.clips[0].path_tracks[0];
    assert.equal(pruned.deform, undefined);
    assert.equal(pruned.start.length, 1, "keyed position survives the removal");
    assert.equal(pruned.spacing.length, 1, "keyed spacing survives the removal");
  });

  test("the compact read reports the deformation and names a broken binding", async () => {
    assert.deepEqual(await addPath(0), { ok: true, revision: 1 });
    assert.deepEqual(await deformKey(1, 0.5, [offset(0, 0, 2), offset(3, 1, 0)]), {
      ok: true,
      revision: 2,
    });
    const targets = envelopeOf(await tools.call("animator_select", { kinds: ["clip"] }));
    const clip = targets.targets.find((entry) => entry.id === "travel");
    assert.equal(clip.path_tracks.length, 1);
    const summary = clip.path_tracks[0];
    assert.equal(summary.constraint, "path_pin");
    assert.deepEqual(summary.start_key_times, []);
    assert.equal(summary.deform.point_count, 4);
    assert.deepEqual(
      summary.deform.keys.map((key) => key.time_s),
      [0.5],
    );
    assert.deepEqual(
      summary.deform.keys[0].offsets.map((entry) => entry.point),
      [0, 3],
    );

    // A binding that no longer matches the curve is a validation violation.
    const broken = structuredClone((await snapshot()).document);
    broken.clips[0].path_tracks[0].deform.topology.points[0] = { x: 5, y: 5 };
    const refused = JSON.parse(
      (
        await tools.call("animator_apply", {
          base_revision: 2,
          command: { type: "replace_document", document: broken },
        })
      ).content[0].text,
    );
    assert.equal(refused.ok, false);
    assert.equal(refused.revision, 2);
  });
});
