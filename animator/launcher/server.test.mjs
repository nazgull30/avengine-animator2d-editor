// Tests for the local animator launcher.
//
//   node --test animator/launcher/server.test.mjs
//
// The launch path is Node-only: the bridge child is the bundled ESM server at
// `animator/mcp/server.mjs`, started with `process.execPath`. A checkout that
// has not received that file yet reports the four bridge-session tests as a
// skip naming the path it looked for, and every static, IPC, framing, CLI and
// permission test still runs. `AVENGINE_ANIMATOR_MCP_BIN` names an external
// custom bridge binary instead, which is also how a client with its own bridge
// is exercised.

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
  PAGES_MARKER,
  resolveMcpCommand,
  SESSION_HEADER,
  SESSION_PATH,
  startAnimator,
} from "./server.mjs";
import {
  PORTABLE_IDENTITY_FILES,
  PORTABLE_MANIFEST_FORMAT,
  PORTABLE_MANIFEST_NAME,
  WINDOWS_PIPE_ROOT,
  checkoutRoot,
  describeIdentityFailure,
  ipcDir,
  ipcEndpoint,
  ipcEndpointPlan,
  ipcSocketPath,
  isPipePath,
  isUnavailableCode,
  launcherIdentity,
  launcherSocketPath,
  listenIpc,
  requestIpc,
  windowsUserIdentity,
  windowsUserKey,
} from "./ipc.mjs";
import { resolvePaths } from "./build.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CALL_CLI = path.join(HERE, "call.mjs");
const PATHS = resolvePaths();
// An external custom bridge binary wins; otherwise the bundled Node bridge.
const CUSTOM_BIN = process.env.AVENGINE_ANIMATOR_MCP_BIN ?? null;
const MCP_SERVER = PATHS.mcpServer;
const HAS_BRIDGE = CUSTOM_BIN ? fs.existsSync(CUSTOM_BIN) : fs.existsSync(MCP_SERVER);
const BRIDGE_SKIP = CUSTOM_BIN
  ? `no custom MCP bridge binary at ${CUSTOM_BIN}; unset AVENGINE_ANIMATOR_MCP_BIN to use the bundled Node bridge`
  : `no bundled Node bridge at ${MCP_SERVER}; ship animator/mcp/server.mjs (npm run mcp) or set AVENGINE_ANIMATOR_MCP_BIN`;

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
  // enough there; bridge tests pass the Node bridge (or an external binary)
  // explicitly through `bridgeOptions`.
  const stubBin = path.join(root, "stub-mcp");
  await fsp.writeFile(stubBin, "#!/bin/sh\ncat >/dev/null\n", { mode: 0o755 });
  t.after(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });
  return { root, dist, outside: path.join(root, "outside.txt"), stubBin };
}

/**
 * The bridge the launcher may be started with: the bundled Node server (or an
 * external custom binary) when it exists, otherwise the local stub for tests
 * that never start a child.
 */
function bridgeOptions(workspace) {
  if (!HAS_BRIDGE) return { mcpBin: workspace.stubBin };
  if (CUSTOM_BIN) return { mcpBin: CUSTOM_BIN };
  return { mcpServer: MCP_SERVER };
}

/**
 * Start a launcher plus its private IPC socket inside a temp checkout.
 */
