// Data-only Node acceptance for the multi-key editing model
// (`src/keyBatch.ts`).
//
//   node --test tests/key-batch.mjs
//
// Two layers of evidence, neither of them a browser:
//   1. Pure model tests. The TypeScript module is transpiled to plain ESM in a
//      temporary directory (its only imports are type-only) and driven with
//      hand-built documents, so every plan, guard and error path is checked as
//      data.
//   2. Real store tests. The generated WASM package
//      (`animator/crates/wasm/pkg`, git-ignored build output) is initialised in
//      Node with `initSync`, the demo document is loaded, and every plan is
//      applied through the same `batch` envelope the editor session uses. These
//      cases assert the actual revision, the actual document mutation and one
//      undo step per edit, not a mock.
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

// ---------------------------------------------------------------------------
// Transpile the pure module and load it as ESM
// ---------------------------------------------------------------------------

const source = await readFile(join(editorRoot, "src/keyBatch.ts"), "utf8");
const transpiled = ts.transpileModule(source, {
  fileName: "keyBatch.ts",
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    isolatedModules: true,
  },
}).outputText;
const modulePath = join(tmpDir, `key-batch-model-${process.pid}.mjs`);
await writeFile(modulePath, transpiled);
const kb = await import(pathToFileURL(modulePath).href);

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

function envelope(text) {
  const parsed = JSON.parse(text);
  if (!parsed.ok) {
    throw new Error(`${parsed.error?.code}: ${parsed.error?.message}`);
  }
  return parsed;
}

/**
 * The exact slice of `AnimatorSession` the model uses, over the real store:
 * `batch` wraps the plan's commands in one JSON `batch` command and returns the
 * new revision, exactly like `AnimatorSession.batch`.
 */
async function freshStore(mutateDocument) {
  const pkg = await loadWasmPackage();
  const animator = new pkg.Animator();
  let source = orbitText;
  if (mutateDocument) {
    const base = envelope(animator.load_json(orbitText));
    const prepared = JSON.parse(orbitText);
    assert.equal(base.revision, 0);
    mutateDocument(prepared);
    source = JSON.stringify(prepared);
    const reloaded = new pkg.Animator();
    assert.equal(envelope(reloaded.load_json(source)).revision, 0);
    return finishStore(reloaded);
  }
  const loaded = envelope(animator.load_json(source));
  assert.equal(loaded.revision, 0);
  return finishStore(animator);
}

function finishStore(animator) {
  const session = {
    animator,
    batch(baseRevision, commands) {
      return envelope(
        animator.apply_command_json(
          JSON.stringify({
            base_revision: baseRevision,
            command: { type: "batch", commands },
          }),
        ),
      ).revision;
    },
    undo(baseRevision) {
      return envelope(animator.undo(baseRevision)).revision;
    },
    redo(baseRevision) {
      return envelope(animator.redo(baseRevision)).revision;
    },
    snapshot() {
      const snapshot = envelope(animator.snapshot_json());
      return { revision: snapshot.revision, document: snapshot.document };
    },
  };
  const snapshot = session.snapshot();
  return { session, document: snapshot.document, revision: snapshot.revision };
}

// ---------------------------------------------------------------------------
// Synthetic documents for the pure tests
// ---------------------------------------------------------------------------

function transform() {
  return {
    translation: { x: 0, y: 0 },
    rotation_rad: 0,
    scale: { x: 1, y: 1 },
  };
}

function syntheticNode(id, parent) {
  return {
    id,
    name: id,
    parent,
    rest: transform(),
    local: transform(),
    length: null,
  };
}

function cubic() {
  return {
    mode: "cubic_bezier",
    control1: { x: 0.25, y: 0.1 },
    control2: { x: 0.75, y: 0.9 },
  };
}

const CUBIC = cubic();

const FRACTION = 0.1 + 0.2; // 0.30000000000000004, kept bit-exact

function syntheticDocument(options = {}) {
  const layers = [
    { id: "body", name: "Body", visible: true, locked: false, mask: null },
    { id: "grip", name: "Grip", visible: true, locked: true, mask: null },
  ];
  const clip = {
    id: "clip",
    name: "Clip",
    duration_s: options.duration ?? 2,
    looping: false,
    mask: options.clipMask ?? null,
    transform_tracks: [
      {
        node: "chest",
        translation: [
          { time_s: 0.1, value: { x: 1, y: 2 }, interpolation: cubic() },
          { time_s: 0.4, value: { x: 3, y: 4 }, interpolation: { mode: "linear" } },
        ],
        rotation: [
          { time_s: 0, value: 0, interpolation: { mode: "stepped" } },
          { time_s: 0.5, value: 0.5, interpolation: { mode: "stepped" } },
        ],
        scale: [
          {
            time_s: 0.2,
            value: { x: 2, y: 2 },
            interpolation: cubic(),
          },
        ],
      },
      {
        node: "arm.L",
        translation: [],
        rotation: [
          { time_s: 0.1, value: -0.1, interpolation: { mode: "linear" } },
          { time_s: FRACTION, value: -FRACTION, interpolation: { mode: "linear" } },
        ],
        scale: [],
      },
      {
        node: "arm.R",
        translation: [],
        rotation: [
          { time_s: 0.1, value: 0.1, interpolation: { mode: "stepped" } },
          { time_s: FRACTION, value: FRACTION, interpolation: cubic() },
          { time_s: 0.7, value: 0.7, interpolation: { mode: "stepped" } },
        ],
        scale: [],
      },
      {
        node: "head",
        translation: [],
        rotation: [
          { time_s: 0.25, value: 0.25, interpolation: { mode: "stepped" } },
        ],
        scale: [],
      },
    ],
    attachment_tracks: [],
    draw_order_tracks: [],
    events: [],
  };
  return {
    schema_version: 1,
    name: "key-batch",
    units: { pixels_per_unit: 100 },
    skeleton: {
      nodes: [
        syntheticNode("root", null),
        syntheticNode("chest", "root"),
        syntheticNode("arm.L", "chest"),
        syntheticNode("arm.R", "chest"),
        syntheticNode("head", "chest"),
      ],
    },
    slots: [
      { id: "slot.chest", name: "Chest", bone: "chest", layer: "body", default_attachment: null, draw_order: 0 },
      { id: "slot.arm.L", name: "Arm.L", bone: "arm.L", layer: "grip", default_attachment: null, draw_order: 1 },
      { id: "slot.arm.R", name: "Arm.R", bone: "arm.R", layer: "body", default_attachment: null, draw_order: 2 },
      { id: "slot.head", name: "Head", bone: "head", layer: "body", default_attachment: null, draw_order: 3 },
    ],
    skins: [],
    default_skin: "default",
    constraints: [],
    layers,
    masks: [
      { id: "no-head", name: "No head", nodes: ["head"], slots: [], invert: true },
    ],
    clips: [clip],
    poses: [],
  };
}

