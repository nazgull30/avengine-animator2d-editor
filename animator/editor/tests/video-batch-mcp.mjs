// End-to-end MCP batch export against the real editor in Chromium.
//
// The bundled MCP server runs in bridge mode and speaks JSON-RPC over
// stdin/stdout; the production editor build is served by the local launcher and
// its page connects to *this* server because the test answers the page's
// `POST /__animator/session` with the bridge endpoint of the server it owns.
// Nothing behind the bridge is mocked: the browser runs `src/video/exportVideo.ts`
// on the bundled Orbit project, so the two started clips are real WebM encodes
// and the missing clip is refused by the editor itself.
//
//   CHROMIUM_PATH=... NODE_PATH=... node tests/video-batch-mcp.mjs <evidence-dir>
//
// Prerequisites, all checked below and none produced by this test:
//   * `npm run build` in `animator/editor` so `dist/` is newer than `src/`,
//   * the bundled MCP server (or an explicit AVENGINE_ANIMATOR_MCP_BIN),
//   * the external Playwright Chromium named by CHROMIUM_PATH.
//
// Numeric metadata only: ids, sizes, digests, container magic bytes and the
// per-clip envelopes. The test never decodes a frame and never judges pixels.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolvePaths } from "../../launcher/build.mjs";
import { startAnimator } from "../../launcher/server.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../..");
const EVIDENCE = process.argv[2];
assert(EVIDENCE, "Usage: node tests/video-batch-mcp.mjs <evidence-dir>");

/** Browser-side job bound from src/bridge/video.ts (VIDEO_MAX_JOBS). */
const VIDEO_MAX_JOBS = 8;
const CHUNK_BYTES = 393_216;
const STATUS_TIMEOUT_MS = 240_000;
const STATUS_POLL_MS = 150;

const paths = resolvePaths({ root: REPO_ROOT });
assert(
  existsSync(path.join(paths.editorDist, "index.html")),
  `no production editor build in ${paths.editorDist}: run \`npm run build\` in animator/editor`,
);
assert(
  existsSync(paths.mcpBin ?? paths.mcpServer),
  `missing MCP entry point: ${paths.mcpBin ?? paths.mcpServer}`,
);
assert(process.env.CHROMIUM_PATH, "CHROMIUM_PATH must name the Playwright headless Chromium");
assert(process.env.NODE_PATH, "NODE_PATH must expose the playwright package installed outside the checkout");

/** Newest mtime of the inputs `vite build` reads, in ms. */
async function newestSourceMtime() {
  const roots = [
    path.join(REPO_ROOT, "animator", "editor", "src"),
    path.join(REPO_ROOT, "animator", "editor", "index.html"),
    path.join(REPO_ROOT, "animator", "editor", "package.json"),
    path.join(REPO_ROOT, "animator", "editor", "vite.config.ts"),
  ];
  let newest = 0;
  const walk = async (target) => {
    const stat = await fsp.lstat(target).catch(() => null);
    if (!stat) return;
    if (stat.isDirectory()) {
      for (const entry of await fsp.readdir(target)) await walk(path.join(target, entry));
      return;
    }
    newest = Math.max(newest, stat.mtimeMs);
  };
  for (const root of roots) await walk(root);
  return newest;
}

const built = (await fsp.stat(path.join(paths.editorDist, "index.html"))).mtimeMs;
assert(
  built >= (await newestSourceMtime()),
  `the production build (${paths.editorDist}) is older than animator/editor/src: run \`npm run build\` in animator/editor`,
);

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

const WEBM_MAGIC = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);

await fsp.mkdir(EVIDENCE, { recursive: true });
const session = await fsp.mkdtemp(path.join(EVIDENCE, `session-${process.pid}-`));

const launcher = await startAnimator({
  distDir: paths.editorDist,
  mcpServer: paths.mcpServer,
  mcpBin: paths.mcpBin,
  ipc: false,
  port: 0,
  logger: (line) => {
    if (!line.includes("ipc error")) console.log(`launcher: ${line}`);
  },
});

/** The bridge endpoint this test hands the page instead of the launcher's own. */
const secret = randomBytes(32).toString("hex");

