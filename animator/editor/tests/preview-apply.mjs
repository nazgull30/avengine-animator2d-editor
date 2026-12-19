// Node acceptance for the editor-side preview executor.
//
//   node --experimental-strip-types --test tests/preview-apply.mjs
//
// Guards the proposal path the browser bridge answers `animator_apply
// { preview: true }` with:
//   1. the proposed batch runs on a throwaway WASM store, so the reported diff
//      is exactly the diff the commit makes while the live revision, document
//      and history stay untouched;
//   2. a stale revision and an invalid late command refuse the way the commit
//      refuses, and the same proposal is repeatable;
//   3. a staged redo entry survives a preview and still replays;
//   4. the local diff is byte-identical to `animator/mcp/preview.mjs`,
//      including key alignment and every bound.
// It drives the committed `animator/crates/wasm/pkg` package: no browser, no
// Cargo and no build.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

import {
  PREVIEW_LIMITS,
  VARIANT_LIMITS,
  compareVariantSamples,
  diffDocuments,
  previewCommand,
  previewVariants,
  sortedValue,
} from "../src/session/preview.ts";
import {
  compareVariantSamples as nodeCompareVariantSamples,
  diffDocuments as nodeDiffDocuments,
} from "../../mcp/preview.mjs";

const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = resolve(editorRoot, "../crates/wasm/pkg");

let wasmPackage = null;
async function loadWasmPackage() {
  if (wasmPackage) return wasmPackage;
  const js = join(pkgDir, "avengine_animator_wasm.js");
  const bytes = await readFile(join(pkgDir, "avengine_animator_wasm_bg.wasm"));
  const module = await import(pathToFileURL(js).href);
  module.initSync({ module: bytes });
  wasmPackage = module;
  return module;
}

const point = (x, y) => ({ x, y });
const rest = (x, y) => ({ translation: point(x, y), rotation_rad: 0, scale: point(1, 1) });

/** A two-node, one-clip rig that loads through the committed WASM package. */
function document() {
  return {
    schema_version: 3,
    name: "preview_apply",
    units: { pixels_per_unit: 1 },
    skeleton: {
      nodes: [
        { id: "root", name: "Root", parent: null, rest: rest(0, 0), local: rest(0, 0), length: null },
        { id: "tip", name: "Tip", parent: "root", rest: rest(2, 0), local: rest(2, 0), length: null },
      ],
    },
    clips: [
      {
        id: "wave",
        name: "Wave",
        duration_s: 1,
        looping: false,
        mask: null,
        transform_tracks: [
          {
            node: "tip",
            translation: [],
            rotation: [{ time_s: 0, value: 0, interpolation: { mode: "linear" } }],
            scale: [],
          },
        ],
        attachment_tracks: [],
        draw_order_tracks: [],
        events: [],
      },
    ],
    slots: [],
    skins: [{ id: "default", name: "Default", slots: [] }],
    default_skin: "default",
    layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
  };
}

const key = (time, value) => ({
  type: "set_keyframe",
  clip: "wave",
  node: "tip",
  channel: "rotation",
  time_s: time,
  value,
  interpolation: { mode: "linear" },
});

const missing = {
  type: "remove_keyframe",
  clip: "wave",
  node: "tip",
  channel: "rotation",
  time_s: 9.99,
};

function envelope(text) {
  return JSON.parse(text);
}

async function openLive() {
  const pkg = await loadWasmPackage();
  const live = new pkg.Animator();
  const loaded = envelope(live.load_json(JSON.stringify(document())));
  assert.equal(loaded.ok, true, JSON.stringify(loaded));
  return { pkg, live };
}

function snapshot(backend) {
  const parsed = envelope(backend.snapshot_json());
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  return parsed.document;
}

