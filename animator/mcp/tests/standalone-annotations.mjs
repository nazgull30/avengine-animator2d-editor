// Focused standalone MCP checks for annotation editing and bounded inspection.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests drive the real WebAssembly store a client reaches over this surface:
// `animator_patch` writes annotations through one atomic `replace_document`,
// `animator_select` reads them back as a bounded page, and `animator_undo` /
// `animator_redo` replay the edit as one revision.
//
// Coverage:
//
//   1. every object kind (node, slot, skin, attachment, layer, mask,
//      constraint, clip, pose, event and texture) stores and reads back, in
//      canonical `ObjectRef` order, without the schema learning a vocabulary;
//   2. a legacy document stays byte-shaped without `annotations`, and an
//      unrelated patch never introduces the key;
//   3. annotations survive a reopen and are narrowed by role, tag, id and limit;
//   4. a dangling target, an unknown object kind, an event without its clip, a
//      misplaced clip and every label violation are refused without a write,
//      and a directly applied `replace_document` with a dangling annotation is
//      invalid;
//   5. deleting an annotated object drops its annotation in the same patch;
//   6. a patch is atomic across annotation and structural operations;
//   7. undo and redo replay annotation writes and removals as one step each.
//
// Run with: node --test animator/mcp/tests/standalone-annotations.mjs

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const fixture = JSON.parse(
  await readFile(join(repoRoot, "animator/crates/schema/tests/fixtures/rig_v2.json"), "utf8"),
);

/// The fixture already carries a node, slot, skin, attachment, layer, mask,
/// constraint, clip, pose and clip event; only a texture asset is missing.
const document = () => ({
  ...structuredClone(fixture),
  textures: { atlas: "atlas.png" },
});

const target = (kind, id, clip) => (clip === undefined ? { kind, id } : { kind, id, clip });

const ALL_TARGETS = [
  ["node", "arm"],
  ["slot", "body_slot"],
  ["skin", "default"],
  ["attachment", "body_rect"],
  ["layer", "base"],
  ["mask", "upper"],
  ["constraint", "upper_ik"],
  ["clip", "aim_cycle"],
  ["pose", "rest"],
  ["event", "footstep", "aim_cycle"],
  ["texture", "atlas"],
];

const setAnnotation = (targetValue, roles, tags) => ({
  op: "set_annotation",
  target: targetValue,
  ...(roles === undefined ? {} : { roles }),
  ...(tags === undefined ? {} : { tags }),
});

