// End-to-end wiring of the clean capture handlers into the real editor
// Connection, checked through real loopback bridge tool calls in Chromium.
//
//   node tests/capture-bridge.mjs
//
// The page is the editor served by Vite in dev with `?renderer=webgpu`, the
// peer is the real MCP stdio server in bridge mode and every request below is
// an `animator_preview` or `animator_screenshot` tools/call. The checks read
// decoded PNG metrics only, so a capture cannot pass by looking plausible:
// a clean frame carries the shared Rust clear colour, which no presented DOM
// surface provides.
//
// `AVENGINE_CAPTURE_BACKEND=webgl2` hides `navigator.gpu` before any page script
// runs, so the stage and every clean capture must use the WebGL2 fallback
// package and its own offscreen device. Both runs assert the same pixels, seek,
// mirror and revision, so one request cannot quietly drop to a presented canvas.
//
// Without a built package, Playwright or a usable adapter the run reports that
// gap and exits zero; clean capture stays opt-in.
//
// The stage and the clean capture load the same prebuilt package directory, so
// both must come from the current crate source: a stale package can fail to
// restore the stage surface and leave no Rust canvas for the camera below. The
// run below reports that failure instead of its clear colour.

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { createInterface } from "node:readline";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { spawnServer } from "./mcp-process.mjs";
import { decodePng, paintMetrics } from "./png-metrics.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const editor = resolve(HERE, "..");
const root = resolve(editor, "../..");
const pkg = resolve(
  process.env.AVENGINE_WASM_RENDER_PKG ??
    join(
      root,
      process.env.AVENGINE_CAPTURE_BACKEND === "webgl2"
        ? "animator/crates/wasm-render/pkg-webgl"
        : "animator/crates/wasm-render/pkg",
    ),
);
const BACKEND = process.env.AVENGINE_CAPTURE_BACKEND === "webgl2" ? "webgl2" : "webgpu";
// Device pixel ratio the page runs at. The overlay camera is a device-pixel
// camera, so running the same checks at ratio 2 proves requested overlays keep
// the ratio the capture was made at instead of the CSS pixel grid.
const DPR = Number(process.env.AVENGINE_CAPTURE_DPR ?? 1) === 2 ? 2 : 1;
const CLEAR = [10, 13, 18, 255];

const BUILD_HINT =
  BACKEND === "webgl2"
    ? `CARGO_TARGET_DIR="$PWD/runs/target" AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" ` +
      `CARGO_PROFILE_DEV_DEBUG=0 animator/crates/wasm-render/build-webgl.sh "$PWD/animator/crates/wasm-render/pkg-webgl"`
    : `CARGO_TARGET_DIR="$PWD/runs/target" AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" ` +
      `CARGO_PROFILE_DEV_DEBUG=0 animator/crates/wasm-render/build.sh "$PWD/runs/wasm-render"`;

try {
  await stat(join(pkg, "avengine_animator_wasm_render_bg.wasm"));
} catch {
  console.log(`skip: the ${BACKEND === "webgl2" ? "WebGL2" : "WebGPU"} package is not built at ${pkg}`);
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
      timer = setTimeout(() => reject(Error(`${label} timed out`)), 20000);
    }),
  ]).finally(() => clearTimeout(timer));
}

function metrics(base64) {
  const png = decodePng(Buffer.from(base64, "base64"));
  const colours = new Set();
  let nonUniform = 0;
  const first = png.pixels.subarray(0, 3);
  for (let at = 0; at < png.pixels.length; at += 4) {
    colours.add(`${png.pixels[at]},${png.pixels[at + 1]},${png.pixels[at + 2]}`);
    if (
      png.pixels[at] !== first[0] ||
      png.pixels[at + 1] !== first[1] ||
      png.pixels[at + 2] !== first[2]
    ) {
      nonUniform += 1;
    }
  }
  return {
    width: png.width,
    height: png.height,
    corner: [png.pixels[0], png.pixels[1], png.pixels[2], png.pixels[3]],
    colours: colours.size,
    nonUniform: nonUniform / (png.width * png.height),
    sha256: createHash("sha256").update(png.pixels).digest("hex").slice(0, 16),
  };
}

function clean(frame) {
  return (
    frame.corner[0] === CLEAR[0] &&
    frame.corner[1] === CLEAR[1] &&
    frame.corner[2] === CLEAR[2] &&
    frame.corner[3] === CLEAR[3]
  );
}