async function startLauncher(t, workspace, options = {}) {
  const checkout = path.join(workspace.root, "checkout");
  const instance = await startAnimator({
    distDir: workspace.dist,
    ...bridgeOptions(workspace),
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

test("serves the lazy WebGPU package beside the bundle", async (t) => {
  const workspace = await makeWorkspace(t);
  const gpu = path.join(workspace.dist, "webgpu");
  await fsp.mkdir(gpu, { recursive: true });
  await fsp.writeFile(
    path.join(gpu, "manifest.json"),
    JSON.stringify({ format: 1, entry: "avengine_animator_wasm_render.js", wasm: "avengine_animator_wasm_render_bg.wasm", files: [] }),
  );
  await fsp.writeFile(path.join(gpu, "avengine_animator_wasm_render.js"), "export default async () => {};\n");
  await fsp.writeFile(path.join(gpu, "avengine_animator_wasm_render_bg.wasm"), Buffer.from([0x00, 0x61, 0x73, 0x6d]));
  const launcher = await startLauncher(t, workspace);

  const manifest = await httpRequest(`${launcher.url}webgpu/manifest.json`);
  assert.equal(manifest.status, 200);
  assert.match(manifest.headers["content-type"], /^application\/json/);
  assert.equal(JSON.parse(manifest.body.toString("utf8")).format, 1);

  const module = await httpRequest(`${launcher.url}webgpu/avengine_animator_wasm_render.js`);
  assert.equal(module.status, 200);
  assert.match(module.headers["content-type"], /^text\/javascript/);

  const wasm = await httpRequest(`${launcher.url}webgpu/avengine_animator_wasm_render_bg.wasm`);
  assert.equal(wasm.status, 200);
  assert.equal(wasm.headers["content-type"], "application/wasm");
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
        ...bridgeOptions(workspace),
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

test("a Windows launcher endpoint is a per-user, per-install named pipe", async (t) => {
  const first = await makeCheckout(t);
  const second = await makeCheckout(t);
  const alice = {
    USERDOMAIN: "WORKGROUP",
    USERNAME: "alice",
    USERPROFILE: "C:\\Users\\alice",
  };
  const bob = { ...alice, USERNAME: "bob", USERPROFILE: "C:\\Users\\bob" };
  const asUser = (env, root, extra = {}) =>
    ipcSocketPath(root, { platform: "win32", env, userInfo: () => ({}), ...extra });

  const pipe = asUser(alice, first);
  assert.equal(ipcEndpoint(first, { platform: "win32", env: alice, userInfo: () => ({}) }).kind, "pipe");
  assert.equal(
    ipcEndpoint(first, { platform: "win32", env: alice, userInfo: () => ({}) }).dir,
    null,
  );
  assert.ok(pipe.startsWith(WINDOWS_PIPE_ROOT));
  assert.match(
    pipe.slice(WINDOWS_PIPE_ROOT.length),
    /^avanim-launcher-[0-9a-f]{12}-[0-9a-f]{12}$/,
  );
  assert.ok(pipe.length <= 256);
  // Stable for the same install, and independent of tmpdir or a numeric uid.
  assert.equal(asUser(alice, first, { tmpDir: "/elsewhere", uid: 1 }), pipe);
  // Two installs never share a name, and neither do two accounts on one host.
  assert.notEqual(asUser(alice, second), pipe);
  assert.notEqual(asUser(bob, first), pipe);
  // The endpoint is a pipe name, not a filesystem path, so no directory work.
  assert.equal(isPipePath(pipe), true);
  assert.deepEqual(ipcEndpointPlan(pipe), { kind: "pipe", path: pipe, dir: null });
  // The Unix endpoint is unchanged and still a directory plus `l.sock`.
  const unixSocket = ipcSocketPath(first);
  assert.equal(isPipePath(unixSocket), false);
  assert.equal(ipcEndpointPlan(unixSocket).dir, path.dirname(unixSocket));
  assert.equal(path.basename(unixSocket), "l.sock");
});

test("the Windows user key follows the account, not the environment spelling", () => {
  const fromEnv = windowsUserKey({
    env: { USERNAME: "carol", USERPROFILE: "C:\\Users\\carol" },
    userInfo: () => ({}),
  });
  const fromUserInfo = windowsUserKey({
    env: {},
    userInfo: () => ({ username: "carol", homedir: "C:\\Users\\carol" }),
  });
  assert.equal(fromEnv, fromUserInfo);
  assert.ok(windowsUserIdentity({ env: { USERNAME: "carol" }, userInfo: () => ({}) }).includes("carol"));
  assert.match(fromEnv, /^[0-9a-f]{12}$/);
  assert.notEqual(
    fromEnv,
    windowsUserKey({ env: { USERNAME: "dave", USERPROFILE: "C:\\Users\\carol" }, userInfo: () => ({}) }),
  );
  // An account naming no domain still yields a stable key of its own.
  const anonymous = windowsUserKey({ env: {}, userInfo: () => ({}) });
  assert.match(anonymous, /^[0-9a-f]{12}$/);
  assert.notEqual(anonymous, fromEnv);
});

test("a missing IPC endpoint answers launcher_unavailable", () => {
  for (const code of ["ENOENT", "ECONNREFUSED", "EBUSY", "ENOTSOCK"]) {
    assert.equal(isUnavailableCode(code), true, code);
  }
  assert.equal(isUnavailableCode("EACCES"), false);
  assert.equal(isUnavailableCode(undefined), false);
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

test("the default bridge is the bundled Node entry point, not a compiled binary", () => {
  const server = MCP_SERVER;
  assert.deepEqual(resolveMcpCommand({ mcpServer: server }), {
    command: process.execPath,
    args: [server],
  });
  // An external custom bridge binary still runs directly, with no Node in front.
  assert.deepEqual(resolveMcpCommand({ mcpServer: server, mcpBin: "/custom/bridge" }), {
    command: "/custom/bridge",
    args: [],
  });
  assert.throws(
    () => resolveMcpCommand({}),
    /either an external MCP bridge binary \(mcpBin\) or the bundled Node bridge \(mcpServer\) is required/,
  );
});

test("a GitHub Pages bundle is refused instead of being served", async (t) => {
  const workspace = await makeWorkspace(t);
  // `npm run build:pages` writes this marker beside a relative-base bundle.
  await fsp.writeFile(path.join(workspace.dist, PAGES_MARKER), "");
  await assert.rejects(
    () =>
      startAnimator({
        distDir: workspace.dist,
        ...bridgeOptions(workspace),
        checkoutRoot: path.join(workspace.root, "checkout"),
        port: 0,
      }),
    (error) => {
      assert.equal(error.code, "pages_bundle");
      assert.match(error.message, /GitHub Pages bundle/);
      assert.match(error.message, /without `--mode pages`/);
      return true;
    },
  );
});

test("dist outside the build output and a missing bridge are rejected before serving", async (t) => {
  const workspace = await makeWorkspace(t);
  await assert.rejects(
    () =>
      startAnimator({
        distDir: path.join(workspace.root, "absent"),
        ...bridgeOptions(workspace),
        ipc: false,
      }),
    /distDir does not exist/,
  );
  await assert.rejects(
    () => startAnimator({ distDir: workspace.dist, ipc: false }),
    /either an external MCP bridge binary/,
  );
  await assert.rejects(
    () => startAnimator({ distDir: workspace.dist, mcpServer: path.join(workspace.root, "absent.mjs"), ipc: false }),
    /mcpServer does not exist/,
  );
  await assert.rejects(
    () => startAnimator({ distDir: workspace.dist, mcpBin: path.join(workspace.root, "absent-bin"), ipc: false }),
    /mcpBin does not exist/,
  );
});

// Launcher identity and CLI socket resolution.
//
// The server and the CLI must derive one private socket from the install they
// live in — a checkout root (`.git`) or an extracted portable folder
// (`PORTABLE-MANIFEST.json` with the shipped launcher files) — and never from
// the working directory. A location that is neither is refused instead of being
// guessed, and `--socket` / AVENGINE_ANIMATOR_LAUNCHER_SOCKET still override.
//
// The fixtures are ephemeral trees under the system temporary directory with no
// Git, no Rust and, for the CLI end-to-end test, spaces in the path.

/** Portable install fixture files, filled with their own content hash. */
function portableFiles(overrides = {}) {
  const files = new Map();
  for (const relative of PORTABLE_IDENTITY_FILES) {
    files.set(relative, overrides[relative] ?? `// ${relative}\n`);
  }
  return files;
}

/**
 * A portable install folder: the shipped launcher/MCP files plus the manifest
 * inventory that names them. No `.git`, no Cargo, no build output.
 */
async function makePortable(t, { dir: explicitDir = null, overrides, manifest = {} } = {}) {
  const base = explicitDir ?? (await fsp.mkdtemp(path.join(os.tmpdir(), "anim identity ")));
  t.after(() => fsp.rm(base, { recursive: true, force: true }));
  const root = explicitDir ?? path.join(base, "portable");
  const files = portableFiles(overrides);
  for (const [relative, contents] of files) {
    const target = path.join(root, relative);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, contents);
  }
  const inventory = {
    format: PORTABLE_MANIFEST_FORMAT,
    generator: "test",
    folder: "avengine-animator-portable",
    engines: { node: ">=22.12" },
    files: [...files.keys()].map((relative) => ({
      path: relative,
      bytes: files.get(relative).length,
      sha256: "0".repeat(64),
    })),
    ...manifest,
  };
  await fsp.writeFile(
    path.join(root, PORTABLE_MANIFEST_NAME),
    `${JSON.stringify(inventory, null, 2)}\n`,
  );
  return { base, root };
}

async function makeCheckout(t, { worktreeFile = false } = {}) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "anim checkout "));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  if (worktreeFile) {
    await fsp.writeFile(path.join(root, ".git"), "gitdir: /elsewhere/.git/worktrees/x\n");
  } else {
    await fsp.mkdir(path.join(root, ".git"), { recursive: true });
  }
  return root;
}

async function nested(dir, ...segments) {
  const target = path.join(dir, ...segments);
  await fsp.mkdir(target, { recursive: true });
  return target;
}

function cliEnv(env) {
  const merged = { ...process.env, ...env };
  if (!(env.AVENGINE_ANIMATOR_LAUNCHER_SOCKET)) {
    delete merged.AVENGINE_ANIMATOR_LAUNCHER_SOCKET;
  }
  return merged;
}

/**
 * Install the real CALL_CLI modules into a portable fixture folder, exactly where a
 * packed install carries them, and return that copy's entry point.
 */
async function installCli(root) {
  const launcherDir = path.join(root, "animator", "launcher");
  await fsp.mkdir(launcherDir, { recursive: true });
  for (const name of ["call.mjs", "export.mjs", "ipc.mjs"]) {
    await fsp.copyFile(path.join(HERE, name), path.join(launcherDir, name));
  }
  return path.join(launcherDir, "call.mjs");
}

function runCli(cliPath, args, { cwd, env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      cwd,
      env: cliEnv(env),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = [];
    const err = [];
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("close", (code) =>
      resolve({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      }),
    );
  });
}

/** A launcher-shaped socket that answers one `ping` or `call` frame. */
async function stubSocket(t, socketPath) {
  await fsp.mkdir(path.dirname(socketPath), { recursive: true, mode: 0o700 });
  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk;
      const index = buffer.indexOf("\n");
      if (index === -1) return;
      const message = JSON.parse(buffer.slice(0, index));
      buffer = buffer.slice(index + 1);
      if (message.op === "ping") {
        socket.write(`${JSON.stringify({ ok: true, result: { pid: 1 } })}\n`);
        return;
      }
      socket.write(
        `${JSON.stringify({
          ok: true,
          result: {
            result: { content: [{ type: "text", text: '{"ok":true,"cwd":"stub"}' }] },
          },
        })}\n`,
      );
    });
    socket.on("error", () => {});
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, resolve);
  });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    // The launcher removes its private directory on close; do the same so the
    // suite leaves no socket directory behind.
    await fsp.rmdir(path.dirname(socketPath)).catch(() => {});
  });
  return server;
}

