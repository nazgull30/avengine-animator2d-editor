// Browser pixels for the two-color dark tint, on WebGPU or the WebGL2 fallback.
//
//   NODE_PATH=<playwright node_modules> AVENGINE_TINT_BACKEND=webgpu \
//     node animator/crates/wasm-render/tests/dark_tint_pixels.mjs
//   NODE_PATH=<playwright node_modules> AVENGINE_TINT_BACKEND=webgl2 \
//     AVENGINE_WASM_RENDER_PKG=<built WebGL2 package> \
//     node animator/crates/wasm-render/tests/dark_tint_pixels.mjs
//
// The page loads a synthetic schema v7 fixture with one textured mesh and two
// image quads, uploads three one-texel assets from code, and probes the exact
// pixel of each slot. It renders the fixture three times: with the blue dark
// end, with a dark end equal to the light end, and with no dark end at all.
// The last two must be byte-identical, which is the legacy-pixel guarantee for
// a disabled tint.
//
// Every value printed or asserted is a text metric from those pixels; no image
// is written or read by a person. When the package, Playwright, Chromium or the
// selected backend is unavailable the script prints one `skipped:` line and
// exits 0. It exits 1 only for a failed assertion on a run that produced pixels.

import { createReadStream, existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CRATE = resolve(HERE, "..");
const ROOT = resolve(CRATE, "../../..");
const BACKEND = process.env.AVENGINE_TINT_BACKEND ?? "webgpu";
const DEFAULT_PKG =
  BACKEND === "webgl2" ? join(ROOT, "runs/wasm-render-webgl") : join(CRATE, "pkg");
const PKG = resolve(process.env.AVENGINE_WASM_RENDER_PKG ?? DEFAULT_PKG);
const FIXTURE = join(HERE, "fixtures/dark_tint_probe_v7.ron");

const BUILD_HINT =
  BACKEND === "webgl2"
    ? `CARGO_TARGET_DIR="$PWD/runs/animator/target" AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" animator/crates/wasm-render/build-webgl.sh "$PWD/runs/wasm-render-webgl"`
    : `CARGO_TARGET_DIR="$PWD/runs/animator/target" AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" animator/crates/wasm-render/build.sh "$PWD/animator/crates/wasm-render/pkg"`;

if (!existsSync(join(PKG, "avengine_animator_wasm_render.js"))) {
  console.log(`skipped: the ${BACKEND} package is not built at ${PKG}`);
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

const source = await readFile(FIXTURE, "utf8");
const DARK_LINE = "            dark_tint: Some((r: 0.0, g: 0.0, b: 1.0, a: 1.0)),";
const variants = {
  dark: source,
  equal: source.replaceAll(
    DARK_LINE,
    "            dark_tint: Some((r: 1.0, g: 1.0, b: 1.0, a: 1.0)),",
  ),
  plain: source.replaceAll(`${DARK_LINE}\n`, ""),
};
if (variants.equal === source || variants.plain === source) {
  console.log("failed: the fixture lost its dark_tint line");
  process.exit(1);
}

const harness = `
import init, { BrowserRenderer, webgl2_available, webgpu_available } from "/pkg/avengine_animator_wasm_render.js";

const BACKEND = ${JSON.stringify(BACKEND)};
const WIDTH = 320;
const HEIGHT = 160;
const CLEAR = [10, 13, 18, 255];
const VARIANTS = ${JSON.stringify(variants)};
const PLAN = JSON.stringify({ skin: "default", pose: null, clip: null });
const TEXELS = {
  ink: [64, 64, 64, 255],
  paper: [255, 255, 255, 255],
  rose: [255, 0, 0, 128],
};
const PROBES = { mesh: [80, 80], light: [160, 80], shade: [240, 80] };

async function hashOf(pixels) {
  const digest = await crypto.subtle.digest("SHA-256", pixels);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function probe(pixels, [x, y]) {
  const at = (y * WIDTH + x) * 4;
  return [pixels[at], pixels[at + 1], pixels[at + 2], pixels[at + 3]];
}

function shift(a, b) {
  return a.reduce((total, value, index) => total + Math.abs(value - b[index]), 0);
}

async function report() {
  await init();
  const available = BACKEND === "webgl2" ? webgl2_available() : webgpu_available();
  if (!available) {
    return { status: "unavailable", reason: BACKEND + " is unavailable" };
  }
  const renderer =
    BACKEND === "webgl2"
      ? await BrowserRenderer.create_webgl2(WIDTH, HEIGHT)
      : await BrowserRenderer.create(WIDTH, HEIGHT);
  const runs = {};
  for (const [name, document] of Object.entries(VARIANTS)) {
    renderer.load_ron(document);
    for (const [asset, texel] of Object.entries(TEXELS)) {
      renderer.upload_texture(asset, 1, 1, new Uint8Array(texel));
    }
    renderer.clear_frames();
    renderer.set_plan(PLAN);
    renderer.set_presentation(1, 0, 0, HEIGHT, false, false);
    const receipt = renderer.encode_plan_frame(0, 1, 0, 0);
    const code = renderer.draw();
    const pixels = await renderer.read_pixels();
    const probes = Object.fromEntries(
      Object.entries(PROBES).map(([label, point]) => [label, probe(pixels, point)]),
    );
    runs[name] = {
      code,
      items: receipt.items,
      quads: receipt.quads,
      meshes: receipt.meshes,
      probes,
      hash: await hashOf(pixels),
    };
  }
  window.__result = {
    status: "ok",
    backend: renderer.adapter_backend,
    adapter: renderer.adapter_name,
    clear: CLEAR,
    runs,
  };
}

report().catch((error) => {
  window.__result = { status: "failed", reason: String(error) };
});
`;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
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
  if (pathname === "/harness.js") {
    response.writeHead(200, { "content-type": MIME[".js"] });
    response.end(harness);
    return;
  }
  if (pathname.startsWith("/pkg/")) {
    serveFile(response, join(PKG, pathname.slice("/pkg/".length))).catch(() => {
      response.writeHead(500);
      response.end();
    });
    return;
  }
  response.writeHead(200, { "content-type": MIME[".html"] });
  response.end('<!doctype html><meta charset="utf-8"><script type="module" src="/harness.js"></script>\n');
});