function idOf(document, node, channel, time_s) {
  return kb.keyId({ clip: "clip", node, channel, time_s });
}

function laneTimes(document, node, channel) {
  const track = document.clips[0].transform_tracks.find((item) => item.node === node);
  const keys =
    channel === "rotation" ? track.rotation : channel === "translation" ? track.translation : track.scale;
  return keys.map((key) => key.time_s);
}

function timesOf(refs) {
  return refs.map((ref) => [ref.node, ref.channel, ref.time_s]);
}

// ---------------------------------------------------------------------------
// Pure model: identity and selection
// ---------------------------------------------------------------------------

test("stable key ids round-trip exact fractional times", () => {
  for (const time_s of [0, 0.1 + 0.2, 1 / 3, 1e-7, 2, 0.30000000000000004]) {
    const ref = { clip: "clip", node: "arm.R", channel: "rotation", time_s };
    const id = kb.keyId(ref);
    const parsed = kb.parseKeyId(id);
    assert.deepEqual(parsed, ref);
    assert.equal(parsed.time_s, time_s);
    assert.equal(kb.keyId(parsed), id);
  }
  assert.equal(kb.parseKeyId("garbage"), null);
  assert.equal(kb.parseKeyId("a\u001fb\u001fnope\u001f1"), null);
  assert.throws(
    () => kb.keyId({ clip: "clip", node: "arm.R", channel: "rotation", time_s: NaN }),
    (error) => error instanceof kb.KeyBatchError && error.code === "invalid_time",
  );
});

test("selection is canonical, toggle keeps the range anchor, range spans the order", () => {
  const document = syntheticDocument();
  const ordered = kb.laneKeyIds(document, { clip: "clip", node: "arm.R", channel: "rotation" });
  assert.equal(ordered.length, 3);
  assert.deepEqual(
    ordered.map((id) => kb.parseKeyId(id).time_s),
    [0.1, FRACTION, 0.7],
  );

  let selection = kb.EMPTY_KEY_SELECTION;
  assert.equal(kb.selectionIsEmpty(selection), true);
  selection = kb.toggleKey(selection, ordered[0]);
  assert.deepEqual(selection.ids, [ordered[0]]);
  assert.equal(selection.anchor, ordered[0]);
  assert.equal(kb.isKeySelected(selection, ordered[0]), true);

  selection = kb.rangeKeys(selection, ordered, ordered[2]);
  assert.deepEqual(selection.ids, ordered);
  assert.equal(selection.anchor, ordered[0], "shift-range keeps the original anchor");

  selection = kb.toggleKey(selection, ordered[0]);
  assert.deepEqual(selection.ids, [ordered[1], ordered[2]]);
  assert.equal(selection.anchor, null, "removing the anchor clears it");

  selection = kb.selectKeys(selection, [ordered[0]], "add");
  assert.deepEqual(selection.ids, ordered);
  selection = kb.selectKeys(selection, ordered, "remove");
  assert.deepEqual(selection.ids, []);
  assert.equal(selection.anchor, null);

  assert.throws(
    () => kb.selectKeys(kb.EMPTY_KEY_SELECTION, ["not-an-id"], "replace"),
    (error) => error.code === "invalid_key_id",
  );

  // Canonical order across joints/channels: node, then channel, then time.
  const all = kb.clipKeyIds(document, "clip");
  const refs = all.map((id) => kb.parseKeyId(id));
  for (let index = 1; index < refs.length; index += 1) {
    assert.ok(kb.compareKeyRefs(refs[index - 1], refs[index]) < 0);
  }
});

// ---------------------------------------------------------------------------
// Pure model: clipboard and paste
// ---------------------------------------------------------------------------

test("copy is a deep immutable snapshot with offsets from the earliest key", () => {
  const document = syntheticDocument();
  const ids = [
    idOf(document, "chest", "translation", 0.1),
    idOf(document, "chest", "translation", 0.4),
  ];
  const clipboard = kb.copyKeys(document, { clip: "clip", ids });
  assert.equal(clipboard.source_clip, "clip");
  assert.equal(clipboard.keys.length, 2);
  assert.deepEqual(
    clipboard.keys.map((key) => [key.node, key.channel, key.offset_s]),
    [
      ["chest", "translation", 0],
      ["chest", "translation", 0.4 - 0.1],
    ],
  );
  assert.deepEqual(clipboard.keys[0].interpolation, CUBIC);
  assert.deepEqual(clipboard.keys[0].value, { x: 1, y: 2 });

  // Mutating the document afterwards must not leak into the clipboard.
  const track = document.clips[0].transform_tracks[0];
  track.translation[0].value.x = 99;
  track.translation[0].interpolation.control1.x = 0.9;
  assert.deepEqual(clipboard.keys[0].value, { x: 1, y: 2 });
  assert.deepEqual(clipboard.keys[0].interpolation, CUBIC);

  assert.throws(
    () => kb.copyKeys(document, { clip: "clip", ids: [] }),
    (error) => error.code === "empty_clipboard",
  );
});

