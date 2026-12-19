// Focused checks for the additive `animator_reach` tool.
//
// The tool is composed at the MCP layer from legacy tools only: one snapshot,
// one dry sample of the root frame, one atomic `replace_document` that adds the
// target node and IK constraint, then one runtime sample that evaluates the
// solved tip. These checks cover the real standalone store, the real stdio
// process and the loopback bridge with a simulated browser peer:
//
//   1. reachable targets report the evaluated tip and a residual inside the
//      tolerance, commit both objects in one revision and undo as one step;
//   2. unreachable targets still commit and report a positive residual with the
//      closest evaluated tip;
//   3. malformed requests, unknown ids and non-contiguous chains fail before any
//      write, and stale revisions carry the current revision;
//   4. only legacy tool names reach the bridge wire, one call at a time.
//
// Run with: node --test animator/mcp/tests/standalone-reach.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Peer, TEST_ORIGIN, TEST_SECRET } from "./bridge-peer.mjs";
import { createBridge } from "../bridge.mjs";
import { CHECKPOINT_TOOL_NAMES, COMPARISON_TOOL_NAMES, REACH_TOOL_NAMES, SERVER_NAME, STANDALONE_ONLY_TOOL_NAMES, STANDALONE_TOOL_NAMES, STORYBOARD_TOOL_NAMES, TARGET_TOOL_NAMES, VARIANT_TOOL_NAMES } from "../protocol.mjs";
import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const serverPath = join(repoRoot, "animator/mcp/server.mjs");
const rig = JSON.parse(
  await readFile(join(repoRoot, "animator/crates/schema/tests/fixtures/rig_v1.json"), "utf8"),
);

/** A rig with the authored IK constraint removed, leaving its body/arm chain. */
function openFixture() {
  const document = structuredClone(rig);
  document.constraints = [];
  return JSON.stringify(document);
}

const clone = (value) => JSON.parse(JSON.stringify(value));
const bodyOf = (result) => JSON.parse(result.content[0].text);
const okBody = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return bodyOf(result);
};
const failBody = (result) => {
  assert.equal(result.isError, true, result.content[0].text);
  return bodyOf(result);
};

async function openStore(tools) {
  const opened = okBody(await tools.call("animator_open", { content: openFixture() }));
  assert.equal(opened.ok, true);
  assert.equal(opened.revision, 0);
}

const snapshotOf = async (tools) =>
  okBody(await tools.call("animator_inspect", { mode: "snapshot" }));

test("standalone reach returns the evaluated tip and residual, then undoes atomically", async () => {
  const store = await createStandalone();
  const tools = composeTargets(store);
  try {
    await openStore(tools);
    const before = await snapshotOf(tools);

    const reached = okBody(
      await tools.call("animator_reach", {
        base_revision: 0,
        chain: ["body", "arm"],
        target: { x: 1.5, y: 2 },
        skin: "default",
        time_s: 0,
      }),
    );
    assert.equal(reached.ok, true);
    assert.equal(reached.revision, 1);
    assert.equal(reached.base_revision, 0);
    assert.equal(reached.constraint, "ik_reach");
    assert.equal(reached.target_node, "ik_target_2");
    assert.equal(reached.node, "arm");
    assert.deepEqual(reached.target, { x: 1.5, y: 2 });
    assert.equal(reached.iterations, 32);
    assert.equal(reached.tolerance, 0.001);
    assert.equal(reached.reached, true);
    assert.ok(reached.residual >= 0 && reached.residual <= reached.tolerance);
    assert.ok(Number.isFinite(reached.position.x) && Number.isFinite(reached.position.y));
    assert.ok(Math.hypot(reached.position.x - 1.5, reached.position.y - 2) <= reached.tolerance);

    const afterReach = await snapshotOf(tools);
    assert.equal(afterReach.revision, 1);
    assert.deepEqual(
      afterReach.document.constraints.map((constraint) => constraint.id),
      ["ik_reach"],
    );
    const constraint = afterReach.document.constraints[0];
    assert.deepEqual(constraint.kind, {
      kind: "ik",
      chain: ["body", "arm"],
      target: "ik_target_2",
      iterations: 32,
      tolerance: 0.001,
      pole: null,
    });
    const targetNode = afterReach.document.skeleton.nodes.find((node) => node.id === "ik_target_2");
    assert.deepEqual(targetNode.local.translation, { x: 1.5, y: 2 });
    assert.equal(targetNode.parent, "root");

    const undone = okBody(
      await tools.call("animator_undo", { base_revision: 1 }),
    );
    assert.equal(undone.revision, 2);
    assert.deepEqual(await snapshotOf(tools), { ...before, revision: 2 });

    // One redo restores the single atomic reach edit.
    const redone = okBody(await tools.call("animator_redo", { base_revision: 2 }));
    assert.equal(redone.revision, 3);
    assert.equal((await snapshotOf(tools)).document.constraints.length, 1);
  } finally {
    await tools.close();
  }
});

