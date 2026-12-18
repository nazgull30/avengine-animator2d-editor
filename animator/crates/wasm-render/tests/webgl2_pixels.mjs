// Browser WebGL2 pixels for the fallback host.
//
//   NODE_PATH=<playwright node_modules> \
//   AVENGINE_WASM_RENDER_PKG=<built WebGL2 package> \
//     node animator/crates/wasm-render/tests/webgl2_pixels.mjs
//
// The page makes `navigator.gpu` undefined before any module runs, then loads
// the WebGL2 package and its own `create_webgl2` host. The probe therefore
// measures the real Chromium WebGL2 path a browser without WebGPU takes: the
// same shared Rust frame, pipelines, texture cache and readback. Every value
// printed or asserted is a text metric from those pixels; no image is written
// or read by a person.
//
// The sprite evidence compares a frame drawn with the project textures against
// the same frame drawn with a flat one-pixel texture: the sampled pixels must
// change and the flat frame must collapse to a few colours. The clipping
// evidence renders the committed slot range mask fixture twice, once as
// written and once with the mask list emptied, and compares coverage.
//
// When the package, Playwright, Chromium or WebGL2 itself is unavailable the
// script prints one explicit `skipped:` line and exits 0. It exits 1 only for a
// failed assertion on a run that really produced pixels.

import { createReadStream, existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CRATE = resolve(HERE, "..");
const ROOT = resolve(CRATE, "../../..");
const PKG = resolve(
  process.env.AVENGINE_WASM_RENDER_PKG ?? join(ROOT, "runs/wasm-render-webgl"),
);
const FIXTURES = join(ROOT, "animator/crates/schema/tests/fixtures");

const BUILD_HINT =
  `CARGO_TARGET_DIR="$PWD/runs/animator/target" AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" ` +
  `animator/crates/wasm-render/build-webgl.sh "$PWD/runs/wasm-render-webgl"`;

if (!existsSync(join(PKG, "avengine_animator_wasm_render.js"))) {
  console.log(`skipped: the WebGL2 package is not built at ${PKG}`);
  console.log(`build it with: ${BUILD_HINT}`);
  process.exit(0);
}

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch (error) {
  console.log(`skipped: playwright is unavailable (${error.message.split("\n")[0]})`);
  process.exit(0);
}

/** Extract every `"asset" : "parts/file.png"` pair from a RON textures map. */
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
  const block = source.slice(open, end + 1);
  const map = {};
  for (const match of block.matchAll(/"([^"]+)"\s*:\s*"([^"]+\.(?:png|webp))"/g)) {
    map[match[1]] = match[2];
  }
  return map;
}

const fabricSource = await readFile(join(ROOT, "examples/fabric/animator.ron"), "utf8");
const fabricTextures = Object.entries(texturesOf(fabricSource));
const clipSource = await readFile(join(FIXTURES, "slot_range_masks_v4.ron"), "utf8");

