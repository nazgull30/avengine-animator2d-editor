// Isolated protocol checks for malformed requests and stale revisions.
//
// Each test owns one `createStandalone()` store and drives the real JSON-RPC
// session over the stdio framing loop, so the assertions cover both the refusal
// a client receives and the document snapshot behind it. Covered: malformed
// JSON-RPC lines that never reach the store, malformed tool arguments refused as
// `parse_error`, argument shapes refused as `invalid_argument`, stale base
// revisions on apply, undo and redo refused as `stale_revision`, and the loaded
// document text and revision staying unchanged after every refusal. The last
// stale undo proves the history stack was also untouched.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";

import { createSession } from "../protocol.mjs";
import { runStdio } from "../protocol-stdio.mjs";
import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const orbitRon = await readFile(join(repoRoot, "examples/orbit/animator.ron"), "utf8");
const TOOLS = JSON.parse(readFileSync(new URL("../tools.json", import.meta.url), "utf8"));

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

async function openOrbit(tools) {
  const opened = envelope(await tools.call("animator_open", { content: orbitRon }));
  assert.equal(opened.ok, true);
  assert.equal(opened.revision, 0);
}

/// The document text and revision a client can observe.
async function stateOf(tools) {
  const snapshot = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
  assert.equal(snapshot.ok, true);
  return { document: snapshot.document, revision: snapshot.revision };
}

/// Drive newline-delimited JSON-RPC requests through the real framing loop.
async function runProtocol(tools, lines) {
  const output = [];
  const session = createSession({ tools: TOOLS, call: (name, args) => tools.call(name, args), bridge: false });
  async function* input() {
    for (const line of lines) yield Buffer.from(`${line}\n`, "utf8");
  }
  await runStdio({
    input: input(),
    output: { write: (text) => output.push(text) },
    session,
  });
  return output.map((line) => JSON.parse(line));
}

const call = (id, name, args) =>
  JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

describe("isolated protocol validation", () => {
  test("malformed JSON-RPC requests never reach the document", async () => {
    const tools = await createStandalone();
    try {
      await openOrbit(tools);
      const before = await stateOf(tools);
      const messages = await runProtocol(tools, [
        "{not valid json",
        "[1,2]",
        '{"id":1,"method":"ping"}',
        '{"jsonrpc":"2.0","id":2}',
        '{"jsonrpc":"2.0","id":3,"method":"does/not/exist"}',
        '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":[]}',
        '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{}}',
        '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"animator_missing","arguments":{}}}',
        '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"animator_open","arguments":[]}}',
      ]);

      assert.deepEqual(
        messages.map((message) => message.error.code),
        [-32700, -32600, -32600, -32600, -32601, -32602, -32602, -32602, -32602],
      );
      assert.deepEqual(await stateOf(tools), before);
    } finally {
      await tools.close();
    }
  });

  test("malformed tool arguments are refused without writing", async () => {
    const tools = await createStandalone();
    try {
      await openOrbit(tools);
      const before = await stateOf(tools);
      const cases = [
        [call(1, "animator_apply", { command: keyframe("chest", 0.25, 0.1) }), "parse_error", /missing field `base_revision`/],
        [call(2, "animator_apply", { base_revision: "0", command: keyframe("chest", 0.25, 0.1) }), "parse_error", /invalid type: string "0", expected u64/],
        [call(3, "animator_apply", { base_revision: 0, command: { type: "set_keyframe", clip: "wave" } }), "parse_error", /missing field `node`/],
        [call(4, "animator_apply", { base_revision: 1, extra: true, commands: [] }), "parse_error", /unknown field `extra`/],
        [call(5, "animator_apply", { base_revision: 1, command: keyframe("chest", 0.25, 0.1), commands: [] }), "invalid_argument", /provide either command or commands, not both/],
        [call(6, "animator_undo", { base_revision: -1 }), "parse_error", /invalid value: integer `-1`, expected u64/],
        [call(7, "animator_redo", { base_revision: 1, extra: true }), "parse_error", /unknown field `extra`/],
        [call(8, "animator_open", { content: orbitRon, extra: true }), "parse_error", /unknown field `extra`/],
        [call(9, "animator_open", {}), "parse_error", /missing field `content`/],
      ];

      const messages = await runProtocol(tools, cases.map(([line]) => line));
      for (const [index, message] of messages.entries()) {
        const [line, code, pattern] = cases[index];
        assert.equal(message.jsonrpc, "2.0", line);
        assert.equal(message.id, index + 1, line);
        assert.equal(message.error, undefined, line);
        assert.equal(message.result.isError, true, line);
        const body = JSON.parse(message.result.content[0].text);
        assert.equal(body.ok, false, line);
        assert.equal(body.error.code, code, line);
        assert.match(body.error.message, pattern, line);
      }
      assert.deepEqual(await stateOf(tools), before);
    } finally {
      await tools.close();
    }
  });

  test("stale revisions on apply, undo and redo write nothing and keep history", async () => {
    const tools = await createStandalone();
    try {
      await openOrbit(tools);
      assert.deepEqual(
        envelope(await tools.call("animator_apply", { base_revision: 0, command: keyframe("upper_arm.L", 0.25, 0.5) })),
        { ok: true, revision: 1 },
      );
      const before = await stateOf(tools);

      const messages = await runProtocol(tools, [
        call(1, "animator_apply", { base_revision: 0, command: keyframe("chest", 0.25, 0.1) }),
        call(2, "animator_undo", { base_revision: 0 }),
        call(3, "animator_redo", { base_revision: 0 }),
      ]);
      for (const [index, message] of messages.entries()) {
        assert.equal(message.result.isError, true, `message ${index + 1}`);
        const body = JSON.parse(message.result.content[0].text);
        assert.deepEqual(body, {
          ok: false,
          revision: 1,
          error: {
            code: "stale_revision",
            message: "base_revision 0 does not match current revision 1",
            expected: 0,
            actual: 1,
          },
        });
      }
      assert.deepEqual(await stateOf(tools), before);

      // The refused rewinds left the history stack intact: one undo at the
      // current revision still returns to the opened document.
      assert.deepEqual(envelope(await tools.call("animator_undo", { base_revision: 1 })), { ok: true, revision: 2 });
      const undone = await stateOf(tools);
      assert.equal(undone.document.name, before.document.name);
      assert.notDeepEqual(undone.document, before.document);
    } finally {
      await tools.close();
    }
  });
});
