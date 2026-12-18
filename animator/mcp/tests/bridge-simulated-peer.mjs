// Isolated acceptance for the loopback bridge: one ephemeral listener, one
// simulated browser peer, no browser, no editor session and no live service.
//
// Run with: node --test animator/mcp/tests/bridge-simulated-peer.mjs

import assert from "node:assert/strict";
import test from "node:test";

import {
  BRIDGE_PROTOCOL,
  BridgeError,
  bridgeConfigFromEnv,
  validateLocalOrigin,
} from "../bridge-protocol.mjs";
import { createBridge } from "../bridge.mjs";
import {
  Peer,
  TEST_ACCEPT,
  TEST_ORIGIN,
  TEST_SECRET,
  clientFrame,
  failureResult,
  pngBase64,
  previewResult,
  screenshotResult,
  textResult,
  viewState,
} from "./bridge-peer.mjs";

const VIDEO_ID = "0123456789abcdef0123456789abcdef";
const OTHER_ID = "fedcba9876543210fedcba9876543210";

/** Start one bridge on an ephemeral loopback port. */
async function startBridge(t, overrides = {}) {
  const lines = [];
  const bridge = await createBridge({
    config: { origin: TEST_ORIGIN, secret: TEST_SECRET, port: 0 },
    timeouts: { handshakeMs: 1_000, authMs: 1_000, toolMs: 500, writeMs: 1_000 },
    stderr: (line) => lines.push(line),
    ...overrides,
  });
  t.after(async () => {
    await bridge.close();
  });
  return { bridge, lines };
}

/** Open a peer, upgrade and authenticate. */
async function authenticatedPeer(bridge, options = {}) {
  const peer = await Peer.connect(bridge.port);
  peer.upgrade(options.upgrade);
  assert.equal(await peer.readHttpStatus(), 101);
  peer.authenticate(options.auth);
  const acknowledged = await peer.nextJson();
  assert.deepEqual(acknowledged, { type: "bridge_auth_ok", protocol: BRIDGE_PROTOCOL });
  return peer;
}

function closeCode(closed) {
  return closed === null ? null : closed.code;
}

function closeReason(closed) {
  return closed === null ? null : closed.reason;
}

test("bridge configuration follows the reference rules", () => {
  assert.equal(bridgeConfigFromEnv({}), null);
  assert.equal(bridgeConfigFromEnv({ AVENGINE_ANIMATOR_MCP_BRIDGE: "" }), null);
  assert.equal(bridgeConfigFromEnv({ AVENGINE_ANIMATOR_MCP_BRIDGE: "0" }), null);
  assert.throws(
    () => bridgeConfigFromEnv({ AVENGINE_ANIMATOR_MCP_BRIDGE: "yes" }),
    /must be 1 to enable WebSocket bridge mode/,
  );
  assert.throws(
    () => bridgeConfigFromEnv({ AVENGINE_ANIMATOR_MCP_BRIDGE: "1" }),
    /AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN is required/,
  );
  assert.throws(
    () =>
      bridgeConfigFromEnv({
        AVENGINE_ANIMATOR_MCP_BRIDGE: "1",
        AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN: TEST_ORIGIN,
      }),
    /AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET is required/,
  );
  assert.throws(
    () =>
      bridgeConfigFromEnv({
        AVENGINE_ANIMATOR_MCP_BRIDGE: "1",
        AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN: TEST_ORIGIN,
        AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET: "short",
      }),
    /must be at least 16 bytes/,
  );
  assert.throws(
    () =>
      bridgeConfigFromEnv({
        AVENGINE_ANIMATOR_MCP_BRIDGE: "1",
        AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN: TEST_ORIGIN,
        AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET: "0123456789abcde\u0001",
      }),
    /contains control characters/,
  );
  for (const port of ["abc", "-1", "70000", "5 5"]) {
    assert.throws(
      () =>
        bridgeConfigFromEnv({
          AVENGINE_ANIMATOR_MCP_BRIDGE: "1",
          AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN: TEST_ORIGIN,
          AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET: TEST_SECRET,
          AVENGINE_ANIMATOR_MCP_BRIDGE_PORT: port,
        }),
      /AVENGINE_ANIMATOR_MCP_BRIDGE_PORT must be 0\.\.=65535/,
      port,
    );
  }
  assert.deepEqual(
    bridgeConfigFromEnv({
      AVENGINE_ANIMATOR_MCP_BRIDGE: "1",
      AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN: "https://[::1]:8443",
      AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET: TEST_SECRET,
      AVENGINE_ANIMATOR_MCP_BRIDGE_PORT: "5173",
    }),
    { origin: "https://[::1]:8443", secret: TEST_SECRET, port: 5173 },
  );
});

test("local origins are exact and loopback only", () => {
  for (const origin of [
    "http://localhost:5173",
    "http://127.0.0.1:4173",
    "https://[::1]:8443",
    "http://localhost",
  ]) {
    assert.doesNotThrow(() => validateLocalOrigin(origin), origin);
  }
  for (const origin of [
    "http://example.com",
    "http://localhost:5173/path",
    "ws://localhost:5173",
    "http://user@localhost:5173",
    "http://localhost:bad",
    "",
  ]) {
    assert.throws(() => validateLocalOrigin(origin), undefined, origin);
  }
});

test("createBridge refuses to start without the opt-in environment", async () => {
  await assert.rejects(
    createBridge({ env: {} }),
    (error) => error.code === "bridge_disabled",
  );
});

test("discovery line reports only the bound loopback port", async (t) => {
  const { bridge, lines } = await startBridge(t);
  assert.equal(lines.length, 1);
  assert.equal(
    lines[0],
    `avengine-animator-mcp: bridge listening on ws://127.0.0.1:${bridge.port}/mcp`,
  );
  assert.ok(!lines[0].includes(TEST_SECRET));
  assert.ok(!lines[0].includes(TEST_ORIGIN));
  assert.ok(bridge.port > 0);
});

test("a generic tool request is forwarded and correlated", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const pending = bridge.call("animator_open", { content: "{ }", format: "ron" });
  const request = await peer.nextJson();
  assert.deepEqual(request, {
    type: "tool_request",
    id: "1",
    name: "animator_open",
    arguments: { content: "{ }", format: "ron" },
  });
  const result = {
    content: [{ type: "text", text: JSON.stringify({ ok: true, revision: 0 }) }],
    isError: false,
  };
  peer.sendText({ type: "tool_result", id: "1", result });
  assert.deepEqual(await pending, result);

  const second = bridge.call("animator_inspect", { mode: "summary" });
  const secondRequest = await peer.nextJson();
  assert.equal(secondRequest.id, "2");
  peer.sendText({
    type: "tool_result",
    id: "2",
    result: {
      content: [{ type: "text", text: JSON.stringify({ ok: false }) }],
      isError: true,
    },
  });
  assert.equal((await second).isError, true);

  // The read-only inspect order mode is a plain argument and result passthrough:
  // the bridge neither rewrites the mode nor the dependency-ordered envelope.
  const orderEnvelope = {
    ok: true,
    revision: 2,
    order: {
      driver_prepass: [{ id: "rootToMid", document_index: 1, driver_depth: 0 }],
      constraint_stack: [{ id: "pin", document_index: 0 }],
    },
  };
  const third = bridge.call("animator_inspect", { mode: "order" });
  const thirdRequest = await peer.nextJson();
  assert.equal(thirdRequest.id, "3");
  assert.deepEqual(thirdRequest.arguments, { mode: "order" });
  const orderResult = {
    content: [{ type: "text", text: JSON.stringify(orderEnvelope) }],
    isError: false,
  };
  peer.sendText({ type: "tool_result", id: "3", result: orderResult });
  assert.deepEqual(await third, orderResult);
});

