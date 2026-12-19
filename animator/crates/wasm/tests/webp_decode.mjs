// Node check for the static WebP decode export in the committed WASM package.
//
//   node animator/crates/wasm/tests/webp_decode.mjs [package-dir]
//
// Without an argument it loads animator/crates/wasm/pkg. The expected 64-bit
// FNV-1a digests and dimensions match the host Rust tests in
// animator/crates/image/tests/webp.rs, so the same fixtures prove byte-for-byte
// parity between the native decoder and the built WebAssembly module.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../../..");
const fixtureDir = join(repoRoot, "animator/crates/image/tests/fixtures");
const packageDir = process.argv[2] ? resolve(process.argv[2]) : join(here, "../pkg");
const glue = join(packageDir, "avengine_animator_wasm.js");
const wasmBytes = await readFile(join(packageDir, "avengine_animator_wasm_bg.wasm"));
const wasm = await import(pathToFileURL(glue).href);
wasm.initSync({ module: wasmBytes });

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const FNV_MASK = 0xffffffffffffffffn;

function fnv1a(bytes) {
  let hash = FNV_OFFSET;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & FNV_MASK;
  }
  return hash;
}

async function fixture(name) {
  return new Uint8Array(await readFile(join(fixtureDir, name)));
}

function expectDecodeError(bytes, code) {
  assert.throws(
    () => wasm.decode_webp(bytes),
    (error) => {
      assert.ok(error instanceof Error, `expected Error, got ${error}`);
      assert.equal(error.code, code);
      return true;
    },
  );
}

function riffWith(body) {
  const bytes = new Uint8Array(12 + body.length);
  bytes.set(Buffer.from("RIFF"), 0);
  new DataView(bytes.buffer).setUint32(4, 4 + body.length, true);
  bytes.set(Buffer.from("WEBP"), 8);
  bytes.set(body, 12);
  return bytes;
}

test("built WASM decodes the fixtures with straight RGBA8 parity", async () => {
  const expected = [
    ["lossless_alpha.webp", 4, 3, 0x3077198cde2112c8n],
    ["lossless_opaque.webp", 3, 2, 0x65c8723863913f83n],
    ["lossy_opaque.webp", 8, 8, 0xdf9f9b2ba03fbc0en],
    ["lossy_alpha.webp", 8, 8, 0xe158fbb3c3a5744en],
  ];
  for (const [name, width, height, digest] of expected) {
    const decoded = wasm.decode_webp(await fixture(name));
    assert.deepEqual(Object.keys(decoded).sort(), ["height", "rgba", "width"]);
    assert.equal(decoded.width, width);
    assert.equal(decoded.height, height);
    assert.ok(decoded.rgba instanceof Uint8Array);
    assert.equal(decoded.rgba.length, width * height * 4);
    assert.equal(fnv1a(decoded.rgba), digest, `${name} RGBA parity`);
  }
});

test("straight alpha survives the WASM boundary for lossless and lossy input", async () => {
  const lossless = wasm.decode_webp(await fixture("lossless_alpha.webp"));
  assert.deepEqual(
    Array.from(lossless.rgba.subarray(16, 24)),
    [10, 20, 30, 40, 200, 100, 50, 200],
  );
  const lossy = wasm.decode_webp(await fixture("lossy_alpha.webp"));
  const transparentBlue = lossy.rgba.subarray((6 * 8 + 1) * 4, (6 * 8 + 2) * 4);
  assert.equal(transparentBlue[3], 0);
  assert.ok(transparentBlue[2] > 180);
  assert.ok(transparentBlue[0] < 80);
  const semiGreen = lossy.rgba.subarray((1 * 8 + 6) * 4, (1 * 8 + 7) * 4);
  assert.equal(semiGreen[3], 128);
  assert.ok(semiGreen[1] > 150);
});

test("WASM rejects animated, oversized, truncated and malformed input with stable codes", async () => {
  expectDecodeError(await fixture("animated.webp"), "animated");
  expectDecodeError(await fixture("oversized_header.webp"), "dimensions_too_large");
  expectDecodeError(await fixture("oversized_pixels.webp"), "dimensions_too_large");
  expectDecodeError(await fixture("truncated_lossy.webp"), "truncated");
  expectDecodeError(new Uint8Array(), "empty");
  expectDecodeError(new Uint8Array([0, 1, 2, 3]), "malformed");
  expectDecodeError(new Uint8Array(32 * 1024 * 1024 + 1), "input_too_large");

  const unsupported = new Uint8Array(10);
  unsupported.set(Buffer.from([0x01, 0, 0]), 0); // non-keyframe VP8 tag
  unsupported.set(Buffer.from([0x9d, 0x01, 0x2a]), 3);
  unsupported.set([1, 0, 1, 0], 6);
  const body = new Uint8Array(18);
  body.set(Buffer.from("VP8 "), 0);
  new DataView(body.buffer).setUint32(4, 10, true);
  body.set(unsupported, 8);
  expectDecodeError(riffWith(body), "unsupported");
});