test("preview describes the commit's diff and writes nothing", async (t) => {
  const { pkg, live } = await openLive();
  t.after(() => live.free());
  const before = snapshot(live);
  const commands = [key(0.25, 0.4), key(0.5, -0.2)];
  const request = {
    create: () => new pkg.Animator(),
    live,
    base_revision: 0,
    command: { type: "batch", commands },
  };

  const first = previewCommand(request);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.preview, true);
  assert.equal(first.revision, 0);
  assert.equal(first.next_revision, 1);
  assert.equal(first.truncated, false);
  assert.equal(first.change_count, first.changes.length);
  assert.ok(first.change_count > 0);

  // The live store was only read.
  assert.equal(live.revision(), 0);
  assert.deepEqual(snapshot(live), before);

  // The same proposal twice reports the same thing.
  assert.deepEqual(previewCommand(request), first);

  // The commit the preview stood in for produces exactly the reported diff.
  const committed = envelope(live.apply_command_json(JSON.stringify({ base_revision: 0, command: { type: "batch", commands } })));
  assert.equal(committed.ok, true, JSON.stringify(committed));
  assert.equal(committed.revision, 1);
  const actual = diffDocuments(sortedValue(before), sortedValue(snapshot(live)));
  assert.deepEqual(first.changes, actual.changes);
  assert.equal(first.change_count, actual.change_count);
});

test("preview refuses a stale revision and an invalid late command like a commit", async (t) => {
  const { pkg, live } = await openLive();
  t.after(() => live.free());
  const create = () => new pkg.Animator();
  const before = snapshot(live);

  const stalePreview = previewCommand({ create, live, base_revision: 4, command: key(0.25, 0.4) });
  const staleCommit = envelope(live.apply_command_json(JSON.stringify({ base_revision: 4, command: key(0.25, 0.4) })));
  assert.equal(stalePreview.ok, false);
  assert.equal(stalePreview.revision, 0);
  assert.equal(stalePreview.error.code, "stale_revision");
  assert.deepEqual(
    { code: stalePreview.error.code, message: stalePreview.error.message, expected: stalePreview.error.expected, actual: stalePreview.error.actual },
    { code: staleCommit.error.code, message: staleCommit.error.message, expected: staleCommit.error.expected, actual: staleCommit.error.actual },
  );

  // A valid first entry and an unknown second entry: the batch rolls back.
  const late = { type: "batch", commands: [key(0.25, 0.4), missing] };
  const latePreview = previewCommand({ create, live, base_revision: 0, command: late });
  const lateCommit = envelope(live.apply_command_json(JSON.stringify({ base_revision: 0, command: late })));
  assert.equal(latePreview.ok, false);
  assert.equal(latePreview.revision, 0);
  assert.equal(lateCommit.ok, false);
  assert.equal(latePreview.error.code, lateCommit.error.code);
  assert.equal(latePreview.error.message, lateCommit.error.message);
  assert.equal(live.revision(), 0);
  assert.deepEqual(snapshot(live), before);
});

test("a preview leaves a staged redo entry in place", async (t) => {
  const { pkg, live } = await openLive();
  t.after(() => live.free());
  const create = () => new pkg.Animator();
  const before = snapshot(live);
  const commands = [key(0.25, 0.4)];

  assert.equal(
    envelope(live.apply_command_json(JSON.stringify({ base_revision: 0, command: { type: "batch", commands } }))).revision,
    1,
  );
  const committed = snapshot(live);
  assert.equal(envelope(live.undo(1)).revision, 2);

  const preview = previewCommand({ create, live, base_revision: 2, command: key(0.5, -0.3) });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(preview.revision, 2);
  assert.ok(preview.change_count > 0);

  // The staged redo entry still replays and restores the committed document.
  assert.equal(live.revision(), 2);
  assert.deepEqual(snapshot(live), before);
  const redone = envelope(live.redo(2));
  assert.equal(redone.ok, true, JSON.stringify(redone));
  assert.equal(redone.revision, 3);
  assert.deepEqual(snapshot(live), committed);
});

