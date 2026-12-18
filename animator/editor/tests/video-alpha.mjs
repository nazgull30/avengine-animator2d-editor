// Numeric alpha-range test for transparent WebM.
//
// Checks the transparent WebM path end to end without inspecting any image:
// synthetic RGBA patches with known alpha levels (including fully clear and
// fully opaque) are encoded, the file is played back by the browser's own
// demuxer and decoders, and the decoded alpha luma, the decoded colour and the
// composited playback pixels are compared with the numbers that were drawn.
//
// Run from animator/editor:
//   NODE_PATH=... CHROMIUM_PATH=... node tests/video-alpha.mjs
import { createServer } from "vite";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");

/** Evidence goes to `ALPHA_OUT` when set, otherwise to a fresh temporary directory. */
const outDir = process.env.ALPHA_OUT
  ? process.env.ALPHA_OUT
  : await mkdtemp(join(tmpdir(), "animator-video-alpha-"));
await mkdir(outDir, { recursive: true });
console.log(`Evidence directory: ${outDir}`);
const root = fileURLToPath(new URL("../", import.meta.url));
const SIZE = 256;
const FPS = 12;
const FRAME_COUNT = 6;
/** Alpha levels under test: clear, near-clear, mid tones, near-opaque, opaque. */
const LEVELS = [0, 1, 32, 64, 96, 128, 160, 192, 224, 254, 255];
/** Constant patch colour so a premultiplied colour plane cannot hide. */
const FG = [192, 96, 32];
const TILE = 64;
const GRID_COLS = 4;
/** Quantisation head-room for an 8-bit lossy VP8 stream. */
const ALPHA_TOLERANCE = 4;
const COLOUR_TOLERANCE = 10;
/** Reference colours for the range/matrix regression: neutrals plus primaries. */
const COLOURS = [
  [255, 255, 255],
  [128, 128, 128],
  [64, 64, 64],
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [255, 255, 0],
  [0, 255, 255],
  [255, 0, 255],
  [192, 96, 32],
  [32, 96, 192],
];
const COLOUR_SIZE = 64;
/** Candidate YUV models; the encoder's own conversion must match one of them. */
const MODELS = {
  "bt601-limited": { luma: [0.299, 0.587, 0.114], rv: 1.402, bu: 1.772, limited: true },
  "bt709-limited": { luma: [0.2126, 0.7152, 0.0722], rv: 1.5748, bu: 1.8556, limited: true },
  "bt601-full": { luma: [0.299, 0.587, 0.114], rv: 1.402, bu: 1.772, limited: false },
  "bt709-full": { luma: [0.2126, 0.7152, 0.0722], rv: 1.5748, bu: 1.8556, limited: false },
};

/** Predict the YUV sample a model produces for an opaque RGB colour. */
function predictYuv(rgb, model) {
  const [r, g, b] = rgb.map((value) => value / 255);
  const luma = model.luma[0] * r + model.luma[1] * g + model.luma[2] * b;
  const u = (b - luma) / model.bu;
  const v = (r - luma) / model.rv;
  return model.limited
    ? [16 + 219 * luma, 128 + 224 * u, 128 + 224 * v]
    : [255 * luma, 128 + 255 * u, 128 + 255 * v];
}

const results = [];
function record(name, ok, detail, extra) {
  results.push({ name, ok, detail, ...extra });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
  return ok;
}

// ---------------------------------------------------------------------------
// Minimal EBML reader: walk the container and pull the block payloads.
// ---------------------------------------------------------------------------
function readVint(buffer, offset, keepMarker) {
  const first = buffer[offset];
  if (first === undefined) throw Error(`truncated vint at ${offset}`);
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8) throw Error(`bad vint at ${offset}`);
  const valueMask = keepMarker ? 0xff : mask - 1;
  let value = keepMarker ? first : first & valueMask;
  let allOnes = (first & (mask - 1)) === mask - 1;
  for (let index = 1; index < length; index += 1) {
    const byte = buffer[offset + index];
    if (byte === undefined) throw Error(`truncated vint at ${offset + index}`);
    value = value * 256 + byte;
    if (byte !== 0xff) allOnes = false;
  }
  return { value, length, allOnes };
}

