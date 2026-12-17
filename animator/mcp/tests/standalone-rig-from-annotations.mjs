// Skeleton construction from explicit anchors and links over the real store.
//
// A `build_skeleton` patch operation carries caller-provided rest-space anchor
// coordinates and parent/child links. It never inspects an image or attachment
// geometry: `compileSkeletonAnnotations` turns the annotation into ordinary
// node `create` operations, and `animator_patch` applies the whole operation
// list as one atomic `replace_document` at `base_revision` in both modes.
//
// Run with: node --test animator/mcp/tests/standalone-rig-from-annotations.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, describe, test } from "node:test";
import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";
import { compileSkeletonAnnotations, patchTargets } from "../targets.mjs";
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const fixture = JSON.parse(
  await readFile(join(repoRoot, "animator/crates/schema/tests/fixtures/rig_v2.json"), "utf8"),
);
const document = () => structuredClone(fixture);
const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
const refusalOf = (result) => {
  assert.equal(result.isError, true, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
const build = (anchors, links) => ({ op: "build_skeleton", anchors, links });
const branching = () =>
  build(
    [
      { id: "torso", x: 2, y: 0 },
      { id: "arm_a", x: 6, y: 0 },
      { id: "leg_a", x: 2, y: 4 },
    ],
    [
      { parent: "root", child: "torso" },
      { parent: "torso", child: "arm_a" },
      { parent: "torso", child: "leg_a" },
    ],
  );
test("anchors compile to parent-first existing create node operations", () => {
  const doc = document();
  const original = structuredClone(doc);
  const compiled = compileSkeletonAnnotations(doc, {
    anchors: branching().anchors,
    links: branching().links,
  });
  assert.deepEqual(doc, original, "compilation never mutates the document");
  assert.deepEqual(
    compiled.map((operation) => operation.value.id),
    ["torso", "arm_a", "leg_a"],
    "the parent precedes its branching children and siblings keep anchor order",
  );
  for (const operation of compiled) {
    assert.equal(operation.op, "create");
    assert.equal(operation.kind, "node");
  }
  const [torso, arm, leg] = compiled.map((operation) => operation.value);
  assert.equal(torso.parent, "root");
  assert.deepEqual(torso.rest, {
    translation: { x: 2, y: 0 },
    rotation_rad: 0,
    scale: { x: 1, y: 1 },
  });
  assert.notEqual(torso.local, torso.rest);
  assert.deepEqual(torso.local, torso.rest);
  assert.equal(torso.length, 2);
  assert.equal(arm.parent, "torso");
  assert.deepEqual(arm.rest.translation, { x: 4, y: 0 });
  assert.equal(arm.length, 4);
  assert.equal(leg.parent, "torso");
  assert.deepEqual(leg.rest.translation, { x: 0, y: 4 });
  assert.equal(leg.length, 4);
});
test("compilation keeps closed fields and measured anchor and link bounds", () => {
  const doc = document();
  const expectCode = (annotation, code) => {
    assert.throws(
      () => compileSkeletonAnnotations(doc, annotation),
      (error) => error.code === code,
      code,
    );
  };
  expectCode({ anchors: [{ id: "a", x: 1, y: 1 }], links: [], extra: true }, "unknown_field");
  expectCode({ anchors: [{ id: "a", x: 1, y: 1, label: "x" }], links: [] }, "unknown_field");
  expectCode({ anchors: [{ id: "a", x: Number.NaN, y: 1 }], links: [] }, "invalid_argument");
  expectCode(
    {
      anchors: Array.from({ length: 257 }, (_, index) => ({ id: `a${index}`, x: index, y: 0 })),
      links: [],
    },
    "invalid_value",
  );
  const anchors = Array.from({ length: 256 }, (_, index) => ({
    id: `a${index}`,
    x: index,
    y: 0,
  }));
  expectCode(
    {
      anchors,
      links: Array.from({ length: 257 }, () => ({ parent: "root", child: "a0" })),
    },
    "invalid_value",
  );
});
test("an existing rotated parent still places anchors at document coordinates", () => {
  const doc = document();
  doc.skeleton.nodes[0].rest.rotation_rad = Math.PI / 2;
  const compiled = compileSkeletonAnnotations(doc, {
    anchors: [{ id: "tip", x: 0, y: 10 }],
    links: [{ parent: "root", child: "tip" }],
  });
  assert.equal(compiled.length, 1);
  assert.equal(compiled[0].value.parent, "root");
  assert.ok(Math.abs(compiled[0].value.rest.translation.x - 10) < 1e-9);
  assert.ok(Math.abs(compiled[0].value.rest.translation.y) < 1e-9);
  assert.equal(compiled[0].value.length, 10);
});
test("a build patch creates a branching skeleton in one revision", async () => {
  const store = await createStandalone();
  const tools = composeTargets(store);
  try {
    const opened = envelopeOf(
      await tools.call("animator_open", { content: JSON.stringify(document()) }),
    );
    assert.equal(opened.ok, true);
    const originalCount = document().skeleton.nodes.length;
    const applied = envelopeOf(
      await tools.call("animator_patch", {
        base_revision: 0,
        operations: [branching()],
      }),
    );
    assert.equal(applied.ok, true);
    assert.equal(applied.revision, 1);
    assert.equal(applied.applied.length, 1);
    assert.equal(applied.applied[0].op, "build_skeleton");
    assert.equal(applied.applied[0].kind, "node");
    assert.deepEqual(applied.applied[0].created, ["torso", "arm_a", "leg_a"]);
    assert.equal(applied.counts.node, originalCount + 3);
    const selected = envelopeOf(
      await tools.call("animator_select", {
        kinds: ["node"],
        ids: ["torso", "arm_a", "leg_a"],
      }),
    );
    const byId = new Map(selected.targets.map((target) => [target.id, target]));
    assert.equal(byId.get("torso").parent, "root");
    assert.equal(byId.get("arm_a").parent, "torso");
    assert.equal(byId.get("leg_a").parent, "torso");
    assert.equal(byId.get("arm_a").length, 4);
    const snapshot = envelopeOf(
      await tools.call("animator_inspect", { mode: "snapshot" }),
    );
    assert.equal(snapshot.document.skeleton.nodes.length, originalCount + 3);
    const undone = envelopeOf(
      await tools.call("animator_undo", { base_revision: 1 }),
    );
    assert.equal(undone.ok, true);
    const afterUndo = envelopeOf(
      await tools.call("animator_inspect", { mode: "snapshot" }),
    );
    assert.deepEqual(afterUndo.document, document(), "the whole build is one undo step");
  } finally {
    await tools.close();
  }
});
describe("standalone skeleton build refusals", () => {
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
  const attempt = async (baseRevision, operations) =>
    refusalOf(await tools.call("animator_patch", { base_revision: baseRevision, operations }));
  test("invalid links, duplicate anchors and extra roots write nothing", async () => {
    const cases = [
      [
        build([{ id: "a", x: 1, y: 1 }], [{ parent: "missing", child: "a" }]),
        "dangling_reference",
      ],
      [
        build([{ id: "a", x: 1, y: 1 }], [{ parent: "root", child: "missing" }]),
        "dangling_reference",
      ],
      [
        build([{ id: "a", x: 1, y: 1 }], [{ parent: "root", child: "root" }]),
        "invalid_argument",
      ],
      [
        build(
          [{ id: "a", x: 1, y: 1 }],
          [
            { parent: "root", child: "a" },
            { parent: "root", child: "a" },
          ],
        ),
        "invalid_value",
      ],
      [
        build([{ id: "root", x: 1, y: 1 }], [{ parent: "root", child: "root" }]),
        "duplicate_id",
      ],
      [
        build(
          [
            { id: "a", x: 1, y: 1 },
            { id: "a", x: 2, y: 2 },
          ],
          [{ parent: "root", child: "a" }],
        ),
        "duplicate_id",
      ],
      [build([], []), "invalid_value"],
      [build([{ id: "a", x: 1, y: 1 }], []), "invalid_value"],
      [
        build([{ id: "a", x: 1, y: 1, z: 2 }], [{ parent: "root", child: "a" }]),
        "unknown_field",
      ],
      [
        build([{ id: "a", x: 1, y: 1 }], [{ parent: "root", child: "a", extra: 1 }]),
        "unknown_field",
      ],
      [{ op: "build_skeleton", anchors: [{ id: "a", x: 1, y: 1 }] }, "invalid_argument"],
    ];
    for (const [operation, code] of cases) {
      const rejected = await attempt(0, [operation]);
      assert.equal(rejected.error.code, code, JSON.stringify(operation));
      assert.equal(rejected.revision, 0);
    }
    const current = await snapshot();
    assert.equal(current.revision, 0);
    assert.deepEqual(current.document, document());
  });
  test("cycles are refused even when another operation would validate", async () => {
    const cycles = [
      build(
        [
          { id: "a", x: 1, y: 1 },
          { id: "b", x: 2, y: 2 },
        ],
        [
          { parent: "a", child: "b" },
          { parent: "b", child: "a" },
        ],
      ),
      build(
        [
          { id: "a", x: 0, y: 0 },
          { id: "b", x: 1, y: 0 },
          { id: "c", x: 2, y: 0 },
        ],
        [
          { parent: "a", child: "b" },
          { parent: "b", child: "c" },
          { parent: "c", child: "a" },
        ],
      ),
      build(
        [{ id: "a", x: 1, y: 1 }],
        [
          { parent: "root", child: "a" },
          { parent: "a", child: "a" },
        ],
      ),
    ];
    for (const operation of cycles) {
      const rejected = await attempt(0, [{ op: "update", kind: "node", id: "root", fields: { name: "Changed" } }, operation]);
      assert.equal(rejected.error.code, "invalid_value", JSON.stringify(operation));
      assert.match(rejected.error.message, /cycle|itself/i);
      assert.equal(rejected.revision, 0);
    }
    const current = await snapshot();
    assert.equal(current.revision, 0);
    assert.deepEqual(current.document, document());
  });
  test("a failed mixed batch is atomic and a stale revision is refused before writing", async () => {
    const rejected = await attempt(0, [
      branching(),
      { op: "create", kind: "node", value: { id: "root" } },
    ]);
    assert.equal(rejected.error.code, "duplicate_id");
    assert.equal(rejected.revision, 0);
    assert.deepEqual((await snapshot()).document, document());
    const missing = refusalOf(
      await tools.call("animator_select", {
        kinds: ["node"],
        ids: ["torso"],
      }),
    );
    assert.equal(missing.error.code, "not_found");
    const applied = envelopeOf(
      await tools.call("animator_patch", {
        base_revision: 0,
        operations: [
          { op: "set_annotation", target: { kind: "node", id: "root" }, roles: ["anchor"] },
          branching(),
        ],
      }),
    );
    assert.equal(applied.ok, true);
    assert.equal(applied.revision, 1);
    const stale = await attempt(0, [branching()]);
    assert.equal(stale.error.code, "revision_conflict");
    assert.equal(stale.error.expected, 1);
    assert.equal(stale.error.actual, 0);
    assert.equal(stale.revision, 1);
    const current = await snapshot();
    assert.equal(current.revision, 1);
    assert.equal(current.document.annotations[0].roles[0], "anchor");
    assert.equal(current.document.skeleton.nodes.filter((node) => node.id === "torso").length, 1);
  });
});
test("patchTargets compiles the annotation without touching the input document", () => {
  const doc = document();
  const original = structuredClone(doc);
  const result = patchTargets(doc, [branching()]);
  assert.deepEqual(doc, original);
  assert.deepEqual(result.applied, [
    { index: 0, op: "build_skeleton", kind: "node", id: "torso", created: ["torso", "arm_a", "leg_a"] },
  ]);
  assert.deepEqual(
    result.document.skeleton.nodes.slice(-3).map((node) => node.id),
    ["torso", "arm_a", "leg_a"],
  );
});