test("paste aligns the earliest key to the playhead across joints and channels", () => {
  const document = syntheticDocument();
  const clipboard = kb.copyKeys(document, {
    clip: "clip",
    ids: [
      idOf(document, "chest", "translation", 0.1),
      idOf(document, "chest", "translation", 0.4),
      idOf(document, "chest", "scale", 0.2),
    ],
  });
  const plan = kb.planPasteKeys(document, {
    clip: "clip",
    revision: 7,
    clipboard,
    playhead_s: 1.05,
  });
  assert.equal(plan.kind, "paste");
  assert.equal(plan.source_revision, 7);
  assert.deepEqual(plan.removed, []);
  assert.deepEqual(
    timesOf(plan.written),
    [
      ["chest", "scale", 1.05 + (0.2 - 0.1)],
      ["chest", "translation", 1.05],
      ["chest", "translation", 1.05 + (0.4 - 0.1)],
    ],
  );
  assert.deepEqual(plan.replaced, []);
  assert.equal(plan.commands.length, 3);
  assert.ok(plan.commands.every((command) => command.type === "set_keyframe"));
  const cubic = plan.commands.find(
    (command) => command.channel === "scale",
  );
  assert.deepEqual(cubic.interpolation, CUBIC);
  assert.deepEqual(cubic.value, { x: 2, y: 2 });
  const translation = plan.commands.find(
    (command) => command.channel === "translation",
  );
  assert.deepEqual(translation.value, { x: 1, y: 2 });
  assert.equal(translation.interpolation.mode, "cubic_bezier");

  // Cross-joint paste: arm.L rotation keys land on arm.R in the same clip.
  const armClipboard = kb.copyKeys(document, {
    clip: "clip",
    ids: [
      idOf(document, "arm.L", "rotation", 0.1),
      idOf(document, "arm.L", "rotation", FRACTION),
    ],
  });
  const acrossJoints = kb.planPasteKeys(document, {
    clip: "clip",
    revision: 7,
    clipboard: {
      keys: armClipboard.keys.map((key) => ({ ...key, node: "arm.R" })),
      source_clip: "clip",
    },
    playhead_s: 0.05,
  });
  assert.deepEqual(
    timesOf(acrossJoints.written).map(([node, channel, time]) => [node, channel, time]),
    [
      ["arm.R", "rotation", 0.05],
      ["arm.R", "rotation", 0.05 + (FRACTION - 0.1)],
    ],
  );
});

test("paste and move refuse collisions, bounds, duplicates and unknown nodes", () => {
  const document = syntheticDocument();
  const clipboard = kb.copyKeys(document, {
    clip: "clip",
    ids: [idOf(document, "head", "rotation", 0.25)],
  });

  // 0.75 already holds an untouched headless key? head has only 0.25, so build a
  // collision with a joint that does have a key there.
  const armClipboard = kb.copyKeys(document, {
    clip: "clip",
    ids: [idOf(document, "arm.R", "rotation", 0.1)],
  });
  assert.throws(
    () =>
      kb.planPasteKeys(document, {
        clip: "clip",
        revision: 1,
        clipboard: { keys: armClipboard.keys.map((key) => ({ ...key, offset_s: 0.6 })), source_clip: "clip" },
        playhead_s: 0.1,
      }),
    (error) => error.code === "key_collision" && error.details.time_s === 0.7,
  );
  const replace = kb.planPasteKeys(document, {
    clip: "clip",
    revision: 1,
    clipboard: { keys: armClipboard.keys.map((key) => ({ ...key, offset_s: 0.6 })), source_clip: "clip" },
    playhead_s: 0.1,
    policy: { collision: "replace" },
  });
  assert.deepEqual(timesOf(replace.replaced), [["arm.R", "rotation", 0.7]]);

  // Duplicate destination times inside one plan are refused.
  assert.throws(
    () =>
      kb.planPasteKeys(document, {
        clip: "clip",
        revision: 1,
        clipboard: {
          keys: [clipboard.keys[0], { ...clipboard.keys[0] }],
          source_clip: "clip",
        },
        playhead_s: 1.5,
      }),
    (error) => error.code === "duplicate_destination",
  );

  // Bounds are reported, never clamped.
  assert.throws(
    () =>
      kb.planPasteKeys(document, {
        clip: "clip",
        revision: 1,
        clipboard,
        playhead_s: 2.1,
      }),
    (error) => error.code === "out_of_bounds" && error.details.time_s === 2.1,
  );
  assert.throws(
    () =>
      kb.planMoveKeys(document, {
        clip: "clip",
        revision: 1,
        ids: [idOf(document, "arm.R", "rotation", 0.7)],
        delta_s: 1.5,
      }),
    (error) => error.code === "out_of_bounds" && error.details.time_s === 2.2,
  );
  assert.throws(
    () =>
      kb.planMoveKeys(document, {
        clip: "clip",
        revision: 1,
        ids: [idOf(document, "arm.R", "rotation", 0.1)],
        delta_s: -0.5,
      }),
    (error) => error.code === "out_of_bounds" && error.details.time_s === -0.4,
  );

  // A node that is not in the target document is refused before any command.
  assert.throws(
    () =>
      kb.planPasteKeys(document, {
        clip: "clip",
        revision: 1,
        clipboard: {
          keys: [{ ...clipboard.keys[0], node: "ghost" }],
          source_clip: "clip",
        },
        playhead_s: 1.2,
      }),
    (error) => error.code === "unknown_node" && error.details.node === "ghost",
  );

  // An empty clipboard and an empty selection both refuse.
  assert.throws(
    () =>
      kb.planPasteKeys(document, {
        clip: "clip",
        revision: 1,
        clipboard: kb.EMPTY_KEY_CLIPBOARD,
        playhead_s: 1,
      }),
    (error) => error.code === "empty_clipboard",
  );
  assert.throws(
    () => kb.planDeleteKeys(document, { clip: "clip", revision: 1, ids: [] }),
    (error) => error.code === "empty_selection",
  );
});

// ---------------------------------------------------------------------------
// Pure model: move, rescale, delete
// ---------------------------------------------------------------------------

test("group move is an atomic remove-then-set that allows overlapping destinations", () => {
  const document = syntheticDocument();
  const ids = [
    idOf(document, "arm.R", "rotation", 0.1),
    idOf(document, "arm.R", "rotation", FRACTION),
    idOf(document, "chest", "rotation", 0.5),
  ];
  const plan = kb.planMoveKeys(document, {
    clip: "clip",
    revision: 4,
    ids,
    delta_s: 0.2,
  });
  assert.equal(plan.kind, "move");
  assert.deepEqual(
    timesOf(plan.removed),
    [
      ["arm.R", "rotation", 0.1],
      ["arm.R", "rotation", FRACTION],
      ["chest", "rotation", 0.5],
    ],
  );
  // 0.1 + 0.2 lands on the time the sibling key is vacating in the same batch.
  assert.deepEqual(
    timesOf(plan.written),
    [
      ["arm.R", "rotation", 0.1 + 0.2],
      ["arm.R", "rotation", FRACTION + 0.2],
      ["chest", "rotation", 0.7],
    ],
  );
  assert.equal(plan.commands.length, 6);
  assert.deepEqual(
    plan.commands.map((command) => command.type),
    [
      "remove_keyframe",
      "remove_keyframe",
      "remove_keyframe",
      "set_keyframe",
      "set_keyframe",
      "set_keyframe",
    ],
    "all removes precede all sets so a swap is legal",
  );
  const moved = plan.commands[3];
  assert.equal(moved.time_s, 0.1 + 0.2);
  assert.equal(moved.value, 0.1);
  assert.deepEqual(moved.interpolation, { mode: "stepped" });
  const cubic = plan.commands[4];
  assert.deepEqual(cubic.interpolation, CUBIC, "custom cubic survives the move");
  assert.equal(cubic.value, FRACTION);

  assert.equal(
    kb.planMoveKeys(document, { clip: "clip", revision: 4, ids, delta_s: 0 }).commands.length,
    0,
    "a zero-offset move is a no-op plan",
  );

});

