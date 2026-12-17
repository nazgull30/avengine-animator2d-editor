// Real Chromium acceptance for effective constraint order over the loopback
// MCP bridge.
//
//   NODE_PATH=<playwright-core node_modules> CHROMIUM_PATH=<chromium> \
//     node animator/editor/tests/inspect-order-bridge.mjs
//
// `standalone-constraint-order.mjs` covers the same document rules without a
// browser. This test instead starts the actual MCP server bridge, serves the
// editor through Vite and loads `tests/bridge.browser.ts` in Chromium, so
// `animator_inspect { mode: "order" }` answers over the real WebSocket bridge
// and the generated WASM package. The launch keeps browser security enabled and
// scopes the only test exception to this run's exact loopback origins.

import assert from "node:assert/strict";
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
const CHAIN = ["root", "mid", "tip"];
const CLIP = "hold";
const DURATION = 2;

const node = (id, parent) => ({
  id,
  name: id,
  parent,
  rest: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  local: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  length: 1,
});

/// Map `root.rotation` (0..1) onto `mid.rotation` (0..2).
const rootToMid = () => ({
  kind: "parameter_driver",
  driver: "root",
  driver_channel: "rotation",
  driver_from: 0,
  driver_to: 1,
  target: "mid",
  target_channel: "rotation",
  target_from: 0,
  target_to: 2,
});

/// Second hop: map `mid.rotation` (0..2) onto `tip.rotation` (0..-2).
const midToTip = () => ({
  kind: "parameter_driver",
  driver: "mid",
  driver_channel: "rotation",
  driver_from: 0,
  driver_to: 2,
  target: "tip",
  target_channel: "rotation",
  target_from: 0,
  target_to: -2,
});

/// Copy `mid`'s rotation onto `root` with a caller-chosen world offset, so the
/// stack writes a node the driver chain does not read from.
const transform = (rotation_rad) => ({
  kind: "transform",
  node: "root",
  target: "mid",
  translation: false,
  rotation: true,
  scale: false,
  offset: {
    translation: { x: 0, y: 0 },
    rotation_rad,
    scale: { x: 1, y: 1 },
  },
});

/// A stored constraint wraps the tagged kind, matching the document wire shape.
const constraint = (id, kind) => ({ id, name: id, enabled: true, blend: 1, kind });

/// A schema v3 rig whose clip keys `root.rotation` from 0 to 1 rad. The stored
/// constraint array puts the second driver hop before its writer and keeps two
/// stack entries after both drivers, so array order and evaluation order differ.
const orderDocument = () => ({
  schema_version: 3,
  name: "constraint_order_bridge",
  units: { pixels_per_unit: 1 },
  default_skin: "default",
  skeleton: { nodes: [node("root", null), node("mid", "root"), node("tip", "mid")] },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  clips: [
    {
      id: CLIP,
      name: "Hold",
      duration_s: DURATION,
      looping: false,
      mask: null,
      transform_tracks: [
        {
          node: "root",
          translation: [],
          rotation: [
            { time_s: 0, value: 0, interpolation: { mode: "linear" } },
            { time_s: DURATION, value: 1, interpolation: { mode: "linear" } },
          ],
          scale: [],
        },
      ],
      attachment_tracks: [],
      draw_order_tracks: [],
      influence_tracks: [],
    },
  ],
  layers: [],
  constraints: [
    constraint("midToTip", midToTip()),
    constraint("rootToMid", rootToMid()),
    constraint("pin_a", transform(0.5)),
    constraint("pin_b", transform(-0.25)),
  ],
});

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
  const call = async (name, args) => {
    const response = await request("tools/call", { name, arguments: args });
    assert.equal(response.result?.isError, false, `${name} returned an error`);
    return JSON.parse(response.result.content[0].text);
  };
  return {
    request,
    notified,
    call,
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

const initialOrder = {
  driver_prepass: [
    { id: "rootToMid", document_index: 1, driver_depth: 0 },
    { id: "midToTip", document_index: 0, driver_depth: 1 },
  ],
  constraint_stack: [
    { id: "pin_a", document_index: 2 },
    { id: "pin_b", document_index: 3 },
  ],
};

const reorderedOrder = {
  driver_prepass: initialOrder.driver_prepass,
  constraint_stack: [
    { id: "pin_b", document_index: 2 },
    { id: "pin_a", document_index: 3 },
  ],
};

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
  const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  bridge = spawnBridge({ port: bridgePort, origin, secret });
  assert.equal(await bridge.waitReady(), bridgePort);
  pass(`bridge bound to isolated loopback port ${bridgePort}`);

  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: [
      "--enable-unsafe-swiftshader",
      // Scope the only test exception to this run's Vite origin and its two
      // loopback ports. Browser security stays on for every other origin, and
      // no global security flag is used.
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
  await page.route("**/inspect-order-bridge-test.html", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
  );
  await page.goto(`${origin}/inspect-order-bridge-test.html`);
  const started = await page.evaluate(
    async ({ text, port, secret }) => {
      const mod = await import("/tests/bridge.browser.ts");
      return mod.start(text, port, secret);
    },
    { text: JSON.stringify(orderDocument()), port: bridgePort, secret },
  );
  assert.equal(started.status?.state, "connected");
  assert.equal(started.revision, 0);
  pass("Chromium loaded the ordered document and connected over ws loopback");

  await bridge.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "inspect-order-bridge-browser-test", version: "0.1.0" },
  });
  bridge.notified("notifications/initialized");

  const first = await bridge.call("animator_inspect", { mode: "order" });
  assert.deepEqual(first, { ok: true, revision: 0, order: initialOrder });
  const again = await bridge.call("animator_inspect", { mode: "order" });
  assert.deepEqual(again, first);
  const snapshot = await bridge.call("animator_inspect", { mode: "snapshot" });
  assert.equal(snapshot.revision, 0);
  assert.deepEqual(
    snapshot.document.constraints.map((entry) => entry.id),
    ["midToTip", "rootToMid", "pin_a", "pin_b"],
  );
  pass("multi-hop driver pre-pass and stack order reported at unchanged revision");

  const moved = await bridge.call("animator_apply", {
    base_revision: 0,
    command: { type: "move_constraint", id: "pin_b", direction: -1 },
  });
  assert.deepEqual(moved, { ok: true, revision: 1 });
  const reordered = await bridge.call("animator_inspect", { mode: "order" });
  assert.deepEqual(reordered, { ok: true, revision: 1, order: reorderedOrder });
  const stable = await bridge.call("animator_inspect", { mode: "order" });
  assert.deepEqual(stable, reordered);
  assert.equal(
    (await bridge.call("animator_inspect", { mode: "snapshot" })).revision,
    1,
  );
  pass("move_constraint reordered the stack and inspection kept revision 1");

  const sampled = await bridge.call("animator_sample", {
    clip: CLIP,
    skin: "default",
    time_s: 1,
    nodes: ["tip"],
  });
  assert.equal(sampled.revision, 1);
  const tip = sampled.sample.nodes.find((entry) => entry.id === "tip");
  assert.ok(
    Math.abs(tip.local.rotation_rad - -1) < 1e-12,
    `second driver hop should read -1 rad, got ${tip.local.rotation_rad}`,
  );
  pass("the sampled pose follows the reported multi-hop driver order");
  assert.deepEqual(pageErrors, []);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (bridge) await bridge.stop().catch(() => {});
  if (vite) await vite.close().catch(() => {});
}
console.log(`inspect order bridge: ${results.length} checks passed`);