test("standalone unreachable reach keeps the closest tip and reports residual error", async () => {
  const store = await createStandalone();
  const tools = composeTargets(store);
  try {
    await openStore(tools);
    const reached = okBody(
      await tools.call("animator_reach", {
        base_revision: 0,
        chain: ["body", "arm"],
        target: { x: 10, y: 10 },
        skin: "default",
        time_s: 0,
      }),
    );
    assert.equal(reached.ok, true);
    assert.equal(reached.revision, 1);
    assert.equal(reached.reached, false);
    assert.ok(reached.residual > reached.tolerance);
    const distance = Math.hypot(reached.position.x - 10, reached.position.y - 10);
    assert.ok(Math.abs(distance - reached.residual) < 1e-9);
    assert.equal((await snapshotOf(tools)).document.constraints.length, 1);
  } finally {
    await tools.close();
  }
});

test("standalone reach refuses invalid targets, chains, ids and arguments without writes", async () => {
  const store = await createStandalone();
  const tools = composeTargets(store);
  try {
    await openStore(tools);
    const baseline = await snapshotOf(tools);
    const base = {
      base_revision: 0,
      chain: ["body", "arm"],
      target: { x: 1.5, y: 2 },
      skin: "default",
      time_s: 0,
    };
    const cases = [
      [{ ...base, target: { x: Number.NaN, y: 0 } }, "invalid_argument"],
      [{ ...base, target: { x: 1, y: 2, z: 3 } }, "invalid_argument"],
      [{ ...base, target: [1, 2] }, "invalid_argument"],
      [{ ...base, chain: [] }, "invalid_argument"],
      [{ ...base, chain: ["root", "body"] }, "invalid_argument"],
      [{ ...base, chain: ["arm", "body"] }, "invalid_argument"],
      [{ ...base, chain: ["body", "body"] }, "invalid_argument"],
      [{ ...base, chain: ["body", "missing"] }, "unknown_id"],
      [{ ...base, skin: "missing" }, "unknown_id"],
      [{ ...base, clip: "missing" }, "unknown_id"],
      [{ ...base, pose: "missing" }, "unknown_id"],
      [{ ...base, pole: { x: 0 } }, "invalid_argument"],
      [{ ...base, iterations: 0 }, "invalid_argument"],
      [{ ...base, iterations: 1025 }, "invalid_argument"],
      [{ ...base, tolerance: 0 }, "invalid_argument"],
      [{ ...base, tolerance: -1 }, "invalid_argument"],
      [{ ...base, base_revision: -1 }, "invalid_argument"],
      [{ ...base, time_s: Number.POSITIVE_INFINITY }, "invalid_argument"],
      [{ ...base, extra: true }, "invalid_argument"],
      [{ ...base, base_revision: 1 }, "revision_conflict"],
    ];
    for (const [args, code] of cases) {
      const result = await tools.call("animator_reach", args);
      const body = failBody(result);
      assert.equal(body.ok, false, JSON.stringify(args));
      assert.equal(body.error.code, code, JSON.stringify(args));
      if (code === "revision_conflict") {
        assert.equal(body.revision, 0);
        assert.equal(body.error.expected, 0);
        assert.equal(body.error.actual, 1);
      }
    }
    assert.deepEqual(await snapshotOf(tools), baseline);
  } finally {
    await tools.close();
  }
});