test("snap lands the earliest selected key exactly on a cue time", () => {
  const document = syntheticDocument();
  const ids = [
    idOf(document, "arm.R", "rotation", 0.1),
    idOf(document, "arm.R", "rotation", FRACTION),
    idOf(document, "head", "rotation", 0.25),
  ];
  const plan = kb.planSnapKeys(document, {
    clip: "clip",
    revision: 5,
    ids,
    to_s: 1.625,
  });
  assert.equal(plan.kind, "move");
  assert.deepEqual(timesOf(plan.written), [
    ["arm.R", "rotation", 1.625],
    ["arm.R", "rotation", 1.625 + (FRACTION - 0.1)],
    ["head", "rotation", 1.625 + (0.25 - 0.1)],
  ]);
  assert.equal(plan.written[0].time_s, 1.625, "the target is exact, not an accumulated offset");
  assert.deepEqual(
    plan.commands.map((command) => command.type),
    [
      "remove_keyframe",
      "remove_keyframe",
      "remove_keyframe",
      "set_keyframe",
      "set_keyframe",
      "set_keyframe",
    ],
    "one batch, so the snap is a single revision and a single undo step",
  );
  assert.deepEqual(plan.commands[5].interpolation, { mode: "stepped" });
  assert.equal(plan.commands[5].value, 0.25, "a snapped key keeps its value");

  assert.equal(
    kb.planSnapKeys(document, { clip: "clip", revision: 5, ids: [ids[2]], to_s: 0.25 })
      .commands.length,
    0,
    "a key already on the marker needs no revision",
  );
  // A snap that lands on an untouched key refuses instead of overwriting it.
  assert.throws(
    () => kb.planSnapKeys(document, { clip: "clip", revision: 5, ids: [ids[0]], to_s: 0.7 }),
    (error) => error.code === "key_collision",
  );
  // Beyond the clip is a refusal too; a snap never clamps silently.
  assert.throws(
    () => kb.planSnapKeys(document, { clip: "clip", revision: 5, ids, to_s: 2.5 }),
    (error) => error.code === "out_of_bounds",
  );
  assert.throws(
    () => kb.planSnapKeys(document, { clip: "clip", revision: 5, ids: [], to_s: 0.5 }),
    (error) => error.code === "empty_selection",
  );
});

test("rescale scales timing about the earliest selected key across joints", () => {
  const document = syntheticDocument();
  const ids = [
    idOf(document, "arm.R", "rotation", 0.1),
    idOf(document, "arm.R", "rotation", FRACTION),
    idOf(document, "arm.R", "rotation", 0.7),
    idOf(document, "head", "rotation", 0.25),
  ];
  const plan = kb.planRescaleKeys(document, {
    clip: "clip",
    revision: 2,
    ids,
    factor: 0.5,
  });
  assert.equal(plan.kind, "rescale");
  assert.deepEqual(
    timesOf(plan.written),
    [
      ["arm.R", "rotation", 0.1 + (FRACTION - 0.1) * 0.5],
      ["arm.R", "rotation", 0.1 + (0.7 - 0.1) * 0.5],
      ["head", "rotation", 0.1 + (0.25 - 0.1) * 0.5],
    ],
    "the earliest key is the anchor, stays put and so emits no command",
  );
  assert.deepEqual(
    timesOf(plan.removed),
    [
      ["arm.R", "rotation", FRACTION],
      ["arm.R", "rotation", 0.7],
      ["head", "rotation", 0.25],
    ],
    "the anchor key is neither removed nor written",
  );

  // An explicit anchor moves the whole group around another point.
  const anchored = kb.planRescaleKeys(document, {
    clip: "clip",
    revision: 2,
    ids: [idOf(document, "head", "rotation", 0.25)],
    factor: 2,
    anchor_s: 0,
  });
  assert.equal(anchored.written[0].time_s, 0.5);

  assert.throws(
    () =>
      kb.planRescaleKeys(document, { clip: "clip", revision: 2, ids, factor: 0 }),
    (error) => error.code === "invalid_factor",
  );
  for (const factor of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () =>
        kb.planRescaleKeys(document, { clip: "clip", revision: 2, ids, factor }),
      (error) => error.code === "invalid_factor",
    );
  }
  assert.equal(
    kb.planRescaleKeys(document, { clip: "clip", revision: 2, ids, factor: 1 }).commands.length,
    0,
  );
});

test("default rescale anchor is the earliest selected time, not the first joint", () => {
  const document = syntheticDocument();
  // Canonical selection order starts on arm.R, but chest owns the earliest key.
  const ids = [
    idOf(document, "arm.R", "rotation", 0.1),
    idOf(document, "arm.R", "rotation", FRACTION),
    idOf(document, "chest", "rotation", 0),
  ];
  const plan = kb.planRescaleKeys(document, {
    clip: "clip",
    revision: 3,
    ids,
    factor: 0.5,
  });
  assert.deepEqual(
    timesOf(plan.written),
    [
      ["arm.R", "rotation", 0 + (0.1 - 0) * 0.5],
      ["arm.R", "rotation", 0 + (FRACTION - 0) * 0.5],
    ],
    "the joint that sorts last still supplies the default anchor",
  );
  assert.deepEqual(
    timesOf(plan.removed),
    [
      ["arm.R", "rotation", 0.1],
      ["arm.R", "rotation", FRACTION],
    ],
    "the earliest selected key stays put whatever joint owns it",
  );
  assert.equal(plan.commands.length, 4);
  assert.equal(
    plan.written.some((ref) => ref.node === "chest" && ref.channel === "rotation"),
    false,
    "the cross-joint anchor key is never rewritten",
  );
});

