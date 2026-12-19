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
  MAX_TARGET_PAGE_BYTES,
  SELECT_KINDS,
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

const largeDocument = (nodeCount) => {
  const doc = tinyDocument();
  const transform = () => ({
    translation: { x: 1, y: 0 },
    rotation_rad: 0,
    scale: { x: 1, y: 1 },
  });
  const nodes = doc.skeleton.nodes;
  for (let index = 0; index < nodeCount; index += 1) {
    nodes.push({
      id: `page_node_${index}`,
      name: `Page Node ${index}`,
      parent: index === 0 ? "root" : `page_node_${index - 1}`,
      rest: transform(),
      local: transform(),
      length: 4,
    });
  }
  return doc;
};

const MESH_SLOT = "slot.thigh";
const MESH_ATTACHMENT = "thigh.mesh";
const MESH_VERTICES = 10;

/**
 * A document with one weighted mesh over two bones.
 *
 * `thigh` weight at vertex `i` is `i / 10` and `shin` is the complement, so a
 * page can assert which vertex each cell belongs to. Locks name bone identity,
 * which is what makes them survive a reordered influence list.
 */
const meshDocument = ({ locks = [{ bone: "thigh", vertices: [2, 3] }], reverse = false } = {}) => {
  const thigh = Array.from({ length: MESH_VERTICES }, (_unused, index) => index / 10);
  const shin = thigh.map((weight) => 1 - weight);
  const influences = [
    { bone: "thigh", weights: thigh },
    { bone: "shin", weights: shin },
  ];
  const kind = {
    kind: "mesh",
    asset: "hero_body",
    vertices: thigh.map(() => ({ x: 0, y: 0 })),
    uvs: thigh.map(() => ({ x: 0, y: 0 })),
    triangles: [],
    bone_influences: reverse ? [...influences].reverse() : influences,
  };
  if (locks.length > 0) kind.bone_weight_locks = locks;
  return {
    schema_version: 2,
    name: "Mesh",
    units: { pixels_per_unit: 1 },
    skeleton: {
      nodes: [
        { id: "thigh", parent: null },
        { id: "shin", parent: "thigh" },
      ],
    },
    slots: [{ id: MESH_SLOT, bone: "thigh", layer: "body", draw_order: 0 }],
    skins: [
      {
        id: "default",
        slots: [
          {
            slot: MESH_SLOT,
            attachments: [
              { id: MESH_ATTACHMENT, name: "Thigh", pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 }, kind },
              { id: "thigh.art", name: "Art", pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 }, kind: { kind: "rect", size: { x: 1, y: 1 } } },
            ],
          },
        ],
      },
    ],
    default_skin: "default",
    layers: [{ id: "body", visible: true, locked: false, mask: null }],
    clips: [],
    poses: [],
  };
};

