// Isolated harness for src/video/encode.ts: synthetic Canvas2D frames are
// encoded in a temporary local Vite server, then the produced files are checked
// purely with numeric container metadata (no pixels, no vision, no uploads).
//
//   NODE_PATH=... CHROMIUM_PATH=... [AVENGINE_ANIMATOR_H264_DECODE=...] \
//     node tests/video-codec.mjs [out-dir]
//
// H.264 playback is probed explicitly. When the browser advertises no H.264
// decoder, the produced MP4 is still required to pass its container checks and
// is decoded by a native AVFoundation binary instead of being skipped. That
// helper is only ever taken from AVENGINE_ANIMATOR_H264_DECODE; nothing inside
// the output folder is executed automatically.
//
// On macOS, build the helper with the MP4 harness and pass its path explicitly:
//
//   node tests/video-mp4.mjs <helper-dir>
//   NODE_PATH=... CHROMIUM_PATH=... \
//     AVENGINE_ANIMATOR_H264_DECODE=<helper-dir>/decode-full \
//     node tests/video-codec.mjs <out-dir>
//
// `video-mp4.mjs <helper-dir>` writes `decode-full.m` there and compiles it with
// clang against AVFoundation/AppKit (override with MP4_AVFOUNDATION=0 to skip
// the native part there, which is not enough for this suite when the browser
// cannot decode H.264).
import { execFileSync } from "node:child_process";
import { createServer } from "vite";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");

// An explicit out-dir is honoured; otherwise a fresh private directory keeps the
// harness portable instead of relying on a fixed machine path.
const outDir =
  process.argv[2] ??
  (await mkdtemp(join(tmpdir(), "animator-videocodec-evidence-")));
const root = fileURLToPath(new URL("../", import.meta.url));
await mkdir(outDir, { recursive: true });

// The native decoder comes only from the explicit environment variable; a
// `decode-full` that happens to sit in the output folder is never executed.
const H264_DECODE = process.env.AVENGINE_ANIMATOR_H264_DECODE?.trim() || null;

/** Decode a produced H.264 file with the native AVFoundation helper. */
function decodeH264Native(filePath) {
  if (!H264_DECODE) {
    throw Error(
      "no AVFoundation decoder: set AVENGINE_ANIMATOR_H264_DECODE to the decode-full binary",
    );
  }
  const stdout = execFileSync(H264_DECODE, [filePath], { encoding: "utf8" });
  const line = stdout
    .trim()
    .split("\n")
    .filter((entry) => entry.trim().startsWith("{"))
    .at(-1);
  if (!line) throw Error(`decoder printed no JSON for ${filePath}`);
  return JSON.parse(line);
}

const results = [];
function pass(name, detail) {
  results.push({ name, status: "pass", detail });
  console.log(`PASS ${name}: ${detail}`);
}
function fail(name, error) {
  results.push({ name, status: "fail", detail: String(error?.message ?? error) });
  throw new Error(`${name}: ${error?.message ?? error}`);
}

// ---------------------------------------------------------------------------
// Numeric container parsers (MP4 boxes, WebM EBML, GIF blocks)
// ---------------------------------------------------------------------------

function readBoxes(buffer, start = 0, end = buffer.length) {
  const boxes = [];
  let offset = start;
  while (offset + 8 <= end) {
    let size = buffer.readUInt32BE(offset);
    const type = buffer.toString("latin1", offset + 4, offset + 8);
    let header = 8;
    if (size === 1) {
      size = Number(buffer.readBigUInt64BE(offset + 8));
      header = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < header || offset + size > end) break;
    boxes.push({ type, start: offset, body: offset + header, end: offset + size });
    offset += size;
  }
  return boxes;
}

function findBox(buffer, boxes, path) {
  const [head, ...rest] = path;
  for (const box of boxes) {
    if (box.type !== head) continue;
    if (rest.length === 0) return box;
    return findBox(buffer, readBoxes(buffer, box.body, box.end), rest);
  }
  return null;
}

