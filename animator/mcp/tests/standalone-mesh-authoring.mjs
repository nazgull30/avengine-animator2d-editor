// End-to-end standalone checks for rigged parts to an authored mesh.
//
// The chain here is the one an author takes in the editor: one image part of a
// rigged Orbit character is converted into a textured contour mesh, bound
// rigidly to its slot bone, then weighted across a bone chain, adjusted by hand
// and normalized around persistent locks, with every stage and its undo read
// back from `animator_inspect` snapshot mode.
//
// The alpha coverage is a small fixed mask, so the traced contour, the grid
// triangles and the y-flipped UVs are all derived from committed data rather
// than from a host texture. `orbit.json` supplies the rigged parts and slot
// bindings.
//
// Gaps this chain exposes, for parallel work:
//
//   Rust: there is no regular mesh from a part's image rectangle, so the only
//     way to start from a rigged part is the alpha contour conversion, and no
//     command binds a whole mesh rigidly to one bone in a single call.
//   Rust: there is no batch that converts every rigged part and weights it from
//     its slot bone or chain, so callers repeat create/convert/weights per part.
//   UI: the editor never offers the conversion and never calls
//     `assign_automatic_mesh_weights`, `normalize_mesh_weights`,
//     `smooth_mesh_weights`, `prune_mesh_weights` or `set_mesh_weight_locks`;
//     `WeightBrush` only paints per-vertex weights and reads existing locks.
//   MCP: `animator_mesh` now offers the rigid bind and the contour plus chain
//     workflow, but mesh creation is still contour-only: there is no rigid
//     rectangle conversion action, so a rect part cannot become a mesh here.
//
// The last test records the absent rigid conversion command and fails the day it
// appears, so this note and the surface stay in step.
//
// Run with: node --test animator/mcp/tests/standalone-mesh-authoring.mjs

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, describe, test } from "node:test";

import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const orbitJson = await readFile(join(repoRoot, "animator/editor/demo/orbit.json"), "utf8");

const envelope = (result) => JSON.parse(result.content[0].text);

const SLOT = "slot.thigh.L";
const PART = "probe.thigh.L";
const ASSET = "orbit.thigh.L";

/// Four-by-four coverage with cut corners, which leaves one closed contour.
const ALPHA = Object.freeze({
  width: 4,
  height: 4,
  threshold: 0.5,
  grid_step: 1,
  coverage: [0, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 0],
});

/// Orbit's rigged part replaced by a small image attachment on the same slot.
///
/// Orbit stays at schema v1 so the conversion's required upgrade to v2 is part
/// of the same revision the command reports.
const partDocument = () => {
  const document = JSON.parse(orbitJson);
  document.schema_version = 1;
  return JSON.stringify(document);
};

const attachmentOf = (snapshot) =>
  snapshot.document.skins[0].slots
    .find((slot) => slot.slot === SLOT)
    .attachments.find((entry) => entry.id === PART);

const kindOf = (snapshot) => attachmentOf(snapshot).kind;

const weightsOf = (kind, bone) =>
  kind.bone_influences.find((influence) => influence.bone === bone).weights;

/// Every vertex must stay inside the documented sum tolerance after any
/// weighting command, and no weight may be negative.
const assertNormalized = (kind) => {
  const count = kind.vertices.length;
  for (const influence of kind.bone_influences) {
    assert.equal(influence.weights.length, count, `${influence.bone} weight count`);
    for (const [index, weight] of influence.weights.entries()) {
      assert.ok(Number.isFinite(weight), `${influence.bone} weight ${index}`);
      assert.ok(weight >= 0 && weight <= 1, `${influence.bone} weight ${index} in range`);
    }
  }
  for (let index = 0; index < count; index += 1) {
    const total = kind.bone_influences.reduce((sum, row) => sum + row.weights[index], 0);
    assert.ok(Math.abs(total - 1) <= 1e-9, `vertex ${index} sums to ${total}`);
  }
};

