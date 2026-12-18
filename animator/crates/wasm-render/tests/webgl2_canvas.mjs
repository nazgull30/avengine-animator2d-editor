// Browser WebGL2 canvas presentation, recovery and unsupported-path receipt.
//
//   NODE_PATH=<playwright node_modules> \
//   AVENGINE_WASM_RENDER_PKG=<built WebGL2 package> \
//     node animator/crates/wasm-render/tests/webgl2_canvas.mjs
//
// The page makes `navigator.gpu` undefined before any module runs, then builds
// one `create_webgl2_for_canvas` generation on a real `<canvas>`. The probe
// therefore measures what a browser without WebGPU actually shows: the same
// shared Rust frame drawn into the canvas surface, with no per-frame readback.
//
// Every visible-pixel claim compares a Chromium screenshot of the canvas
// element against the same frame read back from an offscreen generation of the
// same package. The comparison is text only: painted coverage, colour count,
// painted centroid, alpha range, and per-pixel agreement under a small
// compositor tolerance, plus the same frame compared against a vertically
// flipped copy so an upside-down present cannot pass as a match. No image is
// written to disk or read by a person.
//
// A second launch disables WebGL entirely; there the probe asserts the explicit
// unsupported path: no WebGL2, a `create_webgl2_for_canvas` rejection, and the
// unchanged WebGPU entry point that still names `navigator.gpu`.
//
// When the package, Playwright or Chromium is unavailable the script prints one
// `skipped:` line and exits 0. It exits 1 only for a failed assertion on a run
// that really produced pixels.

