// Independent video export through the clean capture path.
//
// Every frame is rendered by the shared Rust offscreen renderer through
// `openCapture`, composited by `src/video/capture/source.ts` and then encoded by
// the production `src/video/encode.ts` stack. The check never touches the
// editor stage, a presented canvas or the PixiJS renderer.
//
//   AVENGINE_WASM_RENDER_PKG=<built pkg> \
//     NODE_PATH=<editor node_modules> CHROMIUM_PATH=<chromium> \
//     node tests/video-capture.mjs
//   AVENGINE_CAPTURE_BACKEND=webgl2 AVENGINE_WASM_RENDER_PKG=<built pkg-webgl> \
//     node tests/video-capture.mjs
//
// Encoded files are verified numerically: container parsers assert frame count,
// per-frame delays and total duration (GIF, WebP, WebM, MP4), the browser
// decodes GIF/WebP frames and seeks WebM/MP4 video to compare motion, and alpha
// is checked on decoded pixels plus the WebM alpha layer. Cancellation and two
// consecutive exports of the same reel are part of the same run.
//
// Without the built package, Playwright, Chromium or a WebGPU adapter the suite
// prints one `skip:` line and exits zero. The optional `AVENGINE_CAPTURE_BACKEND`
// forces the WebGL2 fallback package and hides `navigator.gpu`, so the same
// multi-clip reel must prove the session reported the forced backend. MP4 is
// checked `where supported`: when the browser exposes no H.264 decoder the
// container still has to be valid and the decode part is reported as skipped.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { containerMetrics } from "./video-containers.mjs";
import { compileModules } from "./transpile-modules.mjs";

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
const project = join(root, "examples/fabric");
const ENTRY = "avengine_animator_wasm_render.js";
const WASM = "avengine_animator_wasm_render_bg.wasm";

try {
  await stat(join(pkg, ENTRY));
} catch {
  console.log(`skip: the ${BACKEND === "webgl2" ? "WebGL2" : "WebGPU"} package is not built at ${pkg}`);
  process.exit(0);
}

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch (error) {
  console.log(`skip: playwright is unavailable (${error.message.split("\n")[0]})`);
  process.exit(0);
}

const require = createRequire(import.meta.url);
let gifencModule;
let mp4Module;
try {
  const gifDir = dirname(require.resolve("gifenc/package.json"));
  const gifPackage = JSON.parse(await readFile(join(gifDir, "package.json"), "utf8"));
  gifencModule = resolve(gifDir, gifPackage.module);
  const mp4Root = dirname(dirname(require.resolve("mp4-muxer")));
  const mp4Package = JSON.parse(await readFile(join(mp4Root, "package.json"), "utf8"));
  mp4Module = resolve(mp4Root, mp4Package.exports.import);
} catch (error) {
  console.log(`skip: encoder dependencies are unavailable (${error.message.split("\n")[0]})`);
  process.exit(0);
}

const scratch = await mkdtemp(join(tmpdir(), "video-capture-"));
process.once("exit", () => rm(scratch, { recursive: true, force: true }));

const compiled = await compileModules(editor, scratch, [
  "src/capture/alpha.ts",
  "src/capture/frame.ts",
  "src/capture/request.ts",
  "src/capture/fit.ts",
  "src/renderer/gpuPackage.ts",
  "src/renderer/backends.ts",
  "src/renderer/textures.ts",
  "src/decodedImage.ts",
  "src/video/capture/export.ts",
  "src/video/capture/source.ts",
  "src/video/capture/preview.ts",
  "src/video/capture/select.ts",
  "src/capture/editor.ts",
  "src/video/codec/errors.ts",
  "src/video/codec/gif.ts",
  "src/video/codec/mp4.ts",
  "src/video/codec/types.ts",
  "src/video/codec/webcodecs.ts",
  "src/video/codec/webm-writer.ts",
  "src/video/codec/webm.ts",
  "src/video/codec/webp.ts",
  "src/video/encode.ts",
  "src/video/render/fit.ts",
  "src/video/render/plan.ts",
]);

