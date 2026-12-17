// Animated WebP export regression in loopback Chromium.
//
// Two layers of evidence, both numeric:
//   * the encoder module itself runs in the browser on a synthetic reel, and
//     its container is parsed in Node: chunk order, canvas size, per-frame
//     duration distribution and identical repeated frames;
//   * the production Orbit example drives the real Export Video dialog, and
//     the downloaded `.webp` must carry 48 ANMF frames, 2 s of running-round
//     millisecond delays, whole-canvas frames with no blending, a forever loop,
//     and Chromium must decode it back to 360×360. A transparent second export
//     must set the alpha flag, and an unreachable file limit must fail cleanly.
//
// No image is written to the evidence folder and no picture is inspected.
//
//   CHROMIUM_PATH=... NODE_PATH=... node tests/video-webp.mjs <capture-dir>
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/video-webp.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

const root = fileURLToPath(new URL("../", import.meta.url));
const SIZE = 360;
const FRAMES = 48;
const TOTAL_MS = 2000;

// ---------------------------------------------------------------------------
// Animated WebP container parser (numbers only)
// ---------------------------------------------------------------------------

function fourCC(buffer, offset) {
  return buffer.toString("latin1", offset, offset + 4);
}

function readU24(buffer, offset) {
  return buffer[offset] | (buffer[offset + 1] << 8) | (buffer[offset + 2] << 16);
}

function chunksOf(buffer, from, to) {
  const chunks = [];
  let offset = from;
  while (offset + 8 <= to) {
    const id = fourCC(buffer, offset);
    const size = buffer.readUInt32LE(offset + 4);
    assert(offset + 8 + size <= to, `${id} payload stays inside its parent`);
    chunks.push({ id, payload: buffer.subarray(offset + 8, offset + 8 + size) });
    offset += 8 + size + (size & 1);
  }
  assert.equal(offset, to, "chunks tile their parent exactly");
  return chunks;
}

function parseWebp(buffer) {
  assert.equal(fourCC(buffer, 0), "RIFF", "RIFF signature");
  assert.equal(fourCC(buffer, 8), "WEBP", "WEBP form type");
  assert.equal(buffer.readUInt32LE(4) + 8, buffer.length, "RIFF size matches the file");
  const chunks = chunksOf(buffer, 12, buffer.length);
  const vp8x = chunks.find((entry) => entry.id === "VP8X");
  const anim = chunks.find((entry) => entry.id === "ANIM");
  assert(vp8x, "VP8X header chunk");
  assert(anim, "ANIM chunk");
  assert.equal(chunks[0].id, "VP8X", "VP8X comes first");
  assert.equal(chunks[1].id, "ANIM", "ANIM follows the header");
  const flags = vp8x.payload[0];
  const frames = chunks
    .filter((entry) => entry.id === "ANMF")
    .map((entry) => {
      const payload = entry.payload;
      assert(payload.length >= 16, "ANMF keeps its 16-byte frame header");
      const bitstream = chunksOf(payload, 16, payload.length);
      assert(bitstream.length > 0, "ANMF carries a bitstream");
      for (const part of bitstream) {
        assert(
          part.id === "ALPH" || part.id === "VP8 " || part.id === "VP8L",
          `unexpected ANMF payload chunk ${part.id}`,
        );
      }
      return {
        x: readU24(payload, 0),
        y: readU24(payload, 3),
        width: readU24(payload, 6) + 1,
        height: readU24(payload, 9) + 1,
        durationMs: readU24(payload, 12),
        flags: payload[15],
        parts: bitstream.map((part) => part.id),
        sha256: createHash("sha256").update(payload.subarray(16)).digest("hex"),
      };
    });
  return {
    flags,
    animated: Boolean(flags & 0x02),
    alpha: Boolean(flags & 0x10),
    width: readU24(vp8x.payload, 4) + 1,
    height: readU24(vp8x.payload, 7) + 1,
    loop: anim.payload.readUInt16LE(4),
    background: readU24(anim.payload, 0),
    frames,
    totalMs: frames.reduce((sum, frame) => sum + frame.durationMs, 0),
    otherChunks: chunks
      .map((entry) => entry.id)
      .filter((id) => id !== "ANMF"),
  };
}

function makeRoundDelays(total, fps, count) {
  const delays = [];
  for (let index = 0; index < count; index += 1) {
    delays.push(
      Math.round(((index + 1) * 1000) / fps) - Math.round((index * 1000) / fps),
    );
  }
  return delays;
}

