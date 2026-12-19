// Standalone MCP checks for bounded clip-note pages and layer-scoped edits.
//
// These run against the committed `crates/wasm/pkg` module, so the paging and
// the scope gate sit on top of the real WebAssembly store, exactly as an agent
// reaches them in stdio mode.
//
// Coverage:
//
//   1. `animator_inspect { mode: "clip_notes" }` returns only one clip's notes,
//      pages them by an opaque cursor, and reports a stable total;
//   2. a page is also bounded by serialized bytes, and no note is split;
//   3. a cursor for another clip, a malformed token, a changed revision and an
//      unknown clip are refused;
//   4. the page clip defaults to the host-configured scope clip and is refused
//      when neither exists;
//   5. a scoped `apply_proposed_edits` inside the authorized clip commits one
//      revision and one undo step, while a cross-layer edit, an edit outside the
//      clip mask, a mixed batch and a missing or stale scope are all refused
//      with the document, revision and history untouched;
//   6. the store still enforces authoring locks inside the authorized layer,
//      and direct commands outside the typed selected-edit path stay available
//      (the documented limit without strict mode);
//   7. with `AVENGINE_ANIMATOR_MCP_SCOPED_EDITING=1` every write that cannot be
//      proven inside the authorized clip and mask is refused before the store,
//      including direct commands, replacement, mixed batches, undo, redo,
//      checkpoint restore, patch and a document replacing open, while reads and
//      one typed selected edit keep working;
//   8. the first open into an empty store is still allowed under strict scope.
//
// Run with: node --test animator/mcp/tests/standalone-scope-notes.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, test } from "node:test";

import { SCOPE_CLIP_ENV, SCOPED_EDITING_ENV, composeScope } from "../scope.mjs";
import { createStandalone } from "../standalone.mjs";

const ORBIT_RON = readFileSync(
  new URL("../../../examples/orbit/animator.ron", import.meta.url),
  "utf8",
);
const CLIP = "wave";
const OTHER_CLIP = "clip-e0b08d383cd261bab5f937e19870dcb5";

const bodyOf = (result) => JSON.parse(result.content[0].text);
const okOf = (result) => {
  const body = bodyOf(result);
  assert.equal(body.ok, true, result.content[0].text);
  return body;
};
const refuseOf = (result) => {
  const body = bodyOf(result);
  assert.equal(body.ok, false, result.content[0].text);
  assert.equal(result.isError, true);
  return body;
};

const scopedEdit = (clip, node, value = 0.2, time = 0.1) => ({
  type: "apply_proposed_edits",
  edits: [{ kind: "set", clip, node, channel: "rotation", time_s: time, value }],
  selections: [{ clip, node, channels: ["rotation"], start_s: 0, end_s: 1 }],
});

