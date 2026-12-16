// Focused standalone MCP checks for the mesh weight command surface.
//
// The standalone server loads the committed `crates/wasm/pkg` module, so these
// tests exercise the real WebAssembly store a client reaches over this surface:
// `animator_apply` routes each weight command straight into the Rust document
// store, and `animator_inspect` in snapshot mode reports the resulting weights,
// locks, revision and undo state exactly as the store serialises them.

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
const ATTACHMENT = "orbit.thigh.L";

/// Orbit's first slot replaced by a four-vertex weighted quad over two bones.
///
/// Weights are `thigh.L = [1, 1, 0.5, 0.5]` and `shin.L = [0, 0, 0.5, 0.5]`,
/// so every vertex sums to 1 and a lock on either bone pins a known value.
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
        vertices: [
          { x: -1, y: -1 },
          { x: 1, y: -1 },
          { x: 1, y: 1 },
          { x: -1, y: 1 },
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
        bone_influences: [
          { bone: "thigh.L", weights: [1, 1, 0.5, 0.5] },
          { bone: "shin.L", weights: [0, 0, 0.5, 0.5] },
        ],
      },
    },
  ];
  return JSON.stringify(document);
};

const meshKind = (snapshot) =>
  snapshot.document.skins[0].slots.find((slot) => slot.slot === SLOT).attachments[0].kind;

const weightsOf = (kind, bone) =>
  kind.bone_influences.find((influence) => influence.bone === bone).weights;

const lockOf = (kind, bone) => (kind.bone_weight_locks ?? []).find((lock) => lock.bone === bone);

/// Sums accumulated by Rust are not exact in the last bit, so totals are
/// compared with the document's own influence-sum tolerance.
const assertSumsToOne = (kind, indices) => {
  for (const bone of ["thigh.L", "shin.L"]) {
    const weights = weightsOf(kind, bone);
    for (const index of indices) {
      assert.ok(Number.isFinite(weights[index]), `${bone} weight ${index}`);
    }
  }
  for (const index of indices) {
    const total = weightsOf(kind, "thigh.L")[index] + weightsOf(kind, "shin.L")[index];
    assert.ok(Math.abs(total - 1) <= 1e-9, `vertex ${index} sums to ${total}`);
  }
};