const pageIndices = (page) => page.mesh.vertices.map((vertex) => vertex.index);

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
    assert.equal(typeof result.next_cursor, "string");
  });

  test("a large rig pages completely without duplicates or omissions", () => {
    const doc = largeDocument(1200);
    const expected = doc.skeleton.nodes.map((node) => node.id);
    const revision = 11;
    const readAll = () => {
      const ids = [];
      const pages = [];
      let cursor = null;
      for (;;) {
        const query = { kinds: ["node"], limit: 50 };
        if (cursor !== null) query.cursor = cursor;
        const page = selectTargets(doc, query, { revision });
        pages.push(page);
        assert.ok(page.returned <= 50);
        assert.equal(page.counts.node, expected.length);
        ids.push(...page.targets.map((target) => target.id));
        if (page.next_cursor === null) {
          assert.equal(page.truncated, false);
          break;
        }
        assert.equal(page.truncated, true);
        cursor = page.next_cursor;
      }
      return { ids, pages };
    };

    const first = readAll();
    const second = readAll();
    assert.deepEqual(first.ids, expected);
    assert.equal(new Set(first.ids).size, expected.length);
    assert.deepEqual(
      first.pages.map((page) => page.targets.map((target) => target.id)),
      second.pages.map((page) => page.targets.map((target) => target.id)),
    );
    for (const page of first.pages) {
      assert.ok(JSON.stringify(page.targets).length <= MAX_TARGET_PAGE_BYTES);
    }
  });

  test("the serialized page budget narrows a page of long targets", () => {
    const doc = largeDocument(40);
    for (const node of doc.skeleton.nodes) node.name = `${node.id}.${"x".repeat(2000)}`;
    const ids = [];
    let cursor = null;
    let pages = 0;
    for (;;) {
      const query = { kinds: ["node"], limit: MAX_TARGET_LIMIT };
      if (cursor !== null) query.cursor = cursor;
      const page = selectTargets(doc, query, { revision: 3 });
      pages += 1;
      assert.ok(page.returned < MAX_TARGET_LIMIT, "the byte budget must narrow this page");
      assert.ok(JSON.stringify(page.targets).length <= MAX_TARGET_PAGE_BYTES);
      ids.push(...page.targets.map((target) => target.id));
      if (page.next_cursor === null) break;
      cursor = page.next_cursor;
    }
    assert.ok(pages > 1);
    assert.deepEqual(ids, doc.skeleton.nodes.map((node) => node.id));
  });

  test("invalid, stale and revision-bound cursors are refused", () => {
    const doc = largeDocument(30);
    const first = selectTargets(doc, { kinds: ["node"], limit: 10 }, { revision: 4 });
    assert.equal(typeof first.next_cursor, "string");

    assert.equal(
      codeOf(() => selectTargets(doc, { kinds: ["node"], cursor: "not a cursor" }, { revision: 4 })),
      "invalid_cursor",
    );
    assert.equal(
      codeOf(() => selectTargets(doc, { kinds: ["node"], cursor: "bm90LWEtY3Vyc29y" }, { revision: 4 })),
      "invalid_cursor",
    );
    assert.equal(
      codeOf(() =>
        selectTargets(doc, { kinds: ["node"], cursor: first.next_cursor }, { revision: 5 }),
      ),
      "stale_cursor",
    );

    const changed = clone(doc);
    const last = first.targets[first.targets.length - 1].id;
    changed.skeleton.nodes = changed.skeleton.nodes.filter((node) => node.id !== last);
    assert.equal(
      codeOf(() =>
        selectTargets(changed, { kinds: ["node"], cursor: first.next_cursor }, { revision: 4 }),
      ),
      "stale_cursor",
    );

    const clipPage = selectTargets(doc, { kinds: ["node"], limit: 1 }, { revision: 4 });
    assert.equal(
      codeOf(() =>
        selectTargets(doc, { kinds: ["clip"], cursor: clipPage.next_cursor }, { revision: 4 }),
      ),
      "invalid_cursor",
    );
    const addressedIds = doc.skeleton.nodes.slice(0, 5).map((node) => node.id);
    const addressed = selectTargets(
      doc,
      { kinds: ["node"], ids: addressedIds, limit: 2 },
      { revision: 4 },
    );
    assert.deepEqual(addressed.targets.map((target) => target.id), addressedIds.slice(0, 2));
    assert.equal(typeof addressed.next_cursor, "string");
    const addressedRest = selectTargets(
      doc,
      { kinds: ["node"], ids: addressedIds, limit: 2, cursor: addressed.next_cursor },
      { revision: 4 },
    );
    assert.deepEqual(addressedRest.targets.map((target) => target.id), addressedIds.slice(2, 4));
    assert.equal(typeof addressedRest.next_cursor, "string");
    assert.equal(
      codeOf(() => selectTargets(doc, { attachment: MESH_ATTACHMENT, cursor: first.next_cursor })),
      "invalid_argument",
    );
  });

  test("a filtered annotation read pages without gaps and refuses stale cursors", () => {
    assert.equal(MAX_TARGET_PAGE_BYTES, 64 * 1024);
    const doc = largeDocument(1200);
    const longRole = `socket_${"r".repeat(57)}`;
    const longTag = `rig_${"t".repeat(60)}`;
    doc.annotations = doc.skeleton.nodes.map((node, index) => ({
      target: { kind: "node", node: node.id },
      roles: [index % 4 === 0 ? "socket" : "prop", longRole],
      tags: [longTag],
    }));
    const expected = doc.skeleton.nodes
      .filter((_node, index) => index % 4 === 0)
      .map((node) => node.id)
      .sort();
    const propCount = doc.skeleton.nodes.length - expected.length;
    const revision = 7;

    const readAll = () => {
      const ids = [];
      let cursor = null;
      let pages = 0;
      for (;;) {
        const query = { kinds: ["annotation"], role: "socket", tag: longTag, limit: MAX_TARGET_LIMIT };
        if (cursor !== null) query.cursor = cursor;
        const page = selectTargets(doc, query, { revision });
        pages += 1;
        assert.equal(page.counts.annotation, expected.length);
        assert.ok(JSON.stringify(page.targets).length <= MAX_TARGET_PAGE_BYTES);
        ids.push(...page.targets.map((target) => target.id));
        if (page.next_cursor === null) {
          assert.equal(page.truncated, false);
          break;
        }
        assert.equal(page.truncated, true);
        cursor = page.next_cursor;
      }
      return { ids, pages };
    };

    const first = readAll();
    assert.ok(first.pages > 1, "the annotation page must be narrowed by bytes or limit");
    assert.deepEqual(first.ids, expected);
    assert.equal(new Set(first.ids).size, expected.length);
    assert.deepEqual(readAll().ids, first.ids);

    const broad = selectTargets(doc, { kinds: ["annotation"], limit: MAX_TARGET_LIMIT }, { revision });
    assert.equal(broad.counts.annotation, doc.annotations.length);
    assert.equal(
      selectTargets(doc, { kinds: ["annotation"], role: "prop" }, { revision }).counts.annotation,
      propCount,
    );

    const page = selectTargets(
      doc,
      { kinds: ["annotation"], role: "socket", tag: longTag, limit: 10 },
      { revision },
    );
    const last = page.targets[page.targets.length - 1].id;
    assert.equal(
      codeOf(() =>
        selectTargets(
          doc,
          { kinds: ["annotation"], role: "socket", tag: longTag, cursor: page.next_cursor },
          { revision: revision + 1 },
        ),
      ),
      "stale_cursor",
    );
    const edited = clone(doc);
    edited.annotations = edited.annotations.filter((entry) => entry.target.node !== last);
    assert.equal(
      codeOf(() =>
        selectTargets(
          edited,
          { kinds: ["annotation"], role: "socket", tag: longTag, cursor: page.next_cursor },
          { revision },
        ),
      ),
      "stale_cursor",
    );
    const refiltered = selectTargets(
      edited,
      { kinds: ["annotation"], role: "socket", tag: longTag, limit: 10 },
      { revision },
    );
    assert.equal(refiltered.counts.annotation, expected.length - 1);
  });

  test("prototype keys are refused instead of ignored", () => {
    const doc = tinyDocument();
    const query = JSON.parse('{"__proto__": {"polluted": true}}');
    assert.equal(codeOf(() => selectTargets(doc, query)), "forbidden_key");
    assert.equal({}.polluted, undefined);
  });
});