function parseMp4(buffer) {
  const top = readBoxes(buffer);
  const ftyp = top.find((box) => box.type === "ftyp");
  const moov = top.find((box) => box.type === "moov");
  if (!moov) throw Error("mp4: missing moov box");
  const moovBoxes = readBoxes(buffer, moov.body, moov.end);
  const traks = moovBoxes.filter((box) => box.type === "trak");
  if (traks.length !== 1) throw Error(`mp4: expected 1 track, found ${traks.length}`);
  const trak = readBoxes(buffer, traks[0].body, traks[0].end);
  const tkhd = trak.find((box) => box.type === "tkhd");
  const mdia = trak.find((box) => box.type === "mdia");
  const mdiaBoxes = readBoxes(buffer, mdia.body, mdia.end);
  const mdhd = mdiaBoxes.find((box) => box.type === "mdhd");
  const hdlr = mdiaBoxes.find((box) => box.type === "hdlr");
  const minf = mdiaBoxes.find((box) => box.type === "minf");
  const stbl = readBoxes(
    buffer,
    readBoxes(buffer, minf.body, minf.end).find((box) => box.type === "stbl").body,
    readBoxes(buffer, minf.body, minf.end).find((box) => box.type === "stbl").end,
  );
  const stsd = stbl.find((box) => box.type === "stsd");
  const stsdEntry = readBoxes(buffer, stsd.body + 8, stsd.end)[0];
  const stts = stbl.find((box) => box.type === "stts");
  let samples = 0;
  let ticks = 0;
  const sttsEntries = buffer.readUInt32BE(stts.body + 4);
  for (let index = 0; index < sttsEntries; index += 1) {
    const base = stts.body + 8 + index * 8;
    const count = buffer.readUInt32BE(base);
    samples += count;
    ticks += count * buffer.readUInt32BE(base + 4);
  }
  // Version 1 tables use 64-bit fields; this encoder writes version 0.
  const timescale = buffer.readUInt32BE(mdhd.body + 12);
  const duration = buffer.readUInt32BE(mdhd.body + 16);
  void ticks;
  const width = buffer.readUInt32BE(tkhd.body + 76) / 65536;
  const height = buffer.readUInt32BE(tkhd.body + 80) / 65536;
  const handler = buffer.toString("latin1", hdlr.body + 8, hdlr.body + 12);
  return {
    brand: ftyp ? buffer.toString("latin1", ftyp.body, ftyp.body + 4) : null,
    codec: stsdEntry.type,
    handler,
    samples,
    timescale,
    durationS: timescale ? duration / timescale : 0,
    width: Math.round(width),
    height: Math.round(height),
  };
}

function readVint(buffer, offset, keepMarker) {
  const first = buffer[offset];
  if (first === undefined) throw Error("ebml: truncated vint");
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8) throw Error("ebml: bad vint");
  let value = keepMarker ? first : first & (mask - 1);
  for (let index = 1; index < length; index += 1) {
    value = value * 256 + buffer[offset + index];
  }
  return { value, length };
}

function readEbmlElement(buffer, offset) {
  const id = readVint(buffer, offset, true);
  const size = readVint(buffer, offset + id.length, false);
  const dataStart = offset + id.length + size.length;
  return {
    id: id.value,
    size: size.value,
    dataStart,
    end: dataStart + size.value,
  };
}

const EBML_MASTER = new Set([0x18538067, 0x1549a966, 0x1654ae6b, 0xae, 0xe0, 0x1f43b675, 0xa0]);

function readEbmlChildren(buffer, start, end) {
  const children = [];
  let offset = start;
  while (offset < end) {
    const element = readEbmlElement(buffer, offset);
    if (element.end > end) break;
    children.push(element);
    offset = element.end;
  }
  return children;
}

function ebmlUint(buffer, element) {
  let value = 0;
  for (let index = element.dataStart; index < element.end; index += 1) {
    value = value * 256 + buffer[index];
  }
  return value;
}

function ebmlString(buffer, element) {
  return buffer.toString("latin1", element.dataStart, element.end).replace(/\0+$/, "");
}

