// Focused standalone MCP checks for per-slot RGBA tint and color keys.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store, schema validator and runtime
// sampler. A static tint and a keyed clip color are authored through
// `animator_patch` and `animator_apply`, inspected through `animator_select`
// and `animator_inspect`, and observed through `animator_sample`.
//
// Run with: node --test animator/mcp/tests/standalone-slot-color.mjs

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const SLOT = "body";
const ATTACHMENT = "skin";
const RED_HALF = { r: 1, g: 0, b: 0, a: 0.5 };

const node = (id, parent) => ({
  id,
  name: id,
  parent,
  rest: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  local: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  length: null,
});

const document = () => ({
  schema_version: 2,
  name: "slot_color_mcp",
  units: { pixels_per_unit: 1 },
  skeleton: { nodes: [node("root", null)] },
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
  default_skin: "default",
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
  clips: [
    {
      id: "idle",
      name: "Idle",
      duration_s: 1,
      looping: true,
      mask: null,
      transform_tracks: [],
      attachment_tracks: [],
      draw_order_tracks: [],
      events: [],
    },
  ],
});

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
const bodyOf = (result) => JSON.parse(result.content[0].text);

describe("standalone slot tint", () => {
  let tools;

  before(async () => {
    tools = composeTargets(await createStandalone());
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

  const patch = async (base_revision, operations) =>
    envelopeOf(await tools.call("animator_patch", { base_revision, operations }));
  const apply = async (base_revision, command) =>
    envelopeOf(await tools.call("animator_apply", { base_revision, command }));
  const sample = async (time_s = 0) =>
    envelopeOf(await tools.call("animator_sample", { clip: "idle", skin: "default", time_s })).sample;
  const snapshot = async () =>
    envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" })).document;
  const selectedSlot = async () => {
    const selected = envelopeOf(await tools.call("animator_select", { kinds: ["slot"] }));
    return selected.targets.find((target) => target.id === SLOT);
  };

  test("a patched tint upgrades the document and reaches the sample", async () => {
    const tinted = await patch(0, [
      { op: "update", kind: "slot", id: SLOT, fields: { tint: RED_HALF } },
    ]);
    assert.equal(tinted.ok, true);
    assert.equal(tinted.revision, 1);

    const saved = await snapshot();
    assert.equal(saved.schema_version, 6);
    assert.deepEqual(saved.slots[0].tint, RED_HALF);
    assert.deepEqual((await selectedSlot()).tint, RED_HALF);

    const sampled = await sample(0);
    assert.deepEqual(sampled.slots[0].tint, RED_HALF);
    assert.deepEqual(sampled.drawables[0].tint, RED_HALF);
  });

  test("white and null clear the tint and keep the legacy shape", async () => {
    let revision = (await patch(0, [
      { op: "update", kind: "slot", id: SLOT, fields: { tint: RED_HALF } },
    ])).revision;
    revision = (await patch(revision, [
      {
        op: "update",
        kind: "slot",
        id: SLOT,
        fields: { tint: { r: 1, g: 1, b: 1, a: 1 } },
      },
    ])).revision;
    assert.equal(Object.hasOwn((await snapshot()).slots[0], "tint"), false);
    assert.equal(Object.hasOwn((await sample()).slots[0], "tint"), false);

    revision = (await patch(revision, [
      { op: "update", kind: "slot", id: SLOT, fields: { tint: RED_HALF } },
    ])).revision;
    assert.equal((await patch(revision, [
      { op: "update", kind: "slot", id: SLOT, fields: { tint: null } },
    ])).ok, true);
    assert.equal(Object.hasOwn((await snapshot()).slots[0], "tint"), false);
  });

  test("invalid tints are refused without writing a revision", async () => {
    const refused = bodyOf(
      await tools.call("animator_patch", {
        base_revision: 0,
        operations: [
          { op: "update", kind: "slot", id: SLOT, fields: { tint: { r: 2, g: 0, b: 0, a: 1 } } },
        ],
      }),
    );
    assert.equal(refused.ok, false);
    assert.equal(refused.revision, 0);
    assert.equal(Object.hasOwn((await snapshot()).slots[0], "tint"), false);
  });

  test("keyed colors interpolate, fade to zero and restore", async () => {
    let revision = (await apply(0, {
      type: "set_slot_color_key",
      clip: "idle",
      slot: SLOT,
      time_s: 0,
      color: { r: 1, g: 1, b: 1, a: 1 },
    })).revision;
    revision = (await apply(revision, {
      type: "set_slot_color_key",
      clip: "idle",
      slot: SLOT,
      time_s: 0.5,
      color: { r: 0, g: 0, b: 0, a: 0 },
    })).revision;
    revision = (await apply(revision, {
      type: "set_slot_color_key",
      clip: "idle",
      slot: SLOT,
      time_s: 1,
      color: { r: 1, g: 1, b: 1, a: 1 },
    })).revision;
    assert.equal(revision, 3);

    const halfway = await sample(0.25);
    assert.equal(halfway.slots[0].tint.a, 0.5);
    assert.equal(halfway.slots[0].tint.r, 0.5);
    assert.equal((await sample(0.5)).slots[0].tint.a, 0);
    // A looping clip wraps exactly 1.0 back to the identity key at 0.
    assert.equal(Object.hasOwn((await sample(0)).slots[0], "tint"), false);
    assert.ok((await sample(0.999)).slots[0].tint.a > 0.99);

    const saved = await snapshot();
    assert.equal(saved.schema_version, 6);
    assert.equal(saved.clips[0].color_tracks[0].keys.length, 3);
    const clip = envelopeOf(await tools.call("animator_select", { kinds: ["clip"] }));
    assert.equal(clip.targets[0].color_track_count, 1);
  });

  test("removing the last key prunes the track and undo restores it", async () => {
    const first = (await apply(0, {
      type: "set_slot_color_key",
      clip: "idle",
      slot: SLOT,
      time_s: 0.5,
      color: RED_HALF,
    })).revision;
    const removed = (await apply(first, {
      type: "remove_slot_color_key",
      clip: "idle",
      slot: SLOT,
      time_s: 0.5,
    })).revision;
    assert.equal(removed, 2);
    assert.equal(
      Object.hasOwn((await snapshot()).clips[0], "color_tracks"),
      false,
      "no empty track is stored",
    );
    const undone = envelopeOf(
      await tools.call("animator_undo", { base_revision: removed }),
    );
    assert.equal(undone.revision, 3);
    assert.equal((await sample(0.5)).slots[0].tint.a, 0.5);
  });
});
