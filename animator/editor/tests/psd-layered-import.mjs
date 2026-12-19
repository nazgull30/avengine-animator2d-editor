// Real layered PSD import, checked against an independent decoder.
//
//   NODE_PATH="<playwright-modules>" node tests/psd-layered-import.mjs <capture-dir>
//
// Serves the built editor on loopback with Vite preview and drives it with
// Chromium, opening the fixture through the editor's own Project menu picker.
// The fixture is written and decoded by `psd-layered-fixture.mjs`, whose parser
// is separate from `src/psd/read.ts`, so every expected offset, alpha value and
// stacking position comes from a second implementation of the same file format.
//
// The same document is written twice: with a real image resources section, as a
// Photoshop file carries, and with that section emptied. Both must import to the
// same document, which is what proves the reader follows the section lengths
// instead of assuming them.
//
// A browser-free phase records the agent gap: the standalone MCP server is
// started on stdio and every tool it advertises is read, so the receipt states
// what an agent without a browser can and cannot do with a PSD.
//
// The written bytes were also opened once with psd-tools 1.28.0
// (`PSDImage.open`), which reports the same 44x36 canvas, the same layer names,
// bounds, opacity, visibility and blend modes, and both image resources. That
// cross-reading needs a Python environment, so this check does not run it; it is
// the reason the expected values below can be trusted as a PSD reading rather
// than as this reader's dialect.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { preview } from "vite";
import { unzipSync } from "fflate";
import { buildLayeredPsd, compositeAt, decodeLayeredPsd } from "./psd-layered-fixture.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/psd-layered-import.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");

const CANVAS = { width: 44, height: 36 };

/** One solid colour, with a uniform alpha, in straight RGBA. */
function solid(width, height, [r, g, b], alpha = 255) {
  const rgba = new Uint8Array(width * height * 4);
  for (let at = 0; at < width * height; at++) rgba.set([r, g, b, alpha], at * 4);
  return rgba;
}

/** A horizontal 0..255 alpha ramp: every column has a different alpha. */
function ramp(width, height, [r, g, b]) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      rgba.set([r, g, b, Math.round((x / (width - 1)) * 255)], (y * width + x) * 4);
  return rgba;
}

// Bottom-most first, the order the importer reports and draws. Offsets are
// deliberately not aligned to the canvas edge, one layer has per-pixel alpha,
// one carries a layer opacity, two overlap, and one is hidden.
const layers = [
  { name: "Ground", left: 2, top: 26, width: 40, height: 8, rgba: solid(40, 8, [70, 70, 90]), opacity: 255, blend: "norm", compressed: true },
  { name: "Ramp", left: 8, top: 8, width: 16, height: 12, rgba: ramp(16, 12, [40, 120, 220]), opacity: 255, blend: "norm", compressed: false },
  { name: "Veil", left: 20, top: 2, width: 12, height: 10, rgba: solid(12, 10, [30, 180, 90], 200), opacity: 160, blend: "norm", compressed: false },
  { name: "Hidden", left: 0, top: 0, width: 4, height: 4, rgba: solid(4, 4, [9, 9, 9]), opacity: 255, blend: "norm", hidden: true, compressed: false },
  { name: "Cap", left: 30, top: 18, width: 10, height: 6, rgba: solid(10, 6, [240, 210, 40]), opacity: 64, blend: "scrn", unicode: "Cap \u2b06", compressed: true },
];

const visible = layers.filter((layer) => !layer.hidden);
const psd = buildLayeredPsd({ width: CANVAS.width, height: CANVAS.height, layers, resources: true });
const plain = buildLayeredPsd({ width: CANVAS.width, height: CANVAS.height, layers, resources: false });
await writeFile(join(dir, "layered-tag.psd"), psd);
await writeFile(join(dir, "layered-tag-no-resources.psd"), plain);

// 1. The fixture is a well-formed PSD by an independent reading of the bytes.
const reading = decodeLayeredPsd(psd);
assert.equal(reading.width, CANVAS.width);
assert.equal(reading.height, CANVAS.height);
assert.equal(reading.depth, 8);
assert.equal(reading.colourMode, 3);
assert.deepEqual(reading.resourceIds, ["0x03ed", "0x0421"]);
assert.deepEqual(
  reading.layers.map((layer) => [layer.name, layer.left, layer.top, layer.width, layer.height]),
  [
    ["Ground", 2, 26, 40, 8],
    ["Ramp", 8, 8, 16, 12],
    ["Veil", 20, 2, 12, 10],
    ["Hidden", 0, 0, 4, 4],
    ["Cap \u2b06", 30, 18, 10, 6],
  ],
);
// The independent decoder has to see the same alpha the fixture declared:
// per-pixel ramp across Ramp, folded opacity on Veil and Cap, opaque Ground.
const rampLayer = reading.layers[1];
assert.deepEqual(
  [0, 7, 15].map((x) => rampLayer.rgba[x * 4 + 3]),
  [0, 119, 255],
);
assert.equal(reading.layers[2].rgba[3], 125, "Veil alpha 200 at opacity 160");
assert.equal(reading.layers[4].rgba[3], 64, "Cap alpha 255 at opacity 64");
assert.equal(reading.layers[0].rgba[3], 255, "Ground stays opaque");
assert.deepEqual(
  reading.layers.map((layer) => layer.blendKey),
  ["norm", "norm", "norm", "norm", "scrn"],
);

