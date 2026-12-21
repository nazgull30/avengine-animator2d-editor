// Focused regression for the Review Player's embedded WebP decode parity.
//
// The editor decodes textures with createImageBitmap(..., { premultiplyAlpha:
// "none" }), which stores fully transparent texels as clear black. The live
// player decodes WebP through the Rust JSON adapter, whose straight-alpha
// output keeps RGB where alpha is zero. wasm-mode.js must normalize only those
// transparent texels so linear filtering matches the editor, while leaving
// semi-transparent pixels and the embedded source texture bytes untouched.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { transformWasmGlue } from "../builder/wasm-inline.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");

function readBytes(relative) {
  return readFile(join(ROOT, relative));
}

function readText(relative) {
  return readFile(join(ROOT, relative), "utf8");
}

test("live WebP decode clears RGB only where alpha is zero and preserves source bytes", async () => {
  const playerSource = await readText("animator/review/assets/player/wasm-mode.js");
  const adapterGlue = await readText("animator/crates/wasm/pkg/avengine_animator_wasm.js");
  const adapterWasm = await readBytes("animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm");
  const fixturePath = "animator/crates/image/tests/fixtures/lossy_alpha.webp";
  const webpFixture = await readBytes(fixturePath);
  const webpSourceBytes = new Uint8Array(webpFixture);
  const webpSourceSnapshot = Array.from(webpSourceBytes);
  const ronText = await readText("examples/fabric/animator.ron");

  const sandbox = {
    ArrayBuffer,
    DataView,
    TextDecoder,
    TextEncoder,
    Uint8Array,
    Uint16Array,
    Uint32Array,
    Int8Array,
    Int16Array,
    Int32Array,
    Float32Array,
    Float64Array,
    WebAssembly,
    console,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(
    transformWasmGlue(adapterGlue, { key: "json-adapter", alias: "adapter" }),
    sandbox,
    { filename: "adapter-glue.js" },
  );
  const factories = sandbox.ReviewPlayerRuntime.factories;
  const adapterModule = await factories.adapter(new Uint8Array(adapterWasm));
  const rawDecoded = adapterModule.decode_webp(webpSourceBytes);
  const rawRgba =
    rawDecoded.rgba instanceof Uint8Array
      ? rawDecoded.rgba
      : new Uint8Array(rawDecoded.rgba);

  const uploads = [];
  const rendererModule = {
    BrowserRenderer: {
      async create_webgl2_for_canvas(canvas, width, height) {
        return {
          adapter_name: "focused-fake-webgl2",
          adapter_backend: "webgl2",
          max_texture_dimension: 4096,
          missing_texture_batches: 0,
          load_ron() {},
          upload_texture(asset, texWidth, texHeight, data) {
            uploads.push({
              asset,
              width: texWidth,
              height: texHeight,
              data: new Uint8Array(data),
            });
          },
          set_plan() {},
          set_presentation() {},
          clear_frames() {},
          resize() {},
          free() {},
        };
      },
    },
  };
  factories.renderer = async () => rendererModule;
  vm.runInNewContext(playerSource, sandbox, { filename: "wasm-mode.js" });

  const canvas = {
    width: 640,
    height: 480,
    clientWidth: 640,
    parentNode: null,
    getContext() {
      return {};
    },
  };
  const deck = {
    format: "avengine.animator.review",
    version: 1,
    wire: 1,
    mode: "interactive",
    capture: { width: 640, height: 480 },
    runtime: {
      packages: [
        { id: "json-adapter", role: "json-adapter", payload: "adapter-wasm" },
        { id: "webgl2", role: "render-webgl2", payload: "renderer-wasm" },
      ],
    },
  };
  const project = {
    id: "p0",
    name: "WebP alpha",
    document: { payload: "doc-ron", format: "ron" },
    textures: [{ asset: "swap", mime: "image/webp", payload: "texture-webp" }],
    clips: [{ id: "tour", camera: { scale: 1, originPx: [320, 240] } }],
  };
  const payload = (id) => {
    if (id === "doc-ron") return new TextEncoder().encode(ronText);
    if (id === "adapter-wasm") return new Uint8Array(adapterWasm);
    if (id === "renderer-wasm") return new Uint8Array([0]);
    if (id === "texture-webp") return webpSourceBytes;
    return undefined;
  };

  const mode = await sandbox.ReviewPlayer.openMode({
    deck,
    canvas,
    project,
    clip: project.clips[0],
    payload,
  });
  try {
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].asset, "swap");
    assert.equal(uploads[0].width, rawDecoded.width);
    assert.equal(uploads[0].height, rawDecoded.height);

    const uploaded = uploads[0].data;
    assert.equal(uploaded.length, rawRgba.length);
    let transparentPixels = 0;
    for (let offset = 0; offset < rawRgba.length; offset += 4) {
      const alpha = rawRgba[offset + 3];
      if (alpha === 0) {
        transparentPixels += 1;
        assert.equal(uploaded[offset + 3], 0);
        assert.equal(uploaded[offset], 0);
        assert.equal(uploaded[offset + 1], 0);
        assert.equal(uploaded[offset + 2], 0);
      } else {
        assert.deepEqual(
          Array.from(uploaded.subarray(offset, offset + 4)),
          Array.from(rawRgba.subarray(offset, offset + 4)),
          `semi-transparent or opaque texel at byte ${offset} must stay unchanged`,
        );
      }
    }
    assert.ok(transparentPixels > 0, "fixture must contain transparent WebP texels");
    assert.ok(
      rawRgba.some((value, index) => index % 4 !== 3 && rawRgba[index - (index % 4) + 3] === 0 && value !== 0),
      "fixture must contain non-zero RGB under alpha 0 before normalization",
    );
    assert.deepEqual(Array.from(webpSourceBytes), webpSourceSnapshot);
  } finally {
    mode.dispose();
  }
});
