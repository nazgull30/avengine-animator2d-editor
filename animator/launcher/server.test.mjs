// Tests for the local animator launcher.
//
//   AVENGINE_ANIMATOR_MCP_BIN=<path to avengine-animator-mcp debug binary> \
//     node --test animator/launcher/server.test.mjs
//
// The bridge binary comes from that environment variable when it is set, and
// otherwise from the launcher's own documented default
// (`$CARGO_TARGET_DIR/debug/avengine-animator-mcp`, or `runs/animator/target/...`
// when `CARGO_TARGET_DIR` is unset), so a normal run in a checkout with a built
// target exercises the four bridge-session tests instead of skipping them. The
// tracked file still carries no machine-specific path; a genuinely absent
// binary is reported as a skip naming the path it looked for.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  createLineFramer,
  injectLauncherMeta,
  SESSION_HEADER,
  SESSION_PATH,
  startAnimator,
} from "./server.mjs";
import {
  checkoutRoot,
  ipcDir,
  ipcSocketPath,
  listenIpc,
  requestIpc,
} from "./ipc.mjs";
import { resolvePaths } from "./build.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CALL_CLI = path.join(HERE, "call.mjs");
const MCP_BIN = process.env.AVENGINE_ANIMATOR_MCP_BIN ?? resolvePaths().mcpBin;
const HAS_BRIDGE = fs.existsSync(MCP_BIN);
const BRIDGE_SKIP = `no MCP binary at ${MCP_BIN}; set AVENGINE_ANIMATOR_MCP_BIN or CARGO_TARGET_DIR and build avengine-animator-mcp`;

const INDEX_HTML = `<!doctype html><html><head><title>anim</title></head><body><div id="root"></div></body></html>`;
const NESTED_HTML = `<!doctype html><html><head><title>nested</title></head><body>n</body></html>`;

async function makeWorkspace(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "avengine-launcher-"));
  const dist = path.join(root, "dist");
  await fsp.mkdir(path.join(dist, "assets"), { recursive: true });
  await fsp.mkdir(path.join(dist, "nested"), { recursive: true });
  await fsp.writeFile(path.join(dist, "index.html"), INDEX_HTML);
  await fsp.writeFile(path.join(dist, "nested", "index.html"), NESTED_HTML);
  await fsp.writeFile(
    path.join(dist, "assets", "app.js"),
    "console.log('app');\n",
  );
  await fsp.writeFile(path.join(dist, ".env"), "SECRET=should-not-serve\n");
  await fsp.writeFile(path.join(dist, "notes.bin"), "binary\n");
  await fsp.writeFile(path.join(root, "outside.txt"), "must not be served\n");
  await fsp.mkdir(path.join(root, "checkout", ".git"), { recursive: true });
  // Static-serving tests never start a bridge child, so a trivial stand-in is
  // enough there; bridge tests pass the real Rust binary explicitly.
  const stubBin = path.join(root, "stub-mcp");
  await fsp.writeFile(stubBin, "#!/bin/sh\ncat >/dev/null\n", { mode: 0o755 });
  t.after(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });
  return { root, dist, outside: path.join(root, "outside.txt"), stubBin };
}

/**
 * The binary a launcher may be started with: the real Rust bridge when it
 * exists, otherwise the local stub for tests that never start a child.
 */
function bridgeBin(workspace) {
  return HAS_BRIDGE ? MCP_BIN : workspace.stubBin;
}

/**
 * Start a launcher plus its private IPC socket inside a temp checkout.
 */
async function startLauncher(t, workspace, options = {}) {
  const checkout = path.join(workspace.root, "checkout");
  const instance = await startAnimator({
    distDir: workspace.dist,
    mcpBin: bridgeBin(workspace),
    checkoutRoot: checkout,
    port: 0,
    ...options,
  });
  t.after(async () => {
    await instance.close();
  });
  return instance;
}

function httpRequest(url, { method = "GET", headers = {}, path: pathName } = {}) {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: "127.0.0.1",
        port: target.port,
        method,
        path: pathName ?? target.pathname,
        headers,
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    request.on("error", reject);
    request.end();
  });
}

function sessionHeaders(url, overrides = {}) {
  return {
    Origin: new URL(url).origin,
    [SESSION_HEADER]: "1",
    "Sec-Fetch-Site": "same-origin",
    "Content-Length": "0",
    ...overrides,
  };
}

