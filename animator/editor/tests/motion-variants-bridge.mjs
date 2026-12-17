// Real Chromium acceptance for deterministic motion-variant preview and the
// interval bake over the loopback MCP bridge.
//
//   NODE_PATH=<playwright-core node_modules> CHROMIUM_PATH=<chromium> \
//     node animator/editor/tests/motion-variants-bridge.mjs
//
// `standalone-motion-variants.mjs` covers the same envelopes without a browser.
// This test starts the real MCP server bridge, serves the editor through Vite
// and loads `tests/bridge.browser.ts` in Chromium, so `animator_variants` and
// `animator_apply` run against the browser WASM session. It verifies that a
// preview changes nothing, that the baked samples equal the preview locals at
// every frame, that authored keys outside the interval survive, and that one
// undo restores the pre-bake document.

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
const TIMES = [0.5, 0.75, 1, 1.25, 1.5];
const NODES = ["hip", "root", "foot"];

const document = () => ({
  schema_version: 1,
  name: "motion_variants_bridge",
  units: { pixels_per_unit: 1 },
  skeleton: {
    nodes: [
      {
        id: "root",
        name: "Root",
        parent: null,
        rest: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
        local: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
      },
      {
        id: "hip",
        name: "Hip",
        parent: "root",
        rest: { translation: { x: 1, y: 2 }, rotation_rad: 0.2, scale: { x: 1, y: 1 } },
        local: { translation: { x: 1, y: 2 }, rotation_rad: 0.2, scale: { x: 1, y: 1 } },
      },
      {
        id: "foot",
        name: "Foot",
        parent: "hip",
        rest: { translation: { x: 0, y: -1 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
        local: { translation: { x: 0, y: -1 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
      },
    ],
  },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  default_skin: "default",
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
  clips: [
    {
      id: "wave",
      name: "Wave",
      duration_s: 2,
      looping: false,
      transform_tracks: [
        {
          node: "root",
          rotation: [
            { time_s: 0, value: 0, interpolation: { mode: "stepped" } },
            { time_s: 2, value: 0, interpolation: { mode: "stepped" } },
          ],
        },
        {
          node: "hip",
          translation: [
            { time_s: 0, value: { x: 1, y: 2 }, interpolation: { mode: "stepped" } },
            { time_s: 2, value: { x: 1.5, y: 2 }, interpolation: { mode: "linear" } },
          ],
          rotation: [
            { time_s: 0, value: 0.2, interpolation: { mode: "stepped" } },
            { time_s: 2, value: 0.6, interpolation: { mode: "linear" } },
          ],
        },
      ],
    },
  ],
});
const request = () => ({
  clip: "wave",
  skin: "default",
  seed: 5,
  count: 2,
  key_interval_s: 0.5,
  channels: [
    {
      node: "hip",
      translation_units: { x: 0.15, y: 0 },
      rotation_rad: 0.1,
    },
  ],
  support: { node: "hip" },
  sample_count: 21,
});

const bake = (extra = {}) => ({
  type: "bake_motion_variant",
  request: request(),
  variant: 0,
  start_s: 0.5,
  end_s: 1.5,
  fps: 20,
  ...extra,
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
          const match = /bridge listening on ws:\/\/127\.0\.0\.1:(\d+)\/mcp/.exec(
            stderr,
          );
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

const close = (actual, expected, tolerance, label) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected} +/- ${tolerance}, got ${actual}`,
  );

const localOf = (sample, nodeId) => {
  const node = sample.nodes.find((entry) => entry.id === nodeId);
  assert.ok(node, `sample has node ${nodeId}`);
  return node.local;
};

const assertLocal = (actual, expected, label) => {
  for (const field of ["translation", "scale"]) {
    close(actual[field].x, expected[field].x, 1e-9, `${label} ${field}.x`);
    close(actual[field].y, expected[field].y, 1e-9, `${label} ${field}.y`);
  }
  close(actual.rotation_rad, expected.rotation_rad, 1e-9, `${label} rotation_rad`);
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
  await page.route("**/motion-variants-bridge-test.html", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
  );
  await page.goto(`${origin}/motion-variants-bridge-test.html`);
  const started = await page.evaluate(
    async ({ text, port, secret }) => {
      const mod = await import("/tests/bridge.browser.ts");
      return mod.start(text, port, secret);
    },
    { text: JSON.stringify(document()), port: bridgePort, secret },
  );
  assert.equal(started.status?.state, "connected");
  assert.equal(started.revision, 0);
  pass("Chromium loaded the test rig and connected over the loopback bridge");

  await bridge.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "motion-variants-bridge-browser-test", version: "0.1.0" },
  });
  bridge.notified("notifications/initialized");

  const before = await bridge.call("animator_inspect", { mode: "snapshot" });
  assert.equal(before.revision, 0);
  const preview = await bridge.call("animator_variants", {
    request: request(),
    times_s: TIMES,
    nodes: NODES,
  });
  assert.equal(preview.ok, true);
  assert.equal(preview.revision, 0);
  assert.equal(preview.variants.length, 2);
  for (const variant of preview.variants) {
    assert.equal(variant.duration_s, 2);
    assert.ok(variant.support_drift.max_drift_units <= 1e-9);
  }
  const afterPreview = await bridge.call("animator_inspect", { mode: "snapshot" });
  assert.deepEqual(afterPreview, before);
  pass("animator_variants returned two deterministic variants without touching the document");

  const sourceRoot = before.document.clips[0].transform_tracks.find(
    (track) => track.node === "root",
  );
  const applied = await bridge.call("animator_apply", {
    base_revision: 0,
    command: bake(),
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.revision, 1);
  assert.equal(applied.metrics.length, 1);
  assert.equal(applied.metrics[0].type, "bake_motion_variant");
  assert.equal(applied.metrics[0].frames, 21);
  pass("animator_apply baked the selected interval into one revision");

  const baked = await bridge.call("animator_inspect", { mode: "snapshot" });
  const bakedRoot = baked.document.clips[0].transform_tracks.find(
    (track) => track.node === "root",
  );
  const outside = (track, channel) =>
    track[channel].filter((key) => key.time_s < 0.5 || key.time_s > 1.5);
  assert.deepEqual(outside(bakedRoot, "rotation"), outside(sourceRoot, "rotation"));
  assert.deepEqual(outside(bakedRoot, "translation"), outside(sourceRoot, "translation"));

  for (const time_s of TIMES) {
    const sampled = await bridge.call("animator_sample", {
      clip: "wave",
      skin: "default",
      time_s,
      nodes: NODES,
    });
    assert.equal(sampled.ok, true);
    const expected = preview.variants[0].samples.find((sample) => sample.time_s === time_s);
    for (const node of expected.nodes) {
      assertLocal(localOf(sampled.sample, node.id), node.local, `${time_s}s ${node.id}`);
    }
  }
  pass("baked browser samples matched the preview locals at every frame");

  const undone = await bridge.call("animator_undo", { base_revision: 1 });
  assert.deepEqual(undone, { ok: true, revision: 2 });
  const restored = await bridge.call("animator_inspect", { mode: "snapshot" });
  assert.equal(restored.revision, 2);
  assert.deepEqual(restored.document, before.document);
  pass("one undo restored the authored clip, including the keys outside the interval");

  const state = await page.evaluate(async () => {
    const mod = await import("/tests/bridge.browser.ts");
    return mod.getState();
  });
  assert.equal(state.revision, 2);
  assert.deepEqual(pageErrors, []);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (bridge) await bridge.stop().catch(() => {});
  if (vite) await vite.close().catch(() => {});
}
console.log(`motion variants bridge: ${results.length} checks passed`);
