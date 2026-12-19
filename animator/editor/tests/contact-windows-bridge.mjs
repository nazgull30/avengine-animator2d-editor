// Real Chromium acceptance for bounded temporal contact windows over the
// loopback MCP bridge.
//
//   NODE_PATH=<playwright node_modules> CHROMIUM_PATH=<chromium> \
//     node animator/editor/tests/contact-windows-bridge.mjs
//
// `standalone-contact-windows.mjs` covers the same read without a browser. This
// test starts the actual MCP bridge, serves the editor through Vite and loads
// `tests/bridge.browser.ts` in Chromium, so `animator_inspect { mode:
// "contact_windows" }` answers over the real WebSocket bridge and the generated
// WASM package. Authored `foot_lock` metadata stays explicit, a planted contact
// point becomes one inferred window, and a continuously moving point stays
// unsupported instead of producing a guessed interval.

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
const CLIP = "step";

const node = (id, parent) => ({
  id,
  name: id,
  parent,
  rest: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  local: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  length: 1,
});

const key = (time_s, y) => ({
  time_s,
  value: { x: 0, y },
  interpolation: { mode: "linear" },
});

/// A two-second clip where `foot` is planted for the first half second and then
/// lifts, while `wrist` moves continuously for the whole clip.
const contactDocument = () => ({
  schema_version: 2,
  name: "contact_windows_bridge",
  units: { pixels_per_unit: 1 },
  default_skin: "default",
  skeleton: {
    nodes: [
      node("root", null),
      node("foot", "root"),
      node("hand", "root"),
      node("wrist", "hand"),
    ],
  },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  clips: [
    {
      id: CLIP,
      name: "Step",
      duration_s: 2,
      looping: false,
      mask: null,
      transform_tracks: [
        {
          node: "foot",
          translation: [key(0, 0), key(0.5, 0), key(0.75, 0.6), key(1, 1.2), key(2, 2)],
          rotation: [],
          scale: [],
        },
        {
          node: "wrist",
          translation: [key(0, 0), key(2, 2)],
          rotation: [],
          scale: [],
        },
      ],
      attachment_tracks: [],
      draw_order_tracks: [],
      influence_tracks: [],
    },
  ],
  constraints: [
    {
      id: "hand_lock",
      name: "hand_lock",
      enabled: true,
      blend: 1,
      kind: {
        kind: "foot_lock",
        node: "hand",
        anchor: { x: 0, y: 0 },
        windows: [{ start_s: 0.25, end_s: 1 }],
      },
    },
  ],
  contact_points: [
    { id: "toe", node: "foot", kind: "contact", local: { x: 0, y: 0 } },
    { id: "palm", node: "hand", kind: "support", local: { x: 0, y: 0 } },
    { id: "sway", node: "wrist", kind: "contact", local: { x: 0, y: 0 } },
  ],
  annotations: [
    { target: { kind: "node", node: "foot" }, roles: ["contact"], tags: ["hero"] },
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

const expectedWindows = {
  ok: true,
  revision: 0,
  clip: CLIP,
  duration_s: 2,
  sample_count: 9,
  max_slide_units: 0,
  total_windows: 2,
  windows: [
    {
      source: "explicit",
      constraint: "hand_lock",
      node: "hand",
      points: ["palm"],
      enabled: true,
      start_s: 0.25,
      end_s: 1,
    },
    {
      source: "inferred",
      point: "toe",
      node: "foot",
      kind: "contact",
      start_s: 0,
      end_s: 0.5,
      samples: 3,
    },
  ],
  unsupported: [{ point: "sway", node: "wrist", reason: "no_evidence" }],
  total_unsupported: 1,
  truncated: false,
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
  await page.route("**/contact-windows-bridge-test.html", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
  );
  await page.goto(`${origin}/contact-windows-bridge-test.html`);
  const started = await page.evaluate(
    async ({ text, port, secret }) => {
      const mod = await import("/tests/bridge.browser.ts");
      return mod.start(text, port, secret);
    },
    { text: JSON.stringify(contactDocument()), port: bridgePort, secret },
  );
  assert.equal(started.status?.state, "connected");
  assert.equal(started.revision, 0);
  pass("Chromium loaded the planted clip and connected over ws loopback");

  await bridge.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "contact-windows-bridge-browser-test", version: "0.1.0" },
  });
  bridge.notified("notifications/initialized");

  const windows = await bridge.call("animator_inspect", {
    mode: "contact_windows",
    clip: CLIP,
    sample_count: 9,
  });
  assert.deepEqual(windows, expectedWindows);
  assert.deepEqual(
    await bridge.call("animator_inspect", {
      mode: "contact_windows",
      clip: CLIP,
      sample_count: 9,
    }),
    windows,
  );
  pass("explicit and inferred windows plus the unsupported point match the standalone read");

  const snapshot = await bridge.call("animator_inspect", { mode: "snapshot" });
  assert.equal(snapshot.revision, 0);
  assert.deepEqual(snapshot.document.contact_points.map((point) => point.id), [
    "toe",
    "palm",
    "sway",
  ]);
  assert.deepEqual(snapshot.document.annotations, contactDocument().annotations);
  pass("annotations and authored contact points were preserved at revision 0");

  const bounded = await bridge.call("animator_inspect", {
    mode: "contact_windows",
    clip: CLIP,
    sample_count: 9,
    limit: 1,
  });
  assert.equal(bounded.windows.length, 1);
  assert.equal(bounded.total_windows, 2);
  assert.equal(bounded.truncated, true);
  pass("the shared limit bounded the windows and kept complete totals");

  const unknown = await bridge.request("tools/call", {
    name: "animator_inspect",
    arguments: { mode: "contact_windows", clip: "missing" },
  });
  assert.equal(unknown.result.isError, true);
  assert.equal(JSON.parse(unknown.result.content[0].text).error.code, "unknown_id");
  pass("an unknown clip is refused without creating a window");
  assert.deepEqual(pageErrors, []);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (bridge) await bridge.stop().catch(() => {});
  if (vite) await vite.close().catch(() => {});
}
console.log(`contact windows bridge: ${results.length} checks passed`);