async function postSession(url, overrides = {}) {
  return httpRequest(url, {
    method: "POST",
    path: SESSION_PATH,
    headers: sessionHeaders(url, overrides),
  });
}

function assertNoCors(headers) {
  for (const name of Object.keys(headers)) {
    assert.ok(
      !name.startsWith("access-control-"),
      `unexpected CORS header ${name}`,
    );
  }
}

function tcpOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
    socket.setTimeout(1_000, () => {
      socket.destroy();
      resolve(false);
    });
  });
}

test("serves built dist with the launcher marker injected in memory", async (t) => {
  const workspace = await makeWorkspace(t);
  const launcher = await startLauncher(t, workspace);
  const before = await fsp.readFile(
    path.join(workspace.dist, "index.html"),
    "utf8",
  );

  const response = await httpRequest(launcher.url);
  assert.equal(response.status, 200);
  const html = response.body.toString("utf8");
  assert.match(
    html,
    /<meta name="avengine-animator-launcher" content="1">/,
  );
  assert.ok(html.includes('<div id="root">'));
  assert.match(response.headers["content-type"], /^text\/html/);
  assert.equal(response.headers["cache-control"], "no-cache");
  assert.equal(response.headers["x-content-type-options"], "nosniff");
  assertNoCors(response.headers);

  const nested = await httpRequest(`${launcher.url}nested/`);
  assert.equal(nested.status, 200);
  assert.match(nested.body.toString("utf8"), /avengine-animator-launcher/);

  const asset = await httpRequest(`${launcher.url}assets/app.js`);
  assert.equal(asset.status, 200);
  assert.match(asset.headers["content-type"], /^text\/javascript/);
  assert.ok(!asset.body.toString("utf8").includes("avengine-animator-launcher"));

  // Injection is in memory only.
  const after = await fsp.readFile(
    path.join(workspace.dist, "index.html"),
    "utf8",
  );
  assert.equal(crypto.createHash("sha256").update(after).digest("hex"), crypto.createHash("sha256").update(before).digest("hex"));

  const head = await httpRequest(launcher.url, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
});

test("refuses traversal, unlisted files, dotfiles and bad hosts", async (t) => {
  const workspace = await makeWorkspace(t);
  const launcher = await startLauncher(t, workspace);

  for (const hostile of [
    "/%2e%2e/outside.txt",
    "/../outside.txt",
    "/..%2foutside.txt",
    "/.env",
    "/notes.bin",
  ]) {
    const response = await httpRequest(launcher.url, { path: hostile });
    assert.ok(
      response.status === 400 || response.status === 404,
      `${hostile} -> ${response.status}`,
    );
    assert.ok(!response.body.toString("utf8").includes("must not be served"));
    assert.ok(!response.body.toString("utf8").includes("should-not-serve"));
  }

  const wrongHost = await httpRequest(launcher.url, {
    headers: { Host: "localhost:1" },
  });
  assert.equal(wrongHost.status, 421);

  const wrongOrigin = await httpRequest(launcher.url, {
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(wrongOrigin.status, 403);

  const write = await httpRequest(launcher.url, { method: "POST" });
  assert.equal(write.status, 405);
});

test("session endpoint enforces POST, exact Origin and the custom header", async (t) => {
  if (!HAS_BRIDGE) {
    t.skip(BRIDGE_SKIP);
    return;
  }
  const workspace = await makeWorkspace(t);
  const launcher = await startLauncher(t, workspace);

  assert.equal((await httpRequest(launcher.url, { path: SESSION_PATH })).status, 405);
  assert.equal((await postSession(launcher.url, { Origin: "" })).status, 403);
  assert.equal(
    (await postSession(launcher.url, { Origin: "https://evil.example" })).status,
    403,
  );
  assert.equal(
    (await postSession(launcher.url, { Origin: "null" })).status,
    403,
  );
  assert.equal(
    (await httpRequest(launcher.url, {
      method: "POST",
      path: SESSION_PATH,
      headers: { Origin: new URL(launcher.url).origin, "Content-Length": "0" },
    })).status,
    403,
  );
  assert.equal(
    (await postSession(launcher.url, { "Sec-Fetch-Site": "cross-site" })).status,
    403,
  );
  assert.equal(
    (await httpRequest(launcher.url, {
      method: "POST",
      path: SESSION_PATH,
      headers: sessionHeaders(launcher.url, {
        "Content-Length": "2",
        "Sec-Fetch-Site": "same-origin",
      }),
    })).status,
    400,
  );
  // A GET must not leak a session, and the endpoint never adds CORS or cache.
  const get = await httpRequest(launcher.url, { path: SESSION_PATH });
  assertNoCors(get.headers);
});

test("session returns a fresh bridge port and secret, replacing the previous child", async (t) => {
  if (!HAS_BRIDGE) {
    t.skip(BRIDGE_SKIP);
    return;
  }
  const workspace = await makeWorkspace(t);
  const launcher = await startLauncher(t, workspace);

  const first = await postSession(launcher.url);
  assert.equal(first.status, 200);
  assert.match(first.headers["cache-control"], /no-store/);
  assert.equal(first.headers["content-type"], "application/json; charset=utf-8");
  assertNoCors(first.headers);
  const firstSession = JSON.parse(first.body.toString("utf8"));
  assert.deepEqual(Object.keys(firstSession).sort(), ["port", "secret"]);
  assert.ok(Number.isInteger(firstSession.port) && firstSession.port > 0);
  assert.match(firstSession.secret, /^[0-9a-f]{64}$/);
  assert.ok(!first.body.toString("utf8").includes(launcher.url));
  assert.ok(await tcpOpen(firstSession.port));

  const second = JSON.parse(
    (await postSession(launcher.url)).body.toString("utf8"),
  );
  assert.notEqual(second.secret, firstSession.secret);
  assert.notEqual(second.port, firstSession.port);
  // The replaced child is gone, so the old session cannot be used again.
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(await tcpOpen(firstSession.port), false);
  assert.ok(await tcpOpen(second.port));
});

test("IPC serves ping and fails tool calls cleanly without a browser peer", async (t) => {
  if (!HAS_BRIDGE) {
    t.skip(BRIDGE_SKIP);
    return;
  }
  const workspace = await makeWorkspace(t);
  const launcher = await startLauncher(t, workspace);
  assert.ok(launcher.ipcSocket);

  const ping = await requestIpc(launcher.ipcSocket, { op: "ping" });
  assert.equal(ping.ok, true);
  assert.equal(ping.result.url, launcher.url);
  assert.ok(!JSON.stringify(ping).includes("secret"));

  const idle = await requestIpc(launcher.ipcSocket, {
    op: "call",
    tool: "animator_inspect",
    arguments: {},
  });
  assert.equal(idle.ok, false);
  assert.equal(idle.error.code, "bridge_unavailable");

  await postSession(launcher.url);
  const noPeer = await requestIpc(launcher.ipcSocket, {
    op: "call",
    tool: "animator_inspect",
    arguments: {},
  });
  // The stdio round-trip works; the Rust bridge refuses without a browser peer.
  assert.equal(noPeer.ok, false);
  assert.equal(noPeer.error.code, "mcp_-32603");
  assert.match(noPeer.error.message, /bridge unavailable/);
});

test("concurrent IPC callers are serialized and all settle", async (t) => {
  if (!HAS_BRIDGE) {
    t.skip(BRIDGE_SKIP);
    return;
  }
  const workspace = await makeWorkspace(t);
  const launcher = await startLauncher(t, workspace);
  await postSession(launcher.url);

  const replies = await Promise.all(
    Array.from({ length: 4 }, (_, index) =>
      requestIpc(launcher.ipcSocket, {
        op: "call",
        tool: "animator_inspect",
        arguments: { mode: "summary", tag: index },
      }),
    ),
  );
  assert.equal(replies.length, 4);
  for (const reply of replies) {
    assert.equal(reply.ok, false);
    assert.equal(reply.error.code, "mcp_-32603");
    assert.match(reply.error.message, /bridge unavailable/);
  }
  // The bridge child survived the serialized failures and still answers ping.
  const ping = await requestIpc(launcher.ipcSocket, { op: "ping" });
  assert.equal(ping.ok, true);
  assert.equal(ping.result.bridge, "ready");
});

test("CLI reports usage, transport and bridge errors without secrets", async (t) => {
  const workspace = await makeWorkspace(t);
  const launcher = await startLauncher(t, workspace);

  const run = (args, options = {}) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [CALL_CLI, ...args], {
        stdio: ["pipe", "pipe", "pipe"],
        ...options,
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.on("exit", (code) => resolve({ code, stdout, stderr }));
      child.stdin.end(options.stdin ?? "");
    });

  const usage = await run([]);
  assert.equal(usage.code, 2);
  assert.match(usage.stderr, /tool name is required/);

  const missing = await run(
    ["animator_inspect", "{}"],
    { env: { ...process.env, AVENGINE_ANIMATOR_LAUNCHER_SOCKET: path.join(workspace.root, "nope.sock") } },
  );
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /cannot reach the animator launcher/);

  if (!HAS_BRIDGE) return;
  await postSession(launcher.url);
  const noPeer = await run(
    ["animator_inspect", "{}"],
    { env: { ...process.env, AVENGINE_ANIMATOR_LAUNCHER_SOCKET: launcher.ipcSocket } },
  );
  assert.equal(noPeer.code, 2);
  assert.match(noPeer.stderr, /bridge unavailable/);
  assert.equal(noPeer.stdout, "");
});

test("IPC socket is private and a live launcher is never stolen", async (t) => {
  const workspace = await makeWorkspace(t);
  const checkout = path.join(workspace.root, "checkout");
  const launcher = await startLauncher(t, workspace);

  const socketPath = ipcSocketPath(checkout);
  assert.equal(launcher.ipcSocket, socketPath);
  const stat = await fsp.stat(socketPath);
  const dirStat = await fsp.stat(path.dirname(socketPath));
  assert.equal(stat.mode & 0o777, 0o600);
  assert.equal(dirStat.mode & 0o777, 0o700);

  await assert.rejects(
    () =>
      startAnimator({
        distDir: workspace.dist,
        mcpBin: bridgeBin(workspace),
        checkoutRoot: checkout,
        port: 0,
      }),
    /already listening/,
  );
  // The original launcher still answers.
  const ping = await requestIpc(socketPath, { op: "ping" });
  assert.equal(ping.ok, true);

  await launcher.close();
  await assert.rejects(() => fsp.stat(socketPath));
  await assert.rejects(
    () => requestIpc(socketPath, { op: "ping" }, { timeoutMs: 2_000 }),
    /cannot reach the animator launcher|closed the IPC/,
  );
});

test("stale sockets are replaced, and IPC dirs are per checkout", async (t) => {
  const workspace = await makeWorkspace(t);
  const checkout = path.join(workspace.root, "checkout");
  const socketPath = ipcSocketPath(checkout);
  await fsp.mkdir(path.dirname(socketPath), { recursive: true, mode: 0o700 });
  // A leftover socket file with no listener is stale, not active.
  const stale = net.createServer();
  await new Promise((resolve) => stale.listen(socketPath, resolve));
  await new Promise((resolve) => stale.close(resolve));

  const handle = await listenIpc({
    socketPath,
    handler: (message) => ({ echo: message }),
  });
  t.after(async () => {
    await handle.close();
  });
  const reply = await requestIpc(socketPath, { hello: 1 });
  assert.deepEqual(reply, { ok: true, result: { echo: { hello: 1 } } });

  assert.equal(checkoutRoot(checkout), fs.realpathSync(checkout));
  assert.notEqual(ipcDir(checkout), ipcDir(path.join(workspace.root, "dist")));
  assert.equal(path.basename(handle.path), "l.sock");
});

test("line framer splits, bounds and rejects oversized frames", () => {
  const framer = createLineFramer(64);
  const lines = framer.push(Buffer.from('{"a":1}\n{"b"'));
  assert.deepEqual(lines, ['{"a":1}']);
  assert.deepEqual(framer.push(Buffer.from(":2}\n")), ['{"b":2}']);
  assert.throws(() => framer.push(Buffer.alloc(80, 0x61)), /exceeds bound/);
});

test("meta injection is idempotent and works without a head", () => {
  const withHead = injectLauncherMeta(
    "<html><head><meta charset='utf-8'></head></html>",
  );
  assert.match(
    withHead,
    /<head><meta charset='utf-8'><meta name="avengine-animator-launcher" content="1"><\/head>/,
  );
  assert.equal(injectLauncherMeta(withHead), withHead);
  assert.match(injectLauncherMeta("<html><body>x</body></html>"), /^<meta name="avengine-animator-launcher"/);
});