test("a checkout root is the identity from any nested directory", async (t) => {
  for (const worktreeFile of [false, true]) {
    const root = await makeCheckout(t, { worktreeFile });
    const deep = await nested(root, "animator", "launcher");
    const identity = launcherIdentity(deep);
    assert.equal(identity.kind, "checkout");
    assert.equal(fs.realpathSync(identity.root), fs.realpathSync(root));
    assert.equal(launcherSocketPath({ startDir: deep }), ipcSocketPath(root));
  }
});

test("a portable install is the identity without Git, Cargo or a working directory", async (t) => {
  const { root } = await makePortable(t);
  const deep = await nested(root, "animator", "launcher");
  const identity = launcherIdentity(deep);
  assert.equal(identity.kind, "portable");
  assert.equal(identity.root, fs.realpathSync(root));
  assert.equal(identity.rejected.length, 0);
  assert.equal(launcherSocketPath({ startDir: deep }), ipcSocketPath(root));
  // The server passes its explicit root; the CALL_CLI resolves from its own folder.
  assert.equal(launcherSocketPath({ root }), launcherSocketPath({ startDir: deep }));
});

test("the nearest marker wins, so a portable folder inside a checkout keeps its own identity", async (t) => {
  const checkout = await makeCheckout(t);
  const { root } = await makePortable(t, { dir: path.join(checkout, "vendor", "portable") });
  const inside = launcherIdentity(path.join(root, "animator", "launcher"));
  assert.equal(inside.kind, "portable");
  assert.equal(inside.root, fs.realpathSync(root));
  const outside = launcherIdentity(path.join(checkout, "animator"));
  assert.equal(outside.kind, "checkout");
  assert.equal(outside.root, fs.realpathSync(checkout));
  assert.notEqual(ipcSocketPath(root), ipcSocketPath(checkout));
});

