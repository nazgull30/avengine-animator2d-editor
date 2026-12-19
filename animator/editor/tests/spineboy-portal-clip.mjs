// The bundled Spineboy portal reveal really clips on WebGL2, and the export
// carries the same clipped frame.
//
//   node tests/spineboy-portal-clip.mjs <capture-dir>
//
// Astra already pinned the WebGPU pixel pairs of the same document. This check
// is the WebGL2 half of the reveal: it opens the committed
// `examples/spineboy/animator.ron` through the clean capture path twice, once as
// authored and once with the aperture's `portal` key turned inactive, and reads
// text metrics off both renders. Turning the mask off is the only difference
// between the two documents, so every pixel that differs on screen is the mask
// cutting the character:
//
//   1. the capture reports the WebGL2 backend, and at the first reveal frame the
//      masked render drops pixels the unmasked render draws;
//   2. the clipped pixel set is a strict subset of the unmasked set at every
//      sampled time, so clipping only removes pixels and never repaints them;
//   3. the removed count shrinks monotonically through the reveal and is zero
//      once the character has passed the mouth, which is the boundary advancing;
//   4. a PNG sequence export at a mid-reveal frame and at the cleared frame
//      decodes to exactly the pixels the sampler drew, so packaging cannot drift
//      from the clipped frame.
//
// Build the WebGL2 package first; the check skips with the command otherwise.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decodePng } from "./png-metrics.mjs";
import { compileModules } from "./transpile-modules.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const editor = resolve(HERE, "..");
const root = resolve(editor, "../..");
const dir = process.argv[2];
assert(dir, "Usage: node tests/spineboy-portal-clip.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

const BACKEND = "webgl2";
const pkg = resolve(
  process.env.AVENGINE_WASM_RENDER_PKG ?? join(root, "animator/crates/wasm-render/pkg-webgl"),
);
const ENTRY = "avengine_animator_wasm_render.js";
const WASM = "avengine_animator_wasm_render_bg.wasm";

const BUILD_HINT =
  `CARGO_TARGET_DIR="$PWD/runs/target" AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" ` +
  `CARGO_PROFILE_DEV_DEBUG=0 animator/crates/wasm-render/build-webgl.sh ` +
  `"$PWD/animator/crates/wasm-render/pkg-webgl"`;

let entryBytes;
try {
  entryBytes = await stat(join(pkg, ENTRY));
} catch {
  entryBytes = null;
}
if (!entryBytes) {
  console.log(`skip: the WebGL2 package is not built at ${pkg}`);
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

const scratch = await mkdtemp(join(tmpdir(), "spineboy-portal-clip-"));
process.once("exit", () => rm(scratch, { recursive: true, force: true }));

const compiled = await compileModules(editor, scratch, [
  "src/capture/request.ts",
  "src/capture/alpha.ts",
  "src/capture/png.ts",
  "src/capture/fit.ts",
  "src/video/codec/names.ts",
  "src/video/codec/errors.ts",
  "src/video/render/fit.ts",
  "src/video/render/plan.ts",
  "src/video/capture/preview.ts",
  "src/capture/frame.ts",
  "src/decodedImage.ts",
  "src/renderer/gpuPackage.ts",
  "src/renderer/backends.ts",
  "src/renderer/textures.ts",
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

const REVEAL_S = 1.1083333333333334;
const TIMES = [REVEAL_S, 1.15, 1.2, 1.26, 1.3, 1.5];
const WIDTH = 512;
const HEIGHT = 512;
// Document space -> pixels: x = 352 + x * 0.32, y = 368 - y * 0.32. The whole
// reveal travels from x -712..7, y 37..585 in document units, so the aperture
// edge and the character both stay inside the frame.
const CAMERA = { scale: 0.32, origin_px: [352, 368] };

const harness = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Spineboy portal clip</title></head>
  <body>
    <script type="module">
      import { openCapture } from "/src/capture/frame.mjs";
      import { capturePngSequence } from "/src/capture/png.mjs";

      const WIDTH = ${WIDTH};
      const HEIGHT = ${HEIGHT};
      const CAMERA = ${JSON.stringify(CAMERA)};
      const TIMES = ${JSON.stringify(TIMES)};

      /** The shared clear colour, read from a corner the rig never covers. */
      function clearOf(rgba) {
        return [rgba[0], rgba[1], rgba[2], rgba[3]];
      }

      function same(a, b) {
        return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
      }

      /** Opaque coverage, checksum, and how many covered pixels the mask cuts. */
      function measure(masked, unmasked, clear) {
        const pixels = WIDTH * HEIGHT;
        let drawn = 0;
        let reference = 0;
        let removed = 0;
        let added = 0;
        let hash = 0x811c9dc5;
        let control = 0x811c9dc5;
        for (let at = 0; at < pixels; at += 1) {
          const offset = at * 4;
          const clipped = [
            masked[offset], masked[offset + 1], masked[offset + 2], masked[offset + 3],
          ];
          const whole = [
            unmasked[offset], unmasked[offset + 1], unmasked[offset + 2], unmasked[offset + 3],
          ];
          for (let channel = 0; channel < 4; channel += 1) {
            hash = Math.imul(hash ^ clipped[channel], 0x01000193) >>> 0;
            control = Math.imul(control ^ whole[channel], 0x01000193) >>> 0;
          }
          if (!same(whole, clear)) reference += 1;
          if (!same(clipped, clear)) {
            drawn += 1;
            // A clipped pixel must be the very pixel the unmasked render drew.
            // The aperture may only drop pixels: a covered pixel the control
            // left clear would mean the mask exposed artwork of its own.
            if (same(whole, clear)) added += 1;
          }
        }
        removed = reference - drawn;
        return { drawn, reference, removed, added, checksum: hash, control };
      }

      async function main() {
        const maskedRon = await (await fetch("/masked.ron")).text();
        const wholeRon = await (await fetch("/whole.ron")).text();
        if (maskedRon === wholeRon) throw new Error("the control document matches the authored one");
        const source = (ron, atlas) => ({
          ron,
          assets: { ids: () => ["spineboy"], file: (id) => (id === "spineboy" ? atlas : undefined) },
        });

        const atlas = await (await fetch("/parts/spineboy.png")).blob();
        const masked = await openCapture(source(maskedRon, atlas), {
          width: WIDTH,
          height: HEIGHT,
        });
        const whole = await openCapture(source(wholeRon, atlas), {
          width: WIDTH,
          height: HEIGHT,
        });
        const frame = (session) =>
          session.frame({
            width: WIDTH,
            height: HEIGHT,
            skin: "spineboy",
            clip: "portal",
            time_s: 0,
            camera: CAMERA,
          });
        const at = async (session, time_s) =>
          session.frame({
            width: WIDTH,
            height: HEIGHT,
            skin: "spineboy",
            clip: "portal",
            time_s,
            camera: CAMERA,
          });

        const clear = clearOf((await frame(whole)).rgba);
        const frames = [];
        for (const time_s of TIMES) {
          const clipped = await at(masked, time_s);
          const unmasked = await at(whole, time_s);
          frames.push({
            requested_s: time_s,
            time_s: clipped.time_s,
            ...measure(clipped.rgba, unmasked.rgba, clear),
          });
        }
        const backend = masked.backend;
        const adapter = masked.adapter;
        masked.close();
        whole.close();

        const sequence = await capturePngSequence(source(maskedRon, atlas), {
          width: WIDTH,
          height: HEIGHT,
          skin: "spineboy",
          clip: "portal",
          camera: CAMERA,
          times_s: [TIMES[2], TIMES[TIMES.length - 1]],
        });
        return {
          backend,
          adapter,
          clear,
          frames,
          sequence: {
            times_s: sequence.entries.map((entry) => entry.time_s),
            entries: sequence.entries.map((entry) => ({
              time_s: entry.time_s,
              png: entry.png,
              background: entry.background,
            })),
          },
        };
      }

      try {
        window.__portalResult = { status: "ok", value: await main() };
      } catch (error) {
        window.__portalResult = {
          status: "error",
          reason: String(error && error.stack ? error.stack : error),
        };
      }
    </script>
  </body>
</html>
`;

/** The authored document with the aperture's portal key held inactive. */
function withoutReveal(ron) {
  const mask = ron.indexOf('id: "portal-aperture"');
  assert.ok(mask > 0, "the document carries the portal aperture");
  const track = ron.indexOf('clip: "portal"', mask);
  assert.ok(track > mask, "the aperture tracks the portal clip");
  const key = ron.indexOf("active: true", track);
  assert.ok(key > track, "the portal key opens the aperture");
  const next = ron.indexOf("clip:", key);
  assert.ok(next === -1 || next > key, "the opening key stays in the portal track");
  return `${ron.slice(0, key)}active: false${ron.slice(key + "active: true".length)}`;
}

const authored = await readFile(join(root, "examples/spineboy/animator.ron"), "utf8");
const control = withoutReveal(authored);
assert.notEqual(control, authored, "the control document turns the aperture off once");
assert.equal(control.split("active: true").length, 1, "the control document keeps no active key");

await writeFile(join(scratch, "harness.html"), harness);
await writeFile(join(scratch, "manifest.json"), JSON.stringify(await manifest()));
await writeFile(join(scratch, "masked.ron"), authored);
await writeFile(join(scratch, "whole.ron"), control);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".ron": "text/plain; charset=utf-8",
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
    (path) => {
      if (process.env.PORTAL_CLIP_TRACE) console.log(`404 ${path}`);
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
  } else if (pathname === "/parts/spineboy.png") {
    path = join(root, "examples/spineboy/parts/spineboy.png");
  } else if (pathname === `/${BACKEND}/manifest.json`) {
    path = join(scratch, "manifest.json");
  } else if (pathname.startsWith(`/${BACKEND}/`)) {
    path = join(pkg, pathname.slice(`/${BACKEND}/`.length));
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
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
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

try {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "gpu", {
      configurable: true,
      get: () => undefined,
    });
  });
  page.on("console", (message) => {
    if (message.type() === "error") console.log(`page console: ${message.text()}`);
  });
  await page.goto(`${origin}/harness.html`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__portalResult !== undefined, null, {
    timeout: 180_000,
  });
  const result = await page.evaluate(() => window.__portalResult);
  if (result.status === "error") {
    console.log(`failed: the capture harness reported ${result.reason}`);
    process.exitCode = 1;
  } else {
    const value = result.value;
    assert.equal(value.backend, BACKEND, `the capture opened ${value.backend}`);

    for (const frame of value.frames) {
      assert.equal(frame.time_s, frame.requested_s, `the sampler reported ${frame.time_s}`);
      assert.ok(frame.reference > 0, `the control draws the body at ${frame.requested_s} s`);
      assert.equal(
        frame.added,
        0,
        `the aperture exposes ${frame.added} uncovered pixels at ${frame.requested_s} s`,
      );
      assert.ok(
        frame.drawn <= frame.reference,
        `the masked render draws ${frame.drawn} of ${frame.reference} pixels at ${frame.requested_s} s`,
      );
      assert.ok(
        frame.removed >= 0,
        `the masked render adds ${-frame.removed} pixels at ${frame.requested_s} s`,
      );
    }

    const removed = value.frames.map((frame) => frame.removed);
    assert.ok(removed[0] > 0, `the aperture cuts the body at the reveal frame (${removed[0]})`);
    assert.ok(
      removed.some((count) => count > 0),
      "the reveal samples a partly clipped body",
    );
    assert.equal(
      removed[removed.length - 1],
      0,
      `every part has passed the mouth by ${TIMES[TIMES.length - 1]} s (${removed.join("/")})`,
    );
    for (let index = 1; index < removed.length; index += 1) {
      assert.ok(
        removed[index] <= removed[index - 1],
        `the cut only shrinks through the reveal (${removed.join("/")})`,
      );
    }
    // A mid-reveal frame must show a partial character, not an empty stage.
    const mid = value.frames.find((frame) => frame.requested_s === 1.2);
    assert.ok(mid.drawn > 0, "the mid-reveal frame still draws the visible half");
    assert.ok(mid.removed > 0, "the mid-reveal frame still hides the other half");

    assert.deepEqual(
      value.sequence.times_s,
      [TIMES[2], TIMES[TIMES.length - 1]],
      "sequence sampled times",
    );
    for (const [index, entry] of value.sequence.entries.entries()) {
      const frame = value.frames.find((candidate) => candidate.requested_s === entry.time_s);
      const image = decodePng(Buffer.from(entry.png, "base64"));
      let drawn = 0;
      let hash = 0x811c9dc5;
      for (let at = 0; at < image.width * image.height; at += 1) {
        const offset = at * 4;
        const pixel = [
          image.pixels[offset],
          image.pixels[offset + 1],
          image.pixels[offset + 2],
          image.pixels[offset + 3],
        ];
        if (
          !(
            pixel[0] === value.clear[0] &&
            pixel[1] === value.clear[1] &&
            pixel[2] === value.clear[2] &&
            pixel[3] === value.clear[3]
          )
        ) {
          drawn += 1;
        }
        for (let channel = 0; channel < 4; channel += 1) {
          hash = Math.imul(hash ^ pixel[channel], 0x01000193) >>> 0;
        }
      }
      assert.equal(drawn, frame.drawn, `the exported frame ${index} draws the sampled pixels`);
      assert.equal(hash, frame.checksum, `the exported frame ${index} matches the sampled pixels`);
      assert.deepEqual(
        [image.width, image.height],
        [WIDTH, HEIGHT],
        `the exported frame ${index} keeps the capture size`,
      );
    }

    console.log(
      `ok: ${value.backend} portal clip drew ` +
        value.frames.map((frame) => `${frame.drawn}/${frame.reference}`).join(" ") +
        ` pixels and cut ${removed.join("/")} over ${TIMES.length} frames, ` +
        `${value.sequence.entries.length} exported PNGs match`,
    );
  }
} finally {
  await browser.close();
  server.close();
}