test("variant preview compares two proposals without writing", async (t) => {
  const { pkg, live } = await openLive();
  t.after(() => live.free());
  const before = snapshot(live);
  const request = {
    create: () => new pkg.Animator(),
    live,
    base_revision: 0,
    variants: [[key(0.25, 0.4)], [key(0.25, 0.9)]],
    sample: { clip: "wave", pose: null, skin: "default", times_s: [0, 0.25, 0.5], nodes: ["tip"] },
  };
  const result = previewVariants(request);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.preview, true);
  assert.equal(result.revision, 0);
  assert.deepEqual(
    result.variants.map((variant) => [variant.index, variant.next_revision, variant.change_count]),
    [[0, 1, 1], [1, 1, 1]],
  );
  for (const variant of result.variants) {
    assert.equal(variant.truncated, false);
    assert.deepEqual(variant.changed_node_ids, ["tip"]);
    assert.deepEqual(variant.clips, [
      {
        clip: "wave",
        first_time_s: 0.25,
        last_time_s: 0.25,
        change_count: 1,
        channels: ["transform:rotation"],
        node_ids: ["tip"],
        detail: [0],
      },
    ]);
  }
  assert.deepEqual(
    result.sample.times.map((time) => [time.time_s, time.difference_count]),
    [[0, 0], [0.25, 1], [0.5, 1]],
  );
  assert.deepEqual(result.sample.times[1], {
    time_s: 0.25,
    difference_count: 1,
    truncated: false,
    nodes: [
      {
        node: "tip",
        world_changed: true,
        fields: [
          { field: "rotation_rad", original: 0, first: 0.4, second: 0.9 },
        ],
      },
    ],
    slots: [],
  });
  assert.equal(result.sample.clip, "wave");
  assert.equal(result.sample.pose, null);
  assert.equal(result.sample.skin, "default");
  assert.deepEqual(result.sample.times_s, [0, 0.25, 0.5]);
  assert.equal(result.sample.difference_count, 2);
  assert.equal(result.sample.truncated, false);
  // Identical proposals agree at every time.
  const identical = previewVariants({
    ...request,
    variants: [[key(0.25, 0.4)], [key(0.25, 0.4)]],
  });
  assert.equal(identical.ok, true);
  assert.equal(identical.sample.difference_count, 0);
  assert.deepEqual(
    identical.sample.times.map((time) => [time.time_s, time.difference_count, time.nodes]),
    [[0, 0, []], [0.25, 0, []], [0.5, 0, []]],
  );
  assert.equal(live.revision(), 0);
  assert.deepEqual(snapshot(live), before);
});

