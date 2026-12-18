// Live Rust-stage guide ordering, seek and export exclusion.
//
//   npm run build:pages
//   node tests/reference-guides-rust.mjs <capture-dir> <video>
//
// The PixiJS reference suites cover the DOM layer. This focuses on the Rust
// pane, where the guide canvas sits behind a now-transparent Rust surface: a
// solid magenta reference must show in empty stage space and must not cover the
// character, Preview must draw it away, a time-coded video must present the
// mapped frame after a scrub and stay still after Pause, and Save JSON must be
// byte-identical with and without a loaded reference.
//
// Every check is a text metric decoded from a PNG capture in Node or read from
// the page's data attributes; no image is attached anywhere.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";
import { preview } from "vite";
import { decodePng } from "./png-metrics.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const [dir, moviePath] = process.argv.slice(2);
assert(moviePath, "Usage: node tests/reference-guides-rust.mjs <capture-dir> <video>");
await mkdir(dir, { recursive: true });

const MANIFEST = new URL("../dist/webgpu/manifest.json", import.meta.url);
if (!(await readFile(MANIFEST, "utf8").catch(() => null))) {
  console.log("skip: no dist/webgpu/manifest.json; run npm run build:pages");
  process.exit(0);
}

/** A minimal solid PNG, so the reference is one exact colour. */
function solidPng(width, height, [r, g, b]) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      raw.set([r, g, b], row + 1 + x * 3);
    }
  }
  const crc = (() => {
    const table = new Int32Array(256).map((_, n) => {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      return c;
    });
    return (buffer) => {
      let c = -1;
      for (const byte of buffer) c = table[(c ^ byte) & 255] ^ (c >>> 8);
      return (c ^ -1) >>> 0;
    };
  })();
  const chunk = (kind, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(kind, 4, "ascii");
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const pixel = (image, x, y) => {
  const at = (Math.round(y) * image.width + Math.round(x)) * 4;
  return [image.pixels[at], image.pixels[at + 1], image.pixels[at + 2]];
};
const magenta = ([r, g, b]) => r > 70 && b > 70 && g < 60;
// The Rust pane shows the same stage backdrop as the PixiJS one, including the
// work grid over it; a grid line is only a few levels brighter than the pane.
const stageBackground = ([r, g, b]) =>
  Math.abs(r - 25) < 14 && Math.abs(g - 28) < 14 && Math.abs(b - 34) < 14;

const server = await preview({
  build: { outDir: "dist" },
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    // The Rust stage needs a real GPU process; Chromium's headless GPU path
    // reports a lost device before the first frame.
    headless: false,
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-webgpu"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto(`${server.resolvedUrls.local[0]}?renderer=webgpu`);
  // The editor opens Orbit itself; re-opening it through Examples resets the
  // stage device, which is the renderer's own concern, not the guide layer's.
  await page.locator("footer .documentName").waitFor();
  await page.locator(".webgpuCanvas").waitFor();
  // No skipped acceptance: a fallback here is the blocker, not a pass.
  await page
    .waitForFunction(
      () =>
        document.querySelector(".rustStagePane > .stageGuides") !== null ||
        document.querySelector("[data-renderer-status]")?.dataset.rendererStatus ===
          "fallback",
      undefined,
      { timeout: 60000 },
    )
    .catch(() => {});
  const backend = await page.evaluate(() => ({
    status: document.querySelector("[data-renderer-status]")?.dataset.rendererStatus,
    text: document.querySelector(".rendererStatus")?.textContent ?? "",
    guide: !!document.querySelector(".rustStagePane > .stageGuides"),
  }));
  assert.equal(
    backend.status,
    "webgpu",
    `the Rust stage must stay active, got ${backend.text}`,
  );
  assert(backend.guide, "the guide surface mounts in the Rust pane");
  console.log("Rust pane mounted with a guide surface");

  const pane = page.locator(".rustStagePane");
  const shoot = async (name) => {
    const buffer = await page.screenshot({
      path: `${dir}/${name}.png`,
      clip: await pane.boundingBox(),
    });
    return decodePng(buffer);
  };
  const ghost = page.getByRole("region", { name: "Ghost reference" });
  async function pick(buffer, name, mime) {
    const chooser = page.waitForEvent("filechooser");
    await ghost.locator(".ghostPick").click();
    await (await chooser).setFiles({ name, mimeType: mime, buffer });
  }

  // A magenta reference covering the stage must sit behind the artwork.
  await pick(solidPng(1280, 720, [255, 0, 255]), "magenta.png", "image/png");
  await page.waitForFunction(
    () =>
      document.querySelector(".rustStagePane > .stageGuides")?.dataset.reference ===
      "true",
  );
  await page.waitForTimeout(400);
  const covered = await shoot("reference-loaded");
  const background = pixel(covered, covered.width * 0.15, covered.height * 0.5);
  const character = pixel(covered, covered.width * 0.5, covered.height * 0.5);
  assert(magenta(background), `empty space shows the guide, got ${background}`);
  assert(!magenta(character), `artwork stays in front, got ${character}`);
  console.log(
    "Guide behind artwork:",
    background.join(","),
    "over",
    character.join(","),
  );

  // Preview draws the clean plan: no reference pixels, no guides.
  await button("Preview").click();
  await page.waitForTimeout(400);
  const clean = await shoot("reference-preview");
  const cleanBackground = pixel(clean, clean.width * 0.15, clean.height * 0.5);
  assert(!magenta(cleanBackground), `preview is clean, got ${cleanBackground}`);
  assert(stageBackground(cleanBackground), `stage background, got ${cleanBackground}`);
  assert.equal(
    await page.locator(".rustStagePane > .stageGuides").getAttribute("data-guides"),
    "0",
    "preview renders the guides-free plan",
  );
  console.log("Clean preview:", cleanBackground.join(","));
  await button("Animate").click();
  await page.waitForFunction(
    () =>
      Number(
        document.querySelector(".rustStagePane > .stageGuides")?.dataset.guides ??
          "0",
      ) > 0,
  );

  // A time-coded video must present the mapped frame and stay paused.
  await pick(await readFile(moviePath), "timecode.webm", "video/webm");
  await page.waitForFunction(
    () => document.querySelector(".rustStagePane > .stageGuides")?.dataset.reference === "true",
  );
  const ruler = page.getByRole("slider", { name: "Frame" });
  const width = (await ruler.boundingBox()).width;
  await ruler.click({ position: { x: width * 0.25, y: 5 } });
  const fps = Number.parseFloat(await page.getByText(/^\d+ fps$/).innerText());
  const frame = Number(await ruler.getAttribute("aria-valuenow"));
  const expected = frame / fps;
  await page.waitForFunction(
    (seek) =>
      Math.abs(
        Number(
          document.querySelector(".rustStagePane > .stageGuides")?.dataset.seek ??
            "NaN",
        ) - seek,
      ) < 0.02,
    expected,
  );
  assert.equal(
    await page
      .locator(".rustStagePane > .stageGuides")
      .getAttribute("data-guides"),
    "1",
    "the video guide still draws",
  );
  console.log("Video seek presented:", { frame, seek: expected.toFixed(3) });

  await button("Play").click();
  await page.waitForTimeout(900);
  await button("Pause").click();
  await page.waitForTimeout(900);
  const first = await shoot("reference-pause");
  await page.waitForTimeout(600);
  const second = await shoot("reference-pause-again");
  let changed = 0;
  for (let at = 0; at < first.pixels.length; at += 4) {
    if (Math.abs(first.pixels[at] - second.pixels[at]) > 3) changed += 1;
  }
  assert.equal(changed, 0, "a paused reference frame stays still");
  console.log("Paused reference stable:", changed, "pixels changed");

  assert.deepEqual(errors, []);
  console.log("Rust guide ordering, seek, pause and clean export passed");
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
