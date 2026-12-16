// End-to-end AI-authoring regression against the real production React editor.
//
// Unlike tests/bridge.mjs (a test-only page), this harness opens the actual
// editor app served by Vite, authenticates the real MCP bridge through the
// Connection popover a person uses, then authors clips with the standalone MCP
// server and observes the production UI refresh. It never inspects pixels or
// base64: PNG preview content and page screenshots are written as opaque files
// for a later visual review, and only sizes/dimensions are printed.
import { createServer } from "vite";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const testRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const editorRoot = resolve(
  process.env.AVENGINE_ANIMATOR_EDITOR_ROOT ?? testRoot,
);
const captureDir = process.argv[2];
if (!captureDir) throw Error("usage: node tests/aiflow.mjs <capture-dir>");
await mkdir(captureDir, { recursive: true });

const pkgDir = resolve(editorRoot, "../crates/wasm/pkg");
const mcpBinary =
  process.env.AVENGINE_ANIMATOR_MCP_BIN ??
  (process.env.CARGO_TARGET_DIR
    ? join(process.env.CARGO_TARGET_DIR, "debug", "avengine-animator-mcp")
    : null);
const EXPECTED_TOOLS = [
  "animator_open",
  "animator_inspect",
  "animator_apply",
  "animator_undo",
  "animator_redo",
  "animator_sample",
  "animator_analyze",
  "animator_export",
  "animator_generate",
  "animator_preview",
  "animator_export_video",
];
const EASING = {
  control1: { x: 0.37, y: 0 },
  control2: { x: 0.63, y: 1 },
};
const BREATHING = {
  clip: "aiflow_breath",
  name: "AI Breath",
  torso: "chest",
  duration_s: 2.2,
  torso_translation_units: { x: 0, y: 0.5 },
  torso_rotation_rad: 0.06,
  easing: EASING,
};
const WALK = {
  clip: "aiflow_walk",
  name: "AI Walk",
  bindings: {
    left_leg: "thigh.L",
    right_leg: "thigh.R",
    left_arm: "upper_arm.L",
    right_arm: "upper_arm.R",
    torso: "pelvis",
  },
  duration_s: 1.2,
  leg_swing_rad: 0.5,
  arm_swing_rad: 0.3,
  torso_bob_units: { x: 0, y: 0.2 },
  phases: {
    leg_phase_offset_cycles: 0.5,
    arm_phase_offset_cycles: 0.5,
    torso_phase_offset_cycles: 0,
  },
  easing: EASING,
};

