// Focused standalone MCP checks for the pose corrective shape command surface.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests drive the real WebAssembly store a client reaches over this surface:
// `animator_apply` routes `set_mesh_corrective_shape` and
// `remove_mesh_corrective_shape` straight into the Rust document store, and
// `animator_inspect` in snapshot mode reports the authored shapes, the vertex
// index remap and the revision/undo state exactly as the store serialises them.
// A second handle on the same shipped module samples the inspected snapshot
// through `mesh_json`, proving the shipped package applies the corrective while
// sampling geometry, and that the applied displacement is the authored offset
// carried through the same transform as the rest vertex.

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
const DRIVER = "thigh.L";
const CLIP = "wave";
const SAMPLE_TIME = 0.5;

/// A 3x3 counter-clockwise grid of quads. Triangle 0 is `[0, 1, 4]`, whose
/// corners have the barycentric weights below at `INSERT_POSITION`, so an
/// insert there has to interpolate a corrective offset the same way a key is
/// interpolated.
const gridVertices = () => {
  const vertices = [];
  for (let y = 0; y < 3; y += 1) {
    for (let x = 0; x < 3; x += 1) vertices.push({ x, y });
  }
  return vertices;
};
const gridUvs = (vertices) =>
  vertices.map((point) => ({ x: point.x / 2, y: point.y / 2 }));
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
/// Barycentric weights `(0.25, 0.375, 0.375)` of triangle `[0, 1, 4]`, so the
/// new vertex is strictly inside it and 0.375 of vertex 4's offset.
const INSERT_POSITION = { x: 0.75, y: 0.375 };

/// Orbit's thigh slot replaced by the grid mesh, with the driver's rotation
/// pinned to exactly zero at every time so the corrective arc alone decides the
/// blend weight: `from_deg: -90, to_deg: 0` is fully applied at angle 0 and
/// `from_deg: 0, to_deg: 90` is exactly neutral there.
const meshDocument = ({ shapes = [], vertices = gridVertices(), triangles = GRID_TRIANGLES }) => {
  const document = JSON.parse(orbitJson);
  document.schema_version = 2;
  const slot = document.skins[0].slots.find((candidate) => candidate.slot === SLOT);
  const influences = [
    { bone: "thigh.L", weights: vertices.map((_, index) => (index + 1) / (vertices.length + 1)) },
    { bone: "shin.L", weights: vertices.map((_, index) => 1 - (index + 1) / (vertices.length + 1)) },
  ];
  const mesh = {
    kind: "mesh",
    asset: "hero_body",
    vertices,
    uvs: gridUvs(vertices),
    triangles,
    bone_influences: influences,
  };
  if (shapes.length > 0) mesh.corrective_shapes = shapes;
  slot.attachments = [
    {
      id: ATTACHMENT,
      name: "Thigh Mesh",
      pivot: { offset: { x: 0, y: -19 }, rotation_rad: 0 },
      kind: mesh,
    },
  ];
  document.clips[0].mesh_deform_tracks = [];
  document.clips[0].transform_tracks = [
    {
      node: DRIVER,
      translation: [],
      scale: [],
      rotation: [
        { time_s: 0, value: 0, interpolation: { mode: "linear" } },
        { time_s: 2, value: 0, interpolation: { mode: "linear" } },
      ],
    },
  ];
  return JSON.stringify(document);
};

const meshKindOf = (snapshot) =>
  snapshot.document.skins[0].slots.find((slot) => slot.slot === SLOT).attachments[0].kind;
const shapesOf = (snapshot) => meshKindOf(snapshot).corrective_shapes ?? [];

/// A fully applied corrective whose offset goes to the sparse rules.
const fold = (overrides = {}) => ({
  id: "fold",
  name: "Fold",
  driver: DRIVER,
  from_deg: -90,
  to_deg: 0,
  offsets: [{ vertex: 4, offset: { x: 0, y: 1 } }],
  ...overrides,
});
const twist = {
  id: "twist",
  name: "Twist",
  driver: "shin.L",
  from_deg: 0,
  to_deg: 90,
  offsets: [{ vertex: 8, offset: { x: -1, y: 0 } }],
};

/// Load one inspected document into a fresh handle on the shipped module and
/// sample the corrected mesh through `mesh_json`.
const samplePositions = (document) => {
  const api = new Animator();
  try {
    assert.equal(JSON.parse(api.load_json(JSON.stringify(document))).ok, true, "document reloads");
    const sampled = JSON.parse(
      api.mesh_json(JSON.stringify({ clip: CLIP, pose: null, skin: "orbit", time_s: SAMPLE_TIME })),
    );
    assert.equal(sampled.ok, true, JSON.stringify(sampled.error ?? {}));
    const mesh = sampled.meshes.find((entry) => entry.attachment === ATTACHMENT);
    assert.ok(mesh !== undefined, "sampled mesh is present");
    return mesh.positions;
  } finally {
    api.free();
  }
};

