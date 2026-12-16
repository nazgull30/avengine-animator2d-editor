// Focused standalone MCP checks for the linked mesh command surface.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store an agent reaches over this surface:
// `animator_apply` routes `create_linked_mesh_attachment` and
// `detach_linked_mesh_attachment` straight into the Rust document store, and
// the composed `animator_select` reads the resulting weights and locks as
// bounded mesh pages.
//
// Coverage:
//
//   1. creation in a second skin of the source's slot, without copied geometry;
//   2. a linked target reporting its canonical source identity, weights and
//      locks through the same page a concrete mesh uses;
//   3. source edits propagating to the link until detaching copies them;
//   4. revision, duplicate-id and unknown-source refusals writing nothing;
//   5. undo restoring the previous document, including its schema version;
//   6. the inspection refusals for a link that does not resolve one hop.
//
// Run with: node --test animator/mcp/tests/standalone-linked-mesh.mjs

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";
import { selectTargets } from "../targets.mjs";

const SLOT = "body";
const SOURCE = "body_mesh";
const LINK = "body_link";
const LINK_ASSET = "hero_body_alt";
const LINK_REGION = [4, 8, 16, 16];
const BONES = ["root", "child"];
// `root = [1, 1, 0.5, 0.5]` and `child = [0, 0, 0.5, 0.5]`, so every vertex
// sums to 1 and a lock on either bone pins a known value.
const SOURCE_WEIGHTS = {
  root: [1, 1, 0.5, 0.5],
  child: [0, 0, 0.5, 0.5],
};
const SOURCE_LOCKS = [{ bone: "root", vertices: [2, 3] }];

const node = (id, parent) => ({
  id,
  name: id === "root" ? "Root" : "Child",
  parent,
  rest: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  local: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
  length: null,
});

/// A schema v2 document: one slot, a four-vertex weighted source mesh in the
/// `default` skin and a second `alt` skin with no slot entries yet.
const document = () => ({
  schema_version: 2,
  name: "linked_mesh_mcp",
  units: { pixels_per_unit: 1 },
  skeleton: { nodes: [node("root", null), node("child", "root")] },
  slots: [
    {
      id: SLOT,
      name: "Body",
      bone: "root",
      layer: "base",
      default_attachment: null,
      draw_order: 0,
    },
  ],
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [
        {
          slot: SLOT,
          attachments: [
            {
              id: SOURCE,
              name: "Body Mesh",
              pivot: { offset: { x: 1, y: 2 }, rotation_rad: 0 },
              kind: {
                kind: "mesh",
                asset: "hero_body",
                vertices: [
                  { x: 0, y: 0 },
                  { x: 1, y: 0 },
                  { x: 1, y: 1 },
                  { x: 0, y: 1 },
                ],
                uvs: [
                  { x: 0, y: 0 },
                  { x: 1, y: 0 },
                  { x: 1, y: 1 },
                  { x: 0, y: 1 },
                ],
                triangles: [
                  [0, 1, 2],
                  [0, 2, 3],
                ],
                bone_influences: BONES.map((bone) => ({
                  bone,
                  weights: SOURCE_WEIGHTS[bone],
                })),
                bone_weight_locks: SOURCE_LOCKS,
              },
            },
          ],
        },
      ],
    },
    { id: "alt", name: "Alt", slots: [] },
  ],
  default_skin: "default",
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
});

const createCommand = (overrides = {}) => ({
  type: "create_linked_mesh_attachment",
  source: SOURCE,
  skin: "alt",
  id: LINK,
  name: "Body Link",
  asset: LINK_ASSET,
  region: LINK_REGION,
  ...overrides,
});

const envelopeOf = (result) => JSON.parse(result.content[0].text);

const attachmentOf = (document, skin, slot, id) =>
  document.skins
    .find((entry) => entry.id === skin)
    .slots.find((group) => group.slot === slot)
    .attachments.find((entry) => entry.id === id);

const weightsOf = (mesh, bone) =>
  mesh.vertices.map(
    (vertex) => vertex.weights.find((cell) => cell.bone === bone).weight,
  );

const locksOf = (mesh, bone) =>
  mesh.vertices.map(
    (vertex) => vertex.weights.find((cell) => cell.bone === bone).locked,
  );