describe("standalone mesh authoring from a rigged part", () => {
  let tools;

  before(async () => {
    tools = await createStandalone();
  });

  after(async () => {
    await tools.close();
  });

  beforeEach(async () => {
    const opened = envelope(await tools.call("animator_open", { content: partDocument() }));
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
    assert.equal(opened.summary.schema_version, 1);
  });

  const inspect = async () => {
    const result = await tools.call("animator_inspect", { mode: "snapshot" });
    assert.equal(result.isError, false);
    return envelope(result);
  };

  const apply = async (baseRevision, command) =>
    envelope(await tools.call("animator_apply", { base_revision: baseRevision, command }));

  const addPart = async () => {
    assert.deepEqual(
      await apply(0, {
        type: "create_image_attachment",
        slot: SLOT,
        id: PART,
        name: "Probe thigh",
        asset: ASSET,
        region: [0, 0, 4, 4],
        size: { x: 8, y: 8 },
      }),
      { ok: true, revision: 1 },
    );
  };

  const convertToMesh = async () =>
    apply(1, {
      type: "convert_image_attachment_to_mesh",
      slot: SLOT,
      attachment: PART,
      alpha: ALPHA,
    });

  test("an image part converts into an unweighted contour mesh and undo restores it", async () => {
    await addPart();
    const before = await inspect();
    assert.equal(kindOf(before).kind, "image");

    assert.deepEqual(await convertToMesh(), { ok: true, revision: 2 });

    const converted = await inspect();
    assert.equal(converted.document.schema_version, 2, "a mesh upgrades the document to v2");
    const attachment = attachmentOf(converted);
    const kind = attachment.kind;
    assert.equal(kind.kind, "mesh");
    // Identity, placement and source region survive the conversion.
    assert.equal(attachment.id, PART);
    assert.equal(kind.asset, ASSET);
    assert.deepEqual(kind.region, [0, 0, 4, 4]);
    assert.ok(kind.vertices.length >= 3, "the contour produced vertices");
    assert.ok(kind.triangles.length >= 1, "the contour produced triangles");
    assert.equal(kind.uvs.length, kind.vertices.length);
    // An unweighted mesh is the rigid baseline: the runtime keeps the whole
    // attachment on its slot bone transform instead of skinning it.
    assert.equal(kind.bone_influences, undefined);
    for (const [index, triangle] of kind.triangles.entries()) {
      assert.equal(triangle.length, 3, `triangle ${index} corners`);
      const [a, b, c] = triangle.map((vertex) => kind.vertices[vertex]);
      const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      assert.ok(cross > 0, `triangle ${index} keeps counter-clockwise winding`);
      for (const uv of triangle.map((vertex) => kind.uvs[vertex])) {
        assert.ok(uv.x >= 0 && uv.x <= 1 && uv.y >= 0 && uv.y <= 1, "UV inside the region");
      }
    }

    assert.deepEqual(envelope(await tools.call("animator_undo", { base_revision: 2 })), {
      ok: true,
      revision: 3,
    });
    const undone = await inspect();
    assert.equal(kindOf(undone).kind, "image");
    assert.equal(undone.document.schema_version, 1, "undo restores the previous schema version");
    assert.deepEqual(kindOf(undone), kindOf(before), "the original image part is intact");
  });

  test("one command binds a contour mesh rigidly to its part bone", async () => {
    await addPart();
    await convertToMesh();
    const converted = await inspect();
    const vertices = kindOf(converted).vertices.map((_, index) => index);

    assert.deepEqual(
      await apply(2, {
        type: "set_mesh_vertex_weights",
        slot: SLOT,
        attachment: PART,
        vertices,
        bone_influences: [{ bone: "thigh.L", weights: vertices.map(() => 1) }],
      }),
      { ok: true, revision: 3 },
    );

    const rigid = kindOf(await inspect());
    assert.deepEqual(rigid.bone_influences.map((row) => row.bone), ["thigh.L"]);
    assert.deepEqual(weightsOf(rigid, "thigh.L"), vertices.map(() => 1));
    assertNormalized(rigid);

    assert.deepEqual(envelope(await tools.call("animator_undo", { base_revision: 3 })), {
      ok: true,
      revision: 4,
    });
    assert.equal(kindOf(await inspect()).bone_influences, undefined);
  });

  test("automatic weights spread a chain over the contour and normalize", async () => {
    await addPart();
    await convertToMesh();
    const converted = await inspect();
    const vertices = kindOf(converted).vertices.map((_, index) => index);

    assert.deepEqual(
      await apply(2, {
        type: "assign_automatic_mesh_weights",
        slot: SLOT,
        attachment: PART,
        chain: ["thigh.L", "shin.L"],
        vertices,
        locks: [vertices.map(() => null), vertices.map(() => null)],
      }),
      { ok: true, revision: 3 },
    );

    const weighted = kindOf(await inspect());
    assert.deepEqual(weighted.bone_influences.map((row) => row.bone), ["thigh.L", "shin.L"]);
    assertNormalized(weighted);
    // A chain over the part's own height must give the proximal bone the larger
    // share at the part's top row and leave both bones represented.
    const proximal = weightsOf(weighted, "thigh.L");
    const distal = weightsOf(weighted, "shin.L");
    assert.ok(Math.max(...proximal) > Math.max(...distal));
    assert.ok(Math.min(...distal) >= 0 && Math.max(...distal) > 0);
  });

  test("manual per-vertex weights, locks, normalization and undo agree", async () => {
    await addPart();
    await convertToMesh();
    const converted = await inspect();
    const vertices = kindOf(converted).vertices.map((_, index) => index);
    await apply(2, {
      type: "assign_automatic_mesh_weights",
      slot: SLOT,
      attachment: PART,
      chain: ["thigh.L", "shin.L"],
      vertices,
      locks: [vertices.map(() => null), vertices.map(() => null)],
    });
    const automatic = kindOf(await inspect());
    const locked = weightsOf(automatic, "thigh.L").slice(0, 2);

    assert.deepEqual(
      await apply(3, {
        type: "set_mesh_weight_locks",
        slot: SLOT,
        attachment: PART,
        locks: [{ bone: "thigh.L", vertices: [0, 1] }],
      }),
      { ok: true, revision: 4 },
    );
    const lockedState = kindOf(await inspect());

    // Hand-painted weights on one unlocked vertex.
    assert.deepEqual(
      await apply(4, {
        type: "set_mesh_vertex_weights",
        slot: SLOT,
        attachment: PART,
        vertices: [2],
        bone_influences: [
          { bone: "thigh.L", weights: [0.25] },
          { bone: "shin.L", weights: [0.75] },
        ],
      }),
      { ok: true, revision: 5 },
    );
    const painted = kindOf(await inspect());
    assert.equal(weightsOf(painted, "thigh.L")[2], 0.25);
    assert.equal(weightsOf(painted, "shin.L")[2], 0.75);
    assert.deepEqual(weightsOf(painted, "thigh.L").slice(0, 2), locked, "locks survive painting");

    // A locked cell cannot be replaced; the refusal commits nothing.
    const refused = await apply(5, {
      type: "set_mesh_vertex_weights",
      slot: SLOT,
      attachment: PART,
      vertices: [0],
      bone_influences: [
        { bone: "thigh.L", weights: [0.5] },
        { bone: "shin.L", weights: [0.5] },
      ],
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "invalid_argument");
    assert.equal(refused.revision, 5);
    assert.equal(refused.error.code, "invalid_argument");
    assert.deepEqual(kindOf(await inspect()), painted, "the refusal keeps the painted weights");

    assert.deepEqual(
      await apply(5, {
        type: "normalize_mesh_weights",
        slot: SLOT,
        attachment: PART,
        vertices,
        locks: [vertices.map(() => false), vertices.map(() => false)],
      }),
      { ok: true, revision: 6 },
    );
    const normalized = kindOf(await inspect());
    assertNormalized(normalized);
    assert.deepEqual(weightsOf(normalized, "thigh.L").slice(0, 2), locked, "normalize keeps locks");
    assert.equal(weightsOf(normalized, "thigh.L")[2], 0.25);
    assert.equal(weightsOf(normalized, "shin.L")[2], 0.75);

    assert.deepEqual(envelope(await tools.call("animator_undo", { base_revision: 6 })), {
      ok: true,
      revision: 7,
    });
    assert.deepEqual(kindOf(await inspect()), painted, "undo returns the hand-painted weights");
    assert.deepEqual(envelope(await tools.call("animator_undo", { base_revision: 7 })), {
      ok: true,
      revision: 8,
    });
    assert.deepEqual(kindOf(await inspect()), lockedState, "undo returns automatic weights with locks");
    assert.deepEqual(envelope(await tools.call("animator_undo", { base_revision: 8 })), {
      ok: true,
      revision: 9,
    });
    assert.deepEqual(kindOf(await inspect()), automatic, "undo returns automatic weights");
    assert.deepEqual(envelope(await tools.call("animator_redo", { base_revision: 9 })), {
      ok: true,
      revision: 10,
    });
    assert.deepEqual(kindOf(await inspect()), lockedState);
    assert.deepEqual(envelope(await tools.call("animator_redo", { base_revision: 10 })), {
      ok: true,
      revision: 11,
    });
    assert.deepEqual(kindOf(await inspect()), painted);
  });

  test("a rigid box mesh command is still absent from the document surface", async () => {
    await addPart();
    const refused = await apply(1, {
      type: "convert_image_attachment_to_rigid_mesh",
      slot: SLOT,
      attachment: PART,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "parse_error");
    assert.equal(refused.revision, 1);
    assert.equal(kindOf(await inspect()).kind, "image");
  });
});
