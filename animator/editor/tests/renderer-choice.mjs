// Renderer preference: storage migration, query alias, localized fallback copy
// and the reproducible lazy WebGPU package the production build ships.
//
//   node --test tests/renderer-choice.mjs
//
// The TypeScript modules are transpiled to temporary ESM copies outside the
// checkout and asserted directly. No browser, no GPU and no built package are
// required: the package cases use a temporary directory, and the real package
// is compared only when it has been built.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scratch = await mkdtemp(join(tmpdir(), "renderer-choice-"));
process.once("exit", () => rm(scratch, { recursive: true, force: true }));

async function load(relativePath, fileName) {
  const source = await readFile(join(editor, relativePath), "utf8");
  const output = ts
    .transpileModule(source, {
      fileName,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
      },
    })
    .outputText
    // Node ESM needs the extension the bundler fills in, and the scratch copies
    // sit beside each other, so a relative import becomes a `.mjs` sibling.
    .replace(/(from\s+"\.\/[^"]+?)"/g, (whole, specifier) =>
      specifier.endsWith(".mjs") ? whole : `${specifier}.mjs"`,
    );
  const file = join(scratch, fileName.replace(/\.tsx?$/, ".mjs"));
  await writeFile(file, output);
  return import(pathToFileURL(file).href);
}

const choice = await load("src/renderer/choice.ts", "choice.ts");
// The WebGPU plugin imports the shared collector; load it into the same scratch
// directory first so the rewritten `.mjs` specifier resolves.
await load("vite.gpuPackage.ts", "vite.gpuPackage.ts");
const webgpu = await load("vite.webgpu.ts", "vite.webgpu.ts");

function memoryStorage(initial = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, value),
  };
}

test("the remembered choice defaults to the Rust renderer", () => {
  assert.equal(choice.readRendererChoice(memoryStorage()), "webgpu");
  assert.equal(choice.readRendererChoice(undefined), "webgpu");
  assert.equal(
    choice.readRendererChoice(
      memoryStorage({ [choice.RENDERER_STORAGE_KEY]: "webgpu" }),
    ),
    "webgpu",
  );
});

test("a preference written by a build that offered PixiJS migrates to Rust", () => {
  const legacy = memoryStorage({ [choice.RENDERER_STORAGE_KEY]: "pixi" });
  assert.equal(choice.readRendererChoice(legacy), "webgpu");
  assert.equal(
    legacy.items.get(choice.RENDERER_STORAGE_KEY),
    "webgpu",
    "the stale value is rewritten so a later rollback cannot restore it",
  );
  // An unknown value is not a preference either: it is rewritten like the rest.
  const unknown = memoryStorage({ [choice.RENDERER_STORAGE_KEY]: "vulkan" });
  assert.equal(choice.readRendererChoice(unknown), "webgpu");
  assert.equal(unknown.items.get(choice.RENDERER_STORAGE_KEY), "webgpu");
  // A stored Rust value is left exactly as it is.
  const current = memoryStorage({ [choice.RENDERER_STORAGE_KEY]: "webgpu" });
  assert.equal(choice.readRendererChoice(current), "webgpu");
  assert.equal(current.items.get(choice.RENDERER_STORAGE_KEY), "webgpu");
  const blocked = {
    getItem() {
      throw Error("storage blocked");
    },
    setItem() {
      throw Error("storage blocked");
    },
  };
  assert.equal(choice.readRendererChoice(blocked), "webgpu");
  // Writing to blocked storage keeps the session working.
  choice.writeRendererChoice(blocked);
});

test("the preference round-trips through storage", () => {
  const storage = memoryStorage();
  choice.writeRendererChoice(storage);
  assert.equal(storage.items.get(choice.RENDERER_STORAGE_KEY), "webgpu");
  assert.equal(choice.readRendererChoice(storage), "webgpu");
});

