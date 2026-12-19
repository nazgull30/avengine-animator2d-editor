// Real Chromium acceptance for the aggregated motion-quality report over the
// loopback MCP bridge.
//
//   NODE_PATH=<playwright node_modules> CHROMIUM_PATH=<chromium> \
//     node animator/editor/tests/motion-report-bridge.mjs
//
// `standalone-motion-report.mjs` covers the same read without a browser. This
// test starts the actual MCP bridge, serves the editor through Vite and loads
// `tests/bridge.browser.ts` in Chromium, so `animator_analyze { mode: "report" }`
// answers from the browser WASM session over the real WebSocket bridge. It loads
// the committed flawed fixture, compares the bridged report with the same
// request answered by the standalone surface, prints both byte counts, and
// checks that missing evidence is named instead of reported clean.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createServer } from "vite";
import { spawnServer } from "./mcp-process.mjs";
import { createStandalone } from "../../mcp/standalone.mjs";

const { chromium } = createRequire(import.meta.url)("playwright-core");

const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(editorRoot, "../..");
const pkgDir = resolve(editorRoot, "../crates/wasm/pkg");
const FLAWED_RON = await readFile(
  join(repoRoot, "reference/motion-quality/flawed/animator.ron"),
  "utf8",
);

const EMPTY_JSON = JSON.stringify({
  schema_version: 1,
  name: "motion_report_bridge",
  units: { pixels_per_unit: 1 },
  skeleton: {
    nodes: [
      {
        id: "root",
        name: "Root",
        parent: null,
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
        length: null,
      },
    ],
  },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  default_skin: "default",
  clips: [],
});

const REPORT_ARGS = {
  clip: "limb_collapse",
  pose: null,
  skin: "bench",
  sample_count: 65,
  thresholds: {
    joint_break_units: 1,
    speed_units_per_s: 300,
    ground_y_units: 0,
    ground_nodes: ["tip"],
  },
  mode: "report",
  report: { frame_rate: 24, arc_corner_ratio: 1 },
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
  const callText = async (name, args) => {
    const response = await request("tools/call", { name, arguments: args });
    assert.equal(response.result?.isError, false, `${name} returned an error`);
    return response.result.content[0].text;
  };
  return {
    request,
    notified,
    callText,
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

const bytes = (text) => Buffer.byteLength(text, "utf8");
const results = [];
const pass = (message) => {
  results.push(message);
  console.log(`PASS ${message}`);
};

let vite;
let bridge;
let browser;
let standalone;
try {
  for (const file of ["avengine_animator_wasm.js", "avengine_animator_wasm_bg.wasm"]) {
    await readFile(join(pkgDir, file));
  }
  assert.ok(process.env.CHROMIUM_PATH, "Set CHROMIUM_PATH to a Chromium executable");

  standalone = await createStandalone();
  const openedStandalone = JSON.parse(
    (await standalone.call("animator_open", { content: FLAWED_RON })).content[0].text,
  );
  assert.equal(openedStandalone.ok, true);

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
  await page.route("**/motion-report-bridge-test.html", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
  );
  await page.goto(`${origin}/motion-report-bridge-test.html`);
  const started = await page.evaluate(
    async ({ text, port, secret }) => {
      const mod = await import("/tests/bridge.browser.ts");
      return mod.start(text, port, secret);
    },
    { text: EMPTY_JSON, port: bridgePort, secret },
  );
  assert.equal(started.status?.state, "connected");
  pass("Chromium connected to the loopback bridge");

  await bridge.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "motion-report-bridge-test", version: "0.1" },
  });
  bridge.notified("notifications/initialized");

  const openedBridge = JSON.parse(
    await bridge.callText("animator_open", { content: FLAWED_RON }),
  );
  assert.equal(openedBridge.ok, true, JSON.stringify(openedBridge));
  assert.equal(openedBridge.revision, 0);
  pass("the flawed fixture loaded through the bridge at revision 0");

  const bridgeText = await bridge.callText("animator_analyze", REPORT_ARGS);
  const standaloneText = (
    await standalone.call("animator_analyze", REPORT_ARGS)
  ).content[0].text;
  const bridged = JSON.parse(bridgeText);
  const local = JSON.parse(standaloneText);
  assert.equal(bridged.ok, true);
  assert.deepEqual(bridged, local);
  assert.ok(
    bytes(bridgeText) < 8192,
    `bridged report reply is ${bytes(bridgeText)} bytes`,
  );
  pass(
    `browser and standalone report replies agree (${bytes(bridgeText)} B bridged, ${bytes(standaloneText)} B standalone)`,
  );

  const report = bridged.report;
  const stateOf = (check) =>
    report.checks.find((row) => row.check === check).availability.state;
  assert.equal(stateOf("ground_penetration"), "measured");
  assert.equal(stateOf("smoothness"), "measured");
  const ground = report.findings.find(
    (finding) => finding.kind === "ground_penetration",
  );
  assert.equal(ground.node, "tip");
  assert.equal(ground.frame, Math.round(ground.time_s * 24));
  assert.ok(report.affected_frames.includes(ground.frame));
  pass("measured findings keep node, frame and units over the bridge");

  const absent = JSON.parse(
    await bridge.callText("animator_analyze", {
      clip: "limb_collapse",
      pose: null,
      skin: "bench",
      sample_count: 65,
      mode: "report",
      report: { collisions: true, balance: true },
    }),
  );
  assert.equal(absent.ok, true);
  const absentState = (check) =>
    absent.report.checks.find((row) => row.check === check).availability;
  assert.equal(absentState("collisions").state, "unavailable");
  assert.equal(absentState("balance").state, "unavailable");
  assert.equal(absentState("ground_penetration").state, "not_configured");
  assert.ok(absentState("collisions").reason.length > 0);
  pass("a missing floor, mesh and support source are named, not reported clean");

  const refused = await bridge.request("tools/call", {
    name: "animator_analyze",
    arguments: { ...REPORT_ARGS, target: "mesh" },
  });
  assert.equal(refused.result.isError, true);
  assert.equal(
    JSON.parse(refused.result.content[0].text).error.code,
    "invalid_argument",
  );

  const unknown = await bridge.request("tools/call", {
    name: "animator_analyze",
    arguments: { ...REPORT_ARGS, report: { invented: true } },
  });
  assert.equal(unknown.result.isError, true);
  assert.equal(JSON.parse(unknown.result.content[0].text).error.code, "parse_error");
  pass("a mesh target and an unknown report member are refused");

  const snapshot = JSON.parse(
    await bridge.callText("animator_inspect", { mode: "snapshot" }),
  );
  assert.equal(snapshot.revision, 0);
  pass("the report reads left the revision and document unchanged");
  assert.deepEqual(pageErrors, []);
} finally {
  if (standalone) await standalone.close().catch(() => {});
  if (browser) await browser.close().catch(() => {});
  if (bridge) await bridge.stop().catch(() => {});
  if (vite) await vite.close().catch(() => {});
}
console.log(`motion report bridge: ${results.length} checks passed`);
