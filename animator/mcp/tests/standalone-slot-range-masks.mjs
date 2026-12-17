// Focused standalone MCP checks for schema v4 slot range clipping masks.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store and the real schema/runtime pair an
// agent reaches over this surface. A mask is authored, inspected and removed
// with the ordinary revisioned `animator_apply` commands, sampled by
// `animator_sample`, read back from an `animator_inspect` snapshot and written
// canonically by `animator_export`.
//
// Coverage:
//
//   1. the shipped v4 fixture parses, validates and samples a transformed clip
//      outline with exactly its own slot range clipped;
//   2. a mask is added over an unclipped slot, read back, removed, undone and
//      redone without losing the surviving mask;
//   3. reversed, overlapping, unknown-bone and too-short polygons are refused
//      without writing a revision;
//   4. a v4 document round-trips through `export` and `open`, while a v1
//      document still serializes without the v4 collection.
//
// Run with: node --test animator/mcp/tests/standalone-slot-range-masks.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const FIXTURE_V4 = readFileSync(
  new URL("../../crates/schema/tests/fixtures/slot_range_masks_v4.ron", import.meta.url),
  "utf8",
);
const FIXTURE_V1 = readFileSync(
  new URL("../../crates/schema/tests/fixtures/rig_v1.ron", import.meta.url),
  "utf8",
);

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

/// Read a refusal envelope, which the composed tool marks as an error result.
const bodyOf = (result) => JSON.parse(result.content[0].text);

const round = (value) => {
  const rounded = Math.round(value * 1e9) / 1e9;
  return Object.is(rounded, -0) ? 0 : rounded;
};

const point = (value) => [round(value.x), round(value.y)];

const polygon = [
  { x: -1, y: -1 },
  { x: 1, y: -1 },
  { x: 1, y: 1 },
  { x: -1, y: 1 },
];

const sampler = (tools, skin = "default") => async (overrides = {}) =>
  envelopeOf(await tools.call("animator_sample", { skin, time_s: 0, ...overrides })).sample;