function parseWebm(buffer) {
  const header = readEbmlElement(buffer, 0);
  if (header.id !== 0x1a45dfa3) throw Error("webm: missing EBML header");
  const segment = readEbmlElement(buffer, header.end);
  if (segment.id !== 0x18538067) throw Error("webm: missing Segment");
  // "Unknown size" segments report the all-ones vint (2^56 - 1) as their size;
  // it is not exactly representable as a double, so compare a coarse bound.
  const segmentEnd =
    segment.size >= 2 ** 54 ? buffer.length : segment.dataStart + segment.size;
  const children = readEbmlChildren(buffer, segment.dataStart, segmentEnd);

  const info = children.find((element) => element.id === 0x1549a966);
  const tracks = children.find((element) => element.id === 0x1654ae6b);
  const clusters = children.filter((element) => element.id === 0x1f43b675);
  if (!info || !tracks) throw Error("webm: missing Info or Tracks");

  const infoFields = readEbmlChildren(buffer, info.dataStart, info.end);
  const scale = infoFields.find((element) => element.id === 0x2ad7b1);
  const duration = infoFields.find((element) => element.id === 0x4489);
  const timestampScale = scale ? ebmlUint(buffer, scale) : 1_000_000;
  const durationS = duration
    ? buffer.readDoubleBE(duration.dataStart) * timestampScale * 1e-9
    : 0;

  const trackFields = readEbmlChildren(
    buffer,
    tracks.dataStart,
    tracks.end,
  ).filter((element) => element.id === 0xae);
  if (trackFields.length !== 1) throw Error(`webm: expected 1 track, got ${trackFields.length}`);
  const track = readEbmlChildren(buffer, trackFields[0].dataStart, trackFields[0].end);
  const type = track.find((element) => element.id === 0x83);
  const codecId = track.find((element) => element.id === 0x86);
  const video = track.find((element) => element.id === 0xe0);
  if (!type || !codecId || !video) throw Error("webm: incomplete TrackEntry");
  const videoFields = readEbmlChildren(buffer, video.dataStart, video.end);
  const pixelWidth = videoFields.find((element) => element.id === 0xb0);
  const pixelHeight = videoFields.find((element) => element.id === 0xba);
  const alphaMode = videoFields.find((element) => element.id === 0x53c0);

  let frames = 0;
  let keyFrames = 0;
  let alphaFrames = 0;
  let blockGroups = 0;
  let referenceBlocks = 0;
  const colourPayloads = [];
  const alphaPayloads = [];
  for (const cluster of clusters) {
    for (const block of readEbmlChildren(buffer, cluster.dataStart, cluster.end)) {
      let blockElement = block;
      let additions = null;
      if (block.id === 0xa0) {
        blockGroups += 1;
        const groupFields = readEbmlChildren(buffer, block.dataStart, block.end);
        blockElement = groupFields.find((element) => element.id === 0xa1);
        additions = groupFields.find((element) => element.id === 0x75a1);
        // A BlockGroup marks a random access point by omitting ReferenceBlock.
        if (groupFields.some((element) => element.id === 0xfb)) referenceBlocks += 1;
        if (!blockElement) continue;
      } else if (block.id !== 0xa3) {
        continue;
      }
      frames += 1;
      const flags = buffer[blockElement.dataStart + 3];
      if (flags & 0x80) keyFrames += 1;
      colourPayloads.push(
        buffer.subarray(blockElement.dataStart + 4, blockElement.end),
      );
      if (additions) {
        const more = readEbmlChildren(buffer, additions.dataStart, additions.end).find(
          (element) => element.id === 0xa6,
        );
        if (more) {
          const moreFields = readEbmlChildren(buffer, more.dataStart, more.end);
          const addId = moreFields.find((element) => element.id === 0xee);
          const additional = moreFields.find((element) => element.id === 0xa5);
          if (addId && additional && ebmlUint(buffer, addId) === 1) {
            alphaFrames += 1;
            alphaPayloads.push(
              buffer.subarray(additional.dataStart, additional.end),
            );
          }
        }
      }
    }
  }
  return {
    codecId: ebmlString(buffer, codecId),
    trackType: ebmlUint(buffer, type),
    width: pixelWidth ? ebmlUint(buffer, pixelWidth) : 0,
    height: pixelHeight ? ebmlUint(buffer, pixelHeight) : 0,
    alphaMode: alphaMode ? ebmlUint(buffer, alphaMode) : 0,
    timestampScale,
    durationS,
    frames,
    keyFrames,
    alphaFrames,
    blockGroups,
    referenceBlocks,
    colourPayloads,
    alphaPayloads,
  };
}

function parseGif(buffer) {
  const signature = buffer.toString("latin1", 0, 6);
  if (signature !== "GIF89a" && signature !== "GIF87a") {
    throw Error(`gif: bad signature ${JSON.stringify(signature)}`);
  }
  const width = buffer.readUInt16LE(6);
  const height = buffer.readUInt16LE(8);
  const flags = buffer[10];
  let offset = 13;
  if (flags & 0x80) offset += 3 * 2 ** ((flags & 0x07) + 1);
  let loops = null;
  let frames = 0;
  let transparentFrames = 0;
  const delays = [];
  let trailer = false;
  const skipSubBlocks = () => {
    while (offset < buffer.length && buffer[offset] !== 0) offset += 1 + buffer[offset];
    offset += 1;
  };
  let steps = 0;
  while (offset < buffer.length) {
    if (steps++ > buffer.length) throw Error("gif: parser did not advance");
    const marker = buffer[offset];
    if (marker === 0x3b) {
      trailer = true;
      break;
    }
    if (marker === 0x21) {
      const label = buffer[offset + 1];
      offset += 2;
      if (label === 0xf9) {
        const size = buffer[offset];
        const packed = buffer[offset + 1];
        const delay = buffer.readUInt16LE(offset + 2);
        if (packed & 0x01) transparentFrames += 1;
        delays.push(delay * 10);
        offset += 1 + size;
        skipSubBlocks();
        continue;
      }
      if (label === 0xff) {
        const size = buffer[offset];
        const app = buffer.toString("latin1", offset + 1, offset + 1 + size);
        offset += 1 + size;
        while (offset < buffer.length && buffer[offset] !== 0) {
          const blockSize = buffer[offset];
          if (app.startsWith("NETSCAPE") && blockSize >= 3) {
            loops = buffer.readUInt16LE(offset + 2);
          }
          offset += 1 + blockSize;
        }
        offset += 1;
        continue;
      }
      offset += 1 + buffer[offset];
      skipSubBlocks();
      continue;
    }
    if (marker === 0x2c) {
      frames += 1;
      const packed = buffer[offset + 9];
      const tableSize = packed & 0x80 ? 3 * 2 ** ((packed & 0x07) + 1) : 0;
      offset += 10 + tableSize;
      offset += 1; // LZW minimum code size
      skipSubBlocks();
      continue;
    }
    throw Error(`gif: unexpected block 0x${marker.toString(16)} at ${offset}`);
  }
  return {
    signature,
    width,
    height,
    loops,
    frames,
    transparentFrames,
    delays,
    trailer,
  };
}

