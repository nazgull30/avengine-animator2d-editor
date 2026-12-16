// Real Chromium acceptance for mesh commands through the loopback MCP bridge.
//
//   NODE_PATH=<playwright-core node_modules> CHROMIUM_PATH=<chromium> \
//     node animator/editor/tests/mesh-bridge.mjs
//
// Unlike `targets-select-mesh.test.mjs`, which forwards a simulated peer, this
// starts the actual MCP server bridge, serves the editor through Vite, and
// loads `tests/bridge.browser.ts` in Chromium. The browser session owns the
// document, so `animator_apply` mesh deformation commands and the read-only
// mesh inspection round-trip through the real WebSocket bridge and the
// generated WASM package.
//
// The launch keeps browser security enabled and scopes the only test
// exception to this run's exact loopback Vite origin. Nothing here changes
// production permissions; the bridge itself still accepts one configured
// loopback origin and one secret.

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
const orbitText = await readFile(join(editorRoot, "demo/orbit.json"), "utf8");
const pkgDir = resolve(editorRoot, "../crates/wasm/pkg");
const SLOT = "slot.thigh.L";
const ATTACHMENT = "orbit.thigh.L";
const CLIP = "wave";

const meshDocument = () => {
  const document = JSON.parse(orbitText);
  document.schema_version = 2;
  const slot = document.skins[0].slots.find((candidate) => candidate.slot === SLOT);
  slot.attachments = [
    {
      id: ATTACHMENT,
      name: "Thigh Mesh",
      pivot: { offset: { x: 0, y: -19 }, rotation_rad: 0 },
      kind: {
        kind: "mesh",
        asset: "hero_body",
        vertices: [
          { x: -1, y: -1 },
          { x: 1, y: -1 },
          { x: 1, y: 1 },
          { x: -1, y: 1 },
        ],
        uvs: [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 1, y: 1 },
          { x: 0, y: 1 },
        ],
        triangles: [
          [0, 1, 2],
          [0, 2, 3],
        ],
        bone_influences: [
          { bone: "thigh.L", weights: [1, 1, 0.5, 0.5] },
          { bone: "shin.L", weights: [0, 0, 0.5, 0.5] },
        ],
      },
    },
  ];
  return JSON.stringify(document);
};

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
    child,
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
  await page.route("**/mesh-bridge-test.html", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
  );
  await page.goto(`${origin}/mesh-bridge-test.html`);
  const started = await page.evaluate(
    async ({ text, port, secret }) => {
      const mod = await import("/tests/bridge.browser.ts");
      return mod.start(text, port, secret);
    },
    { text: meshDocument(), port: bridgePort, secret },
  );
  assert.equal(started.status?.state, "connected");
  assert.equal(started.revision, 0);
  pass("Chromium loaded the mesh document and connected over ws loopback");

  await bridge.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mesh-bridge-browser-test", version: "0.1.0" },
  });
  bridge.notified("notifications/initialized");

  const applied = await bridge.call("animator_apply", {
    base_revision: 0,
    command: {
      type: "set_mesh_deform_key",
      clip: CLIP,
      attachment: ATTACHMENT,
      time_s: 0.0,
      offsets: [{ vertex: 1, offset: { x: 0.5, y: 1.0 } }],
      interpolation: { mode: "stepped" },
    },
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.revision, 1);

  const snapshot = await bridge.call("animator_inspect", { mode: "snapshot" });
  const clip = snapshot.document.clips.find((candidate) => candidate.id === CLIP);
  const track = clip.mesh_deform_tracks.find(
    (candidate) => candidate.attachment === ATTACHMENT,
  );
  assert.equal(track.keys.length, 1);
  assert.deepEqual(track.keys[0].offsets, [
    { vertex: 1, offset: { x: 0.5, y: 1.0 } },
  ]);
  pass("set_mesh_deform_key round-tripped through Chromium and the real bridge");

  const moved = await bridge.call("animator_apply", {
    base_revision: 1,
    command: {
      type: "move_mesh_deform_key",
      clip: CLIP,
      attachment: ATTACHMENT,
      from_time_s: 0.0,
      to_time_s: 0.5,
    },
  });
  assert.equal(moved.revision, 2);
  const afterMove = await bridge.call("animator_inspect", { mode: "snapshot" });
  assert.equal(
    afterMove.document.clips
      .find((candidate) => candidate.id === CLIP)
      .mesh_deform_tracks.find((candidate) => candidate.attachment === ATTACHMENT)
      .keys[0].time_s,
    0.5,
  );

  const removed = await bridge.call("animator_apply", {
    base_revision: 2,
    command: {
      type: "remove_mesh_deform_key",
      clip: CLIP,
      attachment: ATTACHMENT,
      time_s: 0.5,
    },
  });
  assert.equal(removed.revision, 3);
  const afterRemove = await bridge.call("animator_inspect", { mode: "snapshot" });
  assert.equal(
    afterRemove.document.clips
      .find((candidate) => candidate.id === CLIP)
      .mesh_deform_tracks?.length ?? 0,
    0,
  );
  pass("move and remove mesh keys reached Chromium with expected revisions");
  assert.deepEqual(pageErrors, []);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (bridge) await bridge.stop().catch(() => {});
  if (vite) await vite.close().catch(() => {});
}
console.log(`mesh bridge: ${results.length} checks passed`);