await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

const failures = [];
function shift(a, b) {
  return a.reduce((total, value, index) => total + Math.abs(value - b[index]), 0);
}
function check(condition, message) {
  if (!condition) failures.push(message);
}

const launchOptions = { headless: true };
if (BACKEND === "webgpu") {
  launchOptions.args = ["--enable-unsafe-webgpu", "--enable-features=Vulkan"];
} else {
  launchOptions.args = ["--disable-features=WebGPU"];
}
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
  if (BACKEND === "webgl2") {
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "gpu", {
        configurable: true,
        get: () => undefined,
      });
    });
  }
  await page.goto(`${origin}/index.html`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__result !== undefined, null, {
    timeout: 180_000,
  });
  const result = await page.evaluate(() => window.__result);
  if (result.status === "unavailable") {
    console.log(`skipped: ${result.reason}`);
  } else if (result.status !== "ok") {
    console.log(`failed: the harness reported ${result.status}: ${result.reason}`);
    process.exitCode = 1;
  } else {
    check(
      result.backend === (BACKEND === "webgl2" ? "Gl" : result.backend),
      `host backend ${result.backend}`,
    );
    const { dark, equal, plain } = result.runs;
    for (const [name, run] of Object.entries(result.runs)) {
      check(run.code === 0, `${name}: presented (code ${run.code})`);
      check(run.items === 3, `${name}: items ${run.items}`);
      check(run.meshes === 1, `${name}: meshes ${run.meshes}`);
      check(run.quads === 2, `${name}: quads ${run.quads}`);
    }

    // Fixture probes: the dark end at a mid-gray mesh, the light end at a white
    // image and the projected alpha at a translucent red image.
    const expected = {
      dark: { mesh: [16, 16, 64, 255], light: [255, 255, 255, 255], shade: [32, 6, 9, 255] },
      plain: { mesh: [64, 64, 64, 255], light: [255, 255, 255, 255], shade: [133, 6, 9, 255] },
      equal: { mesh: [64, 64, 64, 255], light: [255, 255, 255, 255], shade: [133, 6, 9, 255] },
    };
    for (const [name, wanted] of Object.entries(expected)) {
      for (const [label, value] of Object.entries(wanted)) {
        const captured = result.runs[name].probes[label];
        check(
          shift(captured, value) <= 6,
          `${name}/${label}: captured ${captured} expected ${value}`,
        );
      }
    }

    check(plain.hash === equal.hash, "an equal dark end renders the legacy frame exactly");
    check(dark.hash !== plain.hash, "the dark end changes the pixels");
    const meshShift = shift(dark.probes.mesh, plain.probes.mesh);
    const shadeShift = shift(dark.probes.shade, plain.probes.shade);
    check(meshShift > 20, `mesh dark shift ${meshShift}`);
    check(shadeShift > 20, `shade dark shift ${shadeShift}`);

    console.log(`browser ${BACKEND} dark tint pixels`);
    console.log(`adapter: ${result.adapter} (${result.backend})`);
    console.log(
      Object.entries(result.runs)
        .map(
          ([name, run]) =>
            `${name} mesh ${run.probes.mesh} light ${run.probes.light} shade ${run.probes.shade}`,
        )
        .join("; "),
    );
    console.log(
      `legacy equality: plain and equal hashes ${plain.hash === equal.hash}; ` +
        `dark changes mesh ${meshShift} and shade ${shadeShift} levels`,
    );
  }

  if (failures.length > 0) {
    for (const failure of failures) console.log(`failed: ${failure}`);
    process.exitCode = 1;
  } else if (result.status === "ok") {
    console.log(`ok: browser ${BACKEND} two-color dark tint pixels passed`);
  }
} finally {
  await browser.close();
  server.close();
}
