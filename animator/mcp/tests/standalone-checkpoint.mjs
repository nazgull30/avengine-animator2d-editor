// Recovery checks for the standalone checkpoint tool.
//
// Each test owns a real `createStandalone()` surface, so the assertions run
// against the committed WebAssembly package and the envelopes a client actually
// receives. Covered: recovering the original document after several edits,
// revision safety on a stale restore, refusal to overwrite a snapshot or a
// document implicitly, bounded storage and names, the 4 MiB text budget
// including a refused replacement that preserves the saved snapshot, undo/redo
// after a restore, and isolation between documents and between surfaces.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const orbitRon = await readFile(join(repoRoot, "examples/orbit/animator.ron"), "utf8");
const orbitJson = await readFile(join(repoRoot, "animator/editor/demo/orbit.json"), "utf8");

const envelope = (result) => JSON.parse(result.content[0].text);

const keyframe = (node, time, value) => ({
  type: "set_keyframe",
  clip: "wave",
  node,
  channel: "rotation",
  time_s: time,
  value,
  interpolation: { mode: "linear" },
});

/// The document body at the current revision, the value a client would compare
/// to decide whether a restore recovered its original.
async function documentOf(tools) {
  const snapshot = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
  assert.equal(snapshot.ok, true);
  return snapshot.document;
}

async function openOrbit(tools) {
  const opened = envelope(await tools.call("animator_open", { content: orbitRon }));
  assert.equal(opened.ok, true);
  assert.equal(opened.revision, 0);
}

async function edit(tools, baseRevision, node, time, value) {
  const applied = envelope(
    await tools.call("animator_apply", { base_revision: baseRevision, command: keyframe(node, time, value) }),
  );
  assert.equal(applied.ok, true, JSON.stringify(applied));
  return applied.revision;
}

