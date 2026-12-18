// End-to-end wiring of the clean capture handlers into the real editor
// Connection, checked through real loopback bridge tool calls in Chromium.
//
//   node tests/capture-bridge.mjs
//
// The page is the editor served by Vite in dev with `?renderer=webgpu`, the
// peer is the real MCP stdio server in bridge mode and every request below is
// an `animator_preview` or `animator_screenshot` tools/call. The checks read
// decoded PNG metrics only, so a capture cannot pass by looking plausible:
// a clean frame carries the shared Rust clear colour, which the Pixi canvas
// route never paints.
//
// Without a built WebGPU package, Playwright or a usable adapter the run
// reports that gap and exits zero; clean capture stays opt-in.

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { createInterface } from "node:readline";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { spawnServer } from "./mcp-process.mjs";
import { decodePng } from "./png-metrics.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const editor = resolve(HERE, "..");
const root = resolve(editor, "../..");
const pkg = resolve(process.env.AVENGINE_WASM_RENDER_PKG ?? join(root, "animator/crates/wasm-render/pkg"));
const CLEAR = [10, 13, 18, 255];

const BUILD_HINT =
  `CARGO_TARGET_DIR="$PWD/runs/target" AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" ` +
  `CARGO_PROFILE_DEV_DEBUG=0 animator/crates/wasm-render/build.sh "$PWD/runs/wasm-render"`;

try {
  await stat(join(pkg, "avengine_animator_wasm_render_bg.wasm"));
} catch {
  console.log(`skip: the WebGPU package is not built at ${pkg}`);
  console.log(`build it with: ${BUILD_HINT}`);
  process.exit(0);
}

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch (error) {
  console.log(`skip: playwright is unavailable (${error.message.split("\n")[0]})`);
  process.exit(0);
}

function freePort() {
  return new Promise((done, fail) => {
    const server = createNetServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

function bounded(promise, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(`${label} timed out`)), 20000);
    }),
  ]).finally(() => clearTimeout(timer));
}

function metrics(base64) {
  const png = decodePng(Buffer.from(base64, "base64"));
  const colours = new Set();
  let nonUniform = 0;
  const first = png.pixels.subarray(0, 3);
  for (let at = 0; at < png.pixels.length; at += 4) {
    colours.add(`${png.pixels[at]},${png.pixels[at + 1]},${png.pixels[at + 2]}`);
    if (
      png.pixels[at] !== first[0] ||
      png.pixels[at + 1] !== first[1] ||
      png.pixels[at + 2] !== first[2]
    ) {
      nonUniform += 1;
    }
  }
  return {
    width: png.width,
    height: png.height,
    corner: [png.pixels[0], png.pixels[1], png.pixels[2], png.pixels[3]],
    colours: colours.size,
    nonUniform: nonUniform / (png.width * png.height),
    sha256: createHash("sha256").update(png.pixels).digest("hex").slice(0, 16),
  };
}

function clean(frame) {
  return (
    frame.corner[0] === CLEAR[0] &&
    frame.corner[1] === CLEAR[1] &&
    frame.corner[2] === CLEAR[2] &&
    frame.corner[3] === CLEAR[3]
  );
}

const vitePort = await freePort();
const bridgePort = await freePort();
const host = "127.0.0.1";
const secret = randomBytes(32).toString("hex");
const server = await createServer({
  root: editor,
  server: { host, port: vitePort, strictPort: true, open: false },
});
await server.listen();
const origin = `http://${host}:${vitePort}`;

