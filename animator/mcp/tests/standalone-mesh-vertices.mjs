// Focused standalone MCP checks for the mesh vertex command surface.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store a client reaches over this surface:
// `animator_apply` routes each geometry command straight into the Rust document
// store, and `animator_inspect` in snapshot mode reports the resulting rest
// geometry, deform tracks, locks, revision and undo state exactly as the store
// serialises them. A second handle on the same shipped module samples the
// snapshot through `mesh_json`, proving the rewritten sparse deform tracks still
// produce finite sampled geometry after every edit.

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

// A 3x3 grid. Vertex 4 is interior with a full six-triangle fan, vertices 0, 3
// and 8 are animated by the deform track, and vertex 0 carries a persistent
// lock in the removal scenario.
const VERTICES = [
  { x: -1, y: 1 },
  { x: 0, y: 1 },
  { x: 1, y: 1 },
  { x: -1, y: 0 },
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: -1, y: -1 },
  { x: 0, y: -1 },
  { x: 1, y: -1 },
];
const UVS = VERTICES.map((vertex) => ({ x: (vertex.x + 1) / 2, y: (1 - vertex.y) / 2 }));
const TRIANGLES = [
  [0, 3, 4],
  [0, 4, 1],
  [1, 4, 5],
  [1, 5, 2],
  [3, 6, 7],
  [3, 7, 4],
  [4, 7, 8],
  [4, 8, 5],
];

/// Orbit's thigh slot replaced by a weighted 3x3 mesh with one sparse deform
/// track, so every geometry command must also keep the binding exact.
const meshDocument = () => {
  const document = JSON.parse(orbitJson);
  document.schema_version = 2;
  const slot = document.skins[0].slots.find((candidate) => candidate.slot === SLOT);
  slot.attachments = [
    {
      id: ATTACHMENT,
      name: "Thigh Mesh",
      pivot: { offset: { x: 0, y: -19 }, rotation_rad: 0 },
      kind: {
        kind: "mesh",
        asset: "hero_body",
        vertices: VERTICES,
        uvs: UVS,
        triangles: TRIANGLES,
        bone_influences: [
          { bone: "thigh.L", weights: VERTICES.map((_, index) => (index + 1) / 10) },
          { bone: "shin.L", weights: VERTICES.map((_, index) => 1 - (index + 1) / 10) },
        ],
      },
    },
  ];
  document.clips[0].mesh_deform_tracks = [
    {
      attachment: ATTACHMENT,
      geometry: { vertices: VERTICES, triangles: TRIANGLES },
      keys: [
        {
          time_s: 0,
          offsets: [
            { vertex: 0, offset: { x: 0.1, y: 0 } },
            { vertex: 3, offset: { x: 0, y: 0.2 } },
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
      ],
    },
  ];
  return JSON.stringify(document);
};

const meshKind = (snapshot) =>
  snapshot.document.skins[0].slots.find((slot) => slot.slot === SLOT).attachments[0].kind;

const trackOf = (snapshot) => snapshot.document.clips[0].mesh_deform_tracks[0];

/// Load the inspected snapshot into a fresh handle on the shipped module and
/// sample it through `mesh_json`; the mesh must still resolve to finite geometry.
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
    assert.equal(mesh.indices.length % 3, 0, "indices stay triangle triples");
    return mesh;
  } finally {
    api.free();
  }
};

