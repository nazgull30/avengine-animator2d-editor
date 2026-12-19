// Focused standalone MCP checks for schema v9 animated slot range mask keys.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store an agent reaches over this surface.
// Mask keys need no dedicated tool: `set_mask_key` and `remove_mask_key` are
// ordinary document commands carried by `animator_apply`, the compact
// `animator_select` read reports a `clip_mask` target with its per-clip tracks,
// and `animator_patch` authors the static mask itself.
//
// Coverage:
//
//   1. a static mask is created by patch (v4), then one key per clip upgrades
//      to v9, moves the sampled outline and undoes/redoes as one revision;
//   2. stepped activation hides the clip association for an inactive key;
//   3. mismatched offsets, a shortened polygon and a locked time range are
//      refused without writing a revision;
//   4. removing the last key of one clip prunes only that track and a
//      save/reopen keeps the other clip's keys;
//   5. the compact read reports the sparse keys and patch update/delete work.
//
// Run with: node --test animator/mcp/tests/standalone-animated-masks.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const ORBIT = JSON.parse(
  readFileSync(new URL("../../editor/demo/orbit.json", import.meta.url), "utf8"),
);

/// Orbit plus a second clip, so one mask can carry a track per clip.
function twoClipDocument() {
  const document = structuredClone(ORBIT);
  const hold = structuredClone(document.clips[0]);
  hold.id = "hold";
  hold.name = "Hold";
  hold.transform_tracks = [];
  hold.attachment_tracks = [];
  hold.draw_order_tracks = [];
  hold.events = [];
  document.clips.push(hold);
  return document;
}

const POLYGON = [
  { x: -1, y: -1 },
  { x: 1, y: -1 },
  { x: 1, y: 1 },
  { x: -1, y: 1 },
];

const offsets = (dx) => POLYGON.map(() => ({ x: dx, y: 0 }));

const round = (value) => {
  const rounded = Math.round(value * 1e9) / 1e9;
  return Object.is(rounded, -0) ? 0 : rounded;
};

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

const bodyOf = (result) => JSON.parse(result.content[0].text);

