// Focused standalone MCP checks for the optional dark slot tint and its keys.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store, schema validator and runtime
// sampler. The dark end is authored through `animator_patch`, its light and dark
// key layers through `animator_apply`, and the result is inspected through
// `animator_select`, `animator_inspect` and `animator_sample`.
//
// Run with: node --test animator/mcp/tests/standalone-slot-dark-tint.mjs

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const SLOT = "body";
const ATTACHMENT = "skin";
const LIGHT = { r: 1, g: 0.25, b: 0.25, a: 1 };
const DARK = { r: 0.05, g: 0, b: 0.2, a: 1 };
const DARKER = { r: 0, g: 0, b: 0.05, a: 1 };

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
  name: "slot_dark_tint_mcp",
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
    {
      id: "wave",
      name: "Wave",
      duration_s: 2,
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

describe("standalone slot dark tint", () => {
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
  const selected = async (kind) => {
    const result = envelopeOf(await tools.call("animator_select", { kinds: [kind] }));
    return result.targets;
  };
  const setDark = (dark_tint) => ({ type: "set_slot_dark_tint", slot: SLOT, dark_tint });
  const key = (layer, time_s, color) => ({
    type: "set_slot_color_key",
    clip: "idle",
    slot: SLOT,
    layer,
    time_s,
    color,
    interpolation: { mode: "linear" },
  });

  test("a patched dark tint upgrades the document and reaches the sample", async () => {
    const tinted = await patch(0, [
      { op: "update", kind: "slot", id: SLOT, fields: { dark_tint: DARK } },
    ]);
    assert.equal(tinted.ok, true);
    assert.equal(tinted.revision, 1);

    const saved = await snapshot();
    assert.equal(saved.schema_version, 7);
    assert.deepEqual(saved.slots[0].dark_tint, DARK);
    const [slot] = await selected("slot");
    assert.deepEqual(slot.dark_tint, DARK);
    assert.equal(slot.tint, null);

    const sampled = await sample(0);
    assert.deepEqual(sampled.slots[0].dark_tint, DARK);
    assert.deepEqual(sampled.drawables[0].dark_tint, DARK);
  });

  test("null clears the dark end and keeps the legacy shape", async () => {
    let revision = (await patch(0, [
      { op: "update", kind: "slot", id: SLOT, fields: { dark_tint: DARK } },
    ])).revision;
    revision = (await patch(revision, [
      { op: "update", kind: "slot", id: SLOT, fields: { dark_tint: null } },
    ])).revision;
    assert.equal(revision, 2);
    assert.equal(Object.hasOwn((await snapshot()).slots[0], "dark_tint"), false);
    assert.equal(Object.hasOwn((await sample()).slots[0], "dark_tint"), false);
    assert.equal((await selected("slot"))[0].dark_tint, null);
  });

  test("an invalid dark tint is refused without writing a revision", async () => {
    const refused = bodyOf(
      await tools.call("animator_patch", {
        base_revision: 0,
        operations: [
          { op: "update", kind: "slot", id: SLOT, fields: { dark_tint: { r: 2, g: 0, b: 0, a: 1 } } },
        ],
      }),
    );
    assert.equal(refused.ok, false);
    assert.equal(refused.revision, 0);
    assert.equal(Object.hasOwn((await snapshot()).slots[0], "dark_tint"), false);
  });

  test("a locked layer refuses the dark tint patch", async () => {
    const revision = (await patch(0, [
      { op: "update", kind: "layer", id: "base", fields: { locked: true } },
    ])).revision;
    const refused = bodyOf(
      await tools.call("animator_patch", {
        base_revision: revision,
        operations: [
          { op: "update", kind: "slot", id: SLOT, fields: { dark_tint: DARK } },
        ],
      }),
    );
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "layer_locked");
    assert.equal(Object.hasOwn((await snapshot()).slots[0], "dark_tint"), false);
  });

  test("the light and dark key layers stay independent", async () => {
    let revision = (await apply(0, key("light", 0, LIGHT))).revision;
    revision = (await apply(revision, key("dark", 0.5, DARK))).revision;
    assert.equal(revision, 2);

    assert.deepEqual((await sample(0)).slots[0].tint, LIGHT);
    assert.deepEqual((await sample(0.5)).slots[0].dark_tint, DARK);
    // A single dark key holds for the whole clip, so time 0 uses it too.
    assert.deepEqual((await sample(0)).slots[0].dark_tint, DARK);

    const saved = await snapshot();
    assert.equal(saved.clips[0].color_tracks.length, 2);
    const [clip] = await selected("clip");
    assert.equal(clip.color_track_count, 2);
    assert.equal(clip.dark_color_track_count, 1);

    const removed = await apply(revision, {
      type: "remove_slot_color_key",
      clip: "idle",
      slot: SLOT,
      layer: "dark",
      time_s: 0.5,
    });
    assert.equal(removed.revision, 3);
    assert.equal(Object.hasOwn((await sample(0)).slots[0], "dark_tint"), false);
    assert.deepEqual((await sample(0)).slots[0].tint, LIGHT);
    assert.equal((await selected("clip"))[0].color_track_count, 1);
  });

  test("reset clears both ends and every track, and undo restores them", async () => {
    let revision = (await apply(0, setDark(DARK))).revision;
    revision = (await apply(revision, key("light", 0, LIGHT))).revision;
    revision = (await apply(revision, key("dark", 0.5, DARK))).revision;
    revision = (await apply(revision, {
      type: "reset_slot_tint",
      slot: SLOT,
    })).revision;
    assert.equal(revision, 4);

    const reset = await snapshot();
    assert.equal(Object.hasOwn(reset.slots[0], "dark_tint"), false);
    assert.equal(Object.hasOwn(reset.slots[0], "tint"), false);
    assert.equal(Object.hasOwn(reset.clips[0], "color_tracks"), false);
    assert.equal(Object.hasOwn((await sample(0)).slots[0], "tint"), false);

    const undone = envelopeOf(await tools.call("animator_undo", { base_revision: revision }));
    assert.equal(undone.revision, 5);
    assert.deepEqual((await sample(0.5)).slots[0].dark_tint, DARK);
    assert.deepEqual((await sample(0)).slots[0].tint, LIGHT);
  });

  test("a locked tint key refuses edits until it is unlocked", async () => {
    let revision = (await apply(0, key("dark", 0.5, DARK))).revision;
    revision = (await apply(revision, {
      type: "set_locked_color_keys",
      keys: [{ clip: "idle", slot: SLOT, layer: "dark", time_s: 0.5 }],
    })).revision;
    assert.equal(revision, 2);

    for (const command of [key("dark", 0.5, DARKER), { type: "reset_slot_tint", slot: SLOT }]) {
      const refused = bodyOf(
        await tools.call("animator_apply", { base_revision: revision, command }),
      );
      assert.equal(refused.ok, false);
      assert.equal(refused.error.code, "invalid_argument");
      assert.match(refused.error.message, /set_locked_color_keys/);
    }
    // The light layer of the same slot stays editable.
    revision = (await apply(revision, key("light", 0.5, LIGHT))).revision;
    assert.equal(revision, 3);

    revision = (await apply(revision, { type: "set_locked_color_keys", keys: [] })).revision;
    revision = (await apply(revision, key("dark", 0.5, DARKER))).revision;
    assert.deepEqual((await sample(0.5)).slots[0].dark_tint, DARKER);
    assert.deepEqual((await sample(0.5)).slots[0].tint, LIGHT);
    assert.equal(revision, 5);
  });

  test("a locked dark key in another clip refuses the all-clip reset", async () => {
    let revision = (await apply(0, key("dark", 0.5, DARK))).revision;
    revision = (await apply(revision, {
      type: "set_slot_color_key",
      clip: "wave",
      slot: SLOT,
      layer: "dark",
      time_s: 0.25,
      color: DARKER,
      interpolation: { mode: "linear" },
    })).revision;
    revision = (await apply(revision, {
      type: "set_locked_color_keys",
      keys: [{ clip: "wave", slot: SLOT, layer: "dark", time_s: 0.25 }],
    })).revision;
    assert.equal(revision, 3);
    assert.equal((await snapshot()).clips[1].color_tracks.length, 1);

    // The reset is slot-wide, so a lock in the second clip stops it entirely
    // instead of silently dropping the idle clip's key first.
    const refused = bodyOf(
      await tools.call("animator_apply", {
        base_revision: revision,
        command: { type: "reset_slot_tint", slot: SLOT },
      }),
    );
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "invalid_argument");
    assert.match(refused.error.message, /set_locked_color_keys/);
    const untouched = await snapshot();
    assert.equal(untouched.clips[0].color_tracks.length, 1);
    assert.equal(untouched.clips[1].color_tracks.length, 1);

    // Unlocking lets one reset clear the slot in every clip and undo restores it.
    revision = (await apply(revision, { type: "set_locked_color_keys", keys: [] })).revision;
    revision = (await apply(revision, { type: "reset_slot_tint", slot: SLOT })).revision;
    assert.equal(revision, 5);
    const reset = await snapshot();
    assert.equal(Object.hasOwn(reset.clips[0], "color_tracks"), false);
    assert.equal(Object.hasOwn(reset.clips[1], "color_tracks"), false);
    const undone = envelopeOf(await tools.call("animator_undo", { base_revision: revision }));
    assert.equal(undone.revision, 6);
    assert.equal((await snapshot()).clips[1].color_tracks.length, 1);
  });

  test("a saved document reopens with both layers intact", async () => {
    let revision = (await apply(0, setDark(DARK))).revision;
    revision = (await apply(revision, key("light", 0, LIGHT))).revision;
    revision = (await apply(revision, key("dark", 1, DARKER))).revision;
    assert.equal(revision, 3);

    const saved = await snapshot();
    const reopened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(saved) }),
    );
    assert.equal(reopened.ok, true);
    assert.equal(reopened.revision, 0);
    // The static dark end reopens and the single dark key holds over the clip.
    assert.deepEqual((await snapshot()).slots[0].dark_tint, DARK);
    assert.deepEqual((await sample(0.5)).slots[0].dark_tint, DARKER);
    assert.deepEqual((await sample(0)).slots[0].tint, LIGHT);
    assert.equal((await selected("clip"))[0].color_track_count, 2);
  });
});