test("default rescale anchor keeps fractional times exact across channels", () => {
  const document = syntheticDocument();
  // head sorts after arm.R but owns the earliest, non-decimal time.
  const headTrack = document.clips[0].transform_tracks.find((item) => item.node === "head");
  const THIRD = 1 / 3;
  headTrack.rotation.push({
    time_s: THIRD,
    value: 0.333,
    interpolation: { mode: "linear" },
  });
  const ids = [
    idOf(document, "arm.R", "rotation", 0.7),
    idOf(document, "head", "rotation", THIRD),
  ];
  const plan = kb.planRescaleKeys(document, {
    clip: "clip",
    revision: 3,
    ids,
    factor: 2,
  });
  assert.deepEqual(
    timesOf(plan.written),
    [["arm.R", "rotation", THIRD + (0.7 - THIRD) * 2]],
    "the earliest fractional time anchors exactly, without rounding",
  );
  assert.deepEqual(timesOf(plan.removed), [["arm.R", "rotation", 0.7]]);

  // An explicit anchor still overrides the default for the same selection.
  const anchored = kb.planRescaleKeys(document, {
    clip: "clip",
    revision: 3,
    ids,
    factor: 2,
    anchor_s: 0.25,
  });
  assert.deepEqual(
    timesOf(anchored.written),
    [
      ["arm.R", "rotation", 0.25 + (0.7 - 0.25) * 2],
      ["head", "rotation", 0.25 + (THIRD - 0.25) * 2],
    ],
    "anchor_s wins over the earliest selected time",
  );
  assert.deepEqual(
    timesOf(anchored.removed),
    [
      ["arm.R", "rotation", 0.7],
      ["head", "rotation", THIRD],
    ],
  );
});

test("rescale around a frame with no key keeps the frame fixed across channels", () => {
  const document = syntheticDocument();
  const ids = [
    idOf(document, "arm.R", "rotation", 0.1),
    idOf(document, "arm.R", "rotation", 0.7),
    idOf(document, "head", "rotation", 0.25),
  ];
  const anchor = 0.35;
  const plan = kb.planRescaleKeys(document, {
    clip: "clip",
    revision: 2,
    ids,
    factor: 0.5,
    anchor_s: anchor,
  });
  assert.deepEqual(
    timesOf(plan.written),
    [
      ["arm.R", "rotation", anchor + (0.1 - anchor) * 0.5],
      ["arm.R", "rotation", anchor + (0.7 - anchor) * 0.5],
      ["head", "rotation", anchor + (0.25 - anchor) * 0.5],
    ],
    "keys before and after the frame move toward it on every channel",
  );
  assert.deepEqual(
    timesOf(plan.removed),
    [
      ["arm.R", "rotation", 0.1],
      ["arm.R", "rotation", 0.7],
      ["head", "rotation", 0.25],
    ],
  );
  assert.equal(
    plan.written.some((ref) => ref.time_s === anchor),
    false,
    "the frame itself is not a key and is never written",
  );
});

test("delete removes only the selected keys", () => {
  const document = syntheticDocument();
  const plan = kb.planDeleteKeys(document, {
    clip: "clip",
    revision: 9,
    ids: [
      idOf(document, "arm.R", "rotation", 0.1),
      idOf(document, "chest", "rotation", 0.5),
    ],
  });
  assert.equal(plan.kind, "delete");
  assert.equal(plan.commands.length, 2);
  assert.ok(plan.commands.every((command) => command.type === "remove_keyframe"));
  assert.deepEqual(plan.written, []);
  assert.deepEqual(
    timesOf(plan.removed),
    [
      ["arm.R", "rotation", 0.1],
      ["chest", "rotation", 0.5],
    ],
  );
});

test("locked and masked joints are refused or skipped by explicit policy", () => {
  const document = syntheticDocument();
  assert.deepEqual(kb.nodeLock(document, "arm.L"), { locked: true, layers: ["grip"] });
  assert.deepEqual(kb.nodeLock(document, "arm.R"), { locked: false, layers: [] });
  assert.deepEqual(kb.nodeLock(document, "root"), { locked: false, layers: [] });

  const lockedId = idOf(document, "arm.L", "rotation", 0.1);
  assert.throws(
    () => kb.planMoveKeys(document, { clip: "clip", revision: 1, ids: [lockedId], delta_s: 0.1 }),
    (error) => error.code === "locked_node" && error.details.layer === undefined && error.details.node === "arm.L",
  );
  const skippedLocked = kb.planMoveKeys(document, {
    clip: "clip",
    revision: 1,
    ids: [lockedId, idOf(document, "arm.R", "rotation", 0.1)],
    delta_s: 0.1,
    policy: { lockedNodes: "skip" },
  });
  assert.deepEqual(
    skippedLocked.skipped.map((item) => [item.reason, item.ref.node]),
    [["locked_node", "arm.L"]],
  );
  assert.deepEqual(
    timesOf(skippedLocked.removed),
    [["arm.R", "rotation", 0.1]],
    "a skipped key keeps its old key and gets no destination",
  );
  assert.equal(skippedLocked.commands.length, 2);

  const maskedDocument = syntheticDocument({ clipMask: "no-head" });
  assert.equal(kb.nodeMaskedByClip(maskedDocument, "clip", "head"), true);
  assert.equal(kb.nodeMaskedByClip(maskedDocument, "clip", "arm.R"), false);
  const headId = idOf(maskedDocument, "head", "rotation", 0.25);
  assert.throws(
    () => kb.planMoveKeys(maskedDocument, { clip: "clip", revision: 1, ids: [headId], delta_s: 0.1 }),
    (error) => error.code === "masked_node" && error.details.mask === "no-head",
  );
  const skippedMasked = kb.planMoveKeys(maskedDocument, {
    clip: "clip",
    revision: 1,
    ids: [headId],
    delta_s: 0.1,
    policy: { maskedNodes: "skip" },
  });
  assert.equal(skippedMasked.commands.length, 0);
  assert.deepEqual(skippedMasked.skipped.map((item) => item.reason), ["masked_node"]);

  // Locked/masked also gate deletes and pastes.
  assert.throws(
    () => kb.planDeleteKeys(document, { clip: "clip", revision: 1, ids: [lockedId] }),
    (error) => error.code === "locked_node",
  );
});

