// Real Chromium acceptance for persistent contact-drift correction over the
// loopback MCP bridge.
//
//   NODE_PATH=<playwright-core node_modules> CHROMIUM_PATH=<chromium> \
//     node animator/editor/tests/contact-drift-bridge.mjs
//
// `standalone-contact-drift.mjs` covers the same rules without a browser. This
// test starts the actual MCP server bridge, serves the editor through Vite and
// loads `tests/bridge.browser.ts` in Chromium, so `animator_apply` writes the
// correction into the browser WASM session. It verifies a named contact point
// with a local offset, the measured before/after drift, preserved motion outside
// the corrected interval, a repeated correction that keeps the committed keys
// strictly increasing, a later valid keyframe edit, and one undo per edit that
// restores the pre-correction document.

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
const CLIP = "plant";
const POINT = "heel.plant";
const LOCAL = { x: 1.5, y: -0.25 };

const node = (id, parent, length) => ({
  id,
  name: id,
  parent,
  rest: {
    translation: { x: 0, y: 0 },
    rotation_rad: 0,
    scale: { x: 1, y: 1 },
  },
  local: {
    translation: { x: 0, y: 0 },
    rotation_rad: 0,
    scale: { x: 1, y: 1 },
  },
  length,
});

const document = () => ({
  schema_version: 1,
  name: "contact_drift_bridge",
  units: { pixels_per_unit: 1 },
  skeleton: { nodes: [node("root", null, null), node("foot", "root", 1)] },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  default_skin: "default",
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
  contact_points: [
    { id: POINT, name: "Heel", node: "foot", kind: "support", local: LOCAL },
  ],
  clips: [
    {
      id: CLIP,
      name: "Plant",
      duration_s: 1,
      looping: false,
      transform_tracks: [
        {
          node: "root",
          translation: [
            { time_s: 0, value: { x: 0, y: 0 } },
            { time_s: 0.5, value: { x: 2, y: 0 } },
            { time_s: 1, value: { x: 4, y: 0 } },
          ],
        },
        {
          node: "foot",
          rotation: [
            { time_s: 0, value: 0 },
            { time_s: 1, value: 0.5 },
          ],
        },
      ],
    },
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
    assert.equal(
      response.result?.isError,
      false,
      `${name} returned an error: ${response.result?.content?.[0]?.text}`,
    );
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

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const close = (actual, expected, tolerance, label) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected} +/- ${tolerance}, got ${actual}`,
  );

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
  await page.route("**/contact-drift-bridge-test.html", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
  );
  await page.goto(`${origin}/contact-drift-bridge-test.html`);
  const started = await page.evaluate(
    async ({ text, port, secret }) => {
      const mod = await import("/tests/bridge.browser.ts");
      return mod.start(text, port, secret);
    },
    { text: JSON.stringify(document()), port: bridgePort, secret },
  );
  assert.equal(started.status?.state, "connected");
  assert.equal(started.revision, 0);
  assert.equal(started.url, `ws://127.0.0.1:${bridgePort}/mcp`);
  pass("Chromium loaded the contact document and connected over the loopback bridge");

  await bridge.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "contact-drift-bridge-browser-test", version: "0.1.0" },
  });
  bridge.notified("notifications/initialized");

  const pointAt = async (time_s) => {
    const inspected = await bridge.call("animator_inspect", {
      mode: "contact_points",
      clip: CLIP,
      time_s,
    });
    assert.equal(inspected.ok, true);
    const point = inspected.points.find((entry) => entry.id === POINT);
    assert.ok(point, `contact point ${POINT} missing at ${time_s}`);
    assert.deepEqual(point.local, LOCAL);
    assert.equal(point.kind, "support");
    return point.world;
  };

  const before = await bridge.call("animator_inspect", { mode: "snapshot" });
  assert.equal(before.revision, 0);
  const beforeStart = await pointAt(0.2);
  const beforeEnd = await pointAt(0.8);
  const outsideBefore = await pointAt(0.05);
  const outsideAfter = await pointAt(0.95);
  const beforeDrift = distance(beforeStart, beforeEnd);
  assert.ok(beforeDrift > 2, `the uncorrected point must drift, got ${beforeDrift}`);
  pass(`named local offset point drifted ${beforeDrift.toFixed(3)} units over 0.2-0.8 s`);

  const applied = await bridge.call("animator_apply", {
    base_revision: 0,
    command: {
      type: "correct_contact_drift",
      clip: CLIP,
      skin: "default",
      point: POINT,
      start_s: 0.2,
      end_s: 0.8,
    },
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.revision, 1);
  assert.equal(applied.metrics.length, 1);
  const metric = applied.metrics[0];
  assert.equal(metric.type, "correct_contact_drift");
  assert.equal(metric.point, POINT);
  assert.equal(metric.node, "foot");
  close(metric.before_drift_units, beforeDrift, 1e-9, "reported before drift");
  assert.ok(metric.keys_written > 2);
  assert.ok(metric.after_drift_units < 1e-6, `after drift ${metric.after_drift_units}`);
  pass("animator_apply reported endpoint drift and wrote persistent translation keys");

  const after = await bridge.call("animator_inspect", { mode: "snapshot" });
  assert.equal(after.revision, 1);
  const footTrack = after.document.clips[0].transform_tracks.find(
    (track) => track.node === "foot",
  );
  assert.ok(footTrack.translation.length > 2, "correction must persist keys");
  const point = after.document.contact_points.find((entry) => entry.id === POINT);
  assert.deepEqual(point.local, LOCAL);
  assert.equal(point.kind, "support");
  assert.deepEqual(
    after.document.clips[0].transform_tracks.find((track) => track.node === "root")
      .translation,
    before.document.clips[0].transform_tracks.find((track) => track.node === "root")
      .translation,
  );

  for (const time_s of [0.2, 0.5, 0.8]) {
    const world = await pointAt(time_s);
    close(world.x, beforeStart.x, 1e-6, `held x at ${time_s}`);
    close(world.y, beforeStart.y, 1e-6, `held y at ${time_s}`);
  }
  const outsideStartAfter = await pointAt(0.05);
  const outsideEndAfter = await pointAt(0.95);
  close(outsideStartAfter.x, outsideBefore.x, 1e-9, "outside before x");
  close(outsideStartAfter.y, outsideBefore.y, 1e-9, "outside before y");
  close(outsideEndAfter.x, outsideAfter.x, 1e-9, "outside after x");
  close(outsideEndAfter.y, outsideAfter.y, 1e-9, "outside after y");
  pass("the named point stayed planted while motion outside the interval was preserved");

  const repeated = await bridge.call("animator_apply", {
    base_revision: 1,
    command: {
      type: "correct_contact_drift",
      clip: CLIP,
      skin: "default",
      point: POINT,
      start_s: 0.2,
      end_s: 0.8,
    },
  });
  assert.equal(repeated.ok, true);
  assert.equal(repeated.revision, 2);
  assert.equal(repeated.metrics.length, 1);
  assert.ok(repeated.metrics[0].keys_written > 0);
  const repeatedSnapshot = await bridge.call("animator_inspect", { mode: "snapshot" });
  assert.equal(repeatedSnapshot.revision, 2);
  const footTimes = repeatedSnapshot.document.clips[0].transform_tracks
    .find((track) => track.node === "foot")
    .translation.map((key) => key.time_s);
  for (let index = 1; index < footTimes.length; index += 1) {
    assert.ok(
      footTimes[index] > footTimes[index - 1],
      `key times must stay strictly increasing: ${footTimes[index]} after ${footTimes[index - 1]}`,
    );
  }
  pass("a repeated correction kept the committed foot track strictly increasing");

  const edited = await bridge.call("animator_apply", {
    base_revision: 2,
    command: {
      type: "set_keyframe",
      clip: CLIP,
      node: "foot",
      channel: "translation",
      time_s: 0.95,
      value: { x: 0.1, y: 0.2 },
      interpolation: { mode: "linear" },
    },
  });
  assert.deepEqual(edited, { ok: true, revision: 3 });
  const editedSnapshot = await bridge.call("animator_inspect", { mode: "snapshot" });
  assert.equal(editedSnapshot.revision, 3);
  const editedFootTrack = editedSnapshot.document.clips[0].transform_tracks.find(
    (track) => track.node === "foot",
  );
  assert.ok(
    editedFootTrack.translation.some(
      (key) => key.time_s === 0.95 && key.value.x === 0.1 && key.value.y === 0.2,
    ),
    "the later valid edit must persist",
  );
  const editedTimes = editedFootTrack.translation.map((key) => key.time_s);
  for (let index = 1; index < editedTimes.length; index += 1) {
    assert.ok(
      editedTimes[index] > editedTimes[index - 1],
      `edited key times must stay strictly increasing: ${editedTimes[index]} after ${editedTimes[index - 1]}`,
    );
  }
  for (const time_s of [0.2, 0.5, 0.8]) {
    const world = await pointAt(time_s);
    close(world.x, beforeStart.x, 1e-6, `repeated held x at ${time_s}`);
    close(world.y, beforeStart.y, 1e-6, `repeated held y at ${time_s}`);
  }
  pass("a valid keyframe edit committed after the repeated correction");

  const undoEdit = await bridge.call("animator_undo", { base_revision: 3 });
  assert.deepEqual(undoEdit, { ok: true, revision: 4 });
  const undoSecond = await bridge.call("animator_undo", { base_revision: 4 });
  assert.deepEqual(undoSecond, { ok: true, revision: 5 });
  const undoFirst = await bridge.call("animator_undo", { base_revision: 5 });
  assert.deepEqual(undoFirst, { ok: true, revision: 6 });
  const restored = await bridge.call("animator_inspect", { mode: "snapshot" });
  assert.equal(restored.revision, 6);
  assert.deepEqual(restored.document, before.document);
  const state = await page.evaluate(async () => {
    const mod = await import("/tests/bridge.browser.ts");
    return mod.getState();
  });
  assert.equal(state.revision, 6);
  assert.deepEqual(pageErrors, []);
  pass("three undos restored the browser session document at revision 6");
} finally {
  if (browser) await browser.close().catch(() => {});
  if (bridge) await bridge.stop().catch(() => {});
  if (vite) await vite.close().catch(() => {});
}
console.log(`contact drift bridge: ${results.length} checks passed`);
