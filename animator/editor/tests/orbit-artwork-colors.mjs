// Orbit artwork colour regression: the shipped illustration must look the same
// on the Rust WebGPU stage, the Rust WebGL2 fallback and a clean export.
//
//   npm run build:pages            # dist with both GPU packages
//   node tests/orbit-artwork-colors.mjs [capture-dir]
//
// Orbit is the studio's default project and its artwork is portable data: each
// attachment is an image whose asset id is its own attachment id, and the
// document's `textures` map names the part inside the `orbit` example pack. This
// check pins that down with matched foreground pixels instead of coverage or
// background:
//
// - the six illustration colours are counted across the whole canvas, so a
//   different stage background cannot hide or inflate a match;
// - their shares are compared with the approved reference in
//   `tests/fixtures/orbit-artwork.json`, read from an accepted capture of the
//   illustration, and a stage that paints white envelopes reports no
//   illustration colours at all;
// - the art-colour silhouette extent and coverage are compared with the
//   approved reference at the first moving pose, and the three poses of the Wave
//   clip must stay distinct, so a standing frame cannot pass for animation;
// - the example pack after a project switch and the clean preview export are
//   checked against the same reference.
//
// Every measurement is text computed from a canvas or PNG capture in Node; no
// image is attached to a report. Without the built bundle both GPU packages the
// run reports the gap and exits zero.

import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as createPreviewServer } from "vite";
import { decodePng } from "./png-metrics.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(editor, "dist");
const capture = process.argv[2] ? resolve(process.argv[2]) : undefined;
if (capture) await mkdir(capture, { recursive: true });
const reference = JSON.parse(
  await readFile(join(editor, "tests/fixtures/orbit-artwork.json"), "utf8"),
);

for (const required of ["index.html", "webgpu/manifest.json", "webgl2/manifest.json"]) {
  const built = await readFile(join(dist, required), "utf8").catch(() => null);
  if (!built) {
    console.log(`skip: no dist/${required}; run npm run build:pages with both packages`);
    process.exit(0);
  }
}

/** The illustration's six authored colours, as the portable pack paints them. */
const ART = reference.colours;
const NAMES = Object.keys(ART);
/** Per-channel slack for browser colour management and antialiasing. */
const TOLERANCE = 6;
/** Absolute share a backend may drift from the approved reference. */
const SHARE_TOLERANCE = 0.03;

/**
 * Matched foreground pixels: art colours and their bounding extent.
 *
 * Shares are normalised over the art-colour pixels themselves, so a dark ink
 * fill that is close to one stage's backdrop still counts. `white` is the share
 * of fully opaque pure-white pixels on the whole canvas, which is the signature
 * of the white envelope regression.
 */
function artwork(image) {
  const { width, height, pixels } = image;
  const counts = Object.fromEntries(NAMES.map((name) => [name, 0]));
  let painted = 0;
  let white = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      const [r, g, b, a] = [pixels[at], pixels[at + 1], pixels[at + 2], pixels[at + 3]];
      if (a >= 250 && r === 255 && g === 255 && b === 255) white += 1;
      let match = null;
      for (const name of NAMES) {
        const [R, G, B] = ART[name];
        if (
          Math.abs(r - R) <= TOLERANCE &&
          Math.abs(g - G) <= TOLERANCE &&
          Math.abs(b - B) <= TOLERANCE
        ) {
          match = name;
          break;
        }
      }
      if (!match) continue;
      counts[match] += 1;
      painted += 1;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  const total = width * height;
  return {
    width,
    height,
    painted,
    coverage: total ? painted / total : 0,
    white: total ? white / total : 0,
    shares: painted
      ? Object.fromEntries(NAMES.map((name) => [name, counts[name] / painted]))
      : Object.fromEntries(NAMES.map((name) => [name, 0])),
    bbox: painted
      ? [minX / width, minY / height, maxX / width, maxY / height]
      : null,
  };
}

