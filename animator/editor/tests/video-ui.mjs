import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/video-ui.mjs <capture-dir> [dist-dir]");
await mkdir(dir, { recursive: true });

/**
 * Frame delays in centiseconds and the NETSCAPE loop count, read from the
 * Graphic Control and application extensions of the downloaded bytes. A viewer
 * that clamps short delays would disagree with these numbers while reporting a
 * longer total, so they are the reference for the decoded durations below.
 */
function readGifTiming(buffer) {
  assert.match(buffer.toString("latin1", 0, 6), /^GIF8[79]a$/);
  const packed = buffer[10];
  let offset = 13 + (packed & 0x80 ? 3 * (1 << ((packed & 7) + 1)) : 0);
  const delays = [];
  let loop = null;
  let pending = null;
  while (offset < buffer.length) {
    const marker = buffer[offset];
    if (marker === 0x3b) break;
    if (marker === 0x21) {
      const label = buffer[offset + 1];
      offset += 2;
      const blocks = [];
      while (buffer[offset] !== 0) {
        blocks.push(buffer.subarray(offset + 1, offset + 1 + buffer[offset]));
        offset += 1 + buffer[offset];
      }
      offset += 1;
      if (label === 0xf9) pending = blocks[0].readUInt16LE(1);
      else if (label === 0xff && blocks[0]?.toString("latin1") === "NETSCAPE2.0") {
        loop = blocks[1].readUInt16LE(1);
      }
      continue;
    }
    assert.equal(marker, 0x2c, `image descriptor at ${offset}`);
    const local = buffer[offset + 9];
    offset += 10 + (local & 0x80 ? 3 * (1 << ((local & 7) + 1)) : 0);
    offset += 1; // minimum LZW code size
    while (buffer[offset] !== 0) offset += 1 + buffer[offset];
    offset += 1;
    assert.notEqual(pending, null, `frame ${delays.length} declares a delay`);
    delays.push(pending);
    pending = null;
  }
  return {
    frames: delays.length,
    delays,
    totalMs: delays.reduce((sum, value) => sum + value, 0) * 10,
    loop,
  };
}

