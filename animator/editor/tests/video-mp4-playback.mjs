// Dedicated regression harness for MP4 playback of a real editor download.
//
// It checks two behaviours with text metrics and no pixels:
//   1. when Chromium exposes an H.264 WebCodecs encoder, the production Export
//      Video dialog writes an MP4 that carries `ftyp`/`avc1`/`avcC`; the
//      downloaded bytes are then played back where this browser reports an
//      H.264 decoder, checked for metadata, duration, presented frames and
//      non-blank colour, and re-encoded by AVFoundation on macOS as an
//      independent full decode. Where the browser has an encoder but no
//      decoder, the dialog preview must say so and still offer the download.
//   2. when no H.264 encoder is available (`avc1` rejected, as on browsers
//      without proprietary codecs), MP4 export fails with guidance that names
//      WebM, keeps no download link and leaves WebM export working.
//
//   node tests/video-mp4-playback.mjs <capture-dir> [dist-dir]
//
//   Run `npm run build` first from animator/editor. Playwright must be
//   resolvable by Node; CHROMIUM_PATH selects a browser with H.264 WebCodecs.
//   MP4_AVFOUNDATION=0 skips the native re-encode on macOS.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { access, mkdir, readFile, rm, stat } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/video-mp4-playback.mjs <capture-dir> [dist-dir]");
await mkdir(dir, { recursive: true });

const H264_CANDIDATES = ["avc1.640028", "avc1.4d002a", "avc1.42001f"];
const SIZE = 360;
const FPS = 24;
const SECONDS = 2;

/** Decode one downloaded file in a fresh video element, then paint a frame. */
async function inspectPlayback(page, bytes, label) {
  return page.evaluate(
    async ({ base64, size, fps, seconds, label }) => {
      const binary = atob(base64);
      const data = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        data[index] = binary.charCodeAt(index);
      }
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      video.src = URL.createObjectURL(new Blob([data], { type: "video/mp4" }));
      const settled = (event) =>
        new Promise((resolve, reject) => {
          video.addEventListener(event, resolve, { once: true });
          video.addEventListener(
            "error",
            () => reject(new Error(`${label}: ${video.error?.message ?? "media error"}`)),
            { once: true },
          );
        });
      try {
        await settled("loadedmetadata");
        const presented = new Promise((resolve) => {
          let frames = 0;
          const tick = () => {
            frames += 1;
            if (frames >= 3) {
              resolve(frames);
              return;
            }
            video.requestVideoFrameCallback(tick);
          };
          video.requestVideoFrameCallback(tick);
        });
        // A muted play must present decoded frames, not just parse a header.
        await video.play();
        const frames = await Promise.race([
          presented,
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error(`${label}: no frame presented`)), 8000),
          ),
        ]);
        video.pause();
        video.currentTime = seconds / 2;
        await settled("seeked");
        const canvas = new OffscreenCanvas(size, size);
        const context = canvas.getContext("2d");
        context.drawImage(video, 0, 0, size, size);
        const pixels = context.getImageData(0, 0, size, size).data;
        let coloured = 0;
        for (let offset = 0; offset < pixels.length; offset += 4) {
          if (Math.abs(pixels[offset] - pixels[offset + 2]) > 40) coloured += 1;
        }
        return {
          duration: video.duration,
          width: video.videoWidth,
          height: video.videoHeight,
          frames,
          coloured,
          readyState: video.readyState,
          expectedFrames: Math.round(seconds * fps),
        };
      } finally {
        URL.revokeObjectURL(video.src);
        video.remove();
      }
    },
    { base64: bytes.toString("base64"), size: SIZE, fps: FPS, seconds: SECONDS, label },
  );
}