/** One capture against the approved illustration. */
function compareArtwork(actual, label, options = {}) {
  const { pixelScale = true, silhouette = true } = options;
  assert.ok(
    reference.painted > 4000,
    `the approved reference has too little artwork (${reference.painted})`,
  );
  // A clean export fits the art into its own sheet, so only canvas-sized
  // captures are compared pixel for pixel; the shares below are scale free.
  if (pixelScale) {
    assert.ok(
      actual.painted > reference.painted * 0.5,
      `${label}: illustration is missing (${actual.painted} of ${reference.painted} art pixels)`,
    );
    assert.ok(
      actual.painted < reference.painted * 1.8,
      `${label}: unexpected extra art pixels (${actual.painted} of ${reference.painted})`,
    );
  }
  for (const name of NAMES) {
    const delta = Math.abs(actual.shares[name] - reference.shares[name]);
    assert.ok(
      delta <= SHARE_TOLERANCE,
      `${label}: ${name} share ${actual.shares[name].toFixed(3)} differs from the approved ` +
        `${reference.shares[name].toFixed(3)} by ${delta.toFixed(3)}`,
    );
  }
  assert.ok(
    actual.white < 0.05,
    `${label}: ${(actual.white * 100).toFixed(1)}% of the canvas is pure white envelopes`,
  );
  // The silhouette extent is measured in canvas-normalised units because the
  // stage canvas, the example canvas and the preview sheet differ in size.
  if (!silhouette) return;
  assert.ok(actual.bbox, `${label}: no artwork silhouette`);
  const [rx, ry, rw, rh] = reference.bbox;
  const [ax, ay, aw, ah] = actual.bbox;
  for (const [name, left, right, slack] of [
    ["left", rx, ax, 0.03],
    ["right", rw, aw, 0.03],
    ["top", ry, ay, 0.07],
    ["bottom", rh, ah, 0.07],
  ]) {
    assert.ok(
      Math.abs(right - left) <= slack,
      `${label}: silhouette ${name} ${right.toFixed(3)} differs from the approved ${left.toFixed(3)}`,
    );
  }
  assert.ok(
    Math.abs(actual.coverage - reference.coverage) <= 0.02,
    `${label}: silhouette coverage ${actual.coverage.toFixed(3)} differs from the approved ` +
      `${reference.coverage.toFixed(3)}`,
  );
}

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ron": "text/plain; charset=utf-8",
};
const nested = "/releases/v0.1.0/";
const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (!url.pathname.startsWith(nested)) {
    response.statusCode = 404;
    response.end();
    return;
  }
  const relative = decodeURIComponent(url.pathname.slice(nested.length)) || "index.html";
  const file = normalize(join(dist, relative));
  if (!file.startsWith(dist + sep)) {
    response.statusCode = 403;
    response.end();
    return;
  }
  const stream = createReadStream(file);
  stream.on("error", () => {
    response.statusCode = 404;
    response.end();
  });
  response.setHeader("Content-Type", TYPES[extname(file)] ?? "application/octet-stream");
  stream.pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const entry = `http://127.0.0.1:${server.address().port}${nested}`;