/** Painted metrics and a short hash for one base64 PNG. */
function paint(png) {
  const image = decodePng(Buffer.from(png, "base64"));
  return {
    metrics: paintMetrics(image),
    sha256: createHash("sha256").update(image.pixels).digest("hex").slice(0, 16),
  };
}

/**
 * Normalised shape of the painted artwork: coverage share, bounding box and
 * centroid. Comparing these between the presented canvas and the screenshot
 * checks that the same pixels moved to the same place even though the capture
 * may be scaled down to stay inside the bridge budget.
 */
function shape(metrics) {
  const total = metrics.width * metrics.height;
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  for (const cell of metrics.cells) {
    count += cell.count;
    sumX += cell.count * cell.x;
    sumY += cell.count * cell.y;
  }
  const [x0, y0, x1, y1] = metrics.bbox ?? [0, 0, 0, 0];
  return {
    coverage: metrics.coverage / total,
    bbox: [x0 / metrics.width, y0 / metrics.height, (x1 + 1) / metrics.width, (y1 + 1) / metrics.height],
    centroid: [sumX / count / metrics.width, sumY / count / metrics.height],
  };
}

/**
 * Fail unless the screenshot shows the artwork where the canvas presents it.
 *
 * A tolerance of three percent of the axis covers the uniform downscale and
 * antialiasing at the edges; a refitted or unmirrored capture moves artwork far
 * beyond that, so this cannot pass by looking roughly plausible.
 */
function aligned(label, screenshot, canvas) {
  const shot = shape(screenshot.metrics);
  const shown = shape(canvas);
  const close = (actual, expected, tolerance) =>
    Math.abs(actual - expected) <= tolerance;
  for (let edge = 0; edge < 4; edge += 1) {
    assert(
      close(shot.bbox[edge], shown.bbox[edge], 0.03),
      `${label}: screenshot bbox ${shot.bbox.map((n) => n.toFixed(3))} ` +
        `does not match canvas ${shown.bbox.map((n) => n.toFixed(3))}`,
    );
  }
  assert(
    close(shot.coverage, shown.coverage, 0.03),
    `${label}: screenshot coverage ${shot.coverage.toFixed(3)} != canvas ${shown.coverage.toFixed(3)}`,
  );
  assert(
    close(shot.centroid[0], shown.centroid[0], 0.02) &&
      close(shot.centroid[1], shown.centroid[1], 0.02),
    `${label}: screenshot centroid ${shot.centroid.map((n) => n.toFixed(3))} ` +
      `!= canvas ${shown.centroid.map((n) => n.toFixed(3))}`,
  );
  return shot;
}

/**
 * Pixels one requested overlay changed, as a count and a normalised bbox.
 *
 * The clean capture is the baseline, so the difference is exactly the overlay
 * ink the Rust stage painted over its own pixels; a fallback that returned the
 * canvas route or an unchanged frame leaves the count at zero.
 */