describe("standalone mesh weight commands", () => {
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

  test("set_mesh_vertex_weights replaces only the selected vertices", async () => {
    const response = await apply(0, {
      type: "set_mesh_vertex_weights",
      slot: SLOT,
      attachment: ATTACHMENT,
      vertices: [2, 3],
      bone_influences: [
        { bone: "thigh.L", weights: [0.25, 0.25] },
        { bone: "shin.L", weights: [0.75, 0.75] },
      ],
    });
    assert.deepEqual(response, { ok: true, revision: 1 });

    const snapshot = await inspect();
    assert.equal(snapshot.revision, 1);
    const kind = meshKind(snapshot);
    assert.deepEqual(weightsOf(kind, "thigh.L"), [1, 1, 0.25, 0.25]);
    assert.deepEqual(weightsOf(kind, "shin.L"), [0, 0, 0.75, 0.75]);
  });

  test("assign_automatic_mesh_weights fills a chain and honors per-call locks", async () => {
    const response = await apply(0, {
      type: "assign_automatic_mesh_weights",
      slot: SLOT,
      attachment: ATTACHMENT,
      chain: ["thigh.L", "shin.L"],
      vertices: [0, 1, 2, 3],
      locks: [
        [1, 1, null, null],
        [0, 0, null, null],
      ],
    });
    assert.deepEqual(response, { ok: true, revision: 1 });

    const kind = meshKind(await inspect());
    const thigh = weightsOf(kind, "thigh.L");
    const shin = weightsOf(kind, "shin.L");
    assert.deepEqual(thigh.slice(0, 2), [1, 1]);
    assert.deepEqual(shin.slice(0, 2), [0, 0]);
    // Free cells were reassigned from the chain and still sum to 1 per vertex.
    assertSumsToOne(kind, [0, 1, 2, 3]);
  });

  test("normalize, smooth and prune keep persistent locks pinned", async () => {
    assert.deepEqual(
      await apply(0, {
        type: "set_mesh_weight_locks",
        slot: SLOT,
        attachment: ATTACHMENT,
        locks: [{ bone: "thigh.L", vertices: [2, 3] }],
      }),
      { ok: true, revision: 1 },
    );

    assert.deepEqual(
      await apply(1, {
        type: "normalize_mesh_weights",
        slot: SLOT,
        attachment: ATTACHMENT,
        vertices: [0, 1, 2, 3],
        locks: [
          [false, false, false, false],
          [false, false, false, false],
        ],
      }),
      { ok: true, revision: 2 },
    );
    assert.deepEqual(weightsOf(meshKind(await inspect()), "thigh.L"), [1, 1, 0.5, 0.5]);

    assert.deepEqual(
      await apply(2, {
        type: "smooth_mesh_weights",
        slot: SLOT,
        attachment: ATTACHMENT,
        vertices: [0, 1, 2, 3],
        locks: [
          [false, false, false, false],
          [false, false, false, false],
        ],
        iterations: 2,
        strength: 0.5,
        prune_threshold: 0.0,
      }),
      { ok: true, revision: 3 },
    );
    let kind = meshKind(await inspect());
    assert.deepEqual(weightsOf(kind, "thigh.L").slice(2), [0.5, 0.5]);
    assert.deepEqual(lockOf(kind, "thigh.L").vertices, [2, 3]);

    assert.deepEqual(
      await apply(3, {
        type: "prune_mesh_weights",
        slot: SLOT,
        attachment: ATTACHMENT,
        vertices: [0, 1, 2, 3],
        locks: [
          [false, false, false, false],
          [false, false, false, false],
        ],
        threshold: 0.1,
      }),
      { ok: true, revision: 4 },
    );
    kind = meshKind(await inspect());
    assert.deepEqual(weightsOf(kind, "thigh.L").slice(2), [0.5, 0.5]);
    assertSumsToOne(kind, [0, 1, 2, 3]);
  });

  test("a locked weight rejects a conflicting replacement without a revision bump", async () => {
    assert.deepEqual(
      await apply(0, {
        type: "set_mesh_weight_locks",
        slot: SLOT,
        attachment: ATTACHMENT,
        locks: [{ bone: "thigh.L", vertices: [0, 1, 2] }],
      }),
      { ok: true, revision: 1 },
    );
    const before = await inspect();

    const rejected = await apply(1, {
      type: "set_mesh_vertex_weights",
      slot: SLOT,
      attachment: ATTACHMENT,
      vertices: [0],
      bone_influences: [
        { bone: "thigh.L", weights: [0.5] },
        { bone: "shin.L", weights: [0.5] },
      ],
    });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.revision, 1);
    assert.equal(rejected.error.code, "invalid_argument");
    assert.match(rejected.error.message, /must equal its locked value 1/);
    assert.deepEqual(await inspect(), before);

    // The locked bone may be omitted from the rows: it keeps its locked value
    // and the remaining mass is checked against it.
    assert.deepEqual(
      await apply(1, {
        type: "set_mesh_vertex_weights",
        slot: SLOT,
        attachment: ATTACHMENT,
        vertices: [2],
        bone_influences: [{ bone: "shin.L", weights: [0.5] }],
      }),
      { ok: true, revision: 2 },
    );
    assert.deepEqual(weightsOf(meshKind(await inspect()), "thigh.L"), [1, 1, 0.5, 0.5]);
  });

  test("a rejected command leaves the document, revision and weights untouched", async () => {
    assert.deepEqual(
      await apply(0, {
        type: "set_mesh_vertex_weights",
        slot: SLOT,
        attachment: ATTACHMENT,
        vertices: [0],
        bone_influences: [
          { bone: "thigh.L", weights: [0.5] },
          { bone: "shin.L", weights: [0.5] },
        ],
      }),
      { ok: true, revision: 1 },
    );
    const before = await inspect();

    const failed = await apply(1, {
      type: "batch",
      commands: [
        {
          type: "normalize_mesh_weights",
          slot: SLOT,
          attachment: ATTACHMENT,
          vertices: [2, 3],
          locks: [
            [false, false],
            [false, false],
          ],
        },
        {
          type: "smooth_mesh_weights",
          slot: SLOT,
          attachment: ATTACHMENT,
          vertices: [2, 3],
          locks: [
            [false, false],
            [false, false],
          ],
          iterations: 1,
          strength: 2.0,
          prune_threshold: 0.0,
        },
      ],
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.error.code, "invalid_argument");
    assert.equal(failed.revision, 1);
    assert.deepEqual(await inspect(), before);
  });

  test("stale revisions are refused and undo restores weights and locks exactly", async () => {
    const first = await apply(0, {
      type: "set_mesh_vertex_weights",
      slot: SLOT,
      attachment: ATTACHMENT,
      vertices: [0],
      bone_influences: [
        { bone: "thigh.L", weights: [0.5] },
        { bone: "shin.L", weights: [0.5] },
      ],
    });
    assert.deepEqual(first, { ok: true, revision: 1 });
    const afterWeights = await inspect();

    assert.deepEqual(
      await apply(1, {
        type: "set_mesh_weight_locks",
        slot: SLOT,
        attachment: ATTACHMENT,
        locks: [{ bone: "shin.L", vertices: [0, 1] }],
      }),
      { ok: true, revision: 2 },
    );
    const afterLocks = await inspect();

    const stale = await apply(1, {
      type: "normalize_mesh_weights",
      slot: SLOT,
      attachment: ATTACHMENT,
      vertices: [0],
      locks: [[false], [false]],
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
    const undone = await inspect();
    assert.equal(meshKind(undone).bone_weight_locks, undefined);
    assert.deepEqual(meshKind(undone), meshKind(afterWeights));

    assert.deepEqual(envelope(await tools.call("animator_undo", { base_revision: 3 })), {
      ok: true,
      revision: 4,
    });
    assert.deepEqual(
      weightsOf(meshKind(await inspect()), "thigh.L"),
      [1, 1, 0.5, 0.5],
      "undo restores the original weights",
    );

    assert.deepEqual(envelope(await tools.call("animator_redo", { base_revision: 4 })), {
      ok: true,
      revision: 5,
    });
    assert.deepEqual(meshKind(await inspect()), meshKind(afterWeights));
    assert.deepEqual(envelope(await tools.call("animator_redo", { base_revision: 5 })), {
      ok: true,
      revision: 6,
    });
    assert.deepEqual(meshKind(await inspect()), meshKind(afterLocks));
  });

  test("malformed weight payloads fail without an accepted revision", async () => {
    const malformed = [
      { type: "set_mesh_vertex_weights", slot: SLOT, attachment: ATTACHMENT, vertices: [] },
      {
        type: "smooth_mesh_weights",
        slot: SLOT,
        attachment: ATTACHMENT,
        vertices: [0],
        locks: [[false], [false]],
        iterations: 1,
        strength: 0.5,
      },
    ];
    for (const command of malformed) {
      const response = await apply(0, command);
      assert.equal(response.ok, false, command.type);
      assert.equal(response.revision, 0, command.type);
      assert.equal(response.error.code, "parse_error", command.type);
    }

    // Out-of-range values parse but are refused by the command's own guards.
    const outOfRange = await apply(0, {
      type: "prune_mesh_weights",
      slot: SLOT,
      attachment: ATTACHMENT,
      vertices: [0],
      locks: [[false], [false]],
      threshold: 2.0,
    });
    assert.equal(outOfRange.ok, false);
    assert.equal(outOfRange.revision, 0);
    assert.equal(outOfRange.error.code, "invalid_argument");
    assert.equal((await inspect()).revision, 0);
  });
});
