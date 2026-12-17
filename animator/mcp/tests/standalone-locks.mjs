// Focused standalone MCP checks for the four authoring lock families.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store an agent reaches over this surface.
// A bone, track, key or time-range lock is authored, read back from an
// `animator_inspect` snapshot, enforced by ordinary revisioned commands, and
// released by the matching explicit unlock command.
//
// Coverage:
//
//   1. `set_locked_bones` protects a bone record and its tracks, explains the
//      refusal, keeps the revision and document untouched, and an explicit empty
//      list unlocks it again;
//   2. a track lock protects one clip/node pair only, leaving other nodes and
//      other clips editable;
//   3. a key lock protects one exact address, so overwriting, moving or removing
//      it is refused while a sibling key stays editable;
//   4. a time-range lock protects in-range times only: insertion, removal and a
//      boundary move are refused, a value edit at an existing in-range time and
//      any out-of-range key stay editable;
//   5. a mixed batch is atomic: a refused step rolls the whole batch back with no
//      revision or history change, while unlock, edit and re-lock in one batch
//      commit as a single revision;
//   6. an `animator_apply` preview of a lock command reports the change and
//      writes nothing, and malformed lock lists are refused before any write.
//
// Run with: node --test animator/mcp/tests/standalone-locks.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, test } from "node:test";

import { createStandalone } from "../standalone.mjs";

const ORBIT_RON = readFileSync(new URL("../../../examples/orbit/animator.ron", import.meta.url), "utf8");
const CLIP = "wave";

const bodyOf = (result) => JSON.parse(result.content[0].text);
const okOf = (result) => {
  const body = bodyOf(result);
  assert.equal(body.ok, true, result.content[0].text);
  return body;
};

