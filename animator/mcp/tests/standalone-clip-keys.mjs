// Standalone MCP checks for bounded clip-key pages.
//
// The committed `crates/wasm/pkg` module backs these checks, so the page sits on
// the real WebAssembly store exactly as an agent reaches it in stdio mode.
//
// Coverage:
//
//   1. `animator_inspect { mode: "clip_keys" }` lists one clip's transform keys
//      in a fixed order with their value and interpolation, and leaves the
//      revision and the document untouched;
//   2. `node` and `channels` narrow the page, an unknown clip or node is refused
//      and an empty channel list is refused before any read;
//   3. pages continue by an opaque cursor, a page is bounded by serialized
//      bytes, and a cursor for another clip, a malformed token, a changed
//      revision and a position past the key list are all refused;
//   4. path, key and time-range authoring locks are reported per key, and a
//      preview of an edit to a locked key is refused without writing;
//   5. a large rig pages through a bounded number of keys, reports the complete
//      total, and the per-channel summary keeps the affected ranges;
//   6. a preview beyond the diff scan budget reports a coarse change and the
//      compact clip summary instead of a false zero-change answer;
//   7. the advertised `animator_inspect` schema and the parser agree: every
//      advertised field is accepted by the mode that owns it, and each mode
//      still refuses the fields of another mode.
//
// Run with: node --test animator/mcp/tests/standalone-clip-keys.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, test } from "node:test";

import {
  cursorFor,
  inspectFields,
  inspectModes,
  largeDocument,
  validInspectArgs,
} from "./clip-keys-fixture.mjs";
import { INSPECT_KEYS_MODE, INSPECT_NOTES_MODE, composeScope } from "../scope.mjs";
import { createStandalone } from "../standalone.mjs";

const ORBIT_RON = readFileSync(
  new URL("../../../examples/orbit/animator.ron", import.meta.url),
  "utf8",
);
const TOOLS = JSON.parse(readFileSync(new URL("../tools.json", import.meta.url), "utf8"));
const CLIP = "wave";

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

const keysPage = async (tools, args) =>
  okOf(await tools.call("animator_inspect", { mode: INSPECT_KEYS_MODE, ...args }));

