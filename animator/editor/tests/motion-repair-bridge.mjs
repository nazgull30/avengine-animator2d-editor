// Real Chromium acceptance for bounded motion repair over the loopback bridge.
//
//   NODE_PATH=<playwright node_modules> CHROMIUM_PATH=<chromium> \
//     node animator/editor/tests/motion-repair-bridge.mjs
//
// `standalone-motion-repair.mjs` covers the same decisions without a browser.
// This test starts the actual MCP bridge, serves the editor through Vite and
// loads `tests/bridge.browser.ts` in Chromium, so every call answers from the
// browser WASM session over the real WebSocket bridge. It first generates an
// anticipation intent and then repairs the committed flawed fixture one
// candidate step at a time:
//
//   1. the anticipation envelope is identical on both surfaces;
//   2. the accepted contact-drift repair is identical, keeps its measured
//      before/after evidence and reports both report byte counts;
//   3. a harmful correction is rejected and undone on both surfaces;
//   4. a declared exception keeps its stylization out of the counts;
//   5. a locked clip and a stale revision are refused without writing;
//   6. a mid-repair failure restores the checkpoint saved before the edit.
//
// Every bridged reply is compared with the standalone one and its byte size is
// printed, so the browser adds no hidden envelope of its own.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createServer } from "vite";
import { spawnServer } from "./mcp-process.mjs";
import { composeScope } from "../../mcp/scope.mjs";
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
  name: "motion_repair_bridge",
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