test("variant preview preserves history and reports its refusals", async (t) => {
  const { pkg, live } = await openLive();
  t.after(() => live.free());
  const create = () => new pkg.Animator();
  assert.equal(
    envelope(
      live.apply_command_json(JSON.stringify({ base_revision: 0, command: key(0.25, 0.1) })),
    ).revision,
    1,
  );
  const committed = snapshot(live);
  assert.equal(envelope(live.undo(1)).revision, 2);
  const before = snapshot(live);
  const variants = [[key(0.5, 0.2)], [key(0.5, 0.3)]];
  const sample = { clip: "wave", pose: null, skin: "default", times_s: [0.25], nodes: null };
  const base = { live, create, base_revision: 2, variants, sample };

  // Repeating a comparison leaves the staged redo and live state untouched.
  for (let round = 0; round < 3; round += 1) {
    const preview = previewVariants(base);
    assert.equal(preview.ok, true, JSON.stringify(preview));
    assert.equal(preview.revision, 2);
    assert.ok(preview.sample.difference_count > 0);
  }
  assert.deepEqual(snapshot(live), before);

  const stale = previewVariants({ ...base, base_revision: 7 });
  assert.deepEqual(stale, {
    ok: false,
    revision: 2,
    error: {
      code: "stale_revision",
      message: "base_revision 7 does not match current revision 2",
      expected: 7,
      actual: 2,
    },
  });

  const refused = previewVariants({
    ...base,
    variants: [[key(0.25, 0.4)], [missing]],
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.variant, 1);
  assert.equal(refused.error.code, "unknown_id");
  assert.equal(refused.error.message, "unknown rotation keyframe at time 9.99");

  const unparsable = previewVariants({
    ...base,
    variants: [[key(0.25, 0.4)], [{ type: "not_a_command" }]],
  });
  assert.equal(unparsable.ok, false);
  assert.equal(unparsable.error.code, "parse_error");
  assert.match(unparsable.error.message, /variants\[1\]\.commands\[0\]/);
  assert.match(unparsable.error.message, /not_a_command/);

  const unknown = previewVariants({
    ...base,
    sample: { ...sample, nodes: ["nope"] },
  });
  assert.deepEqual(unknown, {
    ok: false,
    revision: 2,
    error: { code: "unknown_id", message: "unknown node nope" },
  });

  assert.deepEqual(snapshot(live), before);
  assert.equal(live.revision(), 2);
  assert.equal(envelope(live.redo(2)).revision, 3);
  assert.deepEqual(snapshot(live), committed);
});

test("the local variant sampler matches the Node comparison under every bound", () => {
  const node = (id, rotation, tx = 0) => ({
    id,
    local: {
      rotation_rad: rotation,
      scale: { x: 1, y: 1 },
      translation: { x: 0, y: 0 },
    },
    world: { m11: 1, m12: 0, m21: 0, m22: 1, tx, ty: 0 },
  });
  const slot = (id, attachment, blend_mode = "normal") => ({
    id,
    attachment_id: attachment,
    ...(blend_mode === "normal" ? {} : { blend_mode }),
    draw_order: 1,
    visible: true,
  });
  const ids = Array.from({ length: VARIANT_LIMITS.max_nodes + 4 }, (_, index) => `node_${index}`);
  const original = {
    time_s: 0,
    nodes: ids.map((id) => node(id, 0)),
    slots: [slot("a", "first"), slot("b", "first")],
  };
  const first = {
    time_s: 0,
    nodes: ids.map((id, index) => node(id, 0.5, index)),
    slots: [slot("a", "second", "multiply"), slot("b", "first")],
  };
  const second = {
    time_s: 0,
    nodes: ids.map((id, index) => node(id, index % 3 === 0 ? 0.5 : 1, 0)),
    slots: [slot("a", "first"), slot("b", "third", "add")],
  };
  const limits = [
    {},
    { max_nodes: 5 },
    { max_slots: 1 },
    { max_field_differences: 5 },
    { max_times: 2 },
    { nodes: ["node_0", "node_2", "missing"] },
  ];
  for (const limit of limits) {
    assert.deepEqual(
      compareVariantSamples([original, original], [first, first], [second, second], limit),
      nodeCompareVariantSamples([original, original], [first, first], [second, second], limit),
    );
  }
  const small = { ...original, nodes: ids.slice(0, 4), slots: original.slots.slice(0, 1) };
  const identical = compareVariantSamples([small], [small], [small]);
  assert.deepEqual(identical, {
    times: [{ time_s: 0, difference_count: 0, truncated: false, nodes: [], slots: [] }],
    difference_count: 0,
    truncated: false,
  });
  assert.deepEqual({ ...VARIANT_LIMITS }, {
    max_times: 16,
    max_nodes: 32,
    max_slots: 16,
    max_field_differences: 64,
  });
});

test("the local diff matches the Node diff under every bound", () => {
  const pairs = [
    [document(), { ...document(), name: "renamed" }],
    [
      document(),
      {
        ...document(),
        clips: [
          {
            ...document().clips[0],
            transform_tracks: [
              {
                ...document().clips[0].transform_tracks[0],
                rotation: [
                  { time_s: -0.5, value: 1, interpolation: { mode: "linear" } },
                  ...document().clips[0].transform_tracks[0].rotation,
                  { time_s: 2, value: 2, interpolation: { mode: "step" } },
                ],
              },
            ],
          },
        ],
      },
    ],
    [document().clips, [{ id: "wave" }]],
    [{ a: [1, 2, 3] }, { a: [1] }],
    [{ a: null }, { a: { b: 1 } }],
    [{ list: [{ id: "a" }, { id: "b" }] }, { list: [{ id: "b" }, { id: "a" }] }],
  ];
  const limits = [
    {},
    { max_changes: 1 },
    { max_value_chars: 8 },
    { max_depth: 1 },
    { max_nodes: 2 },
    { max_changes: 2, max_value_chars: 6, max_nodes: 12, max_depth: 2 },
  ];
  for (const [before, after] of pairs) {
    for (const limit of limits) {
      assert.deepEqual(diffDocuments(before, after, limit), nodeDiffDocuments(before, after, limit));
    }
  }
  assert.deepEqual({ ...PREVIEW_LIMITS }, {
    max_changes: 32,
    max_value_chars: 120,
    max_nodes: 20000,
    max_depth: 16,
  });
});
