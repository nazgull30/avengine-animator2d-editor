// Node checks for the inline wasm-bindgen glue transform (live player stage).
//
// These tests exercise the real committed JSON adapter glue/wasm in Node to
// prove the transform instantiates explicit bytes without fetch/module syntax,
// and they cover the registration helpers and hostile glue shapes.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import {
  DEFAULT_BASE_URL,
  RUNTIME_GLOBAL,
  buildRuntimeScript,
  inlineWasmPackage,
  isWasmBindgenGlue,
  transformWasmGlue,
} from "../builder/wasm-inline.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");

async function readGlue(path) {
  return readFile(join(ROOT, path), "utf8");
}

function findRendererPackage() {
  const override = process.env.AVENGINE_ANIMATOR_REVIEW_RENDER_PKG;
  const candidates = [override, "runs/offline-wasm-proof/pkg-webgl", "animator/crates/wasm-render/pkg-webgl", "runs/wasm-render-webgl", "animator/crates/wasm-render/pkg"].filter(Boolean);
  for (const candidate of candidates) {
    const dir = resolve(ROOT, candidate);
    if (
      existsSync(join(dir, "avengine_animator_wasm_render.js")) &&
      existsSync(join(dir, "avengine_animator_wasm_render_bg.wasm"))
    ) {
      return dir;
    }
  }
  return null;
}

function runClassic(source, extra = {}) {
  const sandbox = {
    WebAssembly,
    TextDecoder,
    TextEncoder,
    console,
    ...extra,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: "review-runtime-glue.js" });
  return sandbox;
}

test("transformWasmGlue converts the real JSON adapter glue and runs it offline", async () => {
  const glue = await readGlue("animator/crates/wasm/pkg/avengine_animator_wasm.js");
  const wasm = await readFile(join(ROOT, "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm"));
  const ron = await readFile(join(ROOT, "examples/fabric/animator.ron"), "utf8");

  assert.equal(isWasmBindgenGlue(glue), true);
  const transformed = transformWasmGlue(glue, { key: "json-adapter", alias: "adapter" });
  assert.doesNotMatch(transformed, /^export\s/m);
  assert.doesNotMatch(transformed, /^import\s/m);
  assert.doesNotMatch(transformed, /import\.meta/);
  assert.doesNotMatch(transformed, /<\/script/i);
  assert.equal(transformed.includes("import.meta"), false);
  assert.equal(transformed.includes("fetch("), true, "only the unused default initializer keeps fetch");
  assert.match(transformed, /WebAssembly\.compile/);

  const sandbox = runClassic(transformed);
  const factories = sandbox[RUNTIME_GLOBAL].factories;
  assert.equal(typeof factories["json-adapter"], "function");
  assert.equal(factories["json-adapter"], factories.adapter);

  const adapter = await factories["json-adapter"](new Uint8Array(wasm));
  assert.deepEqual(Object.keys(adapter).sort(), ["Animator", "decode_webp", "initSync"]);
  const animator = new adapter.Animator();
  const load = JSON.parse(animator.load_ron(ron));
  assert.equal(load.ok, true);
  const snapshot = JSON.parse(animator.snapshot_json());
  assert.equal(snapshot.document.default_skin, "fabric");
  const exported = JSON.parse(animator.export_ron());
  assert.equal(exported.ok, true);
  assert.match(exported.document, /default_skin: "fabric"/);
  animator.free();
});

const rendererPackage = findRendererPackage();

test(
  "transformWasmGlue converts the real WebGL2 renderer glue",
  { skip: rendererPackage ? false : "no built wasm-render WebGL2 package (set AVENGINE_ANIMATOR_REVIEW_RENDER_PKG)" },
  async () => {
  const glue = await readFile(join(rendererPackage, "avengine_animator_wasm_render.js"), "utf8");
  assert.equal(isWasmBindgenGlue(glue), true);
  const transformed = transformWasmGlue(glue, { key: "render-webgl2", alias: "renderer" });
  assert.doesNotMatch(transformed, /^export\s/m);
  assert.doesNotMatch(transformed, /import\.meta/);
  assert.doesNotMatch(transformed, /<\/script/i);
  const sandbox = runClassic(transformed);
  const factories = sandbox[RUNTIME_GLOBAL].factories;
  assert.equal(typeof factories["render-webgl2"], "function");
  assert.equal(factories["render-webgl2"], factories.renderer);
  // The factory rejects non-buffer input before compile or touching the DOM.
  await assert.rejects(() => factories.renderer("not bytes"), {
    name: "TypeError",
    message: /wasm bytes must be/,
  });
  assert.match(transformed, /BrowserRenderer/);
});