describe("standalone mesh vertex commands", () => {
  let tools;

  before(async () => {
    tools = await createStandalone();
  });

  after(async () => {
    await tools.close();
  });

  beforeEach(async () => {
    const opened = envelope(await tools.call("animator_open", { content: meshDocument() }));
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

  test("move_mesh_vertex keeps the track binding exact and geometry samplable", async () => {
    assert.deepEqual(
      await apply(0, {
        type: "move_mesh_vertex",
        slot: SLOT,
        attachment: ATTACHMENT,
        vertex: 0,
        position: { x: -1.5, y: 1.5 },
      }),
      { ok: true, revision: 1 },
    );

    const snapshot = await inspect();
    const kind = meshKind(snapshot);
    assert.deepEqual(kind.vertices[0], { x: -1.5, y: 1.5 });
    assert.deepEqual(kind.uvs, UVS, "UVs stay byte-for-byte unchanged");
    assert.deepEqual(kind.triangles, TRIANGLES, "triangles stay byte-for-byte unchanged");
    const track = trackOf(snapshot);
    assert.deepEqual(track.geometry.vertices[0], { x: -1.5, y: 1.5 }, "binding follows the move");
    assert.deepEqual(track.geometry.triangles, TRIANGLES);
    assert.deepEqual(track.keys, documentKeys(), "keys and offsets are untouched");

    sampleMesh(snapshot.document, VERTICES.length);

    assert.deepEqual(envelope(await tools.call("animator_undo", { base_revision: 1 })), {
      ok: true,
      revision: 2,
    });
    assert.deepEqual(meshKind(await inspect()).vertices, VERTICES, "undo restores the rest vertex");
  });

  test("insert_mesh_vertex appends one vertex and interpolates every keyed cell", async () => {
    assert.deepEqual(
      await apply(0, {
        type: "insert_mesh_vertex",
        slot: SLOT,
        attachment: ATTACHMENT,
        triangle: 0,
        position: { x: -2 / 3, y: 1 / 3 },
      }),
      { ok: true, revision: 1 },
    );

    const snapshot = await inspect();
    const kind = meshKind(snapshot);
    assert.equal(kind.vertices.length, VERTICES.length + 1);
    assert.deepEqual(kind.vertices.slice(0, VERTICES.length), VERTICES, "existing indices are preserved");
    assert.equal(kind.triangles.length, TRIANGLES.length + 2, "the split replaces one triangle with three");
    assert.equal(kind.uvs.length, kind.vertices.length);
    assert.equal(kind.bone_influences[0].weights.length, kind.vertices.length);

    const track = trackOf(snapshot);
    assert.equal(track.geometry.vertices.length, kind.vertices.length);
    assert.equal(track.geometry.triangles.length, kind.triangles.length);
    const appended = track.keys.map((key) => key.offsets.find((entry) => entry.vertex === 9));
    assert.ok(appended.every((entry) => entry !== undefined), "every key receives the new vertex");
    // Centroid of corners 0, 3 and 4: corner 0 carries (0.1, 0) and corner 3
    // carries (0, 0.2), so the interpolated cell is a third of each.
    assert.ok(Math.abs(appended[0].offset.x - 0.1 / 3) < 1e-9);
    assert.ok(Math.abs(appended[0].offset.y - 0.2 / 3) < 1e-9);
    assert.deepEqual(appended[1].offset, { x: 0.2 / 3, y: 0 }, "corner 3 is absent and reads as zero");

    sampleMesh(snapshot.document, VERTICES.length + 1);
  });

  test("remove_mesh_vertex remaps the track, lock and indices, then undo and redo restore them", async () => {
    assert.deepEqual(
      await apply(0, {
        type: "set_mesh_weight_locks",
        slot: SLOT,
        attachment: ATTACHMENT,
        locks: [{ bone: "thigh.L", vertices: [0] }],
      }),
      { ok: true, revision: 1 },
    );
    const afterLock = await inspect();

    assert.deepEqual(
      await apply(1, {
        type: "remove_mesh_vertex",
        slot: SLOT,
        attachment: ATTACHMENT,
        vertex: 4,
      }),
      { ok: true, revision: 2 },
    );
    const afterRemoval = await inspect();
    const kind = meshKind(afterRemoval);
    assert.equal(kind.vertices.length, VERTICES.length - 1);
    assert.equal(kind.uvs.length, VERTICES.length - 1);
    assert.equal(kind.bone_influences[0].weights.length, VERTICES.length - 1);
    assert.equal(kind.triangles.length, 6, "two retained plus four hole triangles");
    for (const triangle of kind.triangles) {
      assert.ok(triangle.every((index) => index < kind.vertices.length), "indices stay in range");
    }
    assert.deepEqual(kind.bone_weight_locks, [{ bone: "thigh.L", vertices: [0] }]);

    const track = trackOf(afterRemoval);
    assert.equal(track.geometry.vertices.length, kind.vertices.length);
    assert.equal(track.geometry.triangles.length, kind.triangles.length);
    assert.deepEqual(track.keys[0].offsets.map((entry) => entry.vertex), [0, 3, 7]);
    assert.deepEqual(track.keys[1].offsets.map((entry) => entry.vertex), [0, 7]);
    assert.ok(track.keys.every((key) => key.offsets.every((entry) => entry.vertex !== 4)));

    sampleMesh(afterRemoval.document, VERTICES.length - 1);

    const stale = await apply(1, {
      type: "remove_mesh_vertex",
      slot: SLOT,
      attachment: ATTACHMENT,
      vertex: 8,
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "stale_revision");
    assert.equal(stale.error.expected, 1);
    assert.equal(stale.error.actual, 2);
    assert.equal(stale.revision, 2);

    assert.deepEqual(envelope(await tools.call("animator_undo", { base_revision: 2 })), {
      ok: true,
      revision: 3,
    });
    assert.deepEqual(await inspect(), { ...afterLock, revision: 3 });
    assert.deepEqual(envelope(await tools.call("animator_redo", { base_revision: 3 })), {
      ok: true,
      revision: 4,
    });
    assert.deepEqual(await inspect(), { ...afterRemoval, revision: 4 });
  });

  test("locks and keys reject removal without a revision bump", async () => {
    assert.deepEqual(
      await apply(0, {
        type: "set_mesh_weight_locks",
        slot: SLOT,
        attachment: ATTACHMENT,
        locks: [{ bone: "shin.L", vertices: [4] }],
      }),
      { ok: true, revision: 1 },
    );
    const before = await inspect();
    const locked = await apply(1, {
      type: "remove_mesh_vertex",
      slot: SLOT,
      attachment: ATTACHMENT,
      vertex: 4,
    });
    assert.equal(locked.ok, false);
    assert.equal(locked.error.code, "invalid_argument");
    assert.match(locked.error.message, /lock/i);
    assert.equal(locked.revision, 1);
    assert.deepEqual(await inspect(), before);

    const keyed = await apply(1, {
      type: "remove_mesh_vertex",
      slot: SLOT,
      attachment: ATTACHMENT,
      vertex: 8,
    });
    assert.equal(keyed.ok, false);
    assert.equal(keyed.error.code, "invalid_argument");
    assert.match(keyed.error.message, /deform track/);
    assert.equal(keyed.revision, 1);
    assert.deepEqual(await inspect(), before);
  });

  test("invalid geometry and malformed payloads fail atomically", async () => {
    const flipped = await apply(0, {
      type: "move_mesh_vertex",
      slot: SLOT,
      attachment: ATTACHMENT,
      vertex: 4,
      position: { x: 2, y: 0 },
    });
    assert.equal(flipped.ok, false);
    assert.equal(flipped.error.code, "invalid_argument");
    assert.equal(flipped.revision, 0);

    const outside = await apply(0, {
      type: "insert_mesh_vertex",
      slot: SLOT,
      attachment: ATTACHMENT,
      triangle: 0,
      position: { x: 2, y: 2 },
    });
    assert.equal(outside.ok, false);
    assert.equal(outside.error.code, "invalid_argument");
    assert.equal(outside.revision, 0);

    for (const command of [
      {
        type: "move_mesh_vertex",
        slot: SLOT,
        attachment: ATTACHMENT,
        vertex: 65536,
        position: { x: 0, y: 0 },
      },
      { type: "insert_mesh_vertex", slot: SLOT, attachment: ATTACHMENT, triangle: 0, position: { x: 0 } },
    ]) {
      const malformed = await apply(0, command);
      assert.equal(malformed.ok, false, command.type);
      assert.equal(malformed.error.code, "parse_error", command.type);
      assert.equal(malformed.revision, 0, command.type);
    }
    assert.equal((await inspect()).revision, 0);
  });
});

/// The author-provided key arrays, independent of the serialized fixture.
function documentKeys() {
  return [
    {
      time_s: 0,
      interpolation: { mode: "linear" },
      offsets: [
        { vertex: 0, offset: { x: 0.1, y: 0 } },
        { vertex: 3, offset: { x: 0, y: 0.2 } },
        { vertex: 8, offset: { x: -0.1, y: 0.1 } },
      ],
    },
    {
      time_s: 1,
      interpolation: { mode: "linear" },
      offsets: [
        { vertex: 0, offset: { x: 0.2, y: 0 } },
        { vertex: 8, offset: { x: -0.2, y: 0.2 } },
      ],
    },
  ];
}