describe("standalone clip-key pages", () => {
  let store;
  let tools;

  before(async () => {
    store = await createStandalone();
    tools = composeScope(store, { mode: "standalone", env: {} });
  });

  after(async () => {
    await store.close();
  });

  beforeEach(async () => {
    assert.equal(okOf(await tools.call("animator_open", { content: ORBIT_RON })).revision, 0);
  });

  test("lists one clip's keys without reading the whole document", async () => {
    const before = okOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    const page = await keysPage(tools, { clip: CLIP, limit: 128 });
    assert.equal(page.revision, 0);
    assert.equal(page.clip, CLIP);
    assert.ok(page.duration_s > 0);
    assert.equal(page.returned, Math.min(page.total, 128));
    assert.equal(page.truncated, page.returned < page.total);
    assert.ok(page.total > 0);
    const rotations = page.keys.filter((key) => key.channel === "rotation");
    assert.ok(rotations.length > 0);
    for (const key of rotations) {
      assert.equal(typeof key.node, "string");
      assert.equal(typeof key.value, "number");
      assert.equal(typeof key.time_s, "number");
      assert.equal(key.locked, false);
      assert.ok(Number.isSafeInteger(key.index));
    }
    // Keys are grouped by track, then channel, and keep the stored time order.
    const groups = [];
    for (const key of page.keys) {
      const label = `${key.node}/${key.channel}`;
      if (groups[groups.length - 1] !== label) groups.push(label);
    }
    assert.equal(new Set(groups).size, groups.length);
    for (let index = 1; index < page.keys.length; index += 1) {
      const previous = page.keys[index - 1];
      const current = page.keys[index];
      if (previous.node === current.node && previous.channel === current.channel) {
        assert.ok(previous.time_s < current.time_s);
      }
      assert.equal(current.index, previous.index + 1);
    }
    assert.deepEqual(
      page.channels.map((channel) => channel.channel),
      ["translation", "rotation", "scale", "shear"],
    );
    const summary = page.channels.find((channel) => channel.channel === "rotation");
    assert.equal(summary.key_count, rotations.length);
    assert.equal(summary.locked_key_count, 0);

    const after = okOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.equal(after.revision, 0);
    assert.deepEqual(after.document, before.document);
  });

  test("narrows by node and channel and refuses unknown addresses", async () => {
    const full = await keysPage(tools, { clip: CLIP, limit: 128 });
    const node = full.keys[0].node;
    const narrowed = await keysPage(tools, { clip: CLIP, node, channels: ["rotation"] });
    assert.ok(narrowed.total > 0);
    assert.ok(narrowed.keys.every((key) => key.node === node && key.channel === "rotation"));
    assert.deepEqual(
      narrowed.channels.map((channel) => channel.channel),
      ["rotation"],
    );

    const unknownClip = refuseOf(await tools.call("animator_inspect", { mode: INSPECT_KEYS_MODE, clip: "ghost" }));
    assert.equal(unknownClip.error.code, "unknown_clip");
    const unknownNode = refuseOf(
      await tools.call("animator_inspect", { mode: INSPECT_KEYS_MODE, clip: CLIP, node: "ghost" }),
    );
    assert.equal(unknownNode.error.code, "unknown_node");
    const emptyChannels = refuseOf(
      await tools.call("animator_inspect", { mode: INSPECT_KEYS_MODE, clip: CLIP, channels: [] }),
    );
    assert.equal(emptyChannels.error.code, "invalid_argument");
    const unknownChannel = refuseOf(
      await tools.call("animator_inspect", {
        mode: INSPECT_KEYS_MODE,
        clip: CLIP,
        channels: ["rotation", "position"],
      }),
    );
    assert.equal(unknownChannel.error.code, "invalid_argument");
    const unknownField = refuseOf(
      await tools.call("animator_inspect", { mode: INSPECT_KEYS_MODE, clip: CLIP, time_s: 1 }),
    );
    assert.equal(unknownField.error.code, "invalid_argument");
  });

  test("pages by cursor and refuses a cursor that no longer fits", async () => {
    const first = await keysPage(tools, { clip: CLIP, limit: 2 });
    assert.equal(first.returned, 2);
    assert.equal(first.truncated, true);
    assert.equal(typeof first.next_cursor, "string");
    const second = await keysPage(tools, { clip: CLIP, limit: 2, cursor: first.next_cursor });
    assert.deepEqual(
      second.keys.map((key) => key.index),
      [2, 3],
    );
    assert.equal(second.total, first.total);

    let seen = 0;
    let cursor = first.next_cursor;
    while (cursor !== null) {
      const page = await keysPage(tools, { clip: CLIP, limit: 2, cursor });
      seen += page.returned;
      cursor = page.next_cursor;
    }
    assert.equal(seen + first.returned, first.total);

    const malformed = refuseOf(
      await tools.call("animator_inspect", { mode: INSPECT_KEYS_MODE, clip: CLIP, cursor: "not-a-cursor" }),
    );
    assert.equal(malformed.error.code, "invalid_cursor");
    const crossClip = refuseOf(
      await tools.call("animator_inspect", {
        mode: INSPECT_KEYS_MODE,
        clip: "wave",
        cursor: Buffer.from(JSON.stringify([1, 0, "other", 0]), "utf8").toString("base64url"),
      }),
    );
    assert.equal(crossClip.error.code, "invalid_cursor");

    // A page read at revision 0 is stale as soon as the store moves.
    okOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        command: {
          type: "set_keyframe",
          clip: CLIP,
          node: "head",
          channel: "rotation",
          time_s: 0.5,
          value: 0.25,
          interpolation: { mode: "linear" },
        },
      }),
    );
    const stale = refuseOf(
      await tools.call("animator_inspect", { mode: INSPECT_KEYS_MODE, clip: CLIP, cursor: first.next_cursor }),
    );
    assert.equal(stale.error.code, "stale_cursor");

    const beyond = refuseOf(
      await tools.call("animator_inspect", {
        mode: INSPECT_KEYS_MODE,
        clip: CLIP,
        cursor: Buffer.from(JSON.stringify([1, 1, CLIP, 9999]), "utf8").toString("base64url"),
      }),
    );
    assert.equal(beyond.error.code, "stale_cursor");
  });

  test("reports each authoring lock and refuses a locked edit in a preview", async () => {
    const full = await keysPage(tools, { clip: CLIP, limit: 128 });
    const rotationKeys = full.keys.filter((key) => key.channel === "rotation");
    const lockedKey = rotationKeys[1];
    const rangeKeys = rotationKeys.filter((key) => key.time_s >= 0.9 && key.time_s <= 1.1);
    const boneNode = rotationKeys[0].node;
    const keyLock = {
      clip: CLIP,
      node: lockedKey.node,
      channel: "rotation",
      time_s: lockedKey.time_s,
    };
    const range = { clip: CLIP, start_s: 0.9, end_s: 1.1 };
    okOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        commands: [
          { type: "set_locked_keys", keys: [keyLock] },
          { type: "set_locked_bones", nodes: [boneNode] },
          { type: "set_locked_time_ranges", ranges: [range] },
        ],
      }),
    );

    const page = await keysPage(tools, { clip: CLIP, limit: 128 });
    const at = new Map(page.keys.map((key) => [`${key.node}|${key.channel}|${key.time_s}`, key]));
    assert.equal(at.get(`${keyLock.node}|rotation|${keyLock.time_s}`).locked, true);
    assert.ok(
      page.keys
        .filter((key) => key.node === boneNode)
        .every((key) => key.locked === true),
      "a locked bone protects every key of its node",
    );
    for (const key of rangeKeys) {
      assert.equal(at.get(`${key.node}|${key.channel}|${key.time_s}`).locked, true);
    }
    const summary = page.channels.find((channel) => channel.channel === "rotation");
    assert.ok(summary.locked_key_count > 0);

    const preview = refuseOf(
      await tools.call("animator_apply", {
        base_revision: 1,
        command: {
          type: "set_keyframe",
          clip: CLIP,
          node: lockedKey.node,
          channel: "rotation",
          time_s: lockedKey.time_s,
          value: 0.75,
          interpolation: { mode: "linear" },
        },
        preview: true,
      }),
    );
    assert.equal(preview.error.code, "invalid_argument");
    assert.equal(okOf(await tools.call("animator_inspect", {})).revision, 1);
  });

  test("pages a large rig within one bounded reply", async () => {
    const document = largeDocument(40, 20);
    okOf(await tools.call("animator_open", { content: JSON.stringify(document) }));
    const page = await keysPage(tools, { clip: "idle", limit: 32 });
    assert.equal(page.returned, 32);
    assert.equal(page.truncated, true);
    assert.equal(page.total, 40 * 4 * 20);
    assert.ok(Buffer.byteLength(JSON.stringify(page.keys), "utf8") <= 16 * 1024);
    assert.equal(page.channels.find((channel) => channel.channel === "rotation").key_count, 40 * 20);

    let total = page.returned;
    let cursor = page.next_cursor;
    while (cursor !== null) {
      const next = await keysPage(tools, { clip: "idle", limit: 128, cursor });
      assert.ok(Buffer.byteLength(JSON.stringify(next.keys), "utf8") <= 16 * 1024);
      total += next.returned;
      cursor = next.next_cursor;
    }
    assert.equal(total, page.total);
  });


  test("a preview past the scan budget reports the change instead of zero", async () => {
    okOf(await tools.call("animator_open", { content: JSON.stringify(largeDocument(40, 20)) }));
    const preview = okOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        command: {
          type: "set_keyframe",
          clip: "idle",
          node: "chain_39",
          channel: "shear",
          time_s: 1.9,
          value: { x: 0.5, y: 0 },
          interpolation: { mode: "linear" },
        },
        preview: true,
      }),
    );
    assert.equal(preview.preview, true);
    assert.equal(preview.truncated, true);
    assert.ok(preview.change_count > 0, "a bounded scan never answers zero for a real change");
    assert.ok(preview.changes.length > 0);
    assert.ok(
      preview.changes.some((change) => change.detail === "coarse"),
      "the change past the budget is reported coarsely",
    );
    assert.equal(preview.clips.length, 1);
    const [clip] = preview.clips;
    assert.equal(clip.clip, "idle");
    assert.ok(clip.change_count > 0);
    assert.ok(clip.channels.length > 0);
    for (const index of clip.detail) {
      assert.ok(preview.changes[index] !== undefined, `detail ${index} resolves in the change list`);
    }
    assert.equal(okOf(await tools.call("animator_inspect", {})).revision, 0);
  });

  test("the advertised inspect schema matches the parser's closed modes", async () => {
    const inspect = TOOLS.find((entry) => entry.name === "animator_inspect");
    const modes = inspectModes;
    assert.deepEqual(inspect.inputSchema.properties.mode.enum, [...modes]);
    const advertised = Object.keys(inspect.inputSchema.properties).filter((key) => key !== "mode");
    const union = [...new Set(modes.flatMap((mode) => inspectFields[mode]))];
    assert.deepEqual([...advertised].sort(), [...union].sort());

    const valid = validInspectArgs;
    for (const mode of modes) {
      const args = { mode };
      for (const field of inspectFields[mode]) {
        args[field] = field === "cursor" ? cursorFor(mode) : valid[field];
      }
      const result = await tools.call("animator_inspect", args);
      const body = bodyOf(result);
      assert.notEqual(
        body.error?.code,
        "parse_error",
        `mode ${mode} refused an advertised field: ${result.content[0].text}`,
      );
      // A mode owns exactly its advertised fields: one from another mode is refused.
      const foreign = advertised.find((field) => !inspectFields[mode].includes(field));
      const refused = refuseOf(await tools.call("animator_inspect", { ...args, [foreign]: valid[foreign] }));
      assert.notEqual(refused.error.code, "unknown_clip", `${mode} is not a closed argument set`);
    }
    assert.equal(INSPECT_NOTES_MODE, "clip_notes");
    assert.equal(INSPECT_KEYS_MODE, "clip_keys");
  });
});