/** Start the bundled MCP server in bridge mode and speak JSON-RPC to it. */
function startMcpServer() {
  const child = spawn(
    paths.mcpBin ?? process.execPath,
    paths.mcpBin ? [] : [paths.mcpServer],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        AVENGINE_ANIMATOR_MCP_BRIDGE: "1",
        AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN: launcher.origin,
        AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET: secret,
        AVENGINE_ANIMATOR_MCP_BRIDGE_PORT: "0",
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  let buffer = "";
  let nextId = 0;
  const waiting = new Map();
  const stderr = [];
  const listening = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("the MCP bridge never reported a port")), 20_000);
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString();
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        stderr.push(line);
        const match = /bridge listening on ws:\/\/127\.0\.0\.1:(\d+)\/mcp/.exec(line);
        if (!match) continue;
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
  });
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString();
    for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      assert.equal(message.jsonrpc, "2.0");
      const settle = waiting.get(message.id);
      assert.ok(settle, `unexpected MCP response id ${message.id}`);
      waiting.delete(message.id);
      settle(message);
    }
  });
  child.stdin.on("error", () => {});
  function rpc(method, params) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error(`MCP timeout on ${method}`)), 60_000);
      waiting.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }
  function notify(method, params) {
    const message = { jsonrpc: "2.0", method };
    if (params !== undefined) message.params = params;
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  async function tool(name, args) {
    const message = await rpc("tools/call", { name, arguments: args });
    assert.ok(message.result, `${name} returned ${JSON.stringify(message)}`);
    assert.equal(message.result.content.length, 1, `${name} content length`);
    assert.equal(message.result.content[0].type, "text");
    return {
      envelope: JSON.parse(message.result.content[0].text),
      isError: message.result.isError === true,
    };
  }
  async function ok(name, args = {}) {
    const result = await tool(name, args);
    assert.equal(result.isError, false, `${name}: ${JSON.stringify(result.envelope)}`);
    assert.equal(result.envelope.ok, true, `${name}: ${JSON.stringify(result.envelope)}`);
    return result.envelope;
  }
  return { child, listening, rpc, notify, tool, ok, stderr };
}

const mcp = startMcpServer();
let browser;
let page;
const pageErrors = [];
async function stop() {
  mcp.child.kill("SIGKILL");
  await browser?.close().catch(() => {});
  await launcher.close().catch(() => {});
  await fsp.rm(session, { recursive: true, force: true });
}

/** Read one video transfer's bytes through the bounded chunk path. */
async function drain(id, expected) {
  const deadline = Date.now() + STATUS_TIMEOUT_MS;
  let ready = null;
  while (ready === null) {
    const status = await mcp.tool("animator_export_video", { action: "status", id });
    if (status.isError) {
      throw Error(`status ${id} failed: ${JSON.stringify(status.envelope)}`);
    }
    const value = status.envelope;
    assert.equal(value.id, id, "status echoes the transfer id");
    if (value.state === "ready") ready = value;
    else if (value.state !== "running") throw Error(`unexpected state ${value.state}`);
    else {
      assert.ok(Date.now() < deadline, `transfer ${id} did not finish in time`);
      await new Promise((resolve) => setTimeout(resolve, STATUS_POLL_MS));
    }
  }
  assert.ok(Number.isInteger(ready.size) && ready.size > 0, "the export declares a size");
  assert.equal(ready.mime, expected, "the export declares its own mime type");
  assert.match(ready.sha256, /^[0-9a-f]{64}$/);
  const parts = [];
  let offset = 0;
  while (offset < ready.size) {
    const chunk = await mcp.tool("animator_export_video", { action: "chunk", id, offset });
    assert.equal(chunk.isError, false, `chunk ${offset} of ${id}`);
    const value = chunk.envelope;
    assert.equal(value.state, "chunk");
    assert.equal(value.id, id);
    assert.equal(value.offset, offset);
    const bytes = Buffer.from(value.data, "base64");
    assert.ok(bytes.length <= CHUNK_BYTES, "every chunk stays inside the chunk bound");
    parts.push(bytes);
    offset += bytes.length;
  }
  const ended = await mcp.tool("animator_export_video", { action: "end", id });
  assert.equal(ended.isError, false);
  assert.deepEqual(ended.envelope, { id, state: "ended" });
  return { ready, bytes: Buffer.concat(parts) };
}