test("a batch apply is forwarded as one request and its refusal is echoed", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);

  // The bridge neither splits a batch into one request per command nor repairs
  // it: the whole atomic batch travels as one tool_request at the caller's
  // revision, so the editor commits or rolls it back in a single revision.
  const commands = [
    {
      type: "set_keyframe",
      clip: "wave",
      node: "forearm.R",
      channel: "rotation",
      time_s: 0.5,
      value: 0.25,
      interpolation: { mode: "linear" },
    },
    { type: "remove_keyframe", clip: "wave", node: "forearm.R", channel: "rotation", time_s: 9.99 },
  ];
  const pending = bridge.call("animator_apply", { base_revision: 2, commands });
  const request = await peer.nextJson();
  assert.deepEqual(request, {
    type: "tool_request",
    id: "1",
    name: "animator_apply",
    arguments: { base_revision: 2, commands },
  });

  // One failed batch reports one result, carrying the unchanged revision and
  // the failing command's error, and the next call takes the next id.
  const refusal = textResult({ ok: false, revision: 2, error: { code: "unknown_id", message: "unknown rotation keyframe at time 9.99" } }, true);
  peer.sendText({ type: "tool_result", id: "1", result: refusal });
  assert.deepEqual(await pending, refusal);

  const next = bridge.call("animator_apply", { base_revision: 2, commands: [commands[0]] });
  const nextRequest = await peer.nextJson();
  assert.equal(nextRequest.id, "2");
  assert.deepEqual(nextRequest.arguments, { base_revision: 2, commands: [commands[0]] });
  const committed = textResult({ ok: true, revision: 3 }, false);
  peer.sendText({ type: "tool_result", id: "2", result: committed });
  assert.deepEqual(await next, committed);
});

test("a preview request is forwarded as a proposal, never committed locally", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const command = {
    type: "set_keyframe",
    clip: "wave",
    node: "forearm.R",
    channel: "rotation",
    time_s: 0.5,
    value: 0.25,
    interpolation: { mode: "linear" },
  };

  // The browser peer owns the only document store and answers the switch from
  // a throwaway copy, so the request must reach it with `preview` intact.
  const pending = bridge.call("animator_apply", { base_revision: 2, command, preview: true });
  const request = await peer.nextJson();
  assert.deepEqual(request, {
    type: "tool_request",
    id: "1",
    name: "animator_apply",
    arguments: { base_revision: 2, command, preview: true },
  });
  const proposal = textResult(
    {
      ok: true,
      revision: 2,
      next_revision: 3,
      preview: true,
      change_count: 1,
      truncated: false,
      changes: [
        {
          path: "/clips/wave/transform_tracks/forearm.R/rotation/0.5",
          change: "added",
          after: '{"time_s":0.5,"value":0.25,"interpolation":{"mode":"linear"}}',
        },
      ],
    },
    false,
  );
  peer.sendText({ type: "tool_result", id: "1", result: proposal });
  assert.deepEqual(await pending, proposal);

  // The same proposal without the switch is the ordinary commit path.
  const commit = bridge.call("animator_apply", { base_revision: 2, command });
  const commitRequest = await peer.nextJson();
  assert.deepEqual(commitRequest, {
    type: "tool_request",
    id: "2",
    name: "animator_apply",
    arguments: { base_revision: 2, command },
  });
  const committed = textResult({ ok: true, revision: 3 }, false);
  peer.sendText({ type: "tool_result", id: "2", result: committed });
  assert.deepEqual(await commit, committed);
});

test("a two-variant comparison is forwarded verbatim and its envelope echoed", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const first = [
    {
      type: "set_keyframe",
      clip: "wave",
      node: "pelvis",
      channel: "rotation",
      time_s: 0.25,
      value: 0.4,
      interpolation: { mode: "linear" },
    },
  ];
  const second = [{ ...first[0], value: 0.9 }];
  const args = {
    base_revision: 2,
    preview: true,
    variants: [first, second],
    sample: { skin: "orbit", clip: "wave", times_s: [0, 0.25], nodes: ["pelvis"] },
  };
  const pending = bridge.call("animator_apply", args);
  const request = await peer.nextJson();
  assert.deepEqual(request, {
    type: "tool_request",
    id: "1",
    name: "animator_apply",
    arguments: args,
  });
  const compared = textResult(
    {
      ok: true,
      revision: 2,
      preview: true,
      variants: [
        { index: 0, next_revision: 3, change_count: 1, truncated: false, changed_node_ids: ["pelvis"], clips: [] },
        { index: 1, next_revision: 3, change_count: 1, truncated: false, changed_node_ids: ["pelvis"], clips: [] },
      ],
      sample: {
        clip: "wave",
        pose: null,
        skin: "orbit",
        times_s: [0, 0.25],
        times: [
          { time_s: 0, difference_count: 0, truncated: false, nodes: [], slots: [] },
          { time_s: 0.25, difference_count: 0, truncated: false, nodes: [], slots: [] },
        ],
        difference_count: 0,
        truncated: false,
      },
    },
    false,
  );
  peer.sendText({ type: "tool_result", id: "1", result: compared });
  assert.deepEqual(await pending, compared);

  // A refused proposal keeps its store error body and variant index.
  const refusedArgs = {
    ...args,
    variants: [first, [{ type: "not_a_command" }]],
  };
  const refusedPending = bridge.call("animator_apply", refusedArgs);
  const refusedRequest = await peer.nextJson();
  assert.deepEqual(refusedRequest.arguments, refusedArgs);
  const refusal = textResult(
    {
      ok: false,
      revision: 2,
      variant: 1,
      error: { code: "parse_error", message: "parse arguments: variants[1].commands[0]" },
    },
    true,
  );
  peer.sendText({ type: "tool_result", id: refusedRequest.id, result: refusal });
  assert.deepEqual(await refusedPending, refusal);
});

test("a forwarded preview refusal keeps the store's error body", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const pending = bridge.call("animator_apply", {
    base_revision: 9,
    command: { type: "remove_keyframe", clip: "wave", node: "pelvis", channel: "rotation", time_s: 9.99 },
    preview: true,
  });
  const request = await peer.nextJson();
  const refusal = textResult(
    {
      ok: false,
      revision: 2,
      error: {
        code: "stale_revision",
        message: "base_revision 9 does not match current revision 2",
        expected: 9,
        actual: 2,
      },
    },
    true,
  );
  peer.sendText({ type: "tool_result", id: request.id, result: refusal });
  assert.deepEqual(await pending, refusal);
});

test("no peer and lost peers are errors, never a local fallback", async (t) => {
  const { bridge } = await startBridge(t);
  await assert.rejects(bridge.call("animator_inspect", {}), (error) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.kind, "unavailable");
    assert.equal(error.message, "bridge unavailable: no browser peer connected");
    assert.equal(error.rpcCode, -32603);
    return true;
  });

  const peer = await authenticatedPeer(bridge);
  peer.destroy();
  await bridge.close();
  await assert.rejects(bridge.call("animator_inspect", {}), (error) => {
    assert.equal(error.kind, "shutdown");
    assert.equal(error.message, "bridge unavailable: server is shutting down");
    return true;
  });
});

test("an authenticated peer disconnect fails a pending request", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const pending = bridge.call("animator_inspect", { mode: "summary" });
  await peer.nextJson();
  peer.destroy();
  await assert.rejects(pending, (error) => {
    assert.equal(error.kind, "disconnected");
    assert.equal(error.message, "bridge unavailable: browser peer disconnected");
    return true;
  });
});