const server = await preview({
  build: { outDir: process.argv[3] ?? "dist" },
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto(server.resolvedUrls.local[0]);
  await button("Help").click();
  await page.locator(".helpList button").filter({ hasText: /Orbit:/ }).click();
  await button("Open Orbit example").click();
  await page.locator('footer .documentName[title="orbit.ron"]').waitFor();
  await page.locator(".stage canvas").waitFor();
  const clip = page.getByLabel("Clip", { exact: true });
  assert.equal(await clip.inputValue(), "wave");
  assert.doesNotMatch(
    await page.locator("footer").innerText(),
    /missing|Cannot/i,
  );
  const overlaps = [];
  for (const width of [800, 960, 1101, 1241, 1280, 1441, 1801]) {
    await page.setViewportSize({ width, height: 720 });
    const fits = await page.locator("header").evaluate((header) => {
      const [brand, nav, files] = [...header.children].map((c) =>
        c.getBoundingClientRect(),
      );
      return (
        brand.right <= nav.left &&
        (nav.right <= files.left || nav.bottom <= files.top) &&
        files.right <= innerWidth &&
        [
          ...header.querySelectorAll(
            "button:not(dialog button, [popover] button)",
          ),
        ].every((b) => b.scrollWidth <= b.clientWidth + 1)
      );
    });
    if (!fits) {
      overlaps.push(width);
      await page.screenshot({ path: `${dir}/toolbar-${width}.png` });
    }
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await button("Export Video").click();
  const dialog = page.getByRole("dialog", { name: "Export Video" });
  const field = (name) =>
    ["Clip", "Preset", "Skin"].includes(name)
      ? dialog.getByRole("combobox", { name, exact: true })
      : dialog.getByLabel(name, { exact: true });
  assert.equal(await field("Clip").inputValue(), "wave");
  assert.equal(await field("Preset").inputValue(), "compact");
  const limit = field("File limit (KB)");
  assert.equal(await limit.inputValue(), "300");
  assert(await field("Transparent").isDisabled());
  await field("WebM").check();
  const tradeoff = dialog.getByText(/lower frame rate/);
  assert.equal(await tradeoff.count(), 0);
  await field("GIF").check();
  assert(await tradeoff.isVisible());

  async function saveExport(format, tag, name) {
    await button(`Export ${format}`).click();
    const link = dialog.getByRole("link", { name: `Download ${format}` });
    await link.or(dialog.getByRole("alert")).first().waitFor({ timeout: 90000 });
    assert(await link.isVisible(), await dialog.innerText());
    const download = page.waitForEvent("download");
    await link.click();
    const file = await download;
    assert.equal(file.suggestedFilename(), name);
    const path = `${dir}/${tag}-${name}`;
    await file.saveAs(path);
    const data = await readFile(path);
    assert(data.length > 0);
    const size = `${(data.length / 1000).toFixed(3)} KB`;
    const status = await dialog.getByRole("status").innerText();
    assert(status.includes(size));
    if (format === "GIF") {
      const decoded = await link.evaluate(async (anchor) => {
        const data = await (await fetch(anchor.href)).arrayBuffer();
        const decoder = new ImageDecoder({ type: "image/gif", data });
        try {
          await decoder.tracks.ready;
          const track = decoder.tracks.selectedTrack;
          const frames = track.frameCount;
          const durations = [];
          for (let frameIndex = 0; frameIndex < frames; frameIndex++) {
            const { image } = await decoder.decode({ frameIndex });
            durations.push(image.duration);
            image.close();
          }
          return {
            frames,
            durations,
            repetitionCount: track.repetitionCount,
            animated: track.animated,
          };
        } finally {
          decoder.close();
        }
      });
      // The stored delays and the playback Chromium reports must agree frame
      // for frame, including the alternating cadence a non-integer number of
      // centiseconds per frame produces.
      const timing = readGifTiming(data);
      assert.equal(timing.loop, 0, "the NETSCAPE extension loops forever");
      assert.equal(timing.frames, decoded.frames, "decoded frame count");
      assert.deepEqual(
        decoded.durations,
        timing.delays.map((value) => value * 10_000),
        `decoded durations ${decoded.durations.join(",")} µs`,
      );
      assert.equal(decoded.animated, true);
      assert.equal(decoded.repetitionCount, Infinity, "the track loops forever");
      assert.equal(timing.totalMs, 2_000, "centisecond delays add up to 2 s");
      const dimensions = `${data.readUInt16LE(6)}×${data.readUInt16LE(8)}`;
      const fps = (decoded.frames * 1000) / timing.totalMs;
      assert(status.includes(`Actual GIF: ${dimensions} · ${decoded.frames} frames · ${fps.toFixed(2)} fps avg`), status);
      const distinctDelays = [...new Set(timing.delays)].sort((a, b) => a - b);
      console.log(
        tag,
        `frames=${timing.frames} total=${timing.totalMs}ms delays=${distinctDelays.join("/")}cs`,
        status,
      );
      if (tag === "compact") assert(fps > 0 && fps <= 24);
      if (tag === "limited") assert(fps > 0 && fps < 23, "Expected a reduced frame rate");
      if (tag === "uncapped") assert(Math.abs(fps - 24) < 0.2);
      if (tag === "standard") assert(Math.abs(fps - 30) < 0.2);
      if (tag === "high") assert(Math.abs(fps - 60) < 0.2);
    } else {
      assert(!status.includes("Actual GIF"));
    }
    console.log(path, data.length, "bytes");
    return data.length;
  }

  const compact = await saveExport("GIF", "compact", "orbit-wave.gif");
  assert(compact <= 300000);
  await page.screenshot({ path: `${dir}/compact-dialog.png` });
  // Wave fits at full rate under the preset cap. Exercise the rate ladder too.
  await limit.fill("75");
  assert(await saveExport("GIF", "limited", "orbit-wave.gif") <= 75_000);
  await limit.fill("");
  assert.equal(await tradeoff.count(), 0);
  await saveExport("GIF", "uncapped", "orbit-wave.gif");
  await page.screenshot({ path: `${dir}/uncapped-dialog.png` });
  // The two larger presets store a non-integer number of centiseconds per
  // frame: 3.33 cs at 30 fps and 1.67 cs at 60 fps. The running round has to
  // alternate the delay while the decoded total stays at the clip's 2 s, and
  // Chromium must read a 1 cs frame as 10 ms instead of clamping it.
  for (const [preset, frames, delays] of [
    ["standard", 60, [3, 4]],
    ["high", 120, [1, 2]],
  ]) {
    await field("Preset").selectOption(preset);
    await saveExport("GIF", preset, "orbit-wave.gif");
    const timing = readGifTiming(await readFile(`${dir}/${preset}-orbit-wave.gif`));
    assert.equal(timing.frames, frames, `${preset} frame count`);
    assert.deepEqual(
      [...new Set(timing.delays)].sort((a, b) => a - b),
      delays,
      `${preset} stored delays`,
    );
    assert.equal(timing.totalMs, 2_000, `${preset} duration`);
    assert.equal(timing.loop, 0, `${preset} loops forever`);
  }
  await field("Preset").selectOption("compact");
  // Changing the preset refills the limit for the compact preset, so clear it
  // again before the uncapped transparent export.
  await limit.fill("");
  await field("Transparent").check();
  await saveExport("GIF", "transparent", "orbit-wave.gif");
  await field("WebM").check();
  await saveExport("WebM", "transparent", "orbit-wave.webm");
  await field("Transparent").uncheck();
  await field("Clip").selectOption("");
  assert.match(await dialog.getByRole("status").innerText(), /clips in project order/);
  await saveExport("WebM", "all", "orbit-reel.webm");
  await field("GIF").check();
  await field("Transparent").check();
  await field("Repeats per clip").fill("10");
  await button("Export GIF").click();
  await dialog.getByRole("progressbar").waitFor();
  await button("Cancel export").click();
  const reach = await field("Clip").selectOption({ label: "Reach" });
  await field("Repeats per clip").fill("1");
  await limit.fill("0.001");
  await button("Export GIF").click();
  await dialog.getByRole("alert").waitFor({ timeout: 90000 });
  assert.equal(await dialog.getByRole("link").count(), 0);
  console.log("1-byte rejection:", await dialog.getByRole("alert").innerText());
  await limit.fill("");
  await button("Export GIF").click();
  const link = dialog.getByRole("link", { name: "Download GIF" });
  await link.or(dialog.getByRole("alert")).first().waitFor({ timeout: 90000 });
  assert(await link.isVisible(), await dialog.innerText());
  const image = dialog.getByRole("img", { name: "Exported GIF preview" });
  const url = await image.evaluate(async (img) => {
    await img.decode();
    const ctx = new OffscreenCanvas(360, 360).getContext("2d");
    ctx.drawImage(img, 0, 0);
    const pixels = ctx.getImageData(0, 0, 360, 360).data;
    let colored = 0, clear = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (!pixels[i + 3]) clear++;
      else if (Math.abs(pixels[i] - pixels[i + 2]) > 50) colored++;
    }
    if (colored < 100 || clear < 1000)
      throw Error(`Missing Orbit color or alpha: ${colored}, ${clear}`);
    return img.src;
  });
  await page.screenshot({ path: `${dir}/orbit-video.png` });
  const download = page.waitForEvent("download");
  await link.click();
  const file = await download;
  assert.equal(file.suggestedFilename(), `orbit-${reach[0]}.gif`);
  const path = `${dir}/${file.suggestedFilename()}`;
  await file.saveAs(path);
  const data = await readFile(path);
  assert.match(data.toString("ascii", 0, 6), /^GIF8[79]a$/);
  assert.equal(data.readUInt16LE(6), 360);
  assert.equal(data.readUInt16LE(8), 360);
  assert(
    (await dialog.getByRole("status").innerText()).includes(
      `${(data.length / 1000).toFixed(3)} KB`,
    ),
  );
  await field("Preset").selectOption("high");
  assert.equal(await link.count(), 0);
  assert(
    await page.evaluate(
      async (url) =>
        fetch(url).then(
          () => false,
          () => true,
        ),
      url,
    ),
  );
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await clip.inputValue(), "wave");
  assert.doesNotMatch(
    await page.locator("footer").innerText(),
    /Unsaved changes/i,
  );
  assert.deepEqual(errors, []);
  console.log("Orbit UI export:", path, data.length, "bytes");
  assert.deepEqual(overlaps, [], `Toolbar overlap at ${overlaps.join(", ")}`);
} finally {
  await browser?.close();
  await server.close();
}
