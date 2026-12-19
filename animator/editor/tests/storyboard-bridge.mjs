// End-to-end storyboard receipts over the real editor bridge.
//
// The page is the production editor served by Vite with `?renderer=webgpu`, the
// peer is the real MCP stdio server in bridge mode, and every request below is
// one `animator_storyboard` tools/call. The editor's own clean capture path
// renders the sheet through the Rust WebGPU package, so no stub image is
// involved; every capture check decodes the returned PNG and reports text
// metrics only. One representative sheet and its receipt are written under
// `runs/storyboard-bridge`.
//
//   NODE_PATH=<playwright modules> CHROMIUM_PATH=<chromium> \
//     AVENGINE_WASM_RENDER_PKG="$PWD/runs/wasm-render" \
//     node tests/storyboard-bridge.mjs
//
// Without a built package, Playwright or a usable adapter the run reports that
// gap and exits zero, matching the other opt-in browser receipts.

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { spawnServer } from "./mcp-process.mjs";
import { decodePng, paintMetrics } from "./png-metrics.mjs";
import { contrastRatio, readLabelText } from "../../mcp/image-labels.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const editor = resolve(HERE, "..");
const root = resolve(editor, "../..");
const pkg = resolve(process.env.AVENGINE_WASM_RENDER_PKG ?? join(root, "animator/crates/wasm-render/pkg"));
const captureDir = join(root, "runs/storyboard-bridge");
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

const digest = (pixels) => createHash("sha256").update(pixels).digest("hex").slice(0, 16);
const textBytes = (answer) => Buffer.byteLength(answer.result.content[0].text, "utf8");
const bodyOf = (answer) => JSON.parse(answer.result.content[0].text);
const imageOf = (answer) => answer.result.content.find((item) => item?.type === "image");
const pngOf = (answer) => imageOf(answer).data;

/** Cell-local hash and painted metrics for one row-major sheet. */
function cellOf(image, layout, column, row) {
  const { width, pixels } = image;
  const cellWidth = layout.cell_width;
  const cellHeight = layout.cell_height;
  const band = layout.caption_height ?? 0;
  const rgba = Buffer.alloc(cellWidth * cellHeight * 4);
  for (let y = 0; y < cellHeight; y += 1) {
    const from = ((row * (cellHeight + band) + y) * width + column * cellWidth) * 4;
    pixels.copy(rgba, y * cellWidth * 4, from, from + cellWidth * 4);
  }
  return {
    hash: digest(rgba),
    paint: paintMetrics({ width: cellWidth, height: cellHeight, pixels: rgba }),
  };
}

function cellsOf(base64, layout) {
  const image = decodePng(Buffer.from(base64, "base64"));
  const out = [];
  for (let index = 0; index < layout.columns * layout.rows; index += 1) {
    out.push(cellOf(image, layout, index % layout.columns, Math.floor(index / layout.columns)));
  }
  return out;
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
      timer = setTimeout(() => reject(Error(`${label} timed out`)), 30000);
    }),
  ]).finally(() => clearTimeout(timer));
}