test("stale sources, foreign clips and bad revisions are refused", () => {
  const document = syntheticDocument();
  const gone = idOf(document, "arm.R", "rotation", 0.1);
  const afterDelete = structuredClone(document);
  afterDelete.clips[0].transform_tracks[2].rotation =
    afterDelete.clips[0].transform_tracks[2].rotation.filter((key) => key.time_s !== 0.1);
  assert.throws(
    () => kb.planMoveKeys(afterDelete, { clip: "clip", revision: 1, ids: [gone], delta_s: 0.1 }),
    (error) => error.code === "stale_source" && error.details.time_s === 0.1,
  );

  const foreign = kb.keyId({ clip: "other", node: "arm.R", channel: "rotation", time_s: 0.1 });
  assert.throws(
    () => kb.planDeleteKeys(document, { clip: "clip", revision: 1, ids: [foreign] }),
    (error) => error.code === "stale_source" && error.details.clip === "clip",
  );

  for (const revision of [-1, 1.5, Number.NaN]) {
    assert.throws(
      () =>
        kb.planMoveKeys(document, {
          clip: "clip",
          revision,
          ids: [idOf(document, "arm.R", "rotation", 0.7)],
          delta_s: 0.1,
        }),
      (error) => error.code === "invalid_revision",
    );
  }

  assert.throws(
    () => kb.planMoveKeys(document, { clip: "missing", revision: 1, ids: [gone], delta_s: 0.1 }),
    (error) => error.code === "unknown_clip",
  );

  const plan = kb.planDeleteKeys(document, { clip: "clip", revision: 5, ids: [gone] });
  let called = 0;
  const target = { batch: () => { called += 1; return 6; } };
  assert.throws(
    () => kb.applyKeyBatch(target, plan, 4),
    (error) => error.code === "stale_revision" && error.details.expected === 5,
  );
  assert.equal(called, 0, "a stale plan never reaches the store");
});

// ---------------------------------------------------------------------------
// Real WASM store: mutation, one revision, one undo step
// ---------------------------------------------------------------------------

test("WASM store: paste mutates real keys and one undo restores the document", async () => {
  const store = await freshStore();
  const before = structuredClone(store.document);
  const base = store.revision;

  const realClipboard = kb.copyKeys(store.document, {
    clip: "wave",
    ids: [
      kb.keyId({ clip: "wave", node: "chest", channel: "rotation", time_s: 0.5 }),
      kb.keyId({ clip: "wave", node: "chest", channel: "rotation", time_s: 1 }),
    ],
  });
  assert.equal(realClipboard.keys.length, 2);
  assert.equal(realClipboard.keys[1].offset_s, 0.5);

  const plan = kb.planPasteKeys(store.document, {
    clip: "wave",
    revision: base,
    clipboard: realClipboard,
    playhead_s: 0.625,
  });
  assert.equal(plan.commands.length, 2);

  const revision = kb.applyKeyBatch(store.session, plan);
  assert.equal(revision, base + 1, "multi-key paste is exactly one revision");

  const after = store.session.snapshot();
  assert.equal(after.revision, revision);
  const chest = after.document.clips
    .find((clip) => clip.id === "wave")
    .transform_tracks.find((track) => track.node === "chest");
  const times = chest.rotation.map((key) => key.time_s);
  assert.ok(times.includes(0.625), "pasted key present at the playhead");
  assert.ok(times.includes(1.125), "pasted key keeps its copied offset");
  const pasted = chest.rotation.find((key) => key.time_s === 0.625);
  const sourceValue = before.clips
    .find((clip) => clip.id === "wave")
    .transform_tracks.find((track) => track.node === "chest")
    .rotation.find((key) => key.time_s === 0.5).value;
  assert.equal(pasted.value, sourceValue, "value copied exactly");
  assert.deepEqual(pasted.interpolation, { mode: "stepped" });
  assert.equal(times.filter((time) => time === 0.5).length, 1, "source key untouched");
  assert.equal(times.filter((time) => time === 1).length, 1, "source key untouched");

  const undone = store.session.undo(revision);
  assert.equal(undone, revision + 1);
  const restored = store.session.snapshot();
  assert.equal(restored.revision, undone);
  assert.deepEqual(restored.document, before, "one undo reverts the whole edit");
});

test("WASM store: multi-joint move, translation and scale keys, undo each edit once", async () => {
  const store = await freshStore();
  const before = structuredClone(store.document);

  // Multi-joint rotation move at a fractional offset.
  const ids = [
    kb.keyId({ clip: "wave", node: "chest", channel: "rotation", time_s: 0.25 }),
    kb.keyId({ clip: "wave", node: "head", channel: "rotation", time_s: 0.5 }),
  ];
  const move = kb.planMoveKeys(store.document, {
    clip: "wave",
    revision: store.revision,
    ids,
    delta_s: 0.0625,
  });
  const afterMove = kb.applyKeyBatch(store.session, move);
  assert.equal(afterMove, store.revision + 1);
  let snapshot = store.session.snapshot();
  const chestTimes = snapshot.document.clips
    .find((clip) => clip.id === "wave")
    .transform_tracks.find((track) => track.node === "chest")
    .rotation.map((key) => key.time_s);
  const headTimes = snapshot.document.clips
    .find((clip) => clip.id === "wave")
    .transform_tracks.find((track) => track.node === "head")
    .rotation.map((key) => key.time_s);
  assert.ok(chestTimes.includes(0.3125));
  assert.ok(!chestTimes.includes(0.25));
  assert.ok(headTimes.includes(0.5625));
  assert.ok(!headTimes.includes(0.5));

  // Translation and scale keys through the real store (multi-channel paste).
  const clipboard = {
    keys: [
      {
        node: "chest",
        channel: "translation",
        offset_s: 0,
        value: { x: 0.25, y: -0.5 },
        interpolation: {
          mode: "cubic_bezier",
          control1: { x: 0.25, y: 0.1 },
          control2: { x: 0.75, y: 0.9 },
        },
      },
      {
        node: "pelvis",
        channel: "scale",
        offset_s: 0.125,
        value: { x: 1.5, y: 0.75 },
        interpolation: { mode: "linear" },
      },
    ],
    source_clip: null,
  };
  const paste = kb.planPasteKeys(snapshot.document, {
    clip: "wave",
    revision: snapshot.revision,
    clipboard,
    playhead_s: 0.4,
  });
  const afterPaste = kb.applyKeyBatch(store.session, paste);
  assert.equal(afterPaste, snapshot.revision + 1);
  snapshot = store.session.snapshot();
  const wave = snapshot.document.clips.find((clip) => clip.id === "wave");
  const chest = wave.transform_tracks.find((track) => track.node === "chest");
  const pelvis = wave.transform_tracks.find((track) => track.node === "pelvis");
  assert.deepEqual(
    chest.translation.map((key) => [key.time_s, key.value.x, key.value.y]),
    [[0.4, 0.25, -0.5]],
  );
  assert.deepEqual(chest.translation[0].interpolation, clipboard.keys[0].interpolation);
  assert.deepEqual(
    pelvis.scale.map((key) => [key.time_s, key.value.x, key.value.y]),
    [[0.525, 1.5, 0.75]],
  );

  // Two undos: one per edit, back to the loaded document.
  const undonePaste = store.session.undo(snapshot.revision);
  const undoneMove = store.session.undo(undonePaste);
  const restored = store.session.snapshot();
  assert.equal(restored.revision, undoneMove);
  assert.deepEqual(restored.document, before, "each edit is exactly one undo step");
});

