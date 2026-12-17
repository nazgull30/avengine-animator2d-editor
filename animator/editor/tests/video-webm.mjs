import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/video-webm.mjs <capture-dir> [dist-dir]");
await mkdir(dir, { recursive: true });

/**
 * EBML reader for the fields this check compares: the track geometry and frame
 * rate, the `Info` duration and every block timestamp. Cluster timestamps plus
 * the block-relative offsets give the presentation timeline a player uses.
 */
function readVint(buffer, offset, keepMarker) {
  const first = buffer[offset];
  assert.notEqual(first, undefined, `ebml: truncated vint at ${offset}`);
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  assert(length <= 8, `ebml: bad vint at ${offset}`);
  let value = keepMarker ? first : first & (mask - 1);
  for (let index = 1; index < length; index += 1) {
    value = value * 256 + buffer[offset + index];
  }
  return { value, length };
}

function readElement(buffer, offset) {
  const id = readVint(buffer, offset, true);
  const size = readVint(buffer, offset + id.length, false);
  const dataStart = offset + id.length + size.length;
  return { id: id.value, size: size.value, dataStart, end: dataStart + size.value };
}

function readChildren(buffer, start, end) {
  const children = [];
  let offset = start;
  while (offset < end) {
    const child = readElement(buffer, offset);
    if (child.end > end) break;
    children.push(child);
    offset = child.end;
  }
  return children;
}

function uintValue(buffer, element) {
  let value = 0;
  for (let index = element.dataStart; index < element.end; index += 1) {
    value = value * 256 + buffer[index];
  }
  return value;
}

function stringValue(buffer, element) {
  return buffer.toString("latin1", element.dataStart, element.end).replace(/\0+$/, "");
}

function parseWebm(buffer) {
  const header = readElement(buffer, 0);
  assert.equal(header.id, 0x1a45dfa3, "EBML header");
  const segment = readElement(buffer, header.end);
  assert.equal(segment.id, 0x18538067, "Segment");
  // An "unknown size" segment reports the all-ones vint; it is not exactly
  // representable, so the file end replaces it.
  const segmentEnd =
    segment.size >= 2 ** 54 ? buffer.length : segment.dataStart + segment.size;
  const top = readChildren(buffer, segment.dataStart, segmentEnd);
  const info = top.find((element) => element.id === 0x1549a966);
  const tracks = top.find((element) => element.id === 0x1654ae6b);
  assert(info, "Info element");
  assert(tracks, "Tracks element");

  const infoFields = readChildren(buffer, info.dataStart, info.end);
  const scale = infoFields.find((element) => element.id === 0x2ad7b1);
  const duration = infoFields.find((element) => element.id === 0x4489);
  const timestampScale = scale ? uintValue(buffer, scale) : 1_000_000;
  assert(duration, "Info Duration element");

  const trackEntries = readChildren(buffer, tracks.dataStart, tracks.end).filter(
    (element) => element.id === 0xae,
  );
  assert.equal(trackEntries.length, 1, "one track entry");
  const track = readChildren(buffer, trackEntries[0].dataStart, trackEntries[0].end);
  const codecId = track.find((element) => element.id === 0x86);
  const defaultDuration = track.find((element) => element.id === 0x23e383);
  const video = track.find((element) => element.id === 0xe0);
  assert(codecId, "CodecID");
  assert(defaultDuration, "DefaultDuration");
  assert(video, "Video element");
  const videoFields = readChildren(buffer, video.dataStart, video.end);
  const pixelWidth = videoFields.find((element) => element.id === 0xb0);
  const pixelHeight = videoFields.find((element) => element.id === 0xba);
  const alphaMode = videoFields.find((element) => element.id === 0x53c0);
  assert(pixelWidth && pixelHeight, "pixel size");

  const blocks = [];
  for (const cluster of top.filter((element) => element.id === 0x1f43b675)) {
    const fields = readChildren(buffer, cluster.dataStart, cluster.end);
    const timestamp = fields.find((element) => element.id === 0xe7);
    const clusterMs = timestamp ? uintValue(buffer, timestamp) : 0;
    for (const field of fields) {
      let block = field;
      let additions = null;
      if (field.id === 0xa0) {
        const group = readChildren(buffer, field.dataStart, field.end);
        block = group.find((element) => element.id === 0xa1);
        additions = group.find((element) => element.id === 0x75a1);
      } else if (field.id !== 0xa3) {
        continue;
      }
      if (!block) continue;
      blocks.push({
        timestampMs: clusterMs + buffer.readInt16BE(block.dataStart + 1),
        key: (buffer[block.dataStart + 3] & 0x80) !== 0,
        alpha: additions !== null,
      });
    }
  }
  return {
    codecId: stringValue(buffer, codecId),
    width: uintValue(buffer, pixelWidth),
    height: uintValue(buffer, pixelHeight),
    alphaMode: alphaMode ? uintValue(buffer, alphaMode) : 0,
    defaultDurationNs: uintValue(buffer, defaultDuration),
    timestampScale,
    // `Duration` is a float in TimestampScale units, which this writer sets to
    // milliseconds.
    durationMs:
      buffer.readDoubleBE(duration.dataStart) * timestampScale * 1e-6,
    blocks,
  };
}

