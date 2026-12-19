// Node checks for the weight commands the mesh weights panel builds
// (`src/meshWeights.ts`).
//
//   node --experimental-strip-types --test tests/mesh-weights.mjs
//
// Every case is the exact command the Rust document receives, so the checks are
// about the payload: one vertex rewritten with its total at 1, locked cells
// quoted bit for bit, the automatic-weight chain matrix, and the part list the
// panel offers. No document, WASM package, browser or build is needed.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ancestorChain,
  automaticWeights,
  chainTo,
  imagePart,
  influenceBones,
  lockedAt,
  normalizeWeights,
  rigidBind,
  setVertexWeight,
  toggleLock,
  vertexTotal,
  weightParts,
  weightTarget,
} from "../src/meshWeights.ts";

const mesh = (rows, extra = {}) => ({
  kind: "mesh",
  asset: "body",
  region: null,
  vertices: [0, 1, 2, 3].map((index) => ({ x: index * 10, y: 0 })),
  uvs: [0, 1, 2, 3].map((index) => ({ x: index / 3, y: 0 })),
  triangles: [
    [0, 1, 2],
    [1, 3, 2],
  ],
  bone_influences: rows,
  ...extra,
});

const target = (kind) => ({ slot: "thigh", source: "probe", kind });

/** Two bones over four vertices, every vertex summing to 1. */
const twoBones = () =>
  mesh([
    { bone: "hip", weights: [0.75, 0.5, 0.25, 1] },
    { bone: "knee", weights: [0.25, 0.5, 0.75, 0] },
  ]);

const weightAt = (command, bone) =>
  command.bone_influences.find((row) => row.bone === bone).weights;

test("a numeric edit renormalizes the free cells and totals one", () => {
  const kind = twoBones();
  const edit = setVertexWeight(target(kind), 1, "hip", 0.2);
  assert.ok(!("error" in edit));
  assert.equal(edit.effective, 0.2);
  assert.equal(edit.clamped, false);
  assert.deepEqual(edit.command.vertices, [1]);
  assert.equal(edit.command.attachment, "probe");
  assert.deepEqual(weightAt(edit.command, "hip"), [0.2]);
  assert.deepEqual(weightAt(edit.command, "knee"), [0.8]);
  assert.equal(vertexTotal(kind, 1), 1, "the source document is untouched");
});

test("a locked cell keeps its value and caps the free budget", () => {
  const kind = twoBones();
  kind.bone_weight_locks = [{ bone: "knee", vertices: [1] }];
  const edit = setVertexWeight(target(kind), 1, "hip", 0.9);
  assert.ok(!("error" in edit));
  assert.equal(edit.effective, 0.5, "the locked knee holds the other half");
  assert.equal(edit.clamped, true);
  assert.deepEqual(weightAt(edit.command, "hip"), [0.5]);
  assert.deepEqual(weightAt(edit.command, "knee"), [0.5], "lock is quoted exactly");
});

test("locked targets and fully locked vertices are refused", () => {
  const kind = twoBones();
  kind.bone_weight_locks = [{ bone: "knee", vertices: [1] }];
  const locked = setVertexWeight(target(kind), 1, "knee", 0.4);
  assert.match(locked.error, /locked for knee/);

  const both = twoBones();
  both.bone_weight_locks = [
    { bone: "hip", vertices: [2] },
    { bone: "knee", vertices: [2] },
  ];
  const none = setVertexWeight(target(both), 2, "hip", 0.1);
  assert.match(none.error, /locked for hip/);

  const single = mesh([{ bone: "hip", weights: [1, 1, 1, 1] }]);
  const only = setVertexWeight(target(single), 0, "hip", 0.4);
  assert.match(only.error, /Only one influence/);

  const added = setVertexWeight(target(single), 0, "knee", 0.4);
  assert.deepEqual(weightAt(added.command, "hip"), [0.6], "a new bone can take mass");

  const outOfRange = setVertexWeight(target(single), 9, "hip", 0.4);
  assert.match(outOfRange.error, /Choose a mesh vertex/);
});

test("an edit can add a new influence row for the selected vertex only", () => {
  const kind = mesh([{ bone: "hip", weights: [1, 1, 1, 1] }]);
  const edit = setVertexWeight(target(kind), 2, "knee", 0.4);
  assert.ok(!("error" in edit));
  assert.deepEqual(influenceBones(kind), ["hip"], "the source keeps one row");
  assert.deepEqual(weightAt(edit.command, "hip"), [0.6]);
  assert.deepEqual(weightAt(edit.command, "knee"), [0.4]);
});