test("WASM store: an overlapping run shift is one atomic revision", async () => {
  // Drop the 1.25s chest key so a four-key run can move exactly one step
  // (0.25s) onto times that the same batch vacates.
  const store = await freshStore((document) => {
    const track = document.clips
      .find((clip) => clip.id === "wave")
      .transform_tracks.find((item) => item.node === "chest");
    track.rotation = track.rotation.filter((key) => key.time_s !== 1.25);
  });
  const before = structuredClone(store.document);
  const lane = before.clips
    .find((clip) => clip.id === "wave")
    .transform_tracks.find((track) => track.node === "chest").rotation;
  const valueAt = new Map(lane.map((key) => [key.time_s, key.value]));
  const run = [0.25, 0.5, 0.75, 1];
  const ids = run.map((time_s) =>
    kb.keyId({ clip: "wave", node: "chest", channel: "rotation", time_s }),
  );
  const plan = kb.planMoveKeys(before, {
    clip: "wave",
    revision: store.revision,
    ids,
    delta_s: 0.25,
  });
  const vacated = new Set(plan.removed.map((ref) => ref.time_s));
  assert.equal(
    plan.written.filter((ref) => vacated.has(ref.time_s)).length,
    3,
    "three destinations are times the same batch vacates",
  );
  assert.equal(plan.commands.length, 8);

  const revision = kb.applyKeyBatch(store.session, plan);
  assert.equal(revision, 1, "the overlapping shift is one revision");
  const after = store.session.snapshot();
  assert.equal(after.revision, revision);
  const moved = after.document.clips
    .find((clip) => clip.id === "wave")
    .transform_tracks.find((track) => track.node === "chest").rotation;
  for (const time_s of run) {
    const destination = moved.find((key) => key.time_s === time_s + 0.25);
    assert.ok(destination, `key landed at ${time_s + 0.25}s`);
    assert.equal(destination.value, valueAt.get(time_s), "value followed its key");
    assert.deepEqual(destination.interpolation, { mode: "stepped" });
  }

  const undone = store.session.undo(revision);
  assert.equal(store.session.snapshot().revision, undone);
  assert.deepEqual(store.session.snapshot().document, before, "one undo reverts the shift");
});

test("WASM store: refused plans, empty plans and stale bases leave history untouched", async () => {
  const store = await freshStore();
  const before = structuredClone(store.document);
  const base = store.revision;

  // A real edit first, so an empty plan can be proven not to add a revision.
  const edit = kb.planMoveKeys(store.document, {
    clip: "wave",
    revision: base,
    ids: [kb.keyId({ clip: "wave", node: "pelvis", channel: "rotation", time_s: 0.5 })],
    delta_s: 0.125,
  });
  const afterEdit = kb.applyKeyBatch(store.session, edit);
  assert.equal(afterEdit, base + 1);
  const edited = store.session.snapshot();

  // Collision with an untouched key is refused before the store is touched.
  assert.throws(
    () =>
      kb.planPasteKeys(edited.document, {
        clip: "wave",
        revision: edited.revision,
        clipboard: {
          keys: [
            {
              node: "chest",
              channel: "rotation",
              offset_s: 0,
              value: 0,
              interpolation: { mode: "stepped" },
            },
          ],
          source_clip: null,
        },
        playhead_s: 0.75,
      }),
    (error) => error.code === "key_collision",
  );
  assert.equal(store.session.snapshot().revision, edited.revision);

  // An empty plan returns the base revision and opens no undo step.
  const empty = kb.planMoveKeys(edited.document, {
    clip: "wave",
    revision: edited.revision,
    ids: [kb.keyId({ clip: "wave", node: "chest", channel: "rotation", time_s: 0.25 })],
    delta_s: 0,
  });
  assert.equal(kb.planIsEmpty(empty), true);
  assert.equal(kb.applyKeyBatch(store.session, empty), edited.revision);
  assert.equal(store.session.snapshot().revision, edited.revision);
  const undone = store.session.undo(edited.revision);
  assert.deepEqual(
    store.session.snapshot().document,
    before,
    "the undo after an empty plan reverts the previous real edit",
  );

  // A plan built from an older snapshot is refused against a newer store.
  const stalePlan = kb.planMoveKeys(before, {
    clip: "wave",
    revision: base,
    ids: [kb.keyId({ clip: "wave", node: "chest", channel: "rotation", time_s: 0.5 })],
    delta_s: 0.125,
  });
  const current = store.session.snapshot();
  assert.throws(
    () => kb.applyKeyBatch(store.session, stalePlan, current.revision),
    (error) => error.code === "stale_revision" && error.details.expected === base,
  );
  assert.equal(store.session.snapshot().revision, current.revision);
  assert.deepEqual(store.session.snapshot().document, current.document);

  // A stale selection is refused as well: the real store moved the pelvis key
  // from 0.5s to 0.625s, so an id that still names 0.5s can never be applied.
  assert.throws(
    () =>
      kb.planDeleteKeys(edited.document, {
        clip: "wave",
        revision: edited.revision,
        ids: [kb.keyId({ clip: "wave", node: "pelvis", channel: "rotation", time_s: 0.5 })],
      }),
    (error) => error.code === "stale_source" && error.details.time_s === 0.5,
  );
  assert.ok(
    edited.document.clips
      .find((clip) => clip.id === "wave")
      .transform_tracks.find((track) => track.node === "pelvis")
      .rotation.some((key) => key.time_s === 0.625),
    "the moved key really is at 0.625s in the store",
  );

  console.log(JSON.stringify({
    model: "keyBatch",
    wasmPackage: pkgDir,
    module: modulePath,
    undoneRevision: undone,
  }));
});