test("only one tool request may be pending", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const first = bridge.call("animator_inspect", {});
  await peer.nextJson();
  await assert.rejects(bridge.call("animator_inspect", {}), (error) => {
    assert.equal(error.kind, "protocol");
    assert.equal(error.message, "bridge protocol error: only one tool request may be pending");
    return true;
  });
  peer.sendText({
    type: "tool_result",
    id: "1",
    result: { content: [{ type: "text", text: "{}" }], isError: false },
  });
  assert.equal((await first).isError, false);
});

test("a missing tool result times out and clears the pending slot", async (t) => {
  const { bridge } = await startBridge(t, {
    timeouts: { handshakeMs: 1_000, authMs: 1_000, toolMs: 150, writeMs: 1_000 },
  });
  const peer = await authenticatedPeer(bridge);
  const pending = bridge.call("animator_inspect", {});
  await peer.nextJson();
  await assert.rejects(pending, (error) => {
    assert.equal(error.kind, "timeout");
    assert.equal(error.message, "bridge timeout: no tool result within 30s");
    return true;
  });
  // The connection is still usable after a timeout.
  const next = bridge.call("animator_inspect", {});
  const request = await peer.nextJson();
  peer.sendText({
    type: "tool_result",
    id: request.id,
    result: { content: [{ type: "text", text: "{}" }], isError: false },
  });
  assert.equal((await next).isError, false);
});

test("preview results are validated including echoed times and PNG bytes", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const times = [0, 0.25, 1];
  const pending = bridge.call("animator_preview", {
    clip: "walk",
    times_s: times,
    cell_width: 128,
    columns: 3,
  });
  const request = await peer.nextJson();
  assert.equal(request.name, "animator_preview");
  peer.sendText({ type: "tool_result", id: request.id, result: previewResult(times) });
  const result = await pending;
  assert.equal(result.content.length, 2);
  assert.equal(result.content[1].mimeType, "image/png");

  // A wrongly echoed time list is a protocol violation.
  const bad = bridge.call("animator_preview", { times_s: [0, 1] });
  const badRequest = await peer.nextJson();
  peer.sendText({ type: "tool_result", id: badRequest.id, result: previewResult([0]) });
  await assert.rejects(bad, (error) => {
    assert.equal(error.kind, "protocol");
    assert.equal(error.message, "bridge protocol error: invalid tool result");
    return true;
  });
  assert.equal(closeCode(await peer.waitClosed()), 1002);
  assert.equal(closeReason(await peer.waitClosed()), "invalid tool result");
});

test("preview failures keep the single-text error shape", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const pending = bridge.call("animator_preview", { times_s: [0] });
  const request = await peer.nextJson();
  peer.sendText({
    type: "tool_result",
    id: request.id,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            ok: false,
            revision: 4,
            error: { code: "invalid_argument", message: "times_s out of range" },
          }),
        },
      ],
      isError: true,
    },
  });
  const result = await pending;
  assert.equal(result.isError, true);
});

test("export video transfers keep offset, length and lifecycle bounds", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const size = 100;
  const sha256 = "a".repeat(64);

  const begin = bridge.call("animator_export_video", {
    action: "begin",
    options: {
      clip: "walk",
      skin: "default",
      format: "webm",
      preset: "standard",
      background: "#20242c",
      repeats: 1,
    },
  });
  let request = await peer.nextJson();
  assert.equal(request.name, "animator_export_video");
  peer.sendText({
    type: "tool_result",
    id: request.id,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({ id: VIDEO_ID, state: "running", progress: 0 }),
        },
      ],
      isError: false,
    },
  });
  await begin;

  const status = bridge.call("animator_export_video", { action: "status", id: VIDEO_ID });
  request = await peer.nextJson();
  peer.sendText({
    type: "tool_result",
    id: request.id,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            id: VIDEO_ID,
            state: "ready",
            size,
            sha256,
            mime: "video/webm",
          }),
        },
      ],
      isError: false,
    },
  });
  await status;

  const chunk = bridge.call("animator_export_video", {
    action: "chunk",
    id: VIDEO_ID,
    offset: 0,
  });
  request = await peer.nextJson();
  peer.sendText({
    type: "tool_result",
    id: request.id,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            id: VIDEO_ID,
            state: "chunk",
            offset: 0,
            data: Buffer.alloc(size).toString("base64"),
          }),
        },
      ],
      isError: false,
    },
  });
  await chunk;

  const end = bridge.call("animator_export_video", { action: "end", id: VIDEO_ID });
  request = await peer.nextJson();
  peer.sendText({
    type: "tool_result",
    id: request.id,
    result: {
      content: [
        { type: "text", text: JSON.stringify({ state: "ended", id: VIDEO_ID }) },
      ],
      isError: false,
    },
  });
  await end;

  // A short chunk is refused: the declared size is enforced, not trusted.
  const shortChunk = bridge.call("animator_export_video", {
    action: "chunk",
    id: VIDEO_ID,
    offset: 0,
  });
  request = await peer.nextJson();
  peer.sendText({
    type: "tool_result",
    id: request.id,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            id: VIDEO_ID,
            state: "chunk",
            offset: 0,
            data: Buffer.alloc(1).toString("base64"),
          }),
        },
      ],
      isError: false,
    },
  });
  await assert.rejects(shortChunk, (error) => error.kind === "protocol");
});

/** One clip options object: the same explicit settings a single export takes. */
function batchCase(overrides = {}) {
  return {
    skin: "default",
    format: "webm",
    preset: "compact",
    background: "#20242c",
    repeats: 1,
    ...overrides,
  };
}

test("one batch begin starts a transfer per clip and reports a refused clip", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);

  const batch = bridge.call("animator_export_video", {
    action: "begin",
    options: { clips: ["walk", "run"], ...batchCase() },
  });
  let request = await peer.nextJson();
  assert.equal(request.name, "animator_export_video");
  assert.deepEqual(request.arguments, {
    action: "begin",
    options: { clip: "walk", ...batchCase() },
  });
  peer.sendText({
    type: "tool_result",
    id: request.id,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({ id: VIDEO_ID, state: "running", progress: 0 }),
        },
      ],
      isError: false,
    },
  });

  request = await peer.nextJson();
  assert.deepEqual(request.arguments, {
    action: "begin",
    options: { clip: "run", ...batchCase() },
  });
  peer.sendText({
    type: "tool_result",
    id: request.id,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            ok: false,
            error: { code: "encode_failed", message: "the encoder refused run" },
          }),
        },
      ],
      isError: true,
    },
  });

  const result = await batch;
  assert.equal(result.isError, false);
  const envelope = JSON.parse(result.content[0].text);
  assert.equal(envelope.state, "batch");
  assert.equal(envelope.started, 1);
  assert.deepEqual(envelope.clips, [
    { clip: "walk", id: VIDEO_ID, state: "running", progress: 0 },
  ]);
  assert.deepEqual(envelope.failures, [
    { clip: "run", error: { code: "encode_failed", message: "the encoder refused run" } },
  ]);

  // The started clip keeps its own id for the usual status/chunk/end steps.
  const status = bridge.call("animator_export_video", { action: "status", id: VIDEO_ID });
  request = await peer.nextJson();
  assert.deepEqual(request.arguments, { action: "status", id: VIDEO_ID });
  peer.sendText({
    type: "tool_result",
    id: request.id,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            id: VIDEO_ID,
            state: "ready",
            size: 8,
            sha256: "b".repeat(64),
            mime: "video/webm",
          }),
        },
      ],
      isError: false,
    },
  });
  const ready = await status;
  const statusEnvelope = JSON.parse(ready.content[0].text);
  assert.equal(statusEnvelope.state, "ready");
  assert.equal(statusEnvelope.size, 8);
});

