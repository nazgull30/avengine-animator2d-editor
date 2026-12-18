// Data-only Node acceptance for animated slot range mask keys
// (`src/maskKeys.ts` and the document's `set_mask_key` / `remove_mask_key`).
//
//   node --test tests/mask-keys.mjs
//
// Two layers of evidence, neither of them a browser:
//   1. Pure model tests. The TypeScript module is transpiled to plain ESM in a
//      temporary directory (its only imports are type-only) and driven with
//      hand-built masks, so the stepped activation, the linear offset
//      interpolation, the degenerate-outline fallback and the per-clip track
//      lookup are checked as data against the runtime's documented rule.
//   2. Real WASM store tests. The generated package in `animator/crates/wasm/pkg`
//      is initialised with `initSync`, the demo document loads, and the mask key
//      commands go through the same `apply_command_json` envelope the editor
//      session uses. These assert the actual revision, the stored document and
//      one undo step per edit, including a locked time range refusing the key.
//
// No captures, no images, no browser, no Cargo.

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tmpDir = process.env.TMPDIR ?? editorRoot;
const pkgDir = resolve(editorRoot, "../crates/wasm/pkg");

const source = await readFile(join(editorRoot, "src/maskKeys.ts"), "utf8");
const transpiled = ts.transpileModule(source, {
  fileName: "maskKeys.ts",
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    isolatedModules: true,
  },
}).outputText;
const modulePath = join(tmpDir, `mask-keys-model-${process.pid}.mjs`);
await writeFile(modulePath, transpiled);
const mk = await import(pathToFileURL(modulePath).href);

const triangle = [
  { x: -10, y: -10 },
  { x: 10, y: -10 },
  { x: 0, y: 10 },
];