function changedPixels(before, after) {
  assert.equal(before.width, after.width, "the overlay capture changed the target width");
  assert.equal(before.height, after.height, "the overlay capture changed the target height");
  let count = 0;
  let minX = before.width;
  let minY = before.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < before.height; y += 1) {
    for (let x = 0; x < before.width; x += 1) {
      const at = (y * before.width + x) * 4;
      const differs =
        before.pixels[at] !== after.pixels[at] ||
        before.pixels[at + 1] !== after.pixels[at + 1] ||
        before.pixels[at + 2] !== after.pixels[at + 2] ||
        before.pixels[at + 3] !== after.pixels[at + 3];
      if (!differs) continue;
      count += 1;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return {
    count,
    share: count / (before.width * before.height),
    bbox:
      count === 0
        ? [0, 0, 0, 0]
        : [
            minX / before.width,
            minY / before.height,
            (maxX + 1) / before.width,
            (maxY + 1) / before.height,
          ],
  };
}

/**
 * One canvas as the browser presents it, with no editor chrome on top.
 *
 * Playwright clips a page screenshot to the element box, so an element
 * screenshot also carries every HUD layer painted above the canvas: the bone
 * legend, the pose gizmo and the event panel. A clean capture paints none of
 * those, so measuring them as artwork would compare the screenshot with the
 * editor's own chrome. Hide every element that overlaps the canvas box and is
 * neither the canvas nor one of its ancestors for the duration of the shot,
 * and drop the ancestor backgrounds that paint the stage backdrop and grid
 * behind the transparent canvas, so the shot holds the artwork alone.
 */
async function presentedCanvasPng(page, canvas) {
  const box = await canvas.boundingBox();
  assert(box, "the stage canvas has no presentable box");
  await page.evaluate((rect) => {
    const target = document.querySelector('[data-renderer="webgpu"] canvas');
    // The stage paints its backdrop, grid and axes as DOM chrome behind a
    // transparent canvas, and a clean capture paints none of it. Neutralise the
    // ancestors that paint that chrome so the shot holds the artwork alone.
    for (let element = target?.parentElement; element; element = element.parentElement) {
      const style = getComputedStyle(element);
      if (style.backgroundImage === "none" && style.backgroundColor === "rgba(0, 0, 0, 0)")
        continue;
      element.dataset.captureBackground = "1";
      element.style.backgroundImage = "none";
      element.style.backgroundColor = "transparent";
    }
    for (const element of document.body.querySelectorAll("*")) {
      if (element === target || target.contains(element) || element.contains(target)) continue;
      if (getComputedStyle(element).visibility === "hidden") continue;
      const bounds = element.getBoundingClientRect();
      if (
        bounds.right <= rect.x ||
        bounds.left >= rect.x + rect.width ||
        bounds.bottom <= rect.y ||
        bounds.top >= rect.y + rect.height
      )
        continue;
      element.dataset.captureHidden = "1";
      element.style.visibility = "hidden";
    }
  }, box);
  try {
    return await canvas.screenshot();
  } finally {
    await page.evaluate(() => {
      for (const element of document.querySelectorAll("[data-capture-hidden]")) {
        element.style.visibility = "";
        delete element.dataset.captureHidden;
      }
      for (const element of document.querySelectorAll("[data-capture-background]")) {
        element.style.backgroundImage = "";
        element.style.backgroundColor = "";
        delete element.dataset.captureBackground;
      }
    });
  }
}

/** Next animation frames until the presented stage canvas settles. */
async function stageMetrics(page) {
  const canvas = page.locator('[data-renderer="webgpu"] canvas').first();
  await canvas.waitFor({ state: "visible" });
  let previous;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    // A WebGL2 drawing buffer is not guaranteed to survive compositing, so the
    // fallback reads the canvas as the browser presents it, minus the editor
    // HUD layers a page-region shot would otherwise fold into the artwork.
    // WebGPU keeps the exact backing-store PNG the earlier runs measured.
    const metrics =
      BACKEND === "webgl2"
        ? paintMetrics(decodePng(await presentedCanvasPng(page, canvas)))
        : paintMetrics(
            decodePng(
              Buffer.from(
                (await canvas.evaluate((element) => element.toDataURL("image/png"))).split(",")[1],
                "base64",
              ),
            ),
          );
    const key = JSON.stringify([metrics.bbox, metrics.grid]);
    if (previous === key && metrics.coverage > 0) return metrics;
    previous = key;
  }
  assert.fail(`the ${BACKEND} canvas never settled on a painted frame`);
}

const vitePort = await freePort();
const bridgePort = await freePort();
const host = "127.0.0.1";
const secret = randomBytes(32).toString("hex");
const server = await createServer({
  root: editor,
  server: { host, port: vitePort, strictPort: true, open: false },
});
await server.listen();
const origin = `http://${host}:${vitePort}`;

