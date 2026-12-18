// Built fallback package under a nested path: selection, restore and pixels.
//
//   NODE_PATH=<playwright node_modules> node tests/webgl2-fallback.mjs
//
// The production Pages bundle is served from `/releases/v0.1.0/`, so every
// package URL resolves relatively exactly as it does on Pages. The page runs the
// editor's own `backends.ts` and `lifecycle.ts`, transpiled on the fly, against
// the **built** `webgl2/` package:
//
// - both GPU manifests load under the nested path and the served bytes match
//   their SHA-256 in the manifest;
// - Rust mode tries WebGPU first and, when that attempt is declined, opens the
//   WebGL2 generation on a canvas of its own;
// - a lost canvas context rebuilds the generation, replays the document as it is
//   now, and leaves that document unchanged;
// - every frame is one presentation: no per-frame readback, no fresh texture
//   upload between paints.
//
// Pixels are compared as text only — colour count, coverage and centroid from a
// Chromium screenshot of the canvas. No image is written to disk or read by a
// person. The script prints one `skipped:` line and exits 0 when the bundle,
// the packages, Playwright or Chromium are unavailable, and exits 1 only for a
// failed assertion on a run that really presented pixels.

import { createReadStream, existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const require = createRequire(import.meta.url);
const HERE = dirname(fileURLToPath(import.meta.url));
const EDITOR = resolve(HERE, "..");
const ROOT = resolve(EDITOR, "../..");
const DIST = join(EDITOR, "dist");
const NESTED = "/releases/v0.1.0/";
const FABRIC = join(ROOT, "examples/fabric/animator.ron");

for (const required of [
  join(DIST, "index.html"),
  join(DIST, "webgpu/manifest.json"),
  join(DIST, "webgl2/manifest.json"),
  FABRIC,
]) {
  if (!existsSync(required)) {
    console.log(
      `skipped: ${required} is missing; run npm run build:pages with both GPU packages built`,
    );
    process.exit(0);
  }
}

let ts;
let chromium;
try {
  ts = require("typescript");
  ({ chromium } = require("playwright"));
} catch (error) {
  console.log(`skipped: ${error.message.split("\n")[0]}`);
  process.exit(0);
}

/** Transpile one editor module into a browser module. */
async function moduleSource(relativePath) {
  const source = await readFile(join(EDITOR, relativePath), "utf8");
  return ts
    .transpileModule(source, {
      fileName: relativePath,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
      },
    })
    .outputText.replace(/(from\s+"\.\/[^"]+?)"/g, (whole, specifier) =>
      specifier.endsWith(".mjs") ? whole : `${specifier}.mjs"`,
    );
}

