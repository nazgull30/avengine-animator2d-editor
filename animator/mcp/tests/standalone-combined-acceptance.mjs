// Combined acceptance for animated range masks, constrained shear, keyed path
// deformation and the two-color slot tint in one project (schema v9).
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store, validator and runtime sampler over
// the envelopes a client receives. One project carries all four features: a
// bone-path constrained chain whose middle joint is sheared by its own keys, a
// keyed deformation that bends that chain, both tint ends on one slot, and an
// animated range mask whose keys move the outline and switch it off and on
// again. The tests measure the response sizes, the sampled pose and outline,
// two manual refinement edits with their own undo step, a save and reopen, and
// the version boundaries in both directions: a v1 document gains one minimum
// version per feature, a v8 document rejects the v9 mask keys, and the combined
// v9 export loads back unchanged.
//
// Run with: node --test animator/mcp/tests/standalone-combined-acceptance.mjs

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

import {
  CHAIN,
  SLOT,
  DECO,
  ATTACHMENT,
  CLIP,
  MASK,
  LIGHT_START,
  LIGHT_END,
  DARK_START,
  DARK_END,
  POLYGON,
  offsets,
  round,
  document,
  legacyDocument,
  pathConstraint,
  pathStartKey,
  deformKey,
  shearKey,
  colorKey,
  maskKey,
  createMask,
  combinedBatch,
  batchWithoutMidShear,
} from "./combined-project.mjs";

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
const bodyOf = (result) => JSON.parse(result.content[0].text);
const bytesOf = (result) => Buffer.byteLength(result.content[0].text, "utf8");