test("a missing descendant of a symlinked parent canonicalizes through the link", async (t) => {
  const root = await makeCheckout(t);
  const aliasBase = await fsp.mkdtemp(path.join(os.tmpdir(), "anim canonical "));
  t.after(() => fsp.rm(aliasBase, { recursive: true, force: true }));
  const alias = path.join(aliasBase, "checkout");
  await fsp.symlink(root, alias, process.platform === "win32" ? "junction" : "dir");

  const canonicalRoot = fs.realpathSync(root);
  const future = path.join(alias, "not", "created", "yet");
  assert.equal(checkoutRoot(future), canonicalRoot);
  assert.equal(checkoutRoot(alias), canonicalRoot);
  const identity = launcherIdentity(future);
  assert.equal(identity.kind, "checkout");
  assert.equal(identity.root, canonicalRoot);
  assert.equal(launcherSocketPath({ startDir: future }), ipcSocketPath(root));
});

test("a permission failure while resolving an identity is reported, not collapsed", async (t) => {
  if (process.platform === "win32") return t.skip("POSIX directory modes");
  const root = await makeCheckout(t);
  const locked = path.join(root, "locked");
  await fsp.mkdir(locked, { mode: 0o000 });
  t.after(() => fsp.chmod(locked, 0o700).catch(() => {}));
  let searchable = true;
  try {
    await fsp.readdir(locked);
  } catch (error) {
    searchable = error.code !== "EACCES";
  }
  if (searchable) return t.skip("the running user can still search a 0000 directory");

  assert.throws(
    () => launcherIdentity(path.join(locked, "child")),
    (error) => error.code === "EACCES",
  );
});