describe("standalone clip-note pages and scoped edits", () => {
  let store;
  let tools;
  let unscoped;
  let stale;

  before(async () => {
    store = await createStandalone();
    tools = composeScope(store, { mode: "standalone", env: { [SCOPE_CLIP_ENV]: CLIP } });
    unscoped = composeScope(store, { mode: "standalone", env: {} });
    stale = composeScope(store, {
      mode: "standalone",
      env: { [SCOPE_CLIP_ENV]: "ghost" },
    });
  });
  after(async () => {
    await store.close();
  });
  beforeEach(async () => {
    okOf(await tools.call("animator_open", { content: ORBIT_RON }));
  });

  const snapshot = async () => okOf(await tools.call("animator_inspect", { mode: "snapshot" }));
  const documentOf = async () => (await snapshot()).document;
  const apply = async (baseRevision, command) =>
    bodyOf(await tools.call("animator_apply", { base_revision: baseRevision, command }));

  /** Replace the whole document with `notes` (and an optional mask). */
  async function writeNotes(notes, extra = (doc) => doc) {
    const read = await snapshot();
    const document = extra(structuredClone(read.document));
    document.clip_notes = notes;
    okOf(
      await tools.call("animator_apply", {
        base_revision: read.revision,
        command: { type: "replace_document", document },
      }),
    );
    return read.revision + 1;
  }

  const note = (clip, time, text) => ({ clip, time_s: time, text });

  test("clip_notes pages only the requested clip and continues by cursor", async () => {
    const revision = await writeNotes([
      note(CLIP, 0.1, "first"),
      note(OTHER_CLIP, 0.2, "other clip"),
      note(CLIP, 0.3, "second"),
      note(CLIP, 0.5, "third"),
    ]);
    const first = okOf(
      await tools.call("animator_inspect", { mode: "clip_notes", clip: CLIP, limit: 2 }),
    );
    assert.equal(first.revision, revision);
    assert.equal(first.clip, CLIP);
    assert.equal(first.total, 3);
    assert.equal(first.returned, 2);
    assert.equal(first.truncated, true);
    assert.equal(typeof first.next_cursor, "string");
    assert.deepEqual(first.notes, [
      { index: 0, time_s: 0.1, text: "first" },
      { index: 1, time_s: 0.3, text: "second" },
    ]);

    const last = okOf(
      await tools.call("animator_inspect", {
        mode: "clip_notes",
        clip: CLIP,
        limit: 2,
        cursor: first.next_cursor,
      }),
    );
    assert.equal(last.returned, 1);
    assert.equal(last.truncated, false);
    assert.equal(last.next_cursor, null);
    assert.deepEqual(last.notes, [{ index: 2, time_s: 0.5, text: "third" }]);

    // The page clip defaults to the host-configured scope clip.
    const byScope = okOf(await tools.call("animator_inspect", { mode: "clip_notes", limit: 1 }));
    assert.equal(byScope.clip, CLIP);
    assert.equal(byScope.total, 3);
  });

  test("a page is bounded by serialized bytes without splitting a note", async () => {
    const text = "n".repeat(1900);
    const notes = Array.from({ length: 40 }, (_, index) =>
      note(CLIP, index * 0.04, `${index}-${text}`),
    );
    await writeNotes(notes);
    const page = okOf(
      await tools.call("animator_inspect", { mode: "clip_notes", clip: CLIP, limit: 256 }),
    );
    assert.equal(page.total, 40);
    assert.ok(page.returned > 0 && page.returned < 40, "the byte budget must narrow the page");
    assert.equal(page.truncated, true);
    assert.equal(page.notes[0].text, `0-${text}`);
    const bytes = Buffer.byteLength(
      JSON.stringify(page.notes.map((entry) => ({ index: entry.index, time_s: entry.time_s, text: entry.text }))),
      "utf8",
    );
    assert.ok(bytes <= 64 * 1024, `page of ${bytes} bytes must fit the budget`);
  });

  test("note cursors are bound to their clip, form and revision", async () => {
    const revision = await writeNotes([
      note(CLIP, 0.1, "first"),
      note(CLIP, 0.2, "second"),
    ]);
    const page = okOf(
      await tools.call("animator_inspect", { mode: "clip_notes", clip: CLIP, limit: 1 }),
    );
    const wrongClip = refuseOf(
      await tools.call("animator_inspect", {
        mode: "clip_notes",
        clip: OTHER_CLIP,
        cursor: page.next_cursor,
      }),
    );
    assert.equal(wrongClip.error.code, "invalid_cursor");

    for (const cursor of ["not base64!", "W10", Buffer.from("[]").toString("base64url")]) {
      assert.equal(
        refuseOf(
          await tools.call("animator_inspect", { mode: "clip_notes", clip: CLIP, cursor }),
        ).error.code,
        "invalid_cursor",
      );
    }

    // A newer store revision makes the continuation ambiguous.
    okOf(
      await tools.call("animator_apply", {
        base_revision: revision,
        command: {
          type: "set_keyframe",
          clip: CLIP,
          node: "root",
          channel: "rotation",
          time_s: 0.4,
          value: 0.1,
        },
      }),
    );
    const staleCursor = refuseOf(
      await tools.call("animator_inspect", {
        mode: "clip_notes",
        clip: CLIP,
        cursor: page.next_cursor,
      }),
    );
    assert.equal(staleCursor.error.code, "stale_cursor");

    assert.equal(
      refuseOf(
        await tools.call("animator_inspect", { mode: "clip_notes", clip: "missing" }),
      ).error.code,
      "unknown_clip",
    );
    assert.equal(
      refuseOf(
        await tools.call("animator_inspect", { mode: "clip_notes", clip: CLIP, ids: [] }),
      ).error.code,
      "invalid_argument",
    );
    assert.equal(
      refuseOf(await unscoped.call("animator_inspect", { mode: "clip_notes" })).error.code,
      "invalid_argument",
    );
  });

  test("a scoped selected edit commits one revision and one undo step", async () => {
    const revision = (await snapshot()).revision;
    const applied = okOf(
      await tools.call("animator_apply", {
        base_revision: revision,
        command: scopedEdit(CLIP, "root", 0.25, 0.4),
      }),
    );
    assert.deepEqual(applied, { ok: true, revision: revision + 1 });
    const edited = await documentOf();
    const track = edited.clips
      .find((clip) => clip.id === CLIP)
      .transform_tracks.find((entry) => entry.node === "root");
    assert.equal(track.rotation.find((key) => key.time_s === 0.4).value, 0.25);

    okOf(await tools.call("animator_undo", { base_revision: revision + 1 }));
    const undone = await documentOf();
    const restored = undone.clips
      .find((clip) => clip.id === CLIP)
      .transform_tracks.find((entry) => entry.node === "root");
    assert.equal(restored.rotation.some((key) => key.time_s === 0.4), false);
  });

  test("cross-layer, masked-out, mixed, missing and stale scopes are refused atomically", async () => {
    const before = await snapshot();

    const crossLayer = refuseOf(
      await tools.call("animator_apply", {
        base_revision: before.revision,
        command: scopedEdit(OTHER_CLIP, "root"),
      }),
    );
    assert.equal(crossLayer.error.code, "out_of_scope");
    assert.equal(crossLayer.error.path, "edits[0].clip");
    assert.equal(crossLayer.revision, before.revision);

    const mixedEdit = scopedEdit(CLIP, "root");
    const mixed = refuseOf(
      await tools.call("animator_apply", {
        base_revision: before.revision,
        commands: [mixedEdit, { type: "set_locked_bones", nodes: ["chest"] }],
      }),
    );
    assert.equal(mixed.error.code, "mixed_batch");
    // A batch that is refused before any snapshot carries no revision at all.
    assert.equal(mixed.revision, undefined);

    const missing = refuseOf(
      await unscoped.call("animator_apply", {
        base_revision: before.revision,
        command: scopedEdit(CLIP, "root"),
      }),
    );
    assert.equal(missing.error.code, "scope_unavailable");

    const staleScope = refuseOf(
      await stale.call("animator_apply", {
        base_revision: before.revision,
        command: scopedEdit("ghost", "root"),
      }),
    );
    assert.equal(staleScope.error.code, "stale_scope");

    assert.deepEqual(await snapshot(), before, "no refusal may change the document");
    // The next undoable step is the edit below, not a refused command: one undo
    // returns to the same document.
    const edited = okOf(
      await tools.call("animator_apply", {
        base_revision: before.revision,
        command: scopedEdit(CLIP, "root", 0.15, 0.6),
      }),
    );
    okOf(await tools.call("animator_undo", { base_revision: edited.revision }));
    const restored = await snapshot();
    const track = restored.document.clips
      .find((clip) => clip.id === CLIP)
      .transform_tracks.find((entry) => entry.node === "root");
    assert.equal(track.rotation.some((key) => key.time_s === 0.6), false);
  });

  test("a clip mask narrows the authorized nodes of the layer", async () => {
    const read = await snapshot();
    const document = structuredClone(read.document);
    document.masks = [
      { id: "wave.mask", name: "arm", nodes: ["upper_arm.R"], slots: [], invert: false },
    ];
    document.clips.find((clip) => clip.id === CLIP).mask = "wave.mask";
    okOf(
      await tools.call("animator_apply", {
        base_revision: read.revision,
        command: { type: "replace_document", document },
      }),
    );
    const base = read.revision + 1;

    const maskedOut = refuseOf(
      await tools.call("animator_apply", {
        base_revision: base,
        command: scopedEdit(CLIP, "root"),
      }),
    );
    assert.equal(maskedOut.error.code, "out_of_scope");
    assert.equal(maskedOut.error.node, "root");
    assert.equal(maskedOut.revision, base);

    okOf(
      await tools.call("animator_apply", {
        base_revision: base,
        command: scopedEdit(CLIP, "upper_arm.R"),
      }),
    );
    const edited = await documentOf();
    const track = edited.clips
      .find((clip) => clip.id === CLIP)
      .transform_tracks.find((entry) => entry.node === "upper_arm.R");
    assert.equal(track.rotation.some((key) => key.time_s === 0.1), true);
  });

  test("the store still enforces locks, and direct commands stay available", async () => {
    const base = (await snapshot()).revision;
    okOf(
      await tools.call("animator_apply", {
        base_revision: base,
        command: { type: "set_locked_keys", keys: [{ clip: CLIP, node: "root", channel: "rotation", time_s: 0 }] },
      }),
    );
    const locked = await snapshot();
    const refused = refuseOf(
      await tools.call("animator_apply", {
        base_revision: locked.revision,
        command: {
          type: "apply_proposed_edits",
          edits: [{ kind: "set", clip: CLIP, node: "root", channel: "rotation", time_s: 0, value: 0.9 }],
          selections: [{ clip: CLIP, node: "root", channels: ["rotation"], start_s: 0, end_s: 0 }],
        },
      }),
    );
    assert.equal(refused.error.code, "invalid_argument");
    assert.match(refused.error.message, /locked/);
    assert.equal(refused.revision, locked.revision);
    assert.deepEqual(await snapshot(), locked);

    // Documented limit: only the typed selected-edit command is scoped.
    okOf(
      await tools.call("animator_apply", {
        base_revision: locked.revision,
        command: {
          type: "set_keyframe",
          clip: OTHER_CLIP,
          node: "root",
          channel: "rotation",
          time_s: 0.5,
          value: 0.1,
        },
      }),
    );
  });
});