import { createReadStream, existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const CRATE = resolve(HERE, "..");
const ROOT = resolve(CRATE, "../../..");
const PKG = resolve(
  process.env.AVENGINE_WASM_RENDER_PKG ?? join(ROOT, "runs/wasm-render-webgl"),
);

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

const harness = `
import init, {
  BrowserRenderer,
  webgl2_available,
  webgpu_available,
} from "/pkg/avengine_animator_wasm_render.js";

const FABRIC_TEXTURES = ${JSON.stringify(fabricTextures)};
const CLEAR = [10, 13, 18];
let renderer = null;
let canvas = null;
let losing = null;

function stage() {
  if (canvas === null) canvas = document.getElementById("stage");
  return canvas;
}

function settle() {
  return new Promise((done) => {
    requestAnimationFrame(() => requestAnimationFrame(() => done(true)));
  });
}

async function projectTextures(target) {
  for (const [asset, path] of FABRIC_TEXTURES) {
    const blob = await (await fetch("/project/fabric/" + path)).blob();
    const bitmap = await createImageBitmap(blob);
    const scratch = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = scratch.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    target.upload_texture(asset, bitmap.width, bitmap.height, new Uint8Array(data.buffer));
  }
}

/** Load the recipe frame into one generation; the plan crosses once. */
async function recipeFrame(target, scale, originX, originY) {
  target.load_ron(await (await fetch("/project/fabric/animator.ron")).text());
  await projectTextures(target);
  target.set_plan(JSON.stringify({ skin: "fabric", pose: null, clip: "breeze" }));
  return target.encode_plan_frame(0.5, scale, originX, originY);
}

function base64(pixels) {
  let text = "";
  for (let at = 0; at < pixels.length; at += 0x8000) {
    text += String.fromCharCode.apply(null, pixels.subarray(at, at + 0x8000));
  }
  return btoa(text);
}

function waitFor(name, timeoutMs) {
  const target = stage();
  return new Promise((done) => {
    const timer = setTimeout(() => {
      target.removeEventListener(name, listener);
      done(false);
    }, timeoutMs);
    function listener() {
      clearTimeout(timer);
      target.removeEventListener(name, listener);
      done(true);
    }
    target.addEventListener(name, listener);
  });
}

const api = {
  async probe() {
    await init();
    return {
      navigator_gpu: typeof navigator.gpu,
      webgpu_available: webgpu_available(),
      webgl2_available: webgl2_available(),
    };
  },

  /** Build the presenting generation and draw one recipe frame into it. */
  async open(width, height, scale, originX, originY) {
    renderer = await BrowserRenderer.create_webgl2_for_canvas(stage(), width, height);
    const receipt = await recipeFrame(renderer, scale, originX, originY);
    const code = renderer.draw();
    await settle();
    let readback = "";
    try {
      await renderer.read_pixels();
      readback = "accepted";
    } catch (error) {
      readback = String(error);
    }
    return {
      code,
      readback,
      backend: renderer.adapter_backend,
      adapter: renderer.adapter_name,
      presents_to_canvas: renderer.presents_to_canvas,
      surface_format: renderer.surface_format,
      canvas_alpha_mode: renderer.canvas_alpha_mode,
      width: renderer.width,
      height: renderer.height,
      max_texture_dimension: renderer.max_texture_dimension,
      receipt: {
        items: receipt.items,
        quads: receipt.quads,
        meshes: receipt.meshes,
        mesh_indices: receipt.mesh_indices,
      },
    };
  },

  /** The same frame from an offscreen generation of the same package. */
  async reference(width, height, scale, originX, originY) {
    const offscreen = await BrowserRenderer.create_webgl2(width, height);
    await recipeFrame(offscreen, scale, originX, originY);
    const code = offscreen.draw();
    const pixels = await offscreen.read_pixels();
    offscreen.free();
    return { code, width, height, base64: base64(pixels) };
  },

  /** Present a frame at a new size, driven only through the resize entry point. */
  async resize(width, height, scale, originX, originY) {
    renderer.resize(width, height);
    renderer.clear_frames();
    const receipt = renderer.encode_plan_frame(0.5, scale, originX, originY);
    const code = renderer.draw();
    await settle();
    return {
      code,
      items: receipt.items,
      width: renderer.width,
      height: renderer.height,
      canvas_width: stage().width,
      canvas_height: stage().height,
    };
  },

  /** Drop the WebGL2 context the surface presents into. */
  async lose() {
    const context = stage().getContext("webgl2");
    if (context === null) return { status: "no context" };
    const extension = context.getExtension("WEBGL_lose_context");
    if (extension === null) return { status: "no WEBGL_lose_context" };
    // The extension is gone while the context is lost, so the restore step
    // needs the handle the loss step took.
    losing = { context, extension };
    const seen = waitFor("webglcontextlost", 5000);
    extension.loseContext();
    const event = await seen;
    const state = {
      status: "lost",
      event,
      context_lost: renderer.context_lost,
      draw: renderer.draw(),
      device_is_lost: renderer.device_is_lost,
      device_message: renderer.device_lost_message,
    };
    try {
      renderer.recover_surface();
      state.recover = "accepted";
    } catch (error) {
      state.recover = String(error);
    }
    renderer.free();
    renderer = null;
    return state;
  },

  /** Restore the context, then rebuild the generation on the same canvas. */
  async restore(width, height, scale, originX, originY) {
    const context = stage().getContext("webgl2");
    const extension =
      losing !== null
        ? losing.extension
        : context === null
          ? null
          : context.getExtension("WEBGL_lose_context");
    if (extension === null) return { status: "no WEBGL_lose_context" };
    const seen = waitFor("webglcontextrestored", 10_000);
    extension.restoreContext();
    const event = await seen;
    renderer = await BrowserRenderer.create_webgl2_for_canvas(stage(), width, height);
    const receipt = await recipeFrame(renderer, scale, originX, originY);
    const code = renderer.draw();
    await settle();
    return {
      status: "restored",
      event,
      code,
      items: receipt.items,
      context_lost: renderer.context_lost,
      width: renderer.width,
      height: renderer.height,
    };
  },

  async unsupported() {
    await init();
    const report = {
      webgl2_available: webgl2_available(),
      webgpu_available: webgpu_available(),
    };
    try {
      await BrowserRenderer.create_webgl2_for_canvas(stage(), 64, 64);
      report.webgl2_constructor = "accepted";
    } catch (error) {
      report.webgl2_constructor = String(error);
    }
    try {
      await BrowserRenderer.create_for_canvas(stage(), 64, 64);
      report.webgpu_constructor = "accepted";
    } catch (error) {
      report.webgpu_constructor = String(error);
    }
    return report;
  },
};

window.api = api;
api
  .probe()
  .then((report) => {
    window.__probe = report;
  })
  .catch((error) => {
    window.__probe = { status: "failed", reason: String(error) };
  });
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
  response.end(
    '<!doctype html><meta charset="utf-8">' +
      "<style>html,body{margin:0;background:#fff}canvas{display:block}</style>" +
      '<canvas id="stage" width="320" height="160"></canvas>' +
      '<script type="module" src="/harness.js"></script>',
  );
});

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

const CLEAR = [10, 13, 18];

function metrics({ width, height, pixels }, tolerance = 2) {
  let painted = 0;
  let sumX = 0;
  let sumY = 0;
  let alphaMin = 255;
  let alphaMax = 0;
  const seen = new Set();
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const at = (row * width + column) * 4;
      const red = pixels[at];
      const green = pixels[at + 1];
      const blue = pixels[at + 2];
      alphaMin = Math.min(alphaMin, pixels[at + 3]);
      alphaMax = Math.max(alphaMax, pixels[at + 3]);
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
    colours: seen.size,
    centroid_x: painted === 0 ? 0 : Math.round((sumX / painted) * 10) / 10,
    centroid_y: painted === 0 ? 0 : Math.round((sumY / painted) * 10) / 10,
    alpha_min: alphaMin,
    alpha_max: alphaMax,
  };
}

/** The pixels a frame painted, as one byte per texel. */
function paintedMask({ width, height, pixels }, tolerance = 2) {
  const mask = new Uint8Array(width * height);
  for (let index = 0; index < mask.length; index += 1) {
    const at = index * 4;
    const clear =
      Math.abs(pixels[at] - CLEAR[0]) <= tolerance &&
      Math.abs(pixels[at + 1] - CLEAR[1]) <= tolerance &&
      Math.abs(pixels[at + 2] - CLEAR[2]) <= tolerance;
    mask[index] = clear ? 0 : 1;
  }
  return mask;
}

/**
 * Per-pixel agreement of two same-size RGBA8 buffers.
 *
 * With a mask, only the texels it marks are counted, so a frame compared
 * against its own vertically flipped copy cannot pass on background alone.
 */
function compare(expected, actual, tolerance = 3, mask = null) {
  let matched = 0;
  let worst = 0;
  let total = 0;
  for (let at = 0; at < expected.length; at += 4) {
    if (mask !== null && mask[at / 4] === 0) continue;
    total += 1;
    const delta = Math.max(
      Math.abs(expected[at] - actual[at]),
      Math.abs(expected[at + 1] - actual[at + 1]),
      Math.abs(expected[at + 2] - actual[at + 2]),
      Math.abs(expected[at + 3] - actual[at + 3]),
    );
    worst = Math.max(worst, delta);
    if (delta <= tolerance) matched += 1;
  }
  return { matched, total, ratio: total === 0 ? 0 : matched / total, worst };
}

/** The same pixels with the rows reversed, so a flipped present cannot match. */
function flipRows({ width, height, pixels }) {
  const flipped = Buffer.alloc(pixels.length);
  const rowBytes = width * 4;
  for (let row = 0; row < height; row += 1) {
    pixels.copy(
      flipped,
      row * rowBytes,
      (height - 1 - row) * rowBytes,
      (height - row) * rowBytes,
    );
  }
  return { width, height, pixels: flipped };
}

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
  const page = await browser.newPage({
    viewport: { width: 640, height: 480 },
    deviceScaleFactor: 1,
  });
  page.on("console", (message) => {
    if (message.type() === "error") console.log(`page console: ${message.text()}`);
  });
  // Chromium ships navigator.gpu on a local origin regardless of the feature
  // flags, so the probe removes it before any module runs.
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "gpu", {
      configurable: true,
      get: () => undefined,
    });
  });
  await page.goto(`${origin}/index.html`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__probe !== undefined, null, { timeout: 180_000 });
  const probe = await page.evaluate(() => window.__probe);

  if (probe.status === "failed") {
    console.log(`failed: the probe reported ${probe.reason}`);
    process.exit(1);
  }
  if (!probe.webgl2_available) {
    console.log("skipped: this Chromium offers no WebGL2 context");
    await browser.close();
    server.close();
    process.exit(0);
  }

  const stage = page.locator("#stage");
  const opened = await page.evaluate(() => window.api.open(320, 160, 0.4, 160, 80));
  const shot = decodePng(await stage.screenshot());
  const reference = await page.evaluate(() =>
    window.api.reference(320, 160, 0.4, 160, 80),
  );
  const referencePixels = {
    width: reference.width,
    height: reference.height,
    pixels: Buffer.from(reference.base64, "base64"),
  };
  const shown = metrics(shot);
  const expected = metrics(referencePixels);
  const painted = paintedMask(referencePixels);
  const agreement = compare(referencePixels.pixels, shot.pixels);
  const agreementOnPainted = compare(referencePixels.pixels, shot.pixels, 3, painted);
  const flipped = compare(flipRows(referencePixels).pixels, shot.pixels, 3, painted);

  check(probe.navigator_gpu === "undefined", `navigator.gpu is ${probe.navigator_gpu}`);
  check(probe.webgpu_available === false, "the module reports WebGPU unavailable");
  check(probe.webgl2_available === true, "the module reports a WebGL2 context");
  check(opened.backend === "Gl", `the presenting host selected ${opened.backend}`);
  check(opened.presents_to_canvas === true, "the generation reports a canvas");
  check(opened.canvas_alpha_mode === "Opaque", `canvas alpha ${opened.canvas_alpha_mode}`);
  check(!opened.surface_format.includes("Srgb"), `surface format ${opened.surface_format}`);
  check(opened.width === 320 && opened.height === 160, "the host reports 320x160");
  check(opened.code === 0, `the presenting draw returned ${opened.code}`);
  check(
    opened.readback !== "accepted" && opened.readback.includes("read_pixels"),
    `canvas readback: ${opened.readback}`,
  );
  check(opened.receipt.items === 2, `frame items ${opened.receipt.items}`);
  check(shot.width === 320 && shot.height === 160, `screenshot ${shot.width}x${shot.height}`);
  check(shown.alpha_min === 255, `visible alpha reaches ${shown.alpha_min}`);
  check(reference.code === 0, `the reference draw returned ${reference.code}`);
  check(shown.painted > 100, `visible coverage ${shown.painted}px`);
  check(
    Math.abs(shown.painted - expected.painted) < expected.painted / 100,
    `visible coverage ${shown.painted}px vs ${expected.painted}px`,
  );
  check(
    agreementOnPainted.ratio > 0.99,
    `painted agreement ${(agreementOnPainted.ratio * 100).toFixed(2)}%`,
  );
  check(
    flipped.ratio < 0.05,
    `flipped agreement ${(flipped.ratio * 100).toFixed(2)}%`,
  );
  check(
    Math.abs(shown.centroid_y - expected.centroid_y) <= 1,
    `visible centroid y ${shown.centroid_y} vs ${expected.centroid_y}`,
  );
  check(
    Math.abs(shown.centroid_x - expected.centroid_x) <= 1,
    `visible centroid x ${shown.centroid_x} vs ${expected.centroid_x}`,
  );

  const resized = await page.evaluate(() => window.api.resize(200, 120, 0.4, 100, 60));
  const resizedShot = decodePng(await stage.screenshot());
  const resizedReference = await page.evaluate(() =>
    window.api.reference(200, 120, 0.4, 100, 60),
  );
  const resizedPixels = {
    width: resizedReference.width,
    height: resizedReference.height,
    pixels: Buffer.from(resizedReference.base64, "base64"),
  };
  const resizedShown = metrics(resizedShot);
  const resizedExpected = metrics(resizedPixels);
  const resizedAgreement = compare(resizedPixels.pixels, resizedShot.pixels);

  check(resized.code === 0, `the resized draw returned ${resized.code}`);
  check(resized.items === 2, `resized frame items ${resized.items}`);
  check(
    resized.canvas_width === 200 && resized.canvas_height === 120,
    `canvas backing store ${resized.canvas_width}x${resized.canvas_height}`,
  );
  check(
    resizedShot.width === 200 && resizedShot.height === 120,
    `resized screenshot ${resizedShot.width}x${resizedShot.height}`,
  );
  check(resizedShown.painted > 50, `resized coverage ${resizedShown.painted}px`);
  check(
    Math.abs(resizedShown.painted - resizedExpected.painted) < resizedExpected.painted / 100,
    `resized coverage ${resizedShown.painted}px vs ${resizedExpected.painted}px`,
  );
  check(
    resizedAgreement.ratio > 0.99,
    `resized agreement ${(resizedAgreement.ratio * 100).toFixed(2)}%`,
  );
  check(resizedShown.alpha_min === 255, `resized alpha reaches ${resizedShown.alpha_min}`);

  const loss = await page.evaluate(() => window.api.lose());
  check(loss.status === "lost", `context loss: ${loss.status}`);
  check(loss.event === true, "the canvas reported webglcontextlost");
  check(loss.context_lost === true, "the renderer reports the lost context");
  check(loss.draw === 5, `a lost context draws ${loss.draw}`);
  check(
    loss.recover.includes("create a new renderer"),
    `lost-context recovery: ${loss.recover}`,
  );

  const restored = await page.evaluate(() => window.api.restore(320, 160, 0.4, 160, 80));
  const restoredShot = decodePng(await stage.screenshot());
  const restoredAgreement = compare(shot.pixels, restoredShot.pixels);

  check(restored.status === "restored", `context restore: ${restored.status}`);
  check(restored.event === true, "the canvas reported webglcontextrestored");
  check(restored.context_lost === false, "the new generation reports no loss");
  check(restored.code === 0, `the restored draw returned ${restored.code}`);
  check(restored.items === 2, `restored frame items ${restored.items}`);
  check(
    restoredShot.width === 320 && restoredShot.height === 160,
    `restored screenshot ${restoredShot.width}x${restoredShot.height}`,
  );
  check(
    restoredAgreement.ratio > 0.99,
    `restored agreement ${(restoredAgreement.ratio * 100).toFixed(2)}%`,
  );

  console.log("browser WebGL2 canvas presentation");
  console.log(
    `adapter: ${opened.adapter} (${opened.backend}), format ${opened.surface_format}, ` +
      `alpha ${opened.canvas_alpha_mode}, max texture ${opened.max_texture_dimension}`,
  );
  console.log(
    `webgpu ${probe.webgpu_available}, webgl2 ${probe.webgl2_available}, ` +
      `navigator.gpu ${probe.navigator_gpu}, draw code ${opened.code}, ` +
      `readback refused: ${opened.readback !== "accepted"}`,
  );
  console.log(
    `visible 320x160: ${shown.painted}px ${shown.colours} colours, alpha ${shown.alpha_min}-` +
      `${shown.alpha_max}, centroid ${shown.centroid_x},${shown.centroid_y} ` +
      `(reference ${expected.painted}px ${expected.centroid_x},${expected.centroid_y})`,
  );
  console.log(
    `agreement: same ${(agreement.ratio * 100).toFixed(2)}% (worst delta ${agreement.worst}), ` +
      `flipped ${(flipped.ratio * 100).toFixed(2)}%`,
  );
  console.log(
    `resize 200x120: ${resizedShown.painted}px (reference ${resizedExpected.painted}px), ` +
      `agreement ${(resizedAgreement.ratio * 100).toFixed(2)}%, ` +
      `backing store ${resized.canvas_width}x${resized.canvas_height}`,
  );
  console.log(
    `context loss: lost ${loss.event}, draw ${loss.draw}, recover ${loss.recover}; ` +
      `restored ${restored.event}, agreement ${(restoredAgreement.ratio * 100).toFixed(2)}%`,
  );

  // A browser with neither browser GPU API must say so explicitly instead of
  // falling back to a degraded render, and the WebGPU entry point must keep
  // naming the missing navigator.gpu rather than reaching for WebGL.
  let disabled;
  try {
    disabled = await chromium.launch({
      ...launchOptions,
      args: ["--disable-webgl", "--disable-webgl2", "--disable-features=WebGPU"],
    });
  } catch (error) {
    console.log(`skipped: the WebGL-disabled Chromium did not start (${error.message})`);
  }
  if (disabled) {
    const bare = await disabled.newPage();
    await bare.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "gpu", {
        configurable: true,
        get: () => undefined,
      });
    });
    await bare.goto(`${origin}/index.html`, { waitUntil: "domcontentloaded" });
    await bare.waitForFunction(() => window.__probe !== undefined, null, {
      timeout: 120_000,
    });
    const unsupported = await bare.evaluate(() => window.api.unsupported());
    check(unsupported.webgl2_available === false, "WebGL-disabled page reports no WebGL2");
    check(
      unsupported.webgl2_constructor !== "accepted",
      "a page without WebGL2 built a WebGL2 renderer",
    );
    check(
      unsupported.webgl2_constructor.includes("WebGL2"),
      `WebGL2 rejection: ${unsupported.webgl2_constructor}`,
    );
    check(
      unsupported.webgpu_constructor.includes("navigator.gpu"),
      `WebGPU rejection: ${unsupported.webgpu_constructor}`,
    );
    console.log(
      `unsupported: webgl2 ${unsupported.webgl2_available}, ` +
        `webgl2 -> ${unsupported.webgl2_constructor.slice(0, 80)}, ` +
        `webgpu -> ${unsupported.webgpu_constructor.slice(0, 80)}`,
    );
    await disabled.close();
  }

  if (failures.length > 0) {
    for (const failure of failures) console.log(`failed: ${failure}`);
    process.exitCode = 1;
  } else {
    console.log("ok: WebGL2 canvas presentation, resize and recovery passed");
  }
} finally {
  await browser.close();
  server.close();
}