// ---------------------------------------------------------------------------
// Browser scenarios
// ---------------------------------------------------------------------------

const scenarios = [
  {
    name: "mp4-opaque-360p24",
    format: "mp4",
    size: 360,
    fps: 24,
    frameCount: 12,
    transparent: false,
  },
  {
    name: "webm-opaque-512p30",
    format: "webm",
    size: 512,
    fps: 30,
    frameCount: 15,
    transparent: false,
  },
  {
    name: "webm-alpha-360p24",
    format: "webm",
    size: 360,
    fps: 24,
    frameCount: 8,
    transparent: true,
  },
  {
    name: "webm-alpha-512p30-48f",
    format: "webm",
    size: 512,
    fps: 30,
    frameCount: 48,
    transparent: true,
  },
  {
    name: "gif-alpha-128p10",
    format: "gif",
    size: 128,
    fps: 10,
    frameCount: 6,
    transparent: true,
  },
  {
    name: "webm-cap-256k",
    format: "webm",
    size: 360,
    fps: 24,
    frameCount: 24,
    transparent: false,
    maxBytes: 262_144,
  },
];

/** Draws deterministic synthetic frames: gradient, moving bar, rotating disc. */
const drawSource = `
  (canvas, index, transparent) => {
    const ctx = canvas.getContext("2d");
    const size = canvas.width;
    ctx.clearRect(0, 0, size, size);
    if (!transparent) {
      const bg = ctx.createLinearGradient(0, 0, size, size);
      bg.addColorStop(0, "#102040");
      bg.addColorStop(1, "#e0d0a0");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, size, size);
    }
    const phase = index / 8;
    ctx.fillStyle = transparent ? "#40e0a0" : "#f03060";
    ctx.fillRect((size * 0.1) + (size * 0.5 * Math.abs(Math.sin(phase))), size * 0.6, size * 0.2, size * 0.15);
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(size * 0.5, size * 0.4, size * (0.08 + 0.04 * Math.sin(phase * 2)), 0, Math.PI * 2);
    ctx.fill();
    if (transparent) {
      ctx.clearRect(size * 0.7, size * 0.1, size * 0.25, size * 0.25);
    }
  }
`;