let server;
let browser;
try {
  server = await createServer({
    root,
    server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
    logLevel: "error",
  });
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().includes("404 (Not Found)")) {
      errors.push(message.text());
    }
  });
  await page.goto(origin);

  // 1. The encoder itself: 4 frames at 3 fps, opaque, 64×64.
  const synthetic = await page.evaluate(async () => {
    const module = await import("/src/video/codec/webp.ts");
    const fractions = [];
    const blob = await module.encodeWebp({
      size: 64,
      fps: 3,
      frameCount: 4,
      transparent: false,
      quality: 0.8,
      signal: new AbortController().signal,
      progress: (fraction) => fractions.push(fraction),
      draw: (canvas, index) => {
        const context = canvas.getContext("2d");
        context.fillStyle = "#101820";
        context.fillRect(0, 0, 64, 64);
        context.fillStyle = "#e0d0a0";
        context.fillRect(index * 8, 16, 16, 32);
      },
    });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = "";
    for (const byte of bytes) text += String.fromCharCode(byte);
    return { base64: btoa(text), type: blob.type, webp: blob.webp, fractions };
  });
  assert.equal(synthetic.type, "image/webp");
  assert.deepEqual(synthetic.webp, { size: 64, frames: 4, milliseconds: 1333 });
  assert.deepEqual(synthetic.fractions, [0.25, 0.5, 0.75, 1]);

  const syntheticFile = Buffer.from(synthetic.base64, "base64");
  const small = parseWebp(syntheticFile);
  assert.deepEqual(small.otherChunks, ["VP8X", "ANIM"]);
  assert.equal(small.animated, true);
  assert.equal(small.alpha, false);
  assert.equal(small.width, 64);
  assert.equal(small.height, 64);
  assert.equal(small.loop, 0, "loops forever");
  assert.equal(small.background, 0, "transparent background colour");
  assert.equal(small.frames.length, 4);
  assert.deepEqual(
    small.frames.map((frame) => frame.durationMs),
    makeRoundDelays(1333, 3, 4),
    "running-round millisecond delays",
  );
  assert.equal(small.totalMs, 1333);
  for (const frame of small.frames) {
    assert.deepEqual([frame.x, frame.y, frame.width, frame.height], [0, 0, 64, 64]);
    assert.equal(frame.flags, 0, "no blending and no disposal");
  }
  assert.equal(
    new Set(small.frames.map((frame) => frame.sha256)).size,
    4,
    "the moving square changes every frame",
  );
  console.log(
    `PASS synthetic: ${syntheticFile.length} B frames=${small.frames.length} ` +
      `delays=${small.frames.map((frame) => frame.durationMs).join(",")}`,
  );

  // 2. The real editor download: Orbit Wave through the Export Video dialog.
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Help").click();
  await page.locator(".helpList button").filter({ hasText: /Orbit:/ }).click();
  await button("Open Orbit example").click();
  await page.locator('footer .documentName[title="orbit.ron"]').waitFor();
  await page.locator(".stage canvas").waitFor();
  await page.waitForFunction(
    () => document.querySelector('select[aria-label="Clip"]')?.value === "wave",
  );
  await button("Export Video").click();
  const dialog = page.getByRole("dialog", { name: "Export Video" });
  const transparent = dialog.getByLabel("Transparent", { exact: true });
  const limit = dialog.getByLabel("File limit (KB)", { exact: true });
  await dialog.getByLabel("WebP", { exact: true }).check();
  assert.equal(await transparent.isChecked(), false, "WebP keeps the chosen background");

  async function downloadWebp(action) {
    await action();
    const link = dialog.getByRole("link", { name: "Download WebP" });
    await link.or(dialog.getByRole("alert")).first().waitFor({ timeout: 120_000 });
    assert(await link.isVisible(), await dialog.innerText());
    const pending = page.waitForEvent("download");
    await link.click();
    const file = await pending;
    assert.equal(file.suggestedFilename(), "orbit-wave.webp");
    const target = join(dir, "orbit-wave.webp");
    await file.saveAs(target);
    return readFile(target);
  }

  const opaque = await downloadWebp(() => button("Export WebP").click());
  const status = await dialog.getByRole("status").innerText();
  assert.match(status, /Actual WebP: 360×360 · 48 frames · 2\.00 s/);
  const file = parseWebp(opaque);
  assert.equal(file.width, SIZE);
  assert.equal(file.height, SIZE);
  assert.equal(file.animated, true);
  assert.equal(file.alpha, false, "an opaque export carries no alpha flag");
  assert.equal(file.loop, 0, "the animation loops forever");
  assert.equal(file.frames.length, FRAMES, "one frame per reel frame");
  assert.equal(file.totalMs, TOTAL_MS, "48 frames at 24 fps last 2 s");
  assert.deepEqual(
    file.frames.map((frame) => frame.durationMs),
    makeRoundDelays(TOTAL_MS, 24, FRAMES),
    "delays alternate 41/42 ms and sum to 2000",
  );
  for (const frame of file.frames) {
    assert.deepEqual([frame.x, frame.y, frame.width, frame.height], [0, 0, SIZE, SIZE]);
    assert.equal(frame.flags, 0, "each frame replaces the whole canvas");
  }
  // Wave holds a pose for a quarter second, so frames 1..5 repeat frame 0 and
  // frame 6 starts the next pose. Identical drawings must encode to identical
  // bytes; a still animation would keep one digest for all 48 frames.
  for (let index = 1; index < 6; index += 1) {
    assert.equal(file.frames[index].sha256, file.frames[0].sha256, `frame ${index} holds`);
    assert.equal(file.frames[6 + index].sha256, file.frames[6].sha256, `frame ${6 + index} holds`);
  }
  assert.notEqual(file.frames[6].sha256, file.frames[0].sha256, "frame 6 moves");
  assert.notEqual(file.frames[42].sha256, file.frames[36].sha256, "frame 42 moves");
  assert.equal(
    new Set(file.frames.map((frame) => frame.sha256)).size,
    8,
    "8 held poses across 48 frames",
  );

  // Chromium must decode the downloaded file back to the preset size.
  const decoded = await page.evaluate(async (base64) => {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/webp" }));
    return { width: bitmap.width, height: bitmap.height };
  }, opaque.toString("base64"));
  assert.deepEqual(decoded, { width: SIZE, height: SIZE });
  console.log(
    `PASS editor download: ${opaque.length} B frames=${file.frames.length} ` +
      `totalMs=${file.totalMs} poses=${new Set(file.frames.map((f) => f.sha256)).size}`,
  );

  // 3. An unreachable limit still fails cleanly, leaving no download.
  await limit.fill("1");
  await limit.blur();
  await button("Export WebP").click();
  const alert = dialog.getByRole("alert");
  await alert.or(dialog.getByRole("link", { name: "Download WebP" })).first().waitFor({
    timeout: 120_000,
  });
  assert(await alert.isVisible(), await dialog.innerText());
  assert.match(await alert.innerText(), /Cannot fit webp in 1000 bytes/);
  assert.equal(
    await dialog.getByRole("link", { name: "Download WebP" }).count(),
    0,
    "no link for a rejected size",
  );
  console.log(`PASS limit: ${(await alert.innerText()).slice(0, 120)}`);

  // 4. A transparent export sets the alpha flag and keeps an alpha payload.
  await limit.fill("");
  await limit.blur();
  await transparent.check();
  const clear = await downloadWebp(() => button("Export WebP").click());
  const alpha = parseWebp(clear);
  assert.equal(alpha.alpha, true, "transparent WebP sets the alpha flag");
  assert.equal(alpha.frames.length, FRAMES);
  assert.equal(alpha.totalMs, TOTAL_MS);
  assert(
    alpha.frames.every(
      (frame) => frame.parts.includes("ALPH") || frame.parts.includes("VP8L"),
    ),
    "every frame carries an alpha-capable bitstream",
  );
  // Chromium must decode the download with the drawn alpha intact, not just
  // carry an alpha flag: the canvas edge is clear and the rig is not.
  const decodedAlpha = await page.evaluate(async (base64) => {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/webp" }));
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let clear = 0;
    let opaque = 0;
    for (let offset = 3; offset < data.length; offset += 4) {
      if (data[offset] === 0) clear += 1;
      else if (data[offset] === 255) opaque += 1;
    }
    bitmap.close();
    return {
      width: canvas.width,
      height: canvas.height,
      clear,
      opaque,
      cornerAlpha: data[3],
      pixels: data.length / 4,
    };
  }, clear.toString("base64"));
  assert.deepEqual([decodedAlpha.width, decodedAlpha.height], [SIZE, SIZE]);
  assert.equal(decodedAlpha.cornerAlpha, 0, "the decoded corner stays clear");
  assert(decodedAlpha.clear > 0, "some decoded pixels are fully clear");
  assert(decodedAlpha.opaque > 0, "the rig keeps fully opaque pixels");
  console.log(
    `PASS transparent: ${clear.length} B alpha=${alpha.alpha} frames=${alpha.frames.length}` +
      ` decoded clear=${decodedAlpha.clear} opaque=${decodedAlpha.opaque}`
  );

  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  await writeFile(
    join(dir, "video-webp.json"),
    `${JSON.stringify(
      {
        synthetic: {
          bytes: syntheticFile.length,
          frames: small.frames.length,
          delaysMs: small.frames.map((frame) => frame.durationMs),
        },
        opaque: {
          bytes: opaque.length,
          frames: file.frames.length,
          totalMs: file.totalMs,
          poses: new Set(file.frames.map((frame) => frame.sha256)).size,
          delaysMs: [...new Set(file.frames.map((frame) => frame.durationMs))].sort(),
        },
        transparent: {
          bytes: clear.length,
          alpha: alpha.alpha,
          frames: alpha.frames.length,
          decodedAlpha,
        },
      },
      null,
      2,
    )}\n`,
  );
  console.log("Animated WebP export verified");
} finally {
  await browser?.close();
  await server?.close();
}
