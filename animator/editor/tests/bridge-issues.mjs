// Focused connected-editor bridge check for runtime motion issues.
//
// Drives the bundled MCP server in both modes: standalone stdio (private
// store) and the loopback WebSocket bridge whose authoritative store lives in
// the browser WASM session. Both processes receive the same `animator_analyze`
// arguments, so the envelopes can be compared for exact parity. Text and JSON
// assertions only; it never decodes, renders or inspects pixels.
//
// Run from `animator/editor` with the generated WASM package and a Chromium
// headless shell available:
//
//   AVENGINE_ANIMATOR_BRIDGE_LOG_DIR=<log-dir> \
//   AVENGINE_ANIMATOR_BRIDGE_DATA_DIR=<isolated vite dir> \
//   NODE_PATH=<playwright node_modules> CHROMIUM_PATH=<headless shell> \
//   node tests/bridge-issues.mjs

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
  join(tmpdir(), "avengine-animator-bridge-issues");
const dataDir =
  process.env.AVENGINE_ANIMATOR_BRIDGE_DATA_DIR ?? join(logDir, "vite");
const pkgDir = resolve(editorRoot, "../crates/wasm/pkg");

const SUMMARY_KEYS = [
  "acceleration_peak",
  "clip",
  "contact_count",
  "contact_exceeded_count",
  "duration_s",
  "issue_count",
  "issue_error_count",
  "issue_warning_count",
  "issues_truncated",
  "jerk_peak",
  "joint_limit_count",
  "joint_limit_violated_count",
  "loop_gap_count",
  "looping",
  "max_contact_slide",
  "max_joint_deviation",
  "max_loop_gap",
  "node_count",
  "path_turn_peak",
  "sample_count",
  "sample_dt_s",
  "samples_evaluated",
  "velocity_peak",
].sort();

const ISSUE_KEYS = ["kind", "node", "severity", "threshold", "time_s", "value"];

function check(condition, message) {
  if (!condition) throw Error(message);
}

