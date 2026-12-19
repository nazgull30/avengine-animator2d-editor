// WebP textures in the browser editor: generated fixtures only.
//
//   NODE_PATH=<playwright> node --test tests/webp-textures.mjs
//
// One browser session checks header bounds, a real 28-byte lossless WebP,
// PNG/WebP straight-alpha parity (lossless exact, lossy alpha exact), atlas
// rendering and alpha segmentation, then drives the mounted editor: mixed
// PNG/WebP binding, atlas alpha preview, converting WebP artwork to a mesh,
// loose save and package reopen, and replacing WebP bytes under one path.
// Captures stay in TEST_CAPTURE_DIR (or ../../runs/webp-textures). No bitmap
// is returned to the test output.

import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { unzipSync } from "fflate";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const captures =
  process.env.TEST_CAPTURE_DIR ?? resolve(editor, "../../runs/webp-textures");


// A 12x12 block with a transparent border and semi-transparent interior.
// The lossless fixture was generated once with cwebp -lossless from these
// exact straight-alpha pixels; the tiny fixture is a valid 28-byte 1x1
// transparent lossless WebP, short enough to catch a 30-byte header ceiling.
const LOSSLESS_BLOCK =
  "UklGRj4AAABXRUJQVlA4TDEAAAAvC8ACECcwUMM9KAKBFG52gQ4AQyHARNAYUkghgfy97jGI6P8iMIsicF1QFKjrR48AAA==";
const TINY_LOSSLESS = "UklGRhQAAABXRUJQVlA4TAgAAAAvAAAAEIiICA==";

const WIDTH = 12;
const HEIGHT = 12;

function pattern() {
  const rgba = new Uint8Array(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y += 1)
    for (let x = 0; x < WIDTH; x += 1) {
      const inside = x >= 2 && x < 10 && y >= 2 && y < 10;
      const offset = (y * WIDTH + x) * 4;
      if (!inside) continue;
      rgba[offset] = 220;
      rgba[offset + 1] = 80;
      rgba[offset + 2] = 40;
      rgba[offset + 3] = [255, 192, 128, 64][(x + y) % 4];
    }
  return rgba;
}

let crcTable;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, payload) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(payload.length, 0);
  head.write(type, 4, "latin1");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), payload])), 0);
  return Buffer.concat([head, payload, tail]);
}