try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(message.text());
  });
  const bridgePort = await mcp.listening;
  // The page gets this server's bridge endpoint instead of the launcher's own
  // child; everything after the WebSocket handshake is the real editor.
  await page.route(
    (url) => url.pathname === "/__animator/session",
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ port: bridgePort, secret }),
      }),
  );

  await page.goto(launcher.url);
  await page.locator(".stage canvas").waitFor();
  await page.addStyleTag({ content: ".animatorHint { display: none }" });
  const click = (name) => page.getByRole("button", { name, exact: true }).click();
  const clip = page.getByLabel("Clip", { exact: true });
  const footer = () => page.locator("footer").innerText();

  await page.locator('.connection[data-state="connected"]').waitFor();
  await click("Help");
  await page.locator(".helpList button").filter({ hasText: /Orbit:/ }).click();
  await click("Open Orbit example");
  await page.locator('footer .documentName[title="orbit.ron"]').waitFor();
  await clip.waitFor();
  await page.waitForFunction(
    () => document.querySelector('select[aria-label="Clip"]')?.value === "wave",
  );

  const initialized = await mcp.rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "avengine-video-batch-mcp", version: "1" },
  });
  assert.equal(initialized.result.protocolVersion, "2025-06-18");
  mcp.notify("notifications/initialized");

  const listed = await mcp.rpc("tools/list", {});
  const exportTool = listed.result.tools.find((entry) => entry.name === "animator_export_video");
  assert.ok(exportTool, "the bridge advertises animator_export_video");
  const begin = exportTool.inputSchema.oneOf.find(
    (branch) => branch.properties.action.const === "begin",
  );
  assert.deepEqual(begin.properties.options.anyOf, [{ required: ["clip"] }, { required: ["clips"] }]);
  assert.deepEqual(begin.properties.options.properties.clips, {
    description: "One to eight unique clip ids, one separate result each instead of clip.",
    type: "array",
    items: { type: "string", minLength: 1, maxLength: 256 },
    minItems: 1,
    maxItems: 8,
    uniqueItems: true,
  });

  // Orbit ships one clip. A generated walk cycle is the second distinct clip,
  // so the batch mixes two real exports with one id the document does not have.
  const snapshot = await mcp.ok("animator_inspect", { mode: "snapshot" });
  const existingClips = snapshot.document.clips.map((entry) => entry.id);
  assert.ok(existingClips.includes("wave"), `Orbit opened with ${existingClips.join(", ")}`);
  assert.ok(!existingClips.includes("walk"), "the walk cycle is generated by this test");
  const generated = await mcp.ok("animator_generate", {
    base_revision: snapshot.revision,
    kind: "walk_cycle",
    request: {
      clip: "walk",
      name: "Walk",
      bindings: {
        left_leg: "thigh.L",
        right_leg: "thigh.R",
        left_arm: "upper_arm.L",
        right_arm: "upper_arm.R",
        torso: "chest",
      },
      duration_s: 1,
      leg_swing_rad: 0.5,
      arm_swing_rad: 0.4,
      torso_bob_units: { x: 0, y: 0.02 },
      phases: {
        leg_phase_offset_cycles: 0.5,
        arm_phase_offset_cycles: 0.5,
        torso_phase_offset_cycles: 0.25,
      },
      easing: { control1: { x: 0, y: 0 }, control2: { x: 1, y: 1 } },
    },
  });
  assert.equal(generated.clip, "walk");
  assert.ok(generated.key_count > 0, "the generated clip has keys");
  const revision = generated.revision;
  const afterGenerate = await mcp.ok("animator_inspect", { mode: "snapshot" });
  assert.deepEqual(
    afterGenerate.document.clips.map((entry) => entry.id),
    [...existingClips, "walk"],
    "the walk cycle is the second distinct clip",
  );
  // The exports themselves must not touch the document, so their baseline is
  // the state after the one authored edit this test makes.
  const documentBefore = await footer();

  // ----------------------------------------------------------------
  // One tools/call, one result per clip, partial failure reported
  // ----------------------------------------------------------------
  const batch = await mcp.tool("animator_export_video", {
    action: "begin",
    options: {
      clips: ["wave", "walk", "missing"],
      skin: null,
      format: "webm",
      preset: "compact",
      background: "#101418",
      repeats: 1,
      maxBytes: 4_000_000,
    },
  });
  assert.equal(batch.isError, false, "a batch with one refused clip is not a tool error");
  assert.equal(batch.envelope.state, "batch");
  assert.equal(batch.envelope.started, 2, "two clips started");
  assert.deepEqual(
    batch.envelope.clips.map((entry) => entry.clip),
    ["wave", "walk"],
  );
  for (const entry of batch.envelope.clips) {
    assert.match(entry.id, /^[0-9a-f]{32}$/);
    assert.equal(entry.state, "running");
  }
  assert.equal(new Set(batch.envelope.clips.map((entry) => entry.id)).size, 2);
  assert.deepEqual(batch.envelope.failures, [
    { clip: "missing", error: { code: "unknown_clip", message: 'no clip named "missing"' } },
  ]);

  const outputs = [];
  for (const entry of batch.envelope.clips) {
    const { ready, bytes } = await drain(entry.id, "video/webm");
    assert.equal(bytes.length, ready.size, `${entry.clip} bytes match the declared size`);
    assert.equal(sha256(bytes), ready.sha256, `${entry.clip} sha256 matches`);
    assert.deepEqual(bytes.subarray(0, 4), WEBM_MAGIC, `${entry.clip} is an EBML/WebM file`);
    const file = path.join(EVIDENCE, `orbit-${entry.clip}-batch.webm`);
    await fsp.writeFile(file, bytes);
    outputs.push({ clip: entry.clip, id: entry.id, path: file, bytes: bytes.length, sha256: ready.sha256 });
  }
  assert.notEqual(outputs[0].sha256, outputs[1].sha256, "the two clips produce distinct files");
  assert.notEqual(outputs[0].bytes, outputs[1].bytes, "the two clips differ in size");

  // ----------------------------------------------------------------
  // Browser concurrency limit, then released capacity at both layers
  // ----------------------------------------------------------------
  const single = {
    clip: "wave",
    skin: null,
    format: "webm",
    preset: "compact",
    background: "#101418",
    repeats: 1,
    maxBytes: 4_000_000,
  };
  const live = [];
  for (let index = 0; index < VIDEO_MAX_JOBS; index += 1) {
    const started = await mcp.tool("animator_export_video", { action: "begin", options: single });
    assert.equal(started.isError, false, `begin ${index} of ${VIDEO_MAX_JOBS}`);
    live.push(started.envelope.id);
  }
  assert.equal(new Set(live).size, VIDEO_MAX_JOBS);
  const overCap = await mcp.tool("animator_export_video", { action: "begin", options: single });
  assert.equal(overCap.isError, true, "the ninth unfinished job is refused");
  assert.equal(overCap.envelope.ok, false);
  assert.equal(overCap.envelope.error.code, "invalid_argument");
  assert.match(overCap.envelope.error.message, /8 unfinished video exports/);
  for (const id of live) {
    const ended = await mcp.tool("animator_export_video", { action: "end", id });
    assert.equal(ended.isError, false);
  }
  // Both the browser job table and the bridge transfer table must be free now:
  // a fresh two-clip batch is refused if the bridge still holds eight transfers.
  const again = await mcp.tool("animator_export_video", {
    action: "begin",
    options: { ...single, clip: undefined, clips: ["wave", "walk"] },
  });
  assert.equal(again.isError, false, JSON.stringify(again.envelope));
  assert.equal(again.envelope.started, 2, "capacity is released after the ends");
  for (const entry of again.envelope.clips) {
    const ended = await mcp.tool("animator_export_video", { action: "end", id: entry.id });
    assert.equal(ended.isError, false);
  }

  // The exports and the batch never changed the document.
  const after = await mcp.ok("animator_inspect", { mode: "snapshot" });
  assert.equal(after.revision, revision);
  assert.equal(await footer(), documentBefore, "the exports left the document unchanged");
  assert.equal(await clip.inputValue(), "wave");
  assert.deepEqual(pageErrors, [], `no page error: ${pageErrors.join(" | ")}`);
  // This page talks to the server this test owns, so the launcher's own child
  // stays idle; the editor connection itself is what has to survive.
  await page.locator('.connection[data-state="connected"]').waitFor();
  assert.equal(await launcher.bridgeState(), "idle");

  const evidence = {
    origin: launcher.origin,
    mcpServer: paths.mcpBin ?? paths.mcpServer,
    dist: paths.editorDist,
    bridgePort,
    launcherBridge: await launcher.bridgeState(),
    revision,
    batch: {
      clips: batch.envelope.clips,
      failures: batch.envelope.failures,
      started: batch.envelope.started,
    },
    outputs,
    concurrency: { browserLimit: VIDEO_MAX_JOBS, refused: overCap.envelope.error },
    released: { started: again.envelope.started },
    documentUnchanged: true,
    pageErrors,
  };
  await fsp.writeFile(
    path.join(EVIDENCE, "batch-receipts.json"),
    `${JSON.stringify(evidence, null, 2)}\n`,
  );
  console.log(`Evidence written to ${EVIDENCE}`);
} finally {
  await stop();
}
