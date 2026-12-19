// Connected-editor bridge check for walk-cycle IK feedback.
//
// The browser bridge supports `animator_generate` walk cycles, so both MCP
// surfaces must report the same structured feedback for the same document and
// request. This check embeds a small rig whose enabled leg and arm IK chains
// are bound by a generated walk, opens it in the browser WASM session and in a
// standalone stdio server, and compares the complete reply envelopes:
//
//   1. default bindings: four `ik_overrides_generated_binding` entries naming
//      `leg_ik_l`/`foot_target_l`, `leg_ik_r`/`foot_target_r`,
//      `arm_ik_l`/`hand_target_l` and `arm_ik_r`/`hand_target_r`;
//   2. an ordinary walk whose bindings avoid every IK chain: `feedback: []`;
//   3. the default bindings again after the IK entries are disabled: `[]`;
//   4. every reply keeps the compact envelope, advances one revision and
//      leaves the generated clip in the browser session.
//
// Run from `animator/editor` with the committed WASM package, a Chromium
// headless shell and Playwright:
//
//   AVENGINE_ANIMATOR_BRIDGE_LOG_DIR=<log-dir> \
//   AVENGINE_ANIMATOR_BRIDGE_DATA_DIR=<isolated vite dir> \
//   NODE_PATH=<playwright node_modules> CHROMIUM_PATH=<headless shell> \
//   node tests/generate-feedback-bridge.mjs

import assert from "node:assert/strict";
import { createServer } from "vite";
import { createRequire } from "node:module";
import { spawnServer } from "./mcp-process.mjs";
import { randomBytes } from "node:crypto";
import { access, mkdir, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");

const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = resolve(editorRoot, "../crates/wasm/pkg");
const logDir =
  process.env.AVENGINE_ANIMATOR_BRIDGE_LOG_DIR ??
  join(tmpdir(), "avengine-animator-generate-feedback");
const dataDir =
  process.env.AVENGINE_ANIMATOR_BRIDGE_DATA_DIR ?? join(logDir, "vite");

const node = (id, parent, x, y, length = null) => ({
  id,
  name: id,
  parent,
  rest: { translation: { x, y }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  local: { translation: { x, y }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  length,
});

// Rest legs and arms already sit on their IK targets (feet at y = -30, hands
// at y = 110), so an IK solve alone produces no world motion.
const rig = {
  schema_version: 2,
  name: "IK walk fixture",
  units: { pixels_per_unit: 1 },
  skeleton: {
    nodes: [
      node("root", null, 0, 0),
      node("hips", "root", 0, 60),
      node("spine", "hips", 0, 30),
      node("chest", "spine", 0, 20),
      node("upper_arm_l", "chest", 30, 0, 30),
      node("forearm_l", "upper_arm_l", 30, 0, 30),
      node("hand_l", "forearm_l", 30, 0),
      node("upper_arm_r", "chest", -30, 0, 30),
      node("forearm_r", "upper_arm_r", -30, 0, 30),
      node("hand_r", "forearm_r", -30, 0),
      node("thigh_l", "hips", 10, -10, 40),
      node("shin_l", "thigh_l", 0, -40, 40),
      node("foot_l", "shin_l", 0, -40),
      node("thigh_r", "hips", -10, -10, 40),
      node("shin_r", "thigh_r", 0, -40, 40),
      node("foot_r", "shin_r", 0, -40),
      node("foot_target_l", "root", 10, -30),
      node("foot_target_r", "root", -10, -30),
      node("hand_target_l", "root", 60, 110),
      node("hand_target_r", "root", -60, 110),
    ],
  },
  slots: [
    {
      id: "body_slot",
      name: "Body Slot",
      bone: "hips",
      layer: "base",
      default_attachment: "body_rect",
      draw_order: 0,
    },
  ],
  skins: [
    {
      id: "fixture",
      name: "Fixture",
      slots: [
        {
          slot: "body_slot",
          attachments: [
            {
              id: "body_rect",
              name: "Body Rect",
              pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
              kind: { kind: "rect", size: { x: 1, y: 1 } },
            },
          ],
        },
      ],
    },
  ],
  default_skin: "fixture",
  constraints: [
    { id: "leg_ik_l", name: "Leg IK L", enabled: true, blend: 1, kind: { kind: "ik", chain: ["thigh_l", "shin_l"], target: "foot_target_l", iterations: 10, tolerance: 0.001, pole: null } },
    { id: "leg_ik_r", name: "Leg IK R", enabled: true, blend: 1, kind: { kind: "ik", chain: ["thigh_r", "shin_r"], target: "foot_target_r", iterations: 10, tolerance: 0.001, pole: null } },
    { id: "arm_ik_l", name: "Arm IK L", enabled: true, blend: 1, kind: { kind: "ik", chain: ["upper_arm_l", "forearm_l"], target: "hand_target_l", iterations: 10, tolerance: 0.001, pole: null } },
    { id: "arm_ik_r", name: "Arm IK R", enabled: true, blend: 1, kind: { kind: "ik", chain: ["upper_arm_r", "forearm_r"], target: "hand_target_r", iterations: 10, tolerance: 0.001, pole: null } },
  ],
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
  masks: [],
  clips: [],
  poses: [],
};
const rigText = JSON.stringify(rig);

const WALK_FIELDS = {
  duration_s: 1.0,
  leg_swing_rad: 0.5,
  arm_swing_rad: 0.3,
  torso_bob_units: { x: 0.0, y: 0.15 },
  phases: {
    leg_phase_offset_cycles: 0.5,
    arm_phase_offset_cycles: 0.5,
    torso_phase_offset_cycles: 0.0,
  },
  easing: { control1: { x: 0.37, y: 0.0 }, control2: { x: 0.63, y: 1.0 } },
};

const IK_BINDINGS = {
  left_leg: "thigh_l",
  right_leg: "thigh_r",
  left_arm: "upper_arm_l",
  right_arm: "upper_arm_r",
  torso: "spine",
};
const OFF_CHAIN_BINDINGS = {
  left_leg: "hips",
  right_leg: "chest",
  left_arm: "hand_l",
  right_arm: "hand_r",
  torso: "spine",
};
const EXPECTED = [
  ["left_leg", "thigh_l", "leg_ik_l", "foot_target_l"],
  ["right_leg", "thigh_r", "leg_ik_r", "foot_target_r"],
  ["left_arm", "upper_arm_l", "arm_ik_l", "hand_target_l"],
  ["right_arm", "upper_arm_r", "arm_ik_r", "hand_target_r"],
];

const assertions = [];
let vite;
let browser;
let page;
let bridgeMcp;
let stdioMcp;
let failure = null;
let secrets = [];

function pass(message) {
  assertions.push(`PASS ${message}`);
  console.log(`PASS ${message}`);
}

function sanitize(text) {
  let result = text;
  for (const secret of secrets) {
    if (secret) result = result.split(secret).join("<redacted>");
  }
  return result;
}

function allocateFreePort() {
  return new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : null;
      server.close(() => {
        if (!port) reject(Error("failed to allocate a loopback port"));
        else resolvePort(port);
      });
    });
  });
}