function check(condition, message) {
  if (!condition) throw Error(message);
}
function sanitize(text, secret) {
  return String(text).split(secret).join("<redacted>");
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
function primaryPort() {
  const explicit = process.env.AVENGINE_ANIMATOR_AIFLOW_TEST_PORT;
  if (explicit === undefined || explicit === "") return allocateFreePort();
  const port = Number(explicit);
  check(
    Number.isInteger(port) && port >= 1 && port <= 65535,
    "AVENGINE_ANIMATOR_AIFLOW_TEST_PORT must be an integer 1..65535",
  );
  return Promise.resolve(port);
}
async function sha256(path) {
  const bytes = await readFile(path);
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(bytes).digest("hex");
}
function pngSize(bytes, name) {
  check(
    bytes.length > 24 && bytes.subarray(1, 4).toString("latin1") === "PNG",
    `${name} is not a PNG`,
  );
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}
function withTimeout(promise, ms, message) {
  let timer;
  try {
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Minimal JSON-RPC over the real stdio MCP server. Text and image content are
// measured separately; image payloads are only ever handed to a file.
function spawnMcp({ binary, port, origin, secret }) {
  const pending = new Map();
  let nextId = 1;
  let leftover = "";
  let stderrText = "";
  const stderrWaiters = [];
  const child = spawn(binary, [], {
    env: {
      ...process.env,
      AVENGINE_ANIMATOR_MCP_BRIDGE: "1",
      AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN: origin,
      AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET: secret,
      AVENGINE_ANIMATOR_MCP_BRIDGE_PORT: String(port),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const exit = new Promise((resolveExit, rejectExit) => {
    child.once("error", rejectExit);
    child.once("exit", (code, signal) => {
      for (const [, waiter] of pending)
        waiter.reject(Error(`MCP exited early (${code}, ${signal})`));
      pending.clear();
      resolveExit({ code, signal });
    });
  });
  child.stderr.on("data", (chunk) => {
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
    leftover += chunk.toString("utf8");
    let index = leftover.indexOf("\n");
    while (index !== -1) {
      const line = leftover.slice(0, index);
      leftover = leftover.slice(index + 1);
      index = leftover.indexOf("\n");
      if (line.trim() === "") continue;
      const message = JSON.parse(line);
      const waiter = pending.get(message.id);
      if (waiter) {
        pending.delete(message.id);
        waiter.resolve(message);
      }
    }
  });
  function waitStderr(regex, timeoutMs = 8000) {
    const existing = regex.exec(stderrText);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolveMatch, rejectMatch) => {
      const waiter = { regex, resolve: resolveMatch };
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
    return new Promise((resolveResponse, rejectResponse) => {
      pending.set(id, { resolve: resolveResponse, reject: rejectResponse });
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
      );
    });
  }
  function notify(method, params) {
    const message = { jsonrpc: "2.0", method };
    if (params !== undefined) message.params = params;
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  const metrics = [];
  async function callTool(name, args) {
    const response = await requestRaw("tools/call", {
      name,
      arguments: args,
    });
    check(!response.error, `${name} JSON-RPC error: ${JSON.stringify(response.error)}`);
    const result = response.result;
    check(
      result && Array.isArray(result.content) && typeof result.isError === "boolean",
      `${name} returned a compatible MCP result`,
    );
    const textItem = result.content.find(
      (item) => item && item.type === "text" && typeof item.text === "string",
    );
    check(textItem, `${name} returned text content`);
    const textBytes = result.content
      .filter((item) => item && item.type === "text")
      .reduce((total, item) => total + item.text.length, 0);
    const imageBase64Bytes = result.content
      .filter((item) => item && item.type === "image")
      .reduce((total, item) => total + (item.data?.length ?? 0), 0);
    metrics.push({ tool: name, textBytes, imageBase64Bytes });
    return {
      result,
      envelope: JSON.parse(textItem.text),
      textBytes,
      imageBase64Bytes,
    };
  }
  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.stdin.end();
    child.kill("SIGTERM");
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }, 1000);
    await exit.catch(() => undefined);
    clearTimeout(timer);
  }
  return {
    exit,
    waitStderr,
    requestRaw,
    notify,
    callTool,
    metrics,
    stderr: () => stderrText,
    stop,
  };
}

const secret = randomBytes(32).toString("hex");
const passes = [];
const pass = (message) => {
  passes.push(message);
  console.log(`PASS ${message}`);
};
const captures = [];
const byteMetrics = [];
let vite;
let browser;
let page;
let mcp;
let failure = null;
let pkgPin = null;

try {
  if (!mcpBinary) {
    throw Error(
      "Set AVENGINE_ANIMATOR_MCP_BIN or CARGO_TARGET_DIR for the real stdio MCP binary",
    );
  }
  await access(mcpBinary);
  await access(join(editorRoot, "index.html"));
  await access(join(editorRoot, "src/main.tsx"));
  await access(join(pkgDir, "avengine_animator_wasm.js"));
  await access(join(pkgDir, "avengine_animator_wasm_bg.wasm"));
  pkgPin = await sha256(join(pkgDir, "avengine_animator_wasm_bg.wasm"));
  const wanted = process.env.AVENGINE_ANIMATOR_PKG_SHA256;
  if (wanted) check(pkgPin.startsWith(wanted), `pkg wasm ${pkgPin} does not start with ${wanted}`);
  if (!process.env.CHROMIUM_PATH)
    throw Error("Set CHROMIUM_PATH to a Chromium/headless shell executable");

  // Serve the pinned HEAD editor copy. The app, not a test page, is what loads.
  const vitePort = await allocateFreePort();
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

  const bridgePort = await primaryPort();
  mcp = spawnMcp({
    binary: mcpBinary,
    port: bridgePort,
    origin,
    secret,
  });
  const discovery = await withTimeout(
    mcp.waitStderr(
      /avengine-animator-mcp: bridge listening on ws:\/\/127\.0\.0\.1:(\d+)\/mcp/,
    ),
    8000,
    "MCP bridge discovery line timed out",
  );
  check(Number(discovery[1]) === bridgePort, "MCP listened on the assigned loopback port");

  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-swiftshader"],
  });
  const pageErrors = [];
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(message.text());
  });
  page.setDefaultTimeout(12000);

  await page.goto(origin + "/");
  await page.locator(".stage canvas").waitFor();

  // Authenticate the real Connection popover, exactly like a person would.
  await page.getByRole("button", { name: /^MCP/ }).click();
  const portInput = page.getByLabel("MCP port");
  if (!(await portInput.isVisible().catch(() => false)))
    await page
      .locator("#mcp-panel")
      .evaluate((panel) => panel.showPopover?.());
  await portInput.fill(String(bridgePort));
  await page.getByLabel("MCP secret").fill(secret);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector(".connection")?.getAttribute("data-state") === "connected",
    null,
    { timeout: 12000 },
  );
  check(
    (await page.locator(".connection").getAttribute("data-state")) === "connected",
    "production Connection popover authenticated",
  );
  // Leave the editor in the state a person would: connected, panel closed.
  await page.keyboard.press("Escape");
  pass(`production editor authenticated through the Connection popover on ${origin}`);

  const init = await mcp.requestRaw("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "aiflow-e2e", version: "0.1.0" },
  });
  check(init.result?.serverInfo?.name === "avengine-animator-mcp", "MCP initialize");
  mcp.notify("notifications/initialized");
  const listed = await mcp.requestRaw("tools/list", {});
  const names = listed.result.tools.map((tool) => tool.name);
  check(
    names.length === EXPECTED_TOOLS.length &&
      EXPECTED_TOOLS.every((name) => names.includes(name)),
    `tools/list missing entries: ${names.join(",")}`,
  );
  pass("real stdio MCP server advertises the eleven authoring tools");

  async function clipLabels() {
    return await page.locator('select[aria-label="Clip"] option').allTextContents();
  }
  async function waitClipLabels(expect) {
    await page.waitForFunction(
      (wanted) => {
        const options = Array.from(
          document.querySelectorAll('select[aria-label="Clip"] option'),
        ).map((option) => option.textContent);
        return wanted.every((label) => options.includes(label));
      },
      expect,
      { timeout: 8000 },
    );
    return await clipLabels();
  }
  async function inspect() {
    const inspected = await mcp.callTool("animator_inspect", { mode: "summary" });
    check(inspected.envelope.ok === true, "inspect summary failed");
    return inspected.envelope;
  }
  async function screenshot(name) {
    const path = join(captureDir, name);
    await page.screenshot({ path });
    const bytes = await readFile(path);
    const size = pngSize(bytes, name);
    captures.push({ name, source: "page", bytes: bytes.length, ...size });
    console.log(`CAPTURE ${name} ${size.width}x${size.height} ${bytes.length}B`);
  }
  async function savePreview(name, preview, clip) {
    check(
      preview.result.isError === false &&
        preview.envelope.ok === true &&
        preview.envelope.clip === undefined &&
        Array.isArray(preview.envelope.times_s) &&
        preview.result.content.some(
          (item) => item.type === "image" && item.mimeType === "image/png",
        ),
      `preview ${clip} did not return PNG content: ${JSON.stringify(preview.envelope)}`,
    );
    const image = preview.result.content.find((item) => item.type === "image");
    const path = join(captureDir, name);
    const bytes = Buffer.from(image.data, "base64");
    await writeFile(path, bytes);
    const size = pngSize(bytes, name);
    captures.push({ name, source: "mcp-preview", bytes: bytes.length, ...size });
    console.log(
      `CAPTURE ${name} ${size.width}x${size.height} ${bytes.length}B (preview ${clip})`,
    );
  }

  const start = await inspect();
  check(start.revision === 0, `expected revision 0, got ${start.revision}`);
  check(
    start.summary.clip_ids.length === 1 && start.summary.clip_ids[0] === "wave",
    `expected only wave, got ${start.summary.clip_ids.join(",")}`,
  );
  const originalLabels = await clipLabels();
  check(
    originalLabels.length === 1 && originalLabels[0] === "Wave",
    `production editor initial clip list: ${originalLabels.join(",")}`,
  );
  pass("production editor is loaded with Orbit Wave at revision 0");
  await screenshot("01-orbit-before.png");

  // Breathing on Orbit through the real MCP authoring tool.
  const breath = await mcp.callTool("animator_generate", {
    base_revision: 0,
    kind: "breathing",
    request: BREATHING,
  });
  check(
    breath.result.isError === false &&
      breath.envelope.ok === true &&
      breath.envelope.revision === 1 &&
      breath.envelope.clip === BREATHING.clip &&
      breath.envelope.kind === "breathing" &&
      breath.envelope.name === BREATHING.name &&
      breath.envelope.looping === true &&
      breath.envelope.document === undefined,
    `generate breathing: ${JSON.stringify(breath.envelope)}`,
  );
  const breathLabels = await waitClipLabels(["AI Breath"]);
  check(
    breathLabels.length === 2 && breathLabels.includes("AI Breath"),
    `UI did not refresh with AI Breath: ${breathLabels.join(",")}`,
  );
  const breathInspect = await inspect();
  check(
    breathInspect.revision === 1 &&
      breathInspect.summary.clip_ids.includes(BREATHING.clip),
    "inspect sees generated breathing clip",
  );
  pass("animator_generate breathing refreshed the production clip list to revision 1");
  await screenshot("02-after-breathing.png");

  const breathPreview = await mcp.callTool("animator_preview", {
    clip: BREATHING.clip,
    skin: "orbit",
    times_s: [0, 0.55, 1.1],
    cell_width: 128,
    cell_height: 128,
    columns: 3,
    bones: true,
  });
  check(
    breathPreview.envelope.ok === true &&
      breathPreview.envelope.revision === 1 &&
      JSON.stringify(breathPreview.envelope.times_s) ===
        JSON.stringify([0, 0.55, 1.1]),
    "preview breathing envelope",
  );
  await savePreview("breath-contact.png", breathPreview, BREATHING.clip);
  pass("animator_preview rendered an explicit contact sheet for the generated breathing clip");

  const breathAnalyze = await mcp.callTool("animator_analyze", {
    clip: BREATHING.clip,
    skin: "orbit",
    sample_count: 9,
    base_revision: 1,
  });
  check(
    breathAnalyze.result.isError === false &&
      breathAnalyze.envelope.ok === true &&
      breathAnalyze.envelope.revision === 1 &&
      breathAnalyze.envelope.summary?.clip === BREATHING.clip &&
      breathAnalyze.envelope.summary?.looping === true &&
      breathAnalyze.envelope.summary?.duration_s === BREATHING.duration_s,
    `analyze breathing: ${JSON.stringify(breathAnalyze.envelope)}`,
  );
  pass("animator_analyze reports the generated breathing clip as a looping motion");

  // Walk cycle on the same Orbit document, one revision.
  const walk = await mcp.callTool("animator_generate", {
    base_revision: 1,
    kind: "walk_cycle",
    request: WALK,
  });
  check(
    walk.result.isError === false &&
      walk.envelope.ok === true &&
      walk.envelope.revision === 2 &&
      walk.envelope.clip === WALK.clip &&
      walk.envelope.kind === "walk_cycle" &&
      walk.envelope.name === WALK.name &&
      walk.envelope.track_count === 5 &&
      walk.envelope.document === undefined,
    `generate walk: ${JSON.stringify(walk.envelope)}`,
  );
  const walkLabels = await waitClipLabels(["AI Breath", "AI Walk"]);
  check(
    walkLabels.length === 3 && walkLabels.includes("AI Walk"),
    `UI did not refresh with AI Walk: ${walkLabels.join(",")}`,
  );
  pass("animator_generate walk cycle refreshed the production clip list to revision 2");
  await screenshot("03-after-walk.png");

  const walkPreview = await mcp.callTool("animator_preview", {
    clip: WALK.clip,
    skin: "orbit",
    times_s: [0, 0.3, 0.6, 0.9],
    cell_width: 96,
    cell_height: 96,
    columns: 2,
    bones: true,
  });
  check(
    walkPreview.envelope.ok === true &&
      walkPreview.envelope.revision === 2 &&
      JSON.stringify(walkPreview.envelope.times_s) ===
        JSON.stringify([0, 0.3, 0.6, 0.9]),
    "preview walk envelope",
  );
  await savePreview("walk-contact.png", walkPreview, WALK.clip);
  pass("animator_preview rendered an explicit contact sheet for the generated walk clip");

  const walkAnalyze = await mcp.callTool("animator_analyze", {
    clip: WALK.clip,
    skin: "orbit",
    sample_count: 9,
  });
  check(
    walkAnalyze.result.isError === false &&
      walkAnalyze.envelope.ok === true &&
      walkAnalyze.envelope.revision === 2 &&
      walkAnalyze.envelope.summary?.clip === WALK.clip &&
      walkAnalyze.envelope.summary?.looping === true &&
      walkAnalyze.envelope.summary?.duration_s === WALK.duration_s,
    `analyze walk: ${JSON.stringify(walkAnalyze.envelope)}`,
  );
  pass("animator_analyze reports the generated walk cycle as a looping motion");

  const exported = await mcp.callTool("animator_export", { format: "ron" });
  check(
    exported.result.isError === false &&
      exported.envelope.ok === true &&
      exported.envelope.revision === 2 &&
      exported.envelope.format === "ron" &&
      typeof exported.envelope.document === "string" &&
      exported.envelope.document.includes(BREATHING.clip) &&
      exported.envelope.document.includes(WALK.clip),
    `export RON did not contain both generated clips: ${JSON.stringify(exported.envelope)}`,
  );
  const ronPath = join(captureDir, "authoring.ron");
  await writeFile(ronPath, exported.envelope.document);
  captures.push({
    name: "authoring.ron",
    source: "mcp-export",
    bytes: exported.envelope.document.length,
  });
  pass("animator_export returned RON containing both AI-authored clips");

  // Undo is one revision per generated clip and must be visible in the UI.
  const undoWalk = await mcp.callTool("animator_undo", { base_revision: 2 });
  check(
    undoWalk.result.isError === false &&
      undoWalk.envelope.ok === true &&
      undoWalk.envelope.revision === 3,
    `undo walk: ${JSON.stringify(undoWalk.envelope)}`,
  );
  const undoneLabels = await waitClipLabels(["AI Breath"]);
  await page.waitForFunction(
    () =>
      !Array.from(
        document.querySelectorAll('select[aria-label="Clip"] option'),
      ).some((option) => option.textContent === "AI Walk"),
    null,
    { timeout: 8000 },
  );
  check(
    (await clipLabels()).length === 2,
    "undo of walk did not refresh the production clip list",
  );
  pass("animator_undo removed the walk clip and refreshed the production clip list");

  const undoBreath = await mcp.callTool("animator_undo", { base_revision: 3 });
  check(
    undoBreath.result.isError === false &&
      undoBreath.envelope.ok === true &&
      undoBreath.envelope.revision === 4,
    `undo breath: ${JSON.stringify(undoBreath.envelope)}`,
  );
  await page.waitForFunction(
    () => {
      const options = Array.from(
        document.querySelectorAll('select[aria-label="Clip"] option'),
      ).map((option) => option.textContent);
      return options.length === 1 && options[0] === "Wave";
    },
    null,
    { timeout: 8000 },
  );
  const backToOriginal = await inspect();
  check(
    backToOriginal.revision === 4 &&
      backToOriginal.summary.clip_ids.length === 1 &&
      backToOriginal.summary.clip_ids[0] === "wave",
    "undo both clips returned the original Orbit document",
  );
  pass("two undos returned the production editor to the original Orbit document at revision 4");
  await screenshot("04-after-undo.png");

  // A stale authoring request must be rejected before generation and leave the
  // document, revision and production UI untouched.
  const stale = await mcp.callTool("animator_generate", {
    base_revision: 5,
    kind: "breathing",
    request: { ...BREATHING, clip: "aiflow_stale" },
  });
  check(
    stale.result.isError === true &&
      stale.envelope.ok === false &&
      stale.envelope.revision === 4 &&
      stale.envelope.error.code === "stale_revision" &&
      stale.envelope.error.expected === 5 &&
      stale.envelope.error.actual === 4,
    `stale generate: ${JSON.stringify(stale.envelope)}`,
  );
  const afterStale = await inspect();
  check(afterStale.revision === 4, "stale generate mutated the revision");
  const staleLabels = await clipLabels();
  check(
    staleLabels.length === 1 && staleLabels[0] === "Wave",
    `stale generate changed the UI: ${staleLabels.join(",")}`,
  );
  pass("stale animator_generate was rejected at revision 4 and the production UI stayed unchanged");
  await screenshot("05-stale-rejected.png");

  check(pageErrors.length === 0, `production editor page errors: ${pageErrors.join("; ")}`);

  // Response byte accounting, images kept separate and never printed.
  const totalText = mcp.metrics.reduce((n, entry) => n + entry.textBytes, 0);
  const totalImage = mcp.metrics.reduce(
    (n, entry) => n + entry.imageBase64Bytes,
    0,
  );
  for (const entry of mcp.metrics)
    byteMetrics.push({ ...entry, kind: "mcp-tool-response" });
  for (const entry of captures)
    byteMetrics.push({ name: entry.name, bytes: entry.bytes, kind: entry.source });
  const summary = {
    role: "aiflow",
    editor: editorRoot,
    pkgWasmSha256: pkgPin,
    head: process.env.AVENGINE_ANIMATOR_AIFLOW_HEAD ?? null,
    passes,
    captures: captures.map((entry) => ({
      name: entry.name,
      source: entry.source,
      bytes: entry.bytes,
      width: entry.width,
      height: entry.height,
    })),
    bytes: {
      mcpTextBytes: totalText,
      mcpImageBase64Bytes: totalImage,
      perTool: mcp.metrics,
      files: captures.map((entry) => ({
        name: entry.name,
        bytes: entry.bytes,
      })),
    },
  };
  await writeFile(
    join(captureDir, "aiflow-summary.json"),
    JSON.stringify(summary, null, 2),
  );
  console.log(
    `BYTES mcp-text=${totalText} mcp-image-base64=${totalImage} files=${captures.reduce((n, entry) => n + entry.bytes, 0)}`,
  );
  for (const entry of mcp.metrics)
    console.log(
      `BYTES ${entry.tool} text=${entry.textBytes} image-base64=${entry.imageBase64Bytes}`,
    );
  console.log(
    `PASS aiflow end-to-end: production editor + authenticated MCP authored breathing and walk on Orbit, previewed explicit clips, analyzed, exported RON, undid and rejected stale`,
  );
} catch (error) {
  failure = error;
} finally {
  await mcp?.stop().catch(() => undefined);
  await browser?.close().catch(() => undefined);
  await vite?.close().catch(() => undefined);
}

if (failure) {
  console.error(sanitize(failure.stack ?? failure.message ?? failure, secret));
  process.exitCode = 1;
}