test("a batch keeps the transfer bound and refuses a batch that cannot fit", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const clips = Array.from({ length: 8 }, (_, index) => `clip${index}`);
  const batch = bridge.call("animator_export_video", {
    action: "begin",
    options: { clips, ...batchCase() },
  });
  for (const [index, clip] of clips.entries()) {
    const request = await peer.nextJson();
    assert.equal(request.arguments.options.clip, clip);
    peer.sendText({
      type: "tool_result",
      id: request.id,
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              id: index.toString(16).padStart(32, "0"),
              state: "running",
              progress: 0,
            }),
          },
        ],
        isError: false,
      },
    });
  }
  const full = await batch;
  const envelope = JSON.parse(full.content[0].text);
  assert.equal(envelope.clips.length, 8);
  assert.equal(envelope.failures, undefined);

  // Eight unfinished transfers fill the table, so another batch is refused.
  const refused = await bridge.call("animator_export_video", {
    action: "begin",
    options: { clips: ["walk"], ...batchCase() },
  });
  assert.equal(refused.isError, true);
  const failure = JSON.parse(refused.content[0].text);
  assert.equal(failure.ok, false);
  assert.equal(failure.error.code, "invalid_argument");
  assert.match(failure.error.message, /at most 8/);
});

test("batch arguments the bridge cannot validate never reach the peer", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const cases = [
    [{ clips: [], ...batchCase() }, /1\.\.8/],
    [
      {
        clips: Array.from({ length: 9 }, (_, index) => `clip${index}`),
        ...batchCase(),
      },
      /1\.\.8/,
    ],
    [{ clips: ["walk", "walk"], ...batchCase() }, /1\.\.8/],
    [{ clips: [""], ...batchCase() }, /1\.\.8/],
    [{ clips: ["walk"], clip: "walk", ...batchCase() }, /1\.\.8/],
    [{ clips: ["walk"], action: "begin", ...batchCase() }, /1\.\.8/],
    [{ clips: ["walk"], ...batchCase({ format: "avi" }) }, /1\.\.8/],
  ];
  for (const [options, pattern] of cases) {
    const refused = await bridge.call("animator_export_video", { action: "begin", options });
    assert.equal(refused.isError, true, JSON.stringify(options));
    const failure = JSON.parse(refused.content[0].text);
    assert.equal(failure.error.code, "invalid_argument");
    assert.match(failure.error.message, pattern);
  }

  // Nothing above was forwarded: the next peer frame is this single begin.
  const single = bridge.call("animator_export_video", {
    action: "begin",
    options: { clip: "walk", ...batchCase() },
  });
  const request = await peer.nextJson();
  assert.deepEqual(request.arguments, {
    action: "begin",
    options: { clip: "walk", ...batchCase() },
  });
  peer.sendText({
    type: "tool_result",
    id: request.id,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({ id: VIDEO_ID, state: "running", progress: 0 }),
        },
      ],
      isError: false,
    },
  });
  const started = await single;
  assert.equal(started.isError, false);
});

test("video results are refused when the request was not valid", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  // maxBytes above the file bound is an invalid request, so a success text for
  // it can never be accepted.
  const pending = bridge.call("animator_export_video", {
    action: "begin",
    options: {
      clip: "walk",
      skin: "default",
      format: "gif",
      preset: "compact",
      background: "transparent",
      repeats: 1,
      maxBytes: 67_108_865,
    },
  });
  const request = await peer.nextJson();
  peer.sendText({
    type: "tool_result",
    id: request.id,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({ id: DRAW_ID(), state: "running", progress: 0 }),
        },
      ],
      isError: false,
    },
  });
  await assert.rejects(pending, (error) => error.kind === "protocol");
});

function DRAW_ID() {
  return "11111111111111111111111111111111";
}

test("a wrong or unrelated tool result id fails the protocol", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const pending = bridge.call("animator_inspect", {});
  await peer.nextJson();
  peer.sendText({
    type: "tool_result",
    id: OTHER_ID,
    result: { content: [{ type: "text", text: "{}" }], isError: false },
  });
  await assert.rejects(pending, (error) => {
    assert.equal(error.message, "bridge protocol error: unexpected tool result id");
    return true;
  });
  const closed = await peer.waitClosed();
  assert.equal(closeCode(closed), 1002);
  assert.equal(closeReason(closed), "unexpected tool result id");
});

test("malformed tool results are refused", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const pending = bridge.call("animator_inspect", {});
  await peer.nextJson();
  peer.sendText({ type: "tool_result", id: "1", result: { content: [] } });
  await assert.rejects(pending, (error) => {
    assert.equal(error.message, "bridge protocol error: invalid tool result");
    return true;
  });
  assert.equal(closeReason(await peer.waitClosed()), "invalid tool result");
});

test("unknown fields on a tool result message are refused", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const pending = bridge.call("animator_inspect", {});
  await peer.nextJson();
  peer.sendText({
    type: "tool_result",
    id: "1",
    extra: true,
    result: { content: [{ type: "text", text: "{}" }], isError: false },
  });
  await assert.rejects(pending, (error) => {
    assert.equal(error.message, "bridge protocol error: invalid tool result message");
    return true;
  });
  assert.equal(closeCode(await peer.waitClosed()), 1002);
});

test("the upgrade refuses a wrong origin, path or version", async (t) => {
  const { bridge } = await startBridge(t);
  for (const upgrade of [
    { origin: "http://127.0.0.1:4174" },
    { origin: null },
    { path: "/other" },
    { origin: "http://localhost:4173" },
    { upgrade: "h2c" },
    { version: "8" },
  ]) {
    const peer = await Peer.connect(bridge.port);
    peer.upgrade(upgrade);
    const status = await peer.readHttpStatus();
    assert.ok(status !== 101, JSON.stringify(upgrade));
    assert.ok(status === 400 || status === 403, `${status} for ${JSON.stringify(upgrade)}`);
    peer.destroy();
  }
});

test("the upgrade accepts the exact origin and the accept key", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await Peer.connect(bridge.port);
  peer.upgrade();
  assert.equal(await peer.readHttpStatus(), 101);
  assert.equal(TEST_ACCEPT, "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
  peer.destroy();
});

test("authentication refuses a wrong secret, protocol or extra field", async (t) => {
  const { bridge } = await startBridge(t);
  const cases = [
    { secret: "ffffffffffffffffffffffffffffffff" },
    { protocol: "avengine-animator-mcp-bridge-v2" },
    { secret: TEST_SECRET.slice(0, 31) },
    { type: "bridge_auth ", replace: true },
  ];
  for (const overrides of cases) {
    const peer = await Peer.connect(bridge.port);
    peer.upgrade();
    assert.equal(await peer.readHttpStatus(), 101);
    peer.authenticate(overrides);
    const closed = await peer.waitClosed();
    assert.equal(closeCode(closed), 1008, JSON.stringify(overrides));
    assert.equal(closeReason(closed), "unauthorized");
    peer.destroy();
  }

  const extra = await Peer.connect(bridge.port);
  extra.upgrade();
  assert.equal(await extra.readHttpStatus(), 101);
  extra.sendText({ type: "bridge_auth", protocol: BRIDGE_PROTOCOL, secret: TEST_SECRET, x: 1 });
  const extraClosed = await extra.waitClosed();
  assert.equal(closeCode(extraClosed), 1008);
  extra.destroy();
});

