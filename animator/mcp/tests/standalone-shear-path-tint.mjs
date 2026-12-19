// Combined acceptance checks for shear, keyed path deformation and the
// two-color slot tint (schema v8).
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store, schema validator and runtime
// sampler over the envelopes a client receives. One `animator_apply` batch
// authors all three features at once, shear on an off-chain bone and on a
// constrained chain joint whose tangent solve must keep it, and the tests
// measure the response sizes, the sampled pose, undo/redo, a save and reopen,
// and document compatibility in both directions: a v1 document keeps its bytes
// and gains one minimum version per feature, and a v7 document refuses the v8
// path tracks.
//
// Run with: node --test animator/mcp/tests/standalone-shear-path-tint.mjs

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const CHAIN = ["root", "mid", "tip"];
const SLOT = "body";
const ATTACHMENT = "skin";
const CLIP = "wave";
const DURATION_S = 2;

const LIGHT_START = { r: 0.2, g: 0.4, b: 1, a: 1 };
const LIGHT_END = { r: 1, g: 0.25, b: 0.25, a: 1 };
const DARK_START = { r: 0, g: 0, b: 0.1, a: 1 };
const DARK_END = { r: 0.05, g: 0, b: 0.2, a: 1 };

const node = (id, parent, length = 1) => ({
  id,
  name: id,
  parent,
  rest: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  local: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  length,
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

/// A v8 rig with a three-joint chain, a separate `flap` bone that the path
/// never solves, and one slot carrying both tint ends.
const document = () => ({
  schema_version: 8,
  name: "combined_mcp",
  units: { pixels_per_unit: 1 },
  default_skin: "default",
  skeleton: {
    nodes: [...CHAIN.map((id, index) => node(id, index === 0 ? null : CHAIN[index - 1])), node("flap", "root")],
  },
  slots: [
    {
      id: SLOT,
      name: "Body",
      bone: "root",
      layer: "base",
      default_attachment: ATTACHMENT,
      draw_order: 0,
      tint: LIGHT_END,
      dark_tint: DARK_END,
    },
  ],
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [
        {
          slot: SLOT,
          attachments: [
            {
              id: ATTACHMENT,
              name: "Skin",
              pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
              kind: { kind: "image", asset: "hero_body", region: null, size: { x: 2, y: 2 } },
            },
          ],
        },
      ],
    },
  ],
  clips: [
    {
      id: CLIP,
      name: "Wave",
      duration_s: DURATION_S,
      looping: true,
      mask: null,
      transform_tracks: [],
      attachment_tracks: [],
      draw_order_tracks: [],
      events: [],
    },
  ],
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
  constraints: [],
});

/// A v1 document with the same rig, a bare slot and no v7 or v8 member.
const legacyDocument = () => {
  const doc = document();
  return {
    ...doc,
    schema_version: 1,
    name: "legacy_mcp",
    slots: [
      {
        id: SLOT,
        name: "Body",
        bone: "root",
        layer: "base",
        default_attachment: ATTACHMENT,
        draw_order: 0,
      },
    ],
    constraints: undefined,
  };
};

const pathConstraint = () => ({
  type: "add_constraint",
  id: "path_pin",
  enabled: true,
  kind: { kind: "bone_path", chain: CHAIN, path: curvePath(), spacing: 1, start: 0 },
});

const pathStartKey = (time_s, value) => ({
  type: "set_path_key",
  clip: CLIP,
  constraint: "path_pin",
  channel: "start",
  time_s,
  value,
});

const deformKey = (time_s, offsets) => ({
  type: "set_path_deform_key",
  clip: CLIP,
  constraint: "path_pin",
  time_s,
  offsets,
});

const shearKey = (target, time_s, value) => ({
  type: "set_keyframe",
  clip: CLIP,
  node: target,
  channel: "shear",
  time_s,
  value,
  interpolation: { mode: "linear" },
});

const colorKey = (layer, time_s, color) => ({
  type: "set_slot_color_key",
  clip: CLIP,
  slot: SLOT,
  layer,
  time_s,
  color,
});