const close = (actual, expected, epsilon = 1e-9) =>
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${actual} is not within ${epsilon} of ${expected}`,
  );

describe("standalone combined masks, shear, path deformation and tint", () => {
  let tools;

  before(async () => {
    tools = composeTargets(await createStandalone());
  });

  after(async () => {
    await tools.close();
  });

  const open = async (documentBody) => {
    const opened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(documentBody) }),
    );
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
  };

  beforeEach(async () => {
    await open(document());
  });

  const apply = async (baseRevision, command) =>
    envelopeOf(await tools.call("animator_apply", { base_revision: baseRevision, command }));

  const sample = async (time_s) =>
    envelopeOf(await tools.call("animator_sample", { clip: CLIP, skin: "default", time_s })).sample;

  const nodeOf = (pose, id) => pose.nodes.find((entry) => entry.id === id);

  const snapshot = async () =>
    envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" }));

  const maskOutline = (pose) => (pose.slot_clips ?? []).find((entry) => entry.id === MASK);

/// The sampled outline in the mask bone's local space: the inverse of that
/// node's world affine turns the presented polygon back into authored
/// coordinates, so a keyed offset and the unrelated path pose stay separable.
const localOutline = (pose) => {
  const world = nodeOf(pose, "base").world;
  const determinant = world.m11 * world.m22 - world.m12 * world.m21;
  return maskOutline(pose).polygon.map((point) => {
    const x = point.x - world.tx;
    const y = point.y - world.ty;
    return [
      round((world.m22 * x - world.m12 * y) / determinant),
      round((world.m11 * y - world.m21 * x) / determinant),
    ];
  });
};

const shiftedPolygon = (dx) => POLYGON.map((point) => [round(point.x + dx), round(point.y)]);

  /// The whole project in one revision: the mask, then every keyed feature.
  const authorCombined = async () => {
    const created = envelopeOf(
      await tools.call("animator_patch", {
        base_revision: 0,
        operations: [createMask],
      }),
    );
    assert.equal(created.ok, true);
    assert.equal(created.revision, 1);
    assert.deepEqual(created.applied, [{ index: 0, op: "create", kind: "clip_mask", id: MASK }]);
    assert.equal((await snapshot()).document.schema_version, 8);
    const applied = await apply(1, { type: "batch", commands: combinedBatch() });
    assert.deepEqual(applied, { ok: true, revision: 2 });
    assert.equal((await snapshot()).document.schema_version, 9);
    return applied;
  };

  test("one project carries all four features and replies compactly", async () => {
    await open(document());
    const batchReply = await authorCombined();
    const applyBytes = bytesOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        command: { type: "batch", commands: [createMask] },
      }),
    );
    assert.ok(applyBytes <= 128, `mask create reply was ${applyBytes} bytes`);
    assert.equal(batchReply.revision, 2);

    const middle = await sample(0.75);
    // The path never solves `flap`, so its authored shear survives the sample.
    assert.deepEqual(nodeOf(middle, "flap").local.shear, { x: 0.2, y: -0.1 });
    // The path solve keeps a constrained chain joint's own shear: the sampled
    // position and the world X direction match the shear-free solve while the
    // X column stretches by the authored shear length.
    await open(document());
    const created = envelopeOf(
      await tools.call("animator_patch", { base_revision: 0, operations: [createMask] }),
    );
    assert.equal(created.revision, 1);
    await apply(1, { type: "batch", commands: batchWithoutMidShear() });
    const shearFreeMid = nodeOf(await sample(0.75), "mid");
    await open(document());
    await authorCombined();
    const middleMid = nodeOf(await sample(0.75), "mid");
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
    // The mask outline moves with its keyed offsets and clips both slots.
    const outline = maskOutline(middle);
    assert.ok(outline, "the active mask outlines the range");
    assert.equal(outline.polygon.length, POLYGON.length);
    assert.deepEqual(localOutline(middle), shiftedPolygon(0));
    assert.deepEqual(outline.range, { first: SLOT, last: SLOT });
    assert.equal(outline.bone, "base");
    assert.equal(middle.drawables[0].clip_mask, MASK);

    const late = await sample(1.5);
    assert.deepEqual(nodeOf(late, "flap").local.shear, { x: 0.4, y: -0.2 });
    assert.deepEqual(nodeOf(late, "mid").local.shear, { x: 0.3, y: 0.2 });
    close(late.drawables[0].tint.r, LIGHT_END.r);
    close(late.drawables[0].dark_tint.b, DARK_END.b);
    assert.deepEqual(localOutline(late), shiftedPolygon(1));

    // One second: the inactive mask key removes the range, and every drawable
    // drops its mask reference, while the tint and shear keep sampling.
    const off = await sample(1);
    assert.equal(maskOutline(off) ?? null, null, "an inactive mask clips nothing");
    assert.ok(off.drawables.every((drawable) => (drawable.clip_mask ?? null) === null));
    assert.ok(off.drawables.some((drawable) => drawable.slot === SLOT));

    const selected = envelopeOf(
      await tools.call("animator_select", { kinds: ["clip"], ids: [CLIP] }),
    ).targets[0];
    assert.equal(selected.transform_track_count, 2);
    assert.equal(selected.color_track_count, 2);
    assert.equal(selected.dark_color_track_count, 1);
    assert.equal(selected.path_track_count, 1);
    assert.equal(selected.path_tracks[0].deform.keys.length, 1);
    const maskTarget = envelopeOf(await tools.call("animator_select", { kinds: ["clip_mask"] }))
      .targets.find((target) => target.id === MASK);
    assert.ok(maskTarget, "the clip mask reports its own target");
    assert.equal(maskTarget.clip_tracks[0].keys.length, 3);

    const summary = await tools.call("animator_inspect", {});
    assert.equal(summary.isError, false);
    assert.ok(bytesOf(summary) <= 1024, `summary reply was ${bytesOf(summary)} bytes`);
    const sampleBytes = bytesOf(
      await tools.call("animator_sample", { clip: CLIP, skin: "default", time_s: 0.75 }),
    );
    assert.ok(sampleBytes <= 6144, `one-time sample was ${sampleBytes} bytes`);
    const clipBytes = bytesOf(await tools.call("animator_select", { kinds: ["clip"], ids: [CLIP] }));
    assert.ok(clipBytes <= 2048, `clip page was ${clipBytes} bytes`);
    const maskBytes = bytesOf(await tools.call("animator_select", { kinds: ["clip_mask"] }));
    assert.ok(maskBytes <= 2048, `mask page was ${maskBytes} bytes`);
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

    await apply(2, {
      type: "remove_path_deform_key",
      clip: CLIP,
      constraint: "path_pin",
      time_s: 0,
    });
    const restored = await sample(0);
    assert.deepEqual(nodeOf(restored, "tip").world, nodeOf(placed, "tip").world);
  });

  test("manual refinement edits each feature as its own undo step", async () => {
    await authorCombined();
    const before = await sample(0.75);
    const beforeMask = await sample(1.5);
    const beforeDocument = (await snapshot()).document;

    // Shear refinement on the off-chain bone.
    const sheared = await tools.call("animator_apply", {
      base_revision: 2,
      command: shearKey("flap", 0.75, { x: 0.6, y: 0 }),
    });
    assert.deepEqual(bodyOf(sheared), { ok: true, revision: 3 });
    const refined = await sample(0.75);
    assert.notDeepEqual(refined.nodes, before.nodes);
    close(nodeOf(refined, "flap").local.shear.x, 0.6);
    // The mask outline is unchanged by a bone-only refinement.
    assert.deepEqual(localOutline(refined), localOutline(before));

    // Outline refinement: the active key at 1.5 s gains a wider offset.
    const moved = await tools.call("animator_apply", {
      base_revision: 3,
      command: maskKey(1.5, true, offsets(2)),
    });
    assert.deepEqual(bodyOf(moved), { ok: true, revision: 4 });
    const refinedMask = await sample(1.5);
    assert.deepEqual(localOutline(refinedMask), shiftedPolygon(2));
    assert.notDeepEqual(localOutline(refinedMask), localOutline(beforeMask));

    // Undo restores each refinement exactly, newest first.
    const firstUndo = envelopeOf(await tools.call("animator_undo", { base_revision: 4 }));
    assert.equal(firstUndo.revision, 5);
    assert.deepEqual(localOutline(await sample(1.5)), localOutline(beforeMask));
    const secondUndo = envelopeOf(await tools.call("animator_undo", { base_revision: 5 }));
    assert.equal(secondUndo.revision, 6);
    assert.deepEqual(await sample(0.75), before);
    assert.deepEqual((await snapshot()).document, beforeDocument);

    // Redo replays both refinements as two steps.
    assert.equal(envelopeOf(await tools.call("animator_redo", { base_revision: 6 })).revision, 7);
    assert.equal(envelopeOf(await tools.call("animator_redo", { base_revision: 7 })).revision, 8);
    assert.deepEqual(await sample(0.75), refined);
    assert.deepEqual(localOutline(await sample(1.5)), localOutline(refinedMask));
  });

  test("the combined project exports and reopens with the same bytes and pose", async () => {
    await authorCombined();
    const saved = (await snapshot()).document;
    const savedPose = await sample(0.75);
    const savedMask = await sample(1.5);

    const ron = envelopeOf(await tools.call("animator_export", { format: "ron" }));
    assert.match(ron.document, /schema_version: 9,/);
    const ronBytes = Buffer.byteLength(ron.document, "utf8");
    assert.ok(ronBytes <= 32768, `RON export was ${ronBytes} bytes`);
    const json = envelopeOf(await tools.call("animator_export", { format: "json" }));
    const jsonBytes = Buffer.byteLength(json.document, "utf8");
    assert.ok(jsonBytes <= 65536, `JSON export was ${jsonBytes} bytes`);

    for (const [format, exported] of [
      ["ron", ron],
      ["json", json],
    ]) {
      const reopened = envelopeOf(await tools.call("animator_open", { content: exported.document }));
      assert.equal(reopened.format, format);
      assert.equal(reopened.revision, 0);
      assert.deepEqual((await snapshot()).document, saved);
      assert.deepEqual(await sample(0.75), savedPose);
      assert.deepEqual(localOutline(await sample(1.5)), localOutline(savedMask));
    }

    const snapshotResult = await tools.call("animator_inspect", { mode: "snapshot" });
    assert.ok(bytesOf(snapshotResult) <= 16384, `snapshot reply was ${bytesOf(snapshotResult)} bytes`);
  });

  test("a legacy document keeps its bytes and gains one version per feature", async () => {
    await open(legacyDocument());
    const legacy = envelopeOf(await tools.call("animator_export", { format: "ron" }));
    assert.match(legacy.document, /schema_version: 1,/);
    for (const absent of ["shear", "tint", "path_tracks", "color_tracks", "clip_tracks"]) {
      assert.equal(legacy.document.includes(absent), false, `legacy export mentions ${absent}`);
    }
    const bare = (await snapshot()).document;
    assert.equal(bare.schema_version, 1);
    assert.equal(Object.hasOwn(bare.slots[0], "tint"), false);

    // Shear is an ordinary fourth channel and needs no version bump.
    await apply(0, shearKey("flap", 0.5, { x: 0.25, y: 0 }));
    assert.equal((await snapshot()).document.schema_version, 1);

    // A tint raises the document to v7, the first version that carries it.
    const tinted = await tools.call("animator_patch", {
      base_revision: 1,
      operations: [{ op: "update", kind: "slot", id: SLOT, fields: { tint: LIGHT_END } }],
    });
    assert.equal(tinted.isError, false, tinted.content[0].text);
    assert.equal((await snapshot()).document.schema_version, 7);

    // Path keys raise it to v8, and a mask key raises it to v9.
    await apply(2, {
      type: "batch",
      commands: [
        pathConstraint(),
        pathStartKey(0.5, 2),
        deformKey(0.5, [{ point: 2, offset: { x: 0, y: 1 } }]),
        colorKey("dark", 0.5, DARK_END),
      ],
    });
    assert.equal((await snapshot()).document.schema_version, 8);
    assert.equal((await snapshot()).document.clips[0].path_tracks.length, 1);

    const masked = envelopeOf(
      await tools.call("animator_patch", { base_revision: 3, operations: [createMask] }),
    );
    assert.equal(masked.revision, 4);
    await apply(4, maskKey(0.5, true, offsets(1)));
    const upgraded = (await snapshot()).document;
    assert.equal(upgraded.schema_version, 9);
    assert.equal(upgraded.slot_range_masks[0].clip_tracks[0].keys.length, 1);
  });

  test("a v8 document refuses the v9 mask keys", async () => {
    await authorCombined();
    const combined = (await snapshot()).document;
    assert.equal(combined.schema_version, 9);
    assert.equal(combined.slot_range_masks[0].clip_tracks.length, 1);

    const refused = bodyOf(
      await tools.call("animator_open", {
        content: JSON.stringify({ ...combined, schema_version: 8 }),
      }),
    );
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "invalid_document");
    assert.match(refused.error.message, /clip_tracks.*schema_version 9 or newer/);

    // The same project without the mask keys is a valid v8 document and keeps
    // shear, the path tracks and both tint ends.
    const withoutMaskKeys = structuredClone(combined);
    delete withoutMaskKeys.slot_range_masks[0].clip_tracks;
    withoutMaskKeys.schema_version = 8;
    await open(withoutMaskKeys);
    const oldPose = await sample(0.75);
    assert.deepEqual(nodeOf(oldPose, "mid").local.shear, { x: 0.15, y: 0.1 });
    close(oldPose.drawables[0].dark_tint.r, (DARK_START.r + DARK_END.r) / 2);
    assert.equal((await snapshot()).document.clips[0].path_tracks.length, 1);
    // The mask survives as a static range; only its keyed track is gone, so the
    // authored outline applies at every time.
    assert.deepEqual(localOutline(oldPose), shiftedPolygon(0));
  });
});