test("frame protocol violations close with the reference codes", async (t) => {
  const scenarios = [
    { label: "unmasked", write: (peer) => peer.write(clientFrame(0x1, "{}", { masked: false })), code: 1002, reason: "protocol error" },
    { label: "binary", write: (peer) => peer.write(clientFrame(0x2, Buffer.from([1, 2, 3]))), code: 1003, reason: "text required" },
    { label: "invalid utf-8", write: (peer) => peer.write(clientFrame(0x1, Buffer.from([0xff, 0xfe]))), code: 1002, reason: "invalid utf-8" },
    { label: "unexpected continuation", write: (peer) => peer.write(clientFrame(0x0, Buffer.from("{}"))), code: 1002, reason: "protocol error" },
  ];
  for (const scenario of scenarios) {
    const { bridge } = await startBridge(t);
    const peer = await authenticatedPeer(bridge);
    scenario.write(peer);
    const closed = await peer.waitClosed();
    assert.equal(closeCode(closed), scenario.code, scenario.label);
    assert.equal(closeReason(closed), scenario.reason, scenario.label);
    peer.destroy();
  }
});

test("only one peer is accepted; the listener stops after it authenticates", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const second = await Peer.connect(bridge.port).then(
    (connected) => connected,
    () => null,
  );
  if (second !== null) {
    // A connection that slipped into the backlog is dropped without a session.
    const closed = await second.waitClosed();
    assert.equal(closeCode(closed), null);
    second.destroy();
  }
  assert.equal(closeCode(peer.closed), null);
  peer.destroy();
});

test("close shuts the peer down and settles pending work", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const pending = bridge.call("animator_inspect", {});
  await peer.nextJson();
  const rejected = assert.rejects(pending, (error) => error.kind === "shutdown");
  await bridge.close();
  const closed = await peer.waitClosed();
  assert.equal(closeCode(closed), 1000);
  assert.equal(closeReason(closed), "shutdown");
  await rejected;
  await assert.rejects(bridge.call("animator_inspect", {}), (error) => error.kind === "shutdown");
});

test("oversized outbound requests are refused before any write", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const huge = "x".repeat(8 * 1024 * 1024 + 1);
  await assert.rejects(
    bridge.call("animator_apply", { content: huge }),
    (error) => {
      assert.equal(error.kind, "message_too_large");
      assert.equal(error.message, "bridge error: message exceeds 8388608 bytes");
      return true;
    },
  );
  // Nothing was written and the slot stayed free.
  const pending = bridge.call("animator_inspect", {});
  const request = await peer.nextJson();
  assert.equal(request.id, "2");
  peer.sendText({
    type: "tool_result",
    id: request.id,
    result: { content: [{ type: "text", text: "{}" }], isError: false },
  });
  await pending;
});

/** Valid preview PNG base64 of roughly `bytes` raw length. */
function largePngBase64(bytes) {
  const prefix = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const filler = Buffer.alloc(Math.max(0, bytes - prefix.length), 0x41);
  return Buffer.concat([prefix, filler]).toString("base64");
}

test("browser replies above 64 KiB use 64-bit framing and split packets", async (t) => {
  const { bridge } = await startBridge(t, {
    timeouts: { handshakeMs: 1_000, authMs: 1_000, toolMs: 5_000, writeMs: 5_000 },
  });
  const peer = await authenticatedPeer(bridge);

  // A generic text result far above the 16-bit frame length.
  const text = "x".repeat(300 * 1024);
  const pending = bridge.call("animator_sample", { mode: "snapshot" });
  const request = await peer.nextJson();
  const result = { content: [{ type: "text", text }], isError: false };
  const frame = clientFrame(0x1, Buffer.from(JSON.stringify({
    type: "tool_result",
    id: request.id,
    result,
  }), "utf8"));
  assert.ok(frame.length > 65_535, `frame ${frame.length}`);
  assert.equal(frame[1] & 0x7f, 127);
  peer.writeSplit(frame, 7_000);
  const accepted = await pending;
  assert.equal(accepted.content[0].text.length, text.length);

  // A 12-cell composite preview: the result frame exceeds 64 KiB and must keep
  // its echoed times and image intact.
  // The same request shape the editor sends for a 12-cell wave sheet
  // (4 columns x 240 px by 3 rows x 200 px = 960x600).
  const times = Array.from({ length: 12 }, (_, index) => index / 6);
  const previewPending = bridge.call("animator_preview", {
    clip: "wave",
    skin: "orbit",
    times_s: times,
    columns: 4,
    cell_width: 240,
    cell_height: 200,
  });
  const previewRequest = await peer.nextJson();
  const previewFrame = clientFrame(0x1, Buffer.from(JSON.stringify({
    type: "tool_result",
    id: previewRequest.id,
    result: {
      content: [
        { type: "text", text: JSON.stringify({ ok: true, revision: 7, times_s: times }) },
        { type: "image", data: largePngBase64(96 * 1024), mimeType: "image/png" },
      ],
      isError: false,
    },
  }), "utf8"));
  assert.ok(previewFrame.length > 65_535, `preview frame ${previewFrame.length}`);
  peer.writeSplit(previewFrame, 1_000);
  const preview = await previewPending;
  assert.equal(preview.content[1].mimeType, "image/png");
  assert.equal(preview.content[0].text.includes('"times_s"'), true);
});

test("a fragmented browser reply is reassembled up to the message bound", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const pending = bridge.call("animator_inspect", { mode: "snapshot" });
  const request = await peer.nextJson();
  const payload = Buffer.from(JSON.stringify({
    type: "tool_result",
    id: request.id,
    result: {
      content: [{ type: "text", text: "y".repeat(200 * 1024) }],
      isError: false,
    },
  }), "utf8");
  const half = Math.floor(payload.length / 2);
  peer.write(clientFrame(0x1, payload.subarray(0, half), { fin: false }));
  peer.writeSplit(clientFrame(0x0, payload.subarray(half), { fin: true }), 5_000);
  const accepted = await pending;
  assert.equal(accepted.content[0].text.length, 200 * 1024);
});

test("a message above the 8 MiB bound closes with 1009", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  peer.write(clientFrame(0x1, Buffer.alloc(8 * 1024 * 1024 + 1, 0x20)));
  const closed = await peer.waitClosed();
  assert.equal(closeCode(closed), 1009);
  assert.equal(closeReason(closed), "message too large");
});

test("video chunk envelopes up to the chunk bound are accepted", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const id = "22222222222222222222222222222222";
  const size = 393_216;
  const sha256 = "b".repeat(64);
  const begin = bridge.call("animator_export_video", {
    action: "begin",
    options: {
      clip: "wave",
      skin: "default",
      format: "mp4",
      preset: "high",
      background: "#101010",
      repeats: 1,
    },
  });
  let request = await peer.nextJson();
  peer.sendText({
    type: "tool_result",
    id: request.id,
    result: {
      content: [{ type: "text", text: JSON.stringify({ id, state: "running", progress: 0.5 }) }],
      isError: false,
    },
  });
  await begin;

  const status = bridge.call("animator_export_video", { action: "status", id });
  request = await peer.nextJson();
  peer.sendText({
    type: "tool_result",
    id: request.id,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({ id, state: "ready", size, sha256, mime: "video/mp4" }),
        },
      ],
      isError: false,
    },
  });
  await status;

  const chunk = bridge.call("animator_export_video", { action: "chunk", id, offset: 0 });
  request = await peer.nextJson();
  const chunkFrame = clientFrame(0x1, Buffer.from(JSON.stringify({
    type: "tool_result",
    id: request.id,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            id,
            state: "chunk",
            offset: 0,
            data: Buffer.alloc(size).toString("base64"),
          }),
        },
      ],
      isError: false,
    },
  }), "utf8"));
  assert.ok(chunkFrame.length > 500_000, `chunk frame ${chunkFrame.length}`);
  peer.writeSplit(chunkFrame, 16_384);
  await chunk;
});