describe("strict scoped editing over the standalone store", () => {
  let store;
  let gate;
  let admin;

  before(async () => {
    store = await createStandalone();
    admin = composeScope(store, { mode: "standalone", env: { [SCOPE_CLIP_ENV]: CLIP } });
    gate = composeScope(store, {
      mode: "standalone",
      env: { [SCOPE_CLIP_ENV]: CLIP, [SCOPED_EDITING_ENV]: "1" },
    });
  });
  after(async () => {
    await store.close();
  });
  beforeEach(async () => {
    okOf(await admin.call("animator_open", { content: ORBIT_RON }));
  });

  const snapshot = async () => okOf(await admin.call("animator_inspect", { mode: "snapshot" }));
  const strictRefusal = async (name, args, code) => {
    const body = refuseOf(await gate.call(name, args));
    assert.equal(body.error.code, code, `${name}: ${JSON.stringify(body.error)}`);
    return body;
  };

  test("reads and one typed selected edit keep working", async () => {
    const before = await snapshot();
    const notes = okOf(
      await gate.call("animator_inspect", { mode: "clip_notes", clip: CLIP, limit: 4 }),
    );
    assert.equal(notes.clip, CLIP);
    assert.ok(notes.total >= 0);
    const applied = okOf(
      await gate.call("animator_apply", {
        base_revision: before.revision,
        command: scopedEdit(CLIP, "root", 0.33, 0.45),
      }),
    );
    assert.equal(applied.revision, before.revision + 1);
  });

  test("every unprovable write is refused before the store and before history", async () => {
    okOf(
      await admin.call("animator_checkpoint", {
        operation: "save",
        name: "base",
        replace: true,
      }),
    );
    const before = await snapshot();
    const revision = before.revision;

    await strictRefusal(
      "animator_apply",
      {
        base_revision: revision,
        command: {
          type: "set_keyframe",
          clip: CLIP,
          node: "root",
          channel: "rotation",
          time_s: 0.2,
          value: 0.1,
        },
      },
      "unscoped_write",
    );
    await strictRefusal(
      "animator_apply",
      {
        base_revision: revision,
        command: { type: "replace_document", document: structuredClone(before.document) },
      },
      "unscoped_write",
    );
    await strictRefusal(
      "animator_apply",
      { base_revision: revision, commands: [scopedEdit(CLIP, "root"), { type: "set_locked_bones", nodes: ["chest"] }] },
      "mixed_batch",
    );
    await strictRefusal(
      "animator_apply",
      { base_revision: revision, commands: [{ type: "set_locked_bones", nodes: ["chest"] }] },
      "unscoped_write",
    );
    await strictRefusal("animator_undo", { base_revision: revision }, "unscoped_write");
    await strictRefusal("animator_redo", { base_revision: revision }, "unscoped_write");
    await strictRefusal(
      "animator_checkpoint",
      { operation: "restore", name: "base", base_revision: revision },
      "unscoped_write",
    );
    // The parametric motion tool writes through a replaced document, and the
    // gate is name-based, so its write is refused like every other one; its
    // read-only operations are refused with it rather than proving them here.
    await strictRefusal(
      "animator_motion",
      { operation: "apply", base_revision: revision, template: "gesture_nod" },
      "unscoped_write",
    );
    await strictRefusal("animator_motion", { operation: "catalogue" }, "unscoped_write");
    await strictRefusal(
      "animator_patch",
      {
        base_revision: revision,
        operations: [{ op: "update", kind: "clip", id: CLIP, fields: { name: "Edited" } }],
      },
      "unscoped_write",
    );
    await strictRefusal("animator_open", { content: ORBIT_RON }, "unscoped_write");

    assert.deepEqual(await snapshot(), before, "no refusal may change the document");
    // The next undoable step is the allowed edit: one undo returns to `before`.
    const edited = okOf(
      await gate.call("animator_apply", {
        base_revision: revision,
        command: scopedEdit(CLIP, "root", 0.15, 0.65),
      }),
    );
    okOf(await admin.call("animator_undo", { base_revision: edited.revision }));
    assert.deepEqual((await snapshot()).document, before.document);
  });

  test("the authorized clip mask still narrows the strict gate", async () => {
    const read = await snapshot();
    const document = structuredClone(read.document);
    document.masks = [
      { id: "wave.mask", name: "arm", nodes: ["upper_arm.R"], slots: [], invert: false },
    ];
    document.clips.find((clip) => clip.id === CLIP).mask = "wave.mask";
    okOf(
      await admin.call("animator_apply", {
        base_revision: read.revision,
        command: { type: "replace_document", document },
      }),
    );
    const base = read.revision + 1;
    const maskedOut = refuseOf(
      await gate.call("animator_apply", {
        base_revision: base,
        command: scopedEdit(CLIP, "root"),
      }),
    );
    assert.equal(maskedOut.error.code, "out_of_scope");
    assert.equal(maskedOut.revision, base);
    okOf(
      await gate.call("animator_apply", {
        base_revision: base,
        command: scopedEdit(CLIP, "upper_arm.R"),
      }),
    );
  });

  test("only the first open into an empty store is allowed", async () => {
    const fresh = await createStandalone();
    try {
      const freshGate = composeScope(fresh, {
        mode: "standalone",
        env: { [SCOPE_CLIP_ENV]: CLIP, [SCOPED_EDITING_ENV]: "1" },
      });
      okOf(await freshGate.call("animator_open", { content: ORBIT_RON }));
      const second = refuseOf(await freshGate.call("animator_open", { content: ORBIT_RON }));
      assert.equal(second.error.code, "unscoped_write");
      assert.equal(second.error.tool, "animator_open");
    } finally {
      await fresh.close();
    }
  });
});