function startMcp({ bridge }) {
  const stdout = [];
  const stderr = [];
  let stdoutText = "";
  let stderrText = "";
  let leftover = "";
  const pending = new Map();
  const stderrWaiters = [];
  let nextId = 1;

  const child = spawnServer({
    env: bridge
      ? {
          ...process.env,
          AVENGINE_ANIMATOR_MCP_BRIDGE: "1",
          AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN: bridge.origin,
          AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET: bridge.secret,
          AVENGINE_ANIMATOR_MCP_BRIDGE_PORT: String(bridge.port),
        }
      : { ...process.env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const exit = new Promise((resolveExit, rejectExit) => {
    child.once("error", rejectExit);
    child.once("exit", (code, signal) => {
      for (const [, waiter] of pending) {
        waiter.reject(Error(`MCP exited (code ${code}, signal ${signal})`));
      }
      pending.clear();
      resolveExit({ code, signal });
    });
  });

  child.stderr.on("data", (chunk) => {
    stderr.push(chunk);
    stderrText += chunk.toString("utf8");
    for (const waiter of [...stderrWaiters]) {
      const match = waiter.regex.exec(stderrText);
      if (match) {
        clearTimeout(waiter.timer);
        stderrWaiters.splice(stderrWaiters.indexOf(waiter), 1);
        waiter.resolve(match);
      }
    }
  });

  child.stdout.on("data", (chunk) => {
    stdout.push(chunk);
    stdoutText += chunk.toString("utf8");
    leftover += chunk.toString("utf8");
    let index = leftover.indexOf("\n");
    while (index !== -1) {
      const line = leftover.slice(0, index);
      leftover = leftover.slice(index + 1);
      if (line.trim() !== "") handleLine(line);
      index = leftover.indexOf("\n");
    }
  });

  function handleLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (
      message &&
      Object.prototype.hasOwnProperty.call(message, "id") &&
      pending.has(message.id)
    ) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      waiter.resolve(message);
    }
  }

  function waitStderr(regex, timeoutMs = 8000) {
    const existing = regex.exec(stderrText);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolveMatch, rejectMatch) => {
      const waiter = { regex, resolve: resolveMatch, reject: rejectMatch };
      waiter.timer = setTimeout(() => {
        const index = stderrWaiters.indexOf(waiter);
        if (index !== -1) stderrWaiters.splice(index, 1);
        rejectMatch(Error(`timed out waiting for MCP stderr: ${regex}`));
      }, timeoutMs);
      stderrWaiters.push(waiter);
    });
  }

  function requestRaw(method, params) {
    const id = nextId;
    nextId += 1;
    const line = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    return new Promise((resolveResponse, rejectResponse) => {
      pending.set(id, { resolve: resolveResponse, reject: rejectResponse });
      child.stdin.write(`${line}\n`);
    });
  }

  function notify(method, params) {
    const message = { jsonrpc: "2.0", method };
    if (params !== undefined) message.params = params;
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  async function callTool(name, args) {
    const response = await requestRaw("tools/call", { name, arguments: args });
    assert.ok(!response.error, `tools/call ${name}: ${JSON.stringify(response.error)}`);
    const result = response.result;
    assert.ok(
      result &&
        Array.isArray(result.content) &&
        result.content.length === 1 &&
        result.content[0].type === "text" &&
        typeof result.content[0].text === "string" &&
        typeof result.isError === "boolean",
      `tools/call ${name} returned a compatible text result`,
    );
    return { result, envelope: JSON.parse(result.content[0].text) };
  }

  return {
    exit,
    requestRaw,
    notify,
    callTool,
    waitStderr,
    logs() {
      return {
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      };
    },
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGTERM");
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
      }, 1000);
      await exit.catch(() => undefined);
      clearTimeout(timer);
    },
  };
}