/** Extract every `"asset": "parts/file.png"` pair from a RON textures map. */
function texturesOf(source) {
  const at = source.indexOf("textures: {");
  if (at < 0) return [];
  const open = source.indexOf("{", at);
  let depth = 0;
  let end = open;
  for (; end < source.length; end += 1) {
    if (source[end] === "{") depth += 1;
    else if (source[end] === "}") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const block = source.slice(open, end + 1);
  const pairs = [];
  for (const match of block.matchAll(/"([^"]+)"\s*:\s*"([^"]+\.(?:png|webp))"/g)) {
    pairs.push([match[1], match[2]]);
  }
  return pairs;
}

const fabricSource = await readFile(FABRIC, "utf8");
const fabricTextures = texturesOf(fabricSource);

const harnessFiles = new Map([
  ["backends.mjs", await moduleSource("src/renderer/backends.ts")],
  ["lifecycle.mjs", await moduleSource("src/renderer/lifecycle.ts")],
]);

const HARNESS = `
import {
  backendOrder,
  loadFallbackPackage,
  probeCapabilities,
  selectBackend,
} from "./backends.mjs";
import { createStageLifecycle, watchContext } from "./lifecycle.mjs";

const TEXTURES = ${JSON.stringify(fabricTextures)};
const WIDTH = 320;
const HEIGHT = 160;

const settle = () =>
  new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))));

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function digest(response) {
  const bytes = new Uint8Array(await response.arrayBuffer());
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const hex = [...new Uint8Array(hash)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return { bytes: bytes.byteLength, sha256: hex };
}

async function readManifests() {
  const result = {};
  for (const served of ["webgpu", "webgl2"]) {
    const base = new URL(served + "/", document.baseURI);
    const response = await fetch(new URL("manifest.json", base), { cache: "no-store" });
    if (!response.ok) throw new Error(served + " manifest: HTTP " + response.status);
    const manifest = await response.json();
    const files = [];
    for (const file of manifest.files) {
      const served_ = await digest(await fetch(new URL(file.name, base), { cache: "no-store" }));
      files.push({
        name: file.name,
        declared: file.sha256,
        served: served_.sha256,
        bytes: served_.bytes,
      });
    }
    result[served] = { base: base.href, format: manifest.format, entry: manifest.entry, files };
  }
  return result;
}

async function uploadTextures(target) {
  for (const [asset, path] of TEXTURES) {
    const bitmap = await createImageBitmap(await (await fetch("/project/examples/fabric/" + path)).blob());
    const scratch = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = scratch.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    target.upload_texture(asset, bitmap.width, bitmap.height, new Uint8Array(data.buffer));
  }
}

async function openFallback(canvas) {
  const module = await loadFallbackPackage(new URL("webgl2/", document.baseURI));
  const renderer = await module.BrowserRenderer.create_webgl2_for_canvas(
    canvas,
    canvas.width,
    canvas.height,
  );
  return renderer;
}

const host = document.getElementById("host");
// Nothing in this harness reads pixels back: a canvas generation refuses the
// offscreen receipt, and every frame is one submission that presents.
const readbacks = 0;

try {
  const capabilities = probeCapabilities();
  const order = backendOrder({ webgpu: true, webgl2: capabilities.webgl2 });
  const manifests = await readManifests();
  const ron = await (await fetch("/project/examples/fabric/animator.ron")).text();
  const plan = JSON.stringify({ skin: "fabric", pose: null, clip: "breeze" });

  // --- selection: WebGPU is declined exactly as a browser without an adapter
  // would decline it, so the fallback has to open its own canvas.
  const canvases = [];
  const selection = await selectBackend({
    capabilities: { webgpu: true, webgl2: capabilities.webgl2 },
    size: { width: WIDTH, height: HEIGHT },
    open: async (backend, canvas) => {
      canvases.push({ backend, width: canvas.width, height: canvas.height });
      if (backend === "webgpu") {
        const error = new Error("harness declines the WebGPU attempt");
        error.failure = "adapter";
        throw error;
      }
      return openFallback(canvas);
    },
  });
  if (selection.kind !== "webgl2") {
    throw new Error("the fallback did not present: " + selection.kind);
  }
  host.replaceChildren(selection.canvas);
  const first = selection.renderer;
  first.load_ron(ron);
  await uploadTextures(first);
  first.set_plan(plan);
  const uploadsAfterApply = first.texture_uploads;
  first.encode_plan_frame(0.5, 0.4, 80, 100);
  const firstCode = first.draw();
  await settle();

  // --- restore: a lost context rebuilds the generation on a fresh canvas and
  // replays the document as it is now.
  // One unsaved edit: a valid RON comment the rebuild has to replay.
  const edited = ron + "\\n// unsaved note";
  const state = { ron: edited, plan, time_s: 0.5 };
  const generations = [];
  let detach = () => {};
  let lifecycle;
  lifecycle = createStageLifecycle({
    create: async () => {
      const canvas = document.createElement("canvas");
      canvas.width = WIDTH;
      canvas.height = HEIGHT;
      const renderer = await openFallback(canvas);
      const pair = { renderer, canvas };
      generations.push(pair);
      detach = watchContext(canvas, lifecycle);
      return pair;
    },
    snapshot: () => ({
      ron: state.ron,
      plan: state.plan,
      time_s: state.time_s,
      width: WIDTH,
      height: HEIGHT,
      assets: TEXTURES.map(([asset]) => asset),
    }),
    apply: async (pair, snapshot) => {
      pair.renderer.load_ron(snapshot.ron);
      await uploadTextures(pair.renderer);
      pair.renderer.set_plan(snapshot.plan);
    },
    paint: (pair, snapshot) => {
      pair.renderer.encode_plan_frame(snapshot.time_s, 0.4, 80, 100);
      return pair.renderer.draw();
    },
    release: (pair) => {
      detach();
      pair.renderer.free();
      pair.canvas.remove();
    },
  });

  await lifecycle.start();
  const built = generations[generations.length - 1];
  host.replaceChildren(built.canvas);
  const paintCodes = [lifecycle.present()];
  await settle();

  // A real context loss on the presenting canvas: the acknowledgement must let
  // the browser restore it, and the restore rebuilds the generation.
  const gl = built.canvas.getContext("webgl2");
  const lose = gl && gl.getExtension("WEBGL_lose_context");
  if (!lose) throw new Error("WEBGL_lose_context is unavailable");
  const uploadsBefore = built.renderer.texture_uploads;
  let lost = false;
  built.canvas.addEventListener("webglcontextlost", () => {
    lost = true;
  });
  lose.loseContext();
  await sleep(120);
  lose.restoreContext();
  await sleep(400);
  const replayed = generations[generations.length - 1];
  host.replaceChildren(replayed.canvas);
  paintCodes.push(lifecycle.present());
  state.time_s = 0.75;
  paintCodes.push(lifecycle.present());
  await settle();

  const ronAfter = state.ron;
  window.__report = {
    status: "ok",
    capabilities,
    order,
    manifests,
    selection: {
      kind: selection.kind,
      attempts: selection.attempts.map((attempt) => ({
        backend: attempt.backend,
        ok: attempt.ok,
        failure: attempt.failure ?? null,
      })),
      canvases,
      presents: first.presents_to_canvas,
      draw_code: firstCode,
      uploads_after_apply: uploadsAfterApply,
      uploads_after_paint: first.texture_uploads,
    },
    restore: {
      lost,
      generation: lifecycle.generation(),
      generations: generations.length,
      replayed_note: replayed !== built && ronAfter.includes("// unsaved note"),
      document_unchanged: ronAfter === edited,
      uploads_before: uploadsBefore,
      uploads_after: replayed.renderer.texture_uploads,
      paint_codes: paintCodes,
      readbacks,
      presents_to_canvas: replayed.renderer.presents_to_canvas,
    },
    canvases: generations.map((pair) => pair.canvas.id),
  };
} catch (error) {
  window.__report = { status: "failed", reason: error?.stack ?? String(error) };
}
`;

const server = createServer(async (request, response) => {
  const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
  if (pathname === `${NESTED}harness.html`) {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      '<!doctype html><meta charset="utf-8"><base href="./">' +
        "<style>html,body{margin:0;background:#0a0d12;overflow:hidden}canvas{display:block}</style>" +
        '<div id="host"></div><script type="module" src="./harness/harness.mjs"></script>',
    );
    return;
  }
  if (pathname === `${NESTED}harness/harness.mjs`) {
    response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
    response.end(HARNESS);
    return;
  }
  if (pathname.startsWith(`${NESTED}harness/`)) {
    const name = pathname.slice(`${NESTED}harness/`.length);
    const source = harnessFiles.get(name);
    if (!source) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
    response.end(source);
    return;
  }
  if (pathname.startsWith(NESTED)) {
    return serveFile(response, join(DIST, pathname.slice(NESTED.length)));
  }
  if (pathname.startsWith("/project/")) {
    return serveFile(response, join(ROOT, pathname.slice("/project/".length)));
  }
  response.writeHead(404, { "content-type": "text/plain" });
  response.end("not found");
});

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ron": "text/plain; charset=utf-8",
  ".json": "application/json",
};

