// Real Chromium acceptance for the four authoring lock families over the
// loopback MCP bridge.
//
//   NODE_PATH=<playwright-core node_modules> CHROMIUM_PATH=<chromium> \
//     node animator/editor/tests/locks-bridge.mjs
//
// `standalone-locks.mjs` covers the same rules without a browser. This test
// starts the actual MCP server bridge, serves the editor through Vite and loads
// `tests/bridge.browser.ts` in Chromium, so `animator_apply` writes the locks
// into the browser WASM session. It checks that each family is advertised,
// enforced and explicitly unlockable, that a refusal changes neither the
// document nor the revision, and that one batch can unlock, edit and re-lock.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createServer } from "vite";
import { spawnServer } from "./mcp-process.mjs";

const { chromium } = createRequire(import.meta.url)("playwright-core");

const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = resolve(editorRoot, "../crates/wasm/pkg");
const ORBIT_JSON = await readFile(join(editorRoot, "demo/orbit.json"), "utf8");
const CLIP = "wave";

const freePort = () =>
  new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : null;
      server.close(() => (port ? resolvePort(port) : reject(Error("no loopback port"))));
    });
  });

function spawnBridge({ port, origin, secret }) {
  const child = spawnServer({
    env: {
      ...process.env,
      AVENGINE_ANIMATOR_MCP_BRIDGE: "1",
      AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN: origin,
      AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET: secret,
      AVENGINE_ANIMATOR_MCP_BRIDGE_PORT: String(port),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  let stderr = "";
  const pending = new Map();
  let nextId = 1;
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let index = buffer.indexOf("\n");
    while (index !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (line.trim() !== "") {
        const message = JSON.parse(line);
        const waiter = pending.get(message.id);
        if (waiter) {
          pending.delete(message.id);
          waiter(message);
        }
      }
      index = buffer.indexOf("\n");
    }
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });
  const request = (method, params) =>
    new Promise((resolveResponse) => {
      const id = nextId;
      nextId += 1;
      pending.set(id, resolveResponse);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const notified = (method) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  const answer = async (name, args) => {
    const response = await request("tools/call", { name, arguments: args });
    return JSON.parse(response.result.content[0].text);
  };
  const call = async (name, args) => {
    const body = await answer(name, args);
    assert.equal(body.ok, true, `${name} failed: ${JSON.stringify(body)}`);
    return body;
  };
  return {
    request,
    notified,
    call,
    answer,
    waitReady: () =>
      new Promise((resolveReady, reject) => {
        const timer = setTimeout(
          () => reject(Error(`bridge did not listen: ${stderr}`)),
          10000,
        );
        const check = () => {
          const match = /bridge listening on ws:\/\/127\.0\.0\.1:(\d+)\/mcp/.exec(stderr);
          if (match) {
            clearTimeout(timer);
            resolveReady(Number(match[1]));
          } else {
            setTimeout(check, 25);
          }
        };
        check();
      }),
    async stop() {
      if (child.exitCode !== null) return;
      child.kill("SIGTERM");
      await new Promise((resolveExit) => child.once("exit", resolveExit));
    },
  };
}

const results = [];
const pass = (message) => {
  results.push(message);
  console.log(`PASS ${message}`);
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

let vite;
let bridge;
let browser;
try {
  for (const file of ["avengine_animator_wasm.js", "avengine_animator_wasm_bg.wasm"]) {
    await readFile(join(pkgDir, file));
  }
  assert.ok(process.env.CHROMIUM_PATH, "Set CHROMIUM_PATH to a Chromium executable");

  const vitePort = await freePort();
  vite = await createServer({
    root: editorRoot,
    server: {
      host: "127.0.0.1",
      port: vitePort,
      strictPort: true,
      open: false,
      fs: { allow: [editorRoot, resolve(editorRoot, "..")] },
    },
  });
  await vite.listen();
  const origin = `http://127.0.0.1:${vitePort}`;

  const bridgePort = await freePort();
  const secret = randomBytes(32).toString("hex");
  bridge = spawnBridge({ port: bridgePort, origin, secret });
  assert.equal(await bridge.waitReady(), bridgePort);
  pass(`bridge bound to isolated loopback port ${bridgePort}`);

  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: [
      "--enable-unsafe-swiftshader",
      `--unsafely-treat-insecure-origin-as-secure=${origin}`,
      `--ip-address-space-overrides=127.0.0.1:${vitePort}=public,127.0.0.1:${bridgePort}=public`,
    ],
  });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
    console.error(`pageerror: ${error.message}`);
  });
  await page.route("**/locks-bridge-test.html", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
  );
  await page.goto(`${origin}/locks-bridge-test.html`);
  const started = await page.evaluate(
    async ({ text, port, secret: key }) => {
      const mod = await import("/tests/bridge.browser.ts");
      return mod.start(text, port, key);
    },
    { text: ORBIT_JSON, port: bridgePort, secret },
  );
  assert.equal(started.status?.state, "connected");
  assert.equal(started.revision, 0);
  pass("Chromium loaded Orbit and connected over the loopback bridge");

  await bridge.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "locks-bridge-browser-test", version: "0.1.0" },
  });
  bridge.notified("notifications/initialized");

  const snapshot = async () => {
    const body = await bridge.call("animator_inspect", { mode: "snapshot" });
    return body.document;
  };
  const apply = (baseRevision, command) => bridge.call("animator_apply", { base_revision: baseRevision, command });
  const refused = async (baseRevision, command) => {
    const body = await bridge.answer("animator_apply", { base_revision: baseRevision, command });
    assert.equal(body.ok, false, `expected a refusal: ${JSON.stringify(command)}`);
    assert.equal(body.revision, baseRevision);
    assert.equal(body.error.code, "invalid_argument");
    return body.error.message;
  };

  // 1. Bone lock: the browser session protects the whole bone.
  assert.deepEqual(await apply(0, { type: "set_locked_bones", nodes: ["chest"] }), {
    ok: true,
    revision: 1,
  });
  const boneLocked = await snapshot();
  assert.deepEqual(boneLocked.locked_bones, ["chest"]);
  const beforeRefusal = boneLocked;
  const boneMessage = await refused(1, keyframe("chest", 0.3, 0.1));
  assert.match(boneMessage, /bone "chest" is locked; unlock it with set_locked_bones/);
  assert.deepEqual(await snapshot(), beforeRefusal);
  pass("bone lock refused a chest key and left revision 1 unchanged through the browser session");

  // 2. Track lock: one clip/node pair only.
  assert.deepEqual(
    await apply(1, { type: "set_locked_tracks", tracks: [{ clip: CLIP, node: "head" }] }),
    { ok: true, revision: 2 },
  );
  assert.match(await refused(2, keyframe("head", 0.25, 0.1)), /track "head" of clip "wave" is locked/);
  assert.deepEqual(await apply(2, keyframe("upper_arm.L", 0.25, 0.1)), { ok: true, revision: 3 });
  pass("track lock refused the head track while another node in the same clip stayed editable");

  // 3. Key lock: one exact address only.
  const lockedKey = { clip: CLIP, node: "head", channel: "rotation", time_s: 0.5 };
  // Release the track lock and add the key lock in one atomic revision.
  assert.deepEqual(
    await bridge.call("animator_apply", {
      base_revision: 3,
      commands: [
        { type: "set_locked_tracks", tracks: [] },
        { type: "set_locked_keys", keys: [lockedKey] },
      ],
    }),
    { ok: true, revision: 4 },
  );
  assert.match(await refused(4, keyframe("head", 0.5, 0.9)), /is locked; unlock it with set_locked_keys/);
  assert.match(
    await refused(4, {
      type: "move_keyframe",
      clip: CLIP,
      node: "head",
      channel: "rotation",
      from_time_s: 0.5,
      to_time_s: 1.25,
    }),
    /is locked; unlock it with set_locked_keys/,
  );
  assert.deepEqual(await apply(4, keyframe("head", 0.75, 0.4)), { ok: true, revision: 5 });
  pass("key lock refused the locked key while a sibling key stayed editable");

  // 4. Time range lock: in-range times only.
  assert.deepEqual(
    await apply(5, {
      type: "set_locked_time_ranges",
      ranges: [{ clip: CLIP, start_s: 0.5, end_s: 1.0 }],
    }),
    { ok: true, revision: 6 },
  );
  assert.match(
    await refused(6, keyframe("head", 0.6, 0.1)),
    /is inside locked time range 0\.5\.\.=1 of clip wave/,
  );
  assert.deepEqual(await apply(6, keyframe("head", 1.25, 0.2)), { ok: true, revision: 7 });
  pass("time range lock refused an in-range insertion while an out-of-range key stayed editable");

  // 5. A mixed batch is atomic, and unlock, edit and re-lock is one revision.
  const beforeBatch = await snapshot();
  const failedBatch = await bridge.answer("animator_apply", {
    base_revision: 7,
    commands: [keyframe("head", 0.6, 0.1), keyframe("chest", 0.3, 0.1)],
  });
  assert.equal(failedBatch.ok, false);
  assert.equal(failedBatch.revision, 7);
  assert.equal(failedBatch.error.code, "invalid_argument");
  assert.deepEqual(await snapshot(), beforeBatch);
  assert.equal((await bridge.answer("animator_undo", { base_revision: 7 })).ok, true);
  // The refused batch did not join history: this undo removes the last real
  // revision, so redo brings the time range lock back.
  assert.equal((await bridge.answer("animator_redo", { base_revision: 8 })).ok, true);

  assert.deepEqual(
    await bridge.call("animator_apply", {
      base_revision: 9,
      commands: [
        { type: "set_locked_time_ranges", ranges: [] },
        { type: "set_locked_keys", keys: [] },
        { type: "set_locked_tracks", tracks: [] },
        { type: "set_locked_bones", nodes: [] },
        keyframe("chest", 0.3, 0.1),
        { type: "set_locked_bones", nodes: ["chest"] },
      ],
    }),
    { ok: true, revision: 10 },
  );
  const committed = await snapshot();
  assert.deepEqual(committed.locked_bones, ["chest"]);
  assert.equal(committed.locked_tracks, undefined);
  assert.equal(committed.locked_keys, undefined);
  assert.equal(committed.locked_time_ranges, undefined);
  assert.equal((await bridge.call("animator_undo", { base_revision: 10 })).ok, true);
  assert.deepEqual(await snapshot(), beforeBatch);
  pass("a failed mixed batch wrote nothing and unlock, edit and re-lock committed as one undo step");

  const state = await page.evaluate(async () => {
    const mod = await import("/tests/bridge.browser.ts");
    return mod.getState();
  });
  assert.equal(state.revision, 11);
  assert.deepEqual(pageErrors, []);
  pass("the browser session ended at revision 11 with no page errors");
} finally {
  if (browser) await browser.close().catch(() => {});
  if (bridge) await bridge.stop().catch(() => {});
  if (vite) await vite.close().catch(() => {});
}
console.log(`authoring lock bridge: ${results.length} checks passed`);
