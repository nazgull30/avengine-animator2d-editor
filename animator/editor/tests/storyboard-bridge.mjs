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
// Coverage here adds one handle detail section: a crop, a pose strip and an
// onion skin copied out of the stored sheet over the same bridge, their pixels
// compared with the sheet they came from, the handle staleness refusals, and
// the measured bytes and wall clock a detail saves against a fresh render.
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
import { GHOST_TINT_STRENGTH } from "../../mcp/storyboard-detail.mjs";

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

/** Where one row-major cell sits in a sheet, caption band included. */
function rectOfCell(layout, index) {
  return {
    x: (index % layout.columns) * layout.cell_width,
    y: Math.floor(index / layout.columns) * (layout.cell_height + layout.caption_height),
    width: layout.cell_width,
    height: layout.cell_height + layout.caption_height,
  };
}

/** Copy one rectangle out of a decoded RGBA image. */
function regionOf(image, rect) {
  const pixels = Buffer.alloc(rect.width * rect.height * 4);
  const rowBytes = rect.width * 4;
  for (let y = 0; y < rect.height; y += 1) {
    const from = ((rect.y + y) * image.width + rect.x) * 4;
    image.pixels.copy(pixels, y * rowBytes, from, from + rowBytes);
  }
  return pixels;
}

const clientBytes = (answer) =>
  textBytes(answer) + Buffer.from(imageOf(answer)?.data ?? "", "base64").length;

/**
 * Recompose an onion skin from the sheet cells the reply names, using the
 * documented ghost formula and the constants the detail module exports.
 * Matching the reply pixel for pixel proves the pixels came from the capture.
 */