test("rigid binding gives every vertex full weight on one bone", () => {
  const kind = twoBones();
  const bound = rigidBind(target(kind), "hip");
  assert.ok(!("error" in bound));
  assert.deepEqual(bound.command.vertices, [0, 1, 2, 3]);
  assert.deepEqual(weightAt(bound.command, "hip"), [1, 1, 1, 1]);
  assert.deepEqual(weightAt(bound.command, "knee"), [0, 0, 0, 0]);
  assert.deepEqual(bound.reduced, []);
});

test("rigid binding keeps locked mass and refuses a conflicting lock", () => {
  const kind = twoBones();
  kind.bone_weight_locks = [{ bone: "knee", vertices: [2] }];
  const bound = rigidBind(target(kind), "hip");
  assert.ok(!("error" in bound));
  assert.deepEqual(weightAt(bound.command, "hip"), [1, 1, 0.25, 1]);
  assert.deepEqual(weightAt(bound.command, "knee"), [0, 0, 0.75, 0]);
  assert.deepEqual(bound.reduced, [2]);

  const conflict = twoBones();
  conflict.bone_weight_locks = [{ bone: "hip", vertices: [0] }];
  const refused = rigidBind(target(conflict), "hip");
  assert.match(refused.error, /Vertex 0 is locked on hip/);
});

test("rigid binding spends only the unlocked budget and refuses without a command", () => {
  // Two locked bones pin two vertices: one keeps a share the target cannot use,
  // the other is fully locked, so the target gets nothing there.
  const kind = twoBones();
  kind.bone_influences = [
    { bone: "hip", weights: [0.75, 0.5, 0.25, 1] },
    { bone: "knee", weights: [0.25, 0.5, 0.75, 0] },
    { bone: "ankle", weights: [0, 0, 0, 1] },
  ];
  kind.bone_weight_locks = [
    { bone: "knee", vertices: [2] },
    { bone: "ankle", vertices: [3] },
  ];
  const bound = rigidBind(target(kind), "hip");
  assert.ok(!("error" in bound));
  // Vertex 2 keeps its locked 0.75 knee share, vertex 3 keeps its locked 1.0
  // ankle share, and only the remaining budget reaches the target bone.
  assert.deepEqual(weightAt(bound.command, "hip"), [1, 1, 0.25, 0]);
  assert.deepEqual(weightAt(bound.command, "knee"), [0, 0, 0.75, 0]);
  assert.deepEqual(weightAt(bound.command, "ankle"), [0, 0, 0, 1]);
  assert.deepEqual(bound.reduced, [2, 3]);

  // A target lock that already holds the whole free budget is not a conflict.
  const agreeing = twoBones();
  agreeing.bone_weight_locks = [{ bone: "hip", vertices: [3] }];
  assert.ok(!("error" in rigidBind(target(agreeing), "hip")));

  // A conflicting target lock refuses and hands back no command at all, so no
  // caller can apply half of the binding.
  const refused = twoBones();
  refused.bone_weight_locks = [{ bone: "knee", vertices: [1] }];
  const refusal = rigidBind(target(refused), "knee");
  assert.equal("command" in refusal, false);
  assert.match(refusal.error, /Vertex 1 is locked on knee/);
});

test("automatic weights send the chain and an open lock matrix", () => {
  const kind = twoBones();
  const auto = automaticWeights(target(kind), ["hip", "knee"]);
  assert.ok(!("error" in auto));
  assert.equal(auto.command.type, "assign_automatic_mesh_weights");
  assert.deepEqual(auto.command.chain, ["hip", "knee"]);
  assert.deepEqual(auto.command.vertices, [0, 1, 2, 3]);
  assert.deepEqual(auto.command.locks, [
    [null, null, null, null],
    [null, null, null, null],
  ]);
  assert.match(automaticWeights(target(kind), []).error, /Choose the bone chain/);
});

test("normalization covers every vertex with an unlocked matrix", () => {
  const kind = twoBones();
  const normalize = normalizeWeights(target(kind));
  assert.ok(!("error" in normalize));
  assert.equal(normalize.command.type, "normalize_mesh_weights");
  assert.deepEqual(normalize.command.vertices, [0, 1, 2, 3]);
  assert.deepEqual(normalize.command.locks, [
    [false, false, false, false],
    [false, false, false, false],
  ]);
});