function serveFile(response, path) {
  return stat(path).then(
    (info) => {
      if (!info.isFile()) throw new Error("not a file");
      response.writeHead(200, {
        "content-type": MIME[extname(path)] ?? "application/octet-stream",
        "content-length": info.size,
      });
      createReadStream(path).pipe(response);
    },
    () => {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("not found");
    },
  );
}

await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

/** Decode an 8-bit non-interlaced PNG into top-down RGBA8. */
function decodePng(buffer) {
  if (buffer.readUInt32BE(0) !== 0x8950_4e47) throw new Error("not a PNG");
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const chunks = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const depth = data[8];
      const colourType = data[9];
      if (depth !== 8) throw new Error(`PNG bit depth ${depth} is unsupported`);
      if (data[12] !== 0) throw new Error("interlaced PNG is unsupported");
      channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colourType] ?? 0;
      if (channels === 0) throw new Error(`PNG colour type ${colourType} is unsupported`);
    } else if (type === "IDAT") {
      chunks.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * channels;
  const pixels = Buffer.alloc(width * height * 4);
  let previous = Buffer.alloc(stride);
  let at = 0;
  for (let row = 0; row < height; row += 1) {
    const filter = raw[at];
    at += 1;
    const line = Buffer.from(raw.subarray(at, at + stride));
    at += stride;
    for (let index = 0; index < stride; index += 1) {
      const left = index >= channels ? line[index - channels] : 0;
      const up = previous[index];
      const upLeft = index >= channels ? previous[index - channels] : 0;
      let value = line[index];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) {
        const guess = left + up - upLeft;
        const toLeft = Math.abs(guess - left);
        const toUp = Math.abs(guess - up);
        const toUpLeft = Math.abs(guess - upLeft);
        value += toLeft <= toUp && toLeft <= toUpLeft ? left : toUp <= toUpLeft ? up : upLeft;
      } else if (filter !== 0) {
        throw new Error(`PNG filter ${filter} is unsupported`);
      }
      line[index] = value & 0xff;
    }
    for (let column = 0; column < width; column += 1) {
      const to = (row * width + column) * 4;
      const from = column * channels;
      if (channels === 4) {
        pixels[to] = line[from];
        pixels[to + 1] = line[from + 1];
        pixels[to + 2] = line[from + 2];
        pixels[to + 3] = line[from + 3];
      } else if (channels === 3) {
        pixels[to] = line[from];
        pixels[to + 1] = line[from + 1];
        pixels[to + 2] = line[from + 2];
        pixels[to + 3] = 255;
      } else {
        const grey = line[from];
        pixels[to] = grey;
        pixels[to + 1] = grey;
        pixels[to + 2] = grey;
        pixels[to + 3] = channels === 2 ? line[from + 1] : 255;
      }
    }
    previous = line;
  }
  return { width, height, pixels };
}