describe("standalone authoring locks", () => {
  let tools;

  before(async () => {
    tools = await createStandalone();
  });
  after(async () => {
    await tools.close();
  });
  beforeEach(async () => {
    okOf(await tools.call("animator_open", { content: ORBIT_RON }));
  });

  const apply = async (baseRevision, command) =>
    bodyOf(await tools.call("animator_apply", { base_revision: baseRevision, command }));

  const applyBatch = async (baseRevision, commands) =>
    bodyOf(await tools.call("animator_apply", { base_revision: baseRevision, commands }));

  const snapshot = async () => {
    const body = okOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    return body.document;
  };

  const keyframe = (node, time, value) => ({
    type: "set_keyframe",
    clip: CLIP,
    node,
    channel: "rotation",
    time_s: time,
    value,
    interpolation: { mode: "linear" },
  });

  test("a bone lock protects the whole bone and an empty list unlocks it", async () => {
    assert.deepEqual(okOf(await tools.call("animator_apply", {
      base_revision: 0,
      command: { type: "set_locked_bones", nodes: ["chest"] },
    })), { ok: true, revision: 1 });
    const locked = await snapshot();
    assert.deepEqual(locked.locked_bones, ["chest"]);

    const refused = await apply(1, keyframe("chest", 0.3, 0.1));
    assert.equal(refused.ok, false);
    assert.equal(refused.revision, 1);
    assert.equal(refused.error.code, "invalid_argument");
    assert.match(
      refused.error.message,
      /bone "chest" is locked; unlock it with set_locked_bones before editing/,
    );
    assert.deepEqual(await snapshot(), locked, "a refusal must not change the document");

    // Another bone stays editable, and the refusal left the history untouched:
    // the successful edit is the next undoable step.
    assert.deepEqual(okOf(await tools.call("animator_apply", {
      base_revision: 1,
      command: keyframe("head", 0.3, 0.1),
    })), { ok: true, revision: 2 });
    assert.deepEqual(okOf(await tools.call("animator_undo", { base_revision: 2 })), {
      ok: true,
      revision: 3,
    });
    const undone = await snapshot();
    assert.equal(undone.clips.find((clip) => clip.id === CLIP).transform_tracks
      .find((track) => track.node === "head").rotation.some((key) => key.time_s === 0.3), false);

    // The explicit unlock is never blocked by the lock it removes.
    assert.deepEqual(okOf(await tools.call("animator_apply", {
      base_revision: 3,
      command: { type: "set_locked_bones", nodes: [] },
    })), { ok: true, revision: 4 });
    assert.deepEqual((await snapshot()).locked_bones, undefined);
    assert.deepEqual(okOf(await tools.call("animator_apply", {
      base_revision: 4,
      command: keyframe("chest", 0.3, 0.1),
    })), { ok: true, revision: 5 });
  });

  test("a track lock protects one clip and node pair only", async () => {
    assert.deepEqual(okOf(await tools.call("animator_apply", {
      base_revision: 0,
      command: { type: "set_locked_tracks", tracks: [{ clip: CLIP, node: "head" }] },
    })), { ok: true, revision: 1 });
    assert.deepEqual((await snapshot()).locked_tracks, [{ clip: CLIP, node: "head" }]);

    const refused = await apply(1, keyframe("head", 0.25, 0.1));
    assert.equal(refused.error.code, "invalid_argument");
    assert.match(
      refused.error.message,
      /track "head" of clip "wave" is locked; unlock it with set_locked_tracks before editing/,
    );

    // The same node in another clip and another node in this clip stay editable.
    const otherClip = (await snapshot()).clips.find((clip) => clip.id !== CLIP);
    const otherNode = await apply(1, keyframe("upper_arm.L", 0.25, 0.1));
    assert.deepEqual(otherNode, { ok: true, revision: 2 });
    const sameNodeOtherClip = await tools.call("animator_apply", {
      base_revision: 2,
      command: { ...keyframe("head", 0.25, 0.1), clip: otherClip.id },
    });
    assert.deepEqual(okOf(sameNodeOtherClip), { ok: true, revision: 3 });

    assert.deepEqual(okOf(await tools.call("animator_apply", {
      base_revision: 3,
      command: { type: "set_locked_tracks", tracks: [] },
    })), { ok: true, revision: 4 });
    assert.deepEqual(okOf(await tools.call("animator_apply", {
      base_revision: 4,
      command: keyframe("head", 0.25, 0.1),
    })), { ok: true, revision: 5 });
  });

  test("a key lock protects one exact address and leaves sibling keys editable", async () => {
    const lockedKey = { clip: CLIP, node: "head", channel: "rotation", time_s: 0.5 };
    assert.deepEqual(okOf(await tools.call("animator_apply", {
      base_revision: 0,
      command: { type: "set_locked_keys", keys: [lockedKey] },
    })), { ok: true, revision: 1 });
    assert.deepEqual((await snapshot()).locked_keys, [lockedKey]);

    for (const command of [
      keyframe("head", 0.5, 0.9),
      { type: "move_keyframe", clip: CLIP, node: "head", channel: "rotation", from_time_s: 0.5, to_time_s: 1.25 },
      { type: "remove_keyframe", clip: CLIP, node: "head", channel: "rotation", time_s: 0.5 },
    ]) {
      const refused = await apply(1, command);
      assert.equal(refused.ok, false, command.type);
      assert.equal(refused.revision, 1, command.type);
      assert.equal(refused.error.code, "invalid_argument", command.type);
      assert.match(refused.error.message, /is locked; unlock it with set_locked_keys/);
    }

    // A sibling key of the same channel is still authored normally.
    assert.deepEqual(okOf(await tools.call("animator_apply", {
      base_revision: 1,
      command: keyframe("head", 0.75, 0.4),
    })), { ok: true, revision: 2 });

    assert.deepEqual(okOf(await tools.call("animator_apply", {
      base_revision: 2,
      command: { type: "set_locked_keys", keys: [] },
    })), { ok: true, revision: 3 });
    assert.deepEqual(okOf(await tools.call("animator_apply", {
      base_revision: 3,
      command: keyframe("head", 0.5, 0.9),
    })), { ok: true, revision: 4 });
  });

  test("a time range lock protects in-range key times only", async () => {
    assert.deepEqual(okOf(await tools.call("animator_apply", {
      base_revision: 0,
      command: {
        type: "set_locked_time_ranges",
        ranges: [{ clip: CLIP, start_s: 0.5, end_s: 1.0 }],
      },
    })), { ok: true, revision: 1 });
    assert.deepEqual((await snapshot()).locked_time_ranges, [
      { clip: CLIP, start_s: 0.5, end_s: 1.0 },
    ]);

    for (const command of [
      keyframe("head", 0.6, 0.1),
      { type: "move_keyframe", clip: CLIP, node: "head", channel: "rotation", from_time_s: 1.0, to_time_s: 1.25 },
      { type: "remove_keyframe", clip: CLIP, node: "head", channel: "rotation", time_s: 0.75 },
    ]) {
      const refused = await apply(1, command);
      assert.equal(refused.ok, false, JSON.stringify(command));
      assert.equal(refused.revision, 1);
      assert.equal(refused.error.code, "invalid_argument");
      assert.match(
        refused.error.message,
        /is inside locked time range 0\.5\.\.=1 of clip wave; unlock it with set_locked_time_ranges/,
      );
    }

    // A value edit at an already keyed in-range time keeps the protected set and
    // passes; keys outside the range stay editable.
    assert.deepEqual(okOf(await tools.call("animator_apply", {
      base_revision: 1,
      command: keyframe("head", 0.75, 0.4),
    })), { ok: true, revision: 2 });
    assert.deepEqual(okOf(await tools.call("animator_apply", {
      base_revision: 2,
      command: keyframe("head", 1.25, 0.2),
    })), { ok: true, revision: 3 });

    assert.deepEqual(okOf(await tools.call("animator_apply", {
      base_revision: 3,
      command: { type: "set_locked_time_ranges", ranges: [] },
    })), { ok: true, revision: 4 });
    assert.deepEqual(okOf(await tools.call("animator_apply", {
      base_revision: 4,
      command: keyframe("head", 0.6, 0.1),
    })), { ok: true, revision: 5 });
  });

  test("a mixed batch is atomic and unlock, edit and re-lock commit as one step", async () => {
    const before = await snapshot();
    const refused = await applyBatch(0, [
      { type: "set_locked_bones", nodes: ["chest"] },
      keyframe("chest", 0.3, 0.1),
      keyframe("head", 0.3, 0.1),
    ]);
    assert.equal(refused.ok, false);
    assert.equal(refused.revision, 0);
    assert.equal(refused.error.code, "invalid_argument");

    // A failed batch changes neither the document, nor the revision, nor history:
    // the first undoable step is still the document that was opened.
    assert.deepEqual(await snapshot(), before);
    assert.equal((await tools.call("animator_undo", { base_revision: 0 })).isError, true);

    // Lock, edit through an unlock and re-lock in one atomic batch is one step,
    // and one undo restores the locked, unedited document.
    assert.deepEqual(okOf(await tools.call("animator_apply", {
      base_revision: 0,
      commands: [
        { type: "set_locked_bones", nodes: ["chest"] },
        { type: "set_locked_bones", nodes: [] },
        keyframe("chest", 0.3, 0.1),
        { type: "set_locked_bones", nodes: ["chest"] },
      ],
    })), { ok: true, revision: 1 });
    const committed = await snapshot();
    assert.deepEqual(committed.locked_bones, ["chest"]);
    assert.deepEqual(okOf(await tools.call("animator_undo", { base_revision: 1 })), {
      ok: true,
      revision: 2,
    });
    assert.deepEqual(await snapshot(), before);
  });

  test("a lock preview writes nothing and malformed lock lists are refused", async () => {
    const before = await snapshot();
    const preview = bodyOf(await tools.call("animator_apply", {
      base_revision: 0,
      command: { type: "set_locked_bones", nodes: ["chest"] },
      preview: true,
    }));
    assert.equal(preview.ok, true);
    assert.equal(preview.revision, 0);
    assert.equal(preview.next_revision, 1);
    assert.ok(preview.change_count > 0);
    assert.deepEqual(await snapshot(), before, "a preview must not write");

    const malformed = [
      [{ type: "set_locked_bones", nodes: ["chest", "chest"] }, "invalid_argument"],
      [{ type: "set_locked_bones", nodes: ["missing"] }, "unknown_id"],
      [{ type: "set_locked_tracks", tracks: [{ clip: "missing", node: "head" }] }, "unknown_id"],
      [{ type: "set_locked_tracks", tracks: [{ clip: CLIP, node: "missing" }] }, "unknown_id"],
      [
        { type: "set_locked_keys", keys: [{ clip: CLIP, node: "head", channel: "rotation", time_s: 9.5 }] },
        "unknown_id",
      ],
      [
        { type: "set_locked_time_ranges", ranges: [{ clip: CLIP, start_s: 1.0, end_s: 0.5 }] },
        "invalid_argument",
      ],
      [
        { type: "set_locked_time_ranges", ranges: [{ clip: CLIP, start_s: 0.5, end_s: 9.5 }] },
        "invalid_argument",
      ],
    ];
    for (const [command, code] of malformed) {
      const refused = await apply(0, command);
      assert.equal(refused.ok, false, JSON.stringify(command));
      assert.equal(refused.revision, 0);
      assert.equal(refused.error.code, code, JSON.stringify(command));
    }
    assert.deepEqual((await snapshot()).locked_bones, undefined);
  });
});