test("a non-ENOENT resolution error is reported, not hidden behind a resolved path", async (t) => {
  const root = await makeCheckout(t);
  const file = path.join(root, "not-a-directory");
  await fsp.writeFile(file, "x\n");
  assert.throws(
    () => launcherIdentity(path.join(file, "child")),
    (error) => error.code === "ENOTDIR",
  );
});

test("an unrelated location has no identity and is refused", async (t) => {
  const unrelated = await fsp.mkdtemp(path.join(os.tmpdir(), "anim unrelated "));
  t.after(() => fsp.rm(unrelated, { recursive: true, force: true }));
  const deep = await nested(unrelated, "a", "b");
  const identity = launcherIdentity(deep);
  assert.equal(identity.root, null);
  assert.equal(identity.kind, null);
  assert.equal(identity.rejected.length, 0);
  assert.throws(
    () => launcherSocketPath({ startDir: deep }),
    (error) => {
      assert.equal(error.code, "launcher_identity_unknown");
      assert.match(error.message, /no animator checkout or portable install found/);
      return true;
    },
  );
});

test("a manifest that does not describe a shipped install is recorded, not trusted", async (t) => {
  const cases = [
    ["a wrong format version", { manifest: { format: 2 } }, /has format 2, expected 1/],
    [
      "a missing launcher file",
      { overrides: { "animator/launcher/call.mjs": null } },
      /lists animator\/launcher\/call\.mjs, which is missing/,
    ],
    [
      "an inventory without a launcher entry",
      {
        manifest: {
          files: [
            { path: "start.mjs", bytes: 1, sha256: "0".repeat(64) },
          ],
        },
      },
      /does not list animator\/launcher\/start\.mjs/,
    ],
  ];
  for (const [label, options, pattern] of cases) {
    const { root } = await makePortable(t);
    // Rewrite the fixture for this case instead of rebuilding it by hand.
    const files = portableFiles();
    if (options.overrides) {
      for (const [relative, contents] of Object.entries(options.overrides)) {
        if (contents === null) await fsp.rm(path.join(root, relative), { force: true });
        else await fsp.writeFile(path.join(root, relative), contents);
      }
    }
    const inventory = {
      format: PORTABLE_MANIFEST_FORMAT,
      generator: "test",
      folder: "avengine-animator-portable",
      engines: { node: ">=22.12" },
      files: [...files.keys()].map((relative) => ({
        path: relative,
        bytes: 1,
        sha256: "0".repeat(64),
      })),
      ...(options.manifest ?? {}),
    };
    await fsp.writeFile(
      path.join(root, PORTABLE_MANIFEST_NAME),
      `${JSON.stringify(inventory)}\n`,
    );
    const identity = launcherIdentity(root);
    assert.equal(identity.root, null, label);
    assert.equal(identity.rejected.length, 1, label);
    assert.match(identity.rejected[0].reason, pattern, label);
    assert.match(describeIdentityFailure(identity, root), pattern, label);
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test("a symbolic-link manifest never establishes an identity", async (t) => {
  const { root } = await makePortable(t);
  const manifest = path.join(root, PORTABLE_MANIFEST_NAME);
  const elsewhere = path.join(root, "manifest.json");
  await fsp.rename(manifest, elsewhere);
  try {
    await fsp.symlink(elsewhere, manifest);
  } catch (error) {
    if (process.platform === "win32" && (error.code === "EPERM" || error.code === "EACCES")) {
      return t.skip("creating file symlinks on Windows requires Developer Mode or elevation");
    }
    throw error;
  }
  const identity = launcherIdentity(root);
  assert.equal(identity.root, null);
  assert.match(identity.rejected[0].reason, /is a symbolic link/);
});

test("two installs never share a socket", async (t) => {
  const first = await makePortable(t);
  const second = await makePortable(t);
  const firstSocket = launcherSocketPath({ startDir: first.root });
  const secondSocket = launcherSocketPath({ startDir: second.root });
  assert.notEqual(firstSocket, secondSocket);
  assert.equal(path.basename(firstSocket), "l.sock");
  // The private directory is user-only and derived from the canonical path.
  const dir = ipcDir(first.root);
  assert.match(path.basename(dir), /^avanim-launcher-\d+-[0-9a-f]{12}$/);
});

test("the CLI finds a portable install session by default, no Git, spaces in the path", async (t) => {
  const { base, root } = await makePortable(t);
  assert.ok(root.includes(" "), "the fixture path carries a space");
  const socketPath = launcherSocketPath({ startDir: root });
  await stubSocket(t, socketPath);
  const unrelated = await nested(base, "unrelated", "cwd");

  const result = await runCli(await installCli(root), ["animator_inspect", "{}"], {
    cwd: unrelated,
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /"ok":true/);
  assert.equal(result.stderr, "");
});

test("--socket still overrides the default identity", async (t) => {
  const { base } = await makePortable(t);
  const unrelated = await nested(base, "unrelated", "cwd");
  const explicit = path.join(base, "explicit socket", "l.sock");
  await stubSocket(t, explicit);

  const result = await runCli(CALL_CLI, ["animator_inspect", "{}", "--socket", explicit], {
    cwd: unrelated,
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /"ok":true/);
});

test("AVENGINE_ANIMATOR_LAUNCHER_SOCKET still overrides the default identity", async (t) => {
  const { base } = await makePortable(t);
  const unrelated = await nested(base, "unrelated", "cwd");
  const explicit = path.join(base, "env socket", "l.sock");
  await stubSocket(t, explicit);

  const result = await runCli(CALL_CLI, ["animator_inspect", "{}"], {
    cwd: unrelated,
    env: { AVENGINE_ANIMATOR_LAUNCHER_SOCKET: explicit },
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /"ok":true/);
});

test("an unrelated directory is refused instead of reaching another install", async (t) => {
  const { root } = await makePortable(t);
  const socketPath = launcherSocketPath({ startDir: root });
  await stubSocket(t, socketPath);
  const unrelated = await fsp.mkdtemp(path.join(os.tmpdir(), "anim no identity "));
  t.after(() => fsp.rm(unrelated, { recursive: true, force: true }));

  // A copy of the CALL_CLI with no manifest above it cannot borrow the session of
  // the install it was copied from.
  const lonely = path.join(unrelated, "call.mjs");
  await fsp.copyFile(CALL_CLI, lonely);
  for (const name of ["export.mjs", "ipc.mjs"]) {
    await fsp.copyFile(path.join(HERE, name), path.join(unrelated, name));
  }
  const child = await new Promise((resolve) => {
    const lonelyProcess = spawn(process.execPath, [lonely, "animator_inspect", "{}"], {
      cwd: unrelated,
      env: cliEnv({}),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = [];
    const err = [];
    lonelyProcess.stdout.on("data", (chunk) => out.push(chunk));
    lonelyProcess.stderr.on("data", (chunk) => err.push(chunk));
    lonelyProcess.on("close", (code) =>
      resolve({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      }),
    );
  });
  assert.equal(child.code, 2);
  assert.equal(child.stdout, "");
  assert.match(child.stderr, /no animator checkout or portable install found/);
  assert.match(child.stderr, /--socket <path>/);
  assert.match(child.stderr, /AVENGINE_ANIMATOR_LAUNCHER_SOCKET/);
  assert.ok(child.stderr.includes(unrelated), "the refusal names the searched location");
  assert.ok(!child.stderr.includes(socketPath), "the refusal leaks no socket path");
});