const removeAnnotation = (targetValue) => ({ op: "remove_annotation", target: targetValue });

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
const refusalOf = (result) => {
  assert.equal(result.isError, true, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

describe("standalone annotation editing", () => {
  let store;
  let tools;

  before(async () => {
    store = await createStandalone();
    tools = composeTargets(store);
  });

  after(async () => {
    await tools.close();
  });

  beforeEach(async () => {
    const opened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(document()) }),
    );
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
  });

  const snapshot = async () =>
    envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" }));
  const select = async (query) => envelopeOf(await tools.call("animator_select", query));
  const patch = async (baseRevision, operations) =>
    envelopeOf(await tools.call("animator_patch", { base_revision: baseRevision, operations }));
  const refusal = async (baseRevision, operations) =>
    refusalOf(await tools.call("animator_patch", { base_revision: baseRevision, operations }));

  test("every object kind stores one annotation in canonical order", async () => {
    const operations = ALL_TARGETS.map(([kind, id, clip], index) =>
      setAnnotation(target(kind, id, clip), [`role_${index}`], [`tag_${index}`]),
    );
    const applied = await patch(0, operations);
    assert.equal(applied.ok, true);
    assert.equal(applied.revision, 1);
    assert.equal(applied.applied.length, 11);

    const page = await select({ kinds: ["annotation"], limit: 32 });
    assert.equal(page.ok, true);
    assert.deepEqual(page.counts, { annotation: 11 });
    assert.equal(page.returned, 11);
    assert.equal(page.truncated, false);
    assert.deepEqual(
      page.targets.map((entry) => entry.target.kind),
      ["node", "slot", "skin", "attachment", "layer", "mask", "constraint", "clip", "pose", "event", "texture"],
      "the list keeps canonical ObjectRef order",
    );
    const event = page.targets.find((entry) => entry.target.kind === "event");
    assert.deepEqual(event.target, { kind: "event", id: "footstep", clip: "aim_cycle" });
    assert.deepEqual(event.roles, ["role_9"]);
    assert.deepEqual(event.tags, ["tag_9"]);

    const stored = (await snapshot()).document.annotations;
    assert.equal(stored.length, 11);
    assert.deepEqual(stored[0].target, { kind: "node", node: "arm" });
    assert.deepEqual(stored[9].target, { kind: "event", clip: "aim_cycle", event: "footstep" });
    assert.deepEqual(stored[10].target, { kind: "texture", asset: "atlas" });
    assert.equal(Object.hasOwn(stored[0], "name"), false, "an annotation stores no vocabulary");
  });

  test("a legacy document stays without annotations and an unrelated patch adds none", async () => {
    const opened = await snapshot();
    assert.equal(Object.hasOwn(opened.document, "annotations"), false);

    const applied = await patch(0, [
      { op: "update", kind: "node", id: "arm", fields: { name: "Upper Arm" } },
    ]);
    assert.equal(applied.ok, true);
    const after = (await snapshot()).document;
    assert.equal(after.skeleton.nodes.find((node) => node.id === "arm").name, "Upper Arm");
    assert.equal(Object.hasOwn(after, "annotations"), false, "empty annotations stay omitted");
  });

  test("annotations persist across a reopen and stay bounded and filterable", async () => {
    assert.equal(
      (await patch(0, [
        setAnnotation(target("node", "arm"), ["socket"], ["upper_body"]),
        setAnnotation(target("slot", "body_slot"), ["socket"], ["torso"]),
        setAnnotation(target("clip", "aim_cycle"), ["contact"], ["upper_body"]),
      ])).ok,
      true,
    );
    const saved = (await snapshot()).document;
    assert.equal(saved.annotations.length, 3);

    const reopened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(saved) }),
    );
    assert.equal(reopened.ok, true);
    assert.equal(reopened.revision, 0);

    const page = await select({ kinds: ["annotation"], limit: 2 });
    assert.equal(page.returned, 2);
    assert.equal(page.truncated, true);
    assert.equal(page.counts.annotation, 3);

    const sockets = await select({ kinds: ["annotation"], role: "socket" });
    assert.deepEqual(sockets.targets.map((entry) => entry.id), ["arm", "body_slot"]);
    const upper = await select({ kinds: ["annotation"], tag: "upper_body" });
    assert.deepEqual(upper.targets.map((entry) => entry.id), ["arm", "aim_cycle"]);
    const both = await select({ kinds: ["annotation"], role: "socket", tag: "torso" });
    assert.deepEqual(both.targets.map((entry) => entry.id), ["body_slot"]);

    const byId = await select({ kinds: ["annotation"], ids: ["aim_cycle"] });
    assert.equal(byId.targets[0].target.kind, "clip");
    const missing = refusalOf(
      await tools.call("animator_select", { kinds: ["annotation"], ids: ["missing"] }),
    );
    assert.equal(missing.error.code, "not_found");
  });

  test("dangling targets, unknown kinds and bad labels are refused without a write", async () => {
    const cases = [
      [setAnnotation(target("node", "missing"), ["socket"]), "dangling_reference"],
      [setAnnotation(target("bone", "arm"), ["socket"]), "unknown_kind"],
      [setAnnotation({ kind: "event", id: "footstep" }, ["contact"]), "invalid_argument"],
      [setAnnotation(target("node", "arm", "aim_cycle"), ["socket"]), "unknown_field"],
      [setAnnotation(target("node", "arm"), [""]), "invalid_value"],
      [setAnnotation(target("node", "arm"), ["x".repeat(65)]), "invalid_value"],
      [setAnnotation(target("node", "arm"), [" padded"]), "invalid_value"],
      [setAnnotation(target("node", "arm"), ["tab\there"]), "invalid_value"],
      [setAnnotation(target("node", "arm"), ["socket", "socket"]), "invalid_value"],
      [removeAnnotation(target("mask", "missing")), "dangling_reference"],
    ];
    for (const [operation, code] of cases) {
      const rejected = await refusal(0, [operation]);
      assert.equal(rejected.error.code, code, JSON.stringify(operation));
      assert.equal(rejected.revision, 0);
    }
    const current = await snapshot();
    assert.equal(current.revision, 0);
    assert.equal(Object.hasOwn(current.document, "annotations"), false);

    // The schema validator is the second line: a whole document carrying an
    // annotation for a missing object is invalid, even outside `animator_patch`.
    const dangling = structuredClone(current.document);
    dangling.annotations = [
      { target: { kind: "node", node: "missing" }, roles: ["socket"] },
    ];
    const rejected = refusalOf(
      await tools.call("animator_apply", {
        base_revision: 0,
        command: { type: "replace_document", document: dangling },
      }),
    );
    assert.equal(rejected.error.code, "invalid_document");
    assert.equal((await snapshot()).revision, 0);
  });

  test("deleting an annotated object drops its annotation in the same patch", async () => {
    assert.equal(
      (await patch(0, [
        setAnnotation(target("node", "arm"), ["socket"]),
        setAnnotation(target("slot", "body_slot"), ["socket"]),
        setAnnotation(target("clip", "aim_cycle"), ["contact"]),
      ])).ok,
      true,
    );
    const applied = await patch(1, [
      { op: "delete", kind: "slot", id: "body_slot" },
      { op: "delete", kind: "clip", id: "aim_cycle" },
    ]);
    assert.equal(applied.ok, true);
    const stored = (await snapshot()).document.annotations;
    assert.deepEqual(stored.map((entry) => entry.target), [{ kind: "node", node: "arm" }]);
    const page = await select({ kinds: ["annotation"] });
    assert.deepEqual(page.targets.map((entry) => entry.target.kind), ["node"]);
  });

  test("clearing or removing the last annotation drops the list entirely", async () => {
    assert.equal(
      (await patch(0, [setAnnotation(target("pose", "rest"), ["rest_pose"])])).ok,
      true,
    );
    assert.equal((await snapshot()).document.annotations.length, 1);
    assert.equal((await patch(1, [setAnnotation(target("pose", "rest"), [], [])])).ok, true);
    assert.equal(
      Object.hasOwn((await snapshot()).document, "annotations"),
      false,
      "an empty annotation removes the entry and the empty list",
    );

    assert.equal(
      (await patch(2, [setAnnotation(target("layer", "base"), ["paint"])])).ok,
      true,
    );
    assert.equal((await patch(3, [removeAnnotation(target("layer", "base"))])).ok, true);
    assert.equal(Object.hasOwn((await snapshot()).document, "annotations"), false);
    assert.equal((await select({ kinds: ["annotation"] })).counts.annotation, 0);
  });

  test("a patch is atomic across annotation and structural operations", async () => {
    const original = (await snapshot()).document;
    const rejected = await refusal(0, [
      setAnnotation(target("node", "arm"), ["socket"]),
      { op: "create", kind: "node", value: { id: "arm" } },
    ]);
    assert.equal(rejected.error.code, "duplicate_id");
    const current = await snapshot();
    assert.equal(current.revision, 0);
    assert.deepEqual(current.document, original);
    assert.equal((await select({ kinds: ["annotation"] })).counts.annotation, 0);
  });

  test("undo and redo replay annotation writes and removals as one step", async () => {
    const original = (await snapshot()).document;
    assert.equal(
      (await patch(0, [
        setAnnotation(target("node", "arm"), ["socket"], ["upper_body"]),
        setAnnotation(target("event", "footstep", "aim_cycle"), ["contact"]),
      ])).ok,
      true,
    );
    const written = (await snapshot()).document;
    assert.equal(written.annotations.length, 2);

    assert.deepEqual(envelopeOf(await tools.call("animator_undo", { base_revision: 1 })), {
      ok: true,
      revision: 2,
    });
    assert.deepEqual((await snapshot()).document, original, "undo drops both annotations");
    assert.equal((await select({ kinds: ["annotation"] })).counts.annotation, 0);

    assert.deepEqual(envelopeOf(await tools.call("animator_redo", { base_revision: 2 })), {
      ok: true,
      revision: 3,
    });
    assert.deepEqual((await snapshot()).document, written, "redo replays the whole edit");

    assert.equal(
      (await patch(3, [removeAnnotation(target("event", "footstep", "aim_cycle"))])).ok,
      true,
    );
    assert.deepEqual(
      (await select({ kinds: ["annotation"] })).targets.map((entry) => entry.id),
      ["arm"],
    );
    assert.equal((await tools.call("animator_undo", { base_revision: 4 })).isError, false);
    assert.deepEqual((await snapshot()).document, written, "undo restores the removed annotation");
  });
});