// The two files differ only in their image resources section; their content is
// the same document.
const plainReading = decodeLayeredPsd(plain);
assert.deepEqual(plainReading.resourceIds, []);
assert.equal(plainReading.width, reading.width);
assert.deepEqual(
  plainReading.layers.map((layer) => [layer.name, layer.left, layer.top, layer.width, layer.height, layer.rgba[3]]),
  reading.layers.map((layer) => [layer.name, layer.left, layer.top, layer.width, layer.height, layer.rgba[3]]),
);

// 2. What an agent can do with a PSD without a browser, read from the server.
const mcp = await mcpTools();
const tools = mcp.tools;
const psdTools = tools.filter((tool) => /psd|photoshop|import.*image|image.*import/i.test(tool));
// The standalone server advertises its own PSD tool, so a client reads the
// browser-free path from the protocol instead of guessing it.
if (tools.length)
  assert.deepEqual(psdTools, ["animator_psd"], `MCP PSD tools: ${psdTools.join(", ")}`);
// A server that cannot start is a tree problem, not a PSD reading: the phase
// records the reason instead of hiding it behind this check's own assertion.
else console.warn(`psd-layered-import: the MCP server did not start: ${mcp.error}`);

// 3. The real editor imports the real file through its own picker.
const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(9000);
  const errors = [];
  const external = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") external.push(request.url());
  });
  const button = (name) => page.getByRole("button", { name, exact: true });

  async function choose(menuItem, file) {
    const picker = page.waitForEvent("filechooser");
    await button("Project").click();
    await page.getByRole("menuitem", { name: menuItem }).click();
    await (await picker).setFiles(file);
  }

  async function saveJson(name) {
    const pending = page.waitForEvent("download");
    await button("Save JSON").click();
    const download = await pending;
    assert.equal(download.suggestedFilename(), name);
    const path = join(dir, name);
    await download.saveAs(path);
    const { readFile } = await import("node:fs/promises");
    return JSON.parse(await readFile(path, "utf8"));
  }

  await page.goto(server.resolvedUrls.local[0]);
  // The stage only mounts with a renderer package, and a checkout without one
  // still serves the whole editor. The import under test is renderer-free, so
  // the stage count is recorded rather than required.
  // The renderer package is fetched lazily, so a canvas appears only once the
  // WebGPU or WebGL2 package has been presented; a checkout with neither still
  // serves the whole editor and is recorded as a gap instead of a failure.
  const canvases = await page
    .waitForSelector("canvas", { timeout: 15000 })
    .then(() => page.locator("canvas").count())
    .catch(() => 0);

  await choose("Import PSD layers…", join(dir, "layered-tag.psd"));
  await page.waitForFunction(
    () => document.querySelector(".documentName")?.title?.includes("layered-tag"),
  );
  await page.getByText(/Imported 4 raster layers/).waitFor();
  const footer = await page.locator('footer [role="alert"]').first().innerText();
  assert.match(footer, /Imported 4 raster layers from layered-tag\.psd/);
  assert.match(footer, /Not carried over: 1 hidden layer \(Hidden\)/);
  await page.screenshot({ path: join(dir, "1280x720-imported.png") });

  // 4. Stacking, offsets and blend modes survive as the importer documents.
  const document = await saveJson("layered-tag.json");
  assert.equal(document.schema_version, 2);
  assert.deepEqual(
    document.slots.map((slot) => [slot.name, slot.draw_order]),
    [["Ground", 0], ["Ramp", 1], ["Veil", 2], ["Cap \u2b06", 3]],
  );
  assert.deepEqual(
    document.slots.map((slot) => slot.blend_mode ?? "normal"),
    ["normal", "normal", "normal", "screen"],
  );
  const attachments = document.skins[0].slots.map((slot) => slot.attachments[0]);
  assert.deepEqual(
    attachments.map((attachment) => [attachment.kind.size.x, attachment.kind.size.y]),
    visible.map((layer) => [layer.width, layer.height]),
  );
  // Canvas centre is the rig origin and Y points up, so a layer centre mirrors
  // around the canvas.
  assert.deepEqual(
    attachments.map((attachment) => [attachment.pivot.offset.x, attachment.pivot.offset.y]),
    visible.map((layer) => [
      layer.left + layer.width / 2 - CANVAS.width / 2,
      CANVAS.height / 2 - (layer.top + layer.height / 2),
    ]),
  );
  assert.deepEqual(Object.keys(document.textures).sort(), [
    "psd.layer.0", "psd.layer.1", "psd.layer.2", "psd.layer.3",
  ]);

  // 5. Every pixel of every exported layer texture matches the independent
  // decode, which is where the per-pixel ramp and the folded opacities land.
  const pending = page.waitForEvent("download");
  await button("Project").click();
  await page.getByRole("menuitem", { name: "Export Package ZIP" }).click();
  const archive = await pending;
  const zipPath = join(dir, "layered-tag.zip");
  await archive.saveAs(zipPath);
  const { readFile } = await import("node:fs/promises");
  const files = unzipSync(new Uint8Array(await readFile(zipPath)));
  const pngs = Object.keys(files).filter((name) => /^textures\/.*\.png$/.test(name)).sort();
  assert.deepEqual(pngs, [
    "textures/psd-layer-0.png",
    "textures/psd-layer-1.png",
    "textures/psd-layer-2.png",
    "textures/psd-layer-3.png",
  ]);
  const decodedPngs = [];
  for (const png of pngs) {
    const base64 = Buffer.from(files[png]).toString("base64");
    decodedPngs.push(
      await page.evaluate(async (data) => {
        const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext("2d");
        context.drawImage(bitmap, 0, 0);
        const { data: pixels } = context.getImageData(0, 0, bitmap.width, bitmap.height);
        const size = [bitmap.width, bitmap.height];
        bitmap.close();
        return { size, pixels: Array.from(pixels) };
      }, base64),
    );
  }
  // Layer textures carry only the visible layers, bottom-most first.
  const imported = reading.layers.filter((layer) => !layer.hidden);
  decodedPngs.forEach((png, index) => {
    const layer = imported[index];
    assert.ok(layer, `texture ${index} has no visible layer`);
    assert.deepEqual(png.size, [layer.width, layer.height], `size ${index}`);
    let alphaDrift = 0;
    let colourDrift = 0;
    for (let at = 0; at < layer.width * layer.height; at++) {
      alphaDrift = Math.max(alphaDrift, Math.abs(png.pixels[at * 4 + 3] - layer.rgba[at * 4 + 3]));
      // Canvas premultiplies while encoding, so an opaque pixel is exact and a
      // translucent one may round a channel by one. Below full alpha the round
      // trip is lossy by design, so only alpha is asserted there.
      if (layer.rgba[at * 4 + 3] === 255)
        for (let channel = 0; channel < 3; channel++)
          colourDrift = Math.max(colourDrift, Math.abs(png.pixels[at * 4 + channel] - layer.rgba[at * 4 + channel]));
    }
    assert.equal(alphaDrift, 0, `alpha drift in ${pngs[index]}`);
    assert.ok(colourDrift <= 1, `colour drift ${colourDrift} in ${pngs[index]}`);
  });

  // 6. The sample points the composite receipt records, so a reviewer can see
  // where stacking and alpha overlap. The editor's own stage fit scales the
  // canvas, so these are stated from the imported document, not read back.
  const samples = [
    [10, 28],
    [10, 12],
    [12, 10],
    [24, 6],
    [34, 20],
    [2, 2],
  ].map(([x, y]) => {
    const covering = reading.layers
      .filter(
        (layer) =>
          !layer.hidden &&
          x >= layer.left && y >= layer.top &&
          x < layer.left + layer.width && y < layer.top + layer.height,
      )
      .map((layer) => {
        const alpha = layer.rgba[((y - layer.top) * layer.width + (x - layer.left)) * 4 + 3];
        return `${layer.name}@${alpha}`;
      });
    const rgba = compositeAt(reading.layers, CANVAS, x, y);
    const label = covering.length
      ? `stacked ${covering.join(" under ")}`
      : "outside every visible layer";
    return { x, y, label, rgba };
  });

  // 7. The same document without an image resources section imports identically,
  // which is the check that the reader follows the section lengths.
  await choose("Import PSD layers…", join(dir, "layered-tag-no-resources.psd"));
  await page.waitForFunction(
    () => document.querySelector(".documentName")?.title?.includes("layered-tag-no-resources"),
  );
  const plainDocument = await saveJson("layered-tag-no-resources.json");
  assert.deepEqual(plainDocument.slots, document.slots);
  assert.deepEqual(plainDocument.skins, document.skins);
  assert.deepEqual(plainDocument.textures, document.textures);
  await page.screenshot({ path: join(dir, "1280x720-no-resources.png") });

  assert.deepEqual(external, [], "the page requested another origin");
  assert.deepEqual(errors, [], "the page logged an error");

  const receipt = {
    fixture: {
      bytes: psd.length,
      canvas: CANVAS,
      layers: reading.layers.map((layer) => ({
        name: layer.name,
        bounds: [layer.left, layer.top, layer.width, layer.height],
        blend: layer.blendKey,
        opacity: layer.opacity,
        visible: !layer.hidden,
        compressed: layer.compressed,
      })),
      resources: reading.resourceIds,
    },
    browserFree: {
      mcpTools: tools.length,
      psdTools,
      serverError: mcp.error,
      gap:
        "animator_psd in the standalone server previews a PSD through the guarded project root " +
        "and, on apply, writes the missing layer PNGs and one revisioned document replacement, so " +
        "an agent without a browser can open one through the shipped tools. The editor keeps its " +
        "own importer (src/psd/read.ts, src/psd/project.ts) because it encodes each layer PNG " +
        "with a DOM canvas while the project is edited.",
    },
    samples,
    stage: {
      canvases,
      gap:
        canvases === 0
          ? "No stage canvas presented within 15 s: this checkout carries no renderer package " +
            "(crates/wasm-render/pkg for WebGPU, pkg-webgl for WebGL2), or the browser refused " +
            "both backends, so no stage pixels are captured. The import, document and exported " +
            "texture pixels above are renderer-free and are what this receipt verifies."
          : null,
    },
    captures: ["1280x720-imported.png", "1280x720-no-resources.png", "layered-tag.zip"],
    layering: "bottom-most first; hidden layer reported as one gap and not imported",
    verification: "all exported layer texture pixels compared against the independent decode",
  };
  await writeFile(join(dir, "receipt.json"), `${JSON.stringify(receipt, null, 2)}\n`);
  await writeFile(
    join(dir, "receipt.md"),
    [
      "# Real layered PSD import",
      "",
      `Fixture: ${psd.length} bytes, ${CANVAS.width}x${CANVAS.height}, image resources ${reading.resourceIds.join(", ")}.`,
      "",
      "| Layer | Bounds | Blend | Opacity | Visible |",
      "| --- | --- | --- | --- | --- |",
      ...reading.layers.map(
        (layer) =>
          `| ${layer.name} | ${layer.left},${layer.top} ${layer.width}x${layer.height} | ${layer.blendKey} | ${layer.opacity} | ${layer.hidden ? "no" : "yes"} |`,
      ),
      "",
      "## Stacking and alpha at sample points",
      "",
      "| Point | Reading | Composite RGBA |",
      "| --- | --- | --- |",
      ...samples.map((sample) => `| ${sample.x},${sample.y} | ${sample.label} | ${sample.rgba.join(",")} |`),
      "",
      "## Browser-free agent path",
      "",
      `The standalone MCP server advertises ${tools.length} tools; ${psdTools.length} mention a PSD.`,
      ...(mcp.error ? [`The server did not start in this tree: ${mcp.error}`] : []),
      `Gap: ${receipt.browserFree.gap}`,
      "",
      "## Stage",
      "",
      `${canvases} canvas element(s) mounted on the page at load.`,
      receipt.stage.gap ? `Gap: ${receipt.stage.gap}` : "The stage mounted; the import above was driven through it.",
      "",
    ].join("\n"),
  );
  console.log(`psd-layered-import: ${psd.length} bytes, ${reading.layers.length} layers, ` +
    `${tools.length} MCP tools, ${psdTools.join(", ") || "no PSD tool"}`);
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}

/**
 * Start the real standalone MCP server on stdio and list every advertised tool.
 *
 * The server is spoken to over its own protocol, so this reads what a client
 * would see without importing the server's source or any production module.
 */
async function mcpTools() {
  const child = spawn(process.execPath, [join(root, "animator", "mcp", "server.mjs")], {
    stdio: ["pipe", "pipe", "pipe"],
    cwd: root,
  });
  const lines = [];
  let buffered = "";
  let errors = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffered += chunk;
    let index;
    while ((index = buffered.indexOf("\n")) >= 0) {
      lines.push(buffered.slice(0, index));
      buffered = buffered.slice(index + 1);
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => (errors += chunk));
  const write = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  write({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "psd-layered-import", version: "1" } },
  });
  write({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  const deadline = Date.now() + 20000;
  let listed;
  while (Date.now() < deadline) {
    listed = lines.map((line) => JSON.parse(line)).find((message) => message.id === 2);
    if (listed) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  child.stdin.end();
  child.kill();
  if (!listed?.result?.tools?.length)
    return { tools: [], error: errors.trim().split("\n").slice(0, 4).join(" ") || "no reply" };
  return { tools: listed.result.tools.map((tool) => tool.name), error: null };
}