const harness = `
import init, {
  BrowserRenderer,
  webgl2_available,
  webgpu_available,
} from "/pkg/avengine_animator_wasm_render.js";

const CLEAR = [10, 13, 18];
const FABRIC_TEXTURES = ${JSON.stringify(fabricTextures)};

function paintedMask(pixels) {
  const mask = new Uint8Array(pixels.length / 4);
  let painted = 0;
  for (let at = 0, index = 0; at < pixels.length; at += 4, index += 1) {
    const isClear =
      pixels[at] === CLEAR[0] && pixels[at + 1] === CLEAR[1] && pixels[at + 2] === CLEAR[2];
    if (!isClear) {
      mask[index] = 1;
      painted += 1;
    }
  }
  return { mask, painted };
}

function colours(pixels) {
  const seen = new Set();
  for (let at = 0; at < pixels.length; at += 4) {
    if (pixels[at] === CLEAR[0] && pixels[at + 1] === CLEAR[1] && pixels[at + 2] === CLEAR[2]) {
      continue;
    }
    seen.add((pixels[at] << 16) | (pixels[at + 1] << 8) | pixels[at + 2]);
    if (seen.size > 64) break;
  }
  return seen.size;
}

async function hashOf(pixels) {
  const digest = await crypto.subtle.digest("SHA-256", pixels);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function uploadProjectTextures(renderer, project, textures) {
  for (const [asset, path] of textures) {
    const blob = await (await fetch("/project/" + project + "/" + path)).blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    renderer.upload_texture(asset, bitmap.width, bitmap.height, new Uint8Array(data.buffer));
  }
}

async function uploadFlatTexture(renderer, textures, rgba) {
  for (const [asset] of textures) {
    renderer.upload_texture(asset, 1, 1, new Uint8Array(rgba));
  }
}

/** Drop the slot_range_masks list so the same rig draws without a clip. */
function withoutMasks(source) {
  const at = source.indexOf("slot_range_masks:");
  if (at < 0) return source;
  const open = source.indexOf("[", at);
  let depth = 0;
  let end = open;
  for (; end < source.length; end += 1) {
    if (source[end] === "[") depth += 1;
    else if (source[end] === "]") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  return source.slice(0, at) + "slot_range_masks: []" + source.slice(end + 1);
}

async function readColourFrame(renderer) {
  const code = renderer.draw();
  const pixels = await renderer.read_pixels();
  const { mask, painted } = paintedMask(pixels);
  return { code, pixels, mask, painted, colours: colours(pixels), hash: await hashOf(pixels) };
}

async function report() {
  await init();
  const out = {
    navigator_gpu: typeof navigator.gpu,
    webgpu_available: webgpu_available(),
    webgl2_available: webgl2_available(),
    fabric: {},
    clipping: {},
  };
  if (!out.webgl2_available) {
    return { status: "unavailable", reason: "the browser has no WebGL2 context" };
  }
  const renderer = await BrowserRenderer.create_webgl2(320, 160);
  out.backend = renderer.adapter_backend;
  out.adapter = renderer.adapter_name;
  out.max_texture_dimension = renderer.max_texture_dimension;
  renderer.load_ron(await (await fetch("/project/fabric/animator.ron")).text());
  await uploadProjectTextures(renderer, "fabric", FABRIC_TEXTURES);
  out.fabric.resident = renderer.resident_textures;
  renderer.set_plan(JSON.stringify({ skin: "fabric", pose: null, clip: "breeze" }));
  const receipt = renderer.encode_plan_frame(0.5, 0.4, 160, 80);
  out.fabric.receipt = {
    items: receipt.items,
    quads: receipt.quads,
    meshes: receipt.meshes,
    mesh_vertices: receipt.mesh_vertices,
    mesh_indices: receipt.mesh_indices,
  };
  const textured = await readColourFrame(renderer);
  renderer.clear_frames();

  // The same frame with a flat texel in every asset: a flat frame proves the
  // pipeline samples the uploaded texture instead of the slot tint alone. A
  // second host generation starts with an empty cache, so the flat upload is
  // never mistaken for an already resident asset.
  const flatHost = await BrowserRenderer.create_webgl2(320, 160);
  flatHost.load_ron(await (await fetch("/project/fabric/animator.ron")).text());
  await uploadFlatTexture(flatHost, FABRIC_TEXTURES, [255, 0, 255, 255]);
  flatHost.set_plan(JSON.stringify({ skin: "fabric", pose: null, clip: "breeze" }));
  flatHost.encode_plan_frame(0.5, 0.4, 160, 80);
  const flat = await readColourFrame(flatHost);
  out.fabric.textured = {
    code: textured.code,
    painted: textured.painted,
    colours: textured.colours,
    hash: textured.hash,
  };
  out.fabric.flat = { code: flat.code, painted: flat.painted, colours: flat.colours, hash: flat.hash };

  const clip = await BrowserRenderer.create_webgl2(320, 160);
  out.clipping.backend = clip.adapter_backend;
  clip.load_ron(${JSON.stringify(clipSource)});
  clip.set_plan(JSON.stringify({ skin: "default", pose: null, clip: null }));
  const maskedReceipt = clip.encode_plan_frame(0, 8, 8, 4);
  const masked = await readColourFrame(clip);
  clip.clear_frames();
  clip.load_ron(withoutMasks(${JSON.stringify(clipSource)}));
  clip.set_plan(JSON.stringify({ skin: "default", pose: null, clip: null }));
  const openReceipt = clip.encode_plan_frame(0, 8, 8, 4);
  const open = await readColourFrame(clip);
  let removed = 0;
  let added = 0;
  for (let index = 0; index < masked.mask.length; index += 1) {
    if (masked.mask[index] && !open.mask[index]) added += 1;
    if (!masked.mask[index] && open.mask[index]) removed += 1;
  }
  out.clipping = {
    ...out.clipping,
    masked: { code: masked.code, painted: masked.painted, hash: masked.hash },
    open: { code: open.code, painted: open.painted, hash: open.hash },
    masked_items: maskedReceipt.items,
    open_items: openReceipt.items,
    removed,
    added,
  };
  return { status: "ok", ...out };
}

report().then(
  (result) => {
    window.__result = result;
  },
  (error) => {
    window.__result = { status: "failed", reason: String(error) };
  },
);
`;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ron": "text/plain; charset=utf-8",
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

const server = createServer((request, response) => {
  const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
  if (pathname.startsWith("/pkg/")) {
    return serveFile(response, join(PKG, pathname.slice("/pkg/".length)));
  }
  if (pathname.startsWith("/project/")) {
    return serveFile(response, join(ROOT, "examples", pathname.slice("/project/".length)));
  }
  if (pathname === "/harness.js") {
    response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
    response.end(harness);
    return;
  }
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end('<!doctype html><meta charset="utf-8"><script type="module" src="/harness.js"></script>');
});