/// The whole combined authoring run: one path constraint, its keyed start and
/// one sparse deformation, shear on both the off-chain bone and the chain's
/// middle joint, and both tint ends.
const combinedBatch = () => [
  pathConstraint(),
  pathStartKey(0, 0),
  pathStartKey(1.5, 3),
  deformKey(1, [{ point: 1, offset: { x: 0, y: 1 } }]),
  shearKey("flap", 0, { x: 0, y: 0 }),
  shearKey("flap", 1.5, { x: 0.4, y: -0.2 }),
  shearKey("mid", 0, { x: 0, y: 0 }),
  shearKey("mid", 1.5, { x: 0.3, y: 0.2 }),
  colorKey("light", 0, LIGHT_START),
  colorKey("light", 1.5, LIGHT_END),
  colorKey("dark", 0, DARK_START),
  colorKey("dark", 1.5, DARK_END),
];

/// The same batch without the mid shear, the reference the path solve must
/// keep the sheared chain joint's sample and tangent against.
const batchWithoutMidShear = () => combinedBatch().filter((command) => command.node !== "mid");

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
const bodyOf = (result) => JSON.parse(result.content[0].text);
const bytesOf = (result) => Buffer.byteLength(result.content[0].text, "utf8");

const close = (actual, expected, epsilon = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} is not within ${epsilon} of ${expected}`);

/// A parent world with the local shear rows `(1, x)` and `(y, 1)` composed the
/// way the runtime composes a node's own shear before its children.
const shearedWorld = (parent, x, y) => ({
  m11: parent.m11 + parent.m12 * y,
  m12: parent.m11 * x + parent.m12,
  m21: parent.m21 + parent.m22 * y,
  m22: parent.m21 * x + parent.m22,
  tx: parent.tx,
  ty: parent.ty,
});

const assertWorld = (actual, expected) => {
  for (const key of ["m11", "m12", "m21", "m22", "tx", "ty"]) close(actual[key], expected[key]);
};

describe("standalone shear, path deformation and two-color tint", () => {
  let tools;

  before(async () => {
    tools = composeTargets(await createStandalone());
  });

  after(async () => {
    await tools.close();
  });

  const open = async (document_body) => {
    const opened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(document_body) }),
    );
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
  };

  beforeEach(async () => {
    await open(document());
  });

  const apply = async (base_revision, command) =>
    envelopeOf(await tools.call("animator_apply", { base_revision, command }));

  const sample = async (time_s) =>
    envelopeOf(await tools.call("animator_sample", { clip: CLIP, skin: "default", time_s })).sample;

  const nodeOf = (pose, id) => pose.nodes.find((entry) => entry.id === id);

  const snapshot = async () =>
    envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" }));

  test("one batch authors shear, the path and both tint ends compactly", async () => {
    await apply(0, { type: "batch", commands: batchWithoutMidShear() });
    const shearFreeMid = nodeOf(await sample(0.75), "mid");
    await open(document());
    const applied = await tools.call("animator_apply", {
      base_revision: 0,
      command: { type: "batch", commands: combinedBatch() },
    });
    assert.deepEqual(bodyOf(applied), { ok: true, revision: 1 });
    const applyBytes = bytesOf(applied);
    assert.ok(applyBytes <= 64, `batch reply was ${applyBytes} bytes`);

    const middle = await sample(0.75);
    // The path never solves `flap`, so its authored shear survives the sample
    // and composes with the root the chain has already placed.
    assert.deepEqual(nodeOf(middle, "flap").local.shear, { x: 0.2, y: -0.1 });
    // The path solve keeps a constrained chain joint's own shear. It
    // compensates the tangent rotation for the slanted local X axis, so the
    // joint keeps the sample position and the world X direction of the
    // shear-free solve, while that column stretches by the authored shear
    // length and the Y column picks the shear up.
    const middleMid = nodeOf(middle, "mid");
    assert.deepEqual(middleMid.local.shear, { x: 0.15, y: 0.1 });
    for (const key of ["tx", "ty"]) close(middleMid.world[key], shearFreeMid.world[key]);
    close(
      Math.atan2(middleMid.world.m21, middleMid.world.m11),
      Math.atan2(shearFreeMid.world.m21, shearFreeMid.world.m11),
    );
    close(
      Math.hypot(middleMid.world.m11, middleMid.world.m21),
      Math.hypot(shearFreeMid.world.m11, shearFreeMid.world.m21) * Math.hypot(1, 0.1),
    );
    assert.notEqual(middleMid.world.m12, shearFreeMid.world.m12);
    // Both tint ends interpolate between their keys at the same time.
    for (const [channel, start, end] of [
      ["tint", LIGHT_START, LIGHT_END],
      ["dark_tint", DARK_START, DARK_END],
    ]) {
      const drawable = middle.drawables[0][channel];
      for (const key of ["r", "g", "b", "a"]) {
        close(drawable[key], start[key] + (end[key] - start[key]) * 0.5);
      }
    }

    const late = await sample(1.5);
    assert.deepEqual(nodeOf(late, "flap").local.shear, { x: 0.4, y: -0.2 });
    close(late.drawables[0].tint.r, LIGHT_END.r);
    close(late.drawables[0].dark_tint.b, DARK_END.b);

    // The path solve used to drop a chain joint's own shear; both the
    // off-chain bone and `mid` now carry the sampled shear.
    assert.deepEqual(nodeOf(late, "mid").local.shear, { x: 0.3, y: 0.2 });

    const selected = envelopeOf(
      await tools.call("animator_select", { kinds: ["clip"], ids: [CLIP] }),
    ).targets[0];
    assert.equal(selected.transform_track_count, 2);
    assert.equal(selected.color_track_count, 2);
    assert.equal(selected.dark_color_track_count, 1);
    assert.equal(selected.path_track_count, 1);
    assert.equal(selected.path_tracks[0].deform.keys.length, 1);

    const summary = await tools.call("animator_inspect", {});
    assert.equal(summary.isError, false);
    assert.ok(bytesOf(summary) <= 1024, `summary reply was ${bytesOf(summary)} bytes`);
    const sampleBytes = bytesOf(await tools.call("animator_sample", { clip: CLIP, skin: "default", time_s: 0.75 }));
    assert.ok(sampleBytes <= 4096, `one-time sample was ${sampleBytes} bytes`);
    const clipBytes = bytesOf(await tools.call("animator_select", { kinds: ["clip"], ids: [CLIP] }));
    assert.ok(clipBytes <= 2048, `clip page was ${clipBytes} bytes`);
  });

  test("the deformation key bends the chain and a removal restores it", async () => {
    await apply(0, pathConstraint());
    const placed = await sample(0);
    const bent = await tools.call("animator_apply", {
      base_revision: 1,
      command: deformKey(0, [{ point: 1, offset: { x: 0, y: 1 } }]),
    });
    assert.deepEqual(bodyOf(bent), { ok: true, revision: 2 });
    assert.ok(bytesOf(bent) <= 64, `deform reply was ${bytesOf(bent)} bytes`);

    const deformed = await sample(0);
    assert.notDeepEqual(nodeOf(deformed, "tip").world, nodeOf(placed, "tip").world);
    assert.notDeepEqual(nodeOf(deformed, "mid").world, nodeOf(placed, "mid").world);
    // The start knot stays pinned while the tangent it reports turns with the
    // handle that moved, so only its origin is unchanged.
    assert.deepEqual(
      [nodeOf(deformed, "root").world.tx, nodeOf(deformed, "root").world.ty],
      [nodeOf(placed, "root").world.tx, nodeOf(placed, "root").world.ty],
    );

    await apply(2, { type: "remove_path_deform_key", clip: CLIP, constraint: "path_pin", time_s: 0 });
    const restored = await sample(0);
    assert.deepEqual(nodeOf(restored, "tip").world, nodeOf(placed, "tip").world);
    const cleared = (await snapshot()).document.clips[0].path_tracks ?? [];
    assert.equal(cleared.length, 0);
  });

  test("undo and redo move the combined batch as one history step", async () => {
    const original = (await snapshot()).document;
    const originalPose = await sample(0.75);

    await apply(0, { type: "batch", commands: combinedBatch() });
    const editedPose = await sample(0.75);
    assert.notDeepEqual(editedPose, originalPose);

    const undone = await tools.call("animator_undo", { base_revision: 1 });
    assert.deepEqual(bodyOf(undone), { ok: true, revision: 2 });
    assert.ok(bytesOf(undone) <= 64, `undo reply was ${bytesOf(undone)} bytes`);
    assert.deepEqual((await snapshot()).document, original);
    assert.deepEqual(await sample(0.75), originalPose);

    const redone = await tools.call("animator_redo", { base_revision: 2 });
    assert.deepEqual(bodyOf(redone), { ok: true, revision: 3 });
    assert.deepEqual(await sample(0.75), editedPose);
  });

  test("the combined document saves and reopens with the same bytes and pose", async () => {
    await apply(0, { type: "batch", commands: combinedBatch() });
    const saved = (await snapshot()).document;
    const savedPose = await sample(0.75);

    const exported = envelopeOf(await tools.call("animator_export", { format: "ron" }));
    const ronBytes = Buffer.byteLength(exported.document, "utf8");
    assert.ok(ronBytes <= 32768, `RON export was ${ronBytes} bytes`);

    const reopened = envelopeOf(await tools.call("animator_open", { content: exported.document }));
    assert.equal(reopened.format, "ron");
    assert.equal(reopened.revision, 0);
    assert.deepEqual((await snapshot()).document, saved);
    assert.deepEqual(await sample(0.75), savedPose);

    const snapshotResult = await tools.call("animator_inspect", { mode: "snapshot" });
    assert.ok(bytesOf(snapshotResult) <= 8192, `snapshot reply was ${bytesOf(snapshotResult)} bytes`);
  });

  test("a legacy document keeps its bytes and gains one version per feature", async () => {
    await open(legacyDocument());
    const legacy = envelopeOf(await tools.call("animator_export", { format: "ron" }));
    assert.match(legacy.document, /schema_version: 1,/);
    for (const absent of ["shear", "tint", "path_tracks", "color_tracks"]) {
      assert.equal(legacy.document.includes(absent), false, `legacy export mentions ${absent}`);
    }
    const bare = (await snapshot()).document;
    assert.equal(bare.schema_version, 1);
    assert.equal(Object.hasOwn(bare.slots[0], "tint"), false);
    assert.equal(Object.hasOwn(bare.slots[0], "dark_tint"), false);

    // Shear is an ordinary fourth channel: it needs no version bump.
    await apply(0, shearKey("flap", 0.5, { x: 0.25, y: 0 }));
    assert.equal((await snapshot()).document.schema_version, 1);

    // A tint raises the document to v7, the first version that carries it.
    const tinted = await tools.call("animator_patch", {
      base_revision: 1,
      operations: [{ op: "update", kind: "slot", id: SLOT, fields: { tint: LIGHT_END } }],
    });
    assert.equal(tinted.isError, false, tinted.content[0].text);
    assert.equal((await snapshot()).document.schema_version, 7);

    // Path keys and their deformation raise it to v8.
    await apply(2, {
      type: "batch",
      commands: [
        pathConstraint(),
        pathStartKey(0.5, 2),
        deformKey(0.5, [{ point: 2, offset: { x: 0, y: 1 } }]),
        colorKey("dark", 0.5, DARK_END),
      ],
    });
    const upgraded = (await snapshot()).document;
    assert.equal(upgraded.schema_version, 8);
    assert.equal(upgraded.clips[0].path_tracks.length, 1);
    assert.equal(upgraded.clips[0].color_tracks.length, 1);

    const reopened = envelopeOf(await tools.call("animator_export", { format: "ron" }));
    assert.match(reopened.document, /schema_version: 8,/);
    const round = envelopeOf(await tools.call("animator_open", { content: reopened.document }));
    assert.equal(round.ok, true);
    assert.deepEqual((await snapshot()).document, upgraded);
  });

  test("a v7 document refuses the v8 path tracks", async () => {
    await apply(0, {
      type: "batch",
      commands: [pathConstraint(), pathStartKey(0.5, 2)],
    });
    const keyed = (await snapshot()).document;
    assert.equal(keyed.clips[0].path_tracks.length, 1);
    const refused = bodyOf(
      await tools.call("animator_open", {
        content: JSON.stringify({ ...keyed, schema_version: 7 }),
      }),
    );
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "invalid_document");
    assert.match(
      refused.error.message,
      /path_tracks.*schema_version 8 or newer/,
    );
  });
});