test("a lock toggle replaces the whole lock set in influence order", () => {
  const kind = twoBones();
  kind.bone_weight_locks = [{ bone: "knee", vertices: [3, 1] }];
  const added = toggleLock(target(kind), "hip", 2, true);
  assert.ok(!("error" in added));
  assert.deepEqual(added.command.locks, [
    { bone: "hip", vertices: [2] },
    { bone: "knee", vertices: [1, 3] },
  ]);
  const cleared = toggleLock(target(kind), "knee", 1, false);
  assert.ok(lockedAt(kind, "knee", 1), "the source document keeps its lock");
  assert.deepEqual(cleared.command.locks, [{ bone: "knee", vertices: [3] }]);
  const removed = toggleLock(
    { ...target(kind), kind: { ...kind, bone_weight_locks: [{ bone: "knee", vertices: [3] }] } },
    "knee",
    3,
    false,
  );
  assert.deepEqual(removed.command.locks, [], "the last lock clears the field");
  assert.match(toggleLock(target(kind), "ankle", 0, true).error, /does not influence/);
});

test("the chain helpers keep document order and reject outsiders", () => {
  const nodes = [
    { id: "root", parent: null },
    { id: "hip", parent: "root" },
    { id: "knee", parent: "hip" },
    { id: "foot", parent: "knee" },
    { id: "arm", parent: "root" },
  ];
  assert.deepEqual(ancestorChain(nodes, "foot"), ["root", "hip", "knee", "foot"]);
  assert.deepEqual(chainTo(nodes, "hip", "foot"), ["hip", "knee", "foot"]);
  assert.deepEqual(chainTo(nodes, "hip", "hip"), ["hip"]);
  assert.equal(chainTo(nodes, "arm", "foot"), null);
  assert.deepEqual(ancestorChain(nodes, "missing"), []);
});

const point = (x, y) => ({ x, y });
const transform = { translation: point(0, 0), rotation_rad: 0, scale: point(1, 1) };

/** One image part, one contour mesh and one linked mesh over the same slot. */
const document = {
  schema_version: 3,
  name: "Parts",
  units: { pixels_per_unit: 1 },
  textures: { body: "parts/body.png" },
  skeleton: {
    nodes: [
      { id: "root", name: "Root", parent: null, rest: transform, local: transform, length: null },
      { id: "hip", name: "Hip", parent: "root", rest: transform, local: transform, length: 100 },
    ],
  },
  clips: [],
  masks: [],
  poses: [],
  default_skin: "default",
  slots: [
    { id: "leg", name: "Leg", bone: "hip", layer: "base", default_attachment: "part", draw_order: 0 },
    { id: "decal", name: "Decal", bone: "hip", layer: "base", default_attachment: "link", draw_order: 1 },
  ],
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [
        {
          slot: "leg",
          attachments: [
            {
              id: "part",
              name: "Part",
              pivot: { offset: point(0, 0), rotation_rad: 0 },
              kind: { kind: "image", asset: "body", region: [0, 0, 8, 8], size: point(8, 8) },
            },
            {
              id: "contour",
              name: "Contour",
              pivot: { offset: point(0, 0), rotation_rad: 0 },
              kind: mesh([{ bone: "hip", weights: [1, 1, 1, 1] }]),
            },
          ],
        },
        {
          slot: "decal",
          attachments: [
            {
              id: "link",
              name: "Link",
              pivot: { offset: point(0, 0), rotation_rad: 0 },
              kind: { kind: "linked_mesh", source: "contour", asset: "body", region: null },
            },
          ],
        },
      ],
    },
  ],
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
};

test("the part list resolves images, meshes and links with their sources", () => {
  const parts = weightParts(document, "default");
  assert.deepEqual(
    parts.map(({ key, kind, source, vertices }) => ({ key, kind, source, vertices })),
    [
      { key: "leg/part", kind: "image", source: "part", vertices: 0 },
      { key: "leg/contour", kind: "mesh", source: "contour", vertices: 4 },
      { key: "decal/link", kind: "linked_mesh", source: "contour", vertices: 4 },
    ],
  );
  assert.equal(parts[0].bone, "hip");
  assert.deepEqual(weightParts(document, "missing"), []);

  const image = imagePart(document, "default", "leg/part");
  assert.deepEqual(image, {
    slot: "leg",
    attachment: "part",
    asset: "body",
    region: [0, 0, 8, 8],
  });
  assert.equal(imagePart(document, "default", "leg/contour"), undefined);

  const linked = weightTarget(document, "default", "decal/link");
  assert.equal(linked.source, "contour", "a link edits its concrete source");
  assert.equal(linked.slot, "decal");
  assert.equal(linked.kind.vertices.length, 4);
  assert.equal(weightTarget(document, "default", "leg/part"), undefined);
});