describe("standalone slot range clipping masks", () => {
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
    const opened = envelopeOf(await tools.call("animator_open", { content: FIXTURE_V4 }));
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
  });

  const snapshot = async () =>
    envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" }));

  const apply = async (baseRevision, command) =>
    envelopeOf(await tools.call("animator_apply", { base_revision: baseRevision, command }));

  const addFrontMask = (revision, first = "front_slot", last = "front_slot") =>
    apply(revision, {
      type: "set_slot_range_mask",
      id: "clip_front",
      name: "Front Clip",
      bone: "root",
      polygon,
      first,
      last,
      invert: false,
    });

  const drawable = (sample, slot) => sample.drawables.find((entry) => entry.slot === slot);

  const clipOf = (sample, slot) => drawable(sample, slot).clip_mask ?? null;

  test("the shipped v4 fixture samples a transformed clip for exactly its range", async () => {
    const { document: saved } = await snapshot();
    assert.equal(saved.schema_version, 4);
    assert.equal(saved.slot_range_masks.length, 1);
    assert.deepEqual(
      {
        id: saved.slot_range_masks[0].id,
        bone: saved.slot_range_masks[0].bone,
        range: saved.slot_range_masks[0].range,
        invert: saved.slot_range_masks[0].invert,
      },
      {
        id: "clip_body",
        bone: "clip_bone",
        range: { first: "torso_slot", last: "arm_slot" },
        invert: false,
      },
    );

    const sample = await sampler(tools)();
    assert.equal(sample.slot_clips.length, 1);
    const clip = sample.slot_clips[0];
    assert.equal(clip.id, "clip_body");
    assert.equal(clip.bone, "clip_bone");
    // `clip_bone` rests at (2, 0), so the authored square lands beside it.
    assert.deepEqual(clip.polygon.map(point), [
      [2, 0],
      [4, 0],
      [4, 2],
      [2, 2],
    ]);

    // The inclusive range clips, and never hides, its two slots.
    assert.equal(clipOf(sample, "torso_slot"), "clip_body");
    assert.equal(clipOf(sample, "arm_slot"), "clip_body");
    assert.equal(clipOf(sample, "back_slot"), null);
    assert.equal(clipOf(sample, "front_slot"), null);
    // Draw order is unchanged by clipping.
    assert.deepEqual(
      sample.drawables.map((entry) => entry.slot),
      ["back_slot", "torso_slot", "arm_slot", "front_slot"],
    );
  });

  test("a mask is added, inspected, removed, undone and redone", async () => {
    assert.deepEqual(await addFrontMask(0), { ok: true, revision: 1 });

    const authored = await sampler(tools)();
    assert.deepEqual(
      authored.slot_clips.map((entry) => entry.id),
      ["clip_body", "clip_front"],
    );
    assert.equal(clipOf(authored, "front_slot"), "clip_front");
    assert.equal(clipOf(authored, "torso_slot"), "clip_body");

    const { document: saved } = await snapshot();
    const added = saved.slot_range_masks.find((entry) => entry.id === "clip_front");
    assert.equal(added.name, "Front Clip");
    assert.equal(added.bone, "root");
    assert.equal(added.polygon.length, 4);

    // Removing the authored mask leaves the fixture mask untouched.
    assert.deepEqual(
      await apply(1, { type: "remove_slot_range_mask", id: "clip_front" }),
      { ok: true, revision: 2 },
    );
    const removed = await sampler(tools)();
    assert.deepEqual(
      removed.slot_clips.map((entry) => entry.id),
      ["clip_body"],
    );
    assert.equal(clipOf(removed, "front_slot"), null);

    // Undo restores the authored mask, redo removes it again.
    assert.deepEqual(envelopeOf(await tools.call("animator_undo", { base_revision: 2 })), {
      ok: true,
      revision: 3,
    });
    assert.equal(clipOf(await sampler(tools)(), "front_slot"), "clip_front");
    assert.deepEqual(envelopeOf(await tools.call("animator_redo", { base_revision: 3 })), {
      ok: true,
      revision: 4,
    });
    assert.equal(clipOf(await sampler(tools)(), "front_slot"), null);
    assert.equal((await snapshot()).document.slot_range_masks.length, 1);
  });

  test("invalid masks are refused without writing a revision", async () => {
    // Reversed range, overlap with the fixture mask, unknown slot and unknown
    // bone are all schema validation failures on the staged document.
    const cases = [
      { command: { type: "set_slot_range_mask", id: "clip_x", bone: "root", polygon, first: "front_slot", last: "back_slot", name: "", invert: false }, note: "reversed" },
      { command: { type: "set_slot_range_mask", id: "clip_x", bone: "root", polygon, first: "arm_slot", last: "back_slot", name: "", invert: false }, note: "reversed over the fixture range" },
      { command: { type: "set_slot_range_mask", id: "clip_x", bone: "root", polygon, first: "arm_slot", last: "front_slot", name: "", invert: false }, note: "overlaps clip_body" },
      { command: { type: "set_slot_range_mask", id: "clip_x", bone: "root", polygon, first: "missing", last: "front_slot", name: "", invert: false }, note: "unknown slot" },
      { command: { type: "set_slot_range_mask", id: "clip_x", bone: "missing", polygon, first: "front_slot", last: "front_slot", name: "", invert: false }, note: "unknown bone" },
      { command: { type: "set_slot_range_mask", id: "clip_x", bone: "root", polygon: polygon.slice(0, 2), first: "front_slot", last: "front_slot", name: "", invert: false }, note: "two-point polygon" },
    ];
    for (const { command, note } of cases) {
      const refused = bodyOf(await tools.call("animator_apply", { base_revision: 0, command }));
      assert.equal(refused.ok, false, note);
      assert.equal(refused.revision, 0, note);
      assert.equal(refused.error.code, "invalid_document", note);
    }

    // A missing `last` is a wire-level parse failure, and an unknown id on
    // removal is an `unknown_id` instead of a silent no-op.
    const parsed = bodyOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        command: { type: "set_slot_range_mask", id: "clip_x", bone: "root", polygon, first: "front_slot" },
      }),
    );
    assert.equal(parsed.error.code, "parse_error");
    const unknown = bodyOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        command: { type: "remove_slot_range_mask", id: "clip_x" },
      }),
    );
    assert.equal(unknown.ok, false);
    assert.equal(unknown.error.code, "unknown_id");

    // Nothing was staged: no history entry and the fixture mask still samples.
    const undo = bodyOf(await tools.call("animator_undo", { base_revision: 0 }));
    assert.equal(undo.error.message, "nothing to undo");
    assert.deepEqual((await snapshot()).document.slot_range_masks.map((entry) => entry.id), ["clip_body"]);
    assert.equal(clipOf(await sampler(tools)(), "front_slot"), null);
  });

  test("v4 masks persist through export and reopen, and a v1 document stays clean", async () => {
    assert.deepEqual(await addFrontMask(0), { ok: true, revision: 1 });
    const before = await sampler(tools)();

    const exported = envelopeOf(await tools.call("animator_export", { format: "ron" }));
    assert.equal(exported.ok, true);
    assert.match(exported.document, /slot_range_masks:/);
    assert.match(exported.document, /schema_version: 4/);

    const reopened = envelopeOf(await tools.call("animator_open", { content: exported.document }));
    assert.equal(reopened.ok, true);
    assert.equal(reopened.revision, 0);
    const after = await sampler(tools)();
    assert.deepEqual(
      after.slot_clips.map((entry) => entry.id),
      ["clip_body", "clip_front"],
    );
    assert.deepEqual(after.slot_clips, before.slot_clips);
    assert.deepEqual(
      after.drawables.map((entry) => entry.clip_mask ?? null),
      before.drawables.map((entry) => entry.clip_mask ?? null),
    );

    // A legacy document neither carries nor serializes the v4 collection.
    const legacy = envelopeOf(await tools.call("animator_open", { content: FIXTURE_V1 }));
    assert.equal(legacy.ok, true);
    const { document: saved } = await snapshot();
    assert.equal(Object.hasOwn(saved, "slot_range_masks"), false);
    const legacySample = await sampler(tools)();
    assert.equal(Object.hasOwn(legacySample, "slot_clips"), false);
    assert.ok(legacySample.drawables.every((entry) => entry.clip_mask === undefined));
    const legacyExport = envelopeOf(await tools.call("animator_export", { format: "ron" }));
    assert.doesNotMatch(legacyExport.document, /slot_range_masks/);
  });
});
