#!/usr/bin/env node
// Live WebGL2 Review Player browser check.
//
//   NODE_PATH=<playwright-modules> node animator/review/tests/live-player.mjs [outDir]
//   (optional CHROMIUM_PATH override, PLAYWRIGHT_BROWSERS_PATH respected)
//
// Generates a self-contained file:// HTML from the real production player
// script and wasm-inline builder, using the committed JSON adapter and the
// production-discovered WebGL2 package (animator/editor/dist/webgl2 then
// animator/crates/wasm-render/pkg-webgl; optional AVENGINE_ANIMATOR_REVIEW_WEBGL2_PACKAGE
// or legacy AVENGINE_ANIMATOR_REVIEW_RENDER_PKG override) plus the Fabric example. Verifies offline WebGL2 textured playback, pose changes, camera
// zoom/pan/reset, resize, JSON and RON document loading, failure cleanup,
// abort/dispose and canvas reuse. No external publication or network access.

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { inflateSync } from "node:zlib";

import { assembleReviewHtml } from "../builder/assemble-html.mjs";
import { transformWasmGlue } from "../builder/wasm-inline.mjs";
import { loadTestReviewAssets, rendererPackageFromAssets } from "./webgl2-package.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");
const OUT_DIR = resolve(process.argv[2] || join(ROOT, "runs/live-player"));
const HTML_PATH = join(OUT_DIR, "live-player.html");
const EVIDENCE_NAME = "live-player-receipt.json";
const ASSEMBLED_PATH = join(OUT_DIR, "assembled.html");

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch (error) {
  console.error(`failed: playwright is unavailable (${String(error.message).split("\n")[0]})`);
  process.exit(1);
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function scriptSafeJson(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

async function readText(relative) {
  return readFile(join(ROOT, relative), "utf8");
}

async function readBytes(relative) {
  return readFile(join(ROOT, relative));
}

async function makeJsonDocument(adapterGlue, adapterWasm, ronText) {
  const sandbox = { WebAssembly, TextDecoder, TextEncoder, console };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(
    transformWasmGlue(adapterGlue, { key: "json-adapter" }),
    sandbox,
    { filename: "adapter-glue.js" },
  );
  const adapter = await sandbox.ReviewPlayerRuntime.factories["json-adapter"](
    new Uint8Array(adapterWasm),
  );
  const animator = new adapter.Animator();
  const loaded = JSON.parse(animator.load_ron(ronText));
  if (!loaded.ok) throw new Error(`adapter load_ron failed: ${JSON.stringify(loaded.error)}`);
  const exported = JSON.parse(animator.export_json());
  if (!exported.ok || typeof exported.document !== "string") {
    throw new Error("adapter export_json failed");
  }
  animator.free();
  return exported.document;
}

function payloadTag(id, bytes) {
  const encoded = Buffer.from(bytes).toString("base64");
  return `<script type="application/octet-stream" data-payload="${id}" data-bytes="${bytes.length}">${encoded}</script>`;
}

function decodePng(buffer) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!buffer.subarray(0, 8).equals(signature)) throw new Error("not a PNG screenshot");
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
  }
  if (bitDepth !== 8 || interlace !== 0) {
    throw new Error(`unsupported screenshot PNG (depth ${bitDepth}, interlace ${interlace})`);
  }
  const channels =
    colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0;
  if (channels === 0) throw new Error(`unsupported screenshot color type ${colorType}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  let previous = Buffer.alloc(stride);
  let cursor = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[cursor];
    cursor += 1;
    const row = Buffer.from(raw.subarray(cursor, cursor + stride));
    cursor += stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? row[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;
      let value = row[x];
      if (filter === 1) value = (value + left) & 255;
      else if (filter === 2) value = (value + up) & 255;
      else if (filter === 3) value = (value + ((left + up) >> 1)) & 255;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value = (value + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft)) & 255;
      } else if (filter !== 0) {
        throw new Error(`unsupported PNG filter ${filter}`);
      }
      row[x] = value;
    }
    row.copy(pixels, y * stride);
    previous = row;
  }
  const rgba = Buffer.alloc(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    const source = index * channels;
    const target = index * 4;
    if (channels >= 3) {
      rgba[target] = pixels[source];
      rgba[target + 1] = pixels[source + 1];
      rgba[target + 2] = pixels[source + 2];
      rgba[target + 3] = channels === 4 ? pixels[source + 3] : 255;
    } else {
      rgba[target] = pixels[source];
      rgba[target + 1] = pixels[source];
      rgba[target + 2] = pixels[source];
      rgba[target + 3] = channels === 2 ? pixels[source + 1] : 255;
    }
  }
  return { width, height, rgba };
}

const BACKGROUND = [0x10, 0x18, 0x20];

function imageStats(image) {
  let painted = 0;
  let minX = image.width;
  let minY = image.height;
  let maxX = -1;
  let maxY = -1;
  const colours = new Set();
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const at = (y * image.width + x) * 4;
      const r = image.rgba[at];
      const g = image.rgba[at + 1];
      const b = image.rgba[at + 2];
      if (
        Math.abs(r - BACKGROUND[0]) > 3 ||
        Math.abs(g - BACKGROUND[1]) > 3 ||
        Math.abs(b - BACKGROUND[2]) > 3
      ) {
        painted += 1;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (colours.size <= 4096) colours.add((r << 16) | (g << 8) | b);
      }
    }
  }
  return {
    width: image.width,
    height: image.height,
    painted,
    colours: colours.size,
    box: painted > 0 ? [minX, minY, maxX, maxY] : null,
    hash: sha256(image.rgba).slice(0, 16),
  };
}

function imageDiff(first, second) {
  if (first.width !== second.width || first.height !== second.height) {
    return { sameSize: false, differingPixels: -1, maxChannelDelta: 255 };
  }
  let differingPixels = 0;
  let maxChannelDelta = 0;
  for (let at = 0; at < first.rgba.length; at += 4) {
    let pixelDelta = 0;
    for (let channel = 0; channel < 3; channel += 1) {
      const delta = Math.abs(first.rgba[at + channel] - second.rgba[at + channel]);
      if (delta > pixelDelta) pixelDelta = delta;
      if (delta > maxChannelDelta) maxChannelDelta = delta;
    }
    if (pixelDelta > 0) differingPixels += 1;
  }
  return { sameSize: true, differingPixels, maxChannelDelta };
}

function assertCheck(condition, message) {
  if (!condition) throw new Error(message);
}

// ---------------------------------------------------------------------------
// Build the standalone HTML fixture.

let assets;
try {
  assets = await loadTestReviewAssets({ env: process.env });
} catch (error) {
  console.error(`failed: ${error?.message || error}`);
  process.exit(1);
}

const wasmModeSource = assets.scripts.wasmMode;
const adapterGlue = await readText("animator/crates/wasm/pkg/avengine_animator_wasm.js");
const adapterWasm = await readBytes("animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm");
const rendererWasm = rendererPackageFromAssets(assets).bytes;
const ronText = await readText("examples/fabric/animator.ron");
const jsonText = await makeJsonDocument(adapterGlue, adapterWasm, ronText);
const fabricPng = await readBytes("examples/fabric/parts/fabric.png");

const runtimeScript = assets.runtimeGlue;

const captureWidth = 640;
const captureHeight = 480;
const documentPayload = new TextEncoder().encode(ronText);
const jsonPayload = new TextEncoder().encode(jsonText);

const deck = {
  format: "avengine.animator.review",
  version: 1,
  wire: 1,
  mode: "interactive",
  title: "Fabric live",
  language: "en",
  background: "#101820",
  capture: {
    width: captureWidth,
    height: captureHeight,
    fps: 50,
    stepMs: 20,
    camera: { scope: "clip", fit: "artwork", paddingPx: 16, explicit: null },
  },
  player: { defaultProject: "p0", defaultClip: "breeze", loopDefault: true, speeds: [0.25, 0.5, 1, 2] },
  projects: [
    {
      id: "p0",
      name: "Fabric",
      source: {
        kind: "editor-current",
        path: null,
        revision: 1,
        documentFormat: "ron",
        documentVersion: 2,
        documentSha256: sha256(Buffer.from(documentPayload)),
      },
      clips: [
        {
          id: "breeze",
          label: "Breeze",
          durationMs: 2000,
          holdMs: 0,
          looping: true,
          still: false,
          camera: { scale: 1.2, originPx: [320, 240] },
        },
        {
          id: "gust",
          label: "Gust",
          durationMs: 1000,
          holdMs: 0,
          looping: true,
          still: false,
          camera: { scale: 1.2, originPx: [320, 240] },
        },
      ],
      document: { payload: "p0-doc", format: "ron", encoding: "utf-8" },
      textures: [
        {
          asset: "fabric",
          mime: "image/png",
          payload: "p0-tex0",
          width: 0,
          height: 0,
          sha256: sha256(fabricPng),
        },
      ],
    },
    {
      id: "p1",
      name: "Fabric JSON",
      source: {
        kind: "mcp-project",
        path: "examples/fabric/animator.json",
        revision: 1,
        documentFormat: "json",
        documentVersion: 2,
        documentSha256: sha256(Buffer.from(jsonPayload)),
      },
      clips: [
        {
          id: "breeze",
          label: "Breeze",
          durationMs: 2000,
          holdMs: 0,
          looping: true,
          still: false,
          camera: { scale: 1.2, originPx: [320, 240] },
        },
        {
          id: "gust",
          label: "Gust",
          durationMs: 1000,
          holdMs: 0,
          looping: true,
          still: false,
          camera: { scale: 1.2, originPx: [320, 240] },
        },
      ],
      document: { payload: "p1-doc", format: "json", encoding: "utf-8" },
      textures: [
        {
          asset: "fabric",
          mime: "image/png",
          payload: "p0-tex0",
          width: 0,
          height: 0,
          sha256: sha256(fabricPng),
        },
      ],
    },
    {
      id: "p2",
      name: "Fabric Detail",
      source: {
        kind: "mcp-project",
        path: "examples/fabric/animator.ron",
        revision: 0,
        documentFormat: "ron",
        documentVersion: 2,
        documentSha256: sha256(Buffer.from(documentPayload)),
      },
      clips: [
        {
          id: "gust",
          label: "Gust detail",
          durationMs: 1000,
          holdMs: 0,
          looping: true,
          still: false,
          camera: { scale: 1.75, originPx: [300, 250] },
        },
      ],
      document: { payload: "p0-doc", format: "ron", encoding: "utf-8" },
      textures: [
        {
          asset: "fabric",
          mime: "image/png",
          payload: "p0-tex0",
          width: 0,
          height: 0,
          sha256: sha256(fabricPng),
        },
      ],
    },
  ],
  runtime: {
    profile: "webgl2",
    jsonAdapter: "committed-pkg",
    packages: [
      { id: "json-adapter", payload: "rt-json-wasm" },
      { id: "render-webgl2", payload: "rt-webgl2-wasm" },
    ],
  },
  payloads: [
    { id: "p0-doc", kind: "document", mime: "text/plain", byteLength: documentPayload.length, sha256: sha256(Buffer.from(documentPayload)), encoding: "base64" },
    { id: "p1-doc", kind: "document", mime: "application/json", byteLength: jsonPayload.length, sha256: sha256(Buffer.from(jsonPayload)), encoding: "base64" },
    { id: "p0-tex0", kind: "texture", mime: "image/png", byteLength: fabricPng.length, sha256: sha256(fabricPng), encoding: "base64" },
    { id: "rt-json-wasm", kind: "wasm", mime: "application/wasm", byteLength: adapterWasm.length, sha256: sha256(adapterWasm), encoding: "base64" },
    { id: "rt-webgl2-wasm", kind: "wasm", mime: "application/wasm", byteLength: rendererWasm.length, sha256: sha256(rendererWasm), encoding: "base64" },
  ],
  warnings: [],
  annotations: [],
  comparison: null,
};

const harness = `
(function () {
  "use strict";
  var payloadTags = new Map();
  var nodes = document.querySelectorAll("script[data-payload]");
  for (var index = 0; index < nodes.length; index += 1) payloadTags.set(nodes[index].dataset.payload, nodes[index].textContent);
  var deck = JSON.parse(document.getElementById("review-deck").textContent);
  var canvas = document.getElementById("stage");
  function decodeBase64(text) {
    var binary = atob(text);
    var bytes = new Uint8Array(binary.length);
    for (var at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at);
    return bytes;
  }
  var cache = new Map();
  function payload(id) {
    if (!payloadTags.has(id)) return undefined;
    if (!cache.has(id)) cache.set(id, decodeBase64(payloadTags.get(id)));
    return cache.get(id);
  }
  function describeError(error) {
    return { message: String(error && error.message ? error.message : error), code: error && error.code ? error.code : null, name: error && error.name ? error.name : null };
  }
  function pick(projectId) {
    var project = deck.projects.find(function (entry) { return entry.id === (projectId || deck.player.defaultProject); });
    if (!project) throw new Error("no project " + projectId);
    var clip = project.clips.find(function (entry) { return entry.id === (deck.player.defaultClip || project.clips[0].id); }) || project.clips[0];
    return { project: project, clip: clip };
  }
  window.__live = {
    deck: deck,
    modes: new Map(),
    nextId: 1,
    payload: payload,
    async open(options) {
      options = options || {};
      var selected = pick(options.projectId);
      var controller = new AbortController();
      if (options.abortNow) controller.abort();
      var started = performance.now();
      try {
        var mode = await ReviewPlayer.openMode({ deck: deck, canvas: canvas, project: selected.project, clip: selected.clip, signal: controller.signal, payload: payload });
        var id = this.nextId++;
        this.modes.set(id, { mode: mode, controller: controller });
        return { id: id, backend: mode.backend, adapter: mode.adapter, width: mode.width, height: mode.height, hasDownload: typeof mode.download !== "undefined", keys: Object.keys(mode), elapsedMs: Number((performance.now() - started).toFixed(1)) };
      } catch (error) {
        return { error: describeError(error), elapsedMs: Number((performance.now() - started).toFixed(1)) };
      }
    },
    async openWithMissingDocument() {
      var selected = pick("p0");
      var customPayload = function (id) { return id === "p0-doc" ? undefined : payload(id); };
      try {
        var mode = await ReviewPlayer.openMode({ deck: deck, canvas: canvas, project: selected.project, clip: selected.clip, payload: customPayload });
        return { unexpected: true, mode: Boolean(mode) };
      } catch (error) {
        return { error: describeError(error) };
      }
    },
    async openAborted() {
      var selected = pick("p0");
      var controller = new AbortController();
      controller.abort();
      try {
        await ReviewPlayer.openMode({ deck: deck, canvas: canvas, project: selected.project, clip: selected.clip, signal: controller.signal, payload: payload });
        return { unexpected: true };
      } catch (error) {
        return { error: describeError(error) };
      }
    },
    call(id, method, args) {
      var entry = this.modes.get(id);
      if (!entry) return { ok: false, error: { message: "unknown mode", code: "unknown_mode" } };
      try {
        var result = entry.mode[method].apply(entry.mode, args || []);
        return { ok: true, result: result };
      } catch (error) {
        return { ok: false, error: describeError(error) };
      }
    },
    dispose(id) {
      var entry = this.modes.get(id);
      if (!entry) return { ok: false };
      try {
        entry.mode.dispose();
        entry.mode.dispose();
        return { ok: true, disposed: entry.mode.disposed };
      } catch (error) {
        return { ok: false, error: describeError(error) };
      }
    },
    abortMode(id) {
      var entry = this.modes.get(id);
      if (!entry) return { ok: false };
      entry.controller.abort();
      return { disposed: entry.mode.disposed };
    }
  };
  window.__liveReady = true;
})();
`;

const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src blob: data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'" />
    <link rel="icon" href="data:," />
    <title>Live Review Player test</title>
    <style>
      html, body { margin: 0; padding: 0; background: #101820; }
      canvas { display: block; }
    </style>
  </head>
  <body>
    <canvas id="stage" width="${captureWidth}" height="${captureHeight}"></canvas>
    <script type="application/json" id="review-deck">${scriptSafeJson(deck)}</script>
    ${payloadTag("p0-doc", documentPayload)}
    ${payloadTag("p1-doc", jsonPayload)}
    ${payloadTag("p0-tex0", fabricPng)}
    ${payloadTag("rt-json-wasm", adapterWasm)}
    ${payloadTag("rt-webgl2-wasm", rendererWasm)}
    <script>window.__networkCalls = [];
      (function () {
        var originalFetch = window.fetch;
        window.fetch = function () { window.__networkCalls.push("fetch"); return Promise.reject(new Error("offline test: fetch disabled")); };
        var originalOpen = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function () { window.__networkCalls.push("xhr"); return originalOpen.apply(this, arguments); };
        if (window.WebSocket) { var OriginalWebSocket = window.WebSocket; window.WebSocket = function () { window.__networkCalls.push("websocket"); return new OriginalWebSocket(...arguments); }; window.WebSocket.prototype = OriginalWebSocket.prototype; }
        if (window.EventSource) { var OriginalEventSource = window.EventSource; window.EventSource = function () { window.__networkCalls.push("eventsource"); return new OriginalEventSource(...arguments); }; window.EventSource.prototype = OriginalEventSource.prototype; }
      })();
    </script>
    <script data-runtime-glue="1">${runtimeScript}</script>
    <script data-wasm-mode="1">${wasmModeSource}</script>
    <script data-test-harness="1">${harness}</script>
  </body>
</html>
`;

await mkdir(OUT_DIR, { recursive: true });
await writeFile(HTML_PATH, html);

// Also assemble the full production player (shell + CSS + state/ui/bootstrap) with
// the shared builder, so the live mode is checked through the real UI path.
const payloadBytes = new Map([
  ["p0-doc", documentPayload],
  ["p1-doc", jsonPayload],
  ["p0-tex0", new Uint8Array(fabricPng)],
  ["rt-json-wasm", new Uint8Array(adapterWasm)],
  ["rt-webgl2-wasm", new Uint8Array(rendererWasm)],
]);
const assembled = assembleReviewHtml({
  deck,
  payloads: deck.payloads.map((meta) => ({
    id: meta.id,
    kind: meta.kind,
    mime: meta.mime,
    bytes: payloadBytes.get(meta.id),
  })),
  assets: {
    shell: assets.shell,
    style: assets.style,
    runtimeGlue: runtimeScript,
    scripts: assets.scripts,
  },
});
await writeFile(ASSEMBLED_PATH, assembled.html);

// ---------------------------------------------------------------------------
// Browser run.

const launchOptions = {
  headless: true,
  args: [
    "--disable-features=WebGPU",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--no-first-run",
  ],
};
if (process.env.CHROMIUM_PATH) launchOptions.executablePath = process.env.CHROMIUM_PATH;

const browser = await chromium.launch(launchOptions);
const failures = [];
const evidence = { checks: {}, screenshots: {} };

try {
  const context = await browser.newContext({
    offline: true,
    viewport: { width: 900, height: 760 },
    deviceScaleFactor: 1,
  });
  await context.setOffline(true);
  const page = await context.newPage();
  const requests = [];
  const pageErrors = [];
  const consoleErrors = [];
  page.on("request", (request) => requests.push({ url: request.url(), type: request.resourceType() }));
  page.on("pageerror", (error) => pageErrors.push(String(error?.stack || error)));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "gpu", {
      configurable: true,
      get: () => undefined,
    });
  });

  const fileUrl = pathToFileURL(HTML_PATH).href;
  await page.goto(fileUrl, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__liveReady === true, null, { timeout: 60_000 });

  async function shot(name) {
    const buffer = await page.locator("#stage").screenshot({ type: "png" });
    await writeFile(join(OUT_DIR, `${name}.png`), buffer);
    const image = decodePng(buffer);
    evidence.screenshots[name] = imageStats(image);
    return image;
  }
  async function draw(id, timeMs) {
    const result = await page.evaluate(([modeId, time]) => window.__live.call(modeId, "draw", [time]), [id, timeMs]);
    assertCheck(result.ok, `draw(${timeMs}) failed: ${JSON.stringify(result.error)}`);
    return result.result;
  }

  // 1. Open the live WebGL2 view.
  const opened = await page.evaluate(() => window.__live.open({}));
  assertCheck(!opened.error, `open failed: ${JSON.stringify(opened.error)}`);
  evidence.checks.open = opened;
  const modeId = opened.id;
  assertCheck(opened.backend === "webgl2", `backend ${opened.backend}`);
  assertCheck(opened.width === captureWidth && opened.height === captureHeight, `size ${opened.width}x${opened.height}`);
  assertCheck(opened.hasDownload === false, "live mode must not expose download");
  assertCheck(!opened.keys.includes("download"), "live mode keys include download");
  assertCheck(typeof opened.adapter === "string" && opened.adapter.length > 0, "adapter label empty");

  // 2. Draw real textured poses at different clip times.
  const receipt0 = await draw(modeId, 0);
  const shot0 = await shot("pose-0");
  const receipt500 = await draw(modeId, 500);
  const shot500 = await shot("pose-500");
  const receipt1500 = await draw(modeId, 1500);
  const shot1500 = await shot("pose-1500");
  evidence.checks.receipts = { t0: receipt0, t500: receipt500, t1500: receipt1500 };

  for (const [name, image] of [["pose-0", shot0], ["pose-500", shot500], ["pose-1500", shot1500]]) {
    const stats = imageStats(image);
    assertCheck(image.width === captureWidth && image.height === captureHeight, `${name} screenshot size ${image.width}x${image.height}`);
    assertCheck(stats.painted > 200, `${name} painted pixels ${stats.painted}`);
    assertCheck(stats.colours > 12, `${name} textured colours ${stats.colours}`);
  }
  const diff0vs1500 = imageDiff(shot0, shot1500);
  const diff500vs1500 = imageDiff(shot500, shot1500);
  evidence.checks.poseDiff = { t0_vs_t1500: diff0vs1500, t500_vs_t1500: diff500vs1500 };
  assertCheck(diff0vs1500.differingPixels > 100, `pose 0 vs 1500 differing pixels ${diff0vs1500.differingPixels}`);
  assertCheck(diff500vs1500.differingPixels > 50, `pose 500 vs 1500 differing pixels ${diff500vs1500.differingPixels}`);

  // 3. Determinism at the same exact time.
  await draw(modeId, 1500);
  const shot1500Again = await shot("pose-1500-again");
  assertCheck(imageDiff(shot1500, shot1500Again).differingPixels === 0, "same time rendered differently");

  // 4. Transient zoom / pan / reset returns to the recorded camera.
  const zoom = await page.evaluate((id) => window.__live.call(id, "setView", [{ zoom: 2 }]), modeId);
  assertCheck(zoom.ok, `setView zoom failed: ${JSON.stringify(zoom.error)}`);
  const shotZoom = await shot("zoom-2x");
  assertCheck(imageDiff(shot1500, shotZoom).differingPixels > 100, "zoom did not change pixels");
  const pan = await page.evaluate((id) => window.__live.call(id, "setView", [{ panX: 60, panY: -40 }]), modeId);
  assertCheck(pan.ok, `setView pan failed: ${JSON.stringify(pan.error)}`);
  const shotPan = await shot("zoom-2x-pan");
  assertCheck(imageDiff(shotZoom, shotPan).differingPixels > 100, "pan did not change pixels");
  const viewDuring = await page.evaluate((id) => window.__live.call(id, "getView", []), modeId);
  assertCheck(viewDuring.ok && viewDuring.result.zoom === 2 && viewDuring.result.panX === 60 && viewDuring.result.panY === -40, `unexpected view ${JSON.stringify(viewDuring)}`);
  const reset = await page.evaluate((id) => window.__live.call(id, "resetView", []), modeId);
  assertCheck(reset.ok, `resetView failed: ${JSON.stringify(reset.error)}`);
  const shotReset = await shot("reset-view");
  const resetDiff = imageDiff(shot1500, shotReset);
  evidence.checks.view = { viewDuring: viewDuring.result, resetDiff };
  assertCheck(resetDiff.differingPixels === 0, `resetView did not restore camera (${resetDiff.differingPixels} differing pixels)`);
  const viewAfter = await page.evaluate((id) => window.__live.call(id, "getView", []), modeId);
  assertCheck(viewAfter.result.zoom === 1 && viewAfter.result.panX === 0 && viewAfter.result.panY === 0, `view after reset ${JSON.stringify(viewAfter.result)}`);
  const badZoom = await page.evaluate((id) => window.__live.call(id, "setView", [{ zoom: 0 }]), modeId);
  assertCheck(!badZoom.ok && badZoom.error.code === "invalid_arguments", `zoom 0 was not rejected: ${JSON.stringify(badZoom)}`);
  const badDraw = await page.evaluate((id) => window.__live.call(id, "draw", ["not-a-number"]), modeId);
  assertCheck(!badDraw.ok && badDraw.error.code === "invalid_arguments", `bad draw time not rejected: ${JSON.stringify(badDraw)}`);

  // 5. Resize backing size and restore.
  await page.evaluate((id) => window.__live.call(id, "draw", [1500]), modeId);
  const resizeSmall = await page.evaluate((id) => window.__live.call(id, "resize", [320, 240]), modeId);
  assertCheck(resizeSmall.ok, `resize small failed: ${JSON.stringify(resizeSmall.error)}`);
  const smallInfo = await page.evaluate((id) => { const r = window.__live.call(id, "draw", [1500]); return r; }, modeId);
  assertCheck(smallInfo.ok, `draw after resize failed: ${JSON.stringify(smallInfo.error)}`);
  const shotSmall = await shot("resize-320x240");
  assertCheck(shotSmall.width === 320 && shotSmall.height === 240, `resized screenshot ${shotSmall.width}x${shotSmall.height}`);
  assertCheck(imageStats(shotSmall).painted > 50, "resized render is blank");
  const resizeBack = await page.evaluate((id) => window.__live.call(id, "resize", [640, 480]), modeId);
  assertCheck(resizeBack.ok, `resize back failed: ${JSON.stringify(resizeBack.error)}`);
  const restored = await page.evaluate((id) => window.__live.call(id, "draw", [1500]), modeId);
  assertCheck(restored.ok, `draw after resize back failed: ${JSON.stringify(restored.error)}`);
  const shotRestored = await shot("resize-restored");
  assertCheck(imageDiff(shot1500, shotRestored).differingPixels === 0, "resize round trip changed pixels");

  // 6. Dispose is idempotent and releases the mode; reopen reuses the canvas.
  const disposed = await page.evaluate((id) => window.__live.dispose(id), modeId);
  assertCheck(disposed.ok && disposed.disposed === true, `dispose failed: ${JSON.stringify(disposed)}`);
  const afterDispose = await page.evaluate((id) => window.__live.call(id, "draw", [0]), modeId);
  assertCheck(!afterDispose.ok && afterDispose.error.code === "disposed", `draw after dispose: ${JSON.stringify(afterDispose)}`);

  const reopened = await page.evaluate(() => window.__live.open({}));
  assertCheck(!reopened.error, `reopen failed: ${JSON.stringify(reopened.error)}`);
  const reopenId = reopened.id;
  await draw(reopenId, 500);
  const shotReopen = await shot("reopen-500");
  assertCheck(imageDiff(shot500, shotReopen).differingPixels === 0, "reopened render differs from first session");

  // 7. JSON document project renders the same pose through the JSON adapter.
  const openedJson = await page.evaluate(() => window.__live.open({ projectId: "p1" }));
  assertCheck(!openedJson.error, `open JSON project failed: ${JSON.stringify(openedJson.error)}`);
  await draw(openedJson.id, 500);
  const shotJson = await shot("json-500");
  const jsonStats = imageStats(shotJson);
  assertCheck(jsonStats.painted > 200 && jsonStats.colours > 12, `JSON pose stats ${JSON.stringify(jsonStats)}`);
  assertCheck(imageDiff(shot500, shotJson).differingPixels === 0, "JSON document pose differs from RON document pose");
  await page.evaluate((id) => window.__live.dispose(id), openedJson.id);

  // 8. Failure cleanup: missing document payload, then a normal reopen.
  const missing = await page.evaluate(() => window.__live.openWithMissingDocument());
  assertCheck(missing.error && missing.error.code === "missing_payload", `missing document error: ${JSON.stringify(missing)}`);
  const afterMissing = await page.evaluate(() => window.__live.open({}));
  assertCheck(!afterMissing.error, `open after missing payload failed: ${JSON.stringify(afterMissing.error)}`);
  await draw(afterMissing.id, 0);
  await page.evaluate((id) => window.__live.dispose(id), afterMissing.id);

  // 9. Abort before open and abort after open.
  const abortedBefore = await page.evaluate(() => window.__live.openAborted());
  assertCheck(abortedBefore.error && abortedBefore.error.name === "AbortError", `abort before open: ${JSON.stringify(abortedBefore)}`);
  const abortTarget = await page.evaluate(() => window.__live.open({}));
  assertCheck(!abortTarget.error, `open for abort test failed: ${JSON.stringify(abortTarget.error)}`);
  const abortedAfter = await page.evaluate((id) => window.__live.abortMode(id), abortTarget.id);
  assertCheck(abortedAfter.disposed === true, `abort after open did not dispose: ${JSON.stringify(abortedAfter)}`);
  const drawAfterAbort = await page.evaluate((id) => window.__live.call(id, "draw", [0]), abortTarget.id);
  assertCheck(!drawAfterAbort.ok && drawAfterAbort.error.code === "disposed", `draw after abort: ${JSON.stringify(drawAfterAbort)}`);

  // 10. Offline/no-network and clean console/errors.
  const network = await page.evaluate(() => window.__networkCalls.slice());
  const externalRequests = requests.filter((request) => !request.url.startsWith("file://"));
  const companionRequests = requests.filter((request) => request.url.startsWith("file://") && request.url !== fileUrl);
  evidence.checks.network = { calls: network, externalRequests, companionRequests };
  assertCheck(network.length === 0, `instrumented network calls ${JSON.stringify(network)}`);
  assertCheck(externalRequests.length === 0, `external requests ${JSON.stringify(externalRequests)}`);
  assertCheck(companionRequests.length === 0, `companion file requests ${JSON.stringify(companionRequests)}`);
  evidence.checks.pageErrors = pageErrors;
  evidence.checks.consoleErrors = consoleErrors;
  assertCheck(pageErrors.length === 0, `page errors ${JSON.stringify(pageErrors)}`);
  assertCheck(consoleErrors.length === 0, `console errors ${JSON.stringify(consoleErrors)}`);

  // 11. Full assembled production player: bootstrap + UI + state + live mode.
  const uiContext = await browser.newContext({
    offline: true,
    viewport: { width: 1100, height: 800 },
    deviceScaleFactor: 1,
  });
  await uiContext.setOffline(true);
  const uiPage = await uiContext.newPage();
  const uiRequests = [];
  const uiErrors = [];
  const uiConsoleErrors = [];
  uiPage.on("request", (request) => uiRequests.push({ url: request.url(), type: request.resourceType() }));
  uiPage.on("pageerror", (error) => uiErrors.push(String(error?.stack || error)));
  uiPage.on("console", (message) => {
    if (message.type() === "error") uiConsoleErrors.push(message.text());
  });
  await uiPage.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "gpu", {
      configurable: true,
      get: () => undefined,
    });
    window.__networkCalls = [];
    const originalFetch = window.fetch;
    window.fetch = function () {
      window.__networkCalls.push("fetch");
      return Promise.reject(new Error("offline test: fetch disabled"));
    };
    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function () {
      window.__networkCalls.push("xhr");
      return originalOpen.apply(this, arguments);
    };
    if (window.WebSocket) {
      const OriginalWebSocket = window.WebSocket;
      window.WebSocket = function () {
        window.__networkCalls.push("websocket");
        return new OriginalWebSocket(...arguments);
      };
      window.WebSocket.prototype = OriginalWebSocket.prototype;
    }
  });
  const assembledUrl = pathToFileURL(ASSEMBLED_PATH).href;
  await uiPage.goto(assembledUrl, { waitUntil: "domcontentloaded" });
  await uiPage.waitForFunction(
    () => window.ReviewPlayer && typeof window.ReviewPlayer.getState === "function" && document.querySelector("[data-review-backend]"),
    null,
    { timeout: 60000 },
  );
  await uiPage.waitForFunction(
    () => {
      const state = window.ReviewPlayer.getState();
      return state && !state.loading && (state.backend || state.error);
    },
    null,
    { timeout: 60000 },
  );
  const uiInfo = await uiPage.evaluate(() => {
    const state = window.ReviewPlayer.getState();
    return {
      backend: state.backend,
      adapter: state.adapter,
      error: state.error,
      loading: state.loading,
      projectId: state.projectId,
      clipId: state.clipId,
      generation: state.generation,
      title: document.title,
      lang: document.documentElement.lang,
      ready: document.documentElement.dataset.reviewReady,
      rootState: document.querySelector("#review-root")?.dataset.reviewState,
      backendText: document.querySelector("[data-review-backend]")?.textContent || "",
      hasDownloadButton: Boolean(document.querySelector('[data-action="download"]')),
      projectButtons: [...document.querySelectorAll("[data-review-projects] [data-project-id]")].map((button) => button.dataset.projectId),
      clipButtons: [...document.querySelectorAll("[data-review-clips] [data-clip-id]")].map((button) => button.dataset.clipId),
    };
  });
  assertCheck(uiInfo.backend === "webgl2", `assembled backend ${uiInfo.backend}`);
  assertCheck(uiInfo.error === null, `assembled error ${JSON.stringify(uiInfo.error)}`);
  assertCheck(uiInfo.loading === false, "assembled still loading");
  assertCheck(uiInfo.projectId === "p0" && uiInfo.clipId === "breeze", `assembled selection ${uiInfo.projectId}/${uiInfo.clipId}`);
  assertCheck(uiInfo.title === "Fabric live" && uiInfo.lang === "en", `assembled chrome ${uiInfo.title}/${uiInfo.lang}`);
  assertCheck(uiInfo.rootState === "ready" && uiInfo.ready === "true", `assembled ready state ${uiInfo.rootState}/${uiInfo.ready}`);
  assertCheck(/WebGL2/.test(uiInfo.backendText), `backend badge ${uiInfo.backendText}`);
  assertCheck(uiInfo.hasDownloadButton === false, "assembled UI exposes a download button");
  assertCheck(uiInfo.projectButtons.join(",") === "p0,p1,p2", `project buttons ${uiInfo.projectButtons}`);
  assertCheck(uiInfo.clipButtons.includes("breeze"), `clip buttons ${uiInfo.clipButtons}`);
  const uiCanvasBuffer = await uiPage.locator("[data-review-canvas]").screenshot({ type: "png" });
  await writeFile(join(OUT_DIR, "assembled-canvas.png"), uiCanvasBuffer);
  const uiCanvas = decodePng(uiCanvasBuffer);
  const uiCanvasStats = imageStats(uiCanvas);
  assertCheck(uiCanvasStats.painted > 200 && uiCanvasStats.colours > 12, `assembled canvas stats ${JSON.stringify(uiCanvasStats)}`);

  // Switch to the JSON project through the real UI and verify the mode is disposed/reopened.
  await uiPage.locator('[data-review-projects] [data-project-id="p1"]').click();
  await uiPage.waitForFunction(
    (previousGeneration) => {
      const state = window.ReviewPlayer.getState();
      return state && state.projectId === "p1" && state.generation > previousGeneration && !state.loading && !state.error && state.backend === "webgl2";
    },
    uiInfo.generation,
    { timeout: 60000 },
  );
  const uiAfterSwitch = await uiPage.evaluate(() => {
    const state = window.ReviewPlayer.getState();
    return { backend: state.backend, error: state.error, loading: state.loading, projectId: state.projectId, clipId: state.clipId, generation: state.generation, playing: state.playing, timeMs: state.timeMs };
  });
  const uiP1Buffer = await uiPage.locator("[data-review-canvas]").screenshot({ type: "png" });
  await writeFile(join(OUT_DIR, "assembled-canvas-p1.png"), uiP1Buffer);
  const uiP1Stats = imageStats(decodePng(uiP1Buffer));
  assertCheck(uiP1Stats.painted > 200 && uiP1Stats.colours > 12, `assembled p1 canvas stats ${JSON.stringify(uiP1Stats)}`);

  // Rapid real UI project/clip switches: every click supersedes earlier loads,
  // so the latest selection must win without deadlock or stale draws.
  async function uiStateNow() {
    return uiPage.evaluate(() => {
      const state = window.ReviewPlayer.getState();
      return {
        projectId: state.projectId,
        clipId: state.clipId,
        generation: state.generation,
        loading: state.loading,
        playing: state.playing,
        timeMs: state.timeMs,
        backend: state.backend,
        error: state.error ? state.error.code : null,
      };
    });
  }
  async function waitUiSelection(projectId, clipId, minGeneration) {
    try {
      await uiPage.waitForFunction(
        ([project, clip, generation]) => {
          const state = window.ReviewPlayer.getState();
          return (
            state &&
            state.projectId === project &&
            state.clipId === clip &&
            state.generation > generation &&
            !state.loading &&
            (state.backend || state.error)
          );
        },
        [projectId, clipId, minGeneration],
        { timeout: 60000 },
      );
    } catch (error) {
      const state = await uiStateNow();
      throw new Error(
        `timed out waiting for ${projectId}/${clipId} after generation ${minGeneration}: ${JSON.stringify(state)} (${error?.message || error})`,
      );
    }
    const settled = await uiStateNow();
    assertCheck(
      settled.backend === "webgl2" && settled.error === null,
      `rapid switch settled in ${JSON.stringify(settled)}`,
    );
    return settled;
  }
  async function seekAndShot(timeMs, name) {
    await uiPage.evaluate((ms) => {
      const scrub = document.querySelector("[data-review-scrub]");
      scrub.value = String(ms);
      scrub.dispatchEvent(new Event("input", { bubbles: true }));
    }, timeMs);
    await uiPage.evaluate(
      () => new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))),
    );
    const buffer = await uiPage.locator("[data-review-canvas]").screenshot({ type: "png" });
    if (name) await writeFile(join(OUT_DIR, name), buffer);
    return decodePng(buffer);
  }
  async function rapidSwitch(actions, finalProject, finalClip, label) {
    const start = await uiStateNow();
    const burst = await uiPage.evaluate(async (actions) => {
      const snapshot = () => {
        const state = window.ReviewPlayer.getState();
        return {
          projectId: state.projectId,
          clipId: state.clipId,
          generation: state.generation,
          loading: state.loading,
          playing: state.playing,
          timeMs: state.timeMs,
          backend: state.backend,
          error: state.error ? state.error.code : null,
        };
      };
      const observed = [];
      for (const action of actions) {
        const selector = action.project
          ? `[data-review-projects] [data-project-id="${action.project}"]`
          : `[data-review-clips] [data-clip-id="${action.clip}"]`;
        const button = document.querySelector(selector);
        if (!button) return { observed, missing: selector };
        button.click();
        observed.push(snapshot());
        await new Promise((resolveWait) => setTimeout(resolveWait, 5));
      }
      return { observed, missing: null };
    }, actions);
    assertCheck(!burst.missing, `${label}: rapid switch button missing (${burst.missing})`);
    const observed = burst.observed;
    assertCheck(
      observed[0] && observed[0].loading === true,
      `${label}: first rapid click did not enter loading (${JSON.stringify(observed[0])})`,
    );
    for (let index = 0; index < observed.length; index += 1) {
      assertCheck(
        observed[index].generation === start.generation + index + 1,
        `${label}: generation after click ${index} was ${observed[index].generation}, expected ${start.generation + index + 1}`,
      );
    }
    const settled = await waitUiSelection(finalProject, finalClip, start.generation + actions.length - 1);
    assertCheck(
      settled.generation === start.generation + actions.length,
      `${label}: settled generation ${settled.generation} differs from click count`,
    );
    const finalShot = await seekAndShot(500, `rapid-${label}.png`);
    await uiPage.waitForTimeout(350);
    const laterBuffer = await uiPage.locator("[data-review-canvas]").screenshot({ type: "png" });
    await writeFile(join(OUT_DIR, `rapid-${label}-stable.png`), laterBuffer);
    return { start, observed, settled, finalShot, laterShot: decodePng(laterBuffer) };
  }

  const p0BaseGeneration = (await uiStateNow()).generation;
  await uiPage.locator('[data-review-projects] [data-project-id="p0"]').click();
  await waitUiSelection("p0", "breeze", p0BaseGeneration);
  const baselineP0 = await seekAndShot(500, "rapid-baseline-p0-breeze.png");
  const p2BaseGeneration = (await uiStateNow()).generation;
  await uiPage.locator('[data-review-projects] [data-project-id="p2"]').click();
  await waitUiSelection("p2", "gust", p2BaseGeneration);
  const baselineP2 = await seekAndShot(500, "rapid-baseline-p2-gust.png");
  const baselineProjectDifference = imageDiff(baselineP0, baselineP2);
  assertCheck(
    baselineProjectDifference.differingPixels > 100,
    `rapid switch baselines are not visually distinct (${baselineProjectDifference.differingPixels} differing pixels)`,
  );

  const burstToP0 = await rapidSwitch(
    [
      { project: "p1" },
      { clip: "breeze" },
      { project: "p2" },
      { project: "p0" },
      { clip: "breeze" },
    ],
    "p0",
    "breeze",
    "to-p0-breeze",
  );
  const p0Diff = imageDiff(baselineP0, burstToP0.finalShot);
  const p0StableDiff = imageDiff(burstToP0.finalShot, burstToP0.laterShot);
  assertCheck(p0Diff.differingPixels === 0, `rapid switch to p0/breeze left ${p0Diff.differingPixels} stale pixels`);
  assertCheck(p0StableDiff.differingPixels === 0, `rapid switch to p0/breeze changed after settling (${p0StableDiff.differingPixels} pixels)`);

  const burstToP2 = await rapidSwitch(
    [
      { project: "p1" },
      { clip: "gust" },
      { project: "p0" },
      { clip: "breeze" },
      { project: "p1" },
      { clip: "gust" },
      { project: "p2" },
    ],
    "p2",
    "gust",
    "to-p2-gust",
  );
  const p2Diff = imageDiff(baselineP2, burstToP2.finalShot);
  const p2StableDiff = imageDiff(burstToP2.finalShot, burstToP2.laterShot);
  assertCheck(p2Diff.differingPixels === 0, `rapid switch to p2/gust left ${p2Diff.differingPixels} stale pixels`);
  assertCheck(p2StableDiff.differingPixels === 0, `rapid switch to p2/gust changed after settling (${p2StableDiff.differingPixels} pixels)`);
  evidence.checks.rapidSwitch = {
    baselineProjectDifference,
    baselineP0: imageStats(baselineP0),
    baselineP2: imageStats(baselineP2),
    burstToP0: {
      start: burstToP0.start,
      observed: burstToP0.observed,
      settled: burstToP0.settled,
      finalDiff: p0Diff,
      stableDiff: p0StableDiff,
      stats: imageStats(burstToP0.finalShot),
    },
    burstToP2: {
      start: burstToP2.start,
      observed: burstToP2.observed,
      settled: burstToP2.settled,
      finalDiff: p2Diff,
      stableDiff: p2StableDiff,
      stats: imageStats(burstToP2.finalShot),
    },
  };
  const uiNetwork = await uiPage.evaluate(() => window.__networkCalls.slice());
  const uiExternalRequests = uiRequests.filter((request) => !request.url.startsWith("file://"));
  const uiCompanionRequests = uiRequests.filter((request) => request.url.startsWith("file://") && request.url !== assembledUrl);
  assertCheck(uiNetwork.length === 0, `assembled instrumented network calls ${JSON.stringify(uiNetwork)}`);
  assertCheck(uiExternalRequests.length === 0, `assembled external requests ${JSON.stringify(uiExternalRequests)}`);
  assertCheck(uiCompanionRequests.length === 0, `assembled companion requests ${JSON.stringify(uiCompanionRequests)}`);
  assertCheck(uiErrors.length === 0, `assembled page errors ${JSON.stringify(uiErrors)}`);
  assertCheck(uiConsoleErrors.length === 0, `assembled console errors ${JSON.stringify(uiConsoleErrors)}`);
  evidence.checks.assembled = {
    page: uiInfo,
    canvas: uiCanvasStats,
    afterSwitch: uiAfterSwitch,
    canvasP1: uiP1Stats,
    network: uiNetwork,
    errors: uiErrors,
    consoleErrors: uiConsoleErrors,
  };
  await uiContext.close();
} catch (error) {
  failures.push(String(error?.message || error));
} finally {
  await browser.close();
}