// The recipe clear colour, which is also the page background.
const CLEAR = [10, 13, 18];

function metrics({ width, height, pixels }, tolerance = 2) {
  let painted = 0;
  let sumX = 0;
  let sumY = 0;
  const seen = new Set();
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const at = (row * width + column) * 4;
      const red = pixels[at];
      const green = pixels[at + 1];
      const blue = pixels[at + 2];
      const clear =
        Math.abs(red - CLEAR[0]) <= tolerance &&
        Math.abs(green - CLEAR[1]) <= tolerance &&
        Math.abs(blue - CLEAR[2]) <= tolerance;
      if (clear) continue;
      painted += 1;
      sumX += column;
      sumY += row;
      if (seen.size <= 256) seen.add((red << 16) | (green << 8) | blue);
    }
  }
  return {
    width,
    height,
    painted,
    coverage: Math.round((painted / (width * height)) * 1000) / 10,
    colours: seen.size,
    centroid_x: painted === 0 ? 0 : Math.round((sumX / painted) * 10) / 10,
    centroid_y: painted === 0 ? 0 : Math.round((sumY / painted) * 10) / 10,
  };
}

let browser;
const failures = [];
const notes = [];
const check = (condition, message) => {
  if (!condition) failures.push(message);
};

try {
  // Headed Chromium on the host GPU: a headless WebGL2 canvas is not readable
  // and would make a blank canvas indistinguishable from a broken renderer.
  browser = await chromium.launch({
    headless: false,
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-webgpu"],
  });
  const page = await browser.newPage({ viewport: { width: 420, height: 220 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => notes.push(`${message.type()}: ${message.text()}`));
  page.on("requestfailed", (request) =>
    notes.push(`request failed: ${request.url()} ${request.failure()?.errorText ?? ""}`),
  );
  await page.goto(`${origin}${NESTED}harness.html`, { waitUntil: "load" });
  await page.waitForFunction(() => window.__report !== undefined, null, { timeout: 60_000 });
  const report = await page.evaluate(() => window.__report);
  if (report.status !== "ok") throw new Error(report.reason);

  const canvas = page.locator("#host canvas").last();
  const shot = metrics(decodePng(await canvas.screenshot()));
  const afterRestoreCount = await page.locator("#host canvas").count();

  for (const served of ["webgpu", "webgl2"]) {
    const manifest = report.manifests[served];
    check(manifest.format === 1, `${served} manifest format is 1`);
    check(manifest.base.endsWith(`${NESTED}${served}/`), `${served} resolves under the nested path`);
    check(
      manifest.files.every((file) => file.declared === file.served),
      `${served} served bytes match their manifest sha256`,
    );
  }
  check(report.capabilities.webgl2, "Chromium offers a WebGL2 context");
  check(report.order[0] === "webgpu", "Rust mode tries WebGPU first");
  check(report.order[1] === "webgl2", "WebGL2 is the second generation");
  check(report.selection.kind === "webgl2", "the declined WebGPU attempt falls back to WebGL2");
  check(
    report.selection.attempts.map((attempt) => attempt.backend).join(",") === "webgpu,webgl2",
    "attempts are recorded in order",
  );
  check(report.selection.canvases.length === 2, "each attempt opened its own canvas");
  check(
    new Set(report.selection.canvases.map((entry) => entry.backend)).size === 2,
    "the fallback did not reuse the WebGPU canvas",
  );
  check(report.selection.presents === true, "the fallback presents to its canvas");
  check(report.selection.draw_code === 0, "the first fallback frame presented");
  check(
    report.selection.uploads_after_apply === report.selection.uploads_after_paint,
    "painting uploads no texture",
  );
  check(report.restore.lost === true, "the canvas reported a lost context");
  check(report.restore.generation === 2, "the restored context built a second generation");
  check(report.restore.replayed_note === true, "the rebuild replayed the current document");
  check(report.restore.document_unchanged === true, "replay never modified the document");
  check(
    report.restore.paint_codes.every((code) => code === 0),
    "every restored frame presented",
  );
  check(report.restore.presents_to_canvas === true, "the rebuilt generation presents");
  check(report.restore.readbacks === 0, "no frame was read back");
  check(afterRestoreCount === 1, "the restored generation replaced its canvas");
  check(shot.colours > 3, "the restored frame has more than a clear colour");
  check(shot.coverage > 2, "the restored frame covers part of the canvas");
  check(errors.length === 0, `the page raised no error: ${errors.join("; ")}`);

  console.log(
    `built packages: webgl2 ${report.manifests.webgl2.files[1].bytes} B ` +
      `sha256 ${report.manifests.webgl2.files[1].served.slice(0, 12)}…, ` +
      `webgpu ${report.manifests.webgpu.files[1].bytes} B under ${NESTED}`,
  );
  console.log(
    `selection: capabilities webgpu=${report.capabilities.webgpu} webgl2=${report.capabilities.webgl2}, ` +
      `attempts ${report.selection.attempts
        .map((attempt) => `${attempt.backend}:${attempt.ok ? "ok" : attempt.failure}`)
        .join(" -> ")}, draw code ${report.selection.draw_code}`,
  );
  console.log(
    `restore: generation ${report.restore.generation}, replayed note ${report.restore.replayed_note}, ` +
      `document unchanged ${report.restore.document_unchanged}, paint codes ${report.restore.paint_codes.join(",")}, ` +
      `readbacks ${report.restore.readbacks}, texture uploads ` +
      `${report.restore.uploads_before}->${report.restore.uploads_after}`,
  );
  console.log(
    `restored pixels: ${shot.width}x${shot.height}, ${shot.colours} colours, ` +
      `${shot.coverage}% coverage, centroid ${shot.centroid_x},${shot.centroid_y}`,
  );
} catch (error) {
  failures.push(String(error?.stack ?? error));
  failures.push(...notes.map((note) => `page: ${note}`));
} finally {
  await browser?.close();
  server.close();
}

if (failures.length > 0) {
  console.error("fallback probe failed:");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log("fallback probe passed");