describe("standalone linked mesh commands", () => {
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
    const opened = envelopeOf(await tools.call("animator_open", { content: JSON.stringify(document()) }));
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
  });

  const snapshot = async () => {
    const result = await tools.call("animator_inspect", { mode: "snapshot" });
    assert.equal(result.isError, false);
    return envelopeOf(result);
  };

  const apply = async (baseRevision, command) =>
    envelopeOf(await tools.call("animator_apply", { base_revision: baseRevision, command }));

  /// One bounded mesh weight page through the composed select tool.
  const page = async (args) => {
    const result = await tools.call("animator_select", args);
    assert.equal(result.isError, false, result.content[0].text);
    return envelopeOf(result);
  };

  test("creation adds a link to a second skin of the source's slot", async () => {
    const before = await snapshot();
    assert.equal(before.document.schema_version, 2);

    const created = await apply(0, createCommand());
    assert.deepEqual(created, { ok: true, revision: 1 });

    const after = await snapshot();
    // A link needs schema v3, and the upgrade lands in the same revision.
    assert.equal(after.document.schema_version, 3);
    assert.equal(after.document.skins[1].slots.length, 1);
    const link = attachmentOf(after.document, "alt", SLOT, LINK);
    assert.equal(link.name, "Body Link");
    // An omitted pivot defaults to the source pivot, so the two skins draw the
    // same geometry at the same place.
    assert.deepEqual(link.pivot, attachmentOf(before.document, "default", SLOT, SOURCE).pivot);
    assert.deepEqual(link.kind, {
      kind: "linked_mesh",
      source: SOURCE,
      asset: LINK_ASSET,
      region: LINK_REGION,
    });
    // The link copied no geometry: the source still owns the only vertices.
    const source = attachmentOf(after.document, "default", SLOT, SOURCE);
    assert.equal(source.kind.vertices.length, 4);
    assert.equal(Object.hasOwn(link.kind, "vertices"), false);
  });

  test("a linked target reports the canonical source weights and locks", async () => {
    assert.deepEqual(await apply(0, createCommand()), { ok: true, revision: 1 });

    const sourcePage = await page({ attachment: SOURCE, slot: SLOT });
    assert.equal(sourcePage.mesh.linked, false);
    assert.equal(sourcePage.mesh.source, null);
    assert.equal(sourcePage.mesh.vertex_count, 4);
    assert.equal(sourcePage.mesh.bone_count, 2);
    assert.equal(sourcePage.mesh.locked_cell_count, 2);
    assert.deepEqual(weightsOf(sourcePage.mesh, "root"), SOURCE_WEIGHTS.root);
    assert.deepEqual(locksOf(sourcePage.mesh, "root"), [false, false, true, true]);

    const linkPage = await page({ attachment: LINK, slot: SLOT });
    assert.equal(linkPage.mesh.slot, SLOT);
    assert.equal(linkPage.mesh.attachment, LINK);
    // The page names the weight owner without confusing it with the link.
    assert.equal(linkPage.mesh.linked, true);
    assert.equal(linkPage.mesh.source, SOURCE);
    assert.equal(linkPage.mesh.vertex_count, sourcePage.mesh.vertex_count);
    assert.equal(linkPage.mesh.bone_count, sourcePage.mesh.bone_count);
    assert.equal(linkPage.mesh.locked_cell_count, sourcePage.mesh.locked_cell_count);
    for (const bone of BONES) {
      assert.deepEqual(weightsOf(linkPage.mesh, bone), weightsOf(sourcePage.mesh, bone), bone);
      assert.deepEqual(locksOf(linkPage.mesh, bone), locksOf(sourcePage.mesh, bone), bone);
    }

    // A link page stays bounded and paged by vertex cursor like any mesh page.
    const first = await page({ attachment: LINK, slot: SLOT, limit: 1 });
    assert.deepEqual(first.mesh.vertices.map((vertex) => vertex.index), [0]);
    assert.equal(first.mesh.vertices.length * first.mesh.bone_count <= 8192, true);
    assert.equal(first.truncated, true);
    assert.equal(first.mesh.next_cursor, 1);
    const second = await page({
      attachment: LINK,
      slot: SLOT,
      limit: 1,
      cursor: first.mesh.next_cursor,
    });
    assert.deepEqual(second.mesh.vertices.map((vertex) => vertex.index), [1]);
    // Vertex filters apply to the shared geometry, so an out-of-range index is
    // refused against the source vertex count.
    const refused = await tools.call("animator_select", {
      attachment: LINK,
      slot: SLOT,
      vertices: [4],
    });
    assert.equal(refused.isError, true);
    assert.equal(envelopeOf(refused).error.details.vertex_count, 4);
  });

  test("source edits propagate to the link until detaching copies them", async () => {
    assert.deepEqual(await apply(0, createCommand()), { ok: true, revision: 1 });

    // Pin `child` at vertex 0 and move an unlocked vertex of the source.
    assert.deepEqual(
      await apply(1, {
        type: "set_mesh_weight_locks",
        slot: SLOT,
        attachment: SOURCE,
        locks: [...SOURCE_LOCKS, { bone: "child", vertices: [0] }],
      }),
      { ok: true, revision: 2 },
    );
    assert.deepEqual(
      await apply(2, {
        type: "set_mesh_vertex_weights",
        slot: SLOT,
        attachment: SOURCE,
        vertices: [1],
        bone_influences: [
          { bone: "root", weights: [0.25] },
          { bone: "child", weights: [0.75] },
        ],
      }),
      { ok: true, revision: 3 },
    );

    const linked = await page({ attachment: LINK, slot: SLOT });
    assert.deepEqual(weightsOf(linked.mesh, "root"), [1, 0.25, 0.5, 0.5]);
    assert.deepEqual(weightsOf(linked.mesh, "child"), [0, 0.75, 0.5, 0.5]);
    assert.deepEqual(locksOf(linked.mesh, "child"), [true, false, false, false]);
    assert.equal(linked.mesh.locked_cell_count, 3);

    // Detaching copies the shared geometry, weights and locks in one revision.
    assert.deepEqual(
      await apply(3, { type: "detach_linked_mesh_attachment", slot: SLOT, attachment: LINK }),
      { ok: true, revision: 4 },
    );
    const detached = await snapshot();
    assert.equal(detached.document.schema_version, 3);
    const kind = attachmentOf(detached.document, "alt", SLOT, LINK).kind;
    assert.equal(kind.kind, "mesh");
    // The attachment keeps its own identity, texture, region and pivot.
    const linkAttachment = attachmentOf(detached.document, "alt", SLOT, LINK);
    assert.equal(linkAttachment.name, "Body Link");
    assert.equal(kind.asset, LINK_ASSET);
    assert.deepEqual(kind.region, LINK_REGION);
    assert.deepEqual(kind.bone_influences, [
      { bone: "root", weights: [1, 0.25, 0.5, 0.5] },
      { bone: "child", weights: [0, 0.75, 0.5, 0.5] },
    ]);
    assert.deepEqual(kind.bone_weight_locks, [
      { bone: "root", vertices: [2, 3] },
      { bone: "child", vertices: [0] },
    ]);
    assert.deepEqual(kind.vertices, attachmentOf(detached.document, "default", SLOT, SOURCE).kind.vertices);

    // The detached attachment is an ordinary mesh page from now on.
    const detachedPage = await page({ attachment: LINK, slot: SLOT });
    assert.equal(detachedPage.mesh.linked, false);
    assert.equal(detachedPage.mesh.source, null);
    assert.deepEqual(weightsOf(detachedPage.mesh, "child"), [0, 0.75, 0.5, 0.5]);

    // Later source edits no longer reach the detached attachment.
    assert.deepEqual(
      await apply(4, {
        type: "set_mesh_vertex_weights",
        slot: SLOT,
        attachment: SOURCE,
        vertices: [1],
        bone_influences: [
          { bone: "root", weights: [0.5] },
          { bone: "child", weights: [0.5] },
        ],
      }),
      { ok: true, revision: 5 },
    );
    const after = await page({ attachment: LINK, slot: SLOT });
    assert.deepEqual(weightsOf(after.mesh, "child"), [0, 0.75, 0.5, 0.5]);
  });

  test("revision and identity refusals write nothing", async () => {
    const before = await snapshot();
    assert.deepEqual(await apply(0, createCommand()), { ok: true, revision: 1 });
    const created = await snapshot();

    const stale = await apply(0, { type: "detach_linked_mesh_attachment", slot: SLOT, attachment: LINK });
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "stale_revision");
    assert.equal(stale.error.expected, 0);
    assert.equal(stale.error.actual, 1);
    assert.equal(stale.revision, 1);

    const duplicate = await apply(1, createCommand({ skin: "default", id: SOURCE }));
    assert.equal(duplicate.ok, false);
    assert.equal(duplicate.error.code, "invalid_argument");
    assert.match(duplicate.error.message, /already exists/);

    const missing = await apply(1, createCommand({ source: "missing" }));
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, "unknown_id");

    const missingSkin = await apply(1, createCommand({ skin: "missing", id: "other_link" }));
    assert.equal(missingSkin.ok, false);
    assert.equal(missingSkin.error.code, "unknown_id");

    // Only a link can be detached; a concrete mesh is the wrong attachment kind.
    const concrete = await apply(1, { type: "detach_linked_mesh_attachment", slot: SLOT, attachment: SOURCE });
    assert.equal(concrete.ok, false);
    assert.equal(concrete.error.code, "invalid_argument");

    const after = await snapshot();
    assert.equal(after.revision, 1);
    assert.deepEqual(after.document, created.document);
    assert.equal(before.document.schema_version, 2);
  });

  test("undo restores the previous document, including its schema version", async () => {
    const creation = await apply(0, createCommand());
    assert.equal(creation.revision, 1);

    const undone = envelopeOf(await tools.call("animator_undo", { base_revision: 1 }));
    assert.deepEqual(undone, { ok: true, revision: 2 });
    const restored = await snapshot();
    assert.equal(restored.document.schema_version, 2);
    assert.deepEqual(restored.document.skins[1].slots, []);

    const redone = envelopeOf(await tools.call("animator_redo", { base_revision: 2 }));
    assert.deepEqual(redone, { ok: true, revision: 3 });
    const back = await snapshot();
    assert.equal(back.document.schema_version, 3);
    assert.equal(attachmentOf(back.document, "alt", SLOT, LINK).kind.kind, "linked_mesh");

    // Detaching is one revisioned change too: undo brings the link back.
    assert.deepEqual(
      await apply(3, { type: "detach_linked_mesh_attachment", slot: SLOT, attachment: LINK }),
      { ok: true, revision: 4 },
    );
    assert.equal(attachmentOf((await snapshot()).document, "alt", SLOT, LINK).kind.kind, "mesh");
    assert.deepEqual(envelopeOf(await tools.call("animator_undo", { base_revision: 4 })), {
      ok: true,
      revision: 5,
    });
    const relinked = await snapshot();
    assert.equal(relinked.document.schema_version, 3);
    assert.deepEqual(attachmentOf(relinked.document, "alt", SLOT, LINK).kind, {
      kind: "linked_mesh",
      source: SOURCE,
      asset: LINK_ASSET,
      region: LINK_REGION,
    });
  });

  test("inspection refuses a link that does not resolve one hop", () => {
    const link = (id, source) => ({
      id,
      name: id,
      pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
      kind: { kind: "linked_mesh", source, asset: LINK_ASSET, region: null },
    });
    /// One slot group in each of the two skins, with the given attachments.
    const fixture = ({ sourceSlot = SLOT, linkSlot = SLOT, attachments }) => {
      const broken = document();
      const source = attachmentOf(broken, "default", SLOT, SOURCE);
      broken.skins[0].slots = [{ slot: sourceSlot, attachments: [source] }];
      broken.skins[1].slots = [{ slot: linkSlot, attachments }];
      return broken;
    };

    const missing = fixture({ attachments: [link(LINK, "missing")] });
    assert.throws(
      () => selectTargets(missing, { attachment: LINK }),
      (error) =>
        error.code === "dangling_reference" &&
        error.details.id === "missing" &&
        error.details.attachment === LINK,
    );

    // A link to a link is rejected: resolution is exactly one hop.
    const chained = fixture({ attachments: [link(LINK, "second_link"), link("second_link", SOURCE)] });
    assert.throws(
      () => selectTargets(chained, { attachment: LINK }),
      (error) => error.code === "dangling_reference" && /not a concrete mesh/.test(error.message),
    );

    // A source in another slot never lends its weights to this one.
    const mismatched = fixture({ sourceSlot: "other", attachments: [link(LINK, SOURCE)] });
    assert.throws(
      () => selectTargets(mismatched, { attachment: LINK }),
      (error) =>
        error.code === "dangling_reference" &&
        /in slot "body" points at/.test(error.message) &&
        error.details.source_slot === "other",
    );

    // A non-mesh attachment still never reports weights.
    const image = fixture({ attachments: [{ id: LINK, name: "Image", pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 }, kind: { kind: "image", asset: LINK_ASSET, region: null, size: { x: 1, y: 1 } } }] });
    assert.throws(
      () => selectTargets(image, { attachment: LINK }),
      (error) => error.code === "invalid_value" && /only meshes and linked meshes/.test(error.message),
    );
  });
});