const closeTo = (actual, expected, tolerance, label) => {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected}, got ${actual}`,
  );
};

describe("standalone pose corrective shape commands", () => {
  let tools;

  before(async () => {
    tools = await createStandalone();
  });

  after(async () => {
    await tools.close();
  });

  const open = async (options = {}) => {
    const opened = envelope(await tools.call("animator_open", { content: meshDocument(options) }));
    assert.equal(opened.ok, true, JSON.stringify(opened.error ?? {}));
    return opened;
  };

  const inspect = async () => envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
  const apply = async (baseRevision, command) =>
    envelope(await tools.call("animator_apply", { base_revision: baseRevision, command }));
  const setShape = (baseRevision, shape) =>
    apply(baseRevision, { type: "set_mesh_corrective_shape", attachment: ATTACHMENT, shape });
  const removeShape = (baseRevision, shape) =>
    apply(baseRevision, { type: "remove_mesh_corrective_shape", attachment: ATTACHMENT, shape });

  beforeEach(async () => {
    await open();
  });

  test("a new id is appended and a present id replaces that shape in place", async () => {
    assert.deepEqual(await setShape(0, twist), { ok: true, revision: 1 });
    assert.deepEqual(await setShape(1, fold()), { ok: true, revision: 2 });

    const created = await inspect();
    assert.equal(created.revision, 2);
    assert.deepEqual(shapesOf(created), [twist, fold()]);

    // Updating keeps the blend position, replaces every supplied field and
    // never touches the other shape.
    const updated = fold({ name: "Pleat", to_deg: 45, offsets: [{ vertex: 4, offset: { x: 0, y: 0.5 } }] });
    assert.deepEqual(await setShape(2, updated), { ok: true, revision: 3 });
    const after = await inspect();
    assert.deepEqual(shapesOf(after), [twist, updated]);
    assert.deepEqual(meshKindOf(after).triangles, GRID_TRIANGLES, "authored shapes never move geometry");
    assert.deepEqual(meshKindOf(after).vertices, gridVertices());
  });

  test("the shipped package applies the corrective while sampling geometry", async () => {
    const baseline = await inspect();
    assert.deepEqual(shapesOf(baseline), []);
    const plain = samplePositions(baseline.document);

    await open({ shapes: [fold()] });
    const single = samplePositions((await inspect()).document);
    assert.equal(plain.length, single.length);

    const delta = single.map((point, index) => ({
      x: point.x - plain[index].x,
      y: point.y - plain[index].y,
    }));
    // Only the corrected vertex moves, and it moves by a non-zero vector.
    for (const [index, entry] of delta.entries()) {
      if (index === 4) {
        assert.ok(Math.hypot(entry.x, entry.y) > 1e-6, "the corrected vertex moved");
      } else {
        closeTo(entry.x, 0, 1e-12, `vertex ${index} x stays at rest`);
        closeTo(entry.y, 0, 1e-12, `vertex ${index} y stays at rest`);
      }
    }

    // The displaced vector is the authored offset pushed through the same
    // transform as the rest vertex, so doubling the offset doubles the delta.
    await open({ shapes: [fold({ offsets: [{ vertex: 4, offset: { x: 0, y: 2 } }] })] });
    const doubled = samplePositions((await inspect()).document);
    const twice = {
      x: doubled[4].x - plain[4].x,
      y: doubled[4].y - plain[4].y,
    };
    closeTo(twice.x, 2 * delta[4].x, 1e-12, "the corrective is linear in its offset x");
    closeTo(twice.y, 2 * delta[4].y, 1e-12, "the corrective is linear in its offset y");

    // A shape at the start of its arc contributes exactly zero, so the sampled
    // geometry is bit-identical to no shape at all.
    await open({ shapes: [fold({ from_deg: 0, to_deg: 90 })] });
    assert.deepEqual(samplePositions((await inspect()).document), plain);
  });

  test("removing one shape keeps the rest and a missing shape is unknown_id", async () => {
    await open({ shapes: [twist, fold()] });
    assert.deepEqual(await removeShape(0, "fold"), { ok: true, revision: 1 });
    const after = await inspect();
    assert.deepEqual(shapesOf(after), [twist]);
    assert.deepEqual(meshKindOf(after).vertices, gridVertices());

    const missing = await removeShape(1, "fold");
    assert.equal(missing.ok, false);
    assert.equal(missing.revision, 1, "a rejected removal spends no revision");
    assert.equal(missing.error.code, "unknown_id");
    assert.match(missing.error.message, /corrective shape/);
  });

  test("invalid shapes are rejected atomically with a reason", async () => {
    const cases = [
      [fold({ from_deg: 10, to_deg: 10 }), "invalid_argument", /non-zero arc/],
      [fold({ to_deg: 400 }), "invalid_argument", /-180\.\.=180/],
      [fold({ driver: "nope" }), "unknown_id", /node/],
      [fold({ id: "fold shape" }), "invalid_argument", /identifier/],
      [
        fold({
          offsets: [
            { vertex: 5, offset: { x: 0, y: 1 } },
            { vertex: 4, offset: { x: 0, y: 1 } },
          ],
        }),
        "invalid_argument",
        /strictly increasing/,
      ],
      [fold({ offsets: [{ vertex: 9, offset: { x: 0, y: 1 } }] }), "invalid_argument", /outside/],
    ];
    const before = await inspect();
    for (const [shape, code, message] of cases) {
      const rejected = await setShape(0, shape);
      assert.equal(rejected.ok, false, `${JSON.stringify(shape)} must be rejected`);
      assert.equal(rejected.revision, 0, "a rejected shape spends no revision");
      assert.equal(rejected.error.code, code);
      assert.match(rejected.error.message, message);
    }
    // A non-mesh and an unknown attachment are distinct unknown_id failures.
    const sprite = envelope(
      await tools.call("animator_apply", {
        base_revision: 0,
        command: { type: "set_mesh_corrective_shape", attachment: "orbit.head", shape: fold() },
      }),
    );
    assert.equal(sprite.ok, false);
    assert.equal(sprite.error.code, "invalid_argument");
    const unknown = await apply(0, {
      type: "set_mesh_corrective_shape",
      attachment: "no.such.mesh",
      shape: fold(),
    });
    assert.equal(unknown.error.code, "unknown_id");

    const after = await inspect();
    assert.equal(after.revision, 0);
    assert.deepEqual(after.document, before.document, "every rejection left the document untouched");
  });

  test("a stale revision is rejected before the shape is authored", async () => {
    const before = await inspect();
    const rejected = await setShape(7, fold());
    assert.equal(rejected.ok, false);
    assert.equal(rejected.revision, 0);
    assert.equal(rejected.error.code, "stale_revision");
    assert.deepEqual((await inspect()).document, before.document);
  });

  test("undo and redo move the authored shape back and forth", async () => {
    assert.deepEqual(await setShape(0, fold()), { ok: true, revision: 1 });
    assert.deepEqual(envelope(await tools.call("animator_undo", { base_revision: 1 })), {
      ok: true,
      revision: 2,
    });
    assert.deepEqual(shapesOf(await inspect()), []);
    assert.deepEqual(envelope(await tools.call("animator_redo", { base_revision: 2 })), {
      ok: true,
      revision: 3,
    });
    assert.deepEqual(shapesOf(await inspect()), [fold()]);
  });

  test("topology edits remap and protect corrective offsets", async () => {
    await open({ shapes: [fold()] });

    // A corrected vertex cannot be removed, exactly like a keyed one.
    const blocked = await apply(0, {
      type: "remove_mesh_vertex",
      slot: SLOT,
      attachment: ATTACHMENT,
      vertex: 4,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.revision, 0);
    assert.equal(blocked.error.code, "invalid_argument");
    assert.match(blocked.error.message, /pose corrective shape/);

    // Splitting triangle `[0, 1, 4]` at weights `(0.25, 0.375, 0.375)` appends
    // vertex 9 and gives it 0.375 of vertex 4's offset, keeping the sparse list
    // strictly increasing; every other field of the shape is preserved.
    const inserted = await apply(0, {
      type: "insert_mesh_vertex",
      slot: SLOT,
      attachment: ATTACHMENT,
      triangle: 0,
      position: INSERT_POSITION,
    });
    assert.deepEqual(inserted, { ok: true, revision: 1 });
    const afterInsert = await inspect();
    assert.deepEqual(shapesOf(afterInsert), [
      fold({
        offsets: [
          { vertex: 4, offset: { x: 0, y: 1 } },
          { vertex: 9, offset: { x: 0, y: 0.375 } },
        ],
      }),
    ]);
    assert.equal(meshKindOf(afterInsert).vertices.length, 10);

    // Removing an uncorrected vertex remaps every surviving corrective index,
    // and the remapped corrected vertex stays protected.
    const removal = await apply(1, {
      type: "remove_mesh_vertex",
      slot: SLOT,
      attachment: ATTACHMENT,
      vertex: 0,
    });
    assert.deepEqual(removal, { ok: true, revision: 2 });
    const afterRemoval = await inspect();
    assert.deepEqual(shapesOf(afterRemoval), [
      fold({
        offsets: [
          { vertex: 3, offset: { x: 0, y: 1 } },
          { vertex: 8, offset: { x: 0, y: 0.375 } },
        ],
      }),
    ]);

    const stillBlocked = await apply(2, {
      type: "remove_mesh_vertex",
      slot: SLOT,
      attachment: ATTACHMENT,
      vertex: 3,
    });
    assert.equal(stillBlocked.ok, false);
    assert.equal(stillBlocked.revision, 2);
    assert.match(stillBlocked.error.message, /pose corrective shape/);
  });
});