let browser;
const results = {};
try {
  browser = await chromium.launch({
    headless: false,
    executablePath: process.env.CHROMIUM_PATH,
    // A real compositor is required for readable GPU pixels.
    args: ["--enable-unsafe-webgpu"],
  });

  const settle = (page) =>
    page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
  const waitStage = (page, backend) =>
    page.waitForFunction(
      (expected) => {
        const status = document.querySelector("[data-renderer-status]");
        const host = document.querySelector('[data-renderer="webgpu"]');
        return (
          status?.dataset.rendererBackend === expected &&
          host?.getAttribute("data-draw-code") === "0" &&
          Number(host?.getAttribute("data-items")) > 0
        );
      },
      backend,
      { timeout: 90_000 },
    );
  const POSES = [0, 12, 36];
  const seekFrame = async (page, frame) => {
    const ruler = page.getByRole("slider", { name: "Frame", exact: true });
    const max = Number(await ruler.getAttribute("aria-valuemax"));
    assert.ok(max > 0, "the transport reports a clip length");
    const box = await ruler.boundingBox();
    assert(box && box.width > 0, "the frame ruler is visible");
    await page.mouse.click(box.x + (box.width * frame) / max, box.y + box.height / 2);
    await settle(page);
    assert.equal(
      Number(await ruler.getAttribute("aria-valuenow")),
      frame,
      `the ruler landed on frame ${frame}`,
    );
  };
  const snap = async (page, label, frame) => {
    const canvas = page.locator('[data-renderer="webgpu"] canvas');
    await settle(page);
    const png = await canvas.screenshot();
    const image = decodePng(png);
    if (capture) {
      const suffix = frame === undefined ? "" : `-f${frame}`;
      await writeFile(join(capture, `${label}${suffix}.png`), png);
    }
    const missing = await page.evaluate(
      () => document.querySelector('[data-renderer="webgpu"]')?.getAttribute("data-missing-textures") ?? "0",
    );
    return { ...artwork(image), missing: Number(missing) };
  };
  const openExamples = async (page, name) => {
    await page.getByRole("button", { name: "Examples", exact: true }).click();
    const menu = page.getByRole("menu", { name: "Examples" });
    await menu.waitFor();
    const items = menu.getByRole("menuitem");
    for (let index = 0; index < (await items.count()); index += 1) {
      if ((await items.nth(index).innerText()).startsWith(name)) {
        await items.nth(index).click();
        await page.waitForFunction(
          (expected) =>
            document
              .querySelector(".documentName")
              ?.textContent?.trim()
              .startsWith(expected),
          name,
          { timeout: 30_000 },
        );
        return;
      }
    }
    assert.fail(`example ${name} is listed in the menu`);
  };

  // The shipped demo on the staged renderer.
  const webgpu = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  webgpu.on("pageerror", (error) => errors.push(String(error)));
  await webgpu.goto(`${entry}?renderer=webgpu`);
  await waitStage(webgpu, "webgpu");
  await webgpu.waitForTimeout(1500);
  results.demo = [];
  for (const frame of POSES) {
    await seekFrame(webgpu, frame);
    results.demo.push(await snap(webgpu, "webgpu-demo", frame));
  }
  // A different project must actually replace the stage art before Orbit is
  // reopened, otherwise a stale texture cache could pass by standing still.
  await openExamples(webgpu, "Fabric");
  await waitStage(webgpu, "webgpu");
  await webgpu.waitForTimeout(1200);
  results.fabric = await snap(webgpu, "webgpu-fabric");
  assert.notEqual(
    results.fabric.painted,
    results.demo[0].painted,
    "opening Fabric replaced the Orbit artwork",
  );
  await openExamples(webgpu, "Orbit");
  await waitStage(webgpu, "webgpu");
  await webgpu.waitForTimeout(1500);
  await seekFrame(webgpu, 0);
  results.example = await snap(webgpu, "webgpu-example");
  await webgpu.close();

  // The same document through the WebGL2 fallback package.
  const webgl2 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  webgl2.on("pageerror", (error) => errors.push(String(error)));
  await webgl2.addInitScript(() => {
    delete Navigator.prototype.gpu;
    delete window.navigator.gpu;
  });
  await webgl2.goto(`${entry}?renderer=webgpu`);
  await waitStage(webgl2, "webgl2");
  await webgl2.waitForTimeout(1500);
  results.webgl2 = [];
  for (const frame of POSES) {
    await seekFrame(webgl2, frame);
    results.webgl2.push(await snap(webgl2, "webgl2-demo", frame));
  }
  await webgl2.close();

  // Clean export through the shared Rust preview path, with the demo's own
  // portable artwork bound by the example pack.
  const dev = await createPreviewServer({
    root: editor,
    configFile: join(editor, "vite.config.ts"),
    server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
    logLevel: "error",
  });
  await dev.listen();
  const devEntry = `http://127.0.0.1:${dev.httpServer.address().port}`;
  const clean = await browser.newPage();
  clean.on("pageerror", (error) => errors.push(String(error)));
  await clean.goto(devEntry);
  const exported = await clean.evaluate(async () =>
    (await import("/tests/orbit-colors.browser.ts")).cleanOrbit(),
  );
  await clean.close();
  await dev.close();
  assert.equal(exported.ids.length, 11, "the demo binds all eleven illustrated parts");
  const exportedPng = Buffer.from(exported.png, "base64");
  assert.equal(exportedPng.readUInt32BE(0), 0x89504e47, "clean export is a PNG");
  if (capture) await writeFile(join(capture, "clean-export.png"), exportedPng);
  results.export = artwork(decodePng(exportedPng));

  assert.deepEqual(errors, [], "no uncaught page errors");

  const summary = (name, value) =>
    `${name}: ${value.painted} art px, ${NAMES.map((key) => `${key} ${(value.shares[key] * 100).toFixed(1)}%`).join(", ")}, ` +
    `white ${(value.white * 100).toFixed(2)}%, bbox ${value.bbox.map((v) => v.toFixed(3)).join(",")}`;
  for (const [name, value] of Object.entries(results)) {
    for (const [index, item] of (Array.isArray(value) ? value : [value]).entries()) {
      console.log(
        summary(Array.isArray(value) ? `${name}@frame${POSES[index]}` : name, item),
      );
    }
  }

  // The three poses of the Wave clip are distinct frames, so a standing stage
  // cannot pass for animation.
  assert.equal(
    new Set(
      results.demo.map(
        (value) => `${value.bbox.map((edge) => edge.toFixed(3)).join(",")}|${value.painted}`,
      ),
    ).size,
    POSES.length,
    "the captured frames are distinct moving poses",
  );

  // Every capture, against the approved illustration.
  POSES.forEach((frame, index) => {
    compareArtwork(results.demo[index], `WebGPU demo frame ${frame}`, {
      silhouette: frame === POSES[0],
    });
    compareArtwork(results.webgl2[index], `WebGL2 demo frame ${frame}`, {
      silhouette: frame === POSES[0],
    });
  });
  // The example pack frames its own camera, so only its colours are compared
  // with the demo reference; the demo itself carries the silhouette check.
  compareArtwork(results.example, "WebGPU example after a project switch", {
    silhouette: false,
  });
  compareArtwork(results.export, "clean export", {
    pixelScale: false,
    silhouette: false,
  });
  // The fallback package is the same document on the same artwork: its colours,
  // extent and pixel count have to match the staged renderer exactly.
  results.webgl2.forEach((value, index) => {
    assert.deepEqual(
      value.bbox,
      results.demo[index].bbox,
      `WebGL2 frame ${POSES[index]}: the silhouette matches WebGPU`,
    );
    assert.equal(
      value.painted,
      results.demo[index].painted,
      `WebGL2 frame ${POSES[index]}: the art pixel count matches WebGPU`,
    );
  });
  assert.ok(
    results.demo.every((value) => value.missing === 0),
    "the demo must not fall back to the white texel",
  );
  assert.equal(results.example.missing, 0, "the example must not fall back to the white texel");
  assert.ok(
    results.webgl2.every((value) => value.missing === 0),
    "the WebGL2 demo must not use the white texel",
  );
  console.log(`  artwork: colours, silhouette and white texel agree on both backends, ${reference.painted} approved art pixels`);
} finally {
  await browser?.close();
  server.close();
}
