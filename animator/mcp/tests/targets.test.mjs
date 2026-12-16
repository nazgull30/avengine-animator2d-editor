// Behaviour checks for `animator/mcp/targets.mjs`.
//
// Two kinds of coverage, both without a browser, a launcher, a port or any
// transport:
//
//   1. pure helper checks against committed documents (Orbit, the schema v2
//      fixture and a small hand-written document for the refusals);
//   2. store checks through the real `createStandalone()` factory: a patch is
//      confirmed to apply as exactly one atomic `replace_document`, an invalid
//      patch leaves the store revision untouched, undo restores the previous
//      document, and the compact read stays small enough for an MCP reply.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import {
  MAX_TARGET_LIMIT,
  TARGET_KINDS,
  TargetsError,
  patchTargets,
  selectTargets,
  PATCH_TARGETS_INPUT_SCHEMA,
  SELECT_TARGETS_INPUT_SCHEMA,
  TARGETS_SCHEMA_FRAGMENTS,
} from "../targets.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");

const orbitRon = await readFile(join(repoRoot, "examples/orbit/animator.ron"), "utf8");
const orbitJsonText = await readFile(join(repoRoot, "animator/editor/demo/orbit.json"), "utf8");
const fixtureV2Text = await readFile(
  join(repoRoot, "animator/crates/schema/tests/fixtures/rig_v2.json"),
  "utf8",
);

const orbit = JSON.parse(orbitJsonText);
const fixture = JSON.parse(fixtureV2Text);

const clone = (value) => JSON.parse(JSON.stringify(value));

const codeOf = (callback) => {
  try {
    callback();
  } catch (error) {
    assert.ok(error instanceof TargetsError, `expected TargetsError, got ${error}`);
    return error.code;
  }
  return assert.fail("expected a TargetsError");
};