test("standalone reach rejects a stale base_revision without writing and picks fresh ids", async () => {
  const store = await createStandalone();
  const tools = composeTargets(store);
  try {
    await openStore(tools);
    const first = okBody(
      await tools.call("animator_reach", {
        base_revision: 0,
        chain: ["body", "arm"],
        target: { x: 1.5, y: 2 },
        skin: "default",
        time_s: 0,
        pole: { x: 0.5, y: 2 },
        iterations: 16,
        tolerance: 0.01,
      }),
    );
    assert.equal(first.constraint, "ik_reach");
    assert.equal(first.target_node, "ik_target_2");

    const stale = failBody(
      await tools.call("animator_reach", {
        base_revision: 0,
        chain: ["body", "arm"],
        target: { x: 1.5, y: 2 },
        skin: "default",
        time_s: 0,
      }),
    );
    assert.equal(stale.error.code, "revision_conflict");
    assert.equal(stale.revision, 1);
    assert.equal(stale.error.expected, 1);
    assert.equal(stale.error.actual, 0);
    assert.equal((await snapshotOf(tools)).document.constraints.length, 1);

    const second = okBody(
      await tools.call("animator_reach", {
        base_revision: 1,
        chain: ["body", "arm"],
        target: { x: 1.5, y: 2 },
        skin: "default",
        time_s: 0,
      }),
    );
    assert.equal(second.constraint, "ik_reach_2");
    assert.equal(second.target_node, "ik_target_3");
    assert.equal(second.revision, 2);
    const final = await snapshotOf(tools);
    assert.deepEqual(
      final.document.constraints.map((constraint) => constraint.id),
      ["ik_reach", "ik_reach_2"],
    );
    const firstKind = final.document.constraints[0].kind;
    assert.equal(firstKind.iterations, 16);
    assert.equal(firstKind.tolerance, 0.01);
    assert.deepEqual(firstKind.pole, { x: 0.5, y: 2 });
  } finally {
    await tools.close();
  }
});

function runProcess(requests) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [serverPath], {
      cwd: repoRoot,
      env: { ...process.env, AVENGINE_ANIMATOR_MCP_BRIDGE: "" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", rejectRun);
    child.on("close", (code) => {
      resolveRun({
        code,
        stderr,
        lines: stdout
          .split("\n")
          .filter((line) => line.length > 0)
          .map((line) => JSON.parse(line)),
      });
    });
    child.stdin.end(requests.map((line) => JSON.stringify(line)).join("\n") + "\n");
  });
}

test("the real stdio process advertises reach and returns a solved target", async () => {
  const request = (id, method, params) => ({ jsonrpc: "2.0", id, method, params });
  const outcome = await runProcess([
    request(1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "reach-stdio", version: "1" },
    }),
    request(2, "tools/list", {}),
    request(3, "tools/call", { name: "animator_open", arguments: { content: openFixture() } }),
    request(4, "tools/call", {
      name: "animator_reach",
      arguments: {
        base_revision: 0,
        chain: ["body", "arm"],
        target: { x: 1.5, y: 2 },
        skin: "default",
        time_s: 0,
      },
    }),
    request(5, "tools/call", { name: "animator_undo", arguments: { base_revision: 1 } }),
  ]);
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.equal(outcome.stderr, "");
  const replies = new Map(outcome.lines.map((line) => [line.id, line]));
  assert.equal(replies.get(1).result.serverInfo.name, SERVER_NAME);
  assert.deepEqual(
    replies.get(2).result.tools.map((tool) => tool.name),
    [
      ...STANDALONE_TOOL_NAMES,
      ...TARGET_TOOL_NAMES,
      ...CHECKPOINT_TOOL_NAMES,
      ...REACH_TOOL_NAMES,
      ...VARIANT_TOOL_NAMES,
      ...STANDALONE_ONLY_TOOL_NAMES,
      ...STORYBOARD_TOOL_NAMES,
      ...COMPARISON_TOOL_NAMES,
    ],
  );
  const reached = JSON.parse(replies.get(4).result.content[0].text);
  assert.equal(replies.get(4).result.isError, false);
  assert.equal(reached.ok, true);
  assert.equal(reached.revision, 1);
  assert.equal(reached.reached, true);
  assert.ok(reached.residual <= reached.tolerance);
  const undone = JSON.parse(replies.get(5).result.content[0].text);
  assert.equal(undone.ok, true);
  assert.equal(undone.revision, 2);
});

