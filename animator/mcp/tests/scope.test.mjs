// Unit checks for the storage-free parts of `scope.mjs`: the bridge resolves
// the authorized layer from the editor's own selection, never from the caller's
// arguments, and the note pager is bounded and cursor-checked on its own.
//
// Run with: node --test animator/mcp/tests/scope.test.mjs

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  DEFAULT_NOTE_LIMIT,
  ScopeError,
  clipNotesPage,
  composeScope,
  resolveClipScope,
  scopeClipFromEnv,
  scopedCommandsOf,
} from "../scope.mjs";

const bodyOf = (result) => JSON.parse(result.content[0].text);

const document = () => ({
  clips: [
    { id: "wave", mask: null },
    { id: "idle", mask: null },
  ],
  masks: [],
  clip_notes: [
    { clip: "wave", time_s: 0, text: "start" },
    { clip: "idle", time_s: 0, text: "other" },
    { clip: "wave", time_s: 1, text: "end" },
  ],
});

const selection = (clip) => ({
  type: "apply_proposed_edits",
  edits: [{ kind: "set", clip, node: "root", channel: "rotation", time_s: 0, value: 0.1 }],
  selections: [{ clip, node: "root", channels: ["rotation"], start_s: 0, end_s: 1 }],
});

/** Stub owner: one document, one editor selection, recorded tool calls. */
function stubOwner({ clip = "wave", revision = 3, failView = false } = {}) {
  const calls = [];
  return {
    calls,
    async call(name, args) {
      calls.push([name, args]);
      const reply = (ok, body) => ({
        content: [{ type: "text", text: JSON.stringify({ ok, ...body }) }],
        isError: !ok,
      });
      switch (name) {
        case "animator_view":
          if (failView) return reply(false, { revision, error: { code: "invalid_argument", message: "no view" } });
          return reply(true, { revision, view: { clip } });
        case "animator_inspect":
          return reply(true, { revision, document: document() });
        case "animator_apply":
          return reply(true, { revision: revision + 1 });
        default:
          return reply(true, { revision });
      }
    },
  };
}