describe("standalone checkpoint recovery", () => {
  let tools;
  before(async () => {
    tools = await createStandalone();
  });
  after(async () => {
    await tools.close();
  });

  test("reports not_loaded before a document is opened", async () => {
    const surface = await createStandalone();
    try {
      for (const args of [{ operation: "list" }, { operation: "save", name: "initial" }]) {
        const body = envelope(await surface.call("animator_checkpoint", args));
        assert.deepEqual(body, {
          ok: false,
          revision: 0,
          error: { code: "not_loaded", message: "no document is loaded" },
        });
      }
    } finally {
      await surface.close();
    }
  });

  test("restores the original document after several edits and stays undoable", async () => {
    await openOrbit(tools);
    const original = await documentOf(tools);

    const saved = envelope(await tools.call("animator_checkpoint", { operation: "save", name: "initial" }));
    assert.equal(saved.ok, true);
    assert.equal(saved.revision, 0);
    assert.equal(saved.operation, "save");
    assert.deepEqual(saved.checkpoint.name, "initial");
    assert.equal(saved.checkpoint.revision, 0);
    assert.deepEqual(
      saved.checkpoints.map((entry) => entry.name),
      ["initial"],
    );
    assert.equal(saved.limit, 8);
    assert.ok(saved.total_bytes > 0);
    assert.equal(saved.total_bytes, saved.checkpoint.bytes);

    const r1 = await edit(tools, 0, "upper_arm.L", 0.25, 0.5);
    const r2 = await edit(tools, r1, "forearm.L", 0.5, -0.5);
    const r3 = await edit(tools, r2, "chest", 0.1, 0.1);
    assert.deepEqual([r1, r2, r3], [1, 2, 3]);
    const edited = await documentOf(tools);
    assert.notDeepEqual(edited, original);

    const restored = envelope(
      await tools.call("animator_checkpoint", { operation: "restore", name: "initial", base_revision: 3 }),
    );
    assert.equal(restored.ok, true);
    assert.equal(restored.revision, 4);
    assert.equal(restored.checkpoint.revision, 0);
    assert.deepEqual(await documentOf(tools), original);

    // The restore is one ordinary revision, so the edited document is still one
    // undo away and the restore itself can be reverted and replayed.
    const undone = envelope(await tools.call("animator_undo", { base_revision: 4 }));
    assert.equal(undone.ok, true);
    assert.equal(undone.revision, 5);
    assert.deepEqual(await documentOf(tools), edited);

    const redone = envelope(await tools.call("animator_redo", { base_revision: 5 }));
    assert.equal(redone.ok, true);
    assert.equal(redone.revision, 6);
    assert.deepEqual(await documentOf(tools), original);

    // A restore never consumes the snapshot: it stays available for later.
    const listed = envelope(await tools.call("animator_checkpoint", { operation: "list" }));
    assert.equal(listed.revision, 6);
    assert.equal(listed.operation, "list");
    assert.deepEqual(
      listed.checkpoints.map((entry) => entry.name),
      ["initial"],
    );
  });

  test("refuses a stale restore without touching the document or history", async () => {
    await openOrbit(tools);
    const original = await documentOf(tools);
    await tools.call("animator_checkpoint", { operation: "save", name: "initial" });
    const r1 = await edit(tools, 0, "upper_arm.L", 0.25, 0.5);
    const edited = await documentOf(tools);

    const stale = envelope(
      await tools.call("animator_checkpoint", { operation: "restore", name: "initial", base_revision: 0 }),
    );
    assert.equal(stale.ok, false);
    assert.deepEqual(stale.error, {
      code: "stale_revision",
      message: `base_revision 0 does not match current revision ${r1}`,
      expected: 0,
      actual: r1,
    });
    assert.equal(stale.revision, r1);
    assert.deepEqual(await documentOf(tools), edited);

    // History is untouched by the refused restore: one undo still lands on the
    // original document.
    const undone = envelope(await tools.call("animator_undo", { base_revision: r1 }));
    assert.equal(undone.ok, true);
    assert.deepEqual(await documentOf(tools), original);
  });

  test("refuses to overwrite a checkpoint name without replace", async () => {
    await openOrbit(tools);
    await tools.call("animator_checkpoint", { operation: "save", name: "initial" });
    const first = envelope(await tools.call("animator_checkpoint", { operation: "list" }));
    const r1 = await edit(tools, 0, "upper_arm.L", 0.25, 0.5);

    const refused = envelope(await tools.call("animator_checkpoint", { operation: "save", name: "initial" }));
    assert.equal(refused.ok, false);
    assert.equal(refused.revision, r1);
    assert.equal(refused.error.code, "invalid_argument");
    assert.match(refused.error.message, /checkpoint initial already exists; pass replace:true to replace it/);
    const unchanged = envelope(await tools.call("animator_checkpoint", { operation: "list" }));
    assert.deepEqual(unchanged.checkpoints, first.checkpoints);

    const replaced = envelope(
      await tools.call("animator_checkpoint", { operation: "save", name: "initial", replace: true }),
    );
    assert.equal(replaced.ok, true);
    assert.equal(replaced.revision, r1);
    assert.equal(replaced.checkpoint.revision, r1);
    assert.equal(replaced.checkpoints.length, 1);
    const edited = await documentOf(tools);

    // The replaced snapshot holds the edited document, not the original one.
    const restored = envelope(
      await tools.call("animator_checkpoint", { operation: "restore", name: "initial", base_revision: r1 }),
    );
    assert.equal(restored.ok, true);
    assert.equal(restored.revision, r1 + 1);
    assert.deepEqual(await documentOf(tools), edited);
  });

  test("bounds checkpoint count, name length and request shape", async () => {
    await openOrbit(tools);
    const original = await documentOf(tools);

    const cases = [
      [{ operation: "save", name: "" }, /checkpoint name must not be empty/],
      [{ operation: "save", name: "x".repeat(65) }, /checkpoint name must be at most 64 characters/],
      [{ operation: "save", name: 1 }, /invalid type: integer `1`, expected a string/],
      [{ operation: "save", name: "ok", replace: "yes" }, /invalid type: string "yes", expected a boolean/],
      [{ operation: "save" }, /missing field `name`/],
      [{ operation: "restore", name: "initial" }, /missing field `base_revision`/],
      [{ operation: "save", name: "ok", extra: true }, /unknown field `extra`/],
      [{ operation: "rewind", name: "ok" }, /unknown variant `rewind`, expected `save`, `list`, `restore` or `drop`/],
      [{}, /missing field `operation`/],
    ];
    for (const [args, pattern] of cases) {
      const result = await tools.call("animator_checkpoint", args);
      assert.equal(result.isError, true, JSON.stringify(args));
      const body = envelope(result);
      assert.equal(body.ok, false);
      assert.equal(body.error.code, "parse_error", JSON.stringify(args));
      assert.match(body.error.message, pattern, JSON.stringify(args));
      assert.equal(body.revision, 0, JSON.stringify(args));
    }
    assert.deepEqual(await documentOf(tools), original);

    // Eight snapshots fit; the ninth name is refused without dropping one.
    for (let index = 0; index < 8; index += 1) {
      const saved = envelope(await tools.call("animator_checkpoint", { operation: "save", name: `slot-${index}` }));
      assert.equal(saved.ok, true, `slot-${index}`);
      assert.equal(saved.revision, 0);
    }
    const over = envelope(await tools.call("animator_checkpoint", { operation: "save", name: "slot-8" }));
    assert.equal(over.ok, false);
    assert.equal(over.error.code, "invalid_argument");
    assert.match(over.error.message, /checkpoint limit 8 reached; drop a checkpoint first/);

    const dropped = envelope(await tools.call("animator_checkpoint", { operation: "drop", name: "slot-0" }));
    assert.equal(dropped.ok, true);
    assert.equal(dropped.revision, 0);
    assert.equal(dropped.checkpoints.length, 7);
    const again = envelope(await tools.call("animator_checkpoint", { operation: "save", name: "slot-8" }));
    assert.equal(again.ok, true);
    assert.deepEqual(
      again.checkpoints.map((entry) => entry.name),
      ["slot-1", "slot-2", "slot-3", "slot-4", "slot-5", "slot-6", "slot-7", "slot-8"],
    );

    const unknownRestore = envelope(
      await tools.call("animator_checkpoint", { operation: "restore", name: "missing", base_revision: 0 }),
    );
    assert.equal(unknownRestore.ok, false);
    assert.equal(unknownRestore.error.code, "invalid_argument");
    assert.match(unknownRestore.error.message, /unknown checkpoint missing/);

    const unknownDrop = envelope(await tools.call("animator_checkpoint", { operation: "drop", name: "missing" }));
    assert.equal(unknownDrop.ok, false);
    assert.match(unknownDrop.error.message, /unknown checkpoint missing/);
    assert.deepEqual(await documentOf(tools), original);
  });

  test("recovers past the history bound, where undo alone cannot reach the original", async () => {
    await openOrbit(tools);
    const original = await documentOf(tools);
    await tools.call("animator_checkpoint", { operation: "save", name: "initial" });

    // The store keeps 64 undo states. Seventy revisions is enough to age the
    // original document out of them.
    let revision = 0;
    for (let index = 0; index < 70; index += 1) {
      revision = await edit(tools, revision, "upper_arm.L", 0.01 * (index + 1), 0.001 * (index + 1));
    }
    assert.equal(revision, 70);
    assert.notDeepEqual(await documentOf(tools), original);

    for (let index = 0; index < 64; index += 1) {
      const undone = envelope(await tools.call("animator_undo", { base_revision: revision }));
      assert.equal(undone.ok, true);
      revision = undone.revision;
    }
    assert.equal(revision, 134);
    const exhausted = envelope(await tools.call("animator_undo", { base_revision: revision }));
    assert.equal(exhausted.ok, false);
    assert.equal(exhausted.error.code, "invalid_argument");
    assert.match(exhausted.error.message, /nothing to undo/);
    assert.equal(exhausted.revision, revision);
    assert.notDeepEqual(await documentOf(tools), original);

    const restored = envelope(
      await tools.call("animator_checkpoint", { operation: "restore", name: "initial", base_revision: revision }),
    );
    assert.equal(restored.ok, true);
    assert.equal(restored.revision, revision + 1);
    assert.deepEqual(await documentOf(tools), original);
  });

  test("refuses a save above the 4 MiB budget and keeps the saved snapshot", async () => {
    await openOrbit(tools);
    const original = await documentOf(tools);
    const baseline = envelope(await tools.call("animator_checkpoint", { operation: "save", name: "baseline" }));
    assert.equal(baseline.ok, true);
    const baselineBytes = baseline.checkpoint.bytes;

    // A validated document whose JSON text is past the 4 MiB snapshot budget:
    // the cap counts document text, so one oversized snapshot cannot displace
    // the saved one.
    const huge = structuredClone(original);
    const clip = huge.clips.find((item) => item.id === "wave");
    const track = clip.transform_tracks.find((item) => item.node === "upper_arm.L");
    const keys = Array.from({ length: 80000 }, (_, index) => ({
      time_s: index * 0.001,
      value: 0,
      interpolation: { mode: "linear" },
    }));
    track.rotation = keys;
    clip.duration_s = 80;
    assert.ok(JSON.stringify(huge).length > 4 * 1024 * 1024);

    const replaced = envelope(
      await tools.call("animator_apply", { base_revision: 0, command: { type: "replace_document", document: huge } }),
    );
    assert.equal(replaced.ok, true, JSON.stringify(replaced.error));
    const revision = replaced.revision;

    const over = envelope(await tools.call("animator_checkpoint", { operation: "save", name: "bulk" }));
    assert.equal(over.ok, false);
    assert.equal(over.revision, revision);
    assert.equal(over.error.code, "invalid_argument");
    assert.match(over.error.message, /checkpoint storage is limited to 4194304 bytes/);

    // A refused replacement leaves the earlier snapshot byte-identical, so the
    // retry cannot lose what it was meant to overwrite.
    const refused = envelope(
      await tools.call("animator_checkpoint", { operation: "save", name: "baseline", replace: true }),
    );
    assert.equal(refused.ok, false);
    assert.match(refused.error.message, /checkpoint storage is limited to 4194304 bytes/);
    const kept = envelope(await tools.call("animator_checkpoint", { operation: "list" }));
    assert.deepEqual(kept.checkpoints, [
      { name: "baseline", revision: 0, bytes: baselineBytes },
    ]);
    assert.equal(kept.total_bytes, baselineBytes);

    const restored = envelope(
      await tools.call("animator_checkpoint", { operation: "restore", name: "baseline", base_revision: revision }),
    );
    assert.equal(restored.ok, true);
    assert.deepEqual(await documentOf(tools), original);
  });

  test("keeps checkpoints isolated per document and per surface", async () => {
    await openOrbit(tools);
    const ron = await documentOf(tools);
    await tools.call("animator_checkpoint", { operation: "save", name: "initial" });

    // A successful open starts a fresh namespace, so the old snapshot cannot be
    // restored into the newly loaded document.
    const reopened = envelope(await tools.call("animator_open", { content: orbitJson }));
    assert.equal(reopened.ok, true);
    const fresh = envelope(await tools.call("animator_checkpoint", { operation: "list" }));
    assert.deepEqual(fresh.checkpoints, []);
    assert.equal(fresh.total_bytes, 0);
    const crossed = envelope(
      await tools.call("animator_checkpoint", { operation: "restore", name: "initial", base_revision: 0 }),
    );
    assert.equal(crossed.ok, false);
    assert.match(crossed.error.message, /unknown checkpoint initial/);
    assert.notDeepEqual(await documentOf(tools), ron);

    // A failed open leaves the store and its namespace in place.
    await tools.call("animator_checkpoint", { operation: "save", name: "json" });
    const failed = envelope(await tools.call("animator_open", { content: "not a document" }));
    assert.equal(failed.ok, false);
    assert.deepEqual(
      envelope(await tools.call("animator_checkpoint", { operation: "list" })).checkpoints.map((entry) => entry.name),
      ["json"],
    );

    // Two surfaces never share snapshots or revisions.
    const second = await createStandalone();
    try {
      await openOrbit(second);
      assert.deepEqual(envelope(await second.call("animator_checkpoint", { operation: "list" })).checkpoints, []);
      const missing = envelope(
        await second.call("animator_checkpoint", { operation: "restore", name: "json", base_revision: 0 }),
      );
      assert.equal(missing.ok, false);
      assert.match(missing.error.message, /unknown checkpoint json/);
      assert.equal(envelope(await second.call("animator_inspect", {})).revision, 0);
    } finally {
      await second.close();
    }
  });
});