const SKIN = "bench";
const CONTACT_WINDOWS = [
  { node: "tip", start_s: 0.3, end_s: 0.9, max_slide_units: 1 },
];
const CONTACT_THRESHOLDS = { joint_break_units: 0.5, speed_units_per_s: 500 };
const LOOP_THRESHOLDS = {
  joint_break_units: 0.5,
  loop_gap_units: 0.5,
  loop_velocity_units_per_s: 10,
};
const DRIFT_STEP = {
  type: "correct_contact_drift",
  clip: "sliding_plant",
  skin: SKIN,
  node: "tip",
  start_s: 0.3,
  end_s: 0.9,
};
const repairArgs = (baseRevision, commands, repair) => ({
  base_revision: baseRevision,
  commands,
  motion_repair: {
    sample_count: 65,
    thresholds: CONTACT_THRESHOLDS,
    contact_windows: CONTACT_WINDOWS,
    report: { frame_rate: 24 },
    ...repair,
  },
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

  standalone = composeScope(await createStandalone(), { mode: "standalone", env: {} });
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
  await page.route("**/motion-repair-bridge-test.html", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
  );
  await page.goto(`${origin}/motion-repair-bridge-test.html`);
  const started = await page.evaluate(
    async ({ text, port, secret: bridgeSecret }) => {
      const mod = await import("/tests/bridge.browser.ts");
      return mod.start(text, port, bridgeSecret);
    },
    { text: EMPTY_JSON, port: bridgePort, secret },
  );
  assert.equal(started.status?.state, "connected");
  pass("Chromium connected to the loopback bridge");

  await bridge.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "motion-repair-bridge-test", version: "0.1" },
  });
  bridge.notified("notifications/initialized");

  const openedBridge = JSON.parse(
    await bridge.callText("animator_open", { content: FLAWED_RON }),
  );
  assert.equal(openedBridge.ok, true, JSON.stringify(openedBridge));
  assert.equal(openedBridge.revision, 0);
  pass("the flawed fixture loaded through the bridge at revision 0");

  const initialSnapshot = JSON.parse(
    await bridge.callText("animator_inspect", { mode: "snapshot" }),
  );

  // The two transports order the inner envelope keys differently and the Rust
  // side prints `1.0` where JSON prints `1`, so a reply is compared as data
  // and each surface's own report byte counts are checked where they matter.
  const stripSizes = (body) => {
    if (body?.repair === undefined) return body;
    const copy = structuredClone(body);
    delete copy.repair.report_bytes;
    for (const clip of copy.repair.clips ?? []) delete clip.report_bytes;
    return copy;
  };

  /** Run one call on both surfaces and require the same reply data. */
  const both = async (toolName, args, options = {}) => {
    const response = await bridge.request("tools/call", {
      name: toolName,
      arguments: args,
    });
    const bridgeText = response.result.content[0].text;
    const expectedError = options.isError === true;
    assert.equal(
      response.result.isError,
      expectedError,
      `${toolName} isError must be ${expectedError} on the bridge: ${bridgeText}`,
    );
    const localResult = await standalone.call(toolName, args);
    const localText = localResult.content[0].text;
    assert.deepEqual(
      stripSizes(JSON.parse(bridgeText)),
      stripSizes(JSON.parse(localText)),
      `${toolName} replies differ between the browser and standalone surfaces`,
    );
    assert.equal(
      localResult.isError,
      expectedError,
      `${toolName} isError must be ${expectedError} on the standalone surface`,
    );
    return {
      body: JSON.parse(bridgeText),
      size: bytes(bridgeText),
      localBody: JSON.parse(localText),
      localSize: bytes(localText),
    };
  };

  // 1. One anticipation intent, generated in the browser session.
  const anticipation = await both("animator_generate", {
    base_revision: 0,
    kind: "anticipation",
    request: {
      clip: "anticipation",
      node: "arm",
      duration_s: 0.8,
      translation_units: { x: -1.5, y: 0.75 },
      rotation_rad: -0.3,
      easing: { control1: { x: 0.37, y: 0.0 }, control2: { x: 0.63, y: 1.0 } },
    },
  });
  assert.equal(anticipation.body.revision, 1);
  assert.equal(anticipation.body.kind, "anticipation");
  assert.equal(anticipation.body.looping, false);
  assert.ok(anticipation.body.key_count >= 4);
  pass(
    `the anticipation intent matches on both surfaces (${anticipation.size} B bridged)`,
  );

  // 2. A real repair: the accepted contact-drift correction. The report sizes
  // the repair reports are checked against the same request on each surface.
  const analysisArgs = {
    clip: "sliding_plant",
    skin: SKIN,
    sample_count: 65,
    mode: "report",
    thresholds: CONTACT_THRESHOLDS,
    contact_windows: CONTACT_WINDOWS,
    report: { frame_rate: 24 },
  };
  const bridgeBeforeText = await bridge.callText("animator_analyze", analysisArgs);
  const localBeforeText = (await standalone.call("animator_analyze", analysisArgs))
    .content[0].text;
  assert.deepEqual(
    JSON.parse(bridgeBeforeText),
    JSON.parse(localBeforeText),
    "the before evidence must be the same report on both surfaces",
  );
  const beforeBytes = { bridge: bytes(bridgeBeforeText), standalone: bytes(localBeforeText) };

  // 2. A real repair: the accepted contact-drift correction.
  const improved = await both("animator_apply", repairArgs(1, [DRIFT_STEP], {}));
  const repair = improved.body.repair;
  assert.equal(improved.body.revision, 2);
  assert.equal(repair.stop, "exhausted");
  assert.equal(repair.accepted, 1);
  assert.equal(repair.rejected, 0);
  const [step] = repair.steps;
  assert.equal(step.verdict, "improved");
  assert.equal(step.before.errors, 1);
  assert.equal(step.after.errors, 0);
  assert.ok(step.after.warnings > step.before.warnings);
  assert.deepEqual(repair.clips[0].before, step.before);
  assert.deepEqual(repair.clips[0].after, step.after);
  const bridgeAfterText = await bridge.callText("animator_analyze", analysisArgs);
  const localAfterText = (await standalone.call("animator_analyze", analysisArgs))
    .content[0].text;
  assert.deepEqual(JSON.parse(bridgeAfterText), JSON.parse(localAfterText));
  const afterBytes = { bridge: bytes(bridgeAfterText), standalone: bytes(localAfterText) };
  // Each surface reports the size of the report text it actually read; the two
  // differ by the Rust `1.0` versus JSON `1` rendering, not by content.
  assert.equal(repair.report_bytes.before, beforeBytes.bridge);
  assert.equal(repair.report_bytes.after, afterBytes.bridge);
  assert.equal(repair.clips[0].report_bytes.before, beforeBytes.bridge);
  assert.equal(repair.clips[0].report_bytes.after, afterBytes.bridge);
  assert.equal(improved.localBody.repair.report_bytes.before, beforeBytes.standalone);
  assert.equal(improved.localBody.repair.report_bytes.after, afterBytes.standalone);
  assert.equal(improved.localBody.repair.clips[0].report_bytes.after, afterBytes.standalone);
  assert.equal(repair.unresolved.total, step.after.warnings);
  assert.ok(improved.size < 4096, `repair reply is ${improved.size} B`);
  pass(
    `the accepted repair reports ${beforeBytes.bridge} B before and ${afterBytes.bridge} B after bridged evidence (${beforeBytes.standalone} B and ${afterBytes.standalone} B standalone) in a ${improved.size} B reply`
  );

  // 3. A harmful correction is rejected and undone on both surfaces.
  const regressed = await both(
    "animator_apply",
    repairArgs(
      2,
      [
        {
          type: "correct_contact_drift",
          clip: "broken_loop",
          skin: SKIN,
          node: "tip",
          start_s: 0.0,
          end_s: 1.0,
        },
      ],
      { thresholds: LOOP_THRESHOLDS, contact_windows: undefined },
    ),
  );
  assert.equal(regressed.body.revision, 4);
  assert.equal(regressed.body.repair.accepted, 0);
  assert.equal(regressed.body.repair.rejected, 1);
  assert.equal(regressed.body.repair.steps[0].verdict, "regressed");
  assert.equal(regressed.body.repair.steps[0].undone, true);
  pass("the harmful correction is rejected and undone over the bridge");

  // 4. A declared exception keeps its stylization out of the counts. The
  // fixture is reopened so the authored slide is present again on both
  // surfaces; a successful open starts an empty checkpoint namespace too.
  const reopened = await both("animator_open", { content: FLAWED_RON });
  assert.equal(reopened.body.revision, 0);
  const excepted = await both(
    "animator_apply",
    repairArgs(0, [DRIFT_STEP], {
      report: {
        frame_rate: 24,
        exceptions: [
          {
            check: "support",
            kind: "foot_slide",
            node: "tip",
            from_s: 0.0,
            to_s: 1.0,
            reason: "the authored slide is the clip",
            stylization: true,
          },
        ],
      },
    }),
  );
  assert.equal(excepted.body.repair.exception_count, 1);
  assert.equal(excepted.body.repair.intentional_finding_count, 1);
  assert.equal(excepted.body.repair.steps[0].before.intentional, 1);
  assert.equal(excepted.body.repair.steps[0].verdict, "regressed");
  assert.equal(excepted.body.revision, 2);
  pass("the declared exception is preserved and never repaired away");

  // 5. A locked clip and a stale revision are refused before any write.
  const locked = await both("animator_apply", {
    base_revision: 2,
    command: { type: "set_locked_bones", nodes: ["tip"] },
  });
  assert.equal(locked.body.revision, 3);
  const refused = await both(
    "animator_apply",
    repairArgs(3, [DRIFT_STEP], {}),
    { isError: true },
  );
  assert.equal(refused.body.error.code, "locked");
  assert.deepEqual(refused.body.error.protected, [{ kind: "bone", node: "tip" }]);
  assert.equal(refused.body.revision, 3);
  const unlocked = await both("animator_apply", {
    base_revision: 3,
    command: { type: "set_locked_bones", nodes: [] },
  });
  assert.equal(unlocked.body.revision, 4);
  const stale = await both(
    "animator_apply",
    repairArgs(3, [DRIFT_STEP], {}),
    { isError: true },
  );
  assert.equal(stale.body.error.code, "stale_revision");
  assert.equal(stale.body.error.expected, 3);
  assert.equal(stale.body.error.actual, 4);
  pass("the lock and the stale revision are refused before any write over the bridge");

  // 6. A mid-repair failure restores the checkpoint saved before the edit.
  const restored = await both(
    "animator_apply",
    repairArgs(
      4,
      [
        DRIFT_STEP,
        // Schema-valid, so the editor bridge accepts the call and the
        // store-refused step is what triggers the restore on both surfaces.
        {
          type: "correct_contact_drift",
          clip: "sliding_plant",
          skin: SKIN,
          point: "missing_point",
          start_s: 0.3,
          end_s: 0.9,
        },
      ],
      { checkpoint: "before-repair" },
    ),
  );
  assert.equal(restored.body.repair.stop, "error");
  assert.equal(restored.body.repair.restored, true);
  assert.equal(restored.body.repair.checkpoint, "before-repair");
  assert.equal(restored.body.repair.accepted, 1);
  assert.equal(restored.body.revision, 6);
  const snapshot = await both("animator_inspect", { mode: "snapshot" });
  assert.equal(snapshot.body.revision, 6);
  assert.deepEqual(
    snapshot.body.document.clips.map((clip) => clip.id),
    initialSnapshot.document.clips.map((clip) => clip.id),
  );
  const checkpoints = await both("animator_checkpoint", { operation: "list" });
  assert.deepEqual(
    checkpoints.body.checkpoints.map((entry) => entry.name),
    ["before-repair"],
  );
  pass("a mid-repair failure restores the saved checkpoint on both surfaces");

  assert.deepEqual(pageErrors, []);
  pass("the browser session reported no page error");
} finally {
  if (standalone) await standalone.close().catch(() => {});
  if (browser) await browser.close().catch(() => {});
  if (bridge) await bridge.stop().catch(() => {});
  if (vite) await vite.close().catch(() => {});
}
console.log(`motion repair bridge: ${results.length} checks passed`);
