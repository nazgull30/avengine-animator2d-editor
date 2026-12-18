// Browser pixel readback for the opt-in WebGPU package.
//
// Prints text metrics only; no image is written or read. The harness renders
// the same two fabric clips into one 320x160 target as the native render host,
// so the assertions here are the same invariants: four batches, coverage in both
// halves, both cloth palette families, a clear host border, different halves and
// a byte-identical repeat render.
//
// When the package, Playwright, Chromium or WebGPU itself is unavailable the
// script prints one explicit `skipped:` line and exits 0. It exits 1 only for a
// failed assertion on a run that really produced pixels.
//
//   node animator/crates/wasm-render/tests/browser_readback.mjs
//   NODE_PATH=<playwright node_modules> CHROMIUM_PATH=<chromium> \
//   AVENGINE_WASM_RENDER_PKG=<built package> node .../browser_readback.mjs

import { createReadStream } from "node:fs";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CRATE = resolve(HERE, "..");
const ROOT = resolve(CRATE, "../../..");
const WEB = join(CRATE, "web");
const PROJECT = join(ROOT, "examples/fabric");
const PKG = resolve(process.env.AVENGINE_WASM_RENDER_PKG ?? join(CRATE, "pkg"));

const BUILD_HINT =
  `CARGO_TARGET_DIR="$PWD/runs/animator/target" AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" ` +
  `animator/crates/wasm-render/build.sh "$PWD/animator/crates/wasm-render/pkg"`;

if (!existsSync(join(PKG, "avengine_animator_wasm_render.js"))) {
  console.log(`skipped: the WebGPU package is not built at ${PKG}`);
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

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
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
  let path;
  if (pathname.startsWith("/pkg/")) {
    path = join(PKG, pathname.slice("/pkg/".length));
  } else if (pathname.startsWith("/project/")) {
    path = join(PROJECT, pathname.slice("/project/".length));
  } else {
    path = join(WEB, pathname === "/" ? "index.html" : pathname.slice(1));
  }
  serveFile(response, path).catch(() => {
    response.writeHead(500);
    response.end();
  });
});

const failures = [];
function check(condition, message) {
  if (!condition) failures.push(message);
}

await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

const launchOptions = {
  headless: true,
  args: ["--enable-unsafe-webgpu", "--enable-features=Vulkan"],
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
  let pkgRequests = 0;
  page.on("request", (request) => {
    if (request.url().includes("/pkg/")) pkgRequests += 1;
  });
  page.on("console", (message) => {
    if (message.type() === "error") console.log(`page console: ${message.text()}`);
  });

  await page.goto(`${origin}/index.html`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__renderResult !== undefined, null, {
    timeout: 120_000,
  });
  const result = await page.evaluate(() => window.__renderResult);

  if (result.status === "unavailable") {
    console.log(`skipped: the browser has no usable WebGPU adapter (${result.reason})`);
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

  check(pkgRequests >= 1, "the available path fetched the WebGPU package");
  check(result.prepared_frames === 2, `two prepared frames, got ${result.prepared_frames}`);
  check(result.batches === 4, `four batches in one pass, got ${result.batches}`);
  check(result.uploads === 1, `one asset upload, got ${result.uploads}`);
  check(result.resident === 1, `one resident texture, got ${result.resident}`);
  check(result.pixel_bytes === 320 * 160 * 4, `readback size ${result.pixel_bytes}`);
  check(result.repeat_identical === true, "a repeat render is byte identical");
  check(result.metrics.corners_clear === true, "the host clear colour survives at the corners");
  check(result.metrics.differing > 0, "the two clip halves differ");
  for (const [index, half] of ["left", "right"].entries()) {
    check(result.metrics.coverage[index] > 1000, `${half} half coverage ${result.metrics.coverage[index]}`);
    check(result.metrics.bright[index] > 0, `${half} half has bright cloth pixels`);
    check(result.metrics.dark[index] > 0, `${half} half has dark cloth pixels`);
  }
  check(result.receipts.length === 2, "two frame receipts");
  for (const receipt of result.receipts) {
    check(receipt.items === 2, `${receipt.clip}: two draw-list items`);
    check(receipt.quads === 1, `${receipt.clip}: one quad item`);
    check(receipt.meshes === 1, `${receipt.clip}: one mesh item`);
    check(receipt.planned_draws === 2, `${receipt.clip}: two planned draws`);
    check(receipt.mesh_vertices > 0 && receipt.mesh_indices > 0, `${receipt.clip}: mesh geometry`);
  }

  const fallback = await browser.newPage();
  await fallback.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "gpu", {
      configurable: true,
      get: () => undefined,
    });
  });
  let fallbackPkgRequests = 0;
  fallback.on("request", (request) => {
    if (request.url().includes("/pkg/")) fallbackPkgRequests += 1;
  });
  await fallback.goto(`${origin}/index.html`, { waitUntil: "domcontentloaded" });
  await fallback.waitForFunction(() => window.__renderResult !== undefined, null, {
    timeout: 30_000,
  });
  const fallbackResult = await fallback.evaluate(() => window.__renderResult);
  check(fallbackResult.status === "unavailable", "a browser without WebGPU reports unavailable");
  check(fallbackPkgRequests === 0, "the fallback path fetches no GPU module");

  console.log("browser WebGPU renderer receipt");
  console.log(`adapter: ${result.adapter} (${result.backend}, driver ${result.driver || "none"})`);
  console.log(`target: ${result.target.join("x")}  max texture: ${result.max_texture_dimension}`);
  console.log(
    `prepared ${result.prepared_frames} frames, ${result.batches} batches, ` +
      `${result.uploads} upload, ${result.resident} resident`,
  );
  console.log(
    `receipts: ${result.receipts
      .map((receipt) => `${receipt.clip} items=${receipt.items} quads=${receipt.quads} ` +
        `meshes=${receipt.meshes} vertices=${receipt.mesh_vertices} ` +
        `indices=${receipt.mesh_indices} draws=${receipt.planned_draws}`)
      .join("; ")}`,
  );
  console.log(
    `coverage: ${result.metrics.coverage.join(" / ")} of ${320 * 160} pixels, ` +
      `bright ${result.metrics.bright.join(" / ")}, dark ${result.metrics.dark.join(" / ")}, ` +
      `differing ${result.metrics.differing}`,
  );
  console.log(
    `timings ms: create ${result.timings_ms.create}, encode two frames ` +
      `${result.timings_ms.encode_two_frames}, draw ${result.timings_ms.draw}, ` +
      `readback ${result.timings_ms.readback}`,
  );
  console.log(`pixel checksum: ${result.metrics.checksum}, repeat identical: ${result.repeat_identical}`);
  console.log(`fallback: ${fallbackResult.status} (${fallbackResult.reason}) with ${fallbackPkgRequests} package requests`);

  if (failures.length > 0) {
    for (const failure of failures) console.log(`failed: ${failure}`);
    process.exitCode = 1;
  } else {
    console.log("ok: browser WebGPU pixel readback passed");
  }
} finally {
  await browser.close();
  server.close();
}