test("no diagnostic ever contains the bridge secret", async (t) => {
  const lines = [];
  const bridge = await createBridge({
    config: { origin: TEST_ORIGIN, secret: TEST_SECRET, port: 0 },
    timeouts: { handshakeMs: 1_000, authMs: 1_000, toolMs: 400, writeMs: 1_000 },
    stderr: (line) => lines.push(line),
  });
  t.after(async () => {
    await bridge.close();
  });
  const peer = await Peer.connect(bridge.port);
  peer.upgrade();
  assert.equal(await peer.readHttpStatus(), 101);
  peer.authenticate({ secret: "ffffffffffffffffffffffffffffffff" });
  await peer.waitClosed();
  peer.destroy();
  const failed = await Peer.connect(bridge.port);
  failed.destroy();
  assert.ok(lines.length >= 1);
  for (const line of lines) {
    assert.ok(!line.includes(TEST_SECRET), line);
    assert.ok(!line.includes("ffffffffffffffffffffffffffffffff"), line);
  }
  assert.equal(
    lines[0],
    `avengine-animator-mcp: bridge listening on ws://127.0.0.1:${bridge.port}/mcp`,
  );
});

// ---- bridge-only screenshot, assets, library and view -----------------------

/** Send one result for a pending request and return the peer's next request. */
async function callAndReply(bridge, peer, name, args, result) {
  const pending = bridge.call(name, args);
  const request = await peer.nextJson();
  peer.sendText({ type: "tool_result", id: request.id, result });
  return { pending, request };
}

test("screenshot results keep the text-plus-bounded-PNG shape", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const valid = await callAndReply(
    bridge,
    peer,
    "animator_screenshot",
    {},
    screenshotResult({ revision: 9, width: 1024, height: 576 }),
  );
  const result = await valid.pending;
  assert.equal(result.isError, false);
  assert.equal(result.content.length, 2);
  assert.equal(result.content[1].mimeType, "image/png");
  assert.ok(result.content[0].text.includes('"mode":"stage"'));

  // The evidence tool never writes a file or a path into the request.
  assert.deepEqual(valid.request, {
    type: "tool_request",
    id: "1",
    name: "animator_screenshot",
    arguments: {},
  });
});

test("screenshot overlay arguments reach the editor and accept an image", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const args = { bones: true, overlays: ["motion_path"], node: "arm" };
  const { pending, request } = await callAndReply(
    bridge,
    peer,
    "animator_screenshot",
    args,
    screenshotResult({ revision: 3, width: 640, height: 360 }),
  );
  // The request shape the editor validated is the request the editor receives.
  assert.deepEqual(request.arguments, args);
  const result = await pending;
  assert.equal(result.isError, false);
  assert.equal(result.content.length, 2);
  assert.equal(result.content[1].mimeType, "image/png");
});

test("screenshot overlay arguments outside the schema refuse a success", async (t) => {
  // An unsupported overlay name, a duplicate, an unknown key, a non-boolean
  // `bones` and an empty overlay list all reach the editor, which reports them
  // as an error; a success image for any of them is a protocol error.
  for (const args of [
    { overlays: ["silhouette_balance"] },
    { overlays: ["bones", "bones"] },
    { overlays: ["bones"], width: 640 },
    { bones: "yes" },
    { overlays: [] },
  ]) {
    const attempt = await startBridge(t);
    const peerForCase = await authenticatedPeer(attempt.bridge);
    const { pending } = await callAndReply(
      attempt.bridge,
      peerForCase,
      "animator_screenshot",
      args,
      screenshotResult(),
    );
    await assert.rejects(pending, /invalid tool result/);
  }
});

test("a screenshot success for invalid arguments is a protocol error", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  const { pending } = await callAndReply(
    bridge,
    peer,
    "animator_screenshot",
    { width: 640 },
    screenshotResult(),
  );
  await assert.rejects(pending, (error) => {
    assert.equal(error.kind, "protocol");
    assert.equal(error.message, "bridge protocol error: invalid tool result");
    return true;
  });
  const closed = await peer.waitClosed();
  assert.equal(closeCode(closed), 1002);
  assert.equal(closeReason(closed), "invalid tool result");
});

test("screenshot cancellation and refusals stay text only", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);
  for (const [code, message] of [
    ["permission_denied", "Stage screenshot was not approved."],
    ["stage_unavailable", "A single visible editor stage is required."],
    ["too_large", "Stage PNG exceeds the capture limit."],
  ]) {
    const { pending } = await callAndReply(
      bridge,
      peer,
      "animator_screenshot",
      {},
      failureResult(code, message, 4),
    );
    const result = await pending;
    assert.equal(result.isError, true);
    assert.equal(result.content.length, 1);
    const parsed = JSON.parse(result.content[0].text);
    assert.equal(parsed.error.code, code);
  }
});

test("malformed and oversize screenshot results are refused", async (t) => {
  const cases = [
    ["width above the capture bound", screenshotResult({ width: 1025 })],
    ["height above the capture bound", screenshotResult({ height: 1025 })],
    ["zero width", screenshotResult({ width: 0 })],
    [
      "wrong mode",
      {
        content: [
          {
            type: "text",
            text: JSON.stringify({ ok: true, revision: 1, mode: "canvas", width: 640, height: 640 }),
          },
          { type: "image", data: pngBase64(64), mimeType: "image/png" },
        ],
        isError: false,
      },
    ],
    [
      "extra text field",
      {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              ok: true,
              revision: 1,
              mode: "stage",
              width: 640,
              height: 640,
              path: "/tmp/stage.png",
            }),
          },
          { type: "image", data: pngBase64(64), mimeType: "image/png" },
        ],
        isError: false,
      },
    ],
    [
      "wrong image mime",
      {
        content: [
          {
            type: "text",
            text: JSON.stringify({ ok: true, revision: 1, mode: "stage", width: 640, height: 640 }),
          },
          { type: "image", data: pngBase64(64), mimeType: "image/jpeg" },
        ],
        isError: false,
      },
    ],
    [
      "non-PNG payload",
      {
        content: [
          {
            type: "text",
            text: JSON.stringify({ ok: true, revision: 1, mode: "stage", width: 640, height: 640 }),
          },
          { type: "image", data: Buffer.alloc(64, 0x41).toString("base64"), mimeType: "image/png" },
        ],
        isError: false,
      },
    ],
    [
      "image only",
      {
        content: [{ type: "image", data: pngBase64(64), mimeType: "image/png" }],
        isError: false,
      },
    ],
    [
      "two images",
      {
        content: [
          {
            type: "text",
            text: JSON.stringify({ ok: true, revision: 1, mode: "stage", width: 640, height: 640 }),
          },
          { type: "image", data: pngBase64(64), mimeType: "image/png" },
          { type: "image", data: pngBase64(64), mimeType: "image/png" },
        ],
        isError: false,
      },
    ],
  ];
  for (const [label, result] of cases) {
    const { bridge } = await startBridge(t);
    const peer = await authenticatedPeer(bridge);
    const { pending } = await callAndReply(bridge, peer, "animator_screenshot", {}, result);
    await assert.rejects(pending, (error) => error.kind === "protocol", label);
    peer.destroy();
  }
});

