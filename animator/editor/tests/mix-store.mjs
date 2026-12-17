// Persisted animation layer stack, as data.
//
//   node --test tests/mix-store.mjs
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

const outDir = await mkdtemp(join(tmpdir(), "mix-store-"));
process.once("exit", () => rmSync(outDir, { recursive: true, force: true }));
await mkdir(outDir, { recursive: true });
const source = await readFile(join(root, "src/mixer/store.ts"), "utf8");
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

const document = {
  clips: [{ id: "idle" }, { id: "wave" }],
  masks: [{ id: "upper" }],
};

function memory(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
  };
}

test("a stack written by the single-layer mixer opens as one layer", () => {
  assert.deepEqual(
    store.migrateMix({ second: "wave", mode: "additive", weight: 0.25, offset: 0.5, mask: "upper" }),
    {
      layers: [
        { clip: "wave", mode: "additive", weight: 0.25, offset: 0.5, mask: "upper", enabled: true },
      ],
    },
  );
});

test("unusable payloads fall back to the empty stack", () => {
  assert.deepEqual(store.migrateMix(null), store.emptyMix);
  assert.deepEqual(store.migrateMix("text"), store.emptyMix);
  assert.deepEqual(store.migrateMix([]), store.emptyMix);
  assert.deepEqual(store.migrateMix({ layers: {} }), store.emptyMix);
  assert.deepEqual(store.migrateMix({ second: "" }), store.emptyMix);
  assert.deepEqual(store.decodeMix("{not json", document), store.emptyMix);
  assert.equal(store.decodeMix(null, document), store.emptyMix);
});

test("invalid layer fields are clamped or replaced, never thrown", () => {
  const mix = store.migrateMix({
    version: 2,
    layers: [
      { clip: "idle", weight: 4, mode: "nonsense", offset: "late", mask: 7 },
      { clip: "" },
      { clip: "wave", weight: -1, enabled: "yes" },
    ],
  });
  assert.deepEqual(mix, {
    layers: [
      { clip: "idle", mode: "override", weight: 1, offset: 0, mask: "", enabled: true },
      { clip: "wave", mode: "override", weight: 0, offset: 0, mask: "", enabled: false },
    ],
  });
});

test("unknown clips are dropped and unknown masks cleared", () => {
  const mix = store.migrateMix({
    layers: [
      { clip: "ghost", weight: 1 },
      { clip: "wave", mask: "gone" },
    ],
  });
  assert.deepEqual(store.pruneMix(mix, document), {
    layers: [{ clip: "wave", mode: "override", weight: 1, offset: 0, mask: "", enabled: true }],
  });
  const clean = store.migrateMix({ layers: [{ clip: "wave" }] });
  assert.equal(store.pruneMix(clean, document), clean);
});

test("order is preserved exactly as authored", () => {
  const mix = store.migrateMix({
    layers: [{ clip: "wave" }, { clip: "idle" }, { clip: "wave", enabled: false }],
  });
  assert.deepEqual(mix.layers.map((layer) => [layer.clip, layer.enabled]), [
    ["wave", true],
    ["idle", true],
    ["wave", false],
  ]);
});

test("a project round-trips through storage and keeps its key", () => {
  const storage = memory();
  store.saveMix(storage, "orbit.json", store.migrateMix({ layers: [{ clip: "wave", weight: 0.3 }] }));
  assert.equal(store.mixStorageKey("orbit.json"), "avengine.animator.mix.orbit.json");
  assert.deepEqual(JSON.parse(storage.getItem("avengine.animator.mix.orbit.json")), {
    version: store.MIX_STORAGE_VERSION,
    layers: [{ clip: "wave", mode: "override", weight: 0.3, offset: 0, mask: "", enabled: true }],
  });
  assert.deepEqual(store.loadMix(storage, "orbit.json", document).layers, [
    { clip: "wave", mode: "override", weight: 0.3, offset: 0, mask: "", enabled: true },
  ]);
  // Another project never reads that stack.
  assert.deepEqual(store.loadMix(storage, "other.json", document), store.emptyMix);
});

test("storage failures degrade to an empty stack", () => {
  const throwing = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("quota");
    },
  };
  assert.deepEqual(store.loadMix(throwing, "orbit.json", document), store.emptyMix);
  store.saveMix(throwing, "orbit.json", store.emptyMix);
  assert.deepEqual(store.loadMix(null, "orbit.json", document), store.emptyMix);
  store.saveMix(null, "orbit.json", store.emptyMix);
});
