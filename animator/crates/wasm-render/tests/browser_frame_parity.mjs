// Browser half of the durable frame comparison against the native baseline.
//
//   node animator/crates/wasm-render/tests/browser_frame_parity.mjs \
//     <capture-dir> --renderer webgpu --package <built package>
//
// The committed manifest `reference/browser-parity/cases.json` names a project,
// a clip, frame times, a frame size, one fitted camera and the presentation
// numbers that camera resolves to. This script renders exactly those cases with
// the shared Rust frame through the observed browser package, writes one PNG
// per frame into the ignored capture directory and defers every metric to the
// native comparison (`consumers/native-frame-parity/src/browser.rs`), so one
// metric implementation reduces both products.
//
// Every frame is rendered twice and the pixels must be identical, so a capture
// that changed between two runs cannot reach the comparison. No image enters a
// commit or this report: the prints here are counts and pixel hashes.
//
// A checkout without a built package, Playwright, Chromium or a usable backend
// prints one `skipped:` line and exits zero; a run that produced pixels and
// failed an assertion exits one.

import assert from "node:assert/strict";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const CRATE = resolve(HERE, "..");
const ROOT = resolve(CRATE, "../../..");

const arguments_ = process.argv.slice(2);
const argument = (name) => {
  const index = arguments_.indexOf(name);
  return index >= 0 ? arguments_[index + 1] : undefined;
};
const captureDir = arguments_.find(
  (value, index) => !value.startsWith("--") && !(index > 0 && arguments_[index - 1].startsWith("--")),
);
const renderer = argument("--renderer") ?? "webgpu";
if (renderer !== "webgpu" && renderer !== "webgl2") {
  console.log(`skipped: unknown renderer ${renderer}`);
  process.exit(0);
}
const PKG = resolve(
  argument("--package") ??
    process.env.AVENGINE_WASM_RENDER_PKG ??
    join(CRATE, renderer === "webgl2" ? "pkg-webgl" : "pkg"),
);
if (!captureDir) {
  console.log("usage: node browser_frame_parity.mjs <capture-dir> --renderer webgpu|webgl2");
  process.exit(1);
}
const casesPath = join(ROOT, "reference/browser-parity/cases.json");
const manifest = JSON.parse(await readFile(casesPath, "utf8"));

if (!existsSync(join(PKG, "avengine_animator_wasm_render.js"))) {
  console.log(`skipped: the ${renderer} package is not built at ${PKG}`);
  process.exit(0);
}

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch (error) {
  console.log(`skipped: playwright is unavailable (${error.message.split("\n")[0]})`);
  process.exit(0);
}

/** Extract every `"asset": "parts/file.png"` pair from a RON textures map. */
function texturesOf(source) {
  const at = source.indexOf("textures: {");
  if (at < 0) return {};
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
  const map = {};
  for (const match of source.slice(open, end + 1).matchAll(/"([^"]+)"\s*:\s*"([^"]+\.(?:png|webp))"/g)) {
    map[match[1]] = match[2];
  }
  return map;
}

const cases = [];
for (const entry of manifest.cases) {
  const source = await readFile(join(ROOT, entry.project, "animator.ron"), "utf8");
  cases.push({ ...entry, ron: source, textures: texturesOf(source) });
}