test("a screenshot PNG above the base64 cap is refused", async (t) => {
  const { bridge } = await startBridge(t, {
    timeouts: { handshakeMs: 1_000, authMs: 1_000, toolMs: 10_000, writeMs: 10_000 },
  });
  const peer = await authenticatedPeer(bridge);

  // 4,718,592 raw bytes is exactly 6 MiB of unpadded base64: the cap itself.
  const rawAtCap = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(4_718_592 - 8),
  ]);
  const atCap = rawAtCap.toString("base64");
  assert.equal(atCap.length, 6 * 1024 * 1024);

  const text = JSON.stringify({ ok: true, revision: 2, mode: "stage", width: 1024, height: 1024 });
  const pending = bridge.call("animator_screenshot", {});
  const request = await peer.nextJson();
  const frame = clientFrame(
    0x1,
    Buffer.from(
      JSON.stringify({
        type: "tool_result",
        id: request.id,
        result: {
          content: [
            { type: "text", text },
            { type: "image", data: atCap, mimeType: "image/png" },
          ],
          isError: false,
        },
      }),
      "utf8",
    ),
  );
  peer.writeSplit(frame, 128 * 1024);
  const result = await pending;
  assert.equal(result.content[1].data.length, atCap.length);

  // One base64 group above the cap is a protocol violation, not a silent drop.
  const over = Buffer.concat([rawAtCap, Buffer.alloc(3)]).toString("base64");
  assert.ok(over.length > 6 * 1024 * 1024, `over ${over.length}`);
  const refused = bridge.call("animator_screenshot", {});
  const refusedRequest = await peer.nextJson();
  peer.sendText({
    type: "tool_result",
    id: refusedRequest.id,
    result: {
      content: [
        { type: "text", text },
        { type: "image", data: over, mimeType: "image/png" },
      ],
      isError: false,
    },
  });
  await assert.rejects(refused, (error) => error.kind === "protocol");
  assert.equal(closeReason(await peer.waitClosed()), "invalid tool result");
});

test("asset text results pass through with bounded 1 MiB chunks", async (t) => {
  const { bridge } = await startBridge(t, {
    timeouts: { handshakeMs: 1_000, authMs: 1_000, toolMs: 5_000, writeMs: 5_000 },
  });
  const peer = await authenticatedPeer(bridge);
  const transfer = "9a1b2c3d-4e5f-4708-9a1b-2c3d4e5f6708";

  const list = await callAndReply(bridge, peer, "animator_assets", { action: "list" }, textResult({
    revision: 5,
    state: "state-token",
    textures: [{ asset: "body", bound: false }],
  }));
  assert.equal((await list.pending).isError, false);

  // A full 768 KiB chunk is 1 MiB of canonical base64; both directions carry it.
  const chunkBytes = Buffer.alloc(768 * 1024, 0x5a);
  const chunk = chunkBytes.toString("base64");
  assert.equal(chunk.length, 1024 * 1024);
  const writeArgs = { action: "write", transfer, offset: 0, data: chunk };
  const write = await callAndReply(
    bridge,
    peer,
    "animator_assets",
    writeArgs,
    textResult({ offset: chunkBytes.length }),
  );
  const writeRequest = write.request;
  assert.equal(writeRequest.name, "animator_assets");
  assert.equal(writeRequest.arguments.data.length, 1024 * 1024);
  assert.equal((await write.pending).isError, false);

  const read = await callAndReply(
    bridge,
    peer,
    "animator_assets",
    { action: "read", transfer, offset: 0 },
    textResult({ data: chunk, offset: chunkBytes.length, done: true }),
  );
  const readResult = await read.pending;
  assert.equal(readResult.isError, false);
  assert.equal(JSON.parse(readResult.content[0].text).data.length, 1024 * 1024);

  // The convert action carries the slot and attachment arguments unchanged and
  // its mesh counts pass the shared result shape.
  const convertArgs = { action: "convert", revision: 5, state: "state-token", slot: "body", attachment: "body_image" };
  const convert = await callAndReply(
    bridge,
    peer,
    "animator_assets",
    convertArgs,
    textResult({ revision: 6, vertices: 4, triangles: 2 }),
  );
  assert.deepEqual(convert.request.arguments, convertArgs);
  const convertResult = await convert.pending;
  assert.equal(convertResult.isError, false);
  assert.equal(JSON.parse(convertResult.content[0].text).triangles, 2);

  // Import and texture-refresh commits forward unchanged, including the
  // refusal the editor returns for a replacement that cannot hold bound mesh
  // artwork: the previous texture and the document stay untouched there.
  const finishArgs = { action: "finish", transfer };
  const finish = await callAndReply(
    bridge,
    peer,
    "animator_assets",
    finishArgs,
    textResult({ applied: true }),
  );
  assert.deepEqual(finish.request.arguments, finishArgs);
  assert.equal((await finish.pending).isError, false);
  const refusal = "body: the 64×64 image cannot hold mesh region 512×512 at 0,0 used by body / part";
  const refusedFinish = await callAndReply(
    bridge,
    peer,
    "animator_assets",
    finishArgs,
    textResult({ error: refusal }, true),
  );
  const refusedResult = await refusedFinish.pending;
  assert.equal(refusedResult.isError, true);
  assert.equal(JSON.parse(refusedResult.content[0].text).error, refusal);


  // A chunk above the 1 MiB base64 bound is refused.
  const over = await callAndReply(
    bridge,
    peer,
    "animator_assets",
    { action: "read", transfer, offset: 0 },
    textResult({ data: `${chunk}AAAA`, offset: 0, done: false }),
  );
  await assert.rejects(over.pending, (error) => error.kind === "protocol");
});

test("malformed asset results are refused", async (t) => {
  const cases = [
    ["two text items", { content: [{ type: "text", text: "{}" }, { type: "text", text: "{}" }], isError: false }],
    ["image item", { content: [{ type: "image", data: pngBase64(8), mimeType: "image/png" }], isError: false }],
    ["non-JSON text", { content: [{ type: "text", text: "not json" }], isError: false }],
    ["empty object", textResult({})],
    ["success carrying error", textResult({ revision: 1, error: "boom" })],
    ["failure flag without error text", textResult({ error: "" }, true)],
    ["failure with extra field", textResult({ error: "boom", offset: 0 }, true)],
    ["non-canonical chunk base64", textResult({ data: "AAAAA", offset: 4, done: false })],
    ["negative offset", textResult({ offset: -1 })],
    ["non-boolean done", textResult({ offset: 4, done: "yes" })],
  ];
  for (const [label, result] of cases) {
    const { bridge } = await startBridge(t);
    const peer = await authenticatedPeer(bridge);
    const { pending } = await callAndReply(bridge, peer, "animator_assets", { action: "list" }, result);
    await assert.rejects(pending, (error) => error.kind === "protocol", label);
    peer.destroy();
  }
});

