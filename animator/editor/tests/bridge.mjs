import { createServer } from "vite";
import { createRequire } from "node:module";
import { spawnServer } from "./mcp-process.mjs";
import { randomBytes } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const orbitText = await readFile(join(editorRoot, "demo/orbit.json"), "utf8");
const logDir =
  process.env.AVENGINE_ANIMATOR_BRIDGE_LOG_DIR ??
  join(tmpdir(), "avengine-animator-bridge");
const pkgDir = resolve(editorRoot, "../crates/wasm/pkg");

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
  "animator_select",
  "animator_patch",
  "animator_checkpoint",
  "animator_reach",
  "animator_variants",
  "animator_storyboard",
  "animator_preview",
  "animator_export_video",
  "animator_view",
  "animator_assets",
  "animator_library",
  "animator_screenshot",
];
const PREVIEW_PNG_BASE64 = "iVBORw0KGgo=";

function check(condition, message) {
  if (!condition) throw Error(message);
}

function closeTo(actual, expected, message) {
  check(
    typeof actual === "number" && Math.abs(actual - expected) < 1e-5,
    `${message}: expected ${expected}, got ${actual}`,
  );
}

function unique(values) {
  return [...new Set(values)];
}

function sanitize(text, secrets) {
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

function primaryPort() {
  const explicit = process.env.AVENGINE_ANIMATOR_MCP_BRIDGE_TEST_PORT;
  if (explicit === undefined || explicit === "") return allocateFreePort();
  const port = Number(explicit);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw Error(
      "AVENGINE_ANIMATOR_MCP_BRIDGE_TEST_PORT must be an integer 1..65535",
    );
  }
  return Promise.resolve(port);
}

const assertions = [];
function pass(message) {
  assertions.push(`PASS ${message}`);
  console.log(`PASS ${message}`);
}

async function createVite() {
  const vitePort = await allocateFreePort();
  const server = await createServer({
    root: editorRoot,
    server: {
      host: "127.0.0.1",
      port: vitePort,
      strictPort: true,
      open: false,
      fs: { allow: [editorRoot, resolve(editorRoot, "..")] },
    },
  });
  await server.listen();
  const address = server.httpServer.address();
  const port = typeof address === "object" && address ? address.port : null;
  if (!port) throw Error("Vite did not report a loopback port");
  return { server, origin: `http://127.0.0.1:${port}`, port };
}