test("buildRuntimeScript registers object and array entries with role aliases", () => {
  const synthetic = (name) => `
function initSync(module) { return module; }
export class ${name} {
  probe() { return "ok"; }
}
export { initSync, __wbg_init as default };
async function __wbg_init() {}
`;
  const objectSource = buildRuntimeScript({
    adapter: { key: "json-adapter", glueSource: synthetic("Adapter") },
    renderer: { key: "render-webgl2", glueSource: synthetic("Renderer") },
  });
  assert.equal(objectSource.includes("<script"), false);
  assert.doesNotMatch(objectSource, /<\/script/i);
  const sandbox = runClassic(objectSource, {
    WebAssembly: {
      compile: async () => ({}),
    },
  });
  const factories = sandbox[RUNTIME_GLOBAL].factories;
  assert.deepEqual(Object.keys(factories).sort(), [
    "adapter",
    "json-adapter",
    "render-webgl2",
    "renderer",
  ]);

  const arraySource = buildRuntimeScript([
    { key: "json-adapter", role: "adapter", glueSource: synthetic("Adapter") },
    { key: "render-webgl2", role: "renderer", glueSource: synthetic("Renderer") },
  ]);
  const arraySandbox = runClassic(arraySource, {
    WebAssembly: { compile: async () => ({}) },
  });
  const arrayFactories = arraySandbox[RUNTIME_GLOBAL].factories;
  assert.equal(arrayFactories.adapter, arrayFactories["json-adapter"]);
  assert.equal(arrayFactories.renderer, arrayFactories["render-webgl2"]);

  assert.throws(() => buildRuntimeScript([]), /no packages/);
  assert.throws(
    () =>
      buildRuntimeScript([
        { key: "same", glueSource: synthetic("A") },
        { key: "same", glueSource: synthetic("B") },
      ]),
    /duplicate runtime glue key/,
  );
});

test("transform escapes closing script tags and replaces import.meta", async () => {
  const glue = `
function initSync(module) { return module; }
export function tag() { return "</script><script>alert(1)</script>"; }
export function meta() { return import.meta.url; }
export { initSync, __wbg_init as default };
async function __wbg_init() {}
`;
  const source = transformWasmGlue(glue, { key: "adapter" });
  assert.doesNotMatch(source, /<\/script/i);
  assert.match(source, /<\\\/script>/);
  assert.DEFAULT_BASE_URL;
  const sandbox = runClassic(source, {
    WebAssembly: { compile: async () => ({}) },
  });
  const exports = await sandbox[RUNTIME_GLOBAL].factories.adapter(new Uint8Array([0]));
  assert.equal(exports.tag(), "</script><script>alert(1)</script>");
  assert.equal(exports.meta(), DEFAULT_BASE_URL);
  assert.equal(exports.default, undefined);
});

test("unsupported glue shapes are rejected instead of emitting module syntax", () => {
  assert.equal(isWasmBindgenGlue("function initSync() {}"), false);
  assert.throws(() => transformWasmGlue("", { key: "x" }), /non-empty string/);
  assert.throws(() => transformWasmGlue("export class X {}"), /does not look like/);
  assert.throws(
    () =>
      transformWasmGlue(
        `function initSync() {}\nexport class X {}\nexport default 1;\n`,
        { key: "x" },
      ),
    /unsupported module syntax/,
  );
  assert.throws(
    () => transformWasmGlue(`function initSync() {}\nconst x = 1;\n`, { key: "x" }),
    /does not look like|exports no symbols/,
  );
  assert.throws(() => transformWasmGlue(`function initSync() {}\nexport class X {}`, { key: "" }), /key must be/);
});

test("inlineWasmPackage returns classic script plus exact glue/wasm bytes", async () => {
  const glue = `function initSync(module) { return module; }\nexport class Widget {}\nexport { initSync, __wbg_init as default };\nasync function __wbg_init() {}\n`;
  const wasm = new Uint8Array([0, 97, 115, 109]);
  const result = inlineWasmPackage({ key: "render-webgl2", alias: "renderer", glueSource: glue, wasmBytes: wasm });
  assert.equal(result.wasmBytes, wasm);
  assert.deepEqual(result.glueBytes, new TextEncoder().encode(glue));
  assert.match(result.script, /ReviewPlayerRuntime/);
  assert.equal(result.script.includes("<script"), false);
  const sandbox = runClassic(result.script, { WebAssembly: { compile: async () => ({}) } });
  assert.equal(typeof sandbox[RUNTIME_GLOBAL].factories["render-webgl2"], "function");
  assert.throws(() => inlineWasmPackage({ key: "x", glueSource: glue, wasmBytes: [1, 2] }), /Uint8Array/);
  assert.throws(() => inlineWasmPackage({ glueSource: glue, wasmBytes: wasm }), /key is required/);
});
