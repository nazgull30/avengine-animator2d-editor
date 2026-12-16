// Focused standalone MCP checks for the mesh diagonal flip command surface.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests drive the real WebAssembly store a client reaches over this surface:
// `animator_apply` routes `flip_mesh_diagonal` straight into the Rust document
// store, and `animator_inspect` in snapshot mode reports the rewritten rest
// geometry, the untouched sparse deform tracks and the revision/undo state
// exactly as the store serialises them. A second handle on the same shipped
// module samples the inspected snapshot through `mesh_json`, proving the
// flipped geometry still resolves to finite triangles.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, before, beforeEach, describe, test } from "node:test";

import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const orbitJson = await readFile(join(repoRoot, "animator/editor/demo/orbit.json"), "utf8");
const pkgDir = join(repoRoot, "animator/crates/wasm/pkg");
const { default: initWasm, Animator } = await import(
  pathToFileURL(join(pkgDir, "avengine_animator_wasm.js")).href
);
await initWasm({ module_or_path: await readFile(join(pkgDir, "avengine_animator_wasm_bg.wasm")) });

const envelope = (result) => JSON.parse(result.content[0].text);

const SLOT = "slot.thigh.L";
const ATTACHMENT = "orbit.thigh.L";

/// A 3x3 counter-clockwise grid of quads plus one sparse deform track bound to
/// it. Edge (0, 4) is the interior diagonal of the first quad, so flipping it
/// must produce the (1, 3) diagonal without moving a vertex, uv, weight or lock.
const gridVertices = () => {
  const vertices = [];
  for (let y = 0; y < 3; y += 1) {
    for (let x = 0; x < 3; x += 1) vertices.push({ x, y });
  }
  return vertices;
};
const GRID_TRIANGLES = [
  [0, 1, 4],
  [0, 4, 3],
  [1, 2, 5],
  [1, 5, 4],
  [3, 4, 7],
  [3, 7, 6],
  [4, 5, 8],
  [4, 8, 7],
];
/// The same grid after flipping edge (0, 4) to (1, 3). Each replaced triangle
/// keeps its own slot and only rotates its winding start, so the comparison
/// below canonicalises every triple.
const FLIPPED_TRIANGLES = [
  [1, 4, 3],
  [0, 1, 3],
  [1, 2, 5],
  [1, 5, 4],
  [3, 4, 7],
  [3, 7, 6],
  [4, 5, 8],
  [4, 8, 7],
];

/// A mesh whose flip of edge (0, 1) would cross the retained triangle's edge,
/// next to an independent quad whose flip of edge (7, 10) is valid.
const CROSSING_VERTICES = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: 1, y: -1 },
  { x: 0.5, y: -2 },
  { x: 0.5, y: 2 },
  { x: 2, y: 2 },
  { x: 4, y: 0 },
  { x: 5, y: 0 },
  { x: 4, y: 1 },
  { x: 5, y: 1 },
];
const CROSSING_TRIANGLES = [
  [0, 1, 2],
  [1, 0, 3],
  [5, 4, 6],
  [7, 8, 10],
  [7, 10, 9],
];

/// Orbit's thigh slot replaced by the supplied mesh, optional weight locks and
/// one sparse deform track bound to exactly that geometry.
const meshDocument = ({ vertices, triangles, locks = null, keys = null }) => {
  const document = JSON.parse(orbitJson);
  document.schema_version = 2;
  const slot = document.skins[0].slots.find((candidate) => candidate.slot === SLOT);
  const mesh = {
    kind: "mesh",
    asset: "hero_body",
    vertices,
    uvs: vertices.map((_, index) => ({
      x: (index % 8) / 8 + 0.0625,
      y: Math.floor(index / 8) / 8 + 0.0625,
    })),
    triangles,
    bone_influences: [
      { bone: "thigh.L", weights: vertices.map((_, index) => (index + 1) / (vertices.length + 1)) },
      { bone: "shin.L", weights: vertices.map((_, index) => 1 - (index + 1) / (vertices.length + 1)) },
    ],
  };
  if (locks !== null) mesh.bone_weight_locks = locks;
  slot.attachments = [
    {
      id: ATTACHMENT,
      name: "Thigh Mesh",
      pivot: { offset: { x: 0, y: -19 }, rotation_rad: 0 },
      kind: mesh,
    },
  ];
  if (keys !== null) {
    document.clips[0].mesh_deform_tracks = [{ attachment: ATTACHMENT, geometry: { vertices, triangles }, keys }];
  } else {
    document.clips[0].mesh_deform_tracks = [];
  }
  return JSON.stringify(document);
};

const SPARSE_KEYS = [
  {
    time_s: 0,
    offsets: [
      { vertex: 0, offset: { x: 0.1, y: 0 } },
      { vertex: 4, offset: { x: 0, y: 0.2 } },
      { vertex: 8, offset: { x: -0.1, y: 0.1 } },
    ],
  },
  {
    time_s: 1,
    offsets: [
      { vertex: 0, offset: { x: 0.2, y: 0 } },
      { vertex: 8, offset: { x: -0.2, y: 0.2 } },
    ],
  },
];

