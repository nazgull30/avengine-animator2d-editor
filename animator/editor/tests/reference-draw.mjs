// Real Chromium pixels for the isolated guide drawing layer.
//
//   node tests/reference-draw.mjs
//
// The page imports `tests/reference-draw.browser.ts`, which draws the planned
// reference image, onion ghost, pinned pose and paused video frame on a canvas
// in a real browser. This runner checks the returned pixel samples and takes one
// Chromium screenshot, decoded with `png-metrics.mjs`, to prove the layer paints
// on the page surface with the planned opacity.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { decodePng } from "./png-metrics.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const server = await createServer({
  root: editorRoot,
  server: {
    host: "127.0.0.1",
    port: 0,
    open: false,
    fs: { allow: [editorRoot, resolve(editorRoot, "..")] },
  },
  logLevel: "error",
});

/** One layered 8-bit channel of a tint over an opaque backdrop. */
function over(top, bottom, alpha) {
  return Math.round(top * alpha + bottom * (1 - alpha));
}

function near(actual, expected, tolerance, label) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected} ± ${tolerance}, got ${actual}`,
  );
}

let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({
    viewport: { width: 800, height: 600 },
    deviceScaleFactor: 1,
  });
  page.setDefaultTimeout(120_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.route("**/guide-test.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><html><body style=\"margin:0;background:#000\"></body></html>",
    }),
  );
  await page.goto(server.resolvedUrls.local[0] + "guide-test.html");
  const report = await page.evaluate(async () =>
    (await import("/tests/reference-draw.browser.ts")).run(),
  );
  if (errors.length) throw Error(errors.join("; "));

  // 1. Reference image: contain fit, opacity and a real draw on the canvas.
  assert.equal(report.image.count, 1, "the visible image was not handed to a sink");
  near(report.image.alpha, 128, 2, "reference opacity on the canvas");
  for (const [index, channel] of report.image.rgb.slice(0, 3).entries()) {
    near(channel, 255, 1, `reference image channel ${index}`);
  }

  // 2. Hidden and fully transparent media draw nothing at all.
  for (const [label, entry] of [
    ["hidden", report.hidden],
    ["zero opacity", report.transparent],
  ]) {
    assert.equal(entry.count, 0, `${label} reference reached a sink`);
    assert.equal(entry.maxAlpha, 0, `${label} reference left pixels behind`);
  }

  // 3. Ghosts and pin: bottom-to-top order over an opaque reference.
  const tint = [
    [0x56, 0xca, 0xff, 0.8],
    [0xff, 0x79, 0x9e, 0.48],
    [0x9f, 0xe8, 0xff, 0.55],
  ];
  const layer = (bottom, entry) =>
    bottom.map((channel, index) => over(entry[index], channel, entry[3]));
  let composed = [0, 0, 0];
  let markerComposed = [0, 0, 0];
  for (const entry of tint) {
    composed = layer(composed, entry);
    // The selected marker sits on its own node and paints twice per guide.
    markerComposed = layer(layer(markerComposed, entry), entry);
  }
  for (const [key, expected] of [
    ["node", composed],
    ["marker", markerComposed],
  ]) {
    const actual = report.ghosts[key];
    for (const [index, channel] of expected.entries()) {
      near(actual[index], channel, 2, `guide ${key} channel ${index}`);
    }
    assert.equal(actual[3], 255, `guide ${key} hid the reference`);
  }
  assert.deepEqual(
    report.ghosts.media,
    [0, 0, 0, 255],
    "the reference media was not drawn beneath the guides",
  );
  for (const key of ["node", "marker"]) {
    const actual = report.ghosts[key];
    const recorded = report.ghosts[`expected${key === "node" ? "Node" : "Marker"}`];
    for (const [index, channel] of recorded.slice(0, 3).entries()) {
      near(actual[index], channel, 2, `recorded guide ${key} channel ${index}`);
    }
  }

  // 4. Paused video: every seek presents the frame the plan mapped to.
  assert.equal(report.video.duration > 1.5, true, "footage did not decode");
  assert.deepEqual(report.video.shown, report.video.expected, "wrong video frame");
  for (const [index, time] of report.video.times.entries()) {
    near(
      time,
      report.video.targets[index],
      0.01,
      `seek ${index} settled video time`,
    );
  }

  // 5. Clean export: no guides reach the sink and no pixels stay behind.
  assert.equal(report.exported.count, 0, "an export sink received a guide");
  assert.equal(report.exported.maxAlpha, 0, "the export canvas kept guide pixels");

  // 6. Disposal on a project switch releases the canvas, the video and waits.
  const disposal = report.disposal;
  assert.equal(disposal.disposed, true, "the layer did not report disposal");
  assert.equal(disposal.canvases, 0, "a disposed layer kept its canvas");
  assert.equal(disposal.videoSource, false, "the video source was not released");
  assert.equal(disposal.videoPaused, true, "the reference video kept playing");
  assert.equal(disposal.mediaReleased, true, "the video decoder was not released");
  assert.equal(disposal.pendingSettled, false, "a pending seek survived disposal");
  assert.equal(disposal.afterDisposeCount, 0, "the disposed layer still drew");
  assert.equal(disposal.switchedCanvases, 1, "the switch left a stale canvas");
  assert.equal(disposal.switchedWidth, 100, "the new layer did not fit its host");

  // 7. Real Chromium screenshot of the painted layer over a black host.
  const shot = decodePng(await page.locator("#guide-shot").screenshot());
  const at = (x, y) => {
    const offset = (y * shot.width + x) * 4;
    return [...shot.pixels.slice(offset, offset + 4)];
  };
  const centre = at(Math.floor(shot.width / 2), Math.floor(shot.height / 2));
  assert.equal(centre[3], 255, "the screenshot host was transparent");
  for (const [index, channel] of centre.slice(0, 3).entries()) {
    near(channel, 128, 3, `screenshot channel ${index}`);
  }

  console.log(
    "PASS reference image opacity, contain fit, hidden and zero-opacity skip",
  );
  console.log(
    "PASS ghost and pinned order over reference media, tint composition in Chromium",
  );
  console.log("PASS paused video seek, speed, offset and loop frame presentation");
  console.log("PASS clean export sink and empty export canvas");
  console.log(
    "PASS disposal on project switch: canvas, video source, decoder and pending seek",
  );
  console.log("PASS screenshot of the drawn layer at the planned opacity");
} finally {
  await browser?.close();
  await server.close();
}