function pngFromRgba(rgba, width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const scanlines = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    scanlines[y * (width * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(
      scanlines,
      y * (width * 4 + 1) + 1,
    );
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(scanlines)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const point = (x, y) => ({ x, y });
const fixture = {
  schema_version: 2,
  name: "WebP textures",
  units: { pixels_per_unit: 2 },
  textures: { body: "parts/body.png", mark: "textures/mark.webp" },
  skeleton: {
    nodes: [
      {
        id: "root",
        name: "Root",
        parent: null,
        rest: { translation: point(0, 0), rotation_rad: 0, scale: point(1, 1) },
        local: { translation: point(0, 0), rotation_rad: 0, scale: point(1, 1) },
        length: null,
      },
    ],
  },
  clips: [],
  constraints: [],
  masks: [],
  poses: [],
  default_skin: "default",
  slots: [
    { id: "body", name: "Body", bone: "root", layer: "base", default_attachment: "body_image", draw_order: 0 },
    { id: "mark", name: "Mark", bone: "root", layer: "base", default_attachment: "mark_image", draw_order: 1 },
  ],
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [
        {
          slot: "body",
          attachments: [
            {
              id: "body_image",
              name: "Body",
              pivot: { offset: point(0, 0), rotation_rad: 0 },
              kind: { kind: "image", asset: "body", region: null, size: point(12, 12) },
            },
          ],
        },
        {
          slot: "mark",
          attachments: [
            {
              id: "mark_image",
              name: "Mark",
              pivot: { offset: point(0, 0), rotation_rad: 0 },
              kind: { kind: "image", asset: "mark", region: null, size: point(12, 12) },
            },
          ],
        },
      ],
    },
  ],
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
};

test("WebP texture import, parity, atlas, segmentation, mesh and package round trip", async () => {
  await mkdir(captures, { recursive: true });
  const server = await createServer({
    server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
  });
  let browser;
  try {
    await server.listen();
    const origin = server.resolvedUrls.local[0];
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && !/WebSocket|\[vite\]/.test(message.text()))
        errors.push(message.text());
    });

    const wasm = page.waitForResponse((response) => response.url().endsWith(".wasm"));
    await page.goto(origin);
    assert((await wasm).ok());
    await page.locator(".stage canvas").waitFor();

    // Generate the lossy WebP with alpha in the browser from the same pattern.
    const lossyB64 = await page.evaluate(async (rgba) => {
      const canvas = new OffscreenCanvas(12, 12);
      const context = canvas.getContext("2d");
      const image = context.createImageData(12, 12);
      image.data.set(rgba);
      context.putImageData(image, 0, 0);
      const blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.85 });
      return btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
    }, [...pattern()]);
    const pngBytes = pngFromRgba(pattern(), WIDTH, HEIGHT);
    const losslessBytes = Buffer.from(LOSSLESS_BLOCK, "base64");
    const tinyBytes = Buffer.from(TINY_LOSSLESS, "base64");
    await writeFile(join(captures, "body.png"), pngBytes);
    await writeFile(join(captures, "body-lossy.webp"), Buffer.from(lossyB64, "base64"));
    await writeFile(join(captures, "mark.webp"), losslessBytes);
    await writeFile(join(captures, "mark-lossy.webp"), Buffer.from(lossyB64, "base64"));
    await writeFile(join(captures, "fixture.json"), JSON.stringify(fixture));

    // ---------------------------------------------------------------------
    // Browser modules: headers, tiny WebP, alpha parity, atlas and segmentation
    const modules = await page.evaluate(
      async ({ png, lossless, lossy, tiny }) => {
        const { imageHeaderDimensions } = await import("/src/imageHeader.ts");
        const { ImageAssets } = await import("/src/imageAssets.ts");
        const { readAlphaMask } = await import("/src/imageAlpha.ts");
        const { renderAtlas } = await import("/src/projectUi/atlas.ts");
        const { suggestRegions } = await import("/src/projectUi/atlasSuggestions.ts");
        const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
        const b64 = async (blob) =>
          btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
        const failure = (fn) => {
          try {
            fn();
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
          return null;
        };
        const tinyBytes = bytes(tiny);
        const tinyDims = imageHeaderDimensions(tinyBytes);
        const tinyAssets = new ImageAssets();
        const tinyLoaded = await tinyAssets.load(
          "tiny",
          new File([tinyBytes], "tiny.webp", { type: "image/webp" }),
        );
        const tinyRgba = await tinyAssets.decoded("tiny").rgba8();
        tinyAssets.dispose();

        const losslessBytes = bytes(lossless);
        const pngBytes = bytes(png);
        const lossyBytes = bytes(lossy);
        async function loaded(bytesIn, name, type) {
          const assets = new ImageAssets();
          await assets.load("a", new File([bytesIn], name, { type }));
          const rgba = await assets.decoded("a").rgba8();
          const alpha = await readAlphaMask(new Blob([bytesIn], { type }), null);
          const build = await renderAtlas(
            assets,
            {
              width: 14,
              height: 14,
              padding: 1,
              regions: [{ asset: "a", x: 1, y: 1, width: 12, height: 12 }],
            },
            "a.atlas.png",
            { a: "a.png" },
            "a.atlas.json",
          );
          const zip = await b64(build.bundle);
          const suggestion = suggestRegions(rgba, []);
          const result = {
            rgba: Array.from(rgba.data),
            alpha: Array.from(alpha.coverage),
            suggestion: suggestion.regions.map((region) => region.rect),
            zip,
          };
          assets.dispose();
          return result;
        }
        const pngResult = await loaded(pngBytes, "a.png", "image/png");
        const losslessResult = await loaded(losslessBytes, "a.webp", "image/webp");
        const lossyResult = await loaded(lossyBytes, "a.webp", "image/webp");

        // Malformed and oversized headers are refused before any decoder call.
        const headerOnly = new Uint8Array(30);
        headerOnly.set([0x52, 0x49, 0x46, 0x46, 0x16, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
        headerOnly.set([0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a], 20);
        new DataView(headerOnly.buffer).setUint32(16, 10, true);
        headerOnly[26] = 8;
        headerOnly[28] = 6;
        const badSync = headerOnly.slice();
        badSync[23] = 0;
        const badVersion = losslessBytes.slice();
        badVersion[24] |= 0x80;
        const badVp8xSize = new Uint8Array(30);
        badVp8xSize.set([0x52, 0x49, 0x46, 0x46, 0x16, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58]);
        new DataView(badVp8xSize.buffer).setUint32(16, 9, true);
        const oversizedVp8l = new Uint8Array(25);
        oversizedVp8l.set([0x52, 0x49, 0x46, 0x46, 0x11, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c, 5, 0, 0, 0, 0x2f]);
        new DataView(oversizedVp8l.buffer).setUint32(21, 8192, true);
        const headerCases = {
          truncated: failure(() => imageHeaderDimensions(losslessBytes.slice(0, 13))),
          badSync: failure(() => imageHeaderDimensions(badSync)),
          badVersion: failure(() => imageHeaderDimensions(badVersion)),
          badVp8xSize: failure(() => imageHeaderDimensions(badVp8xSize)),
          oversizedVp8l: failure(() => imageHeaderDimensions(oversizedVp8l)),
          mismatchedMime: failure(() => imageHeaderDimensions(tinyBytes, "image/png")),
        };
        const rejectedAssets = new ImageAssets();
        let decoderCalls = 0;
        const original = window.createImageBitmap;
        window.createImageBitmap = (...args) => {
          decoderCalls += 1;
          return original.apply(window, args);
        };
        let badSyncLoad = null;
        try {
          await rejectedAssets.load("bad", new File([badSync], "bad.webp", { type: "image/webp" }));
        } catch (error) {
          badSyncLoad = error.message;
        } finally {
          window.createImageBitmap = original;
          rejectedAssets.dispose();
        }
        return {
          tinyDims,
          tinyLoaded,
          tinyRgba: Array.from(tinyRgba.data),
          png: pngResult,
          lossless: losslessResult,
          lossy: lossyResult,
          headerCases,
          badSyncLoad,
          decoderCalls,
        };
      },
      {
        png: pngBytes.toString("base64"),
        lossless: LOSSLESS_BLOCK,
        lossy: lossyB64,
        tiny: TINY_LOSSLESS,
      },
    );

    assert.deepEqual(modules.tinyDims, { width: 1, height: 1 });
    assert.equal(modules.tinyLoaded, true);
    assert.equal(modules.tinyRgba.length, 4);
    assert.deepEqual(modules.tinyRgba, [0, 0, 0, 0]);
    assert.deepEqual(modules.png.rgba, modules.lossless.rgba, "lossless WebP matches PNG straight alpha");
    assert.deepEqual(modules.png.alpha, modules.lossless.alpha, "lossless WebP alpha mask matches PNG");
    assert.deepEqual(modules.lossless.suggestion, modules.png.suggestion);
    assert.deepEqual(modules.lossy.suggestion, modules.png.suggestion);
    assert.equal(modules.png.alpha.length, WIDTH * HEIGHT);
    for (let index = 0; index < modules.png.alpha.length; index += 1)
      assert.equal(modules.lossy.alpha[index], modules.png.alpha[index], `lossy alpha at ${index}`);
    for (let index = 0; index < modules.png.rgba.length; index += 4) {
      assert.equal(modules.lossy.rgba[index + 3], modules.png.rgba[index + 3], `lossy RGBA alpha at ${index}`);
      if (modules.png.rgba[index + 3] === 0) continue;
      for (let channel = 0; channel < 3; channel += 1) {
        assert(
          Math.abs(modules.lossy.rgba[index + channel] - modules.png.rgba[index + channel]) <= 64,
          `lossy colour at ${index + channel}`,
        );
      }
    }
    for (const [name, message] of Object.entries(modules.headerCases)) {
      assert.match(String(message), /Invalid image format or dimensions/, name);
    }
    assert.match(String(modules.badSyncLoad), /invalid PNG\/WebP/);
    assert.equal(modules.decoderCalls, 0, "malformed WebP header reaches no decoder");

    // Decode each atlas PNG and compare its rendered pixels in the browser.
    const atlasPngs = {};
    for (const kind of ["png", "lossless", "lossy"]) {
      const archive = unzipSync(Uint8Array.from(Buffer.from(modules[kind].zip, "base64")));
      assert(Object.keys(archive).includes("a.atlas.png"), `${kind} atlas png exists`);
      atlasPngs[kind] = Buffer.from(archive["a.atlas.png"]).toString("base64");
    }
    const atlas = await page.evaluate(async (sources) => {
      const decoded = {};
      for (const [kind, text] of Object.entries(sources)) {
        const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext("2d", { willReadFrequently: true });
        context.drawImage(bitmap, 0, 0);
        decoded[kind] = {
          width: bitmap.width,
          height: bitmap.height,
          data: Array.from(context.getImageData(0, 0, bitmap.width, bitmap.height).data),
        };
        bitmap.close();
      }
      return decoded;
    }, atlasPngs);
    assert.deepEqual(atlas.png, atlas.lossless, "lossless WebP atlas matches PNG pixels");
    assert.deepEqual(atlas.lossy.data.map((value, index) => index % 4 === 3 ? value : null),
      atlas.png.data.map((value, index) => index % 4 === 3 ? value : null),
      "lossy atlas alpha matches PNG");
    for (let index = 0; index < atlas.png.data.length; index += 4) {
      if (atlas.png.data[index + 3] === 0) continue;
      for (let channel = 0; channel < 3; channel += 1) {
        assert(
          Math.abs(atlas.lossy.data[index + channel] - atlas.png.data[index + channel]) <= 72,
          `lossy atlas colour at ${index + channel}`,
        );
      }
    }
    assert.equal(atlas.png.data[3], 0, "atlas transparent gutter stays clear");

    // ---------------------------------------------------------------------
    // Mounted editor UI: bind mixed formats, inspect WebP atlas alpha,
    // convert WebP art to a mesh, save, reopen, replace under one path.
    const button = (name) => page.getByRole("button", { name, exact: true });
    const panel = page.locator('section[aria-label="Image bindings"]');
    const panelText = async () => (await panel.innerText()).replaceAll("\n", " ");
    const settle = () =>
      page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
    async function open(path) {
      const chooser = page.waitForEvent("filechooser");
      await button("Open").click();
      await (await chooser).setFiles(path);
      await page.locator(".stage canvas").waitFor();
      await settle();
    }
    async function bind(id, path) {
      if ((await panel.locator("select").inputValue()) !== id)
        await panel.locator("select").selectOption(id);
      const chooser = page.waitForEvent("filechooser");
      await panel.getByRole("button").first().click();
      await (await chooser).setFiles(path);
      await settle();
      assert.equal(await panel.locator("select").inputValue(), id);
    }
    async function saveJson(label) {
      const pending = page.waitForEvent("download");
      await button("Save JSON").click();
      const file = join(captures, `${label}.json`);
      await (await pending).saveAs(file);
      return JSON.parse(await readFile(file, "utf8"));
    }
    async function exportPackage(label) {
      const pending = page.waitForEvent("download");
      await button("Project").click();
      await page.getByRole("menuitem", { name: "Export Package ZIP" }).click();
      const file = join(captures, `${label}.zip`);
      await (await pending).saveAs(file);
      return { file, archive: unzipSync(new Uint8Array(await readFile(file))) };
    }

    await open(join(captures, "fixture.json"));
    await button("Setup").click();
    await panel.waitFor();
    assert.match(await panelText(), /0 \/ 2 bound/);
    await bind("body", join(captures, "body.png"));
    await bind("mark", join(captures, "mark.webp"));
    assert.match(await panelText(), /2 \/ 2 bound/);
    assert.match(await panelText(), /mark\.webp/);

    // Atlas viewer reads the real WebP page and its straight-alpha texels.
    await button("Project").click();
    await page
      .getByRole("menuitem", { name: "Inspect texture atlas…", exact: true })
      .click();
    const atlasDialog = page.getByRole("dialog", { name: "Texture atlas viewer" });
    await atlasDialog.waitFor();
    const pages = atlasDialog.getByRole("combobox", { name: "Atlas page" });
    await pages.selectOption("mark");
    await atlasDialog.getByRole("button", { name: "Alpha only", exact: true }).click();
    await page.waitForFunction(() => {
      const stage = document.querySelector(".atlasViewerStage canvas");
      return stage?.dataset.pixels === "yes" && stage?.dataset.alpha === "on";
    });
    await atlasDialog.getByRole("button", { name: "Close atlas viewer", exact: true }).click();

    // Mesh creation traces the alpha of the WebP attachment through the UI.
    await button("Mesh weights").click();
    const weights = page.locator('section[aria-label="Mesh weights"]');
    await weights.waitFor();
    const partSelect = weights.getByRole("combobox", { name: "Mesh weight part" });
    const markValue = await partSelect.evaluate((select) =>
      [...select.options].find((option) => option.textContent.includes("mark"))?.value,
    );
    assert(markValue, "mark part is listed for mesh conversion");
    await partSelect.selectOption(markValue);
    await weights.getByRole("button", { name: "Make rigid contour mesh", exact: true }).click();
    await weights.getByRole("status").filter({ hasText: /Rigid contour mesh/ }).waitFor();

    const saved = await saveJson("mixed-mesh");
    assert.equal(saved.textures.body, "parts/body.png");
    assert.equal(saved.textures.mark, "textures/mark.webp");
    const markAttachment = saved.skins[0].slots.find((slot) => slot.slot === "mark").attachments[0];
    assert.equal(markAttachment.kind.kind, "mesh");
    assert.equal(markAttachment.kind.asset, "mark");
    assert(markAttachment.kind.vertices.length > 0);
    assert(markAttachment.kind.triangles.length > 0);

    const mixedPackage = await exportPackage("mixed-mesh");
    assert.deepEqual([...mixedPackage.archive["parts/body.png"]], [...pngBytes]);
    assert.deepEqual([...mixedPackage.archive["textures/mark.webp"]], [...losslessBytes]);

    // The package reopens with both bindings and the same mixed paths.
    await open(mixedPackage.file);
    await button("Setup").click();
    await panel.waitFor();
    assert.match(await panelText(), /2 \/ 2 bound/);
    await panel.locator("select").selectOption("body");
    assert.match(await panelText(), /body\.png/);
    await panel.locator("select").selectOption("mark");
    assert.match(await panelText(), /mark\.webp/);
    assert.match(await panelText(), /Bound/);

    // Replacing the WebP with lossy alpha keeps its `.webp` path and mesh.
    await bind("mark", join(captures, "mark-lossy.webp"));
    await settle();
    const sameFormat = await saveJson("same-format");
    assert.equal(sameFormat.textures.mark, "textures/mark.webp");
    const samePackage = await exportPackage("same-format");
    assert.deepEqual(
      [...samePackage.archive["textures/mark.webp"]],
      [...Buffer.from(lossyB64, "base64")],
    );
    // Replacing PNG art with lossy WebP alpha warns and allocates a `.webp` path.
    await bind("body", join(captures, "body-lossy.webp"));
    const staleDialog = page.waitForEvent("dialog");
    const pendingDownload = page.waitForEvent("download");
    await button("Save JSON").click();
    const warning = await staleDialog;
    assert.match(warning.message(), /body holds WEBP bytes/);
    await warning.accept();
    const loosePath = join(captures, "lossy-loose.json");
    await (await pendingDownload).saveAs(loosePath);
    const loose = JSON.parse(await readFile(loosePath, "utf8"));
    assert.equal(loose.textures.body, "parts/body.png");
    assert.equal(loose.textures.mark, "textures/mark.webp");

    const lossyPackage = await exportPackage("lossy-mixed");
    assert.deepEqual(
      [...lossyPackage.archive["textures/body.webp"]],
      [...Buffer.from(lossyB64, "base64")],
    );
    assert.deepEqual([...lossyPackage.archive["textures/mark.webp"]], [...Buffer.from(lossyB64, "base64")]);
    assert.equal(Object.keys(lossyPackage.archive).some((name) => name === "parts/body.png"), false);
    await open(lossyPackage.file);
    await button("Setup").click();
    await panel.waitFor();
    assert.match(await panelText(), /2 \/ 2 bound/);
    await panel.locator("select").selectOption("body");
    assert.match(await panelText(), /body-lossy\.webp/);
    await panel.locator("select").selectOption("mark");
    assert.match(await panelText(), /mark-lossy\.webp/);
    assert.deepEqual(errors, []);
    await page.screenshot({ path: join(captures, "webp-mixed-editor.png") });
  } finally {
    await browser?.close();
    await server.close();
  }
});