await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

const failures = [];
function check(condition, message) {
  if (!condition) failures.push(message);
}

const launchOptions = { headless: true, args: ["--disable-features=WebGPU"] };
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

  // The Chromium build ships navigator.gpu on a local origin regardless of the
  // WebGPU feature flags, so the probe removes it before any module runs. That
  // is the state a browser without WebGPU exposes to the page.
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "gpu", {
      configurable: true,
      get: () => undefined,
    });
  });
  await page.goto(`${origin}/index.html`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__result !== undefined, null, {
    timeout: 180_000,
  });
  const result = await page.evaluate(() => window.__result);

  if (result.status === "unavailable") {
    console.log(`skipped: ${result.reason}`);
    await browser.close();
    server.close();
    process.exit(0);
  }
  if (result.status !== "ok") {
    console.log(`failed: the harness reported ${result.status}: ${result.reason}`);
    await browser.close();
    server.close();
    process.exit(1);
  }

  check(result.navigator_gpu === "undefined", `navigator.gpu is ${result.navigator_gpu}`);
  check(result.webgpu_available === false, "the module reports WebGPU unavailable");
  check(result.webgl2_available === true, "the module reports a WebGL2 context");
  check(result.backend === "Gl", `the host selected ${result.backend}`);
  check(result.adapter.length > 0, "the host reports an adapter name");

  const fabric = result.fabric;
  check(fabric.resident === fabricTextures.length, `resident textures ${fabric.resident}`);
  check(fabric.receipt.quads >= 1, `sprite quads ${fabric.receipt.quads}`);
  check(fabric.receipt.meshes >= 1, `mesh items ${fabric.receipt.meshes}`);
  check(fabric.receipt.mesh_indices > 0, "mesh triangles are prepared");
  check(fabric.textured.code === 0, `textured draw code ${fabric.textured.code}`);
  check(fabric.flat.code === 0, `flat draw code ${fabric.flat.code}`);
  check(fabric.textured.painted > 100, `textured coverage ${fabric.textured.painted}`);
  check(
    fabric.textured.colours > fabric.flat.colours,
    `textured colours ${fabric.textured.colours} vs flat ${fabric.flat.colours}`,
  );
  check(fabric.textured.hash !== fabric.flat.hash, "the uploaded texel changes the pixels");
  const coverageDelta = Math.abs(fabric.flat.painted - fabric.textured.painted);
  check(
    coverageDelta < fabric.textured.painted / 4,
    `flat coverage ${fabric.flat.painted} keeps the textured silhouette`,
  );

  const clipping = result.clipping;
  check(clipping.backend === "Gl", `the clip host selected ${clipping.backend}`);
  check(clipping.masked.code === 0, `masked draw code ${clipping.masked.code}`);
  check(clipping.open.code === 0, `open draw code ${clipping.open.code}`);
  check(clipping.masked_items > 0, `masked frame items ${clipping.masked_items}`);
  check(clipping.open.painted > 0, `unmasked coverage ${clipping.open.painted}`);
  check(clipping.masked.painted < clipping.open.painted, "the mask removes coverage");
  check(clipping.removed > 0, `the mask removed ${clipping.removed} painted pixels`);
  check(clipping.added === 0, `the mask added ${clipping.added} painted pixels`);
  check(clipping.masked.hash !== clipping.open.hash, "the masked frame differs");

  console.log("browser WebGL2 fallback pixels");
  console.log(
    `adapter: ${result.adapter} (${result.backend}), target 320x160, ` +
      `max texture ${result.max_texture_dimension}`,
  );
  console.log(
    `webgpu ${result.webgpu_available}, webgl2 ${result.webgl2_available}, ` +
      `navigator.gpu ${result.navigator_gpu}`,
  );
  console.log(
    `fabric: ${fabric.resident} textures, items ${fabric.receipt.items} ` +
      `(quads ${fabric.receipt.quads}, meshes ${fabric.receipt.meshes}, ` +
      `${fabric.receipt.mesh_indices} indices), textured ${fabric.textured.painted}px ` +
      `${fabric.textured.colours} colours, flat ${fabric.flat.painted}px ` +
      `${fabric.flat.colours} colours`,
  );
  console.log(
    `clipping: open ${clipping.open.painted}px, masked ${clipping.masked.painted}px, ` +
      `removed ${clipping.removed}, added ${clipping.added}`,
  );

  if (failures.length > 0) {
    for (const failure of failures) console.log(`failed: ${failure}`);
    process.exitCode = 1;
  } else {
    console.log("ok: browser WebGL2 sprite, mesh and clipping pixels passed");
  }
} finally {
  await browser.close();
  server.close();
}