async function manifest() {
  const files = [];
  for (const name of [ENTRY, WASM]) {
    const bytes = await readFile(join(pkg, name));
    files.push({
      name,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  return { format: 1, entry: ENTRY, wasm: WASM, files };
}

const harness = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Independent video capture harness</title>
    <script type="importmap">
      { "imports": { "gifenc": "/vendor/gifenc.js", "mp4-muxer": "/vendor/mp4-muxer.mjs" } }
    </script>
  </head>
  <body>
    <script type="module">
      import { openCaptureVideoFrames } from "/src/video/capture/source.mjs";
      import { exportCaptureVideo } from "/src/video/capture/export.mjs";
      import { exportSelectedVideo } from "/src/video/capture/select.mjs";
      import { encodeVideo } from "/src/video/encode.mjs";
      import { planReel } from "/src/video/render/plan.mjs";

      const SIZE = 96;
      const FPS = 12;
      const DURATION_S = 1;
      const REPEATS = 2;
      const BACKGROUND = "#1d2b36";
      const CAMERA = { scale: 0.22, origin_px: [SIZE / 2, SIZE * 0.62] };
      const REPEAT_SIZE = 360;
      const REPEAT_CAMERA = {
        scale: 0.22 * (REPEAT_SIZE / SIZE),
        origin_px: [REPEAT_SIZE / 2, REPEAT_SIZE * 0.62],
      };
      const documentModel = {
        clips: [{ id: "breeze", duration_s: DURATION_S }],
        skins: [{ id: "fabric" }],
        default_skin: "fabric",
      };
      const reel = planReel(documentModel, "breeze", FPS, REPEATS);
      const multiModel = {
        clips: [
          { id: "breeze", duration_s: 2 },
          { id: "gust", duration_s: 1 },
        ],
        skins: [{ id: "fabric" }],
        default_skin: "fabric",
      };
      // The dialog presets fix their own fps, so the exported reel is planned at
      // the compact preset's 24 fps: 48 frames of breeze, then 24 of gust.
      const MULTI_FPS = 24;
      const multiReel = planReel(multiModel, null, MULTI_FPS, 1);
      const MULTI_SIZE = 360;

      function base64(bytes) {
        let text = "";
        for (let at = 0; at < bytes.length; at += 0x8000) {
          text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
        }
        return btoa(text);
      }

      function checksum(bytes) {
        let hash = 0x811c9dc5;
        for (let at = 0; at < bytes.length; at += 1) {
          hash ^= bytes[at];
          hash = Math.imul(hash, 0x01000193) >>> 0;
        }
        return hash >>> 0;
      }

      function pixelStats(a, b) {
        let differing = 0;
        let clear = 0;
        let opaque = 0;
        let coloured = 0;
        for (let at = 0; at < a.length; at += 4) {
          if (a[at + 3] === 0) clear += 1;
          else if (a[at + 3] === 255) opaque += 1;
          else coloured += 1;
          if (b && (a[at] !== b[at] || a[at + 1] !== b[at + 1] || a[at + 2] !== b[at + 2] || a[at + 3] !== b[at + 3])) {
            differing += 1;
          }
        }
        return { differing, clear, opaque, coloured };
      }

      async function loadProject() {
        const requests = [];
        const fetchTracked = async (path) => {
          requests.push(path);
          return fetch(path);
        };
        const ron = await (await fetchTracked("/project/animator.ron")).text();
        const texture = await (await fetchTracked("/project/parts/fabric.png")).blob();
        const assets = {
          ids: () => ["fabric"],
          file: (id) => (id === "fabric" ? texture : undefined),
          blob: (id) => (id === "fabric" ? texture : undefined),
        };
        return { source: { ron, assets }, requests };
      }

      async function imageDecode(blob, picks, size = SIZE) {
        if (typeof ImageDecoder !== "function") return { supported: false };
        let decoder;
        try {
          decoder = new ImageDecoder({ data: blob.stream(), type: blob.type });
          await decoder.tracks.ready;
          const track = decoder.tracks.selectedTrack;
          const count = track ? track.frameCount : 0;
          const frames = [];
          for (const index of picks) {
            if (index >= count) continue;
            const { image } = await decoder.decode({ frameIndex: index });
            const canvas = document.createElement("canvas");
            canvas.width = size;
            canvas.height = size;
            const context = canvas.getContext("2d");
            context.clearRect(0, 0, size, size);
            context.drawImage(image, 0, 0, size, size);
            const data = context.getImageData(0, 0, size, size).data;
            image.close();
            frames.push({ index, pixels: data, checksum: checksum(data) });
          }
          return {
            supported: true,
            frameCount: count,
            frames: frames.map((frame) => ({
              index: frame.index,
              checksum: frame.checksum,
              stats: pixelStats(frame.pixels),
            })),
            motion: frames.length > 1
              ? pixelStats(frames[0].pixels, frames[1].pixels).differing
              : 0,
          };
        } catch (error) {
          return { supported: false, reason: String(error && error.message ? error.message : error) };
        } finally {
          if (decoder) try { decoder.close(); } catch {}
        }
      }

      async function videoDecode(blob) {
        const video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        const url = URL.createObjectURL(blob);
        video.src = url;
        try {
          await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(Error("metadata timeout")), 10000);
            video.onloadedmetadata = () => { clearTimeout(timer); resolve(); };
            video.onerror = () => {
              clearTimeout(timer);
              reject(Error(video.error && video.error.message ? video.error.message : "video error"));
            };
          });
          const grab = async (time_s) => {
            await new Promise((resolve, reject) => {
              const timer = setTimeout(() => reject(Error("seek timeout")), 10000);
              video.onseeked = () => { clearTimeout(timer); resolve(); };
              video.currentTime = time_s;
            });
            const canvas = document.createElement("canvas");
            canvas.width = SIZE;
            canvas.height = SIZE;
            const context = canvas.getContext("2d");
            context.drawImage(video, 0, 0, SIZE, SIZE);
            const data = context.getImageData(0, 0, SIZE, SIZE).data;
            return { checksum: checksum(data), stats: pixelStats(data), data };
          };
          const first = await grab(0.01);
          const middle = await grab(Math.max(0.05, video.duration / 3));
          return {
            supported: true,
            duration_s: video.duration,
            frameWidth: video.videoWidth,
            frameHeight: video.videoHeight,
            motion: pixelStats(first.data, middle.data).differing,
            first: { checksum: first.checksum, stats: first.stats },
          };
        } catch (error) {
          return { supported: false, reason: String(error && error.message ? error.message : error) };
        } finally {
          video.removeAttribute("src");
          video.load();
          URL.revokeObjectURL(url);
        }
      }

      async function encodeViaSource(source, format, transparent) {
        const controller = new AbortController();
        const frames = await openCaptureVideoFrames(source, {
          size: SIZE,
          reel,
          skin: "fabric",
          camera: CAMERA,
          background: transparent ? "transparent" : BACKGROUND,
          signal: controller.signal,
        });
        let lastProgress = 0;
        try {
          const blob = await encodeVideo({
            format,
            size: SIZE,
            fps: FPS,
            frameCount: reel.frameCount,
            transparent,
            signal: controller.signal,
            progress: (fraction) => { lastProgress = fraction; },
            draw: frames.draw,
          });
          const bytes = new Uint8Array(await blob.arrayBuffer());
          return {
            format,
            transparent,
            mime: blob.type,
            bytes,
            adapter: frames.adapter,
            backend: frames.backend,
            residents: frames.resident_textures,
            captured: frames.captured,
            lastProgress,
          };
        } finally {
          frames.close();
        }
      }

      async function decode(blob, format, transparent) {
        if (format === "gif" || format === "webp") {
          return {
            kind: "image",
            ...(await imageDecode(blob, [0, Math.max(1, Math.floor(reel.frameCount / 4))])),
          };
        }
        const video = await videoDecode(blob);
        return { kind: "video", ...video, transparent };
      }

      async function encodeAndDecode(source, format, transparent) {
        const encoded = await encodeViaSource(source, format, transparent);
        const blob = new Blob([encoded.bytes], { type: encoded.mime });
        const decoded = await decode(blob, format, transparent);
        return {
          format,
          transparent,
          mime: encoded.mime,
          adapter: encoded.adapter,
          backend: encoded.backend,
          residents: encoded.residents,
          captured: encoded.captured,
          lastProgress: encoded.lastProgress,
          base64: base64(encoded.bytes),
          decoded,
        };
      }

      async function cancellation(source) {
        const controller = new AbortController();
        const frames = await openCaptureVideoFrames(source, {
          size: SIZE,
          reel,
          skin: "fabric",
          camera: CAMERA,
          background: BACKGROUND,
          signal: controller.signal,
        });
        let error = null;
        try {
          await encodeVideo({
            format: "gif",
            size: SIZE,
            fps: FPS,
            frameCount: reel.frameCount,
            transparent: false,
            signal: controller.signal,
            progress: (fraction) => {
              if (fraction >= 0.3) controller.abort();
            },
            draw: frames.draw,
          });
        } catch (reason) {
          error = { name: reason && reason.name, message: String(reason && reason.message ? reason.message : reason) };
        } finally {
          window.__cancelCaptured = frames.captured;
          frames.close();
        }
        return { error, captured: window.__cancelCaptured, frameCount: reel.frameCount };
      }

      async function repeat() {
        const options = {
          clip: "breeze",
          skin: "fabric",
          format: "gif",
          preset: "compact",
          background: BACKGROUND,
          repeats: REPEATS,
        };
        // The dialog presets are 360/512/720; the source is size-driven here,
        // so the exporter signature is exercised with the real option shape.
        return options;
      }

      async function firstFrame(blob, size) {
        if (typeof ImageDecoder !== "function") return { supported: false };
        let decoder;
        try {
          decoder = new ImageDecoder({ data: blob.stream(), type: blob.type });
          await decoder.tracks.ready;
          const { image } = await decoder.decode({ frameIndex: 0 });
          const canvas = document.createElement("canvas");
          canvas.width = size;
          canvas.height = size;
          const context = canvas.getContext("2d");
          context.drawImage(image, 0, 0);
          const data = context.getImageData(0, 0, size, size).data;
          image.close();
          return { supported: true, checksum: checksum(data), stats: pixelStats(data) };
        } catch (error) {
          return { supported: false, reason: String(error && error.message ? error.message : error) };
        } finally {
          if (decoder) try { decoder.close(); } catch {}
        }
      }

      // Selection seam: the dialog and the bridge call this instead of one
      // renderer. It must still return a decodable file and keep fitted cameras
      // deterministic across two runs and cancellable between frames.
      async function selectExport(project, format, signal, progress) {
        return exportSelectedVideo({
          session: {
            revision: 1,
            snapshot: () => ({ document: documentModel, revision: 1 }),
            exportRon: () => ({ document: project.source.ron, revision: 1, format: "ron" }),
          },
          images: project.source.assets,
          options: {
            clip: "breeze",
            skin: "fabric",
            format,
            preset: "compact",
            background: BACKGROUND,
            repeats: 1,
          },
          signal,
          progress,
        });
      }

      async function selected() {
        const project = await loadProject();
        const first = await selectExport(project, "gif", new AbortController().signal, () => {});
        const second = await selectExport(project, "gif", new AbortController().signal, () => {});
        const firstBytes = new Uint8Array(await first.arrayBuffer());
        const secondBytes = new Uint8Array(await second.arrayBuffer());
        const firstBlob = new Blob([firstBytes], { type: first.type });
        const control = new AbortController();
        let abortError = null;
        try {
          await selectExport(project, "gif", control.signal, (fraction) => {
            if (fraction >= 0.3) control.abort();
          });
        } catch (error) {
          abortError = { name: error && error.name, message: String(error && error.message) };
        }
        return {
          mime: first.type,
          length: firstBytes.length,
          equalBytes:
            firstBytes.length === secondBytes.length &&
            firstBytes.every((value, at) => value === secondBytes[at]),
          first: await firstFrame(firstBlob, 360),
          abortError,
        };
      }

      /**
       * Every clip of the document in one reel through the shared selector.
       *
       * No explicit camera is named, so the source fits the artwork of every
       * clip. The boundary frames are decoded to prove the clip order, the
       * per-clip frame counts and the animation inside each clip.
       */
      async function multiSelect(project, signal, progress) {
        return exportSelectedVideo({
          session: {
            revision: 1,
            snapshot: () => ({ document: multiModel, revision: 1 }),
            exportRon: () => ({ document: project.source.ron, revision: 1, format: "ron" }),
          },
          images: project.source.assets,
          options: {
            clip: null,
            skin: "fabric",
            format: "gif",
            preset: "compact",
            background: BACKGROUND,
            repeats: 1,
          },
          signal,
          progress,
        });
      }

      /**
       * Decode the whole multi-clip reel through the video element.
       *
       * The container carries every clip's frames in document order, so
       * seeking to the first and last frame of each clip proves the order,
       * the per-clip timing and that both clips were actually drawn.
       */
      async function multiSeeks(project) {
        const controller = new AbortController();
        const frames = await openCaptureVideoFrames(
          { ron: project.source.ron, assets: project.source.assets },
          {
            size: SIZE,
            reel: multiReel,
            skin: "fabric",
            background: BACKGROUND,
            signal: controller.signal,
          },
        );
        let bytes;
        try {
          const blob = await encodeVideo({
            format: "webm",
            size: SIZE,
            fps: MULTI_FPS,
            frameCount: multiReel.frameCount,
            transparent: false,
            signal: controller.signal,
            progress: () => {},
            draw: frames.draw,
          });
          bytes = new Uint8Array(await blob.arrayBuffer());
        } finally {
          frames.close();
        }
        const url = URL.createObjectURL(new Blob([bytes], { type: "video/webm" }));
        const video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.src = url;
        try {
          await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(Error("metadata timeout")), 10000);
            video.onloadedmetadata = () => { clearTimeout(timer); resolve(); };
            video.onerror = () => { clearTimeout(timer); reject(Error("video error")); };
          });
          const boundary = multiReel.segments[0].frames;
          const last = multiReel.frameCount - 1;
          const times = [
            0.02,
            boundary / MULTI_FPS - 0.02,
            boundary / MULTI_FPS + 0.02,
            last / MULTI_FPS + 0.02,
          ];
          const grabs = [];
          for (const time of times) {
            await new Promise((resolve, reject) => {
              const timer = setTimeout(() => reject(Error("seek timeout")), 10000);
              video.onseeked = () => { clearTimeout(timer); resolve(); };
              video.currentTime = Math.min(time, Math.max(0, video.duration - 0.01));
            });
            const canvas = document.createElement("canvas");
            canvas.width = SIZE;
            canvas.height = SIZE;
            const context = canvas.getContext("2d");
            context.drawImage(video, 0, 0, SIZE, SIZE);
            const data = context.getImageData(0, 0, SIZE, SIZE).data;
            grabs.push({ time_s: time, checksum: checksum(data), stats: pixelStats(data), pixels: data });
          }
          return {
            supported: true,
            duration_s: video.duration,
            width: video.videoWidth,
            height: video.videoHeight,
            frames: grabs.map(({ pixels, ...rest }) => rest),
            motion: {
              breeze: pixelStats(grabs[0].pixels, grabs[1].pixels).differing,
              boundary: pixelStats(grabs[1].pixels, grabs[2].pixels).differing,
              gust: pixelStats(grabs[2].pixels, grabs[3].pixels).differing,
            },
          };
        } catch (error) {
          return { supported: false, reason: String(error && error.message ? error.message : error) };
        } finally {
          video.removeAttribute("src");
          video.load();
          URL.revokeObjectURL(url);
        }
      }


      async function multiClip() {
        const project = await loadProject();
        const first = await multiSelect(project, new AbortController().signal, () => {});
        const second = await multiSelect(project, new AbortController().signal, () => {});
        const firstBytes = new Uint8Array(await first.arrayBuffer());
        const secondBytes = new Uint8Array(await second.arrayBuffer());
        const decoded = await multiSeeks(project);
        const controller = new AbortController();
        const frames = await openCaptureVideoFrames(
          { ron: project.source.ron, assets: project.source.assets },
          {
            size: SIZE,
            reel: multiReel,
            skin: "fabric",
            background: BACKGROUND,
            signal: controller.signal,
          },
        );
        let abortError = null;
        try {
          await encodeVideo({
            format: "gif",
            size: SIZE,
            fps: FPS,
            frameCount: multiReel.frameCount,
            transparent: false,
            signal: controller.signal,
            progress: (fraction) => {
              if (fraction >= 0.3) controller.abort();
            },
            draw: frames.draw,
          });
        } catch (error) {
          abortError = { name: error && error.name, message: String(error && error.message) };
        } finally {
          window.__multiCaptured = frames.captured;
          frames.close();
        }
        return {
          mime: first.type,
          backend: frames.backend,
          length: firstBytes.length,
          size: MULTI_SIZE,
          fps: MULTI_FPS,
          frameCount: multiReel.frameCount,
          segmentFrames: multiReel.segments.map((segment) => segment.frames),
          equalBytes:
            firstBytes.length === secondBytes.length &&
            firstBytes.every((value, at) => value === secondBytes[at]),
          base64: base64(firstBytes),
          decoded,
          abortError,
          captured: window.__multiCaptured,
        };
      }

      async function main() {
        const started = performance.now();
        const { source, requests } = await loadProject();
        const results = [];
        for (const [format, transparent] of [
          ["gif", false],
          ["webp", false],
          ["webm", false],
          ["mp4", false],
          ["gif", true],
          ["webp", true],
          ["webm", true],
        ]) {
          results.push(await encodeAndDecode(source, format, transparent));
        }

        const cancel = await cancellation(source);

        // Two consecutive full exports of the same reel: the second one must
        // reproduce the same container metrics and decoded first frame.
        const options = await repeat();
        const first = await exportCaptureVideo(
          source,
          documentModel,
          options,
          REPEAT_CAMERA,
          new AbortController().signal,
          () => {},
        );
        const second = await exportCaptureVideo(
          source,
          documentModel,
          options,
          REPEAT_CAMERA,
          new AbortController().signal,
          () => {},
        );
        const firstBytes = new Uint8Array(await first.arrayBuffer());
        const secondBytes = new Uint8Array(await second.arrayBuffer());
        const repeatDecoded = await imageDecode(first, [0]);
        const secondDecoded = await imageDecode(second, [0]);
        const selectedExport = await selected();
        const multiExport = await multiClip();

        return {
          size: SIZE,
          fps: FPS,
          frameCount: reel.frameCount,
          adapter: results[0].adapter,
          backend: results[0].backend,
          residents: results[0].residents,
          requests,
          results: results.map(({ base64, ...rest }) => ({ ...rest, base64 })),
          cancel,
          repeat: {
            firstLength: firstBytes.length,
            secondLength: secondBytes.length,
            equalBytes: firstBytes.length === secondBytes.length && firstBytes.every((value, at) => value === secondBytes[at]),
            first: repeatDecoded.frames && repeatDecoded.frames[0] ? repeatDecoded.frames[0] : null,
            second: secondDecoded.frames && secondDecoded.frames[0] ? secondDecoded.frames[0] : null,
          },
          selected: selectedExport,
          multi: multiExport,
          timings_ms: { total: Math.round(performance.now() - started) },
        };
      }

      try {
        window.__videoCaptureResult = await main();
      } catch (error) {
        window.__videoCaptureResult = {
          status: "error",
          reason: String(error && error.stack ? error.stack : error),
        };
      }
    </script>
  </body>