function spawnMcp({ port, origin, secret }) {
  const stdout = [];
  const stderr = [];
  let stdoutText = "";
  let stderrText = "";
  let leftover = "";
  const pending = new Map();
  let nextId = 1;
  const lineWaiters = [];
  const stderrWaiters = [];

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

  const exit = new Promise((resolveExit, rejectExit) => {
    child.once("error", rejectExit);
    child.once("exit", (code, signal) => {
      for (const [, waiter] of pending) {
        waiter.reject(
          Error(`MCP exited before response (code ${code}, signal ${signal})`),
        );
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
      for (const waiter of [...lineWaiters]) {
        waiter.reject(Error(`non-JSON MCP stdout line: ${line}`));
      }
      return;
    }
    for (const waiter of [...lineWaiters]) {
      if (message.id === waiter.id) {
        lineWaiters.splice(lineWaiters.indexOf(waiter), 1);
        waiter.resolve(message);
      }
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

  function waitStderr(regex, timeoutMs = 5000) {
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
    const response = await requestRaw("tools/call", {
      name,
      arguments: args,
    });
    if (response.error) return { rpcError: response.error };
    const result = response.result;
    if (name === "animator_preview") {
      check(
        result &&
          Array.isArray(result.content) &&
          result.content.length >= 1 &&
          typeof result.isError === "boolean",
        `tools/call ${name} returned a compatible result object`,
      );
    } else {
      check(
        result &&
          Array.isArray(result.content) &&
          result.content.length === 1 &&
          result.content[0].type === "text" &&
          typeof result.content[0].text === "string" &&
          typeof result.isError === "boolean",
        `tools/call ${name} returned a compatible result object`,
      );
    }
    const textItem = result.content.find(
      (item) => item && item.type === "text" && typeof item.text === "string",
    );
    check(textItem, `tools/call ${name} returned text content`);
    const envelope = JSON.parse(textItem.text);
    return { result, envelope };
  }

  return {
    child,
    exit,
    waitStderr,
    requestRaw,
    notify,
    callTool,
    logs() {
      return {
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      };
    },
    async endInput() {
      child.stdin.end();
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

async function withTimeout(promise, ms, message) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const secrets = [];
let vite;
let browser;
let phase1;
let phase2;
let page1;
let page2;
let assertionsLog = [];
let failure = null;

try {
  try {
    await access(join(pkgDir, "avengine_animator_wasm.js"));
    await access(join(pkgDir, "avengine_animator_wasm_bg.wasm"));
  } catch {
    throw Error(
      "Missing generated browser WASM package at animator/crates/wasm/pkg; " +
        "build it first with animator/crates/wasm/build.sh",
    );
  }
  if (!process.env.CHROMIUM_PATH) {
    throw Error("Set CHROMIUM_PATH to a Chromium/headless shell executable");
  }
  await mkdir(logDir, { recursive: true });

  const secret1 = randomBytes(32).toString("hex");
  const secret2 = randomBytes(32).toString("hex");
  secrets.push(secret1, secret2);

  vite = await createVite();
  const port1 = await primaryPort();
  const port2 = await allocateFreePort();
  phase1 = spawnMcp({
    port: port1,
    origin: vite.origin,
    secret: secret1,
  });
  const discovery1 = await withTimeout(
    phase1.waitStderr(
      /avengine-animator-mcp: bridge listening on ws:\/\/127\.0\.0\.1:(\d+)\/mcp/,
    ),
    8000,
    "MCP bridge discovery line timed out",
  );
  check(
    Number(discovery1[1]) === port1,
    `MCP bridge listened on assigned port ${port1}, reported ${discovery1[1]}`,
  );
  pass(`MCP bridge listening on isolated port ${port1} with origin ${vite.origin}`);

  // Chromium gates loopback WebSockets as Local Network Access, so the browser
  // peer cannot reach the bridge without a scoped exception. Mark only this
  // run's Vite origin and its two ephemeral bridge ports public; every other
  // browser security check stays on.
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: [
      "--enable-unsafe-swiftshader",
      `--ip-address-space-overrides=127.0.0.1:${vite.port}=public,127.0.0.1:${port1}=public,127.0.0.1:${port2}=public`,
    ],
  });
  const pageErrors = [];
  async function openPage() {
    const page = await browser.newPage();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") pageErrors.push(message.text());
    });
    await page.route("**/bridge-test.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><body></body>",
      }),
    );
    await page.goto(vite.origin + "/bridge-test.html");
    return page;
  }

  page1 = await openPage();
  const started = await page1.evaluate(
    async ({ text, port, secret }) => {
      const mod = await import("/tests/bridge.browser.ts");
      return await mod.start(text, port, secret);
    },
    { text: orbitText, port: port1, secret: secret1 },
  );
  check(started.revision === 0 && started.loaded, "browser session loaded Orbit at revision 0");
  check(started.value !== null, "browser initial frame sample exists");
  check(started.status?.state === "connected", "browser bridge authenticated and connected");
  check(started.url === `ws://127.0.0.1:${port1}/mcp`, "browser bridge URL uses explicit loopback port");
  pass(`browser bridge authenticated over ws://127.0.0.1:${port1}/mcp`);

  async function browserState() {
    return await page1.evaluate(async () => {
      const mod = await import("/tests/bridge.browser.ts");
      return mod.getState();
    });
  }
  async function setGuardMode(mode) {
    return await page1.evaluate(async (value) => {
      const mod = await import("/tests/bridge.browser.ts");
      return mod.setGuardMode(value);
    }, mode);
  }

  const initResponse = await phase1.requestRaw("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "bridge-browser-test", version: "0.1.0" },
  });
  check(initResponse.result?.serverInfo?.name === "avengine-animator-mcp", "MCP initialize server name");
  phase1.notify("notifications/initialized");
  const listResponse = await phase1.requestRaw("tools/list", {});
  const names = listResponse.result.tools.map((tool) => tool.name);
  check(
    names.length === EXPECTED_TOOLS.length &&
      EXPECTED_TOOLS.every((name) => names.includes(name)),
    `MCP bridge tools/list returns exactly twenty-one tools: ${names.join(",")}`,
  );
  pass(`MCP initialize and twenty-one bridge tools/list entries verified`);

  const initialSnapshot = await phase1.callTool("animator_inspect", {
    mode: "snapshot",
  });
  check(initialSnapshot.result.isError === false, "initial inspect snapshot is not an error");
  check(
    initialSnapshot.envelope.ok === true &&
      initialSnapshot.envelope.revision === 0 &&
      initialSnapshot.envelope.document.clips[0].id === "wave" &&
      Array.isArray(initialSnapshot.envelope.document.skeleton.nodes),
    "MCP inspect snapshot sees browser-loaded Orbit at revision 0",
  );

  const stateBeforeAnalyze = await browserState();
  const analyzeArgs = {
    clip: "wave",
    skin: "orbit",
    sample_count: 9,
    contact_windows: [
      { node: "forearm.R", start_s: 0, end_s: 1, max_slide_units: 0 },
    ],
    joint_limits: [{ node: "forearm.R", min_rad: -0.01, max_rad: 0.01 }],
  };
  const analyzeSummary = await phase1.callTool("animator_analyze", analyzeArgs);
  check(
    analyzeSummary.result.isError === false &&
      analyzeSummary.result.content.length === 1 &&
      analyzeSummary.envelope.ok === true &&
      analyzeSummary.envelope.revision === 0 &&
      analyzeSummary.envelope.report === undefined &&
      analyzeSummary.envelope.summary.clip === "wave" &&
      analyzeSummary.envelope.summary.looping === true &&
      analyzeSummary.envelope.summary.duration_s === 2 &&
      analyzeSummary.envelope.summary.sample_count === 9 &&
      analyzeSummary.envelope.summary.sample_dt_s === 0.25 &&
      analyzeSummary.envelope.summary.samples_evaluated === 11 &&
      analyzeSummary.envelope.summary.node_count === 12 &&
      analyzeSummary.envelope.summary.loop_gap_count === 12 &&
      analyzeSummary.envelope.summary.contact_count === 1 &&
      analyzeSummary.envelope.summary.contact_exceeded_count === 1 &&
      analyzeSummary.envelope.summary.max_contact_slide.node === "forearm.R" &&
      analyzeSummary.envelope.summary.max_contact_slide.exceeds_tolerance === true &&
      analyzeSummary.envelope.summary.max_contact_slide.max_slide_units > 0 &&
      analyzeSummary.envelope.summary.joint_limit_count === 1 &&
      analyzeSummary.envelope.summary.joint_limit_violated_count === 1 &&
      analyzeSummary.envelope.summary.max_joint_deviation.node === "forearm.R" &&
      analyzeSummary.envelope.summary.max_joint_deviation.violated === true &&
      analyzeSummary.envelope.summary.max_joint_deviation.max_deviation_rad > 0 &&
      analyzeSummary.envelope.summary.velocity_peak.units_per_s > 0 &&
      analyzeSummary.envelope.summary.acceleration_peak.units_per_s2 >= 0 &&
      analyzeSummary.envelope.summary.max_loop_gap.world_rotation_rad >= 0,
    `bridge analyze summary: ${JSON.stringify(analyzeSummary.envelope)}`,
  );
  const analyzeFull = await phase1.callTool("animator_analyze", {
    ...analyzeArgs,
    pose: null,
    base_revision: 0,
    mode: "full",
  });
  check(
    analyzeFull.result.isError === false &&
      analyzeFull.envelope.ok === true &&
      analyzeFull.envelope.revision === 0 &&
      analyzeFull.envelope.summary === undefined &&
      analyzeFull.envelope.report.clip === "wave" &&
      analyzeFull.envelope.report.nodes.length === 12 &&
      analyzeFull.envelope.report.samples_evaluated === 11 &&
      analyzeFull.envelope.report.nodes.find((node) => node.node === "head")
        ?.loop_gap !== null &&
      analyzeFull.envelope.report.contacts[0].node === "forearm.R" &&
      analyzeFull.envelope.report.contacts[0].tolerance_units === 0 &&
      analyzeFull.envelope.report.contacts[0].exceeds_tolerance === true &&
      analyzeFull.envelope.report.contacts[0].max_slide_units > 0 &&
      analyzeFull.envelope.report.joint_limits[0].node === "forearm.R" &&
      analyzeFull.envelope.report.joint_limits[0].violated === true &&
      analyzeFull.envelope.report.joint_limits[0].max_deviation_rad > 0 &&
      analyzeFull.envelope.report.joint_limits[0].worst_angle_rad > 0.01,
    `bridge analyze full: ${JSON.stringify(analyzeFull.envelope)}`,
  );
  for (const [label, args, code, expected] of [
    ["sample count", { clip: "wave", skin: "orbit", sample_count: 2 }, "motion_error", { kind: "invalid_sample_count", sample_count: 2, min_samples: 3, max_samples: 4096 }],
    [
      "sample budget",
      {
        clip: "wave",
        skin: "orbit",
        sample_count: 4095,
        contact_windows: [
          { node: "forearm.R", start_s: 0, end_s: 0.5, max_slide_units: null },
        ],
      },
      "motion_error",
      { kind: "sample_budget_exceeded", required_samples: 4097, max_samples: 4096 },
    ],
    [
      "contact window",
      {
        clip: "wave",
        skin: "orbit",
        sample_count: 3,
        contact_windows: [
          { node: "forearm.R", start_s: 1, end_s: 0.5, max_slide_units: 0 },
        ],
      },
      "motion_error",
      { kind: "invalid_contact_window", window_index: 0 },
    ],
    ["unknown clip", { clip: "missing", skin: "orbit", sample_count: 3 }, "motion_error", { kind: "unknown_clip", clip: "missing" }],
    ["stale revision", { clip: "wave", skin: "orbit", sample_count: 3, base_revision: 7 }, "stale_revision", { expected: 7, actual: 0 }],
    ["negative revision", { clip: "wave", skin: "orbit", sample_count: 3, base_revision: -1 }, "invalid_argument", {}],
    ["fractional revision", { clip: "wave", skin: "orbit", sample_count: 3, base_revision: 1.5 }, "invalid_argument", {}],
    ["unknown field", { clip: "wave", skin: "orbit", sample_count: 3, extra: true }, "parse_error", {}],
    ["invalid mode", { clip: "wave", skin: "orbit", sample_count: 3, mode: "verbose" }, "parse_error", {}],
  ]) {
    const failed = await phase1.callTool("animator_analyze", args);
    check(
      failed.result.isError === true &&
        failed.result.content.length === 1 &&
        failed.envelope.ok === false &&
        failed.envelope.revision === 0 &&
        failed.envelope.error.code === code &&
        Object.entries(expected).every(([key, value]) => failed.envelope.error[key] === value),
      `analyze ${label} error: ${JSON.stringify(failed.envelope)}`,
    );
  }
  const stateAfterAnalyze = await browserState();
  check(
    stateAfterAnalyze.revision === 0 &&
      stateAfterAnalyze.loaded === true &&
      stateAfterAnalyze.value === stateBeforeAnalyze.value &&
      stateAfterAnalyze.changes.length === stateBeforeAnalyze.changes.length &&
      JSON.stringify(stateAfterAnalyze.guardRequests) ===
        JSON.stringify(stateBeforeAnalyze.guardRequests),
    "analyze summary/full/errors leave browser revision, sample value, changes and guard state untouched",
  );
  pass("bridge analyze summary, full report, contact slip, joint violation, invalid samples and revision checks verified without mutation");

  const defaultPreview = await phase1.callTool("animator_preview", {
    times_s: [0, 0.25, 0.5, 0.75, 1],
  });
  check(
    defaultPreview.result.isError === false &&
      defaultPreview.envelope.ok === true &&
      defaultPreview.envelope.revision === 0 &&
      JSON.stringify(defaultPreview.envelope.times_s) ===
        JSON.stringify([0, 0.25, 0.5, 0.75, 1]),
    "preview default request returns revision/times text",
  );
  check(
    defaultPreview.result.content.length === 2 &&
      defaultPreview.result.content[0].type === "text" &&
      defaultPreview.result.content[1].type === "image" &&
      defaultPreview.result.content[1].mimeType === "image/png" &&
      defaultPreview.result.content[1].data === PREVIEW_PNG_BASE64,
    "preview result carries standard MCP PNG image content",
  );
  const previewState1 = await browserState();
  check(
    previewState1.previewRequests.length === 1 &&
      JSON.stringify(previewState1.previewRequests[0]) ===
        JSON.stringify({
          times_s: [0, 0.25, 0.5, 0.75, 1],
          cell_width: 256,
          cell_height: 256,
          columns: 4,
          bones: false,
        }),
    `preview callback got normalized defaults: ${JSON.stringify(previewState1.previewRequests[0])}`,
  );
  const explicitPreview = await phase1.callTool("animator_preview", {
    clip: "wave",
    skin: "orbit",
    times_s: [0, 0.5],
    cell_width: 128,
    cell_height: 64,
    columns: 3,
    bones: true,
  });
  check(
    explicitPreview.result.isError === false &&
      explicitPreview.envelope.revision === 0 &&
      JSON.stringify(explicitPreview.envelope.times_s) ===
        JSON.stringify([0, 0.5]),
    "preview explicit request returns revision/times text",
  );
  const previewState2 = await browserState();
  check(
    previewState2.previewRequests.length === 2 &&
      JSON.stringify(previewState2.previewRequests[1]) ===
        JSON.stringify({
          clip: "wave",
          skin: "orbit",
          times_s: [0, 0.5],
          cell_width: 128,
          cell_height: 64,
          columns: 3,
          bones: true,
        }),
    `preview callback got normalized explicit request: ${JSON.stringify(previewState2.previewRequests[1])}`,
  );
  const overlayPreview = await phase1.callTool("animator_preview", {
    frames: [0, 12],
    overlays: ["motion_path", "silhouette_balance"],
    node: "forearm.R",
    cell_width: 192,
    cell_height: 192,
    columns: 2,
  });
  check(
    overlayPreview.result.isError === false &&
      overlayPreview.envelope.ok === true &&
      JSON.stringify(overlayPreview.envelope.times_s) === JSON.stringify([0, 0.5]),
    "preview frames and overlays return derived revision/times text",
  );
  const previewState3 = await browserState();
  check(
    previewState3.previewRequests.length === 3 &&
      JSON.stringify(previewState3.previewRequests[2]) ===
        JSON.stringify({
          times_s: [0, 0.5],
          frames: [0, 12],
          cell_width: 192,
          cell_height: 192,
          columns: 2,
          bones: false,
          overlays: ["motion_path", "silhouette_balance"],
          node: "forearm.R",
        }),
    `preview callback got frames, overlays and node: ${JSON.stringify(previewState3.previewRequests[2])}`,
  );
  const invalidPreviews = [
    {},
    { times_s: [] },
    { times_s: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] },
    { times_s: [-1] },
    { times_s: [0], frames: [0] },
    { frames: [] },
    { frames: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] },
    { frames: [-1] },
    { frames: [0.5] },
    { frames: [1000001] },
    { times_s: [0], cell_width: 63 },
    { times_s: [0], cell_width: 513 },
    { times_s: [0], cell_width: 128.5 },
    { times_s: [0], cell_height: 63 },
    { times_s: [0], columns: 7 },
    { times_s: [0], columns: 0 },
    { times_s: [0], bones: "yes" },
    { times_s: [0], overlays: [] },
    { times_s: [0], overlays: ["unknown"] },
    { times_s: [0], overlays: ["bones", "bones"] },
    { times_s: [0], overlays: ["bones", "motion_path", "silhouette_balance", "balance", "speed_path"] },
    { times_s: [0], overlays: "bones" },
    { times_s: [0], node: "" },
    { times_s: [0], node: null },
    { times_s: [0], node: "x".repeat(129) },
    { times_s: [0], clip: null },
    { times_s: [0], extra: true },
  ];
  for (const invalidArgs of invalidPreviews) {
    const invalid = await phase1.callTool("animator_preview", invalidArgs);
    check(
      invalid.result.isError === true &&
        invalid.result.content.length === 1 &&
        invalid.envelope.ok === false &&
        invalid.envelope.revision === 0 &&
        invalid.envelope.error.code === "parse_error",
      `invalid preview args rejected: ${JSON.stringify(invalidArgs)} -> ${JSON.stringify(invalid.envelope)}`,
    );
  }
  const afterInvalidPreviews = await browserState();
  check(
    afterInvalidPreviews.previewRequests.length === 3,
    "invalid preview arguments never reached the callback",
  );
  pass("preview normalized defaults, explicit args, text plus PNG content and argument validation verified");

  for (const [mode, expectedMessage] of [
    ["throw", "preview failed: synthetic preview failure"],
    ["invalid", "preview returned invalid PNG base64"],
    ["nonpng", "preview returned invalid PNG base64"],
    ["oversize", "preview result exceeds bridge message limit"],
  ]) {
    await page1.evaluate(async (value) => {
      const mod = await import("/tests/bridge.browser.ts");
      return mod.setPreviewMode(value);
    }, mode);
    const failed = await phase1.callTool("animator_preview", { times_s: [0] });
    check(
      failed.result.isError === true &&
        failed.result.content.length === 1 &&
        failed.envelope.ok === false &&
        failed.envelope.revision === 0 &&
        failed.envelope.error.code === "invalid_argument" &&
        failed.envelope.error.message.includes(expectedMessage),
      `preview failure mode ${mode}: ${JSON.stringify(failed.envelope)}`,
    );
  }
  await page1.evaluate(async () => {
    const mod = await import("/tests/bridge.browser.ts");
    return mod.setPreviewMode("ok");
  });
  const okAgain = await phase1.callTool("animator_preview", { times_s: [0] });
  check(
    okAgain.result.isError === false &&
      okAgain.result.content[1].data === PREVIEW_PNG_BASE64 &&
      okAgain.envelope.revision === 0,
    "preview recovers after failure modes with revision unchanged",
  );
  pass("preview callback failures, invalid PNG results and oversized results rejected with revision preserved");

  const browserEdit = await page1.evaluate(async () => {
    const mod = await import("/tests/bridge.browser.ts");
    return mod.browserEdit(0, 0.5);
  });
  check(browserEdit.revision === 1, "browser edit revision 1");
  closeTo(browserEdit.value, 0.5, "browser edit value");

  const summaryAfterBrowserEdit = await phase1.callTool("animator_inspect", {});
  check(
    summaryAfterBrowserEdit.result.isError === false &&
      summaryAfterBrowserEdit.envelope.ok === true &&
      summaryAfterBrowserEdit.envelope.revision === 1 &&
      summaryAfterBrowserEdit.envelope.summary.clip_ids.includes("wave") &&
      summaryAfterBrowserEdit.envelope.document === undefined,
    "MCP inspect summary sees browser edit revision 1 compactly",
  );
  check(
    summaryAfterBrowserEdit.envelope.summary.node_count ===
      initialSnapshot.envelope.document.skeleton.nodes.length,
    "MCP inspect summary node count matches snapshot",
  );
  const sampleAfterBrowserEdit = await phase1.callTool("animator_sample", {
    clip: "wave",
    pose: null,
    skin: "orbit",
    time_s: 0.75,
  });
  check(
    sampleAfterBrowserEdit.result.isError === false &&
      sampleAfterBrowserEdit.envelope.ok === true &&
      sampleAfterBrowserEdit.envelope.revision === 1,
    "MCP sample sees browser edit at revision 1",
  );
  closeTo(
    sampleAfterBrowserEdit.envelope.sample.nodes.find(
      (node) => node.id === "forearm.R",
    )?.local.rotation_rad,
    0.5,
    "MCP sample observes browser-edited rotation",
  );
  const filteredSample = await phase1.callTool("animator_sample", {
    clip: "wave",
    skin: "orbit",
    time_s: 0.75,
    nodes: ["forearm.R"],
  });
  check(
    filteredSample.envelope.ok === true &&
      filteredSample.envelope.sample.nodes.length === 1 &&
      filteredSample.envelope.sample.nodes[0].id === "forearm.R",
    "MCP sample nodes filter keeps document order and selected node",
  );
  const unknownSampleNode = await phase1.callTool("animator_sample", {
    clip: "wave",
    skin: "orbit",
    time_s: 0.75,
    nodes: ["missing.node"],
  });
  check(
    unknownSampleNode.result.isError === true &&
      unknownSampleNode.envelope.error.code === "unknown_id" &&
      unknownSampleNode.envelope.revision === 1,
    "MCP sample unknown node returns unknown_id at revision 1",
  );
  pass("browser edit visible via MCP inspect summary and sample at revision 1");

  const mcpEdit = await phase1.callTool("animator_apply", {
    base_revision: 1,
    command: {
      type: "set_keyframe",
      clip: "wave",
      node: "forearm.R",
      channel: "rotation",
      time_s: 0.75,
      value: 0.7,
      interpolation: { mode: "linear" },
    },
  });
  check(
    mcpEdit.result.isError === false &&
      mcpEdit.envelope.ok === true &&
      mcpEdit.envelope.revision === 2,
    "MCP apply set_keyframe commits revision 2",
  );
  const afterMcpEdit = await browserState();
  check(afterMcpEdit.revision === 2, "browser session revision 2 after MCP edit");
  closeTo(afterMcpEdit.value, 0.7, "browser observes MCP-edited rotation");
  check(
    afterMcpEdit.changes.some((event) => event.type === "apply" && event.revision === 2),
    "onChange fired for MCP apply revision 2",
  );
  pass("MCP edit visible via browser session and onChange at revision 2");

  const undo = await phase1.callTool("animator_undo", { base_revision: 2 });
  check(
    undo.result.isError === false && undo.envelope.ok === true && undo.envelope.revision === 3,
    "MCP undo commits revision 3",
  );
  const afterUndo = await browserState();
  check(afterUndo.revision === 3, "browser session revision 3 after undo");
  closeTo(afterUndo.value, 0.5, "browser observes undo restored rotation");
  check(
    afterUndo.changes.some((event) => event.type === "undo" && event.revision === 3),
    "onChange fired for undo revision 3",
  );
  const redo = await phase1.callTool("animator_redo", { base_revision: 3 });
  check(
    redo.result.isError === false && redo.envelope.ok === true && redo.envelope.revision === 4,
    "MCP redo commits revision 4",
  );
  const afterRedo = await browserState();
  check(afterRedo.revision === 4, "browser session revision 4 after redo");
  closeTo(afterRedo.value, 0.7, "browser observes redo rotation");
  check(
    afterRedo.changes.some((event) => event.type === "redo" && event.revision === 4),
    "onChange fired for redo revision 4",
  );
  pass("MCP undo and redo update browser session and onChange through revision 4");

  const stale = await phase1.callTool("animator_apply", {
    base_revision: 2,
    command: {
      type: "set_keyframe",
      clip: "wave",
      node: "forearm.R",
      channel: "rotation",
      time_s: 0.75,
      value: 0.9,
      interpolation: { mode: "linear" },
    },
  });
  check(
    stale.result.isError === true &&
      stale.envelope.ok === false &&
      stale.envelope.error.code === "stale_revision" &&
      stale.envelope.revision === 4 &&
      stale.envelope.error.expected === 2 &&
      stale.envelope.error.actual === 4,
    "stale MCP edit returns stale_revision revision 4 expected 2 actual 4",
  );
  const afterStale = await browserState();
  check(afterStale.revision === 4, "stale edit leaves browser revision 4");
  closeTo(afterStale.value, 0.7, "stale edit leaves browser rotation 0.7");

  const invalidBatch = await phase1.callTool("animator_apply", {
    base_revision: 4,
    commands: [
      {
        type: "set_keyframe",
        clip: "wave",
        node: "forearm.R",
        channel: "rotation",
        time_s: 0.75,
        value: 0.1,
        interpolation: { mode: "linear" },
      },
      {
        type: "remove_keyframe",
        clip: "wave",
        node: "missing.node",
        channel: "rotation",
        time_s: 9.5,
      },
    ],
  });
  check(
    invalidBatch.result.isError === true &&
      invalidBatch.envelope.ok === false &&
      invalidBatch.envelope.error.code === "unknown_id" &&
      invalidBatch.envelope.revision === 4,
    "invalid batch returns unknown_id at unchanged revision 4",
  );
  const afterInvalidBatch = await browserState();
  check(afterInvalidBatch.revision === 4, "invalid batch leaves browser revision 4");
  closeTo(afterInvalidBatch.value, 0.7, "invalid batch rolls back browser rotation");
  pass("stale revision and invalid atomic batch preserve revision 4 and rotation 0.7");

  const exportedRon = await phase1.callTool("animator_export", { format: "ron" });
  check(
    exportedRon.result.isError === false &&
      exportedRon.envelope.ok === true &&
      exportedRon.envelope.revision === 4 &&
      exportedRon.envelope.format === "ron" &&
      exportedRon.envelope.document.includes("time_s: 0.75"),
    "MCP export RON returns revision 4 content with edited key",
  );
  const exportedJson = await phase1.callTool("animator_export", {});
  check(
    exportedJson.result.isError === false &&
      exportedJson.envelope.ok === true &&
      exportedJson.envelope.revision === 4 &&
      exportedJson.envelope.format === "json" &&
      JSON.parse(exportedJson.envelope.document).schema_version === 1,
    "MCP export JSON returns compact revision 4 envelope",
  );
  pass("MCP export RON and JSON verified at revision 4");

  check(afterInvalidBatch.dirty, "browser session is dirty before guarded open");
  const rejectedOpen = await phase1.callTool("animator_open", {
    content: orbitText,
  });
  check(
    rejectedOpen.result.isError === true &&
      rejectedOpen.envelope.ok === false &&
      rejectedOpen.envelope.error.code === "invalid_argument" &&
      rejectedOpen.envelope.error.message.includes("open rejected") &&
      rejectedOpen.envelope.revision === 4,
    "dirty open rejection returns invalid_argument at revision 4",
  );
  const afterRejectedOpen = await browserState();
  check(afterRejectedOpen.revision === 4, "dirty open rejection preserves revision 4");
  closeTo(afterRejectedOpen.value, 0.7, "dirty open rejection preserves edited rotation");
  check(
    afterRejectedOpen.guardRequests.length === 1 &&
      afterRejectedOpen.guardRequests[0].format === "json" &&
      afterRejectedOpen.guardRequests[0].contentLength === orbitText.length &&
      afterRejectedOpen.guardRequests[0].revision === 4,
    "guardOpen callback saw the replacement at revision 4",
  );
  pass("dirty replacement rejected by guardOpen with revision 4 and edits preserved");

  await setGuardMode("allow");
  const approvedOpen = await phase1.callTool("animator_open", {
    content: orbitText,
  });
  check(
    approvedOpen.result.isError === false &&
      approvedOpen.envelope.ok === true &&
      approvedOpen.envelope.revision === 0 &&
      approvedOpen.envelope.format === "json" &&
      approvedOpen.envelope.summary.schema_version === 1 &&
      approvedOpen.envelope.summary.clip_ids.includes("wave") &&
      approvedOpen.envelope.document === undefined,
    "approved MCP open resets revision 0 with compact JSON summary",
  );
  const afterApprovedOpen = await browserState();
  check(afterApprovedOpen.revision === 0, "browser revision 0 after approved open");
  check(afterApprovedOpen.value !== 0.7, "approved open replaced edited document");
  check(
    afterApprovedOpen.changes.some(
      (event) => event.type === "open" && event.revision === 0 && event.format === "json",
    ),
    "onChange fired for approved open revision 0",
  );
  const ronOpen = await phase1.callTool("animator_open", {
    content: exportedRon.envelope.document,
  });
  check(
    ronOpen.result.isError === false &&
      ronOpen.envelope.ok === true &&
      ronOpen.envelope.revision === 0 &&
      ronOpen.envelope.format === "ron" &&
      ronOpen.envelope.summary.clip_ids.includes("wave"),
    "approved MCP open detects RON content and resets revision 0",
  );
  const afterRonOpen = await browserState();
  check(
    afterRonOpen.revision === 0 &&
      afterRonOpen.guardRequests.length === 3 &&
      afterRonOpen.changes.some(
        (event) => event.type === "open" && event.revision === 0 && event.format === "ron",
      ),
    "RON open updates browser revision 0 and calls onChange",
  );
  pass("approved MCP open of JSON and RON resets revision 0 and refreshes browser");

  const easing = {
    control1: { x: 0.37, y: 0 },
    control2: { x: 0.63, y: 1 },
  };
  const breathingRequest = {
    clip: "breath_loop",
    name: "Breathing Loop",
    torso: "pelvis",
    duration_s: 2,
    torso_translation_units: { x: 0, y: 0.5 },
    torso_rotation_rad: 0.25,
    easing,
  };
  const walkRequest = {
    clip: "walk_loop",
    name: "Walk Loop",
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
    easing,
  };
  const beforeGenerate = await browserState();
  check(
    beforeGenerate.revision === 0 && beforeGenerate.loaded,
    "browser session loaded at revision 0 before generate",
  );

  const breathingGenerate = await phase1.callTool("animator_generate", {
    base_revision: 0,
    kind: "breathing",
    request: breathingRequest,
  });
  check(
    breathingGenerate.result.isError === false &&
      breathingGenerate.result.content.length === 1 &&
      breathingGenerate.envelope.ok === true &&
      breathingGenerate.envelope.revision === 1 &&
      breathingGenerate.envelope.clip === "breath_loop" &&
      breathingGenerate.envelope.kind === "breathing" &&
      breathingGenerate.envelope.name === "Breathing Loop" &&
      breathingGenerate.envelope.duration_s === 2 &&
      breathingGenerate.envelope.looping === true &&
      JSON.stringify(breathingGenerate.envelope.node_ids) ===
        JSON.stringify(["pelvis"]) &&
      breathingGenerate.envelope.track_count === 1 &&
      breathingGenerate.envelope.key_count === 6 &&
      breathingGenerate.envelope.document === undefined,
    `bridge generate breathing: ${JSON.stringify(breathingGenerate.envelope)}`,
  );
  const afterBreathingGenerate = await browserState();
  check(
    afterBreathingGenerate.revision === 1 &&
      afterBreathingGenerate.changes.some(
        (event) => event.type === "apply" && event.revision === 1,
      ),
    "browser session saw generated breathing clip at revision 1 via onChange",
  );
  const breathingInspect = await phase1.callTool("animator_inspect", {});
  check(
    breathingInspect.envelope.ok === true &&
      breathingInspect.envelope.revision === 1 &&
      breathingInspect.envelope.summary.clip_ids.includes("wave") &&
      breathingInspect.envelope.summary.clip_ids.includes("breath_loop"),
    "inspect summary sees inserted breathing clip at revision 1",
  );
  const breathingSample = await phase1.callTool("animator_sample", {
    clip: "breath_loop",
    pose: null,
    skin: "orbit",
    time_s: 1,
  });
  const restPelvisSample = await phase1.callTool("animator_sample", {
    clip: "wave",
    pose: null,
    skin: "orbit",
    time_s: 0.5,
  });
  const breathingPelvis = breathingSample.envelope.sample?.nodes.find(
    (node) => node.id === "pelvis",
  );
  const restPelvis = restPelvisSample.envelope.sample?.nodes.find(
    (node) => node.id === "pelvis",
  );
  check(
    breathingSample.result.isError === false &&
      breathingSample.envelope.ok === true &&
      breathingSample.envelope.revision === 1 &&
      breathingSample.envelope.sample.nodes.length === 12 &&
      typeof breathingPelvis?.local.translation.y === "number" &&
      typeof restPelvis?.local.translation.y === "number",
    "MCP sample observes the inserted breathing clip",
  );
  closeTo(
    breathingPelvis.local.translation.y - restPelvis.local.translation.y,
    0.5,
    "sampled breathing pelvis peak offset",
  );

  const walkGenerate = await phase1.callTool("animator_generate", {
    base_revision: 1,
    kind: "walk_cycle",
    request: walkRequest,
  });
  check(
    walkGenerate.result.isError === false &&
      walkGenerate.envelope.ok === true &&
      walkGenerate.envelope.revision === 2 &&
      walkGenerate.envelope.clip === "walk_loop" &&
      walkGenerate.envelope.kind === "walk_cycle" &&
      walkGenerate.envelope.name === "Walk Loop" &&
      walkGenerate.envelope.duration_s === 1.2 &&
      walkGenerate.envelope.looping === true &&
      JSON.stringify(walkGenerate.envelope.node_ids) ===
        JSON.stringify([
          "thigh.L",
          "thigh.R",
          "upper_arm.L",
          "upper_arm.R",
          "pelvis",
        ]) &&
      walkGenerate.envelope.track_count === 5 &&
      walkGenerate.envelope.key_count === 15 &&
      walkGenerate.envelope.document === undefined,
    `bridge generate walk cycle: ${JSON.stringify(walkGenerate.envelope)}`,
  );
  const afterWalkGenerate = await browserState();
  check(
    afterWalkGenerate.revision === 2 &&
      afterWalkGenerate.changes.some(
        (event) => event.type === "apply" && event.revision === 2,
      ),
    "browser session saw generated walk clip at revision 2 via onChange",
  );
  pass("animator_generate inserted breathing and walk clips as single revisions visible in the session");

  const unchangedSnapshot = await phase1.callTool("animator_inspect", {
    mode: "snapshot",
  });
  check(
    unchangedSnapshot.envelope.ok === true &&
      unchangedSnapshot.envelope.revision === 2 &&
      unchangedSnapshot.envelope.document.clips.length === 3,
    "snapshot before generate rejections is at revision 2 with three clips",
  );
  const failureCases = [
    [
      "stale",
      { base_revision: 1, kind: "breathing", request: breathingRequest },
      "stale_revision",
      { expected: 1, actual: 2 },
    ],
    [
      "nested base_revision",
      {
        base_revision: 2,
        kind: "breathing",
        request: { ...breathingRequest, clip: "breath_nested", base_revision: 2 },
      },
      "parse_error",
      {},
    ],
    [
      "unknown kind",
      { base_revision: 2, kind: "jump", request: {} },
      "parse_error",
      {},
    ],
    [
      "missing request",
      { base_revision: 2, kind: "breathing" },
      "parse_error",
      {},
    ],
    [
      "unknown request field",
      {
        base_revision: 2,
        kind: "breathing",
        request: { ...breathingRequest, clip: "breath_extra", unexpected_field: true },
      },
      "parse_error",
      {},
    ],
    [
      "clip collision",
      { base_revision: 2, kind: "breathing", request: { ...breathingRequest, clip: "wave" } },
      "procedural_error",
      { kind: "duplicate_clip", clip: "wave" },
    ],
    [
      "unknown binding",
      {
        base_revision: 2,
        kind: "breathing",
        request: { ...breathingRequest, clip: "breath_unknown", torso: "missing_torso" },
      },
      "procedural_error",
      { kind: "unknown_binding_node", role: "torso", node: "missing_torso" },
    ],
    [
      "duplicate binding",
      {
        base_revision: 2,
        kind: "walk_cycle",
        request: {
          ...walkRequest,
          clip: "walk_duplicate",
          bindings: { ...walkRequest.bindings, right_leg: "thigh.L" },
        },
      },
      "procedural_error",
      { kind: "duplicate_binding", first: "left_leg", second: "right_leg", node: "thigh.L" },
    ],
    [
      "torso bob without binding",
      {
        base_revision: 2,
        kind: "walk_cycle",
        request: {
          ...walkRequest,
          clip: "walk_bob",
          bindings: { ...walkRequest.bindings, torso: null },
        },
      },
      "procedural_error",
      { kind: "torso_bob_without_binding" },
    ],
    [
      "invalid easing",
      {
        base_revision: 2,
        kind: "breathing",
        request: {
          ...breathingRequest,
          clip: "breath_easing",
          easing: { control1: { x: 1.5, y: 0 }, control2: { x: 0.63, y: 1 } },
        },
      },
      "procedural_error",
      { kind: "invalid_easing", parameter: "easing.control1.x" },
    ],
    [
      "out of range swing",
      {
        base_revision: 2,
        kind: "walk_cycle",
        request: { ...walkRequest, clip: "walk_range", leg_swing_rad: 4 },
      },
      "procedural_error",
      { kind: "parameter_out_of_range", parameter: "leg_swing_rad", value: 4 },
    ],
  ];
  for (const [label, args, code, expected] of failureCases) {
    const failed = await phase1.callTool("animator_generate", args);
    check(
      failed.result.isError === true &&
        failed.result.content.length === 1 &&
        failed.envelope.ok === false &&
        failed.envelope.revision === 2 &&
        failed.envelope.error.code === code &&
        Object.entries(expected).every(
          ([key, value]) => failed.envelope.error[key] === value,
        ),
      `generate ${label} error: ${JSON.stringify(failed.envelope)}`,
    );
  }
  const afterGenerateFailures = await phase1.callTool("animator_inspect", {
    mode: "snapshot",
  });
  check(
    afterGenerateFailures.envelope.ok === true &&
      afterGenerateFailures.envelope.revision === 2 &&
      JSON.stringify(afterGenerateFailures.envelope.document) ===
        JSON.stringify(unchangedSnapshot.envelope.document),
    "generate rejections leave document and revision 2 unchanged",
  );
  const afterFailuresState = await browserState();
  check(
    afterFailuresState.revision === 2 &&
      afterFailuresState.changes.length === afterWalkGenerate.changes.length,
    "generate rejections leave browser revision and onChange history unchanged",
  );
  pass("animator_generate rejects stale, nested, malformed, colliding, unknown and duplicate binding requests without mutation");

  const undoWalk = await phase1.callTool("animator_undo", { base_revision: 2 });
  check(
    undoWalk.result.isError === false &&
      undoWalk.envelope.ok === true &&
      undoWalk.envelope.revision === 3,
    "undo walk insertion commits revision 3",
  );
  const afterUndoWalk = await phase1.callTool("animator_inspect", {});
  check(
    afterUndoWalk.envelope.revision === 3 &&
      afterUndoWalk.envelope.summary.clip_ids.includes("breath_loop") &&
      !afterUndoWalk.envelope.summary.clip_ids.includes("walk_loop"),
    "one undo step removes only the walk clip",
  );
  const undoBreathing = await phase1.callTool("animator_undo", { base_revision: 3 });
  check(
    undoBreathing.result.isError === false &&
      undoBreathing.envelope.ok === true &&
      undoBreathing.envelope.revision === 4,
    "undo breathing insertion commits revision 4",
  );
  const afterUndoAll = await phase1.callTool("animator_inspect", {});
  check(
    afterUndoAll.envelope.revision === 4 &&
      JSON.stringify(afterUndoAll.envelope.summary.clip_ids) ===
        JSON.stringify(["wave"]),
    "one undo step per generated clip restores the original clip list",
  );
  const redoBreathing = await phase1.callTool("animator_redo", { base_revision: 4 });
  check(
    redoBreathing.result.isError === false &&
      redoBreathing.envelope.ok === true &&
      redoBreathing.envelope.revision === 5,
    "redo breathing insertion commits revision 5",
  );
  const redoWalk = await phase1.callTool("animator_redo", { base_revision: 5 });
  check(
    redoWalk.result.isError === false &&
      redoWalk.envelope.ok === true &&
      redoWalk.envelope.revision === 6,
    "redo walk insertion commits revision 6",
  );
  const afterRedoGenerate = await phase1.callTool("animator_inspect", {});
  check(
    afterRedoGenerate.envelope.revision === 6 &&
      afterRedoGenerate.envelope.summary.clip_ids.includes("breath_loop") &&
      afterRedoGenerate.envelope.summary.clip_ids.includes("walk_loop"),
    "redo restores both generated clips at revision 6",
  );
  pass("generated clips undo and redo as one replace_document step each through revision 6");

  const exportedGenerated = await phase1.callTool("animator_export", { format: "ron" });
  check(
    exportedGenerated.result.isError === false &&
      exportedGenerated.envelope.ok === true &&
      exportedGenerated.envelope.revision === 6 &&
      exportedGenerated.envelope.document.includes("breath_loop") &&
      exportedGenerated.envelope.document.includes("walk_loop"),
    "export after generate contains both clips at revision 6",
  );
  const reopenGenerated = await phase1.callTool("animator_open", {
    content: exportedGenerated.envelope.document,
  });
  check(
    reopenGenerated.result.isError === false &&
      reopenGenerated.envelope.ok === true &&
      reopenGenerated.envelope.revision === 0 &&
      reopenGenerated.envelope.format === "ron" &&
      reopenGenerated.envelope.summary.clip_ids.includes("breath_loop") &&
      reopenGenerated.envelope.summary.clip_ids.includes("walk_loop"),
    `reopen of exported generate document: ${JSON.stringify(reopenGenerated.envelope)}`,
  );
  const reopenedWalkSample = await phase1.callTool("animator_sample", {
    clip: "walk_loop",
    pose: null,
    skin: "orbit",
    time_s: 0.3,
  });
  check(
    reopenedWalkSample.result.isError === false &&
      reopenedWalkSample.envelope.ok === true &&
      reopenedWalkSample.envelope.revision === 0 &&
      reopenedWalkSample.envelope.sample.nodes.length === 12,
    "reopened export samples the generated walk clip",
  );
  const reopenedCollision = await phase1.callTool("animator_generate", {
    base_revision: 0,
    kind: "walk_cycle",
    request: walkRequest,
  });
  check(
    reopenedCollision.result.isError === true &&
      reopenedCollision.envelope.ok === false &&
      reopenedCollision.envelope.revision === 0 &&
      reopenedCollision.envelope.error.code === "procedural_error" &&
      reopenedCollision.envelope.error.kind === "duplicate_clip" &&
      reopenedCollision.envelope.error.clip === "walk_loop",
    "reopened generated clip still rejects a colliding request",
  );
  const reopenedState = await browserState();
  check(
    reopenedState.revision === 0 &&
      reopenedState.changes.some(
        (event) => event.type === "open" && event.revision === 0,
      ),
    "reopen refreshes the browser session at revision 0",
  );
  pass("generated clips export, reopen and sample; collisions still reject after reopen");

  const disconnected = await page1.evaluate(async () => {
    const mod = await import("/tests/bridge.browser.ts");
    return await mod.disconnect();
  });
  const terminal = disconnected.statuses.find(
    (status) => status.state === "closed" || status.state === "disconnected",
  );
  check(
    terminal && terminal.code === 1000 && disconnected.status?.state === "closed",
    "browser close reports close code 1000",
  );
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  let unavailable;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const probe = await phase1.callTool("animator_inspect", { mode: "summary" });
    if (probe.rpcError) {
      unavailable = probe.rpcError;
      break;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
  }
  check(
    unavailable &&
      unavailable.code === -32603 &&
      unavailable.message.startsWith("bridge unavailable:"),
    "tool call after browser disconnect returns bridge unavailable -32603",
  );
  const pingAfterDisconnect = await phase1.requestRaw("ping", {});
  check(pingAfterDisconnect.result && pingAfterDisconnect.result.ok !== false, "MCP ping remains local after disconnect");
  const listAfterDisconnect = await phase1.requestRaw("tools/list", {});
  check(
    listAfterDisconnect.result?.tools?.length === EXPECTED_TOOLS.length,
    "MCP tools/list remains local after disconnect",
  );
  pass("browser disconnect leaves MCP local methods available and tool calls bridge-unavailable");

  await phase1.endInput();
  const exit1 = await withTimeout(phase1.exit, 5000, "phase 1 MCP did not exit on stdin EOF");
  check(exit1.code === 0, `phase 1 MCP exited 0 on stdin EOF, got ${exit1.code}`);
  pass("phase 1 MCP stdin EOF exited cleanly with code 0");

  phase2 = spawnMcp({
    port: port2,
    origin: vite.origin,
    secret: secret2,
  });
  const discovery2 = await withTimeout(
    phase2.waitStderr(
      /avengine-animator-mcp: bridge listening on ws:\/\/127\.0\.0\.1:(\d+)\/mcp/,
    ),
    8000,
    "phase 2 MCP bridge discovery line timed out",
  );
  check(
    Number(discovery2[1]) === port2,
    `phase 2 MCP bridge listened on assigned port ${port2}, reported ${discovery2[1]}`,
  );
  page2 = await openPage();
  const started2 = await page2.evaluate(
    async ({ text, port, secret }) => {
      const mod = await import("/tests/bridge.browser.ts");
      return await mod.start(text, port, secret, { preview: false });
    },
    { text: orbitText, port: port2, secret: secret2 },
  );
  check(
    started2.status?.state === "connected" && started2.url === `ws://127.0.0.1:${port2}/mcp`,
    "phase 2 browser bridge connected on isolated port",
  );
  const missingCallback = await phase2.callTool("animator_preview", {
    times_s: [0],
  });
  check(
    missingCallback.result.isError === true &&
      missingCallback.result.content.length === 1 &&
      missingCallback.envelope.ok === false &&
      missingCallback.envelope.revision === 0 &&
      missingCallback.envelope.error.code === "invalid_argument" &&
      missingCallback.envelope.error.message.includes("no onPreview callback"),
    `missing onPreview callback rejected: ${JSON.stringify(missingCallback.envelope)}`,
  );
  pass("missing onPreview callback returns invalid_argument without changing revision");

  await phase2.endInput();
  const exit2 = await withTimeout(phase2.exit, 5000, "phase 2 MCP did not exit on stdin EOF");
  check(exit2.code === 0, `phase 2 MCP exited 0 on stdin EOF, got ${exit2.code}`);
  let eofState = null;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    eofState = await page2.evaluate(async () => {
      const mod = await import("/tests/bridge.browser.ts");
      return mod.getState();
    });
    if (eofState.statuses.some((status) => status.state === "disconnected")) break;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
  }
  const eofClose = eofState?.statuses.find(
    (status) => status.state === "disconnected",
  );
  check(
    eofClose && eofClose.code === 1000,
    "browser received WebSocket close 1000 on MCP stdin EOF",
  );
  pass(`MCP stdin EOF closed the connected browser peer with code 1000 on port ${port2}`);

  check(pageErrors.length === 0, `browser page errors: ${pageErrors.join("; ")}`);
  pass("Chromium page reported no console or runtime errors");
} catch (error) {
  failure = error;
} finally {
  async function closePage(page) {
    if (!page) return;
    await page.close().catch(() => undefined);
  }
  await closePage(page2);
  await closePage(page1);
  if (browser) await browser.close().catch(() => undefined);
  if (vite) await vite.server.close().catch(() => undefined);
  for (const phase of [phase1, phase2]) {
    if (!phase) continue;
    await phase.stop();
  }
  assertionsLog = [...assertions];
  if (failure) {
    assertionsLog.push(`FAIL ${failure.message}`);
  }
  const logFiles = [];
  for (const [index, phase] of [phase1, phase2].entries()) {
    if (!phase) continue;
    const logs = phase.logs();
    const stdoutPath = join(logDir, `mcp-phase${index + 1}.stdout.log`);
    const stderrPath = join(logDir, `mcp-phase${index + 1}.stderr.log`);
    const stdoutText = sanitize(logs.stdout, secrets);
    const stderrText = sanitize(logs.stderr, secrets);
    await writeFile(stdoutPath, stdoutText);
    await writeFile(stderrPath, stderrText);
    logFiles.push({ stdoutPath, stderrPath });
    if (
      secrets.some(
        (secret) => secret && (logs.stdout.includes(secret) || logs.stderr.includes(secret)),
      )
    ) {
      failure =
        failure ??
        Error("MCP raw log unexpectedly contained the bridge secret");
    }
  }
  await writeFile(
    join(logDir, "assertions.log"),
    `${sanitize(assertionsLog.join("\n"), secrets)}\n`,
  );
  if (failure) {
    const message = sanitize(String(failure.stack ?? failure.message), secrets);
    console.error(`FAIL ${message}`);
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify({ logDir, assertions: assertions.length, secretRedacted: true }));
  }
}