function mask(extra = {}) {
  return {
    id: "range_1",
    name: "Range 1",
    bone: "root",
    range: { first: "a", last: "b" },
    invert: false,
    polygon: triangle,
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// Pure model
// ---------------------------------------------------------------------------

test("a mask without a track keeps its static outline and stays active", () => {
  assert.deepEqual(mk.maskState(mask(), "walk", 0.5), {
    active: true,
    polygon: triangle,
  });
  assert.equal(mk.maskKeyAt(mask(), "walk", 0), undefined);
  assert.deepEqual(mk.maskKeys(mask(), "walk"), []);
});

test("activation is stepped and offsets interpolate linearly", () => {
  const keyed = mask({
    clip_tracks: [
      {
        clip: "walk",
        keys: [
          {
            time_s: 0,
            active: true,
            offsets: [
              { x: 0, y: 0 },
              { x: 0, y: 0 },
              { x: 0, y: 0 },
            ],
          },
          {
            time_s: 1,
            active: false,
            offsets: [
              { x: 10, y: 0 },
              { x: 0, y: 20 },
              { x: -10, y: 0 },
            ],
          },
          { time_s: 2, active: true },
        ],
      },
    ],
  });
  // Before the first key, during the inactive interval and after the last.
  assert.deepEqual(mk.maskState(keyed, "walk", -1), {
    active: true,
    polygon: triangle,
  });
  const mid = mk.maskState(keyed, "walk", 0.5);
  assert.equal(mid.active, true);
  assert.deepEqual(mid.polygon, [
    { x: -5, y: -10 },
    { x: 10, y: 0 },
    { x: -5, y: 10 },
  ]);
  const off = mk.maskState(keyed, "walk", 1.5);
  assert.equal(off.active, false, "the last key at or before the time steps activation");
  assert.deepEqual(off.polygon, [
    { x: -5, y: -10 },
    { x: 10, y: 0 },
    { x: -5, y: 10 },
  ]);
  assert.equal(mk.maskState(keyed, "walk", 2).active, true);
});

test("an empty offset list means no movement", () => {
  const keyed = mask({
    clip_tracks: [
      { clip: "walk", keys: [{ time_s: 0, active: true }, { time_s: 1, active: true }] },
    ],
  });
  assert.deepEqual(mk.maskState(keyed, "walk", 0.5).polygon, triangle);
});

test("a degenerate keyed outline falls back to the static polygon", () => {
  const keyed = mask({
    clip_tracks: [
      {
        clip: "walk",
        keys: [
          {
            time_s: 0,
            active: true,
            // Every vertex lands on the same point, so the outline has no area.
            offsets: [{ x: 10, y: 10 }, { x: -10, y: 10 }, { x: 0, y: -10 }],
          },
        ],
      },
    ],
  });
  assert.deepEqual(mk.maskState(keyed, "walk", 0).polygon, triangle);
});

test("tracks stay independent per clip and across mask edits", () => {
  const keyed = mask({
    clip_tracks: [
      { clip: "walk", keys: [{ time_s: 0, active: false }] },
      { clip: "idle", keys: [{ time_s: 0, active: true }] },
    ],
  });
  assert.deepEqual(mk.maskClips(keyed), ["walk", "idle"]);
  assert.equal(mk.maskState(keyed, "walk", 0.4).active, false);
  assert.equal(mk.maskState(keyed, "idle", 0.4).active, true);
  assert.equal(mk.maskState(keyed, undefined, 0.4).active, true);
});

test("one vertex drag becomes an offset against the static polygon", () => {
  const moved = [
    triangle[0],
    { x: 14, y: -6 },
    triangle[2],
  ];
  assert.deepEqual(mk.maskOffsets(triangle, moved), [
    { x: 0, y: 0 },
    { x: 4, y: 4 },
    { x: 0, y: 0 },
  ]);
  assert.deepEqual(mk.maskOutline(triangle, mk.maskOffsets(triangle, moved)), moved);
});

// ---------------------------------------------------------------------------
// Real WASM store
// ---------------------------------------------------------------------------

let wasmPackage = null;

async function loadWasmPackage() {
  if (wasmPackage) return wasmPackage;
  const js = join(pkgDir, "avengine_animator_wasm.js");
  const wasm = join(pkgDir, "avengine_animator_wasm_bg.wasm");
  let bytes;
  try {
    bytes = await readFile(wasm);
  } catch {
    throw new Error(
      `Missing generated WASM package at ${pkgDir}. ` +
        "Build it first with animator/crates/wasm/build.sh; see animator/crates/wasm/README.md.",
    );
  }
  const module = await import(pathToFileURL(js).href);
  module.initSync({ module: bytes });
  wasmPackage = module;
  return module;
}

const orbitText = await readFile(join(editorRoot, "demo/orbit.json"), "utf8");
const orbit = JSON.parse(orbitText);
//  adds the second clip, so the ids are fixed here.
const clipIds = [orbit.clips[0].id, "idle"];
const slotA = orbit.slots[0].id;
const slotB = orbit.slots[orbit.slots.length - 1].id;
const maskId = "range_keys";

/** A document with one mask that spans the first and last slot. */
function seeded() {
  const document = JSON.parse(orbitText);
  document.schema_version = 9;
  // A second clip proves the per-clip independence of the key tracks.
  document.clips.push({ ...document.clips[0], id: 'idle', name: 'Idle' });
  document.slot_range_masks = [
    {
      id: maskId,
      name: "Range keys",
      bone: orbit.skeleton.nodes[0].id,
      polygon: triangle,
      range: { first: slotA, last: slotB },
      invert: false,
    },
  ];
  return JSON.stringify(document);
}

function envelope(text) {
  const parsed = JSON.parse(text);
  if (!parsed.ok) {
    throw new Error(`${parsed.error?.code}: ${parsed.error?.message}`);
  }
  return parsed;
}

async function store() {
  const pkg = await loadWasmPackage();
  const animator = new pkg.Animator();
  assert.equal(envelope(animator.load_json(seeded())).revision, 0);
  return {
    animator,
    document(revision) {
      return envelope(animator.snapshot_json(revision)).document;
    },
    apply(revision, command) {
      return envelope(
        animator.apply_command_json(
          JSON.stringify({ base_revision: revision, command }),
        ),
      ).revision;
    },
    refuse(revision, command) {
      return JSON.parse(
        animator.apply_command_json(
          JSON.stringify({ base_revision: revision, command }),
        ),
      );
    },
  };
}

const keyCommand = (clip, time_s, active, offsets = []) => ({
  type: "set_mask_key",
  mask: maskId,
  clip,
  time_s,
  active,
  offsets,
});

test("mask keys are stored per clip, replaced by time and pruned on removal", async () => {
  const api = await store();
  const first = keyCommand(clipIds[0], 0, true, [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ]);
  let revision = api.apply(0, first);
  revision = api.apply(revision, keyCommand(clipIds[0], 1, false, [
    { x: 5, y: 5 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ]));
  revision = api.apply(revision, keyCommand(clipIds[1], 0, false));
  let document = api.document(revision);
  const maskAfter = document.slot_range_masks[0];
  assert.equal(maskAfter.clip_tracks.length, 2);
  const walk = maskAfter.clip_tracks.find((track) => track.clip === clipIds[0]);
  assert.deepEqual(walk.keys.map((key) => [key.time_s, key.active]), [
    [0, true],
    [1, false],
  ]);
  const idle = maskAfter.clip_tracks.find((track) => track.clip === clipIds[1]);
  assert.equal(idle.keys.length, 1);
  assert.equal(idle.keys[0].active, false);
  assert.equal(idle.keys[0].offsets, undefined, "an empty offset list is omitted");

  // A repeated time replaces the key instead of appending a second one, which
  // is what the timeline's Active toggle relies on.
  revision = api.apply(revision, keyCommand(clipIds[0], 1, true));
  document = api.document(revision);
  const replaced = document.slot_range_masks[0].clip_tracks.find(
    (track) => track.clip === clipIds[0],
  );
  assert.deepEqual(replaced.keys.map((key) => [key.time_s, key.active]), [
    [0, true],
    [1, true],
  ]);

  // Removing the last key of the second clip prunes its track only.
  revision = api.apply(revision, {
    type: "remove_mask_key",
    mask: maskId,
    clip: clipIds[1],
    time_s: 0,
  });
  document = api.document(revision);
  assert.deepEqual(
    document.slot_range_masks[0].clip_tracks.map((track) => track.clip),
    [clipIds[0]],
  );
});

test("one mask edit is one undo step and keeps the other clip's track", async () => {
  const api = await store();
  let revision = api.apply(0, keyCommand(clipIds[0], 0, true));
  revision = api.apply(revision, keyCommand(clipIds[1], 0, false));
  const before = api.document(revision).slot_range_masks[0];
  const keyed = api.apply(revision, keyCommand(clipIds[0], 2, false));
  revision = envelope(api.animator.undo(keyed)).revision;
  assert.deepEqual(api.document(revision).slot_range_masks[0], before);
  revision = envelope(api.animator.redo(revision)).revision;
  assert.deepEqual(
    api.document(revision).slot_range_masks[0].clip_tracks.map((track) => track.keys.length),
    [2, 1],
  );
});

test("a locked time range refuses mask keys and leaves the document unchanged", async () => {
  const api = await store();
  const clip = clipIds[0];
  const duration = orbit.clips[0].duration_s;
  let revision = api.apply(0, keyCommand(clip, 0, false));
  revision = api.apply(revision, {
    type: "set_locked_time_ranges",
    ranges: [{ clip, start_s: 0, end_s: duration }],
  });
  const before = api.document(revision);
  const refused = api.refuse(revision, keyCommand(clip, duration / 2, true));
  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, "invalid_argument");
  assert.deepEqual(
    api.document(revision).slot_range_masks[0],
    before.slot_range_masks[0],
    "a refused key does not reach the document",
  );
  // Unlocking the range lets the same key through.
  revision = api.apply(revision, { type: "set_locked_time_ranges", ranges: [] });
  revision = api.apply(revision, keyCommand(clip, duration / 2, true));
  assert.equal(api.document(revision).slot_range_masks[0].clip_tracks[0].keys.length, 2);
});