test("the composed reach tool runs through the loopback bridge as legacy calls", async (t) => {
  const store = await createStandalone();
  t.after(async () => {
    await store.close();
  });
  await openStore(store);

  const bridge = await createBridge({
    config: { origin: TEST_ORIGIN, secret: TEST_SECRET, port: 0 },
    timeouts: { handshakeMs: 2_000, authMs: 2_000, toolMs: 5_000, writeMs: 2_000 },
    stderr: () => {},
  });
  t.after(async () => {
    await bridge.close();
  });

  const peer = await Peer.connect(bridge.port);
  peer.upgrade();
  assert.equal(await peer.readHttpStatus(), 101);
  peer.authenticate();
  assert.deepEqual(await peer.nextJson(), {
    type: "bridge_auth_ok",
    protocol: "avengine-animator-mcp-bridge-v1",
  });

  const forwarded = [];
  let pumping = true;
  const pump = (async () => {
    while (pumping) {
      let message;
      try {
        message = await peer.nextJson();
      } catch {
        return;
      }
      assert.equal(message.type, "tool_request");
      forwarded.push({ id: message.id, name: message.name, arguments: message.arguments });
      const result = await store.call(message.name, message.arguments);
      peer.sendText({ type: "tool_result", id: message.id, result });
    }
  })();
  t.after(async () => {
    pumping = false;
    peer.destroy();
    await pump;
  });

  const composed = composeTargets(bridge);
  const reached = okBody(
    await composed.call("animator_reach", {
      base_revision: 0,
      chain: ["body", "arm"],
      target: { x: 1.5, y: 2 },
      skin: "default",
      time_s: 0,
    }),
  );
  assert.equal(reached.ok, true);
  assert.equal(reached.revision, 1);
  assert.equal(reached.constraint, "ik_reach");
  assert.equal(reached.reached, true);
  assert.ok(reached.residual <= reached.tolerance);

  const stale = failBody(
    await composed.call("animator_reach", {
      base_revision: 0,
      chain: ["body", "arm"],
      target: { x: 1.5, y: 2 },
      skin: "default",
      time_s: 0,
    }),
  );
  assert.equal(stale.error.code, "revision_conflict");
  assert.equal(stale.revision, 1);

  const undone = okBody(await composed.call("animator_undo", { base_revision: 1 }));
  assert.equal(undone.revision, 2);

  // Only legacy names crossed the bridge, each at most once, and no composed
  // name appeared on the wire.
  assert.deepEqual(
    forwarded.map((entry) => entry.name),
    [
      "animator_inspect",
      "animator_sample",
      "animator_apply",
      "animator_sample",
      "animator_inspect",
      "animator_undo",
    ],
  );
  assert.ok(!forwarded.some((entry) => REACH_TOOL_NAMES.includes(entry.name)));
  assert.ok(!forwarded.some((entry) => entry.name === "animator_reach"));
  const applied = forwarded.find((entry) => entry.name === "animator_apply");
  assert.equal(applied.arguments.base_revision, 0);
  assert.equal(applied.arguments.command.type, "replace_document");
  const sampleBefore = forwarded[1].arguments;
  assert.deepEqual(sampleBefore.nodes, ["root"]);
  assert.equal(sampleBefore.skin, "default");
  assert.equal(clone(sampleBefore).time_s, 0);
});