const server = await createServer({
  root,
  server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
  logLevel: "error",
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const source = message.location()?.url ?? "unknown";
    // A full Chromium build fetches /favicon.ico on its own; it is browser
    // chrome, not the encoder, and page.route cannot intercept it.
    if (source.endsWith("/favicon.ico")) return;
    pageErrors.push(`${message.text()} (${source})`);
  });
  await page.route("**/video-codec.html", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
  );
  await page.goto(server.resolvedUrls.local[0] + "video-codec.html");

  const capabilities = await page.evaluate(async () => {
    if (typeof VideoEncoder === "undefined") return { webcodecs: false };
    const probes = {};
    for (const codec of [
      "avc1.42E01E",
      "avc1.640028",
      "av01.0.04M.08",
      "vp8",
      "vp09.00.10.08",
    ]) {
      try {
        const result = await VideoEncoder.isConfigSupported({
          codec,
          width: 512,
          height: 512,
          bitrate: 1_000_000,
          framerate: 30,
        });
        probes[codec] = Boolean(result.supported);
      } catch {
        probes[codec] = false;
      }
    }
    return { webcodecs: true, probes };
  });

  const hasH264 = Boolean(capabilities.probes && capabilities.probes["avc1.42E01E"]);

  // A separate, explicit decode probe: WebCodecs encoding support says nothing
  // about whether the browser can play an H.264 file back.
  const h264Decode = await page.evaluate(() => {
    const probe = document.createElement("video");
    const canPlay = (type) => probe.canPlayType(type);
    const mse = (type) =>
      typeof MediaSource === "function" && MediaSource.isTypeSupported(type);
    const advertised = {
      avc1Baseline: canPlay('video/mp4; codecs="avc1.42E01E"'),
      avc1High: canPlay('video/mp4; codecs="avc1.640028"'),
      mp4Container: canPlay("video/mp4"),
      vp9: canPlay('video/webm; codecs="vp9"'),
      avc1Mse: mse('video/mp4; codecs="avc1.42E01E"'),
    };
    return {
      advertised,
      supported:
        advertised.avc1Baseline !== "" ||
        advertised.avc1High !== "" ||
        advertised.avc1Mse,
    };
  });
  // AVENGINE_ANIMATOR_H264_DECODE_PROBE=supported|unsupported overrides the
  // browser probe, so the advertised-support hard-failure path can be proven on
  // a build that has no H.264 decoder.
  const probeOverride = process.env.AVENGINE_ANIMATOR_H264_DECODE_PROBE;
  if (probeOverride === "supported" || probeOverride === "unsupported") {
    h264Decode.supported = probeOverride === "supported";
    h264Decode.overridden = probeOverride;
  }
  console.log(
    `INFO h264-playback: ${h264Decode.supported ? "advertised" : "unsupported"} ` +
      `${JSON.stringify(h264Decode.advertised)}`,
  );

  for (const scenario of scenarios) {
    if (scenario.format === "mp4" && !hasH264) {
      // MP4 is owned by another slice and only accepts H.264; this browser has
      // no H.264 encoder, so record the environment gap instead of a failure.
      results.push({
        name: scenario.name,
        status: "skipped",
        detail: "no H.264 encoder in this Chromium",
      });
      console.log(`SKIP ${scenario.name}: no H.264 encoder in this Chromium`);
      continue;
    }
    const started = Date.now();
    const outcome = await page.evaluate(
      async ({ scenario, drawSource }) => {
        const module = await import(
          new URL("/src/video/encode.ts", location.origin).href
        );
        // eslint-disable-next-line no-new-func
        const drawImpl = eval(drawSource);
        const canvasProbe = document.createElement("canvas");
        let drawCalls = 0;
        const fractions = [];
        const blob = await module.encodeVideo({
          format: scenario.format,
          size: scenario.size,
          fps: scenario.fps,
          frameCount: scenario.frameCount,
          transparent: scenario.transparent,
          maxBytes: scenario.maxBytes,
          signal: new AbortController().signal,
          progress: (value) => fractions.push(value),
          draw: (canvas, index) => {
            drawCalls += 1;
            if (canvas.width !== scenario.size) throw Error("wrong canvas width");
            drawImpl(canvas, index, scenario.transparent);
          },
        });
        void canvasProbe;
        // Full-file playback: the browser's own demuxer and decoders must accept
        // the file, present every frame and report no media error.
        let playback = null;
        if (scenario.format !== "gif") {
          const url = URL.createObjectURL(blob);
          playback = await new Promise((resolve) => {
            const video = document.createElement("video");
            video.muted = true;
            video.playsInline = true;
            video.preload = "auto";
            const mediaErrors = [];
            const presented = [];
            const finish = (reason) => {
              const result = {
                reason,
                mediaErrors,
                presented: presented.length,
                uniqueFrames: new Set(presented).size,
                duration: Number.isFinite(video.duration) ? Number(video.duration) : null,
                width: video.videoWidth,
                height: video.videoHeight,
              };
              video.pause();
              URL.revokeObjectURL(url);
              resolve(result);
            };
            video.addEventListener("error", () => {
              mediaErrors.push({ code: video.error?.code ?? null, message: video.error?.message ?? "" });
              finish("error");
            });
            video.addEventListener("ended", () => finish("ended"));
            const onFrame = (_now, meta) => {
              presented.push(Number(meta.mediaTime.toFixed(3)));
              video.requestVideoFrameCallback(onFrame);
            };
            video.requestVideoFrameCallback(onFrame);
            video.addEventListener("loadeddata", () => {
              const timer = setTimeout(() => finish("play-timeout"), 20000);
              video.addEventListener("ended", () => clearTimeout(timer));
              video.play().catch((error) => {
                mediaErrors.push({ code: null, message: `play:${error.name}` });
                clearTimeout(timer);
                finish("play-rejected");
              });
            });
            setTimeout(() => finish("load-timeout"), 20000);
            video.src = url;
          });
        }
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = "";
        const chunk = 0x8000;
        for (let offset = 0; offset < bytes.length; offset += chunk) {
          binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
        }
        return {
          base64: btoa(binary),
          type: blob.type,
          size: bytes.length,
          drawCalls,
          fractions,
          playback,
        };
      },
      { scenario, drawSource },
    );

    const buffer = Buffer.from(outcome.base64, "base64");
    await writeFile(join(outDir, `${scenario.name}.${scenario.format}`), buffer);
    const sha256 = createHash("sha256").update(buffer).digest("hex");
    const info = { ...scenario, bytes: buffer.length, sha256, elapsedMs: Date.now() - started };

    // GIF may sample frames for a palette pass, so only require full coverage there.
    if (scenario.format === "gif") {
      if (outcome.drawCalls < scenario.frameCount) {
        fail(scenario.name, `draw() called ${outcome.drawCalls} times`);
      }
    } else if (outcome.drawCalls !== scenario.frameCount) {
      fail(scenario.name, `draw() called ${outcome.drawCalls} times`);
    }
    if (outcome.fractions.length === 0) fail(scenario.name, "no progress reported");
    const sorted = [...outcome.fractions].every(
      (value, index) => index === 0 || value >= outcome.fractions[index - 1],
    );
    if (!sorted) fail(scenario.name, "progress fractions are not monotonic");
    if (Math.abs(outcome.fractions.at(-1) - 1) > 1e-6) {
      fail(scenario.name, "progress did not end at 1");
    }
    if (scenario.maxBytes && buffer.length > scenario.maxBytes) {
      fail(scenario.name, `size ${buffer.length} exceeds cap ${scenario.maxBytes}`);
    }

    if (scenario.format === "mp4") {
      const mp4 = parseMp4(buffer);
      if (mp4.handler !== "vide") fail(scenario.name, `handler ${mp4.handler}`);
      if (mp4.width !== scenario.size || mp4.height !== scenario.size) {
        fail(scenario.name, `dims ${mp4.width}x${mp4.height}`);
      }
      if (mp4.samples !== scenario.frameCount) {
        fail(scenario.name, `samples ${mp4.samples}`);
      }
      const expected = scenario.frameCount / scenario.fps;
      if (Math.abs(mp4.durationS - expected) > 0.06) {
        fail(scenario.name, `duration ${mp4.durationS} != ${expected}`);
      }
      pass(
        scenario.name,
        `${buffer.length} B ${mp4.codec} ${mp4.width}x${mp4.height} ` +
          `samples=${mp4.samples} duration=${mp4.durationS.toFixed(3)}s`,
      );
      Object.assign(info, mp4, { colourPayloads: undefined, alphaPayloads: undefined });

      // The container alone cannot prove the samples decode. When a native
      // decoder is available every MP4 is decoded with it; when it is not, the
      // suite only continues if the browser itself proved the file plays.
      if (!H264_DECODE && !h264Decode.supported) {
        fail(
          scenario.name,
          "browser cannot decode H.264 and no native decoder is available: " +
            "set AVENGINE_ANIMATOR_H264_DECODE to the decode-full binary",
        );
      }
      if (H264_DECODE) {
        const native = decodeH264Native(join(outDir, `${scenario.name}.${scenario.format}`));
        info.nativeDecode = native;
        if (native.codec !== mp4.codec) {
          fail(scenario.name, `native codec ${native.codec} != container ${mp4.codec}`);
        }
        if (native.naturalSize !== `${scenario.size}x${scenario.size}`) {
          fail(scenario.name, `native size ${native.naturalSize}`);
        }
        if (native.frames !== scenario.frameCount) {
          fail(scenario.name, `native frames ${native.frames}/${scenario.frameCount}`);
        }
        if (native.decodedFrames !== native.frames || native.badFrames !== 0) {
          fail(
            scenario.name,
            `native decode ${native.decodedFrames}/${native.frames} bad=${native.badFrames}`,
          );
        }
        if (Math.abs(native.duration - scenario.frameCount / scenario.fps) > 0.06) {
          fail(scenario.name, `native duration ${native.duration}`);
        }
        if (native.readerStatus !== 2) {
          fail(scenario.name, `native reader status ${native.readerStatus}`);
        }
        const insideFile = (native.probes ?? []).filter(
          (entry) => entry.t <= scenario.frameCount / scenario.fps + 1 / scenario.fps,
        );
        if (insideFile.length === 0) fail(scenario.name, "native decode produced no probes");
        for (const entry of insideFile) {
          if (entry.error || entry.w !== scenario.size || entry.h !== scenario.size) {
            fail(scenario.name, `native probe ${JSON.stringify(entry)}`);
          }
        }
        pass(
          `${scenario.name}-native-decode`,
          `AVFoundation ${native.decodedFrames}/${native.frames} frames, ` +
            `duration=${native.duration.toFixed(3)}s, ${native.codec} ${native.naturalSize}, ` +
            `${insideFile.length} probes`,
        );
      } else {
        results.push({
          name: `${scenario.name}-native-decode`,
          status: "skipped",
          detail: "no native decoder; browser playback covers decoding",
        });
        console.log(`SKIP ${scenario.name}-native-decode: no native decoder available`);
      }
    } else if (scenario.format === "webm") {
      const webm = parseWebm(buffer);
      if (webm.width !== scenario.size || webm.height !== scenario.size) {
        fail(scenario.name, `dims ${webm.width}x${webm.height}`);
      }
      if (webm.frames !== scenario.frameCount) fail(scenario.name, `frames ${webm.frames}`);
      if (webm.keyFrames < 1) fail(scenario.name, "no keyframes");
      const expected = scenario.frameCount / scenario.fps;
      if (Math.abs(webm.durationS - expected) > 0.06) {
        fail(scenario.name, `duration ${webm.durationS} != ${expected}`);
      }
      if (scenario.transparent) {
        if (webm.alphaMode !== 1) fail(scenario.name, `alpha mode ${webm.alphaMode}`);
        if (webm.alphaFrames !== scenario.frameCount) {
          fail(scenario.name, `alpha layers ${webm.alphaFrames}`);
        }
        // Chromium reads a BlockGroup's random access point from the absence of
        // ReferenceBlock; every other alpha frame must carry one, or a decoder
        // marks the whole reel seekable and a seek shows one frozen picture.
        if (webm.blockGroups !== scenario.frameCount) {
          fail(scenario.name, `block groups ${webm.blockGroups}`);
        }
        if (webm.referenceBlocks !== webm.blockGroups - webm.keyFrames) {
          fail(
            scenario.name,
            `reference blocks ${webm.referenceBlocks} != ${webm.blockGroups - webm.keyFrames} non-key frames`,
          );
        }
      } else {
        if (webm.alphaMode !== 0 || webm.alphaFrames !== 0) {
          fail(scenario.name, "unexpected alpha in opaque webm");
        }
        if (webm.blockGroups !== 0 || webm.referenceBlocks !== 0) {
          fail(scenario.name, "opaque webm should use SimpleBlocks only");
        }
      }

      // Decode the colour (and alpha) payloads to prove the streams are real video.
      const decoded = await page.evaluate(
        async ({ colour, alpha, codec, width, height }) => {
          const decodeAll = async (payloads, decoderCodec) => {
            const frames = [];
            let failure = null;
            const decoder = new VideoDecoder({
              output: (frame) => {
                frames.push({ w: frame.displayWidth, h: frame.displayHeight });
                frame.close();
              },
              error: (error) => {
                failure = error.message;
              },
            });
            decoder.configure({ codec: decoderCodec, codedWidth: width, codedHeight: height });
            for (const bytes of payloads) {
              const data = Uint8Array.from(atob(bytes), (char) => char.charCodeAt(0));
              decoder.decode(
                new EncodedVideoChunk({ type: "key", timestamp: frames.length * 1000, data }),
              );
            }
            await decoder.flush();
            decoder.close();
            if (failure) throw Error(failure);
            return frames;
          };
          const colourFrames = await decodeAll(colour, codec);
          const alphaFrames = alpha.length
            ? await decodeAll(alpha, "vp8")
            : [];
          return { colourFrames, alphaFrames };
        },
        {
          colour: webm.colourPayloads.map((payload) => payload.toString("base64")),
          alpha: webm.alphaPayloads.map((payload) => payload.toString("base64")),
          codec: webm.codecId === "V_VP9" ? "vp09.00.10.08" : webm.codecId === "V_VP8" ? "vp8" : "av01.0.04M.08",
          width: scenario.size,
          height: scenario.size,
        },
      );
      if (decoded.colourFrames.length !== scenario.frameCount) {
        fail(scenario.name, `decoded colour frames ${decoded.colourFrames.length}`);
      }
      for (const frame of decoded.colourFrames) {
        if (frame.w !== scenario.size || frame.h !== scenario.size) {
          fail(scenario.name, `decoded dims ${frame.w}x${frame.h}`);
        }
      }
      if (scenario.transparent) {
        if (decoded.alphaFrames.length !== scenario.frameCount) {
          fail(scenario.name, `decoded alpha frames ${decoded.alphaFrames.length}`);
        }
      }
      pass(
        scenario.name,
        `${buffer.length} B ${webm.codecId} ${webm.width}x${webm.height} frames=${webm.frames} ` +
          `alphaMode=${webm.alphaMode} alphaLayers=${webm.alphaFrames} ` +
          `decoded=${decoded.colourFrames.length}/${decoded.alphaFrames.length} ` +
          `duration=${webm.durationS.toFixed(3)}s`,
      );
      Object.assign(info, {
        codecId: webm.codecId,
        width: webm.width,
        height: webm.height,
        frames: webm.frames,
        keyFrames: webm.keyFrames,
        alphaMode: webm.alphaMode,
        alphaFrames: webm.alphaFrames,
        durationS: webm.durationS,
        decodedFrames: decoded.colourFrames.length,
        decodedAlphaFrames: decoded.alphaFrames.length,
      });
    } else {
      const gif = parseGif(buffer);
      if (gif.width !== scenario.size || gif.height !== scenario.size) {
        fail(scenario.name, `dims ${gif.width}x${gif.height}`);
      }
      if (gif.frames !== scenario.frameCount) fail(scenario.name, `frames ${gif.frames}`);
      if (gif.loops !== 0) fail(scenario.name, `loop count ${gif.loops}`);
      if (!gif.trailer) fail(scenario.name, "missing trailer");
      if (scenario.transparent) {
        if (gif.transparentFrames < scenario.frameCount - 1) {
          fail(scenario.name, `transparent frames ${gif.transparentFrames}`);
        }
      } else if (gif.transparentFrames !== 0) {
        fail(scenario.name, "unexpected transparency in opaque gif");
      }
      const expectedDelay = Math.round(1000 / scenario.fps / 10) * 10;
      for (const delay of gif.delays) {
        if (Math.abs(delay - expectedDelay) > 10) fail(scenario.name, `delay ${delay}`);
      }
      pass(
        scenario.name,
        `${buffer.length} B ${gif.signature} ${gif.width}x${gif.height} frames=${gif.frames} ` +
          `loops=${gif.loops} transparentFrames=${gif.transparentFrames} ` +
          `delay=${gif.delays[0]}ms`,
      );
      Object.assign(info, gif);
    }
    if (scenario.format !== "gif") {
      const playback = outcome.playback;
      if (!playback) fail(scenario.name, "no playback probe");
      // Only a browser that advertises no H.264 decoder may report unsupported
      // playback, and only for the exact "no supported streams" demuxer error.
      // Everything else stays a hard failure, as does any advertised support.
      const unsupportedH264 =
        scenario.format === "mp4" &&
        !h264Decode.supported &&
        playback.reason === "error" &&
        playback.mediaErrors.length === 1 &&
        playback.mediaErrors[0].code === 4 &&
        /NO_SUPPORTED_STREAMS|no supported streams/i.test(playback.mediaErrors[0].message);
      if (unsupportedH264) {
        const detail =
          `browser cannot decode H.264 (canPlayType="${h264Decode.advertised.avc1Baseline}"); ` +
          `container and native AVFoundation decode accepted the file`;
        results.push({ name: `${scenario.name}-playback`, status: "skipped", detail });
        console.log(`SKIP ${scenario.name}-playback: ${detail}`);
        info.playback = { unsupportedH264: true, ...playback };
      } else {
        if (playback.reason !== "ended") {
          fail(scenario.name, `playback ${playback.reason} ${JSON.stringify(playback.mediaErrors)}`);
        }
        if (playback.mediaErrors.length) {
          fail(scenario.name, `media errors ${JSON.stringify(playback.mediaErrors)}`);
        }
        if (playback.presented !== scenario.frameCount) {
          fail(scenario.name, `presented ${playback.presented}/${scenario.frameCount}`);
        }
        if (playback.width !== scenario.size || playback.height !== scenario.size) {
          fail(scenario.name, `playback dims ${playback.width}x${playback.height}`);
        }
        const expected = scenario.frameCount / scenario.fps;
        if (Math.abs(playback.duration - expected) > 0.06) {
          fail(scenario.name, `playback duration ${playback.duration} != ${expected}`);
        }
        pass(
          `${scenario.name}-playback`,
          `playback=${playback.reason} presented=${playback.presented} ` +
            `unique=${playback.uniqueFrames} dims=${playback.width}x${playback.height} ` +
            `duration=${playback.duration.toFixed(3)}s`,
        );
      }
      info.playback = info.playback ?? playback;
    }
    info.fractions = outcome.fractions;
    results[results.length - 1].info = info;
  }

  // --- Negative cases -------------------------------------------------------
  const negative = await page.evaluate(async () => {
    const module = await import(new URL("/src/video/encode.ts", location.origin).href);
    const base = {
      format: "webm",
      size: 360,
      fps: 24,
      frameCount: 8,
      transparent: false,
      signal: new AbortController().signal,
      progress: () => {},
      draw: (canvas, index) => {
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = index % 2 ? "#123456" : "#654321";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      },
    };
    const capture = async (run) => {
      try {
        await run();
        return { ok: true };
      } catch (error) {
        return { ok: false, name: error.name, code: error.code, message: String(error.message) };
      }
    };
    const transparentMp4 = await capture(() =>
      module.encodeVideo({ ...base, format: "mp4", transparent: true }),
    );
    const oddSize = await capture(() => module.encodeVideo({ ...base, size: 361 }));
    const badFormat = await capture(() => module.encodeVideo({ ...base, format: "avi" }));
    const badFps = await capture(() => module.encodeVideo({ ...base, fps: 0 }));

    const controller = new AbortController();
    let aborted = null;
    let cancelledDraws = 0;
    const abortResult = await capture(async () => {
      // Abort from inside draw so cancellation lands mid-encode.
      const pending = module.encodeVideo({
        ...base,
        size: 512,
        frameCount: 600,
        signal: controller.signal,
        draw: (canvas, index) => {
          cancelledDraws += 1;
          if (index === 3) controller.abort();
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#102030";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        },
      });
      aborted = await capture(() => pending);
      return pending;
    });

    const capFailure = await capture(() =>
      module.encodeVideo({ ...base, format: "gif", maxBytes: 400, frameCount: 8 }),
    );

    return {
      transparentMp4,
      oddSize,
      badFormat,
      badFps,
      abort: aborted ?? abortResult,
      cancelledDraws,
      capFailure,
    };
  });

  if (negative.transparentMp4.code !== "transparent_unsupported") {
    fail("negative-transparent-mp4", JSON.stringify(negative.transparentMp4));
  }
  pass("negative-transparent-mp4", negative.transparentMp4.message);
  for (const key of ["oddSize", "badFormat", "badFps"]) {
    if (negative[key].code !== "invalid_input") {
      fail(`negative-${key}`, JSON.stringify(negative[key]));
    }
  }
  pass("negative-invalid-input", "size, format and fps rejected with invalid_input");
  if (negative.abort.name !== "AbortError") {
    fail("negative-abort", JSON.stringify(negative.abort));
  }
  if (negative.cancelledDraws > 40) {
    fail("negative-abort", `encoder kept drawing after abort (${negative.cancelledDraws})`);
  }
  pass("negative-abort", `AbortError after ${negative.cancelledDraws} drawn frames`);
  if (negative.capFailure.code !== "size_limit_exceeded") {
    fail("negative-cap", JSON.stringify(negative.capFailure));
  }
  pass("negative-cap", negative.capFailure.message);

  if (pageErrors.length) fail("page-errors", pageErrors.join("; "));
  pass("console", "no page errors");
  pass("capabilities", JSON.stringify(capabilities));
  pass("h264-decode-probe", JSON.stringify(h264Decode.advertised));
  await writeFile(
    join(outDir, "results.json"),
    `${JSON.stringify(
      { capabilities, h264Decode, h264Decoder: H264_DECODE, results },
      null,
      2,
    )}\n`,
  );
  console.log(`\nWrote evidence to ${outDir}`);
} finally {
  await browser?.close();
  await server.close();
}
