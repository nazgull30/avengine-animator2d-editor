// Run from editor/ in an isolated checkout with built dist and the bundled MCP server.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { resolvePaths } from "../../launcher/build.mjs";
import { promisify } from "node:util";
import { startAnimator } from "../../launcher/server.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const { editorDist, mcpServer, mcpBin } = resolvePaths();
const inspect = async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["../launcher/call.mjs", "animator_inspect", "{}"],
    { timeout: 10000, env: { ...process.env, AVENGINE_ANIMATOR_LAUNCHER_SOCKET: launcher.ipcSocket } },
  );
  const body = JSON.parse(stdout);
  assert.equal(body.ok, true);
  return body;
};
const launcher = await startAnimator({ distDir: editorDist, mcpServer, mcpBin });
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
  });
  context.setDefaultTimeout(15000);
  const page = await context.newPage();
  const button = (tab, name) => tab.getByRole("button", { name, exact: true });
  const connected = button(page, "MCP · Connected");
  const logs = [],
    errors = [],
    requests = [],
    sessions = [];
  context.on("console", (msg) => logs.push(msg.text()));
  context.on("weberror", () => errors.push("page error"));
  const endpoint = new URL("/__animator/session", launcher.url).href;
  context.on("request", (req) => {
    logs.push(req.url());
    if (req.url() === endpoint) requests.push(req);
  });
  context.on("response", (res) => {
    if (res.url() === endpoint && res.ok()) sessions.push(res.json());
  });
  // Close the actual browser socket without invoking deliberate Disconnect.
  await page.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        if (this.url.endsWith("/mcp")) window.dropBridge = () => this.close();
      }
    };
  });
  await page.goto(launcher.url);
  await page.locator("canvas").waitFor();
  await connected.waitFor();
  assert.equal((await inspect()).summary.name, "Orbit");
  assert.equal(await page.getByLabel("MCP secret").count(), 0);
  const rotation = page.getByLabel("Rotation", { exact: true });
  await rotation.fill("45");
  await rotation.press("Enter");
  const selection = page.locator(".tree .selected");
  const joint = await selection.innerText();
  assert.equal((await inspect()).revision, 1);

  const other = await context.newPage();
  await other.goto(launcher.url);
  await button(other, "MCP · In use in another tab").waitFor();
  assert.equal(requests.length, 1);
  await page.bringToFront();
  // Force one transient bootstrap failure to exercise backoff under the lock.
  await page.route(endpoint, (route) => route.fulfill({ status: 503 }), {
    times: 1,
  });
  const failed = page.waitForResponse(
    (res) => res.url() === endpoint && res.status() === 503,
  );
  await page.evaluate(() => window.dropBridge());
  await failed;
  await connected.waitFor();
  assert.equal(requests.length, 3);
  assert.equal((await inspect()).revision, 1);
  assert.equal(await selection.innerText(), joint);
  assert.equal(await rotation.inputValue(), "45");
  await button(page, "Undo").click();
  assert.equal((await inspect()).revision, 2);
  await connected.click();
  await button(page, "Disconnect").click();
  const disconnected = button(page, "MCP · Disconnected");
  await disconnected.waitFor();
  await page.keyboard.press("Escape");
  // A full first retry interval must elapse without a new bootstrap.
  await assert.rejects(page.waitForRequest(endpoint, { timeout: 1200 }), {
    name: "TimeoutError",
  });
  await disconnected.click();
  await button(page, "Reconnect").click();
  await connected.waitFor();
  assert.equal((await inspect()).revision, 2);
  assert.equal(requests.length, 4);
  for (const request of requests) {
    assert.equal(request.method(), "POST");
    assert.equal(request.postData(), null);
    assert.equal(request.headers()["x-animator-session"], "1");
    assert(!request.headers().cookie);
  }
  const secrets = (await Promise.all(sessions)).map(({ secret }) => secret);
  assert.equal(new Set(secrets).size, 3);
  logs.push(
    await page.content(),
    JSON.stringify(await context.storageState()),
    await page.evaluate(() => JSON.stringify(sessionStorage)),
  );
  assert(
    !secrets.some((value) => logs.some((line) => line.includes(value))),
    "secret leaked",
  );
  assert.equal(errors.length, 0);
  console.log(
    "Managed MCP: exclusive tab, edit, loss, 503, recovery, undo, disconnect and reconnect passed",
  );
} finally {
  try {
    await browser?.close();
  } finally {
    await launcher.close();
  }
}