function readElement(buffer, offset) {
  const id = readVint(buffer, offset, true);
  const size = readVint(buffer, offset + id.length, false);
  const dataStart = offset + id.length + size.length;
  const dataEnd = size.allOnes ? buffer.length : dataStart + size.value;
  return { id: id.value, dataStart, dataEnd, end: dataEnd };
}

const MASTERS = new Set([
  0x1a45dfa3, 0x18538067, 0x1549a966, 0x1654ae6b, 0xae, 0xe0, 0x1f43b675,
  0xa0, 0x75a1, 0xa6,
]);

function readChildren(buffer, start, end) {
  const out = [];
  let offset = start;
  while (offset < end) {
    const element = readElement(buffer, offset);
    out.push(element);
    offset = element.end;
    if (element.end <= element.dataStart) break;
  }
  return out;
}

function walk(buffer, start, end, visit) {
  for (const element of readChildren(buffer, start, end)) {
    visit(element);
    if (MASTERS.has(element.id)) walk(buffer, element.dataStart, element.dataEnd, visit);
  }
}

function uintValue(buffer, element) {
  return buffer.readUIntBE(element.dataStart, element.dataEnd - element.dataStart);
}

/** Split the container into colour block payloads and alpha additions. */
function blockPayloads(buffer) {
  const colour = [];
  const alpha = [];
  let additions = 0;
  let addId = null;
  walk(buffer, 0, buffer.length, (element) => {
    if (element.id === 0xee) {
      addId = uintValue(buffer, element);
    } else if (element.id === 0xa6) {
      addId = null; // a BlockMore resets the association
    } else if (element.id === 0xa5) {
      if (addId === 1) alpha.push(Buffer.from(buffer.subarray(element.dataStart, element.dataEnd)));
      else additions += 1;
    } else if (element.id === 0xa1 || element.id === 0xa3) {
      // Block (0xA1) or SimpleBlock (0xA3): track number vint, 2-byte timecode,
      // 1 flags byte, then the colour frame payload.
      const track = readVint(buffer, element.dataStart, false);
      const frameStart = element.dataStart + track.length + 3;
      colour.push(Buffer.from(buffer.subarray(frameStart, element.dataEnd)));
    }
  });
  return { colour, alpha, otherAdditions: additions };
}