const vitePort = await freePort();
const bridgePort = await freePort();
const host = "127.0.0.1";
const secret = randomBytes(32).toString("hex");
const server = await createServer({
  root: editor,
  server: {
    host,
    port: vitePort,
    strictPort: true,
    open: false,
    fs: { allow: [editor, resolve(editor, "..")] },
  },
});
await server.listen();
const origin = `http://${host}:${vitePort}`;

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
  const logs = [];
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  let id = 0;
  async function rpc(method, params) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params })}\n`);
    const { value } = await bounded(lines.next(), method);
    const response = JSON.parse(value);
    assert.equal(response.id, id);
    return response;
  }
  async function tool(name, args = {}) {
    const answer = await rpc("tools/call", { name, arguments: args });
    assert(answer.result, `${name} returned no result`);
    return { result: answer.result, body: JSON.parse(answer.result.content[0].text) };
  }
  async function storyboard(args) {
    return await tool("animator_storyboard", args);
  }
  async function failure(args) {
    const answer = await storyboard(args);
    assert.equal(answer.result.isError, true, answer.result.content[0].text);
    assert.equal(answer.body.ok, false);
    return answer.body;
  }

  await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "storyboard-bridge", version: "1" },
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  const names = (await rpc("tools/list", {})).result.tools.map((entry) => entry.name);
  assert(names.includes("animator_storyboard"), "bridge mode advertises animator_storyboard");
  assert(!names.includes("animator_native_preview"), "bridge mode hides the native preview");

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
  page.setDefaultTimeout(20000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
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
  await page.getByLabel("MCP secret").evaluate((element, text) => {
    element.value = text;
  }, secret);
  await button("Connect").click();
  await button("MCP · Connected").waitFor();
  await page.keyboard.press("Escape");

  const inspect = await tool("animator_inspect", { mode: "summary" });
  assert.equal(inspect.body.summary.name, "Orbit");
  const snapshot = await tool("animator_inspect", { mode: "snapshot" });
  const snapshotBytes = textBytes(snapshot);
  console.log(
    `connected ${origin} with WebGPU backend ${adapter}, Orbit r${inspect.body.revision}, ` +
      `snapshot ${snapshotBytes} B`,
  );

  await mkdir(captureDir, { recursive: true });

  // The planner's own discovery cost, measured with the exact calls it makes
  // after one warm-up analyze so a first WASM call does not dominate the read.
  await tool("animator_analyze", { clip: "wave", skin: "orbit", sample_count: 24, mode: "summary" });
  const discovery = [];
  for (const [name, args] of [
    ["animator_inspect", { mode: "summary" }],
    ["animator_analyze", { clip: "wave", skin: "orbit", sample_count: 24, mode: "summary" }],
  ]) {
    const started = performance.now();
    const answer = await tool(name, args);
    discovery.push({ name, elapsed_ms: performance.now() - started, text_bytes: textBytes(answer) });
  }
  const discoveryBytes = discovery.reduce((total, call) => total + call.text_bytes, 0);
  assert.ok(discoveryBytes < snapshotBytes, `discovery ${discoveryBytes} B over snapshot ${snapshotBytes} B`);
  console.log(
    `discovery: ${discovery.map((call) => `${call.name} ${call.elapsed_ms.toFixed(1)}ms ${call.text_bytes} B`).join(", ")} ` +
      `against a ${snapshotBytes} B snapshot`,
  );

  // --- 1. one budgeted sheet with distinct cells
  const budget = { max_pixels: 400_000, max_bytes: 300_000 };
  const sheet = await storyboard({
    clip: "wave",
    sample_count: 4,
    image_budget: budget,
  });
  assert.equal(sheet.result.isError, false, sheet.result.content[0].text);
  const layout = sheet.body.layout;
  const png = decodePng(Buffer.from(pngOf(sheet), "base64"));
  assert.equal(png.width, layout.width);
  assert.equal(png.height, layout.height);
  assert.ok(layout.pixels <= budget.max_pixels, `${layout.pixels} over the pixel budget`);
  const imageBytes = Buffer.from(pngOf(sheet), "base64").length;
  assert.equal(sheet.body.image.bytes, imageBytes);
  assert.ok(imageBytes <= budget.max_bytes, `${imageBytes} over the byte budget`);
  const cells = cellsOf(pngOf(sheet), layout);
  assert.equal(new Set(cells.map((cell) => cell.hash)).size, cells.length, "two cells repeated");
  for (const cell of cells) assert.ok(cell.paint.coverage > 0, "a cell painted nothing");
  sheet.body.frames.forEach((frame, index) => {
    const artworkTop = frame.cell.row * (layout.cell_height + layout.caption_height);
    assert.equal(frame.label_chip.y, artworkTop + layout.cell_height);
    assert.equal(frame.label_chip.height, layout.caption_height);
    assert.ok(
      cells[index].paint.bbox[3] >= layout.cell_height - 16,
      `${index} lost the feet row of its artwork`
    );
    assert.ok(
      frame.label_chip.y > artworkTop + cells[index].paint.bbox[3],
      `${index} label reaches into the artwork`
    );
  });
  assert.equal(sheet.body.loop_end, true);
  assert.deepEqual(
    sheet.body.frames.map((frame) => frame.time_s),
    [0, 0.5, 1, 1.5],
  );
  assert.deepEqual(sheet.body.discovery, ["animator_inspect", "animator_analyze"]);
  const sheetImage = decodePng(Buffer.from(pngOf(sheet), "base64"));
  const sheetLabels = readLabelText(sheetImage, {
    layout,
    geometry: sheet.body.labels.geometry,
    chips: sheet.body.frames.map((frame) => frame.label_chip),
  });
  assert.deepEqual(sheetLabels, sheet.body.frames.map((frame) => frame.label_lines));
  assert.deepEqual(sheetLabels, [
    ["#0", "0.000s"],
    ["#12", "0.500s"],
    ["#24", "1.000s"],
    ["#36", "1.500s"],
  ]);
  assert.ok(contrastRatio(sheet.body.labels.ink, sheet.body.labels.chip_color) >= 7);
  assert.equal(sheet.body.labels.irregular_marked, false);
  await writeFile(join(captureDir, "sheet.png"), Buffer.from(pngOf(sheet), "base64"));
  await writeFile(
    join(captureDir, "receipt.json"),
    `${JSON.stringify(
      {
        clip: sheet.body.clip,
        revision: sheet.body.revision,
        layout,
        labels: sheet.body.labels,
        image: sheet.body.image,
        text_bytes: textBytes(sheet),
        base64_bytes: pngOf(sheet).length,
        cell_hashes: cells.map((cell) => cell.hash),
        snapshot_bytes: snapshotBytes,
        discovery,
        frames: sheet.body.frames,
      },
      null,
      2,
    )}\n`,
  );
  console.log(
    `sheet: ${layout.width}x${layout.height}, ${layout.columns}x${layout.rows} cells at ` +
      `${layout.cell_width}px, ${imageBytes} B PNG, ${textBytes(sheet)} B text, ` +
      `discovery ${sheet.body.discovery.join(", ")}`,
  );

  // --- 2. the fitted camera is shared across every cell
  const times = [0, 0.5, 1, 1.5];
  const four = await storyboard({
    clip: "wave",
    times_s: times,
    layout: { columns: 4, cell_width: 192, cell_height: 192 },
  });
  const two = await storyboard({
    clip: "wave",
    times_s: times,
    layout: { columns: 2, cell_width: 192, cell_height: 192 },
  });
  assert.equal(four.body.layout.columns, 4);
  assert.equal(two.body.layout.columns, 2);
  const fourCells = cellsOf(pngOf(four), four.body.layout);
  const twoCells = cellsOf(pngOf(two), two.body.layout);
  assert.deepEqual(
    fourCells.map((cell) => cell.hash),
    twoCells.map((cell) => cell.hash),
    "the same times in another column layout changed a cell",
  );
  const single = await storyboard({
    clip: "wave",
    times_s: [0.5],
    layout: { cell_width: 192, cell_height: 192 },
  });
  const singleCells = cellsOf(pngOf(single), single.body.layout);
  assert.notEqual(
    singleCells[0].hash,
    fourCells[1].hash,
    "a one-cell fit reproduced a shared sheet cell, so the sheet camera is per cell",
  );
  console.log(
    `camera: 4x192 and 2x192 cells match, single-cell fit differs (${fourCells[1].hash} != ${singleCells[0].hash})`,
  );

  // --- 3. the frame map corresponds, with irregular intervals marked
  const mapped = await storyboard({ clip: "wave", times_s: [0, 0.1, 1.0] });
  assert.equal(mapped.body.sampling, "explicit");
  assert.equal(mapped.body.regular, false);
  assert.deepEqual(mapped.body.irregular, [
    { from_s: 0, to_s: 0.1, gap_s: 0.1 },
    { from_s: 0.1, to_s: 1, gap_s: 0.9 },
  ]);
  assert.deepEqual(
    mapped.body.frames.map((frame) => frame.label),
    ["#0 0.000s", "#2 0.100s", "#24 1.000s"],
  );
  assert.deepEqual(
    mapped.body.frames.map((frame) => frame.cell),
    [
      { column: 0, row: 0 },
      { column: 1, row: 0 },
      { column: 2, row: 0 },
    ],
  );
  for (const frame of mapped.body.frames) {
    assert.equal(frame.frame, Math.round(frame.time_s * 24));
    assert.equal(frame.label, `#${frame.frame} ${frame.time_s.toFixed(3)}s`);
  }
  assert.equal(mapped.body.frames[1].irregular, true);
  const mappedPng = decodePng(Buffer.from(pngOf(mapped), "base64"));
  assert.equal(mappedPng.width, mapped.body.layout.width);
  assert.equal(mappedPng.height, mapped.body.layout.height);
  const mappedLabels = readLabelText(mappedPng, {
    layout: mapped.body.layout,
    geometry: mapped.body.labels.geometry,
    chips: mapped.body.frames.map((frame) => frame.label_chip),
  });
  assert.deepEqual(mappedLabels, [
    ["#0", "0.000s"],
    ["#2!", "0.100s"],
    ["#24!", "1.000s"],
  ]);
  assert.deepEqual(mappedLabels, mapped.body.frames.map((frame) => frame.label_lines));
  assert.equal(mapped.body.labels.irregular_marked, true);
  await writeFile(join(captureDir, "sheet-frame-map.png"), Buffer.from(pngOf(mapped), "base64"));
  console.log(`frame map: ${mapped.body.frames.map((frame) => frame.label).join(" | ")}`);
  console.log(
    `labels read from pixels: ${mappedLabels.map((pair) => pair.join(" ")).join(" | ")}, ` +
      `contrast ${mapped.body.labels.contrast}:1 at scale ${mapped.body.labels.scale}`,
  );

  // --- 4. a one-sample request is one labelled cell
  const one = await storyboard({ clip: "wave", times_s: [0.75] });
  assert.equal(one.body.sample_count, 1);
  assert.equal(one.body.frames.length, 1);
  const [oneFrame] = one.body.frames;
  assert.deepEqual(oneFrame.cell, { column: 0, row: 0 });
  assert.equal(oneFrame.frame, 18);
  assert.equal(oneFrame.time_s, 0.75);
  assert.equal(oneFrame.label, "#18 0.750s");
  const onePng = decodePng(Buffer.from(pngOf(one), "base64"));
  assert.equal(onePng.width, one.body.layout.width);
  assert.equal(onePng.height, one.body.layout.height);
  assert.ok(one.body.layout.caption_height > 0);

  // --- 4b. a tight byte budget still returns one labelled sheet
  const narrow = await storyboard({
    clip: "wave",
    times_s: [0.5],
    layout: { cell_width: 64, cell_height: 64 },
  });
  assert.equal(narrow.result.isError, false, narrow.result.content[0].text);
  const narrowPng = decodePng(Buffer.from(pngOf(narrow), "base64"));
  const narrowLabels = readLabelText(narrowPng, {
    layout: narrow.body.layout,
    geometry: narrow.body.labels.geometry,
    chips: narrow.body.frames.map((frame) => frame.label_chip),
  });
  assert.deepEqual(narrowLabels, [["#12", "0.500s"]]);
  const narrowBytes = Buffer.from(pngOf(narrow), "base64").length;
  assert.equal(narrow.body.image.bytes, narrowBytes);
  const tight = await storyboard({
    clip: "wave",
    times_s: [0.5],
    layout: { cell_width: 64, cell_height: 64 },
    image_budget: { max_bytes: narrowBytes + 64, max_pixels: narrow.body.layout.pixels },
  });
  assert.equal(tight.result.isError, false, tight.result.content[0].text);
  assert.equal(tight.body.image.labels_painted, true);
  await writeFile(join(captureDir, "sheet-tight.png"), Buffer.from(pngOf(tight), "base64"));
  console.log(
    `tight budget: 64px labelled cell ${narrowBytes} B accepted at ${narrowBytes + 64} B, ` +
      `text ${narrowLabels.map((pair) => pair.join(" ")).join(" | ")}`,
  );

  // --- 5. the handle replays without a second render and goes stale
  const first = await storyboard({ clip: "wave", times_s: [0, 1] });
  const replay = await storyboard({ handle: first.body.handle });
  assert.equal(replay.result.isError, false, replay.result.content[0].text);
  assert.equal(replay.body.cached, true);
  assert.deepEqual(replay.body.frames, first.body.frames);
  assert.deepEqual(replay.body.layout, first.body.layout);
  assert.equal(imageOf(replay), undefined, "a replay returned a second image");
  assert.deepEqual(replay.body.discovery, ["animator_inspect"]);
  const edit = await tool("animator_apply", {
    base_revision: first.body.revision,
    command: {
      type: "set_keyframe",
      clip: "wave",
      node: "forearm.R",
      channel: "rotation",
      time_s: 0.5,
      value: 0.25,
      interpolation: { mode: "linear" },
    },
  });
  assert.equal(edit.body.ok, true, edit.result.content[0].text);
  const stale = await failure({ handle: first.body.handle });
  assert.equal(stale.error.code, "handle_stale");
  const expired = await failure({ handle: "sb-9-deadbeef" });
  assert.equal(expired.error.code, "handle_expired");
  const current = await tool("animator_inspect", { mode: "summary" });
  const undone = await tool("animator_undo", { base_revision: current.body.revision });
  assert.equal(undone.body.ok, true, undone.result.content[0].text);
  console.log(`handle: replay ${first.body.handle}, stale and expired refused, edit undone`);

  // --- 6. an oversized render and an oversized budget are refused
  const oversized = await failure({
    clip: "wave",
    times_s: [0, 1],
    image_budget: { max_bytes: 1024 },
  });
  assert.equal(oversized.error.code, "image_budget_exceeded");
  assert.equal(oversized.error.max_bytes, 1024);
  assert.ok(oversized.error.bytes > 1024, `${oversized.error.bytes} did not exceed 1024`);
  const aboveCeiling = await failure({
    clip: "wave",
    times_s: [0, 1],
    image_budget: { max_bytes: 8_000_000 },
  });
  assert.match(aboveCeiling.error.message, /max_bytes must not exceed 4718592/);
  console.log(
    `budget: refused ${oversized.error.bytes} B over 1024, and 8000000 B above the transport ceiling`,
  );

  assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join(" | ")}`);
  console.log(`saved ${join(captureDir, "sheet.png")} and receipt.json`);
} finally {
  if (browser) await browser.close().catch(() => undefined);
  if (child) {
    child.stdin.end();
    await Promise.race([once(child, "exit"), new Promise((done) => setTimeout(done, 3000))]);
    child.kill();
  }
  await server.close();
}
