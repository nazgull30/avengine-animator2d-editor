// Persisted panel layout, as data.
//
//   node --test tests/layout-store.mjs
//
// The TypeScript module is transpiled to a temporary ESM copy outside the
// checkout and asserted directly. No browser, no captures, no WASM session.

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const outDir = await mkdtemp(join(tmpdir(), "layout-store-"));
process.once("exit", () => rmSync(outDir, { recursive: true, force: true }));
await mkdir(outDir, { recursive: true });
const source = await readFile(join(root, "src/layout/store.ts"), "utf8");
const output = ts.transpileModule(source, {
  fileName: "store.ts",
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  },
}).outputText;
await writeFile(join(outDir, "store.mjs"), output, "utf8");
const store = await import(pathToFileURL(join(outDir, "store.mjs")).href);

const viewport = { width: 1280, height: 720 };

function memory(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
  };
}

test("the defaults fit a desktop window", () => {
  assert.deepEqual(store.defaultLayout(viewport), {
    left: 249,
    right: 267,
    bottom: 216,
    hidden: [],
  });
});

test("unusable payloads fall back to the defaults", () => {
  for (const text of ["", null, "{not json", "[]", "3", '"layout"']) {
    assert.deepEqual(store.decodeLayout(text, viewport), store.defaultLayout(viewport));
  }
});

test("invalid sizes and unknown panels are recovered, never thrown", () => {
  const layout = store.decodeLayout(
    JSON.stringify({
      version: 1,
      left: 9999,
      right: -5,
      bottom: "tall",
      hidden: ["timeline", "bogus", "timeline", "hierarchy", 7, null],
    }),
    viewport,
  );
  assert.deepEqual(layout, {
    left: 360,
    right: 230,
    bottom: 216,
    hidden: ["hierarchy", "timeline"],
  });
});

test("a layout saved on a large window is clamped to a smaller one", () => {
  const wide = { left: 360, right: 370, bottom: 300, hidden: [] };
  assert.deepEqual(store.clampLayout(wide, { width: 960, height: 400 }), {
    left: 360,
    right: 276,
    bottom: 154,
    hidden: [],
  });
  const narrow = store.clampLayout(wide, { width: 760, height: 720 });
  assert.deepEqual(narrow, { left: 206, right: 230, bottom: 300, hidden: [] });
  assert.ok(narrow.left + narrow.right <= 760 - 324);
});

test("partial and older payloads keep their usable fields", () => {
  const partial = store.decodeLayout(JSON.stringify({ left: 300 }), viewport);
  assert.deepEqual(partial, {
    left: 300,
    right: 267,
    bottom: 216,
    hidden: [],
  });
  const older = store.decodeLayout(
    JSON.stringify({ version: 0, left: 300, bottom: 200 }),
    viewport,
  );
  assert.deepEqual(older, {
    left: 300,
    right: 267,
    bottom: 200,
    hidden: [],
  });
});

test("encoded layouts round-trip and carry a version", () => {
  const layout = { left: 300, right: 300, bottom: 240, hidden: ["inspector"] };
  const text = store.encodeLayout(layout);
  assert.match(text, /"version":1/);
  assert.deepEqual(store.decodeLayout(text, viewport), layout);
});

test("load and save use one browser-wide key and survive blocked storage", () => {
  const storage = memory();
  assert.deepEqual(store.loadLayout(storage, viewport), store.defaultLayout(viewport));
  const layout = { left: 320, right: 250, bottom: 200, hidden: ["timeline"] };
  store.saveLayout(storage, layout);
  assert.ok(storage.data.has(store.LAYOUT_STORAGE_KEY));
  assert.deepEqual(store.loadLayout(storage, viewport), layout);
  assert.deepEqual(store.loadLayout(null, viewport), store.defaultLayout(viewport));

  const blocked = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };
  assert.deepEqual(store.loadLayout(blocked, viewport), store.defaultLayout(viewport));
  store.saveLayout(blocked, layout);
});