// A PNG writer without an image library: one filter-0 row per scanline.
function png(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(
      raw,
      y * (width * 4 + 1) + 1,
    );
  }
  const chunk = (type, body) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type, "ascii"), body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(typed));
    return Buffer.concat([length, typed, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

let crcTable;
function crc32(buffer) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let index = 0; index < 256; index += 1) {
      let value = index;
      for (let bit = 0; bit < 8; bit += 1) {
        value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      }
      crcTable[index] = value >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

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
  stat(path).then(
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

const stage = join(ROOT, "runs/browser-frame-parity");
await mkdir(stage, { recursive: true });
const page_ = renderer === "webgl2" ? "webgl2" : "webgpu";
const harness = `
import init, { BrowserRenderer } from "/pkg/avengine_animator_wasm_render.js";
${page_ === "webgl2" ? "delete navigator.gpu;" : ""}

const toBase64 = (bytes) => {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode.apply(null, bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
};

const hash = async (bytes) => {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

async function report() {
  const config = await (await fetch("/config.json")).json();
  await init();
  const renderers = new Map();
  const runs = [];
  for (const item of config.cases) {
    const key = item.width + "x" + item.height;
    let entry = renderers.get(key);
    if (!entry) {
      const created = config.renderer === "webgl2"
        ? await BrowserRenderer.create_webgl2(item.width, item.height)
        : await BrowserRenderer.create(item.width, item.height);
      entry = { renderer: created, texts: new Set() };
      renderers.set(key, entry);
    }
    const { renderer } = entry;
    renderer.clear_frames();
    renderer.load_ron(item.ron);
    for (const [asset, path] of Object.entries(item.textures)) {
      const blob = await (await fetch("/project/" + path)).blob();
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      renderer.upload_texture(asset, bitmap.width, bitmap.height, new Uint8Array(data.buffer));
    }
    renderer.set_plan(JSON.stringify(item.plan));
    renderer.set_presentation(
      item.presentation.scale,
      item.presentation.origin_x,
      item.presentation.origin_y,
      item.presentation.frame_height,
      false,
      false,
    );
    for (const time of item.frames) {
      const receipts = [];
      const pixels = [];
      for (let attempt = 0; attempt < 2; attempt += 1) {
        renderer.clear_frames();
        const receipt = renderer.encode_plan_frame(
          time,
          item.presentation.scale,
          item.presentation.origin_x,
          item.presentation.origin_y,
        );
        const code = renderer.draw();
        const frame = await renderer.read_pixels();
        receipts.push({ code, items: receipt.items, quads: receipt.quads, meshes: receipt.meshes, time_s: receipt.time_s });
        pixels.push(frame);
      }
      const [first, second] = pixels;
      if (first.length !== second.length) throw new Error(item.id + "@" + time + ": repeat length");
      let identical = true;
      for (let at = 0; at < first.length; at += 1) {
        if (first[at] !== second[at]) { identical = false; break; }
      }
      let painted = 0;
      for (let at = 3; at < first.length; at += 4) if (first[at] !== 0) painted += 1;
      runs.push({
        id: item.id,
        time,
        painted,
        receipt: receipts[0],
        repeat_code: receipts[1].code,
        repeat_identical: identical,
        hash: await hash(first),
        pixels: toBase64(first),
      });
    }
  }
  const adapter = renderers.values().next().value.renderer;
  window.__result = {
    status: "ok",
    renderer: config.renderer,
    backend: adapter.adapter_backend,
    adapter: adapter.adapter_name,
    surface_format: adapter.surface_format,
    runs,
  };
}

report().catch((error) => {
  window.__result = { status: "failed", reason: String(error && error.stack ? error.stack : error) };
});
`;

await writeFile(
  join(stage, "index.html"),
  '<!doctype html><meta charset="utf-8"><script type="module" src="/harness.js"></script>\n',
);
await writeFile(join(stage, "harness.js"), harness);

const config = {
  renderer,
  cases: cases.map((entry) => ({
    id: entry.id,
    width: entry.width,
    height: entry.height,
    ron: entry.ron,
    textures: Object.fromEntries(
      Object.entries(entry.textures).map(([asset, path]) => [
        asset,
        entry.project + "/" + path,
      ]),
    ),
    project: entry.project,
    plan: { skin: entry.skin, pose: null, clip: entry.clip },
    presentation: entry.presentation,
    frames: entry.frames,
  })),
};

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const pathname = url.pathname;
  if (pathname === "/config.json") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(config));
    return;
  }
  if (pathname.startsWith("/pkg/")) {
    return serveFile(response, join(PKG, pathname.slice("/pkg/".length)));
  }
  if (pathname.startsWith("/project/")) {
    return serveFile(response, join(ROOT, pathname.slice("/project/".length)));
  }
  if (pathname === "/harness.js") return serveFile(response, join(stage, "harness.js"));
  return serveFile(response, join(stage, "index.html"));
});

await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

const launchOptions = {
  headless: true,
  args:
    renderer === "webgl2"
      ? ["--disable-features=WebGPU"]
      : ["--enable-unsafe-webgpu", "--enable-features=Vulkan"],
};
if (process.env.CHROMIUM_PATH) launchOptions.executablePath = process.env.CHROMIUM_PATH;

let browser;
try {
  browser = await chromium.launch(launchOptions);
} catch (error) {
  console.log(`skipped: Chromium did not start (${error.message.split("\n")[0]})`);
  server.close();
  process.exit(0);
}

try {
  const page = await browser.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") console.log(`page console: ${message.text()}`);
  });
  await page.goto(`${origin}/index.html`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__result !== undefined, null, { timeout: 300_000 });
  const result = await page.evaluate(() => window.__result);
  if (result.status !== "ok") {
    throw new Error(`the ${renderer} harness reported ${result.status}: ${result.reason}`);
  }

  const dir = join(captureDir, renderer);
  await mkdir(dir, { recursive: true });
  const byCase = new Map();
  for (const run of result.runs) {
    assert.equal(run.receipt.code, 0, `${run.id}@${run.time}: present code`);
    assert.ok(run.receipt.items > 0, `${run.id}@${run.time}: draws nothing`);
    assert.ok(run.painted > 100, `${run.id}@${run.time}: painted ${run.painted} pixels`);
    assert.ok(
      run.repeat_identical,
      `${run.id}@${run.time}: a repeat render changed the pixels`,
    );
    assert.ok(
      Math.abs(run.receipt.time_s - run.time) < 1e-9,
      `${run.id}@${run.time}: receipt time ${run.receipt.time_s}`,
    );
    const entry = cases.find((candidate) => candidate.id === run.id);
    const pixels = Buffer.from(run.pixels, "base64");
    assert.equal(
      pixels.length,
      entry.width * entry.height * 4,
      `${run.id}@${run.time}: readback size`,
    );
    const file = join(dir, `${run.id}@${run.time.toFixed(3)}.png`);
    await writeFile(file, png(entry.width, entry.height, pixels));
    const list = byCase.get(run.id) ?? [];
    list.push(
      `${run.time.toFixed(3)}s ${run.painted}px ${run.receipt.items} items ${run.hash.slice(0, 12)}`,
    );
    byCase.set(run.id, list);
  }
  for (const [id, frames] of byCase) console.log(`${id}: ${frames.join("; ")}`);
  console.log(
    `ok: ${result.runs.length} ${renderer} frames captured reproducibly ` +
      `(adapter ${result.adapter} ${result.backend}, format ${result.surface_format})`,
  );
  console.log(`captures: ${relative(ROOT, dir).split(sep).join("/")}`);

  // The wrong-frame and alignment controls are enforced by the Rust comparison,
  // which needs the committed baseline; the capture only proves determinism.
  const expected = cases.reduce((total, entry) => total + entry.frames.length, 0);
  assert.equal(result.runs.length, expected, "every committed frame was rendered");
} finally {
  await browser.close();
  server.close();
}