describe("mesh weight pages", () => {
  test("pages vertices by an ascending cursor and never expands the matrix", () => {
    const doc = meshDocument();
    const first = selectTargets(doc, { attachment: MESH_ATTACHMENT, limit: 3 });
    assert.deepEqual(first.kinds, []);
    assert.deepEqual(first.counts, {});
    assert.deepEqual(first.targets, []);
    assert.equal(first.returned, 3);
    assert.equal(first.truncated, true);
    assert.equal(first.mesh.slot, MESH_SLOT);
    assert.equal(first.mesh.attachment, MESH_ATTACHMENT);
    assert.equal(first.mesh.vertex_count, MESH_VERTICES);
    assert.equal(first.mesh.bone_count, 2);
    assert.deepEqual(pageIndices(first), [0, 1, 2]);
    assert.equal(first.mesh.next_cursor, 3);
    // The same query is answered identically, so a retry resumes in place.
    assert.deepEqual(selectTargets(doc, { attachment: MESH_ATTACHMENT, limit: 3 }), first);

    const indices = [];
    let cursor = 0;
    let pages = 0;
    for (;;) {
      const page = selectTargets(doc, { attachment: MESH_ATTACHMENT, limit: 3, cursor });
      assert.ok(page.returned <= 3);
      indices.push(...pageIndices(page));
      pages += 1;
      if (page.mesh.next_cursor === null) {
        assert.equal(page.truncated, false);
        break;
      }
      assert.equal(page.truncated, true);
      assert.ok(page.mesh.next_cursor > cursor);
      cursor = page.mesh.next_cursor;
    }
    assert.deepEqual(indices, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.equal(pages, 4);
  });

  test("limits stay inside the target caps", () => {
    const doc = meshDocument();
    assert.equal(
      codeOf(() => selectTargets(doc, { attachment: MESH_ATTACHMENT, limit: 0 })),
      "invalid_value",
    );
    assert.equal(
      codeOf(() =>
        selectTargets(doc, { attachment: MESH_ATTACHMENT, limit: MAX_TARGET_LIMIT + 1 }),
      ),
      "invalid_value",
    );
    const full = selectTargets(doc, { attachment: MESH_ATTACHMENT, limit: MAX_TARGET_LIMIT });
    assert.equal(full.returned, MESH_VERTICES);
    assert.equal(full.truncated, false);
    assert.equal(full.mesh.next_cursor, null);
  });

  test("an explicit vertex filter pages deterministically in ascending order", () => {
    const doc = meshDocument();
    const first = selectTargets(doc, {
      slot: MESH_SLOT,
      attachment: MESH_ATTACHMENT,
      vertices: [9, 1, 5],
      limit: 2,
    });
    assert.deepEqual(pageIndices(first), [1, 5]);
    assert.equal(first.truncated, true);
    assert.equal(first.mesh.next_cursor, 6);
    assert.deepEqual(
      first.mesh.vertices[0].weights.map((cell) => cell.bone),
      ["thigh", "shin"],
    );
    assert.equal(first.mesh.vertices[0].weights[0].weight, 0.1);
    assert.equal(first.mesh.vertices[0].weights[1].weight, 0.9);

    const second = selectTargets(doc, {
      slot: MESH_SLOT,
      attachment: MESH_ATTACHMENT,
      vertices: [9, 1, 5],
      limit: 2,
      cursor: first.mesh.next_cursor,
    });
    assert.deepEqual(pageIndices(second), [9]);
    assert.equal(second.truncated, false);
    assert.equal(second.mesh.next_cursor, null);
    // A cursor past every requested vertex is an empty completed page.
    const empty = selectTargets(doc, {
      attachment: MESH_ATTACHMENT,
      vertices: [1, 5],
      cursor: 6,
    });
    assert.deepEqual(empty.mesh.vertices, []);
    assert.equal(empty.returned, 0);
    assert.equal(empty.truncated, false);
    assert.equal(empty.mesh.next_cursor, null);
  });

  test("attachment and slot are resolved, not guessed", () => {
    const doc = meshDocument();
    assert.equal(
      codeOf(() => selectTargets(doc, { attachment: "missing.mesh" })),
      "not_found",
    );
    assert.equal(
      codeOf(() => selectTargets(doc, { slot: MESH_SLOT, attachment: "thigh.art" })),
      "invalid_value",
    );
    assert.equal(
      codeOf(() => selectTargets(doc, { slot: "slot.arm", attachment: MESH_ATTACHMENT })),
      "not_found",
    );
    const duplicate = meshDocument();
    duplicate.skins[0].slots[0].attachments.push({
      id: MESH_ATTACHMENT,
      pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
      kind: duplicate.skins[0].slots[0].attachments[0].kind,
    });
    assert.equal(codeOf(() => selectTargets(duplicate, { attachment: MESH_ATTACHMENT })), "ambiguous_id");
    assert.equal(
      codeOf(() => selectTargets(doc, { slot: MESH_SLOT, attachment: MESH_ATTACHMENT, kinds: ["slot"] })),
      "invalid_argument",
    );
  });

  test("malformed mesh filters are refused before any page is built", () => {
    const doc = meshDocument();
    const invalid = [
      { slot: MESH_SLOT },
      { attachment: 7 },
      { attachment: MESH_ATTACHMENT, vertices: [] },
      { attachment: MESH_ATTACHMENT, vertices: [1.5] },
      { attachment: MESH_ATTACHMENT, vertices: [-1] },
      { attachment: MESH_ATTACHMENT, vertices: [1, 1] },
      { attachment: MESH_ATTACHMENT, vertices: [MESH_VERTICES] },
      { attachment: MESH_ATTACHMENT, vertices: Array.from({ length: MAX_TARGET_LIMIT + 1 }, (_v, index) => index) },
      { attachment: MESH_ATTACHMENT, cursor: -1 },
      { attachment: MESH_ATTACHMENT, cursor: 1.5 },
    ];
    for (const query of invalid) {
      assert.ok(
        ["invalid_argument", "invalid_value"].includes(codeOf(() => selectTargets(doc, query))),
        JSON.stringify(query),
      );
    }
    assert.equal(
      codeOf(() => selectTargets(doc, { attachment: MESH_ATTACHMENT, cursor: "2" })),
      "invalid_argument",
    );
    assert.equal(
      codeOf(() => selectTargets(doc, { attachment: MESH_ATTACHMENT, ids: [MESH_ATTACHMENT] })),
      "invalid_argument",
    );
  });

  test("persistent lock flags follow the bone identity and vertex", () => {
    const doc = meshDocument();
    const page = selectTargets(doc, { attachment: MESH_ATTACHMENT, limit: MESH_VERTICES });
    assert.equal(page.mesh.locked_cell_count, 2);
    const flags = (result) =>
      Object.fromEntries(
        result.mesh.vertices.map((vertex) => [
          vertex.index,
          Object.fromEntries(vertex.weights.map((cell) => [cell.bone, cell.locked])),
        ]),
      );
    const expected = flags(page);
    assert.deepEqual(expected[2], { thigh: true, shin: false });
    assert.deepEqual(expected[3], { thigh: true, shin: false });
    assert.deepEqual(expected[0], { thigh: false, shin: false });
    assert.deepEqual(expected[9], { thigh: false, shin: false });

    const reordered = selectTargets(meshDocument({ reverse: true }), {
      attachment: MESH_ATTACHMENT,
      limit: MESH_VERTICES,
    });
    assert.deepEqual(flags(reordered), expected);

    const unlocked = selectTargets(meshDocument({ locks: [] }), { attachment: MESH_ATTACHMENT });
    assert.equal(unlocked.mesh.locked_cell_count, 0);
    assert.equal(
      unlocked.mesh.vertices.every((vertex) => vertex.weights.every((cell) => cell.locked === false)),
      true,
    );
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

  test("multiple node pose targets apply atomically and roll back a late refusal", () => {
    const doc = tinyDocument();
    const before = clone(doc);
    const rootPose = {
      translation: { x: 3, y: -2 },
      rotation_rad: 0.25,
      scale: { x: 1, y: 1 },
    };
    const armPose = {
      translation: { x: 14, y: 6 },
      rotation_rad: -0.5,
      scale: { x: 1.5, y: 0.75 },
    };
    const result = patchTargets(doc, [
      { op: "update", kind: "node", id: "root", fields: { local: rootPose } },
      { op: "update", kind: "node", id: "arm", fields: { local: armPose } },
    ]);
    assert.deepEqual(doc, before);
    assert.deepEqual(result.applied, [
      { index: 0, op: "update", kind: "node", id: "root" },
      { index: 1, op: "update", kind: "node", id: "arm" },
    ]);
    assert.deepEqual(result.document.skeleton.nodes[0].local, rootPose);
    assert.deepEqual(result.document.skeleton.nodes[1].local, armPose);

    // The first valid target must not leak when a later target is unknown.
    assert.equal(
      codeOf(() =>
        patchTargets(doc, [
          { op: "update", kind: "node", id: "root", fields: { local: rootPose } },
          { op: "update", kind: "node", id: "missing", fields: { local: armPose } },
        ]),
      ),
      "not_found",
    );
    assert.deepEqual(doc, before);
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

  test("node transforms carry optional shear and omit the identity slant", () => {
    const doc = tinyDocument();
    const rest = {
      translation: { x: 10, y: 0 },
      rotation_rad: 0,
      scale: { x: 1, y: 1 },
      shear: { x: 0.2, y: -0.1 },
    };
    const sheared = patchTargets(doc, [
      { op: "update", kind: "node", id: "arm", fields: { rest } },
    ]);
    assert.deepEqual(sheared.document.skeleton.nodes[1].rest.shear, { x: 0.2, y: -0.1 });
    assert.deepEqual(sheared.document.skeleton.nodes[1].local, doc.skeleton.nodes[1].local);

    const read = selectTargets(sheared.document, { kinds: ["node"], ids: ["arm"] });
    assert.deepEqual(read.targets[0].rest.shear, { x: 0.2, y: -0.1 });

    const identity = patchTargets(doc, [
      {
        op: "update",
        kind: "node",
        id: "arm",
        fields: { rest: { ...rest, shear: { x: 0, y: 0 } } },
      },
    ]);
    assert.equal(Object.hasOwn(identity.document.skeleton.nodes[1].rest, "shear"), false);

    assert.equal(
      codeOf(() =>
        patchTargets(doc, [
          {
            op: "update",
            kind: "node",
            id: "arm",
            fields: { rest: { ...rest, shear: { x: Number.NaN, y: 0 } } },
          },
        ]),
      ),
      "invalid_argument",
    );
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
    // A clip color track keeps the slot addressable too.
    const doc3 = tinyDocument();
    doc3.clips[0].color_tracks = [{ slot: "slot.arm", color: { r: 1, g: 1, b: 1, a: 1 } }];
    assert.equal(
      codeOf(() => patchTargets(doc3, [{ op: "delete", kind: "slot", id: "slot.arm" }])),
      "slot_in_use",
    );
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
    assert.equal(SELECT_TARGETS_INPUT_SCHEMA.$defs.targetKind.enum.length, SELECT_KINDS.length);
    assert.equal(SELECT_TARGETS_INPUT_SCHEMA.additionalProperties, false);
    assert.deepEqual(Object.keys(SELECT_TARGETS_INPUT_SCHEMA.properties), [
      "kinds",
      "ids",
      "clip",
      "limit",
      "role",
      "tag",
      "slot",
      "asset",
      "attachment",
      "vertices",
      "cursor",
    ]);
    assert.equal(SELECT_TARGETS_INPUT_SCHEMA.properties.vertices.maxItems, MAX_TARGET_LIMIT);
    assert.equal(SELECT_TARGETS_INPUT_SCHEMA.properties.vertices.items.minimum, 0);
    assert.equal(SELECT_TARGETS_INPUT_SCHEMA.properties.cursor.oneOf[0].minimum, 0);
    assert.equal(SELECT_TARGETS_INPUT_SCHEMA.properties.cursor.oneOf[0].type, "integer");
    assert.equal(SELECT_TARGETS_INPUT_SCHEMA.properties.cursor.oneOf[1].type, "string");
    assert.equal(PATCH_TARGETS_INPUT_SCHEMA.required[0], "operations");
    assert.equal(PATCH_TARGETS_INPUT_SCHEMA.properties.operations.maxItems, 256);
    const cases = PATCH_TARGETS_INPUT_SCHEMA.properties.operations.items.oneOf;
    const labels = cases.map((entry) => entry.title);
    assert.deepEqual(labels, [
      "create node",
      "create clip",
      "create slot",
      "create layer",
      "create clip mask",
      "create attachment",
      "create clip event",
      "update node",
      "update clip",
      "update slot",
      "update layer",
      "update clip mask",
      "update attachment",
      "update clip event",
      "delete node",
      "delete clip",
      "delete slot",
      "delete layer",
      "delete clip mask",
      "delete event",
      "build skeleton",
      "set object annotation",
      "remove object annotation",
      "set slot order",
      "duplicate clip",
    ]);
    for (const entry of cases) {
      assert.equal(entry.additionalProperties, false);
      assert.ok(entry.required.includes("op"));
      if (entry.properties.op.const.endsWith("_annotation")) {
        assert.ok(entry.required.includes("target"));
        assert.equal(Object.hasOwn(entry.properties, "kind"), false);
      } else if (entry.properties.op.const === "build_skeleton") {
        assert.deepEqual(entry.required, ["op", "anchors", "links"]);
        assert.equal(Object.hasOwn(entry.properties, "kind"), false);
      } else if (entry.properties.op.const === "set_slot_order") {
        assert.deepEqual(entry.required, ["op", "order"]);
        assert.equal(Object.hasOwn(entry.properties, "kind"), false);
      } else {
        assert.ok(entry.required.includes("kind"));
      }
    }
    const build = cases.find((entry) => entry.properties.op.const === "build_skeleton");
    const buildDefs = PATCH_TARGETS_INPUT_SCHEMA.$defs;
    assert.equal(build.properties.anchors.minItems, 1);
    assert.equal(build.properties.anchors.maxItems, 256);
    assert.equal(build.properties.links.maxItems, 256);
    assert.equal(buildDefs.anchor.additionalProperties, false);
    assert.deepEqual(buildDefs.anchor.required, ["id", "x", "y"]);
    assert.equal(buildDefs.link.additionalProperties, false);
    assert.deepEqual(buildDefs.link.required, ["parent", "child"]);
    assert.ok(TARGETS_SCHEMA_FRAGMENTS.errors.includes("id_rename"));
    assert.deepEqual(TARGETS_SCHEMA_FRAGMENTS.objectKinds, TARGETS_SCHEMA_FRAGMENTS.$defs.objectKind.enum);
    assert.deepEqual(TARGETS_SCHEMA_FRAGMENTS.$defs, PATCH_TARGETS_INPUT_SCHEMA.$defs);
  });
});

describe("targeted editing through the real document store", () => {
  let server;

  before(async () => {
    const { createStandalone } = await import("../standalone.mjs");
    const { composeTargets } = await import("../server.mjs");
    server = composeTargets(await createStandalone());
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

  test("a large rig pages through the real store without duplicates or omissions", async () => {
    const original = await snapshot();
    const large = clone(original.document);
    const nodes = large.skeleton.nodes;
    const anchor = nodes[nodes.length - 1].id;
    for (let index = 0; index < 900; index += 1) {
      nodes.push({
        id: `page_store_node_${index}`,
        name: `Page Store Node ${index}`,
        parent: index === 0 ? anchor : `page_store_node_${index - 1}`,
        rest: { translation: { x: 1, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
        local: { translation: { x: 1, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
        length: 4,
      });
    }

    const applied = JSON.parse(
      (
        await server.call("animator_apply", {
          base_revision: original.revision,
          command: { type: "replace_document", document: large },
        })
      ).content[0].text,
    );
    assert.equal(applied.ok, true, JSON.stringify(applied));
    const revision = applied.revision;

    try {
      const expected = nodes.map((node) => node.id);
      const ids = [];
      let cursor = null;
      let pages = 0;
      for (;;) {
        const args = { kinds: ["node"], limit: 64, base_revision: revision };
        if (cursor !== null) args.cursor = cursor;
        const result = await server.call("animator_select", args);
        const text = result.content[0].text;
        assert.ok(
          Buffer.byteLength(text, "utf8") < MAX_TARGET_PAGE_BYTES + 2048,
          `page was ${Buffer.byteLength(text, "utf8")} bytes`,
        );
        const body = JSON.parse(text);
        assert.equal(body.ok, true, text);
        assert.equal(body.revision, revision);
        assert.ok(body.returned <= 64);
        ids.push(...body.targets.map((target) => target.id));
        pages += 1;
        if (body.next_cursor === null) {
          assert.equal(body.truncated, false);
          break;
        }
        assert.equal(body.truncated, true);
        cursor = body.next_cursor;
      }
      assert.deepEqual(ids, expected);
      assert.equal(new Set(ids).size, expected.length);
      assert.ok(pages > 2);

      const first = await server.call("animator_select", {
        kinds: ["node"],
        limit: 5,
        base_revision: revision,
      });
      const firstBody = JSON.parse(first.content[0].text);
      const touchedId = firstBody.targets[firstBody.targets.length - 1].id;
      const changed = clone(large);
      changed.skeleton.nodes.find((node) => node.id === touchedId).name = "Renamed Page Node";
      const reapplied = JSON.parse(
        (
          await server.call("animator_apply", {
            base_revision: revision,
            command: { type: "replace_document", document: changed },
          })
        ).content[0].text,
      );
      assert.equal(reapplied.ok, true, JSON.stringify(reapplied));
      const stale = await server.call("animator_select", {
        kinds: ["node"],
        base_revision: reapplied.revision,
        cursor: firstBody.next_cursor,
      });
      const staleBody = JSON.parse(stale.content[0].text);
      assert.equal(staleBody.ok, false);
      assert.equal(staleBody.error.code, "stale_cursor");
    } finally {
      const current = await snapshot();
      const restored = JSON.parse(
        (
          await server.call("animator_apply", {
            base_revision: current.revision,
            command: { type: "replace_document", document: original.document },
          })
        ).content[0].text,
      );
      assert.equal(restored.ok, true, JSON.stringify(restored));
    }
  });
});