// ---------------------------------------------------------------------------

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
    // A full Chromium build fetches /favicon.ico for a document that declares
    // no icon; it is browser chrome, not the encoder. The editor shell declares
    // one, so only a replaced document still asks, and any other 404 is real.
    if ((message.location()?.url ?? "").endsWith("/favicon.ico")) return;
    pageErrors.push(message.text());
  });
  await page.goto(server.resolvedUrls.local[0]);

  const encoded = await page.evaluate(
    async ({ size, fps, frameCount, levels, fg, tile, cols }) => {
      const module = await import(new URL("/src/video/encode.ts", location.origin).href);
      const blob = await module.encodeVideo({
        format: "webm",
        size,
        fps,
        frameCount,
        transparent: true,
        signal: new AbortController().signal,
        progress: () => {},
        draw: (canvas, index) => {
          const ctx = canvas.getContext("2d");
          ctx.clearRect(0, 0, size, size);
          for (let slot = 0; slot < levels.length; slot += 1) {
            const alpha = levels[slot] / 255;
            if (alpha === 0) continue;
            const col = slot % cols;
            const row = Math.floor(slot / cols);
            ctx.fillStyle = `rgba(${fg[0]}, ${fg[1]}, ${fg[2]}, ${alpha})`;
            ctx.fillRect(col * tile, row * tile, tile, tile);
          }
          // A moving opaque marker keeps the frames from being identical.
          ctx.fillStyle = "rgba(255, 255, 255, 1)";
          ctx.fillRect(size - 8, (index * 4) % (size - 8), 4, 4);
        },
      });

      const url = URL.createObjectURL(blob);
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      const mediaErrors = [];
      const presented = [];
      // Composited alpha through the browser's own demuxer and decoder: the
      // frame the element presents is drawn over two known backgrounds and
      // every patch is read back numerically. Sampling happens inside the
      // frame callback because seeking an alpha WebM can make Chromium report
      // a pipeline decode error, while playback itself presents every frame.
      const composite = [];
      const compositeErrors = [];
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d", { alpha: false });
      let settled = false;
      const playback = await new Promise((resolve) => {
        const settle = (reason) => {
          if (settled) return;
          settled = true;
          resolve({
            reason,
            mediaErrors,
            presented: presented.length,
            duration: Number.isFinite(video.duration) ? video.duration : null,
            width: video.videoWidth,
            height: video.videoHeight,
          });
        };
        video.addEventListener("error", () => {
          mediaErrors.push({
            code: video.error?.code ?? null,
            message: video.error?.message ?? "",
          });
          settle("error");
        });
        const onFrame = (_now, meta) => {
          const time = Number(meta.mediaTime.toFixed(3));
          presented.push(time);
          // Three presented frames are enough: the alpha patches are static,
          // so only the frame times differ between samples.
          if (composite.length < levels.length * 2 * 3) {
            try {
              for (const background of [0, 255]) {
                ctx.fillStyle = `rgb(${background}, ${background}, ${background})`;
                ctx.fillRect(0, 0, size, size);
                ctx.drawImage(video, 0, 0, size, size);
                for (let slot = 0; slot < levels.length; slot += 1) {
                  const x = Math.round((slot % cols) * tile + tile / 2);
                  const y = Math.round(Math.floor(slot / cols) * tile + tile / 2);
                  const pixel = ctx.getImageData(x, y, 1, 1).data;
                  composite.push({
                    alpha: levels[slot],
                    background,
                    time,
                    rgb: [pixel[0], pixel[1], pixel[2]],
                  });
                }
              }
            } catch (error) {
              compositeErrors.push({ time, message: String(error) });
            }
          }
          video.requestVideoFrameCallback(onFrame);
        };
        // Registering before the source exists is safe: the callback fires
        // once playback presents frames.
        video.requestVideoFrameCallback(onFrame);
        video.addEventListener("loadeddata", () => {
          const timer = setTimeout(() => settle("play-timeout"), 20000);
          video.addEventListener("ended", () => {
            clearTimeout(timer);
            settle("ended");
          });
          video.play().catch((error) => {
            mediaErrors.push({ code: null, message: `play:${error.name}` });
            clearTimeout(timer);
            settle("play-rejected");
          });
        });
        setTimeout(() => settle("load-timeout"), 20000);
        video.src = url;
      });
      video.pause();

      URL.revokeObjectURL(url);

      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      }
      return {
        base64: btoa(binary),
        type: blob.type,
        size: bytes.length,
        playback,
        composite,
        compositeErrors,
      };
    },
    {
      size: SIZE,
      fps: FPS,
      frameCount: FRAME_COUNT,
      levels: LEVELS,
      fg: FG,
      tile: TILE,
      cols: GRID_COLS,
    },
  );

  const buffer = Buffer.from(encoded.base64, "base64");
  await writeFile(`${outDir}/alpha-levels.webm`, buffer);
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  record(
    "container",
    encoded.type === "video/webm" && buffer.length > 0,
    `${encoded.type} ${buffer.length} B sha256=${sha256.slice(0, 16)}`,
    { bytes: buffer.length, sha256 },
  );

  const { colour, alpha, otherAdditions } = blockPayloads(buffer);
  record(
    "alpha-layers",
    alpha.length === FRAME_COUNT && colour.length === FRAME_COUNT && otherAdditions === 0,
    `${colour.length} colour blocks, ${alpha.length} alpha additions, ${otherAdditions} other`,
  );

  const playback = encoded.playback;
  record(
    "playback",
    playback.reason === "ended" &&
      playback.mediaErrors.length === 0 &&
      playback.width === SIZE &&
      playback.height === SIZE,
    `${playback.reason} ${playback.width}x${playback.height} presented=${playback.presented}` +
      ` duration=${playback.duration?.toFixed(3)} errors=${playback.mediaErrors.length}`,
  );

  // Decode the real payloads and read back their numbers.
  const decoded = await page.evaluate(
    async ({ colour, alpha, size }) => {
      const decodeAll = async (payloads, mode) => {
        const frames = [];
        let failure = null;
        const decoder = new VideoDecoder({
          output: (frame) => {
            if (mode === "luma") {
              // Read the luma plane itself: that is the byte the alpha layer
              // carries, with no colour-matrix conversion applied. `copyTo`
              // cannot target an explicit non-RGB format, so the frame keeps its
              // own pixel format and the luma plane is the first width*height
              // bytes of the default layout.
              const format = frame.format ?? "";
              if (format !== "I420" && format !== "I420A") {
                throw Error(`unexpected decoded alpha format ${format}`);
              }
              const luma = frame.codedWidth * frame.codedHeight;
              const planes = new Uint8Array(luma + (luma >> 1));
              frame.copyTo(planes);
              frames.push({
                pixels: Array.from(planes.subarray(0, luma)),
                format,
                stride: frame.codedWidth,
                colorSpace: frame.colorSpace ?? null,
              });
            } else {
              const rgba = new Uint8Array(size * size * 4);
              frame.copyTo(rgba, { format: "RGBX" });
              frames.push({ pixels: Array.from(rgba), format: frame.format ?? "", colorSpace: frame.colorSpace ?? null });
            }
            frame.close();
          },
          error: (error) => {
            failure = error.message;
          },
        });
        decoder.configure({ codec: "vp8", codedWidth: size, codedHeight: size });
        let timestamp = 0;
        for (const base64 of payloads) {
          const data = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
          decoder.decode(new EncodedVideoChunk({ type: "key", timestamp, data }));
          timestamp += 1000;
        }
        await decoder.flush();
        decoder.close();
        if (failure) throw Error(failure);
        return frames;
      };
      const colourFrames = await decodeAll(colour, "rgb");
      const alphaFrames = await decodeAll(alpha, "luma");
      return {
        colourFrames: colourFrames.map((frame) => frame.pixels),
        alphaFrames: alphaFrames.map((frame) => ({ pixels: frame.pixels, stride: frame.stride })),
        alphaFormat: alphaFrames[0]?.format ?? null,
        alphaColorSpace: alphaFrames[0]?.colorSpace ?? null,
        colourColorSpace: colourFrames[0]?.colorSpace ?? null,
      };
    },
    {
      colour: colour.map((payload) => payload.toString("base64")),
      alpha: alpha.map((payload) => payload.toString("base64")),
      size: SIZE,
    },
  );

  record(
    "decoded-frames",
    decoded.colourFrames.length === FRAME_COUNT && decoded.alphaFrames.length === FRAME_COUNT,
    `colour ${decoded.colourFrames.length}/${FRAME_COUNT}, alpha ${decoded.alphaFrames.length}/${FRAME_COUNT},` +
      ` alpha format=${decoded.alphaFormat} colourSpace=${JSON.stringify(decoded.alphaColorSpace)}`,
  );

  const colourAt = (rgba, slot) => {
    const x = Math.round((slot % GRID_COLS) * TILE + TILE / 2);
    const y = Math.round(Math.floor(slot / GRID_COLS) * TILE + TILE / 2);
    const offset = (y * SIZE + x) * 4;
    return [rgba[offset], rgba[offset + 1], rgba[offset + 2]];
  };
  const lumaAt = (plane, slot, stride = SIZE) => {
    const x = Math.round((slot % GRID_COLS) * TILE + TILE / 2);
    const y = Math.round(Math.floor(slot / GRID_COLS) * TILE + TILE / 2);
    return plane[y * stride + x];
  };

  const alphaRows = [];
  let alphaWorst = 0;
  for (let slot = 0; slot < LEVELS.length; slot += 1) {
    const expected = LEVELS[slot];
    const perFrame = decoded.alphaFrames.map((frame) => lumaAt(frame.pixels, slot, frame.stride));
    const worst = perFrame.reduce((max, value) => Math.max(max, Math.abs(value - expected)), 0);
    alphaWorst = Math.max(alphaWorst, worst);
    alphaRows.push({ level: expected, decoded: perFrame });
  }
  record(
    "alpha-luma",
    alphaWorst <= ALPHA_TOLERANCE,
    `worst |decoded-level| = ${alphaWorst} (tolerance ${ALPHA_TOLERANCE}); ` +
      alphaRows.map((row) => `${row.level}->${row.decoded[0]}`).join(" "),
    { rows: alphaRows, worst: alphaWorst },
  );

  // Colour precision: a patch drawn at alpha 1/255 only survives canvas
  // rounding, so the premultiplication check starts at a mid tone. Every level
  // is compared with the fully opaque patch, which proves the colour plane does
  // not depend on alpha without assuming any YUV range or matrix here.
  const opaqueColour = colourAt(decoded.colourFrames[0], LEVELS.length - 1);
  const colourRows = [];
  let colourWorst = 0;
  for (let slot = 0; slot < LEVELS.length; slot += 1) {
    if (LEVELS[slot] < 16) continue;
    const rgb = colourAt(decoded.colourFrames[0], slot);
    const worst = rgb.reduce(
      (max, value, index) => Math.max(max, Math.abs(value - opaqueColour[index])),
      0,
    );
    colourWorst = Math.max(colourWorst, worst);
    colourRows.push({ level: LEVELS[slot], rgb, opaque: opaqueColour });
  }
  record(
    "colour-not-premultiplied",
    colourWorst <= COLOUR_TOLERANCE,
    `worst difference from the opaque patch = ${colourWorst} (tolerance ${COLOUR_TOLERANCE}); ` +
      colourRows.map((row) => `${row.level}->${row.rgb.join(",")}`).join(" "),
    { rows: colourRows, worst: colourWorst },
  );

  // Composited playback: the alpha the browser actually presents must match too.
  // Two backgrounds remove the foreground colour from the solve entirely:
  //   c_black = fg*a,  c_white = fg*a + 255*(1-a)  =>  a = 1 - (c_white-c_black)/255.
  const compositeRows = [];
  let compositeWorst = 0;
  for (let slot = 0; slot < LEVELS.length; slot += 1) {
    const black = encoded.composite.filter(
      (entry) => entry.alpha === LEVELS[slot] && entry.background === 0,
    );
    const white = encoded.composite.filter(
      (entry) => entry.alpha === LEVELS[slot] && entry.background === 255,
    );
    if (black.length === 0) continue;
    const perSample = black.map((entry, index) => {
      const light = white[index].rgb;
      const dark = entry.rgb;
      const solved =
        light.reduce((sum, value, channel) => sum + (255 - (value - dark[channel])) / 255, 0) /
        light.length;
      return Math.min(255, Math.max(0, solved * 255));
    });
    const worst = perSample.reduce(
      (max, value) => Math.max(max, Math.abs(value - LEVELS[slot])),
      0,
    );
    compositeWorst = Math.max(compositeWorst, worst);
    compositeRows.push({ level: LEVELS[slot], presented: perSample.map((v) => Math.round(v)) });
  }
  record(
    "composited-playback-alpha",
    compositeRows.length === LEVELS.length &&
      compositeWorst <= 6 &&
      encoded.compositeErrors.length === 0,
    `worst |presented-level| = ${compositeWorst.toFixed(1)} (tolerance 6); ` +
      `${encoded.composite.length} samples, ${encoded.compositeErrors.length} decode errors; ` +
      compositeRows.map((row) => `${row.level}->${row.presented[0]}`).join(" "),
    { rows: compositeRows, worst: compositeWorst, samples: encoded.composite },
  );

  record("page-errors", pageErrors.length === 0, `${pageErrors.length} page errors`);

  // -------------------------------------------------------------------------
  // Colour signalling. The encoder writes BT.601 limited-range YUV, so the
  // container must declare that model instead of leaving range and matrix
  // undefined, and the declared model must be the one that fits the data.
  // -------------------------------------------------------------------------
  const colourRun = await page.evaluate(
    async ({ colours, size }) => {
      const module = await import(new URL("/src/video/encode.ts", location.origin).href);
      const fps = 10;
      const blob = await module.encodeVideo({
        format: "webm",
        size,
        fps,
        frameCount: colours.length,
        transparent: false,
        signal: new AbortController().signal,
        progress: () => {},
        draw: (canvas, index) => {
          const ctx = canvas.getContext("2d");
          const [r, g, b] = colours[index];
          ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
          ctx.fillRect(0, 0, size, size);
        },
      });

      // Container-driven playback: the element applies the file's own colour
      // metadata, and the presented pixels are read back numerically.
      const url = URL.createObjectURL(blob);
      const elementSamples = [];
      let elementColorSpace = null;
      await new Promise((resolve) => {
        const video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.preload = "auto";
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d", { alpha: false });
        const seek = async (time) => {
          video.currentTime = time;
          for (let poll = 0; poll < 100; poll += 1) {
            if (Math.abs(video.currentTime - time) < 0.02) break;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          await new Promise((resolve) => {
            const done = () => resolve();
            video.requestVideoFrameCallback(done);
            setTimeout(done, 1000);
          });
        };
        video.addEventListener("loadeddata", async () => {
          const frame = new VideoFrame(video);
          elementColorSpace = frame.colorSpace ?? null;
          frame.close();
          for (let index = 0; index < colours.length; index += 1) {
            await seek((index + 0.5) / fps);
            ctx.fillStyle = "#000000";
            ctx.fillRect(0, 0, size, size);
            ctx.drawImage(video, 0, 0, size, size);
            const pixel = ctx.getImageData(size >> 1, size >> 1, 1, 1).data;
            elementSamples.push([pixel[0], pixel[1], pixel[2]]);
          }
          video.pause();
          URL.revokeObjectURL(url);
          resolve();
        });
        video.addEventListener("error", () => resolve());
        setTimeout(() => resolve(), 30000);
        video.src = url;
      });

      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      }

      // What colour space does the encoder itself report for this preset? The
      // writer prefers it over the measured fallback.
      const encoderColourSpace = await new Promise((resolve) => {
        let reported = null;
        const encoder = new VideoEncoder({
          output: (_chunk, meta) => {
            reported ??= meta?.decoderConfig?.colorSpace ?? null;
          },
          error: () => resolve(null),
        });
        encoder.configure({ codec: "vp8", width: size, height: size, bitrate: 200_000, framerate: 10 });
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "rgb(192, 96, 32)";
        ctx.fillRect(0, 0, size, size);
        const frame = new VideoFrame(canvas, { timestamp: 0, duration: 100_000 });
        encoder.encode(frame, { keyFrame: true });
        frame.close();
        encoder.flush().then(() => {
          encoder.close();
          resolve(reported);
        });
      });

      return {
        base64: btoa(binary),
        elementSamples,
        elementColorSpace,
        encoderColourSpace,
        bytes: bytes.length,
      };
    },
    { colours: COLOURS, size: COLOUR_SIZE },
  );

  const colourBuffer = Buffer.from(colourRun.base64, "base64");
  await writeFile(`${outDir}/colour-models.webm`, colourBuffer);
  const colourSha256 = createHash("sha256").update(colourBuffer).digest("hex");

  // The `Colour` element must state the matrix and range the encoder reports,
  // which is the BT.601 family in limited range on this browser.
  const declared = {};
  walk(colourBuffer, 0, colourBuffer.length, (element) => {
    if (element.id === 0x55b0) {
      for (const child of readChildren(colourBuffer, element.dataStart, element.dataEnd)) {
        declared[child.id] = uintValue(colourBuffer, child);
      }
    }
  });
  const MATROSKA_MATRIX = { bt709: 1, bt470bg: 5, smpte170m: 6 };
  const reportedColourSpace = colourRun.encoderColourSpace;
  const expectedMatrix = reportedColourSpace
    ? (MATROSKA_MATRIX[reportedColourSpace.matrix] ?? 5)
    : 5;
  const expectedRange = reportedColourSpace?.fullRange === true ? 2 : 1;
  record(
    "colour-signalling",
    declared[0x55b1] === expectedMatrix &&
      declared[0x55b9] === expectedRange &&
      [1, 5, 6].includes(declared[0x55b1]) &&
      [1, 2].includes(declared[0x55b9]),
    `MatrixCoefficients=${declared[0x55b1] ?? "absent"} Range=${declared[0x55b9] ?? "absent"} ` +
      `(encoder reports ${JSON.stringify(reportedColourSpace)}, expected ${expectedMatrix}/${expectedRange}), ` +
      `${colourRun.bytes} B sha256=${colourSha256.slice(0, 16)}`,
    {
      declared,
      reportedColourSpace,
      bytes: colourRun.bytes,
      sha256: colourSha256,
      elementColorSpace: colourRun.elementColorSpace,
    },
  );

  // Which range/matrix model actually fits the encoded planes?
  const colourBlocks = blockPayloads(colourBuffer).colour;
  const colourDecode = await page.evaluate(
    async ({ payloads, size }) => {
      const planesOf = async (codec) => {
        const frames = [];
        let failure = null;
        const decoder = new VideoDecoder({
          output: (frame) => {
            const cw = frame.codedWidth;
            const ch = frame.codedHeight;
            const luma = cw * ch;
            const format = frame.format ?? "I420";
            // Chromium yields I420 on one decoder path and NV12 on another, so
            // the chroma reader follows the frame's own format.
            const planes = new Uint8Array(luma + (luma >> 1));
            frame.copyTo(
              planes,
              format === "NV12"
                ? { layout: [{ offset: 0, stride: cw }, { offset: luma, stride: cw }] }
                : {
                    layout: [
                      { offset: 0, stride: cw },
                      { offset: luma, stride: cw >> 1 },
                      { offset: luma + (luma >> 2), stride: cw >> 1 },
                    ],
                  },
            );
            const x = (size >> 1) & ~1;
            const y = size >> 1;
            const chromaRow = (y >> 1) * cw;
            frames.push(
              format === "NV12"
                ? [planes[y * cw + x], planes[luma + chromaRow + x], planes[luma + chromaRow + x + 1]]
                : [
                    planes[y * cw + x],
                    planes[luma + (y >> 1) * (cw >> 1) + (x >> 1)],
                    planes[luma + (luma >> 2) + (y >> 1) * (cw >> 1) + (x >> 1)],
                  ],
            );
            frame.close();
          },
          error: (error) => {
            failure = error.message;
          },
        });
        decoder.configure({ codec, codedWidth: size, codedHeight: size });
        let timestamp = 0;
        for (const base64 of payloads) {
          const data = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
          decoder.decode(new EncodedVideoChunk({ type: "key", timestamp, data }));
          timestamp += 1000;
        }
        await decoder.flush();
        decoder.close();
        if (failure) throw Error(failure);
        return frames;
      };
      return planesOf("vp09.00.10.08");
    },
    { payloads: colourBlocks.map((payload) => payload.toString("base64")), size: COLOUR_SIZE },
  );
  const colourText = colourDecode;

  const modelErrors = {};
  for (const [name, model] of Object.entries(MODELS)) {
    const errors = colourText.map((yuv, index) => {
      const predicted = predictYuv(COLOURS[index], model);
      return Math.hypot(yuv[0] - predicted[0], yuv[1] - predicted[1], yuv[2] - predicted[2]);
    });
    modelErrors[name] = Number((errors.reduce((sum, value) => sum + value, 0) / errors.length).toFixed(2));
  }
  const ranked = Object.entries(modelErrors).sort((a, b) => a[1] - b[1]);
  // Which model the file declares, named the same way as MODELS:
  // MatrixCoefficients 1 is BT.709, 5 and 6 are the BT.601 family; Range 1 is
  // limited and 2 is full. The declaration must name the best-fitting model.
  const declaredFamily = declared[0x55b1] === 1 ? "bt709" : "bt601";
  const declaredRangeName = declared[0x55b9] === 2 ? "full" : "limited";
  const declaredModel = `${declaredFamily}-${declaredRangeName}`;
  const otherMatrix = `${declaredFamily === "bt601" ? "bt709" : "bt601"}-${declaredRangeName}`;
  record(
    "colour-range-matrix",
    ranked[0][0] === declaredModel && ranked[0][1] <= 1.5 && (modelErrors[otherMatrix] ?? 0) >= 8,
    `declared model ${declaredModel} (matrix ${declared[0x55b1]}, range ${declared[0x55b9]}); ` +
      `mean residual per model: ${Object.entries(modelErrors).map(([name, value]) => `${name}=${value}`).join(" ")}`,
    { modelErrors, best: ranked[0][0], declaredModel, samples: colourText },
  );

  // Playback through the element applies the declared model to the same planes.
  const playbackErrors = colourRun.elementSamples.map((rgb, index) =>
    Math.max(...rgb.map((value, channel) => Math.abs(value - COLOURS[index][channel]))),
  );
  const playbackWorst = playbackErrors.reduce((max, value) => Math.max(max, value), 0);
  record(
    "colour-playback",
    colourRun.elementSamples.length === COLOURS.length && playbackWorst <= 4,
    `worst channel error = ${playbackWorst} (tolerance 4) over ${COLOURS.length} colours; ` +
      colourRun.elementSamples.map((rgb, index) => `${COLOURS[index].join(",")}->${rgb.join(",")}`).join(" "),
    { worst: playbackWorst, samples: colourRun.elementSamples, elementColorSpace: colourRun.elementColorSpace },
  );

  // Interpreting the decoded planes with the declared model must reproduce the
  // drawn colours, while the BT.709 interpretation of the same planes must not.
  const roundTrip = (yuv, model) => {
    const y = (yuv[0] - (model.limited ? 16 : 0)) / (model.limited ? 219 : 255);
    const u = (yuv[1] - 128) / (model.limited ? 224 : 255);
    const v = (yuv[2] - 128) / (model.limited ? 224 : 255);
    const r = y + model.rv * v;
    const b = y + model.bu * u;
    const g = (y - model.luma[0] * r - model.luma[2] * b) / model.luma[1];
    return [r, g, b].map((value) => Math.min(255, Math.max(0, Math.round(value * 255))));
  };
  const declaredRoundTrip = colourText.map((yuv, index) =>
    roundTrip(yuv, MODELS[declaredModel]),
  );
  const otherRoundTrip = colourText.map((yuv, index) => roundTrip(yuv, MODELS[otherMatrix]));
  const worstAgainst = (frames) =>
    frames.reduce(
      (max, rgb, index) =>
        Math.max(
          max,
          ...rgb.map((value, channel) => Math.abs(value - COLOURS[index][channel])),
        ),
      0,
    );
  const declaredWorst = worstAgainst(declaredRoundTrip);
  const otherWorst = worstAgainst(otherRoundTrip);
  record(
    "colour-model-roundtrip",
    declaredRoundTrip.length === COLOURS.length && declaredWorst <= 4 && otherWorst >= 6,
    `declared model ${declaredModel} round trip: worst ${declaredWorst} (tolerance 4); ` +
      `same planes read as ${otherMatrix}: worst ${otherWorst}; ` +
      declaredRoundTrip.map((rgb, index) => `${COLOURS[index].join(",")}->${rgb.join(",")}`).join(" "),
    { declaredWorst, otherWorst, declared: declaredRoundTrip, other: otherRoundTrip },
  );

  record("page-errors-final", pageErrors.length === 0, `${pageErrors.length} page errors`);

  const allOk = results.every((entry) => entry.ok);
  console.log(`Wrote evidence to ${outDir}`);
  await writeFile(
    `${outDir}/video-alpha.json`,
    `${JSON.stringify(
      {
        chromium: browser.version(),
        size: SIZE,
        fps: FPS,
        frameCount: FRAME_COUNT,
        levels: LEVELS,
        foreground: FG,
        bytes: buffer.length,
        sha256,
        playback,
        compositeErrors: encoded.compositeErrors,
        alphaFormat: decoded.alphaFormat,
        alphaColorSpace: decoded.alphaColorSpace,
        colourColorSpace: decoded.colourColorSpace,
        colourModels: { colours: COLOURS, size: COLOUR_SIZE, bytes: colourRun.bytes, sha256: colourSha256, declared, declaredModel, reportedColourSpace, modelErrors, elementColorSpace: colourRun.elementColorSpace, elementSamples: colourRun.elementSamples, declaredWorst, otherWorst },
        results,
        pageErrors,
      },
      null,
      2,
    )}\n`,
  );
  console.log(allOk ? "OK all alpha checks passed" : "FAILED alpha checks");
  if (!allOk) process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  await server.close();
}