/** macOS AVFoundation re-encode: proves every sample decodes off-browser. */
async function avfoundationReencode(file, out) {
  if (process.env.MP4_AVFOUNDATION === "0") return "skipped: MP4_AVFOUNDATION=0";
  if (process.platform !== "darwin") return "skipped: not macOS";
  try {
    await access("/usr/bin/avconvert");
  } catch {
    return "skipped: no /usr/bin/avconvert";
  }
  try {
    // The re-encode target must not exist: avconvert refuses to overwrite.
    await rm(out, { force: true });
    execFileSync(
      "/usr/bin/avconvert",
      ["--source", file, "--preset", "PresetAppleM4VCellular", "--output", out],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const { size } = await stat(out);
    return size > 0 ? `${size} bytes re-encoded` : "skipped: empty AVFoundation output";
  } catch (error) {
    throw new Error(`AVFoundation could not decode ${file}: ${error.message}`);
  }
}

/** Stub only the `avc1` probes, leaving the vendored browser otherwise intact. */
const DENY_H264 = () => {
  const Real = window.VideoEncoder;
  if (!Real) return;
  class AvcDenied extends Real {
    static isConfigSupported(config) {
      if (String(config?.codec ?? "").startsWith("avc1")) {
        return Promise.resolve({ supported: false, config });
      }
      return Real.isConfigSupported(config);
    }
  }
  Object.defineProperty(window, "VideoEncoder", {
    value: AvcDenied,
    configurable: true,
    writable: true,
  });
};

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

  async function openOrbit(context) {
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(server.resolvedUrls.local[0]);
    await page.getByRole("button", { name: "Help", exact: true }).click();
    await page
      .locator(".helpList button")
      .filter({ hasText: /Orbit:/ })
      .click();
    await page.getByRole("button", { name: "Open Orbit example" }).click();
    await page.locator('footer .documentName[title="orbit.ron"]').waitFor();
    await page.locator(".stage canvas").waitFor();
    await page.getByRole("button", { name: "Export Video", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Export Video" });
    await dialog.waitFor();
    return { page, dialog, errors };
  }

  async function download(page, dialog, format, name) {
    await page.getByRole("button", { name: `Export ${format}`, exact: true }).click();
    const link = dialog.getByRole("link", { name: `Download ${format}` });
    await link.or(dialog.getByRole("alert")).first().waitFor({ timeout: 120000 });
    assert(await link.isVisible(), await dialog.innerText());
    const event = page.waitForEvent("download");
    await link.click();
    const file = await event;
    assert.equal(file.suggestedFilename(), name);
    const path = `${dir}/${name}`;
    await file.saveAs(path);
    const bytes = await readFile(path);
    assert(bytes.length > 0, `${name}: empty download`);
    const status = await dialog.getByRole("status").innerText();
    assert(status.includes(`${(bytes.length / 1000).toFixed(3)} KB`), status);
    return { bytes, status, path };
  }

  // -------------------------------------------------------------------------
  // 1. A browser with H.264 WebCodecs must produce a downloadable MP4.
  // -------------------------------------------------------------------------
  {
    const context = await browser.newContext();
    const { page, dialog, errors } = await openOrbit(context);
    const codecs = await page.evaluate(async (candidates) => {
      const encodable = [];
      if (typeof VideoEncoder !== "undefined") {
        for (const codec of candidates) {
          try {
            const support = await VideoEncoder.isConfigSupported({
              codec,
              width: 360,
              height: 360,
              bitrate: 1_000_000,
              framerate: 24,
              avc: { format: "avc" },
            });
            if (support.supported) encodable.push(codec);
          } catch {
            // An unsupported codec string throws; try the next candidate.
          }
        }
      }
      const probe = document.createElement("video");
      return {
        userAgent: navigator.userAgent,
        encodable,
        playable: probe.canPlayType('video/mp4; codecs="avc1.640028"'),
      };
    }, H264_CANDIDATES);
    console.log(
      `MP4 codecs in ${codecs.userAgent}: encode=${codecs.encodable.join(",") || "none"} decode=${codecs.playable || "none"}`,
    );
    if (codecs.encodable.length > 0) {
      await dialog.getByRole("radio", { name: "MP4" }).check();
      const { bytes, path } = await download(page, dialog, "MP4", "orbit-wave.mp4");
      assert.equal(bytes.toString("latin1", 4, 8), "ftyp", `${path}: no ftyp box`);
      assert(bytes.includes(Buffer.from("avcC")), `${path}: no avcC sample description`);
      assert(bytes.includes(Buffer.from("avc1")), `${path}: no avc1 sample entry`);
      assert.equal(
        bytes.toString("latin1", 8, 12),
        "isom",
        `${path}: unexpected major brand`,
      );
      const output = dialog.locator(".videoOutput");
      if (codecs.playable) {
        const preview = await dialog.locator("video").evaluate(async (element) => {
          const video = element;
          if (!(video instanceof HTMLVideoElement)) return null;
          await new Promise((resolve, reject) => {
            if (video.readyState >= 1) return resolve();
            video.addEventListener("loadedmetadata", resolve, { once: true });
            video.addEventListener("error", () => reject(new Error("preview error")), {
              once: true,
            });
            setTimeout(() => reject(new Error("preview timeout")), 8000);
          });
          return { duration: video.duration, width: video.videoWidth };
        });
        assert(preview, "the dialog shows an MP4 video preview");
        assert(
          Math.abs(preview.duration - SECONDS) < 0.15,
          `preview duration ${preview.duration}`,
        );
        assert.equal(preview.width, SIZE, "preview width");
        const verdict = await inspectPlayback(page, bytes, "mp4");
        assert(
          Math.abs(verdict.duration - SECONDS) < 0.15,
          `download duration ${verdict.duration}`,
        );
        assert.equal(verdict.width, SIZE, "download width");
        assert.equal(verdict.height, SIZE, "download height");
        assert(verdict.frames >= 3, `presented ${verdict.frames} frames`);
        assert(verdict.readyState >= 2, `readyState ${verdict.readyState}`);
        assert(
          verdict.coloured > 1000,
          `only ${verdict.coloured} coloured pixels decoded`,
        );
        console.log(
          "MP4 download plays in the browser:",
          path,
          `${verdict.width}×${verdict.height}`,
          `${verdict.duration.toFixed(3)} s`,
          `${verdict.frames} frames presented`,
          `${verdict.coloured} coloured pixels`,
        );
      } else {
        // An encoder without a decoder must not pretend the preview plays.
        const alert = dialog.getByRole("alert");
        await alert.waitFor({ timeout: 15000 });
        assert.match(
          await alert.innerText(),
          /could not be decoded.*download it/i,
          "the preview failure names the download as the next step",
        );
        assert.match(await output.innerText(), /Preview unavailable/);
        console.log("MP4 download preview: no H.264 decoder, guidance shown instead");
      }
      const native = await avfoundationReencode(path, `${dir}/orbit-wave-avfoundation.m4v`);
      console.log("MP4 download native decode:", native);
      await page.screenshot({ path: `${dir}/mp4-download.png` });
      assert.deepEqual(errors, []);
    } else {
      console.log("SKIP MP4 download playback: this browser has no H.264 encoder");
    }
    await context.close();
  }

  // -------------------------------------------------------------------------
  // 2. Without an H.264 encoder the dialog must guide the user to WebM.
  // -------------------------------------------------------------------------
  {
    const context = await browser.newContext();
    await context.addInitScript(DENY_H264);
    const { page, dialog, errors } = await openOrbit(context);
    assert(
      await page.evaluate(() => typeof window.VideoEncoder === "function"),
      "the stub keeps WebCodecs present, only avc1 is denied",
    );
    await dialog.getByRole("radio", { name: "MP4" }).check();
    await page.getByRole("button", { name: "Export MP4", exact: true }).click();
    const alert = dialog.getByRole("alert");
    await alert.waitFor({ timeout: 120000 });
    const message = await alert.innerText();
    console.log("codec guidance:", message.replace(/\s+/g, " ").trim());
    assert.match(message, /H\.264/, "the alert names the missing H.264 encoder");
    assert.match(message, /WebM/, "the alert names WebM as the working alternative");
    assert.equal(await dialog.getByRole("link").count(), 0, "no download link on failure");
    await page.screenshot({ path: `${dir}/mp4-codec-unavailable.png` });
    // The guidance must be actionable: WebM still exports and downloads.
    await dialog.getByRole("radio", { name: "WebM" }).check();
    const { bytes, path } = await download(page, dialog, "WebM", "orbit-wave.webm");
    assert.deepEqual(
      [...bytes.subarray(0, 4)],
      [0x1a, 0x45, 0xdf, 0xa3],
      `${path}: no EBML header`,
    );
    console.log("WebM fallback download:", path, bytes.length, "bytes");
    assert.deepEqual(errors, []);
    await context.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