describe("standalone animated slot range masks", () => {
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
      await tools.call("animator_open", { content: JSON.stringify(twoClipDocument()) }),
    );
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
  });

  const snapshot = async () =>
    envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" }));

  const apply = async (baseRevision, command) =>
    envelopeOf(await tools.call("animator_apply", { base_revision: baseRevision, command }));

  const rawApply = async (baseRevision, command) =>
    bodyOf(await tools.call("animator_apply", { base_revision: baseRevision, command }));

  const patch = async (baseRevision, operations) =>
    bodyOf(await tools.call("animator_patch", { base_revision: baseRevision, operations }));

  const createMask = (revision) =>
    patch(revision, [
      {
        op: "create",
        kind: "clip_mask",
        value: {
          id: "clip_body",
          bone: "root",
          polygon: POLYGON,
          first: "slot.pelvis",
          last: "slot.chest",
        },
      },
    ]);

  const setKey = (revision, clip, time_s, active, offsetsValue) =>
    apply(revision, {
      type: "set_mask_key",
      mask: "clip_body",
      clip,
      time_s,
      active,
      offsets: offsetsValue,
    });

  const removeKey = (revision, clip, time_s) =>
    apply(revision, { type: "remove_mask_key", mask: "clip_body", clip, time_s });

  const sampleAt = async (clip, time_s) =>
    envelopeOf(
      await tools.call("animator_sample", { clip, skin: "orbit", time_s }),
    ).sample;

  const selectedMask = async () => {
    const selected = envelopeOf(await tools.call("animator_select", { kinds: ["clip_mask"] }));
    return selected.targets.find((target) => target.id === "clip_body") ?? null;
  };

  test("patch creates a v4 mask and one key per clip upgrades to v9", async () => {
    const created = await createMask(0);
    assert.equal(created.ok, true);
    assert.equal(created.revision, 1);
    assert.deepEqual(created.applied, [
      { index: 0, op: "create", kind: "clip_mask", id: "clip_body" },
    ]);
    assert.equal((await snapshot()).document.schema_version, 4);

    const keyed = await setKey(1, "wave", 0.5, true, offsets(1));
    assert.deepEqual(keyed, { ok: true, revision: 2 });
    assert.equal((await snapshot()).document.schema_version, 9);
    const rest = await setKey(2, "wave", 0, true, []);
    assert.deepEqual(rest, { ok: true, revision: 3 });

    const base = await sampleAt("wave", 0);
    const moved = await sampleAt("wave", 0.5);
    assert.equal(moved.slot_clips.length, 1);
    const shift = moved.slot_clips[0].polygon.map((point, index) =>
      round(point.x - base.slot_clips[0].polygon[index].x),
    );
    assert.deepEqual(shift, [1, 1, 1, 1], "the keyed offsets move the outline");

    // Undo reverses the key, redo replays it.
    const undo = envelopeOf(await tools.call("animator_undo", { base_revision: 3 }));
    assert.equal(undo.revision, 4);
    assert.equal(
      (await snapshot()).document.slot_range_masks[0].clip_tracks[0].keys.length,
      1,
    );
    const redo = envelopeOf(await tools.call("animator_redo", { base_revision: 4 }));
    assert.equal(redo.revision, 5);
    assert.equal(
      (await snapshot()).document.slot_range_masks[0].clip_tracks[0].keys.length,
      2,
    );
  });

  test("an inactive key hides the clip association until the next key", async () => {
    assert.equal((await createMask(0)).revision, 1);
    assert.equal((await setKey(1, "wave", 0, true, [])).revision, 2);
    assert.equal((await setKey(2, "wave", 1, false, offsets(0.5))).revision, 3);
    const before = await sampleAt("wave", 0.99);
    assert.equal(before.slot_clips.length, 1);
    const inactive = await sampleAt("wave", 1);
    assert.equal((inactive.slot_clips ?? []).length, 0, "an inactive mask clips nothing");
    assert.ok(
      inactive.drawables.every((drawable) => (drawable.clip_mask ?? null) === null),
      "no drawable claims the inactive clip",
    );
    // Another clip is not affected by the wave track.
    assert.equal((await sampleAt("hold", 1)).slot_clips.length, 1);
  });

  test("invalid keys and a shortened polygon write no revision", async () => {
    assert.equal((await createMask(0)).revision, 1);
    assert.equal((await setKey(1, "wave", 0.5, true, offsets(0.5))).revision, 2);

    for (const [label, command] of [
      [
        "wrong offset count",
        {
          type: "set_mask_key",
          mask: "clip_body",
          clip: "wave",
          time_s: 0.75,
          offsets: [{ x: 1, y: 0 }],
        },
      ],
      [
        "unknown mask",
        {
          type: "set_mask_key",
          mask: "missing",
          clip: "wave",
          time_s: 0.75,
          offsets: [],
        },
      ],
      [
        "unknown clip",
        {
          type: "set_mask_key",
          mask: "clip_body",
          clip: "missing",
          time_s: 0.75,
          offsets: [],
        },
      ],
      [
        "beyond duration",
        {
          type: "set_mask_key",
          mask: "clip_body",
          clip: "wave",
          time_s: 9,
          offsets: [],
        },
      ],
    ]) {
      const refused = await rawApply(2, command);
      assert.equal(refused.ok, false, label);
      assert.equal(refused.revision, 2, label);
    }

    // A three-point polygon no longer matches the four keyed offsets.
    const shortened = await patch(2, [
      {
        op: "update",
        kind: "clip_mask",
        id: "clip_body",
        fields: {
          polygon: [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
            { x: 0, y: 1 },
          ],
        },
      },
    ]);
    assert.equal(shortened.ok, false);
    assert.equal(shortened.revision, 2);
    assert.equal((await snapshot()).document.slot_range_masks[0].polygon.length, 4);
  });

  test("a locked time range refuses a mask key inside its bounds", async () => {
    assert.equal((await createMask(0)).revision, 1);
    assert.equal((await setKey(1, "wave", 0.5, true, [])).revision, 2);
    assert.equal(
      (
        await apply(2, {
          type: "set_locked_time_ranges",
          ranges: [{ clip: "wave", start_s: 0.25, end_s: 0.75 }],
        })
      ).revision,
      3,
    );
    const refused = await rawApply(3, {
      type: "set_mask_key",
      mask: "clip_body",
      clip: "wave",
      time_s: 0.4,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "invalid_argument");
    assert.equal(refused.revision, 3);
    // The same time in the other clip stays editable.
    assert.deepEqual(await setKey(3, "hold", 0.4, true, []), { ok: true, revision: 4 });
  });

  test("removal prunes one clip track and a save/reopen keeps the other", async () => {
    assert.equal((await createMask(0)).revision, 1);
    assert.equal((await setKey(1, "wave", 0.5, true, offsets(0.25))).revision, 2);
    assert.equal((await setKey(2, "hold", 0.5, false, [])).revision, 3);

    let mask = (await selectedMask());
    assert.deepEqual(
      mask.clip_tracks.map((track) => track.clip),
      ["wave", "hold"],
    );

    // A save/reopen preserves both tracks and their offsets.
    const exported = envelopeOf(await tools.call("animator_export", { format: "json" }));
    const reopened = await createStandalone();
    const opened = envelopeOf(await reopened.call("animator_open", { content: exported.document }));
    assert.equal(opened.ok, true);
    const reopenedDocument = bodyOf(await reopened.call("animator_inspect", { mode: "snapshot" }))
      .document;
    await reopened.close();
    assert.deepEqual(
      reopenedDocument.slot_range_masks[0].clip_tracks,
      (await snapshot()).document.slot_range_masks[0].clip_tracks,
    );

    // Removing the wave key prunes only its track.
    assert.equal((await removeKey(3, "wave", 0.5)).revision, 4);
    mask = await selectedMask();
    assert.deepEqual(
      mask.clip_tracks.map((track) => track.clip),
      ["hold"],
    );
    assert.deepEqual(mask.clip_tracks[0].keys, [
      { time_s: 0.5, active: false, offsets: [] },
    ]);

    // Removing an already pruned key is an unknown id.
    const refused = await rawApply(4, {
      type: "remove_mask_key",
      mask: "clip_body",
      clip: "wave",
      time_s: 0.5,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "unknown_id");
    assert.equal(refused.revision, 4);
  });

  test("patch update and delete keep the keyed tracks in place", async () => {
    assert.equal((await createMask(0)).revision, 1);
    assert.equal((await setKey(1, "wave", 0.5, true, offsets(0.1))).revision, 2);
    const updated = await patch(2, [
      {
        op: "update",
        kind: "clip_mask",
        id: "clip_body",
        fields: { name: "Body", invert: true },
      },
    ]);
    assert.equal(updated.ok, true);
    assert.equal(updated.revision, 3);
    let mask = await selectedMask();
    assert.equal(mask.name, "Body");
    assert.equal(mask.invert, true);
    assert.equal(mask.clip_tracks.length, 1);
    assert.equal((await sampleAt("wave", 0.5)).slot_clips.length, 1);

    const deleted = await patch(3, [{ op: "delete", kind: "clip_mask", id: "clip_body" }]);
    assert.equal(deleted.ok, true);
    assert.equal(deleted.revision, 4);
    assert.equal(await selectedMask(), null);
    assert.equal(((await sampleAt("wave", 0.5)).slot_clips ?? []).length, 0);
    // Removing the last mask keeps the document at v9.
    assert.equal((await snapshot()).document.schema_version, 9);
  });
});