async function initialize(mcp, name) {
  const init = await mcp.requestRaw("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name, version: "0.1.0" },
  });
  assert.ok(init.result, `initialize failed for ${name}: ${JSON.stringify(init)}`);
  mcp.notify("notifications/initialized");
}

async function generatedBoth(label, args) {
  const bridge = await bridgeMcp.callTool("animator_generate", args);
  const standalone = await stdioMcp.callTool("animator_generate", args);
  assert.equal(bridge.result.isError, false, `${label}: ${JSON.stringify(bridge.envelope)}`);
  assert.deepEqual(
    bridge.envelope,
    standalone.envelope,
    `${label}: browser and standalone envelopes differ`,
  );
  pass(`${label}: browser and standalone stdio return the identical envelope`);
  return bridge.envelope;
}

async function snapshotDocument(mcp) {
  const snapshot = await mcp.callTool("animator_inspect", { mode: "snapshot" });
  assert.equal(snapshot.envelope.ok, true, JSON.stringify(snapshot.envelope));
  return snapshot.envelope.document;
}

async function mirrorApply(document, baseRevision) {
  const command = { type: "replace_document", document };
  for (const mcp of [bridgeMcp, stdioMcp]) {
    const applied = await mcp.callTool("animator_apply", {
      base_revision: baseRevision,
      command,
    });
    assert.equal(applied.envelope.ok, true, JSON.stringify(applied.envelope));
    assert.equal(applied.envelope.revision, baseRevision + 1);
  }
}