const receipt = {
  status: failures.length === 0 ? "ok" : "failed",
  command: "NODE_PATH=<playwright-modules> node animator/review/tests/live-player.mjs",
  browser: { name: "chromium", version: "offline file:// WebGL2", headless: true },
  fixture: { html: HTML_PATH, htmlBytes: html.length, htmlSha256: sha256(html), assembledHtml: ASSEMBLED_PATH, assembledBytes: assembled.byteLength, assembledSha256: assembled.sha256, runtimeScriptBytes: runtimeScript.length },
  players: {
    wasmMode: { bytes: wasmModeSource.length, sha256: sha256(wasmModeSource) },
    adapterWasm: { bytes: adapterWasm.length, sha256: sha256(adapterWasm) },
    rendererWasm: { bytes: rendererWasm.length, sha256: sha256(rendererWasm) },
  },
  evidence,
  failures,
};
if (failures.length > 0) receipt.failures = failures;
await writeFile(join(OUT_DIR, EVIDENCE_NAME), JSON.stringify(receipt, null, 2));

console.log(`live WebGL2 review player check: ${receipt.status}`);
console.log(`fixture: ${HTML_PATH} (${html.length} bytes; renderer wasm ${rendererWasm.length} bytes)`);
if (receipt.evidence.checks.open) console.log(`open: backend=${receipt.evidence.checks.open.backend} adapter=${receipt.evidence.checks.open.adapter} ${receipt.evidence.checks.open.width}x${receipt.evidence.checks.open.height} elapsed=${receipt.evidence.checks.open.elapsedMs}ms`);
if (receipt.evidence.screenshots["pose-500"]) console.log(`pose-500: painted=${receipt.evidence.screenshots["pose-500"].painted} colours=${receipt.evidence.screenshots["pose-500"].colours} hash=${receipt.evidence.screenshots["pose-500"].hash}`);
if (receipt.evidence.checks.poseDiff) console.log(`pose diff: t0_vs_t1500=${receipt.evidence.checks.poseDiff.t0_vs_t1500.differingPixels}px t500_vs_t1500=${receipt.evidence.checks.poseDiff.t500_vs_t1500.differingPixels}px`);
if (receipt.evidence.checks.view) console.log(`view reset diff: ${receipt.evidence.checks.view.resetDiff.differingPixels}px`);
if (receipt.evidence.checks.assembled) console.log(`assembled UI: backend=${receipt.evidence.checks.assembled.page.backend} canvas=${receipt.evidence.checks.assembled.canvas.painted}px/${receipt.evidence.checks.assembled.canvas.colours} colours; p1 switch canvas=${receipt.evidence.checks.assembled.canvasP1.painted}px/${receipt.evidence.checks.assembled.canvasP1.colours} colours`);
if (receipt.evidence.checks.rapidSwitch) console.log(`rapid switch: p0 diff=${receipt.evidence.checks.rapidSwitch.burstToP0.finalDiff.differingPixels}px p2 diff=${receipt.evidence.checks.rapidSwitch.burstToP2.finalDiff.differingPixels}px`);
for (const failure of failures) console.log(`failed: ${failure}`);
process.exitCode = failures.length === 0 ? 0 : 1;
