// From animator/editor: node --test tests/connected-edit.mjs
// Private production build, fresh Chromium profile and the bundled Node server.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const host = "127.0.0.1";

async function freePort() {
  const server = createServer().listen(0, host);
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function bounded(promise, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error(`${label} timed out`)), 10000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function client(child) {
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  const send = (msg) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  async function rpc(method, params) {
    send({ id: ++id, method, params });
    const { value, done } = await bounded(lines.next(), params?.name ?? method);
    assert(!done, `Unexpected MCP EOF during ${method}`);
    const reply = JSON.parse(value);
    assert.equal(reply.id, id);
    assert(!reply.error, JSON.stringify(reply.error));
    return reply.result;
  }
  async function tool(name, args = {}, expectedError) {
    const result = await rpc("tools/call", { name: `animator_${name}`, arguments: args });
    const body = JSON.parse(result.content[0].text);
    assert.equal(body.ok, !expectedError, `${name}: ${JSON.stringify(body.error)}`);
    assert.equal(Boolean(result.isError), !body.ok);
    if (expectedError) assert.equal(body.error.code, expectedError);
    return body;
  }
  return { send, rpc, tool };
}

async function checkView({ tool, page, button }) {
  async function view(args) {
    const reply = await tool("view", args);
    assert.equal(reply.revision, 0);
    return reply.view;
  }
  assert.equal((await view()).clip, "wave");
  const pan = { x: 23, y: -14 };
  const selected = await view({ clip: "wave", joint: "chest", time_s: 0.321, zoom: 2, pan });
  assert.equal(selected.joint, "chest");
  assert.equal(selected.time_s, 0.321);
  assert.equal(await page.locator(".tree .selected").innerText(), "Chest");
  assert.equal(await page.locator(".exactTime").textContent(), "0.321s");
  assert.equal(await page.locator(".toolbar code").innerText(), "200%");
  assert.deepEqual((await view()).pan, pan);
  await button("Zoom in").click();
  assert.equal((await view()).zoom, 2.2);
  await view({ fit: true });
  await page.waitForFunction(() => document.querySelector(".toolbar code")?.textContent !== "220%");
  const fitted = await view();
  assert.equal(fitted.fit_pending, false);
  assert.deepEqual(fitted.pan, { x: 0, y: 0 });
  assert.equal((await view({ playing: true })).playing, true);
  await button("Pause").waitFor();
  const frame = await page.locator(".transport code").textContent();
  await page.waitForFunction((previous) => document.querySelector(".transport code")?.textContent !== previous, frame);
  const paused = await view({ playing: false });
  await button("Play").waitFor();
  assert.equal(paused.playing, false);
  assert.equal((await view()).time_s, paused.time_s);
  console.log("Orbit r0: Chest, seek 0.321s, zoom/pan, UI zoom, fit, advancing playback and pause");
}

async function checkEdit({ tool, page, button }) {
  async function exported(revision) {
    const result = await tool("export", { format: "json" });
    assert.equal(result.revision, revision);
    return JSON.parse(result.document);
  }
  const original = await exported(0);
  const names = { chest: "Chest", pelvis: "Pelvis" };
  const ids = Object.keys(names);
  const read = async (revision) => {
    const result = await tool("select", { base_revision: revision, kinds: ["node"], ids });
    assert.equal(result.revision, revision);
    assert.equal(result.returned, ids.length);
    return Object.fromEntries(result.targets.map(({ id, name }) => [id, name]));
  };
  const tree = page.locator(".tree");
  async function verify(revision, expected, doc) {
    for (const name of Object.values(expected)) await tree.getByText(name, { exact: true }).waitFor();
    assert.deepEqual(await read(revision), expected);
    assert.deepEqual(await exported(revision), doc);
  }
  await verify(0, names, original);
  const updated = { chest: "Connected chest", pelvis: "Connected pelvis" };
  const expected = structuredClone(original);
  for (const node of expected.skeleton.nodes) {
    if (ids.includes(node.id)) node.name = updated[node.id];
  }
  const patch = (labels) => ({
    base_revision: 0,
    operations: ids.map((id) => ({ op: "update", kind: "node", id, fields: { name: labels[id] } })),
  });
  const edit = await tool("patch", patch(updated));
  assert.equal(edit.revision, 1);
  assert.equal(edit.applied.length, 2);
  await verify(1, updated, expected);
  const stale = await tool("patch", patch(names), "revision_conflict");
  assert.equal(stale.revision, 1);
  await verify(1, updated, expected);
  await button("Undo").click();
  await verify(2, names, original);
  for (const name of Object.values(updated)) {
    assert.equal(await tree.getByText(name, { exact: true }).count(), 0);
  }
  console.log("Orbit: targeted select, two node updates r1, stale patch refused, one UI undo r2 restored tree and full JSON export");
}

test("connected Orbit editor and Node stdio MCP", async () => {
  const outDir = await mkdtemp(join(tmpdir(), "animator-connected-"));
  let vite, child, exit, browser;
  try {
    const config = { build: { outDir, emptyOutDir: true }, logLevel: "error" };
    await build(config);
    const port = await freePort();
    vite = await preview({ ...config, preview: { host, port, strictPort: true } });
    const origin = `http://${host}:${port}`;
    const bridgePort = await freePort();
    const secret = randomBytes(32).toString("hex");
    const server = fileURLToPath(new URL("../../mcp/server.mjs", import.meta.url));
    child = spawn(process.execPath, [server], {
      env: {
        ...process.env,
        AVENGINE_ANIMATOR_MCP_BRIDGE: "1",
        AVENGINE_ANIMATOR_MCP_BRIDGE_PORT: String(bridgePort),
        AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET: secret,
        AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN: origin,
      },
    });
    exit = once(child, "exit");
    child.stderr.resume(); // Never persist bridge discovery output.
    const { send, rpc, tool } = client(child);
    await rpc("initialize", {
      protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "connected-edit", version: "1" },
    });
    send({ method: "notifications/initialized" });
    const { tools } = await rpc("tools/list");
    for (const name of ["animator_view", "animator_select", "animator_patch"]) {
      assert(tools.some((entry) => entry.name === name), `Missing ${name}`);
    }
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(origin);
    const button = (name) => page.getByRole("button", { name, exact: true });
    await page.locator("canvas").first().waitFor();
    await button("MCP · Disconnected").click();
    await page.getByLabel("MCP port").fill(String(bridgePort));
    // Avoid including the secret in a Playwright fill timeout's call log.
    await page.getByLabel("MCP secret").evaluate((input, value) => { input.value = value; }, secret);
    await button("Connect").click();
    await button("MCP · Connected").waitFor();
    await page.keyboard.press("Escape");
    assert.equal((await tool("inspect")).summary.name, "Orbit");
    const session = { tool, page, button };
    await checkView(session);
    await checkEdit(session);
    await button("MCP · Connected").click();
    await button("Disconnect").click();
    await button("MCP · Disconnected").waitFor();
    child.stdin.end();
    assert.deepEqual(await bounded(exit, "MCP EOF"), [0, null]);
    assert.deepEqual(errors, []);
  } finally {
    if (child?.exitCode === null) child.kill("SIGKILL");
    try {
      await Promise.all([browser?.close(), vite?.close(), exit]);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }
});