try {
  await access(join(pkgDir, "avengine_animator_wasm.js"));
  await access(join(pkgDir, "avengine_animator_wasm_bg.wasm"));
  if (!process.env.CHROMIUM_PATH) {
    throw Error("Set CHROMIUM_PATH to a Chromium headless shell executable");
  }
  await mkdir(logDir, { recursive: true });
  await mkdir(dataDir, { recursive: true });

  const secret = randomBytes(32).toString("hex");
  secrets = [secret];
  const bridgePort = await allocateFreePort();
  const vitePort = await allocateFreePort();

  vite = await createServer({
    root: editorRoot,
    cacheDir: join(dataDir, "vite-cache"),
    build: { outDir: join(dataDir, "dist"), emptyOutDir: true },
    server: {
      host: "127.0.0.1",
      port: vitePort,
      strictPort: true,
      open: false,
      fs: { allow: [editorRoot, resolve(editorRoot, "..")] },
    },
  });
  await vite.listen();
  const address = vite.httpServer.address();
  const servedPort = typeof address === "object" && address ? address.port : null;
  assert.ok(servedPort, "Vite did not report a loopback port");
  const origin = `http://127.0.0.1:${servedPort}`;

  bridgeMcp = startMcp({ bridge: { port: bridgePort, origin, secret } });
  const discovery = await bridgeMcp.waitStderr(
    /avengine-animator-mcp: bridge listening on ws:\/\/127\.0\.0\.1:(\d+)\/mcp/,
  );
  assert.equal(Number(discovery[1]), bridgePort);
  pass(`MCP bridge listening on isolated port ${bridgePort} with origin ${origin}`);

  stdioMcp = startMcp({ bridge: null });

  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: [
      "--enable-unsafe-swiftshader",
      `--unsafely-treat-insecure-origin-as-secure=${origin}`,
      `--ip-address-space-overrides=127.0.0.1:${servedPort}=public,127.0.0.1:${bridgePort}=public`,
    ],
  });
  const pageErrors = [];
  page = await browser.newPage();
  await page.context().grantPermissions(["local-network-access"], { origin });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(message.text());
  });
  await page.route("**/generate-feedback-test.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><body></body>",
    }),
  );
  await page.goto(`${origin}/generate-feedback-test.html`);
  const started = await page.evaluate(
    async ({ text, port, secretValue }) => {
      const mod = await import("/tests/bridge.browser.ts");
      return await mod.start(text, port, secretValue);
    },
    { text: rigText, port: bridgePort, secretValue: secret },
  );
  assert.equal(started.revision, 0);
  assert.equal(started.loaded, true);
  assert.equal(started.status?.state, "connected");
  pass(`browser loaded the IK rig and authenticated over ws://127.0.0.1:${bridgePort}/mcp`);

  const browserState = () =>
    page.evaluate(async () => {
      const mod = await import("/tests/bridge.browser.ts");
      return mod.getState();
    });

  await initialize(bridgeMcp, "bridge-generate-feedback");
  await initialize(stdioMcp, "stdio-generate-feedback");
  const opened = await stdioMcp.callTool("animator_open", { content: rigText });
  assert.equal(opened.envelope.ok, true);
  assert.equal(opened.envelope.revision, 0);

  // 1. Default bindings land on four enabled IK chains.
  const walk = { clip: "walk_ik", name: "Walk IK", bindings: IK_BINDINGS, ...WALK_FIELDS };
  const ikEnvelope = await generatedBoth("IK-bound walk cycle", {
    base_revision: 0,
    kind: "walk_cycle",
    request: walk,
  });
  assert.equal(ikEnvelope.revision, 1);
  assert.equal(ikEnvelope.clip, "walk_ik");
  assert.equal(ikEnvelope.key_count, 15);
  assert.deepEqual(
    ikEnvelope.feedback.map((entry) => [
      entry.binding,
      entry.node,
      entry.constraint,
      entry.target,
    ]),
    EXPECTED,
    JSON.stringify(ikEnvelope.feedback),
  );
  for (const entry of ikEnvelope.feedback) {
    assert.equal(entry.severity, "warning");
    assert.equal(entry.code, "ik_overrides_generated_binding");
    assert.deepEqual(entry.channels, ["rotation"]);
    assert.ok(entry.message.includes(`key ${entry.target} instead`), entry.message);
  }
  pass("browser and standalone name the same four erased bindings and IK targets");

  // 2. An ordinary walk that avoids every IK chain stays silent.
  const offChain = await generatedBoth("off-chain walk cycle", {
    base_revision: 1,
    kind: "walk_cycle",
    request: {
      clip: "walk_off_chain",
      name: "Walk Off Chain",
      bindings: OFF_CHAIN_BINDINGS,
      ...WALK_FIELDS,
    },
  });
  assert.deepEqual(offChain.feedback, []);
  assert.equal(offChain.revision, 2);
  pass("an ordinary walk whose bindings avoid every IK chain reports no feedback");

  // 3. Disabling the IK entries silences the default bindings.
  const live = await snapshotDocument(bridgeMcp);
  const disabled = {
    ...live,
    constraints: live.constraints.map((constraint) =>
      constraint.kind?.kind === "ik" ? { ...constraint, enabled: false } : constraint,
    ),
  };
  await mirrorApply(disabled, 2);
  const disabledEnvelope = await generatedBoth("disabled IK walk cycle", {
    base_revision: 3,
    kind: "walk_cycle",
    request: {
      clip: "walk_disabled_ik",
      name: "Walk Disabled IK",
      bindings: IK_BINDINGS,
      ...WALK_FIELDS,
    },
  });
  assert.deepEqual(disabledEnvelope.feedback, []);
  assert.equal(disabledEnvelope.revision, 4);
  pass("disabling the IK entries silences the same bindings on both surfaces");

  // 5. The two one-shot intent generators return the same envelope in both
  // modes and stay editable clips in the browser session.
  const anticipation = await generatedBoth("anticipation clip", {
    base_revision: 4,
    kind: "anticipation",
    request: {
      clip: "anticipate",
      node: "upper_arm_l",
      duration_s: 0.8,
      translation_units: { x: -1.5, y: 0.75 },
      rotation_rad: -0.3,
      easing: WALK_FIELDS.easing,
    },
  });
  assert.equal(anticipation.revision, 5);
  assert.equal(anticipation.kind, "anticipation");
  assert.equal(anticipation.looping, false);
  assert.deepEqual(anticipation.node_ids, ["upper_arm_l"]);
  assert.ok(anticipation.key_count >= 4);

  const follow = await generatedBoth("follow-through clip", {
    base_revision: 5,
    kind: "follow_through",
    request: {
      clip: "follow",
      node: "upper_arm_r",
      duration_s: 2.0,
      lead_stop_s: 0.5,
      translation_units: { x: -1.5, y: 0.75 },
      rotation_rad: -0.3,
      oscillations: 2,
      damping: 0.5,
      easing: WALK_FIELDS.easing,
    },
  });
  assert.equal(follow.revision, 6);
  assert.equal(follow.kind, "follow_through");
  assert.equal(follow.looping, false);
  assert.deepEqual(follow.node_ids, ["upper_arm_r"]);
  pass("browser and standalone generate the same anticipation and follow-through envelopes");

  const final = await browserState();
  assert.equal(final.revision, 6);
  assert.deepEqual(
    final.changes.filter((event) => event.type === "apply").map((event) => event.revision),
    [1, 2, 3, 4, 5, 6],
  );
  pass("the browser session committed each generation and document swap as one revision");
  assert.equal(pageErrors.length, 0, `browser page errors: ${pageErrors.join("; ")}`);
  pass("Chromium reported no console or runtime errors");

  await stdioMcp.requestRaw("shutdown", undefined).catch(() => undefined);
} catch (error) {
  failure = error;
} finally {
  if (page) await page.close().catch(() => undefined);
  if (browser) await browser.close().catch(() => undefined);
  if (vite) await vite.close().catch(() => undefined);
  for (const mcp of [stdioMcp, bridgeMcp]) {
    if (mcp) await mcp.stop();
  }
  for (const [name, mcp] of [
    ["stdio", stdioMcp],
    ["bridge", bridgeMcp],
  ]) {
    if (!mcp) continue;
    const logs = mcp.logs();
    await writeFile(join(logDir, `mcp-${name}.stdout.log`), sanitize(logs.stdout));
    await writeFile(join(logDir, `mcp-${name}.stderr.log`), sanitize(logs.stderr));
    if (secrets.some((value) => value && logs.stdout.includes(value))) {
      failure = failure ?? Error("MCP stdout unexpectedly contained the bridge secret");
    }
  }
  await writeFile(join(logDir, "assertions.log"), `${sanitize(assertions.join("\n"))}\n`);
  if (failure) {
    console.error(`FAIL ${sanitize(String(failure.stack ?? failure.message))}`);
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify({ logDir, dataDir, assertions: assertions.length, secretRedacted: true }));
  }
}