/** Presentation times in milliseconds, as a player reads them. */
function timestamps(container) {
  return container.blocks.map((block) => block.timestampMs);
}

/**
 * The two frame durations a rounded microsecond timestamp can produce: at
 * 30 fps the encoder steps by 33,333 µs, so rounding to milliseconds alternates
 * 33 and 34 instead of storing a fraction.
 */
function cadence(fps) {
  const step = Math.round(1_000_000 / fps) / 1000;
  return [Math.floor(step), Math.ceil(step)];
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
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto(server.resolvedUrls.local[0]);
  await button("Help").click();
  await page.locator(".helpList button").filter({ hasText: /Orbit:/ }).click();
  await button("Open Orbit example").click();
  await page.locator('footer .documentName[title="orbit.ron"]').waitFor();
  await page.locator(".stage canvas").waitFor();
  await button("Export Video").click();
  const dialog = page.getByRole("dialog", { name: "Export Video" });
  const field = (name) =>
    ["Clip", "Preset", "Skin"].includes(name)
      ? dialog.getByRole("combobox", { name, exact: true })
      : dialog.getByLabel(name, { exact: true });
  await field("WebM").check();

  async function saveExport(tag) {
    await button("Export WebM").click();
    const link = dialog.getByRole("link", { name: "Download WebM" });
    await link.or(dialog.getByRole("alert")).first().waitFor({ timeout: 90000 });
    assert(await link.isVisible(), await dialog.innerText());
    const download = page.waitForEvent("download");
    await link.click();
    const file = await download;
    assert.match(file.suggestedFilename(), /\.webm$/);
    const path = `${dir}/${tag}-${file.suggestedFilename()}`;
    await file.saveAs(path);
    const data = await readFile(path);
    assert(data.length > 0);
    const status = await dialog.getByRole("status").innerText();
    assert(
      status.includes(`${(data.length / 1000).toFixed(3)} KB`),
      `status reports the downloaded size: ${status}`,
    );
    // WebM never reduces its frame rate to fit a limit, so unlike GIF the
    // status carries no second "actual" line.
    assert(!status.includes("Actual GIF"), status);
    const playback = await link.evaluate(async (anchor) => {
      const blob = await (await fetch(anchor.href)).blob();
      const url = URL.createObjectURL(blob);
      const video = document.createElement("video");
      video.muted = true;
      video.preload = "auto";
      video.src = url;
      try {
        await new Promise((resolve, reject) => {
          video.onloadedmetadata = resolve;
          video.onerror = () =>
            reject(Error(String(video.error?.message ?? "video load failed")));
        });
        const metadata = {
          duration: video.duration,
          width: video.videoWidth,
          height: video.videoHeight,
          seekableEnd: video.seekable.length ? video.seekable.end(0) : 0,
        };
        // Poll the seek instead of waiting on one event: a blob-backed load
        // may fire `seeked` before or after the listener attaches.
        const target = Math.min(1, video.duration / 2);
        video.currentTime = target;
        for (let poll = 0; poll < 100; poll += 1) {
          if (Math.abs(video.currentTime - target) < 0.05) break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        if (Math.abs(video.currentTime - target) >= 0.05) {
          throw Error(`seek stuck at ${video.currentTime}`);
        }
        return { ...metadata, seekedTo: video.currentTime };
      } finally {
        URL.revokeObjectURL(url);
      }
    });
    return { data, status, playback, path };
  }

  for (const [preset, size, fps, frameCount] of [
    ["compact", 360, 24, 48],
    ["standard", 512, 30, 60],
    ["high", 720, 60, 120],
  ]) {
    await field("Preset").selectOption(preset);
    const { data, playback, path } = await saveExport(preset);
    const container = parseWebm(data);
    // Geometry and frame rate are declared once in the track header, so a
    // wrong preset or a defaulted rate would surface here.
    assert.equal(container.width, size, `${preset} PixelWidth`);
    assert.equal(container.height, size, `${preset} PixelHeight`);
    assert.equal(container.timestampScale, 1_000_000, `${preset} TimestampScale`);
    assert.equal(
      container.defaultDurationNs,
      Math.round(1e9 / fps),
      `${preset} DefaultDuration`,
    );
    assert.equal(container.blocks.length, frameCount, `${preset} block count`);
    assert(timestamps(container)[0] === 0, `${preset} starts at 0 ms`);
    const last = timestamps(container).at(-1);
    assert.equal(
      last,
      Math.round(((frameCount - 1) * Math.round(1_000_000 / fps)) / 1000),
      `${preset} last presentation time`,
    );
    // The container states 2 s and the block timeline spans exactly 2 s of
    // frame steps; measured from the times, the rate is the preset's.
    assert(Math.abs(container.durationMs - 2000) < 0.5, `${preset} Duration`);
    const deltas = new Set(
      timestamps(container).slice(1).map((time, index) => time - timestamps(container)[index]),
    );
    assert.deepEqual(
      [...deltas].sort((a, b) => a - b),
      cadence(fps),
      `${preset} block cadence`,
    );
    const measuredFps = ((frameCount - 1) * 1000) / last;
    assert(
      Math.abs(measuredFps - fps) < fps * 0.01,
      `${preset} measured ${measuredFps.toFixed(3)} fps`,
    );
    assert(container.blocks[0].key, `${preset} starts with a keyframe`);
    assert.equal(container.alphaMode, 0, `${preset} is opaque`);
    assert(container.blocks.every((block) => !block.alpha), `${preset} has no alpha`);
    assert.equal(container.codecId, "V_VP9", `${preset} codec`);
    // Chromium reads the same geometry and the same 2 s length.
    assert.equal(playback.width, size, `${preset} playback width`);
    assert.equal(playback.height, size, `${preset} playback height`);
    assert(
      Math.abs(playback.duration - 2) < 0.05,
      `${preset} playback duration ${playback.duration}`,
    );
    assert(playback.seekedTo > 0 && playback.seekedTo < 2, `${preset} seek`);
    assert(
      Math.abs(playback.seekableEnd - 2) < 0.05,
      `${preset} seekable end ${playback.seekableEnd}`,
    );
    const keyframes = container.blocks.filter((block) => block.key).length;
    assert.equal(
      keyframes,
      1 + Math.floor((frameCount - 1) / fps),
      `${preset} keyframe interval`,
    );
    console.log(
      path,
      `${data.length} B ${container.width}×${container.height} ${frameCount} frames`,
      `deltas=${[...deltas].sort((a, b) => a - b).join("/")}ms`,
      `fps=${measuredFps.toFixed(2)} duration=${container.durationMs}ms` +
        ` playback=${playback.duration}s`,
    );
  }

  // Repeats multiply the timeline: three passes of the 2 s clip last 6 s and
  // carry 144 frames at the Compact rate.
  await field("Preset").selectOption("compact");
  await field("Repeats per clip").fill("3");
  {
    const { data, playback, path } = await saveExport("repeat3");
    const container = parseWebm(data);
    assert.equal(container.width, 360, "repeat width");
    assert.equal(container.blocks.length, 144, "repeat frame count");
    assert.equal(container.defaultDurationNs, Math.round(1e9 / 24), "repeat rate");
    assert(Math.abs(container.durationMs - 6000) < 0.5, "repeat Duration");
    assert.equal(timestamps(container).at(-1), 5958, "repeat last timestamp");
    assert(Math.abs(playback.duration - 6) < 0.05, "repeat playback duration");
    console.log(path, `${data.length} B 360×360 144 frames duration=6000ms`);
  }
  await field("Repeats per clip").fill("1");

  // Transparent WebM keeps VP8 with `AlphaMode = 1` and one alpha block per
  // frame, at the same size, rate and duration as the opaque export.
  await field("Transparent").check();
  {
    const { data, playback, path } = await saveExport("transparent");
    const container = parseWebm(data);
    assert.equal(container.width, 360, "transparent width");
    assert.equal(container.height, 360, "transparent height");
    assert.equal(container.codecId, "V_VP8", "transparent codec");
    assert.equal(container.alphaMode, 1, "transparent AlphaMode");
    assert.equal(container.blocks.length, 48, "transparent frame count");
    assert.deepEqual(
      [
        ...new Set(
          timestamps(container)
            .slice(1)
            .map((time, index) => time - timestamps(container)[index]),
        ),
      ].sort((a, b) => a - b),
      cadence(24),
      "transparent block cadence",
    );
    assert(container.blocks.every((block) => block.alpha), "transparent alpha blocks");
    assert.equal(container.defaultDurationNs, Math.round(1e9 / 24), "transparent rate");
    assert(Math.abs(container.durationMs - 2000) < 0.5, "transparent Duration");
    assert.equal(playback.width, 360, "transparent playback width");
    assert.equal(playback.height, 360, "transparent playback height");
    assert(Math.abs(playback.duration - 2) < 0.05, "transparent playback duration");
    // Chromium must present the download's alpha channel, not only store an
    // alpha track: the canvas edge stays clear and the rig stays opaque.
    const decodedAlpha = await page.evaluate(async (base64) => {
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "video/webm" }));
      const video = document.createElement("video");
      video.muted = true;
      video.preload = "auto";
      await new Promise((resolve, reject) => {
        video.onloadeddata = resolve;
        video.onerror = () =>
          reject(Error(String(video.error?.message ?? "video load failed")));
        video.src = url;
      });
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
      const read = (background) => {
        ctx.fillStyle = `rgb(${background}, ${background}, ${background})`;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      };
      const black = read(0);
      const white = read(255);
      // c_black = fg*a and c_white = fg*a + 255*(1-a), so two backgrounds
      // solve alpha without knowing the foreground colour.
      const solved = (offset) => {
        let sum = 0;
        for (let channel = 0; channel < 3; channel += 1) {
          sum += (255 - (white[offset + channel] - black[offset + channel])) / 255;
        }
        return (sum / 3) * 255;
      };
      let clear = 0;
      let opaque = 0;
      for (let offset = 0; offset < black.length; offset += 4) {
        const alpha = solved(offset);
        if (alpha <= 8) clear += 1;
        else if (alpha >= 247) opaque += 1;
      }
      video.pause();
      URL.revokeObjectURL(url);
      return {
        width: canvas.width,
        height: canvas.height,
        clear,
        opaque,
        cornerAlpha: solved(0),
      };
    }, data.toString("base64"));
    assert.deepEqual([decodedAlpha.width, decodedAlpha.height], [360, 360]);
    assert(
      decodedAlpha.cornerAlpha <= 8,
      `transparent corner alpha ${decodedAlpha.cornerAlpha.toFixed(1)}`
    );
    assert(decodedAlpha.clear > 0, "some presented pixels stay clear");
    assert(decodedAlpha.opaque > 0, "the rig keeps fully opaque pixels");
    console.log(
      path,
      `${data.length} B 360×360 48 frames alphaMode=1 duration=2000ms` +
        ` decoded clear=${decodedAlpha.clear} opaque=${decodedAlpha.opaque}`
    );
  }

  assert.deepEqual(errors, []);
  console.log("WebM download metadata verified");
} finally {
  await browser?.close();
  await server.close();
}