function pass(message) {
  assertions.push(`PASS ${message}`);
  console.log(`PASS ${message}`);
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

const assertions = [];
let vite;
let browser;
let bridgePage;
let bridgeMcp;
let stdioMcp;
let failure = null;
let secrets = [];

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
    const response = await requestRaw("tools/call", {
      name,
      arguments: args,
    });
    if (response.error) return { rpcError: response.error };
    const result = response.result;
    check(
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
    child,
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
  check(init.result, `initialize failed for ${name}: ${JSON.stringify(init)}`);
  mcp.notify("notifications/initialized");
}

function summarizeIssues(report) {
  return {
    issue_count: report.issues.length,
    issue_error_count: report.issues.filter((issue) => issue.severity === "error")
      .length,
    issue_warning_count: report.issues.filter(
      (issue) => issue.severity === "warning",
    ).length,
    issues_truncated: report.truncated,
  };
}

// Both surfaces keep their native, human-readable parse prefix: the browser WASM
// request decoder says "parse request:" and the standalone argument decoder says
// "parse arguments:". Those names identify the originating surface, so the
// harness never rewrites a message. Failure envelopes are compared as structured
// errors (every code, kind, reason, field and extra member); only the free-form
// message of a `parse_error` is excluded, after asserting each surface kept its
// own prefix and named the same offending field.
function structuredError(envelope) {
  if (!envelope?.error) return envelope;
  const { message, ...rest } = envelope.error;
  return { ...envelope, error: rest };
}

function compareParity(label, bridgeEnvelope, stdioEnvelope) {
  const isParseFailure =
    bridgeEnvelope?.ok === false &&
    stdioEnvelope?.ok === false &&
    bridgeEnvelope.error.code === "parse_error" &&
    stdioEnvelope.error.code === "parse_error";
  const mismatch = firstDifference(
    isParseFailure ? structuredError(bridgeEnvelope) : bridgeEnvelope,
    isParseFailure ? structuredError(stdioEnvelope) : stdioEnvelope,
    "",
  );
  check(
    mismatch === null,
    `${label} parity mismatch at ${mismatch}\n  bridge: ${JSON.stringify(bridgeEnvelope)}\n  stdio:  ${JSON.stringify(stdioEnvelope)}`,
  );
  if (isParseFailure) {
    check(
      bridgeEnvelope.error.message.startsWith("parse request: ") &&
        stdioEnvelope.error.message.startsWith("parse arguments: "),
      `${label} parse prefix must stay with its surface: ${JSON.stringify(bridgeEnvelope.error.message)} / ${JSON.stringify(stdioEnvelope.error.message)}`,
    );
    pass(
      `${label} structured error matches standalone stdio; each surface keeps its own parse prefix`,
    );
    return;
  }
  pass(
    `${label} envelope matches standalone stdio (exact keys, codes and message, numbers within 1e-9 relative)`,
  );
}

// Compare browser and standalone summaries, including external overrides.
// Structure, keys, codes, kinds and ordering must be exact; numeric values
// may only differ by float noise.
function firstDifference(left, right, path) {
  if (typeof left === "number" && typeof right === "number") {
    if (Number.isFinite(left) && Number.isFinite(right)) {
      const scale = Math.max(1, Math.abs(left), Math.abs(right));
      return Math.abs(left - right) <= 1e-9 * scale ? null : path;
    }
    return Object.is(left, right) ? null : path;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return path;
    if (left.length !== right.length) return `${path}.length`;
    for (let index = 0; index < left.length; index += 1) {
      const mismatch = firstDifference(
        left[index],
        right[index],
        `${path}[${index}]`,
      );
      if (mismatch !== null) return mismatch;
    }
    return null;
  }
  if (left && right && typeof left === "object" && typeof right === "object") {
    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();
    if (leftKeys.join("\u0000") !== rightKeys.join("\u0000")) {
      return `${path}.keys(${leftKeys.join(",")} vs ${rightKeys.join(",")})`;
    }
    for (const key of leftKeys) {
      const mismatch = firstDifference(left[key], right[key], `${path}.${key}`);
      if (mismatch !== null) return mismatch;
    }
    return null;
  }
  return left === right ? null : path;
}

// The demo document is extended with extra rotating leaf nodes so that the
// runtime issue cap can be reached and its truncation flag exercised. The
// browser and standalone stores load this same text.
function buildMotionDocument() {
  const doc = JSON.parse(orbitText);
  const clip = doc.clips[0];
  const headTrack = clip.transform_tracks.find((track) => track.node === "head");
  for (let index = 0; index < 16; index += 1) {
    const id = `probe.${index}`;
    const rest = {
      translation: { x: index % 2 === 0 ? -18 : 18, y: 30 + index * 2 },
      rotation_rad: 0,
      scale: { x: 1, y: 1 },
    };
    doc.skeleton.nodes.push({
      id,
      name: `Probe ${index}`,
      parent: "chest",
      rest: JSON.parse(JSON.stringify(rest)),
      local: JSON.parse(JSON.stringify(rest)),
      length: null,
    });
    clip.transform_tracks.push({
      node: id,
      translation: [],
      rotation: headTrack.rotation.map((key) => ({
        time_s: key.time_s,
        value: key.value * (1 + index * 0.05),
        interpolation: { ...key.interpolation },
      })),
      scale: [],
    });
  }
  return JSON.stringify(doc);
}

const motionText = buildMotionDocument();
function compareIssueMembership(label, bridgeReport, stdioReport) {
  const key = (issue) => `${issue.kind}\u0000${issue.node}`;
  const bridgeKeys = bridgeReport.issues.map(key).sort();
  const stdioKeys = stdioReport.issues.map(key).sort();
  check(
    bridgeKeys.join("|") === stdioKeys.join("|") &&
      bridgeReport.truncated === stdioReport.truncated &&
      bridgeReport.issues.length === stdioReport.issues.length,
    `${label} retained-finding mismatch: ${bridgeKeys.join(",")} vs ${stdioKeys.join(",")}`,
  );
  const byKey = new Map(stdioReport.issues.map((issue) => [key(issue), issue]));
  for (const issue of bridgeReport.issues) {
    const peer = byKey.get(key(issue));
    check(
      peer && peer.severity === issue.severity && firstDifference(
        issue.threshold,
        peer.threshold,
        key(issue),
      ) === null,
      `${label} finding fields differ for ${key(issue)}: ${JSON.stringify(issue)} vs ${JSON.stringify(peer)}`,
    );
  }
  pass(
    `${label} retains the same ${bridgeReport.issues.length} findings as standalone stdio with identical severity and threshold`,
  );
}

const contactWindows = [
  { node: "forearm.R", start_s: 0, end_s: 1, max_slide_units: 0 },
];
const jointLimits = [{ node: "forearm.R", min_rad: -0.01, max_rad: 0.01 }];
const baseArgs = {
  clip: "wave",
  skin: "orbit",
  sample_count: 9,
  contact_windows: contactWindows,
  joint_limits: jointLimits,
};
const allNodes = JSON.parse(motionText).skeleton.nodes.map((node) => node.id);
const everyThresholdArgs = {
  clip: "wave",
  skin: "orbit",
  sample_count: 9,
  contact_windows: allNodes.map((node) => ({
    node,
    start_s: 0,
    end_s: 1,
    max_slide_units: 0,
  })),
  joint_limits: jointLimits,
  thresholds: {
    joint_break_units: 0,
    loop_gap_units: 0,
    loop_velocity_units_per_s: 0,
    speed_units_per_s: 0.001,
    rotation_rad_per_s: 0.001,
    ground_y_units: 0,
    ground_nodes: allNodes,
  },
};
const warningThresholdArgs = {
  clip: "wave",
  skin: "orbit",
  sample_count: 9,
  contact_windows: contactWindows,
  joint_limits: jointLimits,
  thresholds: { speed_units_per_s: 0.001, rotation_rad_per_s: 0.001 },
};
const ERROR_CASES = [
  ["negative threshold", { ...baseArgs, thresholds: { speed_units_per_s: -1 } }],
  ["unknown threshold member", { ...baseArgs, thresholds: { nope_units: 1 } }],
  ["missing ground_y_units", { ...baseArgs, thresholds: { ground_nodes: ["root"] } }],
  ["unknown ground node", {
    ...baseArgs,
    thresholds: { ground_y_units: 0, ground_nodes: ["missing"] },
  }],
  ["invalid sample count with thresholds", { ...warningThresholdArgs, sample_count: 2 }],
  ["stale revision", { ...baseArgs, base_revision: 7 }],
  ["stale revision with thresholds", {
    ...warningThresholdArgs,
    base_revision: 7,
  }],
];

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

  // Isolated, ephemeral Vite: its own cache and out directory under the granted
  // data dir, a fresh loopback origin and no reuse of a user server.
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
  check(servedPort, "Vite did not report a loopback port");
  const origin = `http://127.0.0.1:${servedPort}`;

  bridgeMcp = startMcp({
    bridge: { port: bridgePort, origin, secret },
  });
  const discovery = await bridgeMcp.waitStderr(
    /avengine-animator-mcp: bridge listening on ws:\/\/127\.0\.0\.1:(\d+)\/mcp/,
  );
  check(
    Number(discovery[1]) === bridgePort,
    `MCP bridge listened on assigned port ${bridgePort}, reported ${discovery[1]}`,
  );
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
  bridgePage = await browser.newPage();
  await bridgePage
    .context()
    .grantPermissions(["local-network-access"], { origin });
  bridgePage.on("pageerror", (error) => pageErrors.push(error.message));
  bridgePage.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(message.text());
  });
  await bridgePage.route("**/bridge-issues-test.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><body></body>",
    }),
  );
  await bridgePage.goto(origin + "/bridge-issues-test.html");
  const started = await bridgePage.evaluate(
    async ({ text, port, secretValue }) => {
      const mod = await import("/tests/bridge.browser.ts");
      return await mod.start(text, port, secretValue);
    },
    { text: motionText, port: bridgePort, secretValue: secret },
  );
  check(
    started.revision === 0 && started.loaded,
    `browser loaded Orbit at revision 0: ${JSON.stringify(started)}`,
  );
  check(
    started.status?.state === "connected",
    `browser bridge authenticated: ${JSON.stringify(started.status)}`,
  );
  pass(`browser bridge authenticated over ws://127.0.0.1:${bridgePort}/mcp`);

  const browserState = () =>
    bridgePage.evaluate(async () => {
      const mod = await import("/tests/bridge.browser.ts");
      return mod.getState();
    });

  await initialize(bridgeMcp, "bridge-issues-test");
  await initialize(stdioMcp, "stdio-issues-test");
  const opened = await stdioMcp.callTool("animator_open", {
    content: motionText,
  });
  check(
    opened.envelope.ok === true && opened.envelope.revision === 0,
    `standalone store opened Orbit at revision 0: ${JSON.stringify(opened.envelope)}`,
  );

  const before = await browserState();
  const beforeInspect = await bridgeMcp.callTool("animator_inspect", {
    mode: "snapshot",
  });
  check(
    beforeInspect.envelope.ok === true,
    `bridge inspect before analyze: ${JSON.stringify(beforeInspect.envelope)}`,
  );

  // 1. Measurement-only parity: omitting thresholds must not invent findings.
  const plainSummary = await bridgeMcp.callTool("animator_analyze", baseArgs);
  check(
    plainSummary.result.isError === false && plainSummary.envelope.ok === true,
    `plain summary ok: ${JSON.stringify(plainSummary.envelope)}`,
  );
  const summaryKeys = Object.keys(plainSummary.envelope.summary).sort();
  check(
    JSON.stringify(summaryKeys) === JSON.stringify(SUMMARY_KEYS),
    `summary key set: ${JSON.stringify(summaryKeys)}`,
  );
  check(
    plainSummary.envelope.summary.issue_count === 1 &&
      plainSummary.envelope.summary.issue_error_count === 1 &&
      plainSummary.envelope.summary.issue_warning_count === 0 &&
      plainSummary.envelope.summary.issues_truncated === false,
    `measurement-only summary reports only the exceeded contact tolerance: ${JSON.stringify(plainSummary.envelope.summary)}`,
  );
  pass(
    "summary carries issue_count/issue_error_count/issue_warning_count/issues_truncated and stays measurement-only without thresholds",
  );
  const jerkPeak = plainSummary.envelope.summary.jerk_peak;
  check(
    jerkPeak !== null &&
      typeof jerkPeak.node === "string" &&
      Number.isFinite(jerkPeak.units_per_s3) &&
      Number.isFinite(jerkPeak.time_s),
    `bridge summary carries the jerk peak: ${JSON.stringify(jerkPeak)}`,
  );
  const turnPeak = plainSummary.envelope.summary.path_turn_peak;
  check(
    turnPeak !== null &&
      typeof turnPeak.node === "string" &&
      Number.isFinite(turnPeak.max_turn_rad) &&
      Number.isFinite(turnPeak.total_turn_rad) &&
      Number.isFinite(turnPeak.corner_ratio) &&
      Number.isFinite(turnPeak.time_s),
    `bridge summary carries the path-turn peak: ${JSON.stringify(turnPeak)}`,
  );
  pass(
    "bridge summary carries both the jerk peak and the path-turn peak measured from the same samples",
  );
  const plainFull = await bridgeMcp.callTool("animator_analyze", {
    ...baseArgs,
    mode: "full",
  });
  check(
    plainFull.result.isError === false &&
      plainFull.envelope.ok === true &&
      plainFull.envelope.summary === undefined &&
      Array.isArray(plainFull.envelope.report.issues) &&
      plainFull.envelope.report.issues.length === 1 &&
      plainFull.envelope.report.truncated === false,
    `plain full report issues/truncated: ${JSON.stringify(plainFull.envelope.report)}`,
  );
  const plainIssue = plainFull.envelope.report.issues[0];
  check(
    JSON.stringify(Object.keys(plainIssue).sort()) ===
      JSON.stringify(ISSUE_KEYS) &&
      plainIssue.kind === "foot_slide" &&
      plainIssue.severity === "error" &&
      plainIssue.node === "forearm.R" &&
      plainIssue.threshold === 0 &&
      plainIssue.value > 0 &&
      plainIssue.time_s >= 0 &&
      plainIssue.time_s <= 1,
    `full issue shape and values: ${JSON.stringify(plainIssue)}`,
  );
  pass("full mode returns the finding objects and truncated flag from the runtime report");
  compareParity(
    "measurement-only summary",
    plainSummary.envelope,
    (await stdioMcp.callTool("animator_analyze", baseArgs)).envelope,
  );
  compareParity(
    "measurement-only full report",
    plainFull.envelope,
    (await stdioMcp.callTool("animator_analyze", { ...baseArgs, mode: "full" }))
      .envelope,
  );

  // 2. Threshold forwarding: opt-in limits must produce warnings through the
  //    bridge and the same counts in summary and full mode.
  const warnedSummary = await bridgeMcp.callTool(
    "animator_analyze",
    warningThresholdArgs,
  );
  check(
    warnedSummary.envelope.ok === true &&
      warnedSummary.envelope.summary.issue_count > 1 &&
      warnedSummary.envelope.summary.issue_warning_count > 0 &&
      warnedSummary.envelope.summary.issue_error_count === 1 &&
      warnedSummary.envelope.summary.issues_truncated === false,
    `threshold summary counts: ${JSON.stringify(warnedSummary.envelope)}`,
  );
  const warnedFull = await bridgeMcp.callTool("animator_analyze", {
    ...warningThresholdArgs,
    mode: "full",
  });
  check(
    warnedFull.envelope.ok === true,
    `threshold full ok: ${JSON.stringify(warnedFull.envelope)}`,
  );
  const counted = summarizeIssues(warnedFull.envelope.report);
  check(
    counted.issue_count === warnedSummary.envelope.summary.issue_count &&
      counted.issue_error_count ===
        warnedSummary.envelope.summary.issue_error_count &&
      counted.issue_warning_count ===
        warnedSummary.envelope.summary.issue_warning_count &&
      counted.issues_truncated ===
        warnedSummary.envelope.summary.issues_truncated,
    `summary/full issue counts disagree: ${JSON.stringify(counted)} vs ${JSON.stringify(warnedSummary.envelope.summary)}`,
  );
  check(
    warnedFull.envelope.report.issues.every(
      (issue) =>
        issue.severity === (issue.kind === "foot_slide" ? "error" : "warning"),
    ),
    `severity policy mismatch: ${JSON.stringify(warnedFull.envelope.report.issues)}`,
  );
  pass(
    `bridge forwarded thresholds and reported ${counted.issue_count} findings with matching summary/full counts`,
  );
  compareParity(
    "threshold summary",
    warnedSummary.envelope,
    (await stdioMcp.callTool("animator_analyze", warningThresholdArgs)).envelope,
  );
  compareParity(
    "threshold full report",
    warnedFull.envelope,
    (
      await stdioMcp.callTool("animator_analyze", {
        ...warningThresholdArgs,
        mode: "full",
      })
    ).envelope,
  );

  // 3. Truncation: enable every opt-in detector on every node so the runtime
  //    bound drops findings, and require the flag in both modes.
  const boundedSummary = await bridgeMcp.callTool(
    "animator_analyze",
    everyThresholdArgs,
  );
  const boundedFull = await bridgeMcp.callTool("animator_analyze", {
    ...everyThresholdArgs,
    mode: "full",
  });
  check(
    boundedFull.envelope.ok === true &&
      boundedSummary.envelope.ok === true,
    `bounded analysis ok: ${JSON.stringify(boundedFull.envelope)}`,
  );
  check(
    boundedFull.envelope.report.truncated === true &&
      boundedFull.envelope.report.issues.length === 64 &&
      boundedSummary.envelope.summary.issues_truncated === true &&
      boundedSummary.envelope.summary.issue_count === 64,
    `bounded findings: report truncated=${boundedFull.envelope.report.truncated} issues=${boundedFull.envelope.report.issues.length} summary=${JSON.stringify(boundedSummary.envelope.summary)}`,
  );
  check(
    summarizeIssues(boundedFull.envelope.report).issue_count ===
      boundedSummary.envelope.summary.issue_count,
    "truncated summary count matches the bounded full report",
  );
  pass("truncated issue lists are bounded at 64 and flagged in summary and full mode");
  compareParity(
    "truncated summary",
    boundedSummary.envelope,
    (await stdioMcp.callTool("animator_analyze", everyThresholdArgs)).envelope,
  );
  // Once findings are dropped, the retained set still has to agree, but the
  // sequence may differ: several detectors tie at ULP-level float differences
  // between the WASM and native builds, which moves the reported worst time
  // for one node and therefore its sort position inside the same kind. The
  // unbounded cases above already prove exact ordering parity.
  compareIssueMembership(
    "truncated full report",
    boundedFull.envelope.report,
    (
      await stdioMcp.callTool("animator_analyze", {
        ...everyThresholdArgs,
        mode: "full",
      })
    ).envelope.report,
  );

  // 4. Error and stale-revision parity against standalone stdio.
  for (const [label, args] of ERROR_CASES) {
    const bridged = await bridgeMcp.callTool("animator_analyze", args);
    check(
      bridged.result.isError === true && bridged.envelope.ok === false,
      `${label} must fail through the bridge: ${JSON.stringify(bridged.envelope)}`,
    );
    compareParity(
      label,
      bridged.envelope,
      (await stdioMcp.callTool("animator_analyze", args)).envelope,
    );
  }
  const invalidThresholdArgs = {
    ...baseArgs,
    thresholds: { speed_units_per_s: -1 },
  };
  const invalidThreshold = await bridgeMcp.callTool(
    "animator_analyze",
    invalidThresholdArgs,
  );
  const invalidThresholdStdio = (
    await stdioMcp.callTool("animator_analyze", invalidThresholdArgs)
  ).envelope;
  check(
    invalidThreshold.envelope.ok === false &&
      invalidThreshold.envelope.error.code === "motion_error" &&
      invalidThreshold.envelope.error.kind === "invalid_issue_threshold" &&
      invalidThreshold.envelope.error.field === "speed_units_per_s" &&
      invalidThreshold.envelope.error.reason !== undefined &&
      invalidThreshold.envelope.error.field ===
        invalidThresholdStdio.error.field,
    `bridge must carry the structured runtime field: ${JSON.stringify(invalidThreshold.envelope)}`,
  );
  pass(
    "bridge error envelopes carry the structured field/reason members identically to standalone stdio",
  );

  const stale = await bridgeMcp.callTool("animator_analyze", {
    ...baseArgs,
    base_revision: 7,
  });
  check(
    stale.envelope.error.code === "stale_revision" &&
      stale.envelope.error.expected === 7 &&
      stale.envelope.error.actual === 0 &&
      stale.envelope.revision === 0,
    `stale revision fields: ${JSON.stringify(stale.envelope)}`,
  );
  const unknownMember = await bridgeMcp.callTool("animator_analyze", {
    ...baseArgs,
    thresholds: { nope_units: 1 },
  });
  check(
    unknownMember.envelope.error.code === "parse_error" &&
      unknownMember.envelope.error.message.includes("`nope_units`"),
    `unknown threshold member must name the offending field: ${JSON.stringify(unknownMember.envelope)}`,
  );
  pass(
    "threshold and revision rejections match standalone stdio with identical codes, kinds, expected/actual and named fields",
  );

  // 5. No mutation: revision, document, change callbacks and browser sample are
  //    untouched by every analyze call above.
  const after = await browserState();
  const afterInspect = await bridgeMcp.callTool("animator_inspect", {
    mode: "snapshot",
  });
  check(
    after.revision === 0 &&
      after.loaded === true &&
      after.disposed === false &&
      after.value === before.value &&
      after.changes.length === before.changes.length &&
      after.changes.length === 0,
    `browser state changed during read-only analysis: ${JSON.stringify(after)}`,
  );
  check(
    JSON.stringify(afterInspect.envelope) === JSON.stringify(beforeInspect.envelope),
    "bridge inspect document/revision changed during read-only analysis",
  );
  const undo = await bridgeMcp.callTool("animator_undo", { base_revision: 0 });
  check(
    undo.envelope.ok === false && undo.envelope.revision === 0,
    `empty undo history preserved after analysis: ${JSON.stringify(undo.envelope)}`,
  );
  pass("summary, full, truncated and rejected analyze calls never mutate the document, revision or history");

  check(
    pageErrors.length === 0,
    `browser page errors: ${pageErrors.join("; ")}`,
  );
  pass("Chromium reported no console or runtime errors");

  await stdioMcp.requestRaw("shutdown", undefined).catch(() => undefined);
} catch (error) {
  failure = error;
} finally {
  if (bridgePage) await bridgePage.close().catch(() => undefined);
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
    await writeFile(
      join(logDir, `mcp-${name}.stdout.log`),
      sanitize(logs.stdout, secrets),
    );
    await writeFile(
      join(logDir, `mcp-${name}.stderr.log`),
      sanitize(logs.stderr, secrets),
    );
    if (
      secrets.some(
        (value) =>
          value &&
          (logs.stdout.includes(value) || logs.stderr.includes(value)),
      )
    ) {
      failure =
        failure ?? Error("MCP raw log unexpectedly contained the bridge secret");
    }
  }
  await writeFile(
    join(logDir, "assertions.log"),
    `${sanitize(assertions.join("\n"), secrets)}\n`,
  );
  if (failure) {
    console.error(`FAIL ${sanitize(String(failure.stack ?? failure.message), secrets)}`);
    process.exitCode = 1;
  } else {
    console.log(
      JSON.stringify({
        logDir,
        dataDir,
        assertions: assertions.length,
        secretRedacted: true,
      }),
    );
  }
}