const logs = [];
const errors = [];
let child;
let browser;
try {
  child = spawnServer({
    env: {
      ...process.env,
      AVENGINE_ANIMATOR_MCP_BRIDGE: "1",
      AVENGINE_ANIMATOR_MCP_BRIDGE_PORT: String(bridgePort),
      AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET: secret,
      AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN: origin,
    },
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  let id = 0;
  async function rpc(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
    const { value } = await bounded(lines.next(), method);
    const response = JSON.parse(value);
    assert.equal(response.id, id);
    return response;
  }
  async function tool(name, args = {}) {
    const { result } = await rpc("tools/call", { name: `animator_${name}`, arguments: args });
    const body = JSON.parse(result.content[0].text);
    assert.equal(body.ok, !result.isError, `${name}: ${result.content[0].text}`);
    return { body, result };
  }
  assert((await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "capture-bridge", version: "1" },
  })).result);
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    headless: true,
    args: [
      "--enable-unsafe-webgpu",
      "--enable-features=Vulkan",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      `--unsafely-treat-insecure-origin-as-secure=${origin}`,
      `--ip-address-space-overrides=${host}:${vitePort}=public,${host}:${bridgePort}=public`,
    ],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.context().grantPermissions(["local-network-access"], { origin });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  const dialogs = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    dialog.accept();
  });
  await page.goto(`${origin}/?renderer=webgpu`);
  const adapter = await page.evaluate(async () => {
    if (!navigator.gpu) return null;
    const found = await navigator.gpu.requestAdapter().catch(() => null);
    return found ? found.info.vendor : null;
  });
  if (!adapter) {
    console.log("skip: no WebGPU adapter was offered to this Chromium");
    process.exit(0);
  }
  await page.locator("canvas").first().waitFor();
  await page.addStyleTag({ content: ".animatorHint { display: none }" });
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("MCP · Disconnected").click();
  await page.getByLabel("MCP port").fill(String(bridgePort));
  await page.getByLabel("MCP secret").evaluate((el, text) => {
    el.value = text;
  }, secret);
  await button("Connect").click();
  await button("MCP · Connected").waitFor();
  await page.keyboard.press("Escape");

  const inspect = (await tool("inspect")).body;
  assert.equal(inspect.summary.name, "Orbit");
  console.log(`connected ${origin} with adapter ${adapter}, Orbit r${inspect.revision}`);

  // --- a clean preview at a named time
  const preview = (times_s, extra = {}) =>
    tool("preview", { times_s, cell_width: 320, cell_height: 160, columns: 1, ...extra });
  const zero = metrics(previewImage(await preview([0])));
  assert(clean(zero), `preview corner ${zero.corner} is not the Rust clear colour`);
  assert(zero.colours >= 2, `preview has only ${zero.colours} colours`);
  assert(zero.nonUniform > 0.001, "the clean preview drew nothing");
  console.log(
    `clean preview r${inspect.revision}: ${zero.width}x${zero.height}, ${zero.colours} colours, ` +
      `${(zero.nonUniform * 100).toFixed(1)}% non-uniform, corner ${zero.corner.join(",")}`,
  );

  // --- screenshot follows the seeked playhead
  await tool("view", { time_s: 0 });
  const shot0 = metrics(screenshotImage(await tool("screenshot")));
  assert(clean(shot0), `screenshot corner ${shot0.corner} is not the Rust clear colour`);
  await tool("view", { time_s: 0.5 });
  const shotSeek = metrics(screenshotImage(await tool("screenshot")));
  assert.notEqual(shotSeek.sha256, shot0.sha256, "a seek did not change the screenshot");
  console.log(
    `clean screenshot r${inspect.revision}: ${shot0.width}x${shot0.height} at t=0 and t=0.5, ` +
      `${shotSeek.colours} colours, hashes ${shot0.sha256} != ${shotSeek.sha256}`,
  );

  // --- an unsaved editor edit reaches the very next capture
  await page.locator(".trackNames").getByRole("button", { name: "Root", exact: true }).click();
  const rotation = page.getByLabel("Rotation", { exact: true });
  await rotation.fill("45");
  await rotation.press("Enter");
  const edited = (await tool("sample", { clip: "wave", skin: inspect.summary.default_skin, time_s: 0.5, nodes: ["root"] })).body;
  assert(edited.revision > inspect.revision, "the UI edit did not advance the revision");
  await tool("view", { time_s: 0.5 });
  const shotEdit = metrics(screenshotImage(await tool("screenshot")));
  const previewEdit = metrics(previewImage(await preview([0.5])));
  assert.notEqual(shotEdit.sha256, shotSeek.sha256, "an unsaved edit did not change the screenshot");
  assert.notEqual(previewEdit.sha256, zero.sha256, "an unsaved edit did not change the preview");
  assert(
    Math.abs(edited.sample.nodes[0].local.rotation_rad - Math.PI / 4) < 1e-5,
    "the unsaved rotation edit is not in the sampled document",
  );
  const editEnvelope = JSON.parse((await tool("screenshot")).result.content[0].text);
  assert.equal(editEnvelope.revision, edited.revision, "the screenshot reported a stale revision");
  console.log(
    `unsaved edit r${edited.revision}: screenshot and preview differ, envelope revision matches, ` +
      `${dialogs.length} permission prompts answered`,
  );

  // --- overlays keep the existing canvas route
  const bones = metrics(previewImage(await preview([0.5], { bones: true })));
  assert(!clean(bones), "a bones preview came from the clean capture path");
  assert.notEqual(bones.sha256, previewEdit.sha256, "a bones preview did not differ");
  const overlays = metrics(previewImage(await preview([0.5], { overlays: ["bones"] })));
  assert(!clean(overlays), "an overlays preview came from the clean capture path");
  console.log(
    `overlay route preserved: bones ${bones.colours} colours, corner ${bones.corner.join(",")}; ` +
      `overlays ${overlays.colours} colours`,
  );

  // --- the default PixiJS renderer keeps the canvas screenshot route
  await page.getByLabel("Renderer").selectOption("pixi");
  await page.locator(".stage > canvas").first().waitFor();
  const pixi = metrics(screenshotImage(await tool("screenshot")));
  assert(!clean(pixi), "the PixiJS renderer still answered from the clean capture path");
  assert(pixi.colours > 1, "the PixiJS screenshot is blank");
  console.log(
    `pixi route preserved: ${pixi.width}x${pixi.height}, ${pixi.colours} colours, ` +
      `corner ${pixi.corner.join(",")}`,
  );

  assert.deepEqual(errors, [], `page errors: ${errors.join("; ")}`);
  assert(!JSON.stringify(await page.context().storageState()).includes(secret), "the secret leaked into storage");
  console.log("PASS clean preview and screenshot are wired to the Rust renderer; Pixi and overlays unchanged");
} finally {
  await browser?.close().catch(() => {});
  if (child) {
    child.stdin.end();
    await Promise.race([once(child, "exit"), new Promise((done) => setTimeout(done, 3000))]);
    child.kill();
  }
  await server.close();
}

function previewImage(answer) {
  const image = answer.result.content[1];
  assert.equal(image?.type, "image");
  assert.equal(image.mimeType, "image/png");
  return image.data;
}

function screenshotImage(answer) {
  const envelope = JSON.parse(answer.result.content[0].text);
  assert.equal(envelope.ok, true);
  assert.equal(envelope.mode, "stage");
  const image = answer.result.content[1];
  assert.equal(image?.type, "image");
  assert.equal(image.mimeType, "image/png");
  return image.data;
}