test("library and view envelopes must agree with their isError flag", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);

  const listed = await callAndReply(
    bridge,
    peer,
    "animator_library",
    { action: "list" },
    textResult({ ok: true, revision: 3, entries: [], total: 0, skipped: 0 }),
  );
  assert.equal((await listed.pending).isError, false);

  const saved = await callAndReply(
    bridge,
    peer,
    "animator_library",
    { action: "save", base_revision: 3, label: "Orbit idle" },
    textResult(
      { ok: false, revision: 3, error: { code: "duplicate_label", message: "Label exists" } },
      true,
    ),
  );
  const failure = await saved.pending;
  assert.equal(failure.isError, true);
  assert.equal(JSON.parse(failure.content[0].text).error.code, "duplicate_label");

  const read = await callAndReply(
    bridge,
    peer,
    "animator_view",
    {},
    textResult({ ok: true, revision: 3, view: viewState() }),
  );
  assert.equal((await read.pending).isError, false);

  const cases = [
    ["ok false with a success flag", { ok: false, revision: 3, error: { code: "x", message: "y" } }, false],
    ["ok true with an error flag", { ok: true, revision: 3, page: [] }, true],
    ["missing revision", { ok: true, entries: [] }, false],
    ["negative revision", { ok: true, revision: -1, entries: [] }, false],
    ["success without payload", { ok: true, revision: 3 }, false],
    ["success carrying error", { ok: true, revision: 3, entries: [], error: "x" }, false],
    ["error without message", { ok: false, revision: 3, error: { code: "x" } }, true],
    ["empty error code", { ok: false, revision: 3, error: { code: "", message: "y" } }, true],
    ["error with extra field", { ok: false, revision: 3, error: { code: "x", message: "y" }, page: [] }, true],
  ];
  for (const [label, value, isError] of cases) {
    const isolated = await startBridge(t);
    const isolatedPeer = await authenticatedPeer(isolated.bridge);
    const { pending } = await callAndReply(
      isolated.bridge,
      isolatedPeer,
      "animator_library",
      { action: "list" },
      textResult(value, isError),
    );
    await assert.rejects(pending, (error) => error.kind === "protocol", label);
    isolatedPeer.destroy();
  }
});

test("a view state outside the editor contract is refused", async (t) => {
  const cases = [
    ["time beyond duration", viewState({ time_s: 2 })],
    ["missing fit_pending", viewState({ fit_pending: undefined })],
    ["non-finite zoom", viewState({ zoom: 0 })],
    ["bad pan", viewState({ pan: { x: 0 } })],
    ["non-string mode", viewState({ mode: 3 })],
    ["unknown field", viewState({ extra: true })],
  ];
  for (const [label, state] of cases) {
    const { bridge } = await startBridge(t);
    const peer = await authenticatedPeer(bridge);
    const { pending } = await callAndReply(
      bridge,
      peer,
      "animator_view",
      {},
      textResult({ ok: true, revision: 1, view: state }),
    );
    await assert.rejects(pending, (error) => error.kind === "protocol", label);
    peer.destroy();
  }
});

test("checkpoint envelopes carry the bounded snapshot list and refuse malformed ones", async (t) => {
  const { bridge } = await startBridge(t);
  const peer = await authenticatedPeer(bridge);

  const entry = { name: "initial", revision: 2, bytes: 128 };
  const listed = await callAndReply(
    bridge,
    peer,
    "animator_checkpoint",
    { operation: "list" },
    textResult({
      ok: true,
      revision: 2,
      operation: "list",
      checkpoints: [entry],
      limit: 8,
      total_bytes: 128,
    }),
  );
  assert.equal((await listed.pending).isError, false);

  const refused = await callAndReply(
    bridge,
    peer,
    "animator_checkpoint",
    { operation: "save", name: "initial" },
    textResult(
      {
        ok: false,
        revision: 2,
        error: {
          code: "invalid_argument",
          message: "checkpoint initial already exists; pass replace:true to replace it",
        },
      },
      true,
    ),
  );
  const failure = await refused.pending;
  assert.equal(failure.isError, true);
  assert.match(failure.content[0].text, /already exists/);

  const dropped = {
    ok: true, revision: 3, operation: "drop", checkpoint: entry,
    checkpoints: [], limit: 8, total_bytes: 0,
  };
  const removal = await callAndReply(
    bridge, peer, "animator_checkpoint", { operation: "drop", name: entry.name }, textResult(dropped),
  );
  assert.equal((await removal.pending).isError, false);

  const compared = {
    ok: true,
    revision: 3,
    operation: "compare",
    checkpoint: entry,
    target: { kind: "checkpoint", revision: 2, name: "edited" },
    checkpoints: [entry],
    limit: 8,
    total_bytes: 128,
    change_count: 1,
    truncated: false,
    changed_node_ids: ["root"],
    clips: [
      { clip: "wave", first_time_s: 0.25, last_time_s: 0.5, change_count: 1, node_ids: ["root"] },
    ],
    changes: [
      {
        path: "/clips/wave/transform_tracks/root/rotation/0.25/value",
        change: "changed",
        before: "0",
        after: "1",
      },
    ],
  };
  const comparison = await callAndReply(
    bridge,
    peer,
    "animator_checkpoint",
    { operation: "compare", name: entry.name, against: "edited" },
    textResult(compared),
  );
  assert.equal((await comparison.pending).isError, false);

  const tooMany = Array.from({ length: 9 }, (_, index) => ({
    name: `c${index}`,
    revision: 0,
    bytes: 1,
  }));
  const cases = [
    [
      "unknown operation",
      { ok: true, revision: 2, operation: "purge", checkpoints: [], limit: 8, total_bytes: 0 },
    ],
    [
      "dropped checkpoint still listed",
      { ...dropped, checkpoints: [entry], total_bytes: entry.bytes },
    ],
    [
      "invalid dropped checkpoint metadata",
      { ...dropped, checkpoint: { ...entry, bytes: -1 } },
    ],
    [
      "nine checkpoints",
      { ok: true, revision: 2, operation: "list", checkpoints: tooMany, limit: 8, total_bytes: 9 },
    ],
    [
      "bytes above the 4 MiB cap",
      {
        ok: true,
        revision: 2,
        operation: "list",
        checkpoints: [{ name: "a", revision: 0, bytes: 4 * 1024 * 1024 + 1 }],
        limit: 8,
        total_bytes: 4 * 1024 * 1024 + 1,
      },
    ],
    [
      "total_bytes disagrees with the entries",
      {
        ok: true,
        revision: 2,
        operation: "list",
        checkpoints: [{ name: "a", revision: 0, bytes: 2 }],
        limit: 8,
        total_bytes: 3,
      },
    ],
    [
      "operation without the checkpoint it returns",
      {
        ok: true,
        revision: 2,
        operation: "restore",
        checkpoints: [entry],
        limit: 8,
        total_bytes: 128,
      },
    ],
    [
      "failure carrying extra fields",
      { ok: false, revision: 2, error: { code: "invalid_argument", message: "x" }, checkpoints: [] },
    ],
    [
      "compare without a target",
      { ...compared, target: undefined },
    ],
    [
      "compare with more than 32 changed node ids",
      { ...compared, changed_node_ids: Array.from({ length: 33 }, (_, index) => `n${index}`) },
    ],
    [
      "compare with a non-finite clip time",
      { ...compared, clips: [{ ...compared.clips[0], first_time_s: null, last_time_s: "0.5" }] },
    ],
    [
      "compare with a malformed change entry",
      { ...compared, changes: [{ path: "/x", change: "moved", after: "1" }] },
    ],
  ];
  for (const [label, value] of cases) {
    const isolated = await startBridge(t);
    const isolatedPeer = await authenticatedPeer(isolated.bridge);
    const { pending } = await callAndReply(
      isolated.bridge,
      isolatedPeer,
      "animator_checkpoint",
      { operation: "list" },
      textResult(value, value.ok === false),
    );
    await assert.rejects(pending, (error) => error.kind === "protocol", label);
    isolatedPeer.destroy();
  }
});