function expectedOnion(sheet, layout, anchor, ghosts, tint) {
  const pixels = regionOf(sheet, rectOfCell(layout, anchor));
  for (const ghost of [...ghosts].sort((left, right) => left.alpha - right.alpha)) {
    const cell = regionOf(sheet, rectOfCell(layout, ghost.index));
    for (let at = 0; at < pixels.length; at += 4) {
      const ghostAlpha = cell[at + 3] / 255;
      if (ghostAlpha === 0) continue;
      const mix = ghost.alpha * ghostAlpha;
      for (let channel = 0; channel < 3; channel += 1) {
        const source =
          cell[at + channel] * (1 - GHOST_TINT_STRENGTH) +
          tint[ghost.side][channel] * GHOST_TINT_STRENGTH;
        pixels[at + channel] = Math.round(pixels[at + channel] * (1 - mix) + source * mix);
      }
      pixels[at + 3] = Math.max(pixels[at + 3], Math.round(ghost.alpha * 255));
    }
  }
  return pixels;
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

  // --- 7. details copy the stored sheet instead of rendering again
  const detailSheet = await storyboard({
    clip: "wave",
    times_s: [0, 0.5, 1, 1.5],
    layout: { columns: 4, cell_width: 192, cell_height: 192 },
  });
  assert.equal(detailSheet.result.isError, false, detailSheet.result.content[0].text);
  const detailSheetImage = decodePng(Buffer.from(pngOf(detailSheet), "base64"));
  const detailLayout = detailSheet.body.layout;
  const detailHandle = detailSheet.body.handle;
  const detailSheetBytes = clientBytes(detailSheet);
  assert.equal(detailLayout.caption_height, 40);

  // 7a. a crop is the stored cell, pixel for pixel, and carries no plan
  const cropStarted = performance.now();
  const crop = await storyboard({ handle: detailHandle, detail: { kind: "crop", cell: 1 } });
  const cropMs = performance.now() - cropStarted;
  assert.equal(crop.result.isError, false, crop.result.content[0].text);
  assert.equal(crop.body.cached, true);
  assert.equal(crop.body.reused_capture, true);
  assert.deepEqual(crop.body.discovery, ["animator_inspect"]);
  assert.deepEqual(crop.body.cells, [1]);
  assert.deepEqual(crop.body.crop, rectOfCell(detailLayout, 1));
  assert.equal(crop.body.sampling, undefined, "a detail replayed a plan");
  assert.equal(crop.body.labels, undefined, "a detail repainted labels");
  assert.equal(
    crop.result.content.filter((item) => item?.type === "image").length,
    1,
    "a detail returned more than one image",
  );
  const cropPng = decodePng(Buffer.from(pngOf(crop), "base64"));
  assert.equal(cropPng.width, detailLayout.cell_width);
  assert.equal(cropPng.height, detailLayout.cell_height + detailLayout.caption_height);
  assert.equal(crop.body.image.bytes, Buffer.from(pngOf(crop), "base64").length);
  assert.equal(
    digest(regionOf(cropPng, { x: 0, y: 0, width: cropPng.width, height: cropPng.height })),
    digest(regionOf(detailSheetImage, rectOfCell(detailLayout, 1))),
    "the crop does not reproduce the sheet cell it names",
  );
  console.log(
    `detail crop: cell 1 ${cropPng.width}x${cropPng.height} ${crop.body.image.bytes} B PNG, ` +
      `${textBytes(crop)} B text in ${cropMs.toFixed(1)} ms, discovery ${crop.body.discovery.join(", ")}`,
  );

  // 7b. a time range copies every captured cell it covers
  const range = await storyboard({
    handle: detailHandle,
    detail: { kind: "crop", start_s: 0.4, end_s: 1.6 },
  });
  assert.equal(range.result.isError, false, range.result.content[0].text);
  assert.deepEqual(range.body.cells, [1, 2, 3]);
  assert.deepEqual(range.body.crop, { x: 192, y: 0, width: 576, height: 232 });
  assert.deepEqual(range.body.detail.range_s, { start_s: 0.4, end_s: 1.6 });
  const rangePng = decodePng(Buffer.from(pngOf(range), "base64"));
  assert.equal(
    digest(regionOf(rangePng, { x: 0, y: 0, width: rangePng.width, height: rangePng.height })),
    digest(regionOf(detailSheetImage, range.body.crop)),
    "the range crop is not the sheet region it reports",
  );
  const byTime = await storyboard({
    handle: detailHandle,
    detail: { kind: "crop", time_s: 0.45 },
  });
  assert.deepEqual(byTime.body.cells, [1]);
  assert.equal(byTime.body.frames[0].time_s, 0.5);
  assert.equal(byTime.body.detail.requested_s, 0.45);
  console.log(
    `detail range: ${range.body.cells.join(", ")} as ${rangePng.width}x${rangePng.height}, ` +
      `time 0.45 s snapped to ${byTime.body.frames[0].time_s} s`,
  );

  // 7c. a pose strip is those cells side by side, exactly as captured
  const posesStarted = performance.now();
  const poses = await storyboard({ handle: detailHandle, detail: { kind: "poses", cell: 1 } });
  const posesMs = performance.now() - posesStarted;
  assert.equal(poses.result.isError, false, poses.result.content[0].text);
  assert.deepEqual(poses.body.cells, [0, 1, 2]);
  assert.equal(poses.body.center, 1);
  assert.equal(poses.body.neighbors, 1);
  assert.equal(poses.body.anchor.time_s, 0.5);
  const posesPng = decodePng(Buffer.from(pngOf(poses), "base64"));
  assert.equal(posesPng.width, detailLayout.cell_width * 3);
  assert.equal(posesPng.height, detailLayout.cell_height + detailLayout.caption_height);
  for (const [position, index] of poses.body.cells.entries()) {
    const expected = regionOf(detailSheetImage, rectOfCell(detailLayout, index));
    const width = detailLayout.cell_width;
    const height = detailLayout.cell_height + detailLayout.caption_height;
    const actual = Buffer.alloc(expected.length);
    for (let y = 0; y < height; y += 1) {
      const from = (y * posesPng.width + position * width) * 4;
      posesPng.pixels.copy(actual, y * width * 4, from, from + width * 4);
    }
    assert.equal(digest(actual), digest(expected), `cell ${index} moved in the strip`);
  }
  const clamped = await storyboard({
    handle: detailHandle,
    detail: { kind: "poses", cell: 0, neighbors: 2 },
  });
  assert.deepEqual(clamped.body.cells, [0, 1, 2]);
  assert.equal(clamped.body.center, 0);
  assert.equal(clamped.body.neighbors, 2);
  console.log(
    `detail poses: ${posesPng.width}x${posesPng.height} ${poses.body.image.bytes} B PNG in ` +
      `${posesMs.toFixed(1)} ms, centred on cell 1, cell 0 with 2 neighbours clamped to ` +
      `${clamped.body.cells.join(", ")}`,
  );

  // 7d. an onion skin ghosts those captured neighbours over the anchor
  const onionStarted = performance.now();
  const onion = await storyboard({
    handle: detailHandle,
    detail: { kind: "onion", time_s: 0.5, neighbors: 2 },
  });
  const onionMs = performance.now() - onionStarted;
  assert.equal(onion.result.isError, false, onion.result.content[0].text);
  assert.equal(onion.body.anchor.time_s, 0.5);
  assert.equal(onion.body.anchor_snapped_s, 0);
  assert.deepEqual(
    onion.body.ghosts.map((ghost) => [ghost.index, ghost.side, ghost.alpha]),
    [[0, "previous", 0.35], [2, "next", 0.35], [3, "next", 0.18]],
  );
  assert.deepEqual(onion.body.tint, { previous: [255, 72, 72], next: [72, 128, 255] });
  const onionPng = decodePng(Buffer.from(pngOf(onion), "base64"));
  assert.equal(onionPng.width, detailLayout.cell_width);
  assert.equal(onionPng.height, detailLayout.cell_height + detailLayout.caption_height);
  assert.equal(
    digest(onionPng.pixels),
    digest(expectedOnion(detailSheetImage, detailLayout, 1, onion.body.ghosts, onion.body.tint)),
    "the onion skin does not composite the captured ghosts over the anchor",
  );
  console.log(
    `detail onion: ${onionPng.width}x${onionPng.height} ${onion.body.image.bytes} B PNG in ` +
      `${onionMs.toFixed(1)} ms, ` +
      `${onion.body.ghosts.map((ghost) => `${ghost.index}:${ghost.side}@${ghost.alpha}`).join(", ")}`,
  );

  // 7e. a detail cannot outgrow the sheet or name cells it never captured
  const tooCells = await failure({
    handle: detailHandle,
    detail: { kind: "crop", cells: [0, 2] },
  });
  assert.equal(tooCells.error.code, "cells_not_contiguous");
  const noCell = await failure({ handle: detailHandle, detail: { kind: "crop", cell: 9 } });
  assert.equal(noCell.error.code, "cell_out_of_range");
  const tooBig = await failure({
    handle: detailHandle,
    detail: { kind: "crop", start_s: 0, end_s: 1.5, max_bytes: 2048 },
  });
  assert.equal(tooBig.error.code, "image_budget_exceeded");
  assert.ok(tooBig.error.bytes > 2048, `${tooBig.error.bytes} did not exceed 2048`);
  console.log(
    `detail bounds: ${tooCells.error.code}, ${noCell.error.code}, ` +
      `${tooBig.error.code} at ${tooBig.error.bytes} B over 2048`,
  );

  // 7f. the detail belongs to the handle, so an edit makes it stale
  const detailEdit = await tool("animator_apply", {
    base_revision: detailSheet.body.revision,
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
  assert.equal(detailEdit.body.ok, true, detailEdit.result.content[0].text);
  const staleDetail = await failure({ handle: detailHandle, detail: { kind: "poses", cell: 1 } });
  assert.equal(staleDetail.error.code, "handle_stale");
  const goneDetail = await failure({
    handle: "sb-9-deadbeef",
    detail: { kind: "onion", cell: 0 },
  });
  assert.equal(goneDetail.error.code, "handle_expired");
  const undoDetail = await tool("animator_inspect", { mode: "summary" });
  const restored = await tool("animator_undo", { base_revision: undoDetail.body.revision });
  assert.equal(restored.body.ok, true, restored.result.content[0].text);
  console.log(`detail handles: stale and expired refused, edit undone`);

  // 7g. what a detail saves against fetching the sheet or rendering again
  const oneStarted = performance.now();
  const oneRender = await storyboard({
    clip: "wave",
    times_s: [0.5],
    layout: { cell_width: 192, cell_height: 192 },
  });
  const oneMs = performance.now() - oneStarted;
  const threeStarted = performance.now();
  const threeRender = await storyboard({
    clip: "wave",
    times_s: [0, 0.5, 1],
    layout: { columns: 3, cell_width: 192, cell_height: 192 },
  });
  const threeMs = performance.now() - threeStarted;
  const cropBytes = clientBytes(crop);
  const posesBytes = clientBytes(poses);
  const onionBytes = clientBytes(onion);
  assert.ok(cropBytes < detailSheetBytes, `crop ${cropBytes} B over a sheet refetch ${detailSheetBytes} B`);
  assert.ok(posesBytes < detailSheetBytes, `poses ${posesBytes} B over a sheet refetch ${detailSheetBytes} B`);
  assert.equal(oneRender.result.isError, false, oneRender.result.content[0].text);
  assert.equal(threeRender.result.isError, false, threeRender.result.content[0].text);
  console.log(
    `detail savings: crop ${cropBytes} B/${cropMs.toFixed(1)} ms vs one-cell render ` +
      `${clientBytes(oneRender)} B/${oneMs.toFixed(1)} ms, poses ${posesBytes} B/${posesMs.toFixed(1)} ms vs ` +
      `three-cell render ${clientBytes(threeRender)} B/${threeMs.toFixed(1)} ms, onion ${onionBytes} B ` +
      `vs a sheet refetch ${detailSheetBytes} B`,
  );
  console.log(
    `detail discovery: one inspect summary read, ${textBytes(crop)} B text against ` +
      `${discoveryBytes} B for the plan's ${sheet.body.discovery.join(" + ")}`,
  );

  await writeFile(join(captureDir, "detail-crop.png"), Buffer.from(pngOf(crop), "base64"));
  await writeFile(join(captureDir, "detail-poses.png"), Buffer.from(pngOf(poses), "base64"));
  await writeFile(join(captureDir, "detail-onion.png"), Buffer.from(pngOf(onion), "base64"));
  await writeFile(
    join(captureDir, "detail-receipt.json"),
    `${JSON.stringify(
      {
        handle: detailHandle,
        revision: detailSheet.body.revision,
        layout: detailLayout,
        sheet: { text_bytes: textBytes(detailSheet), png_bytes: Buffer.from(pngOf(detailSheet), "base64").length },
        crop: {
          cells: crop.body.cells,
          png_bytes: crop.body.image.bytes,
          text_bytes: textBytes(crop),
          elapsed_ms: Number(cropMs.toFixed(1)),
          discovery: crop.body.discovery,
        },
        range: { cells: range.body.cells, crop: range.body.crop, png_bytes: range.body.image.bytes },
        poses: {
          cells: poses.body.cells,
          center: poses.body.center,
          png_bytes: poses.body.image.bytes,
          text_bytes: textBytes(poses),
          elapsed_ms: Number(posesMs.toFixed(1)),
        },
        onion: {
          ghosts: onion.body.ghosts,
          tint: onion.body.tint,
          png_bytes: onion.body.image.bytes,
          text_bytes: textBytes(onion),
          elapsed_ms: Number(onionMs.toFixed(1)),
        },
        comparison: {
          one_cell_render: { bytes: clientBytes(oneRender), elapsed_ms: Number(oneMs.toFixed(1)) },
          three_cell_render: { bytes: clientBytes(threeRender), elapsed_ms: Number(threeMs.toFixed(1)) },
          sheet_bytes: detailSheetBytes,
          plan_discovery_bytes: discoveryBytes,
        },
      },
      null,
      2,
    )}\n`,
  );

  assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join(" | ")}`);
  console.log(`saved ${join(captureDir, "sheet.png")}, detail crops and detail-receipt.json`);
} finally {
  if (browser) await browser.close().catch(() => undefined);
  if (child) {
    child.stdin.end();
    await Promise.race([once(child, "exit"), new Promise((done) => setTimeout(done, 3000))]);
    child.kill();
  }
  await server.close();
}