const meshKindOf = (snapshot) =>
  snapshot.document.skins[0].slots.find((slot) => slot.slot === SLOT).attachments[0].kind;
const trackOf = (snapshot) => snapshot.document.clips[0].mesh_deform_tracks[0];

/// Rotate one triangle so its smallest vertex comes first, which keeps the
/// comparison independent of the winding start the flip chose.
const canonical = (triangle) => {
  const smallest = triangle.indexOf(Math.min(...triangle));
  return [0, 1, 2].map((offset) => triangle[(smallest + offset) % 3]);
};
const canonicalTriangles = (triangles) =>
  triangles.map(canonical).sort((left, right) => left.join("-").localeCompare(right.join("-")));

/// Load the inspected snapshot into a fresh handle on the shipped module and
/// sample it through `mesh_json`; the flipped mesh must stay finite.
const sampleMesh = (document, expectedVertices) => {
  const api = new Animator();
  try {
    assert.equal(JSON.parse(api.load_json(JSON.stringify(document))).ok, true, "snapshot reloads");
    const sampled = JSON.parse(
      api.mesh_json(JSON.stringify({ clip: "wave", pose: null, skin: "orbit", time_s: 0.5 })),
    );
    assert.equal(sampled.ok, true, JSON.stringify(sampled.error ?? {}));
    const mesh = sampled.meshes.find((entry) => entry.attachment === ATTACHMENT);
    assert.ok(mesh !== undefined, "sampled mesh is present");
    assert.equal(mesh.positions.length, expectedVertices, "sampled vertex count");
    for (const point of mesh.positions) {
      assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y), "sampled position is finite");
    }
    assert.equal(mesh.indices.length, FLIPPED_TRIANGLES.length * 3, "indices stay one triple per triangle");
    return mesh;
  } finally {
    api.free();
  }
};

describe("standalone mesh diagonal flip command", () => {
  let tools;

  before(async () => {
    tools = await createStandalone();
  });

  after(async () => {
    await tools.close();
  });

  beforeEach(async () => {
    const opened = envelope(
      await tools.call(
        "animator_open",
        {
          content: meshDocument({
            vertices: gridVertices(),
            triangles: GRID_TRIANGLES,
            locks: [
              { bone: "thigh.L", vertices: [4, 8] },
              { bone: "shin.L", vertices: [5] },
            ],
            keys: SPARSE_KEYS,
          }),
        },
      ),
    );
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 0);
  });

  const inspect = async () => {
    const result = await tools.call("animator_inspect", { mode: "snapshot" });
    assert.equal(result.isError, false);
    return envelope(result);
  };

  const apply = async (baseRevision, command) =>
    envelope(await tools.call("animator_apply", { base_revision: baseRevision, command }));

  const flip = (baseRevision, edge) =>
    apply(baseRevision, { type: "flip_mesh_diagonal", slot: SLOT, attachment: ATTACHMENT, edge });

  test("flip swaps one interior diagonal and keeps uvs, weights, locks and sparse offsets", async () => {
    const before = await inspect();
    const beforeKind = meshKindOf(before);
    const beforeTrack = trackOf(before);
    assert.deepEqual(canonicalTriangles(beforeKind.triangles), canonicalTriangles(GRID_TRIANGLES));

    assert.deepEqual(await flip(0, [0, 4]), { ok: true, revision: 1 });

    const after = await inspect();
    const afterKind = meshKindOf(after);
    assert.equal(after.revision, 1);
    // The two triangles around the quad are replaced in place, so triangle
    // order survives the flip while every other triangle stays byte-identical.
    assert.deepEqual(canonicalTriangles(afterKind.triangles), canonicalTriangles(FLIPPED_TRIANGLES));
    assert.deepEqual(afterKind.vertices, beforeKind.vertices, "a flip never moves a vertex");
    assert.deepEqual(afterKind.uvs, beforeKind.uvs, "uvs stay bound to their vertex");
    assert.deepEqual(afterKind.bone_influences, beforeKind.bone_influences, "weights stay bound");
    assert.deepEqual(afterKind.bone_weight_locks, beforeKind.bone_weight_locks, "locks survive");

    // The sparse track keeps its exact keys and offsets; only the recorded rest
    // triangles follow the binding so sampled deformation stays on the surface.
    const afterTrack = trackOf(after);
    assert.deepEqual(afterTrack.keys, beforeTrack.keys, "sparse offsets are preserved verbatim");
    assert.deepEqual(afterTrack.geometry.vertices, afterKind.vertices);
    assert.deepEqual(canonicalTriangles(afterTrack.geometry.triangles), canonicalTriangles(FLIPPED_TRIANGLES));

    const mesh = sampleMesh(after.document, 9);
    assert.equal(new Set(mesh.indices).size, 9, "every grid vertex still indexes the sampled mesh");
  });

  test("flip reports a stale revision without touching the geometry", async () => {
    const before = await inspect();
    const rejected = await flip(7, [0, 4]);
    assert.equal(rejected.ok, false);
    assert.equal(rejected.revision, 0);
    assert.equal(rejected.error.code, "stale_revision");
    assert.deepEqual((await inspect()).document, before.document);
  });

  test("undo and redo move the diagonal and the bound track geometry back and forth", async () => {
    const beforeKeys = trackOf(await inspect()).keys;
    assert.deepEqual(await flip(0, [0, 4]), { ok: true, revision: 1 });

    const undone = envelope(await tools.call("animator_undo", { base_revision: 1 }));
    assert.deepEqual(undone, { ok: true, revision: 2 });
    const restored = await inspect();
    assert.deepEqual(canonicalTriangles(meshKindOf(restored).triangles), canonicalTriangles(GRID_TRIANGLES));
    assert.deepEqual(
      canonicalTriangles(trackOf(restored).geometry.triangles),
      canonicalTriangles(GRID_TRIANGLES),
      "undo restores the recorded binding too",
    );
    assert.deepEqual(trackOf(restored).keys, beforeKeys, "undo restores the untouched sparse keys");

    const redone = envelope(await tools.call("animator_redo", { base_revision: 2 }));
    assert.deepEqual(redone, { ok: true, revision: 3 });
    assert.deepEqual(
      canonicalTriangles(meshKindOf(await inspect()).triangles),
      canonicalTriangles(FLIPPED_TRIANGLES),
      "redo reapplies the flip",
    );
  });
});