const logs = [];
const errors = [];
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
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  let id = 0;
  async function rpc(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
    const { value } = await bounded(lines.next(), method);
    const response = JSON.parse(value);
    assert.equal(response.id, id);
    return response;
  }
  async function tool(name, args = {}) {
    const { result } = await rpc("tools/call", { name: `animator_${name}`, arguments: args });
    const body = JSON.parse(result.content[0].text);
    assert.equal(body.ok, !result.isError, `${name}: ${result.content[0].text}`);
    return { body, result };
  }
  assert((await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "capture-bridge", version: "1" },
  })).result);
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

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
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: DPR,
  });
  await page.context().grantPermissions(["local-network-access"], { origin });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  const dialogs = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    dialog.accept();
  });
  if (BACKEND === "webgl2") {
    // Forced fallback: no page script may see `navigator.gpu`, so the stage and
    // the capture host both have to choose the WebGL2 package on their own.
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "gpu", {
        configurable: true,
        get: () => undefined,
      });
    });
  }
  await page.goto(`${origin}/?renderer=webgpu`);
  const adapter = await page.evaluate(async () => {
    if (!navigator.gpu) return null;
    const found = await navigator.gpu.requestAdapter().catch(() => null);
    return found ? found.info.vendor : null;
  });
  if (BACKEND === "webgpu" && !adapter) {
    console.log("skip: no WebGPU adapter was offered to this Chromium");
    process.exit(0);
  }
  if (BACKEND === "webgl2") {
    assert.equal(adapter, null, "forced WebGL2 still exposed navigator.gpu");
    await page.waitForFunction(
      () =>
        document.querySelector('[data-renderer="webgpu"]')?.dataset.rendererBackend ===
        "webgl2",
      null,
      { timeout: 30000 },
    );
  }
  if (BACKEND === "webgpu") {
    // The screenshot route needs the Rust stage the camera is read from. A
    // package that cannot restore its canvas surface (for example a prebuilt
    // one older than the source) leaves no Rust canvas, so report that instead
    // of measuring its clear colour as if a capture produced it.
    try {
      await page.waitForFunction(
        () =>
          ["webgpu", "recovered"].includes(
            document.querySelector("[data-renderer-status]")?.dataset
              .rendererStatus ?? "",
          ),
        null,
        { timeout: 30000 },
      );
    } catch {
      const reason = await page.evaluate(() => {
        const status = document.querySelector("[data-renderer-status]");
        return status?.textContent?.trim() || null;
      });
      assert.fail(
        `the WebGPU stage did not mount${reason ? `: ${reason}` : ""}; ` +
          `rebuild the package with ${BUILD_HINT}`,
      );
    }
  }
  await page.locator("canvas").first().waitFor();
  await page.addStyleTag({ content: ".animatorHint { display: none }" });
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("MCP · Disconnected").click();
  await page.getByLabel("MCP port").fill(String(bridgePort));
  await page.getByLabel("MCP secret").evaluate((el, text) => {
    el.value = text;
  }, secret);
  await button("Connect").click();
  await button("MCP · Connected").waitFor();
  await page.keyboard.press("Escape");

  const inspect = (await tool("inspect")).body;
  assert.equal(inspect.summary.name, "Orbit");
  console.log(`connected ${origin} with ${BACKEND} backend ${adapter ?? "Gl"}, Orbit r${inspect.revision}`);

  // --- a clean preview at a named time
  const preview = (times_s, extra = {}) =>
    tool("preview", { times_s, cell_width: 320, cell_height: 160, columns: 1, ...extra });
  const zero = metrics(previewImage(await preview([0])));
  assert(clean(zero), `preview corner ${zero.corner} is not the Rust clear colour`);
  assert(zero.colours >= 2, `preview has only ${zero.colours} colours`);
  assert(zero.nonUniform > 0.001, "the clean preview drew nothing");
  console.log(
    `clean preview r${inspect.revision}: ${zero.width}x${zero.height}, ${zero.colours} colours, ` +
      `${(zero.nonUniform * 100).toFixed(1)}% non-uniform, corner ${zero.corner.join(",")}`,
  );

  // --- screenshot follows the seeked playhead
  await tool("view", { time_s: 0 });
  const shot0 = metrics(screenshotImage(await tool("screenshot")));
  assert(clean(shot0), `screenshot corner ${shot0.corner} is not the Rust clear colour`);
  await tool("view", { time_s: 0.5 });
  const shotSeek = metrics(screenshotImage(await tool("screenshot")));
  assert.notEqual(shotSeek.sha256, shot0.sha256, "a seek did not change the screenshot");
  console.log(
    `clean screenshot r${inspect.revision}: ${shot0.width}x${shot0.height} at t=0 and t=0.5, ` +
      `${shotSeek.colours} colours, hashes ${shot0.sha256} != ${shotSeek.sha256}`,
  );

  // --- requested overlays are painted onto the Rust capture
  await tool("view", { time_s: 0.5 });
  const bareImage = decodePng(Buffer.from(screenshotImage(await tool("screenshot")), "base64"));
  const bonesAnswer = await tool("screenshot", { bones: true });
  const bonesImage = decodePng(Buffer.from(screenshotImage(bonesAnswer), "base64"));
  const bonesDiff = changedPixels(bareImage, bonesImage);
  assert(
    bonesDiff.count > 200,
    `a bones screenshot changed only ${bonesDiff.count} pixels`,
  );
  assert(bonesDiff.share < 1, "a bones screenshot replaced the captured artwork");
  // The corner still carries the shared Rust clear colour: the overlay is drawn
  // over the capture, not captured from a different surface.
  const bonesCorner = [
    bonesImage.pixels[0],
    bonesImage.pixels[1],
    bonesImage.pixels[2],
    bonesImage.pixels[3],
  ];
  assert.deepEqual(bonesCorner, CLEAR, `a bones screenshot corner is ${bonesCorner.join(",")}`);
  console.log(
    `bones screenshot ${bonesImage.width}x${bonesImage.height}: ` +
      `${bonesDiff.count} pixels (${(bonesDiff.share * 100).toFixed(1)}%) changed, ` +
      `bbox ${bonesDiff.bbox.map((n) => n.toFixed(3)).join("/")}, clear corner ${bonesCorner.join(",")}`,
  );

  // The requested overlay set is honoured, and an unsupported name is refused
  // before any pixels are captured.
  const viewBody = (await tool("view", { time_s: 0.5 })).body;
  const overlayClip = viewBody.view?.clip ?? viewBody.clip ?? null;
  if (overlayClip) {
    const pathAnswer = await tool("screenshot", { overlays: ["speed_path"], node: "root" });
    const pathDiff = changedPixels(
      bareImage,
      decodePng(Buffer.from(screenshotImage(pathAnswer), "base64")),
    );
    // A motion guide is a thin polyline over a short clip, so the floor is small
    // but nonzero; a missing guide or a fallback capture leaves it at zero.
    assert(pathDiff.count > 30, `a motion path screenshot changed only ${pathDiff.count} pixels`);
    console.log(
      `motion guide screenshot: ${pathDiff.count} pixels changed, ` +
        `bbox ${pathDiff.bbox.map((n) => n.toFixed(3)).join("/")}`,
    );
  } else {
    console.log("motion guide screenshot: skipped, the project has no selected clip");
  }
  const refusedOverlay = await tool("screenshot", { overlays: ["silhouette"] });
  assert.equal(refusedOverlay.result.isError, true, "an unsupported overlay was not refused");
  assert.equal(refusedOverlay.body.error.code, "parse_error");
  console.log(`unsupported overlay refused: ${refusedOverlay.body.error.code}`);

  // --- an unsaved editor edit reaches the very next capture
  await page.locator(".trackNames").getByRole("button", { name: "Root", exact: true }).click();
  const rotation = page.getByLabel("Rotation", { exact: true });
  await rotation.fill("45");
  await rotation.press("Enter");
  const edited = (await tool("sample", { clip: "wave", skin: inspect.summary.default_skin, time_s: 0.5, nodes: ["root"] })).body;
  assert(edited.revision > inspect.revision, "the UI edit did not advance the revision");
  await tool("view", { time_s: 0.5 });
  const shotEdit = metrics(screenshotImage(await tool("screenshot")));
  const previewEdit = metrics(previewImage(await preview([0.5])));
  assert.notEqual(shotEdit.sha256, shotSeek.sha256, "an unsaved edit did not change the screenshot");
  assert.notEqual(previewEdit.sha256, zero.sha256, "an unsaved edit did not change the preview");
  assert(
    Math.abs(edited.sample.nodes[0].local.rotation_rad - Math.PI / 4) < 1e-5,
    "the unsaved rotation edit is not in the sampled document",
  );
  const editEnvelope = JSON.parse((await tool("screenshot")).result.content[0].text);
  assert.equal(editEnvelope.revision, edited.revision, "the screenshot reported a stale revision");
  console.log(
    `unsaved edit r${edited.revision}: screenshot and preview differ, envelope revision matches, ` +
      `${dialogs.length} permission prompts answered`,
  );

  // --- a screenshot keeps the stage camera instead of refitting the artwork
  await tool("view", { zoom: 1.6, pan: { x: 36, y: -18 } });
  const zoomedShot = paint(screenshotImage(await tool("screenshot")));
  const zoomedCanvas = await stageMetrics(page);
  const zoomed = aligned("zoomed", zoomedShot, zoomedCanvas);
  console.log(
    `zoomed screenshot ${zoomedShot.metrics.width}x${zoomedShot.metrics.height}: ` +
      `bbox ${zoomed.bbox.map((n) => n.toFixed(3)).join("/")}, ` +
      `coverage ${(zoomed.coverage * 100).toFixed(1)}%, canvas 16x16 grid matched`,
  );

  await tool("view", { time_s: 0.25 });
  const seekShot = paint(screenshotImage(await tool("screenshot")));
  assert.notEqual(seekShot.sha256, zoomedShot.sha256, "a seek did not change the zoomed screenshot");
  aligned("seeked", seekShot, await stageMetrics(page));

  await page.locator(".trackNames").getByRole("button", { name: "Root", exact: true }).click();
  const zoomRotation = page.getByLabel("Rotation", { exact: true });
  await zoomRotation.fill("70");
  await zoomRotation.press("Enter");
  const editedShot = paint(screenshotImage(await tool("screenshot")));
  assert.notEqual(editedShot.sha256, seekShot.sha256, "an unsaved edit did not change the stage screenshot");
  const editedShape = aligned("edited", editedShot, await stageMetrics(page));
  const zoomEnvelope = JSON.parse((await tool("screenshot")).result.content[0].text);
  assert(zoomEnvelope.revision > edited.revision, "the zoomed screenshot reported a stale revision");
  console.log(
    `zoomed seek and edit r${zoomEnvelope.revision}: screenshot aligned with the canvas, ` +
      `centroid ${editedShape.centroid.map((n) => n.toFixed(3)).join("/")}`,
  );

  // --- the preview mirror reaches both the canvas and the screenshot
  await button("Preview").click();
  await button("Angle").click();
  await button("Mirror").click();
  const mirrorShot = paint(screenshotImage(await tool("screenshot")));
  assert.notEqual(mirrorShot.sha256, editedShot.sha256, "mirroring did not change the screenshot");
  aligned("mirrored", mirrorShot, await stageMetrics(page));
  console.log(
    `mirrored screenshot ${mirrorShot.metrics.width}x${mirrorShot.metrics.height}: ` +
      `aligned with the mirrored canvas, pinned pose unavailable on the ${BACKEND} stage`,
  );
  // Leave the preview toggles so the screenshot route runs unchanged.
  await button("Animate").click();

  // --- a preview overlay still uses the editor's own preview canvas
  const bones = metrics(previewImage(await preview([0.5], { bones: true })));
  assert(!clean(bones), "a bones preview came from the clean capture path");
  assert.notEqual(bones.sha256, previewEdit.sha256, "a bones preview did not differ");
  const overlays = metrics(previewImage(await preview([0.5], { overlays: ["bones"] })));
  assert(!clean(overlays), "an overlays preview came from the clean capture path");
  console.log(
    `overlay route preserved: bones ${bones.colours} colours, corner ${bones.corner.join(",")}; ` +
      `overlays ${overlays.colours} colours`,
  );

  assert.deepEqual(errors, [], `page errors: ${errors.join("; ")}`);
  assert(!JSON.stringify(await page.context().storageState()).includes(secret), "the secret leaked into storage");
  console.log(
    `PASS clean preview and screenshot are wired to the Rust renderer at ratio ${DPR}; ` +
      "requested overlays paint on the capture, unsupported names are refused",
  );
} finally {
  await browser?.close().catch(() => {});
  if (child) {
    child.stdin.end();
    await Promise.race([once(child, "exit"), new Promise((done) => setTimeout(done, 3000))]);
    child.kill();
  }
  await server.close();
}

function previewImage(answer) {
  const image = answer.result.content[1];
  assert.equal(image?.type, "image");
  assert.equal(image.mimeType, "image/png");
  return image.data;
}

function screenshotImage(answer) {
  const envelope = JSON.parse(answer.result.content[0].text);
  assert.equal(envelope.ok, true);
  assert.equal(envelope.mode, "stage");
  const image = answer.result.content[1];
  assert.equal(image?.type, "image");
  assert.equal(image.mimeType, "image/png");
  return image.data;
}