const tinyDocument = () => ({
  schema_version: 2,
  name: "Tiny",
  units: { pixels_per_unit: 1 },
  skeleton: {
    nodes: [
      {
        id: "root",
        name: "Root",
        parent: null,
        rest: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
        local: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
        length: null,
      },
      {
        id: "arm",
        name: "Arm",
        parent: "root",
        rest: { translation: { x: 10, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
        local: { translation: { x: 10, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
        length: 20,
      },
    ],
  },
  slots: [
    {
      id: "slot.arm",
      name: "Arm",
      bone: "arm",
      layer: "body",
      default_attachment: "arm.art",
      draw_order: 0,
    },
  ],
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [
        {
          slot: "slot.arm",
          attachments: [{ id: "arm.art", name: "Arm", kind: { kind: "rect", size: { x: 4, y: 20 } }, pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 } }],
        },
      ],
    },
  ],
  default_skin: "default",
  constraints: [],
  layers: [{ id: "body", name: "Body", visible: true, locked: false, mask: null }],
  masks: [],
  clips: [
    {
      id: "idle",
      name: "Idle",
      duration_s: 1,
      looping: true,
      mask: null,
      transform_tracks: [
        {
          node: "arm",
          translation: [],
          rotation: [
            { time_s: 0, value: 0, interpolation: { mode: "linear" } },
            { time_s: 1, value: 0, interpolation: { mode: "linear" } },
          ],
          scale: [],
        },
      ],
      attachment_tracks: [],
      draw_order_tracks: [],
      events: [{ id: "step", time_s: 0.5, payload: { surface: "grass" } }],
    },
  ],
  poses: [],
});

describe("selectTargets", () => {
  test("reads every supported kind without a query", () => {
    const result = selectTargets(orbit);
    assert.equal(result.ok, true);
    // Events are clip-scoped, so they need an explicit `clip` and are not part
    // of the default scan.
    assert.deepEqual(result.kinds, ["node", "clip", "slot", "layer"]);
    assert.equal(result.counts.clip, orbit.clips.length);
    assert.equal(result.counts.slot, orbit.slots.length);
    assert.equal(result.counts.node, orbit.skeleton.nodes.length);
    assert.equal(result.returned, result.targets.length);
    assert.equal(result.truncated, false);
    assert.deepEqual(
      [...new Set(result.targets.map((target) => target.kind))].sort(),
      ["clip", "layer", "node", "slot"],
    );
    assert.equal(codeOf(() => selectTargets(orbit, { clip: "wave" })), "invalid_argument");
  });

  test("event targets require a clip and keep their addressable index", () => {
    const doc = tinyDocument();
    const result = selectTargets(doc, { kinds: ["event"], clip: "idle" });
    assert.deepEqual(result.targets, [
      { kind: "event", id: "step", clip: "idle", index: 0, time_s: 0.5, payload: { surface: "grass" } },
    ]);
    assert.equal(codeOf(() => selectTargets(doc, { kinds: ["event"] })), "invalid_argument");
    assert.equal(
      codeOf(() => selectTargets(doc, { kinds: ["event"], clip: "missing" })),
      "not_found",
    );
  });

  test("addressed reads resolve one stable id per kind", () => {
    const result = selectTargets(orbit, { kinds: ["node", "clip"], ids: ["root", "wave"] });
    assert.deepEqual(
      result.targets.map((target) => [target.kind, target.id]),
      [
        ["node", "root"],
        ["clip", "wave"],
      ],
    );
    assert.equal(result.counts.node, orbit.skeleton.nodes.length);
    assert.equal(result.counts.clip, orbit.clips.length);
  });

  test("an id that exists in two kinds is ambiguous, not a guess", () => {
    const doc = tinyDocument();
    doc.clips[0].name = "Arm";
    doc.slots[0].id = "arm";
    doc.slots[0].bone = "arm";
    doc.skins[0].slots[0].slot = "arm";
    const code = codeOf(() => selectTargets(doc, { kinds: ["node", "slot"], ids: ["arm"] }));
    assert.equal(code, "ambiguous_id");
  });

  test("unknown ids, kinds and fields are refused", () => {
    assert.equal(codeOf(() => selectTargets(orbit, { ids: ["nope"] })), "not_found");
    assert.equal(codeOf(() => selectTargets(orbit, { kinds: ["bone_layer"] })), "unknown_kind");
    assert.equal(codeOf(() => selectTargets(orbit, { depth: 4 })), "unknown_field");
    assert.equal(codeOf(() => selectTargets(orbit, { limit: 0 })), "invalid_value");
    assert.equal(codeOf(() => selectTargets(orbit, { limit: MAX_TARGET_LIMIT + 1 })), "invalid_value");
  });

  test("missing optional collections read as empty", () => {
    const sparse = { name: "Sparse" };
    const result = selectTargets(sparse);
    assert.deepEqual(result.counts, { node: 0, clip: 0, slot: 0, layer: 0 });
    assert.deepEqual(result.targets, []);
  });

  test("limit truncates and reports it", () => {
    const result = selectTargets(orbit, { kinds: ["node"], limit: 2 });
    assert.equal(result.targets.length, 2);
    assert.equal(result.truncated, true);
    assert.equal(result.counts.node, orbit.skeleton.nodes.length);
  });

  test("prototype keys are refused instead of ignored", () => {
    const doc = tinyDocument();
    const query = JSON.parse('{"__proto__": {"polluted": true}}');
    assert.equal(codeOf(() => selectTargets(doc, query)), "forbidden_key");
    assert.equal({}.polluted, undefined);
  });
});

describe("patchTargets", () => {
  test("returns a new document and never mutates the input", () => {
    const doc = tinyDocument();
    const before = clone(doc);
    const result = patchTargets(doc, [
      { op: "update", kind: "node", id: "arm", fields: { length: 30 } },
    ]);
    assert.deepEqual(doc, before);
    assert.notEqual(result.document, doc);
    assert.equal(result.document.skeleton.nodes[1].length, 30);
    assert.deepEqual(result.applied, [{ index: 0, op: "update", kind: "node", id: "arm" }]);
    assert.equal(result.counts.node, 2);
  });

  test("creates, updates, duplicates and deletes every supported kind", () => {
    const doc = tinyDocument();
    const result = patchTargets(doc, [
      { op: "create", kind: "node", value: { id: "hand", parent: "arm", length: 5 } },
      { op: "create", kind: "layer", value: { id: "fx", name: "FX" } },
      { op: "create", kind: "slot", value: { id: "slot.hand", bone: "hand", layer: "fx" } },
      {
        op: "create",
        kind: "clip",
        value: { id: "wave", name: "Wave", duration_s: 2, looping: false },
      },
      { op: "duplicate", kind: "clip", id: "wave" },
      { op: "create", kind: "event", clip: "wave", value: { id: "hit", time_s: 1 } },
      { op: "update", kind: "event", clip: "wave", id: "hit", fields: { time_s: 1.5, payload: { f: "1" } } },
      { op: "update", kind: "slot", id: "slot.hand", fields: { draw_order: -2 } },
      { op: "update", kind: "layer", id: "fx", fields: { visible: false } },
      { op: "delete", kind: "event", clip: "wave", id: "hit" },
      { op: "delete", kind: "slot", id: "slot.arm" },
      { op: "delete", kind: "layer", id: "body" },
    ]);
    const grown = result.document;
    assert.deepEqual(
      grown.skeleton.nodes.map((node) => node.id),
      ["root", "arm", "hand"],
    );
    assert.equal(grown.skeleton.nodes[2].parent, "arm");
    assert.equal(grown.skeleton.nodes[2].rest.translation.x, 0);
    assert.deepEqual(
      grown.clips.map((clip) => clip.id),
      ["idle", "wave", "wave-copy"],
    );
    assert.equal(grown.clips[2].name, "Wave copy");
    assert.equal(grown.clips[1].duration_s, 2);
    assert.equal(grown.clips[1].looping, false);
    assert.deepEqual(grown.clips[1].events, []);
    assert.equal(grown.slots.length, 1);
    assert.equal(grown.slots[0].id, "slot.hand");
    assert.equal(grown.slots[0].draw_order, -2);
    assert.deepEqual(
      grown.layers.map((layer) => [layer.id, layer.visible]),
      [["fx", false]],
    );
    // slot.arm was the only skin group, so the removal cascaded it away.
    assert.deepEqual(grown.skins[0].slots, []);
    assert.deepEqual(
      result.applied.map((entry) => `${entry.op}:${entry.kind}`),
      [
        "create:node",
        "create:layer",
        "create:slot",
        "create:clip",
        "duplicate:clip",
        "create:event",
        "update:event",
        "update:slot",
        "update:layer",
        "delete:event",
        "delete:slot",
        "delete:layer",
      ],
    );
    assert.equal(result.applied[4].newId, "wave-copy");
  });

  test("create fills schema defaults and creates missing collections", () => {
    const result = patchTargets(
      { schema_version: 2, name: "Empty", units: { pixels_per_unit: 1 } },
      [
        { op: "create", kind: "node", value: { id: "root" } },
        { op: "create", kind: "layer", value: { id: "body", name: "Body" } },
        { op: "create", kind: "clip", value: { id: "blink" } },
      ],
    );
    const doc = result.document;
    assert.deepEqual(doc.skeleton.nodes[0].rest, {
      translation: { x: 0, y: 0 },
      rotation_rad: 0,
      scale: { x: 1, y: 1 },
    });
    assert.equal(doc.skeleton.nodes[0].parent, null);
    assert.equal(doc.skeleton.nodes[0].length, null);
    assert.deepEqual(doc.layers[0], {
      id: "body",
      name: "Body",
      visible: true,
      locked: false,
      mask: null,
    });
    assert.equal(doc.clips[0].duration_s, 1);
    assert.equal(doc.clips[0].looping, true);
    assert.deepEqual(doc.clips[0].transform_tracks, []);
    assert.deepEqual(doc.clips[0].events, []);
  });

  test("duplicate keeps a caller id and refuses a used one", () => {
    const doc = tinyDocument();
    const result = patchTargets(doc, [
      { op: "duplicate", kind: "clip", id: "idle", newId: "idle_b", name: "Idle B" },
    ]);
    assert.equal(result.document.clips[1].id, "idle_b");
    assert.equal(result.document.clips[1].name, "Idle B");
    assert.deepEqual(result.document.clips[1].events, doc.clips[0].events);
    assert.equal(
      codeOf(() => patchTargets(doc, [{ op: "duplicate", kind: "clip", id: "idle", newId: "idle" }])),
      "duplicate_id",
    );
    assert.equal(
      codeOf(() => patchTargets(doc, [{ op: "duplicate", kind: "node", id: "arm" }])),
      "unsupported_operation",
    );
  });

  test("ids are stable: an id rename is refused", () => {
    const doc = tinyDocument();
    assert.equal(
      codeOf(() =>
        patchTargets(doc, [
          { op: "update", kind: "node", id: "arm", fields: { id: "forearm" } },
        ]),
      ),
      "id_rename",
    );
    assert.equal(
      codeOf(() =>
        patchTargets(doc, [{ op: "update", kind: "clip", id: "idle", fields: { name: 5 } }]),
      ),
      "invalid_argument",
    );
  });

  test("unknown keys, kinds, operations and ids in fields are refused", () => {
    const doc = tinyDocument();
    assert.equal(
      codeOf(() =>
        patchTargets(doc, [{ op: "update", kind: "node", id: "arm", fields: { bone: "x" } }]),
      ),
      "unknown_field",
    );
    assert.equal(
      codeOf(() => patchTargets(doc, [{ op: "rename", kind: "node", id: "arm" }])),
      "unsupported_operation",
    );
    assert.equal(
      codeOf(() => patchTargets(doc, [{ op: "update", kind: "mask", id: "m", fields: {} }])),
      "unknown_kind",
    );
    assert.equal(
      codeOf(() =>
        patchTargets(doc, [{ op: "update", kind: "node", id: "arm", fields: {}, extra: 1 }]),
      ),
      "unknown_field",
    );
    assert.equal(codeOf(() => patchTargets(doc, [{ op: "update", kind: "node", id: "nope", fields: { name: "x" } }])), "not_found");
    assert.equal(codeOf(() => patchTargets(doc, "nope")), "invalid_argument");
  });

  test("a created reference to a missing target is a dangling reference", () => {
    const doc = tinyDocument();
    assert.equal(
      codeOf(() =>
        patchTargets(doc, [{ op: "create", kind: "node", value: { id: "hand", parent: "nope" } }]),
      ),
      "dangling_reference",
    );
    assert.equal(
      codeOf(() =>
        patchTargets(doc, [
          { op: "create", kind: "slot", value: { id: "slot.hand", bone: "arm", layer: "nope" } },
        ]),
      ),
      "dangling_reference",
    );
    assert.equal(
      codeOf(() =>
        patchTargets(doc, [
          { op: "create", kind: "clip", value: { id: "wave", mask: "nope" } },
        ]),
      ),
      "dangling_reference",
    );
  });

  test("a patch that would orphan a reference is refused", () => {
    const doc = tinyDocument();
    // The clip has a transform track for `arm`, so removing the node is refused.
    assert.equal(codeOf(() => patchTargets(doc, [{ op: "delete", kind: "node", id: "arm" }])), "node_in_use");
    // The root has no parent and is never deletable.
    assert.equal(codeOf(() => patchTargets(doc, [{ op: "delete", kind: "node", id: "root" }])), "node_in_use");
    // The only layer still owns a slot.
    assert.equal(codeOf(() => patchTargets(doc, [{ op: "delete", kind: "layer", id: "body" }])), "layer_in_use");
    const doc2 = tinyDocument();
    doc2.layers[0].locked = true;
    assert.equal(
      codeOf(() => patchTargets(doc2, [{ op: "update", kind: "layer", id: "body", fields: { visible: false } }])),
      "layer_locked",
    );
    assert.equal(
      codeOf(() => patchTargets(doc2, [{ op: "update", kind: "slot", id: "slot.arm", fields: { draw_order: 3 } }])),
      "layer_locked",
    );
  });

  test("shortening a clip past an existing key is refused rather than pruned", () => {
    const doc = tinyDocument();
    assert.equal(
      codeOf(() =>
        patchTargets(doc, [
          { op: "update", kind: "clip", id: "idle", fields: { duration_s: 0.25 } },
        ]),
      ),
      "invalid_value",
    );
    const kind = patchTargets(doc, [
      { op: "update", kind: "clip", id: "idle", fields: { duration_s: 2 } },
    ]);
    assert.equal(kind.document.clips[0].duration_s, 2);
  });

  test("a reparent cycle is refused", () => {
    const doc = tinyDocument();
    assert.equal(
      codeOf(() =>
        patchTargets(doc, [{ op: "update", kind: "node", id: "root", fields: { parent: "arm" } }]),
      ),
      "invalid_value",
    );
    assert.equal(
      codeOf(() =>
        patchTargets(doc, [{ op: "update", kind: "node", id: "arm", fields: { parent: "arm" } }]),
      ),
      "invalid_value",
    );
    // Reparenting onto an unrelated node stays allowed.
    const moved = patchTargets(doc, [
      { op: "update", kind: "node", id: "arm", fields: { parent: "root" } },
    ]);
    assert.equal(moved.document.skeleton.nodes[1].parent, "root");
  });

  test("prototype pollution is refused at every level and leaves Object.prototype clean", () => {
    const doc = tinyDocument();
    const operations = JSON.parse(
      '[{"op":"update","kind":"node","id":"arm","fields":{"__proto__":{"polluted":true}}}]',
    );
    assert.equal(codeOf(() => patchTargets(doc, operations)), "forbidden_key");
    assert.equal({}.polluted, undefined);
    const payload = JSON.parse(
      '[{"op":"create","kind":"event","clip":"idle","value":{"id":"x","time_s":0,"payload":{"__proto__":"y"}}}]',
    );
    assert.equal(codeOf(() => patchTargets(doc, payload)), "forbidden_key");
    assert.equal({}.polluted, undefined);
  });

  test("invalid ids are refused with the schema id rule", () => {
    const doc = tinyDocument();
    for (const id of ["", "1abc", "has space", "a".repeat(129), ".leading", "α"]) {
      assert.equal(
        codeOf(() => patchTargets(doc, [{ op: "create", kind: "node", value: { id } }])),
        "invalid_id",
      );
    }
    assert.doesNotThrow(() =>
      patchTargets(doc, [{ op: "create", kind: "node", value: { id: "ok.id:-_2" } }]),
    );
  });

  test("works on the committed Orbit and schema v2 documents", () => {
    const orbitResult = patchTargets(orbit, [
      { op: "update", kind: "clip", id: "wave", fields: { name: "Wave 2" } },
      { op: "duplicate", kind: "clip", id: "wave" },
    ]);
    assert.equal(orbitResult.document.clips[0].name, "Wave 2");
    assert.equal(orbitResult.document.clips.length, orbit.clips.length + 1);
    assert.equal(orbit.clips[0].name, "Wave");

    const fixtureResult = patchTargets(fixture, [
      { op: "create", kind: "event", clip: "aim_cycle", value: { id: "release", time_s: 0.75 } },
      { op: "update", kind: "layer", id: "base", fields: { visible: false } },
      { op: "update", kind: "slot", id: "body_slot", fields: { draw_order: 4 } },
      { op: "update", kind: "node", id: "forearm", fields: { length: 12 } },
    ]);
    assert.deepEqual(
      fixtureResult.document.clips.find((clip) => clip.id === "aim_cycle").events.map((event) => event.id),
      ["footstep", "release"],
    );
    assert.equal(fixtureResult.document.layers[0].visible, false);
    assert.equal(fixtureResult.document.slots[0].draw_order, 4);
    assert.equal(fixtureResult.document.skeleton.nodes.find((node) => node.id === "forearm").length, 12);
    assert.deepEqual(fixture, JSON.parse(fixtureV2Text));
  });

  test("exported tool schemas describe the same operations", () => {
    assert.equal(SELECT_TARGETS_INPUT_SCHEMA.$defs.targetKind.enum.length, TARGET_KINDS.length);
    assert.equal(SELECT_TARGETS_INPUT_SCHEMA.additionalProperties, false);
    assert.equal(PATCH_TARGETS_INPUT_SCHEMA.required[0], "operations");
    assert.equal(PATCH_TARGETS_INPUT_SCHEMA.properties.operations.maxItems, 256);
    const cases = PATCH_TARGETS_INPUT_SCHEMA.properties.operations.items.oneOf;
    const labels = cases.map((entry) => entry.title);
    assert.deepEqual(labels, [
      "create node",
      "create clip",
      "create slot",
      "create layer",
      "create clip event",
      "update node",
      "update clip",
      "update slot",
      "update layer",
      "update clip event",
      "delete node",
      "delete clip",
      "delete slot",
      "delete layer",
      "delete event",
      "duplicate clip",
    ]);
    for (const entry of cases) {
      assert.equal(entry.additionalProperties, false);
      assert.ok(entry.required.includes("op"));
      assert.ok(entry.required.includes("kind"));
    }
    assert.ok(TARGETS_SCHEMA_FRAGMENTS.errors.includes("id_rename"));
    assert.deepEqual(TARGETS_SCHEMA_FRAGMENTS.$defs, PATCH_TARGETS_INPUT_SCHEMA.$defs);
  });
});

describe("targeted editing through the real document store", () => {
  let server;

  before(async () => {
    const { createStandalone } = await import("../standalone.mjs");
    server = await createStandalone();
    const opened = await server.call("animator_open", { content: orbitRon });
    assert.equal(JSON.parse(opened.content[0].text).ok, true);
  });

  after(async () => {
    await server.close();
  });

  const snapshot = async () => {
    const result = await server.call("animator_inspect", { mode: "snapshot" });
    return JSON.parse(result.content[0].text);
  };

  test("one replace_document applies a whole patch atomically", async () => {
    const before = await snapshot();
    const patch = patchTargets(before.document, [
      { op: "create", kind: "layer", value: { id: "overlay", name: "Overlay" } },
      { op: "update", kind: "clip", id: "wave", fields: { looping: false } },
      { op: "duplicate", kind: "clip", id: "wave", newId: "wave_alt" },
    ]);
    const applied = await server.call("animator_apply", {
      base_revision: before.revision,
      command: { type: "replace_document", document: patch.document },
    });
    const body = JSON.parse(applied.content[0].text);
    assert.equal(body.ok, true, applied.content[0].text);
    assert.equal(body.revision, before.revision + 1);

    const after = await snapshot();
    assert.deepEqual(
      after.document.layers.map((layer) => layer.id),
      [...before.document.layers.map((layer) => layer.id), "overlay"],
    );
    assert.equal(after.document.clips.find((clip) => clip.id === "wave").looping, false);
    assert.equal(after.document.clips.find((clip) => clip.id === "wave_alt").looping, false);
  });

  test("a broad patch is accepted by the real schema validator", async () => {
    const before = await snapshot();
    const patch = patchTargets(before.document, [
      { op: "create", kind: "layer", value: { id: "fx", name: "FX" } },
      { op: "create", kind: "node", value: { id: "tail", parent: "pelvis", length: 12 } },
      { op: "create", kind: "slot", value: { id: "slot.tail", bone: "tail", layer: "fx", draw_order: 9 } },
      { op: "create", kind: "clip", value: { id: "idle", name: "Idle", duration_s: 1.5 } },
      { op: "create", kind: "event", clip: "idle", value: { id: "breath", time_s: 1.4, payload: { a: "b" } } },
      { op: "duplicate", kind: "clip", id: "idle", newId: "idle_alt" },
      { op: "update", kind: "clip", id: "idle", fields: { name: "Idle 2" } },
      { op: "update", kind: "slot", id: "slot.tail", fields: { draw_order: -3 } },
      { op: "update", kind: "node", id: "tail", fields: { name: "Tail", length: 20 } },
      { op: "update", kind: "layer", id: "fx", fields: { visible: false } },
      { op: "delete", kind: "event", clip: "idle", id: "breath" },
    ]);
    const applied = await server.call("animator_apply", {
      base_revision: before.revision,
      command: { type: "replace_document", document: patch.document },
    });
    assert.equal(JSON.parse(applied.content[0].text).ok, true, applied.content[0].text);
    const after = await snapshot();
    assert.equal(after.document.skeleton.nodes.find((node) => node.id === "tail").length, 20);
    assert.equal(after.document.layers.find((layer) => layer.id === "fx").visible, false);
    assert.deepEqual(
      after.document.clips.filter((clip) => clip.id.startsWith("idle")).map((clip) => clip.id),
      ["idle", "idle_alt"],
    );
    assert.deepEqual(after.document.clips.find((clip) => clip.id === "idle").events, []);
  });

  test("a refused patch leaves the store revision and document untouched", async () => {
    const before = await snapshot();
    // The helper refuses before the store is touched.
    assert.equal(
      codeOf(() =>
        patchTargets(before.document, [{ op: "delete", kind: "node", id: "pelvis" }]),
      ),
      "node_in_use",
    );
    // A patch the helper accepts can still be refused by the store; the store
    // applies nothing, so the caller keeps the original document.
    const current = await snapshot();
    const bad = clone(current.document);
    bad.skeleton.nodes.push({ ...clone(current.document.skeleton.nodes[0]) });
    const rejected = await server.call("animator_apply", {
      base_revision: current.revision,
      command: { type: "replace_document", document: bad },
    });
    const body = JSON.parse(rejected.content[0].text);
    assert.equal(body.ok, false);
    const after = await snapshot();
    assert.equal(after.revision, current.revision);
    assert.deepEqual(after.document, current.document);
  });

  test("undo restores the document a patch replaced", async () => {
    const before = await snapshot();
    const patch = patchTargets(before.document, [
      { op: "update", kind: "slot", id: "slot.thigh.L", fields: { draw_order: 7 } },
      { op: "update", kind: "node", id: "chest", fields: { name: "Chest Renamed" } },
    ]);
    const applied = await server.call("animator_apply", {
      base_revision: before.revision,
      command: { type: "replace_document", document: patch.document },
    });
    assert.equal(JSON.parse(applied.content[0].text).ok, true);

    const patched = await snapshot();
    assert.equal(
      patched.document.slots.find((slot) => slot.id === "slot.thigh.L").draw_order,
      7,
    );
    assert.equal(
      patched.document.skeleton.nodes.find((node) => node.id === "chest").name,
      "Chest Renamed",
    );

    const undone = await server.call("animator_undo", { base_revision: patched.revision });
    assert.equal(JSON.parse(undone.content[0].text).ok, true);
    const restored = await snapshot();
    assert.deepEqual(restored.document, before.document);
    // Undo publishes a new revision rather than rolling the counter back.
    assert.ok(restored.revision > before.revision);
  });

  test("the compact read fits an MCP reply and names the addressed target", async () => {
    const current = await snapshot();
    const result = selectTargets(current.document, { kinds: ["node"], ids: ["pelvis"] });
    const text = JSON.stringify({ ok: true, query: "pelvis", ...result });
    assert.ok(text.length < 1024, `compact read was ${text.length} bytes`);
    assert.equal(result.targets.length, 1);
    assert.equal(result.targets[0].id, "pelvis");
    assert.equal(result.targets[0].kind, "node");
    assert.equal(
      result.targets[0].parent,
      current.document.skeleton.nodes.find((node) => node.id === "pelvis").parent,
    );

    const whole = JSON.stringify(current.document);
    assert.ok(whole.length > text.length * 20, "compact read should be far smaller than the document");
  });
});