describe("standalone mesh diagonal flip rejections", () => {
  let tools;

  before(async () => {
    tools = await createStandalone();
  });

  after(async () => {
    await tools.close();
  });

  const inspect = async () => envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
  const apply = async (baseRevision, command) =>
    envelope(await tools.call("animator_apply", { base_revision: baseRevision, command }));

  test("an intersecting flip is rejected with no mutation and no history entry", async () => {
    const opened = envelope(
      await tools.call(
        "animator_open",
        {
          content: meshDocument({
            vertices: CROSSING_VERTICES,
            triangles: CROSSING_TRIANGLES,
            keys: [{ time_s: 0, offsets: [{ vertex: 7, offset: { x: 0.1, y: 0 } }] }],
          }),
        },
      ),
    );
    assert.equal(opened.ok, true);
    const before = await inspect();

    const rejected = await apply(0, {
      type: "flip_mesh_diagonal",
      slot: SLOT,
      attachment: ATTACHMENT,
      edge: [0, 1],
    });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.revision, 0, "a rejected flip spends no revision");
    assert.equal(rejected.error.code, "invalid_argument");
    assert.match(rejected.error.message, /crosses another mesh edge/);

    const after = await inspect();
    assert.equal(after.revision, 0);
    assert.deepEqual(after.document, before.document, "a rejected flip leaves the document untouched");
    assert.deepEqual(trackOf(after).keys, trackOf(before).keys);

    // The same revision still accepts an unrelated valid flip, proving the
    // rejection neither mutated the store nor pushed an undo state.
    assert.deepEqual(
      await apply(0, {
        type: "flip_mesh_diagonal",
        slot: SLOT,
        attachment: ATTACHMENT,
        edge: [7, 10],
      }),
      { ok: true, revision: 1 },
    );
    const flipped = await inspect();
    assert.deepEqual(
      canonicalTriangles(meshKindOf(flipped).triangles),
      canonicalTriangles([
        [0, 1, 2],
        [1, 0, 3],
        [5, 4, 6],
        [7, 8, 9],
        [8, 10, 9],
      ]),
      "only the independent quad flipped",
    );
  });

  test("the advertised variant rejects a malformed edge before the store runs", async () => {
    const opened = envelope(
      await tools.call(
        "animator_open",
        {
          content: meshDocument({ vertices: CROSSING_VERTICES, triangles: CROSSING_TRIANGLES }),
        },
      ),
    );
    assert.equal(opened.ok, true);

    const tooLong = await apply(0, {
      type: "flip_mesh_diagonal",
      slot: SLOT,
      attachment: ATTACHMENT,
      edge: [0, 1, 2],
    });
    assert.equal(tooLong.ok, false);
    assert.equal(tooLong.revision, 0);
    assert.equal(tooLong.error.code, "parse_error");

    const outOfRange = await apply(0, {
      type: "flip_mesh_diagonal",
      slot: SLOT,
      attachment: ATTACHMENT,
      edge: [0, 65536],
    });
    assert.equal(outOfRange.ok, false);
    assert.equal(outOfRange.revision, 0);
    assert.equal(outOfRange.error.code, "parse_error");

    assert.equal((await inspect()).revision, 0);
  });
});