</html>
`;

await writeFile(join(scratch, "harness.html"), harness);
await writeFile(join(scratch, "manifest.json"), JSON.stringify(await manifest()));

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".ron": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

function serve(response, path) {
  return stat(path).then(
    (info) => {
      if (!info.isFile()) throw Error("not a file");
      response.writeHead(200, {
        "content-type": MIME[extname(path)] ?? "application/octet-stream",
        "content-length": info.size,
      });
      createReadStream(path).pipe(response);
    },
    () => {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("not found");
    },
  );
}

const server = createServer((request, response) => {
  const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
  let path;
  if (pathname === "/" || pathname === "/harness.html") {
    path = join(scratch, "harness.html");
  } else if (pathname.startsWith("/src/")) {
    const name = pathname.slice("/src/".length);
    path = compiled.get(`src/${name.replace(/\.mjs$/, ".ts")}`) ?? join(scratch, "src", name);
  } else if (pathname === `/${BACKEND}/manifest.json`) {
    path = join(scratch, "manifest.json");
  } else if (pathname.startsWith(`/${BACKEND}/`)) {
    path = join(pkg, pathname.slice(`/${BACKEND}/`.length));
  } else if (pathname.startsWith("/project/")) {
    path = join(project, pathname.slice("/project/".length));
  } else if (pathname === "/vendor/gifenc.js") {
    path = gifencModule;
  } else if (pathname === "/vendor/mp4-muxer.mjs") {
    path = mp4Module;
  } else {
    path = join(scratch, pathname.slice(1));
  }
  serve(response, path).catch(() => {
    response.writeHead(500);
    response.end();
  });
});

await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

const launchOptions = {
  headless: true,
  args:
    BACKEND === "webgl2"
      ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
      : ["--enable-unsafe-webgpu", "--enable-features=Vulkan"],
};
if (process.env.CHROMIUM_PATH) launchOptions.executablePath = process.env.CHROMIUM_PATH;

let browser;
try {
  browser = await chromium.launch(launchOptions);
} catch (error) {
  console.log(`skip: Chromium did not start (${error.message.split("\n")[0]})`);
  server.close();
  process.exit(0);
}

const failures = [];
function check(condition, message) {
  if (!condition) failures.push(message);
}
function passes(name, detail) {
  console.log(`PASS ${name}: ${detail}`);
}

try {
  const page = await browser.newPage();
  if (BACKEND === "webgl2") {
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "gpu", {
        configurable: true,
        get: () => undefined,
      });
    });
  }
  page.on("console", (message) => {
    if (message.type() === "error") console.log(`page console: ${message.text()}`);
  });
  await page.goto(`${origin}/harness.html`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__videoCaptureResult !== undefined, null, {
    timeout: 300_000,
  });
  const result = await page.evaluate(() => window.__videoCaptureResult);
  if (result.status === "error") {
    console.log(`failed: the video capture harness reported ${result.reason}`);
    process.exitCode = 1;
  } else {
    check(result.requests.length === 2, `two project fetches, got ${result.requests.length}`);
    check(result.backend === BACKEND, `capture backend expected ${BACKEND}, got ${result.backend}`);
    check(result.residents === 1, `one resident texture, got ${result.residents}`);
    check(result.frameCount === 24, `the reel has 24 output frames, got ${result.frameCount}`);

    const byKey = new Map(result.results.map((entry) => [`${entry.format}-${entry.transparent}`, entry]));
    const expected = {
      gif: { frames: result.frameCount, totalMs: (result.frameCount * 1000) / result.fps },
      webp: { frames: result.frameCount, totalMs: (result.frameCount * 1000) / result.fps },
      webm: { frames: result.frameCount, durationS: result.frameCount / result.fps },
      mp4: { samples: result.frameCount, durationS: result.frameCount / result.fps },
    };

    for (const [key, entry] of byKey) {
      const buffer = Buffer.from(entry.base64, "base64");
      check(buffer.length > 100, `${key}: file has ${buffer.length} bytes`);
      check(entry.lastProgress === 1, `${key}: progress reached 1, got ${entry.lastProgress}`);
      check(entry.captured === result.frameCount, `${key}: captured ${entry.captured} frames`);
      const metrics = containerMetrics(entry.format, buffer);
      const want = expected[entry.format];
      if (entry.format === "gif") {
        check(metrics.width === result.size && metrics.height === result.size, `${key}: ${metrics.width}x${metrics.height}`);
        check(metrics.frames === want.frames, `${key}: ${metrics.frames} frames, expected ${want.frames}`);
        check(Math.abs(metrics.delays.reduce((sum, value) => sum + value, 0) - want.totalMs) <= 10, `${key}: delays sum to ${metrics.delays.reduce((sum, value) => sum + value, 0)} ms`);
        check(metrics.loops === 0, `${key}: loops forever`);
        if (entry.transparent) check(metrics.transparentFrames === metrics.frames, `${key}: every frame is transparent`);
      } else if (entry.format === "webp") {
        check(metrics.width === result.size && metrics.height === result.size, `${key}: ${metrics.width}x${metrics.height}`);
        check(metrics.frames.length === want.frames, `${key}: ${metrics.frames.length} frames, expected ${want.frames}`);
        check(Math.abs(metrics.totalMs - want.totalMs) <= 10, `${key}: total ${metrics.totalMs} ms`);
        check(metrics.loop === 0, `${key}: loops forever`);
        if (entry.transparent) check(metrics.alpha === true, `${key}: alpha flag set`);
      } else if (entry.format === "webm") {
        check(metrics.width === result.size && metrics.height === result.size, `${key}: ${metrics.width}x${metrics.height}`);
        check(metrics.frames === want.frames, `${key}: ${metrics.frames} frames, expected ${want.frames}`);
        check(Math.abs(metrics.durationS - want.durationS) <= 0.05, `${key}: ${metrics.durationS.toFixed(3)} s`);
        if (entry.transparent) check(metrics.alphaFrames === metrics.frames, `${key}: ${metrics.alphaFrames} alpha frames`);
      } else if (entry.format === "mp4") {
        check(metrics.width === result.size && metrics.height === result.size, `${key}: ${metrics.width}x${metrics.height}`);
        check(metrics.samples === want.samples, `${key}: ${metrics.samples} samples, expected ${want.samples}`);
        check(Math.abs(metrics.durationS - want.durationS) <= 0.05, `${key}: ${metrics.durationS.toFixed(3)} s`);
        check(metrics.handler === "vide", `${key}: video handler`);
      }

      const decoded = entry.decoded;
        const firstFrame = decoded.first ?? (decoded.frames && decoded.frames[0]);
      if (decoded.supported) {
        check(decoded.frameWidth === undefined || (decoded.frameWidth === result.size && decoded.frameHeight === result.size), `${key}: decoded ${decoded.frameWidth}x${decoded.frameHeight}`);
        check(decoded.frameCount === undefined || decoded.frameCount === want.frames, `${key}: decoder reports ${decoded.frameCount} frames`);
        check(decoded.motion > 0, `${key}: decoded frames move by ${decoded.motion} pixels`);
        if (decoded.duration_s !== undefined) {
          check(Math.abs(decoded.duration_s - want.durationS) <= 0.05, `${key}: decoded duration ${decoded.duration_s.toFixed(3)} s`);
        }
        if (entry.transparent && entry.format !== "webm") {
          check(firstFrame.stats.clear > 0, `${key}: decoded alpha keeps ${firstFrame.stats.clear} clear pixels`);
        }
        if (!entry.transparent) {
          check(firstFrame.stats.clear === 0, `${key}: opaque output has no clear pixels`);
        }
      } else {
        console.log(`skip ${key}: browser decode unavailable (${decoded.reason ?? "unsupported"})`);
        check(entry.format === "mp4" || entry.format === "webm", `${key}: only video decode may skip`);
      }
    }

    check(result.cancel.error !== null, "cancellation rejects the export");
    check(result.cancel.error && result.cancel.error.name === "AbortError", `cancellation raised ${result.cancel.error && result.cancel.error.name}`);
    check(result.cancel.captured > 0 && result.cancel.captured < result.cancel.frameCount, `cancellation stopped after ${result.cancel.captured} of ${result.cancel.frameCount} frames`);
    check(result.repeat.equalBytes === true, "two exports of the same reel are byte identical");
    check(result.repeat.first && result.repeat.second && result.repeat.first.checksum === result.repeat.second.checksum, "two exports decode to the same first frame");
    check(result.selected.length > 100, `selected export has ${result.selected.length} bytes`);
    check(result.selected.equalBytes === true, "two selected exports are byte identical with a fitted camera");
    check(result.selected.first && result.selected.first.stats.opaque > 0, "selected export decodes to opaque artwork");
    check(result.selected.abortError && result.selected.abortError.name === "AbortError", `selected cancellation raised ${result.selected.abortError && result.selected.abortError.name}`);

    const multi = result.multi;
    check(multi.backend === BACKEND, `multi-clip backend expected ${BACKEND}, got ${multi.backend}`);
    check(multi.frameCount === 72, `the multi-clip reel has 72 output frames, got ${multi.frameCount}`);
    check(
      multi.segmentFrames.length === 2 && multi.segmentFrames[0] === 48 && multi.segmentFrames[1] === 24,
      `per-clip frames are ${multi.segmentFrames.join("+")}`,
    );
    check(multi.length > 100, `multi-clip export has ${multi.length} bytes`);
    const multiMetrics = containerMetrics("gif", Buffer.from(multi.base64, "base64"));
    check(multiMetrics.width === multi.size && multiMetrics.height === multi.size, `multi: ${multiMetrics.width}x${multiMetrics.height}`);
    check(multiMetrics.frames === multi.frameCount, `multi: ${multiMetrics.frames} frames, expected ${multi.frameCount}`);
    const multiDelays = multiMetrics.delays.reduce((sum, value) => sum + value, 0);
    check(Math.abs(multiDelays - (multi.frameCount * 1000) / multi.fps) <= 10, `multi: delays sum to ${multiDelays} ms`);
    check(multi.equalBytes === true, "two multi-clip exports are byte identical");
    if (multi.decoded.supported) {
      check(Math.abs(multi.decoded.duration_s - multi.frameCount / multi.fps) <= 0.05, `multi: decoded duration ${multi.decoded.duration_s}`);
      check(multi.decoded.width === result.size && multi.decoded.height === result.size, `multi: decoded ${multi.decoded.width}x${multi.decoded.height}`);
      check(multi.decoded.motion.breeze > 0, `the breeze clip animates by ${multi.decoded.motion.breeze} pixels`);
      check(multi.decoded.motion.gust > 0, `the gust clip animates by ${multi.decoded.motion.gust} pixels`);
      check(multi.decoded.motion.boundary > 0, `the clip boundary switches artwork by ${multi.decoded.motion.boundary} pixels`);
    } else {
      check(false, `multi: the browser must decode the multi-clip WebM (${multi.decoded.reason ?? "unsupported"})`);
    }
    check(multi.abortError && multi.abortError.name === "AbortError", `multi cancellation raised ${multi.abortError && multi.abortError.name}`);
    check(multi.captured > 0 && multi.captured < multi.frameCount, `multi cancellation stopped after ${multi.captured} of ${multi.frameCount} frames`);

    if (failures.length > 0) {
      for (const message of failures) console.log(`FAIL ${message}`);
      process.exitCode = 1;
    } else {
      passes(
        "independent video capture",
        `${result.results.length} files, ${result.frameCount} frames, ` +
          `GIF/WebP/WebM/MP4 cadence, motion, alpha, cancellation, two exports, ` +
          `two selected exports and a fitted two-clip reel in document order`,
      );
      passes("timings", `whole harness ${result.timings_ms.total} ms`);
    }
  }
} finally {
  await browser.close().catch(() => {});
  server.close();
}