describe("authorized layer scope", () => {
  test("the standalone scope comes from the host environment only", () => {
    assert.equal(scopeClipFromEnv({ AVENGINE_ANIMATOR_MCP_SCOPE_CLIP: "wave" }), "wave");
    assert.equal(scopeClipFromEnv({ AVENGINE_ANIMATOR_MCP_SCOPE_CLIP: "" }), null);
    assert.equal(scopeClipFromEnv({ AVENGINE_ANIMATOR_MCP_SCOPE_CLIP: "not an id!" }), null);
    assert.equal(scopeClipFromEnv({}), null);
  });

  test("the scope is the clip plus the mask the clip carries", () => {
    const masked = document();
    masked.masks = [{ id: "arm", nodes: ["upper_arm.R"], slots: [], invert: false }];
    masked.clips[0].mask = "arm";
    assert.deepEqual(resolveClipScope(masked, "wave"), { clip: "wave", mask: "arm" });
    assert.deepEqual(resolveClipScope(document(), "idle"), { clip: "idle", mask: null });
    assert.throws(
      () => resolveClipScope(document(), "ghost"),
      (error) => error instanceof ScopeError && error.code === "stale_scope",
    );
    const missingMask = document();
    missingMask.clips[0].mask = "gone";
    assert.throws(
      () => resolveClipScope(missingMask, "wave"),
      (error) => error instanceof ScopeError && error.code === "stale_scope",
    );
  });

  test("only selected-edit commands are recognized as scoped", () => {
    assert.equal(scopedCommandsOf({ command: { type: "set_keyframe" } }), null);
    assert.equal(
      scopedCommandsOf({ commands: [{ type: "set_keyframe" }, { type: "replace_document" }] }),
      null,
    );
    assert.deepEqual(scopedCommandsOf({ command: selection("wave") }), [
      { command: selection("wave"), path: "command" },
    ]);
    assert.equal(scopedCommandsOf({ commands: [selection("wave")] }).length, 1);
  });

  test("bridge mode resolves the selection and forwards an in-scope edit", async () => {
    const owner = stubOwner();
    const tools = composeScope(owner, { mode: "bridge", env: {} });
    const applied = bodyOf(
      await tools.call("animator_apply", { base_revision: 3, command: selection("wave") }),
    );
    assert.deepEqual(applied, { ok: true, revision: 4 });
    assert.deepEqual(
      owner.calls.map(([name]) => name),
      ["animator_view", "animator_inspect", "animator_apply"],
    );
  });

  test("bridge mode refuses a caller-supplied cross-layer target", async () => {
    const owner = stubOwner();
    const tools = composeScope(owner, { mode: "bridge", env: {} });
    const refused = bodyOf(
      await tools.call("animator_apply", { base_revision: 3, command: selection("idle") }),
    );
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "out_of_scope");
    assert.equal(refused.revision, 3);
    assert.equal(
      owner.calls.some(([name]) => name === "animator_apply"),
      false,
      "a refused edit must not reach the store",
    );
  });

  test("a missing or failing editor selection refuses a scoped edit", async () => {
    const empty = composeScope(stubOwner({ clip: null }), { mode: "bridge", env: {} });
    const missing = bodyOf(
      await empty.call("animator_apply", { base_revision: 3, command: selection("wave") }),
    );
    assert.equal(missing.error.code, "scope_unavailable");

    const broken = composeScope(stubOwner({ failView: true }), { mode: "bridge", env: {} });
    const unavailable = bodyOf(
      await broken.call("animator_apply", { base_revision: 3, command: selection("wave") }),
    );
    assert.equal(unavailable.error.code, "scope_unavailable");
  });

  test("commands outside the selected-edit path are forwarded unchanged", async () => {
    const owner = stubOwner();
    const tools = composeScope(owner, { mode: "bridge", env: {} });
    const direct = { type: "set_keyframe", clip: "idle" };
    const result = bodyOf(await tools.call("animator_apply", { base_revision: 3, command: direct }));
    assert.equal(result.ok, true);
    assert.deepEqual(owner.calls, [["animator_apply", { base_revision: 3, command: direct }]]);
    const inspected = bodyOf(await tools.call("animator_inspect", { mode: "summary" }));
    assert.equal(inspected.ok, true);
    assert.equal(owner.calls[1][1].mode, "summary");
  });

  test("the note read defaults to the selected clip and is bounded", async () => {
    const owner = stubOwner();
    const tools = composeScope(owner, { mode: "bridge", env: {} });
    const page = bodyOf(await tools.call("animator_inspect", { mode: "clip_notes" }));
    assert.equal(page.clip, "wave");
    assert.equal(page.total, 2);
    assert.equal(page.returned, 2);
    assert.equal(page.truncated, false);

    const explicit = bodyOf(
      await tools.call("animator_inspect", { mode: "clip_notes", clip: "idle", limit: 1 }),
    );
    assert.equal(explicit.total, 1);
    assert.equal(explicit.notes[0].text, "other");
  });
});

describe("clip note paging", () => {
  test("pages by count, clip and opaque cursor", () => {
    const first = clipNotesPage(document(), { clip: "wave", limit: 1, revision: 1 });
    assert.equal(first.total, 2);
    assert.equal(first.returned, 1);
    assert.equal(first.truncated, true);
    const second = clipNotesPage(document(), {
      clip: "wave",
      limit: 1,
      cursor: first.next_cursor,
      revision: 1,
    });
    assert.equal(second.notes[0].index, 1);
    assert.equal(second.truncated, false);
    assert.equal(second.next_cursor, null);
  });

  test("defaults the page size and rejects an unknown clip", () => {
    assert.equal(clipNotesPage(document(), { clip: "wave" }).returned, 2);
    assert.equal(DEFAULT_NOTE_LIMIT, 32);
    assert.throws(
      () => clipNotesPage(document(), { clip: "unknown" }),
      (error) => error instanceof ScopeError && error.code === "unknown_clip",
    );
    assert.throws(
      () => clipNotesPage(document(), { clip: "wave", limit: 0 }),
      (error) => error instanceof ScopeError && error.code === "invalid_argument",
    );
  });

  test("a cursor cannot be spliced across clips or revisions", () => {
    const page = clipNotesPage(document(), { clip: "wave", limit: 1, revision: 1 });
    assert.throws(
      () => clipNotesPage(document(), { clip: "idle", cursor: page.next_cursor, revision: 1 }),
      (error) => error instanceof ScopeError && error.code === "invalid_cursor",
    );
    assert.throws(
      () => clipNotesPage(document(), { clip: "wave", cursor: page.next_cursor, revision: 2 }),
      (error) => error instanceof ScopeError && error.code === "stale_cursor",
    );
    assert.throws(
      () => clipNotesPage(document(), { clip: "wave", cursor: "%%%" }),
      (error) => error instanceof ScopeError && error.code === "invalid_cursor",
    );
  });
});