test("WASM store: a locked bone rolls back the whole group move", async () => {
  const store = await freshStore();
  const locked = store.session.batch(store.revision, [
    { type: "set_locked_bones", nodes: ["head"] },
  ]);
  assert.equal(locked, store.revision + 1);
  const lockedSnapshot = store.session.snapshot();
  const ids = [
    kb.keyId({ clip: "wave", node: "chest", channel: "rotation", time_s: 0.25 }),
    kb.keyId({ clip: "wave", node: "head", channel: "rotation", time_s: 0.5 }),
  ];
  const refusedPlan = kb.planMoveKeys(lockedSnapshot.document, {
    clip: "wave",
    revision: lockedSnapshot.revision,
    ids,
    delta_s: 0.0625,
  });
  assert.equal(
    refusedPlan.commands.length,
    4,
    "the plan itself is valid: only the store's bone lock refuses it",
  );
  assert.throws(
    () => kb.applyKeyBatch(store.session, refusedPlan),
    (error) =>
      /^invalid_argument: bone "head" is locked/.test(error.message),
  );
  const afterRefusal = store.session.snapshot();
  assert.equal(
    afterRefusal.revision,
    lockedSnapshot.revision,
    "a refused group move opens no revision",
  );
  assert.deepEqual(
    afterRefusal.document,
    lockedSnapshot.document,
    "no key of the refused group moved, not even on the unlocked joint",
  );

  // Unlocking and moving again proves the refusal left a usable history.
  const unlockedRevision = store.session.batch(afterRefusal.revision, [
    { type: "set_locked_bones", nodes: [] },
  ]);
  const unlocked = store.session.snapshot();
  const move = kb.planMoveKeys(unlocked.document, {
    clip: "wave",
    revision: unlocked.revision,
    ids,
    delta_s: 0.0625,
  });
  const afterMove = kb.applyKeyBatch(store.session, move);
  assert.equal(afterMove, unlocked.revision + 1);
  const moved = store.session.snapshot();
  const times = (document, node) =>
    document.clips
      .find((clip) => clip.id === "wave")
      .transform_tracks.find((track) => track.node === node)
      .rotation.map((key) => key.time_s);
  const movedChest = times(moved.document, "chest");
  const movedHead = times(moved.document, "head");
  assert.ok(times(unlocked.document, "chest").includes(0.25));
  assert.ok(times(unlocked.document, "head").includes(0.5));
  const chestIndex = movedChest.indexOf(0.3125);
  const headIndex = movedHead.indexOf(0.5625);
  assert.ok(chestIndex >= 0 && headIndex >= 0, "both channels of the group moved");
  assert.equal(
    movedHead[headIndex] - movedChest[chestIndex],
    0.5 - 0.25,
    "the group keeps its exact spacing",
  );

  const undone = store.session.undo(afterMove);
  assert.equal(undone, afterMove + 1);
  assert.deepEqual(
    store.session.snapshot().document,
    unlocked.document,
    "one undo reverts the whole group move",
  );
  store.session.redo(undone);
  assert.deepEqual(
    store.session.snapshot().document,
    moved.document,
    "one redo restores the whole group move",
  );
});

test("shear keys are addressed, moved, copied and deleted like other vectors", () => {
  const document = syntheticDocument();
  const track = document.clips[0].transform_tracks.find(
    (item) => item.node === "chest",
  );
  track.shear = [
    { time_s: 0.25, value: { x: 0.5, y: -0.25 }, interpolation: cubic() },
  ];
  const id = kb.keyId({
    clip: "clip",
    node: "chest",
    channel: "shear",
    time_s: 0.25,
  });
  assert.deepEqual(kb.parseKeyId(id), {
    clip: "clip",
    node: "chest",
    channel: "shear",
    time_s: 0.25,
  });
  assert.deepEqual(
    kb.channelKeys(track, "shear").map((key) => key.value),
    [{ x: 0.5, y: -0.25 }],
    "an authored shear lane reads through the shared accessor",
  );
  assert.deepEqual(
    kb.channelKeys({ ...track, shear: undefined }, "shear"),
    [],
    "a stored track that omits shear reads as an empty lane",
  );
  assert.ok(kb.clipKeyIds(document, "clip").includes(id));

  const copy = kb.copyKeys(document, { clip: "clip", ids: [id] });
  assert.deepEqual(copy.keys, [
    {
      node: "chest",
      channel: "shear",
      offset_s: 0,
      value: { x: 0.5, y: -0.25 },
      interpolation: CUBIC,
    },
  ]);

  const move = kb.planMoveKeys(document, {
    clip: "clip",
    revision: 2,
    ids: [id],
    delta_s: 0.5,
  });
  assert.deepEqual(timesOf(move.written), [["chest", "shear", 0.75]]);
  assert.equal(move.commands[1].channel, "shear");
  assert.deepEqual(move.commands[1].value, { x: 0.5, y: -0.25 });
  assert.deepEqual(move.commands[1].interpolation, CUBIC);

  const remove = kb.planDeleteKeys(document, {
    clip: "clip",
    revision: 2,
    ids: [id],
  });
  assert.deepEqual(remove.commands, [
    { type: "remove_keyframe", clip: "clip", node: "chest", channel: "shear", time_s: 0.25 },
  ]);
});

test("WASM store: a shear key survives a keyed edit, one undo and a RON reimport", async () => {
  const store = await freshStore();
  const base = store.session.snapshot();

  const set = store.session.batch(store.revision, [
    {
      type: "set_keyframe",
      clip: "wave",
      node: "upper_arm.R",
      channel: "shear",
      time_s: 0.5,
      value: { x: 0.25, y: -0.5 },
      interpolation: { mode: "linear" },
    },
  ]);
  const keyed = store.session.snapshot();
  const shearOf = (document) =>
    document.clips
      .find((clip) => clip.id === "wave")
      .transform_tracks.find((track) => track.node === "upper_arm.R").shear;
  assert.deepEqual(shearOf(keyed.document), [
    { time_s: 0.5, value: { x: 0.25, y: -0.5 }, interpolation: { mode: "linear" } },
  ]);
  assert.equal(
    "shear" in
      base.document.clips
        .find((clip) => clip.id === "wave")
        .transform_tracks.find((track) => track.node === "upper_arm.R"),
    false,
    "the untouched document still omits the empty channel",
  );

  const undo = store.session.undo(set);
  assert.deepEqual(store.session.snapshot().document, base.document);
  store.session.redo(undo);

  // RON carries the channel, so an export and reimport cannot drop it.
  const ron = JSON.parse(store.session.animator.export_ron());
  assert.equal(ron.ok, true);
  assert.match(ron.document, /shear/);
  const reloaded = new store.session.animator.constructor();
  assert.equal(envelope(reloaded.load_ron(ron.document)).revision, 0);
  assert.deepEqual(
    envelope(reloaded.snapshot_json()).document,
    keyed.document,
    "the exported RON round-trips the keyed shear exactly",
  );
});