test("an explicit query names Rust and a legacy PixiJS link resolves to it", () => {
  assert.equal(choice.queryRendererChoice("?renderer=webgpu"), "webgpu");
  assert.equal(choice.queryRendererChoice("?renderer=pixi"), "webgpu");
  assert.equal(choice.queryRendererChoice("?renderer=metal"), undefined);
  assert.equal(choice.queryRendererChoice(""), undefined);
});

test("every failure carries localized, distinct copy", () => {
  const failures = Object.keys(choice.RENDERER_FAILURES);
  assert.deepEqual(
    failures.sort(),
    [
      "adapter",
      "device-lost",
      "exception",
      "package",
      "surface-lost",
      "timeout",
      "unsupported",
    ],
  );
  const english = new Set();
  for (const failure of failures) {
    const en = choice.failureText(failure, "en");
    const ru = choice.failureText(failure, "ru");
    assert.ok(en.length > 20, `${failure} has an English sentence`);
    assert.ok(ru.length > 20, `${failure} has a Russian sentence`);
    assert.match(ru, /[А-Яа-я]/, `${failure} Russian copy is Russian`);
    assert.ok(!english.has(en), `${failure} English copy is unique`);
    english.add(en);
  }
});

test("a checkout without the package ships nothing", async () => {
  assert.equal(await webgpu.collectWebgpuPackage(join(scratch, "absent")), null);
});

test("an incomplete package is a build error, not a silent omission", async () => {
  const directory = join(scratch, "partial");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "avengine_animator_wasm_render.js"), "export {};\n");
  await assert.rejects(
    () => webgpu.collectWebgpuPackage(directory),
    /incomplete: avengine_animator_wasm_render_bg\.wasm is missing/,
  );
});

test("a collected package is stable, hashed and ES-module marked", async () => {
  const directory = join(scratch, "complete");
  await mkdir(directory, { recursive: true });
  const glue = "export default async function init() {}\n";
  const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
  await writeFile(join(directory, "avengine_animator_wasm_render.js"), glue);
  await writeFile(join(directory, "avengine_animator_wasm_render_bg.wasm"), wasm);
  const first = await webgpu.collectWebgpuPackage(directory);
  const second = await webgpu.collectWebgpuPackage(directory);
  assert.deepEqual(first.manifest, second.manifest, "the manifest is reproducible");
  assert.equal(first.manifest.format, webgpu.WEBGPU_MANIFEST_VERSION);
  assert.equal(first.manifest.entry, "avengine_animator_wasm_render.js");
  assert.equal(first.manifest.wasm, "avengine_animator_wasm_render_bg.wasm");
  assert.deepEqual(
    first.files.map((file) => file.name),
    [
      "avengine_animator_wasm_render.js",
      "avengine_animator_wasm_render_bg.wasm",
      "package.json",
    ],
  );
  const marker = first.files.find((file) => file.name === "package.json");
  assert.equal(new TextDecoder().decode(marker.source), '{\n  "type": "module"\n}\n');
  for (const file of first.files) {
    assert.equal(
      file.sha256,
      createHash("sha256").update(file.source).digest("hex"),
      `${file.name} sha256 matches its bytes`,
    );
    assert.equal(file.bytes, file.source.byteLength);
  }
});

test("the built package collects reproducibly", async (t) => {
  const directory = join(editor, "..", "crates", "wasm-render", "pkg");
  const first = await webgpu.collectWebgpuPackage(directory);
  if (!first) {
    t.diagnostic(
      "no built WebGPU package; run animator/crates/wasm-render/build.sh to check the shipped bytes",
    );
    return;
  }
  const second = await webgpu.collectWebgpuPackage(directory);
  assert.deepEqual(first.manifest, second.manifest);
  const wasm = first.files.find((file) => file.name.endsWith("_bg.wasm"));
  assert.ok(wasm.bytes > 1_000_000, "the wasm module is the real package");
  assert.match(wasm.sha256, /^[0-9a-f]{64}$/);
  t.diagnostic(
    `webgpu package: wasm ${wasm.bytes} B sha256 ${wasm.sha256.slice(0, 12)}…, ${first.files.length} files`,
  );
});
