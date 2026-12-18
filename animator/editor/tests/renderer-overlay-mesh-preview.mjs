import assert from "node:assert/strict";
import {
  blendedCorrectiveOffsets,
  correctiveShapeWeight,
  deformVertices,
} from "../src/renderer/overlays/meshPreview.ts";

const nodes = [
  { id: "base", local: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } } },
  { id: "end", local: { translation: { x: 0, y: 0 }, rotation_rad: Math.PI / 2, scale: { x: 1, y: 1 } } },
];
const identity = { m11: 1, m12: 0, m21: 0, m22: 1, tx: 0, ty: 0 };
const shape = (overrides = {}) => ({
  id: "bend",
  name: "",
  driver: "end",
  from_deg: 0,
  to_deg: 90,
  offsets: [
    { vertex: 2, offset: { x: 4, y: -3 } },
    { vertex: 1, offset: { x: 1, y: 1 } },
  ],
  ...overrides,
});

// The full arc, its neutral ends and wrapped angles match the runtime blend.
assert.equal(correctiveShapeWeight(90, 0, 90), 1);
assert.equal(correctiveShapeWeight(0, 0, 90), 0);
assert.equal(correctiveShapeWeight(90, 0, 90), 1);
assert.equal(correctiveShapeWeight(180, 90, 270), 0.5);
assert.ok(Math.abs(correctiveShapeWeight(45, 0, 90) - 0.5) < 1e-12);
assert.equal(correctiveShapeWeight(-45, 0, 90), 0);
assert.equal(correctiveShapeWeight(0, 0, 0), 0);
assert.equal(correctiveShapeWeight(Number.NaN, 0, 90), 0);

// Two shapes add, the attachment linear part rotates the offset, and a missing
// driver contributes nothing.
const offsets = blendedCorrectiveOffsets(
  [
    shape(),
    shape({ id: "other", offsets: [{ vertex: 2, offset: { x: 0, y: 2 } }] }),
    shape({ id: "missing", driver: "absent" }),
  ],
  nodes,
  { m11: 0, m12: -1, m21: 1, m22: 0, tx: 9, ty: 9 },
);
assert.deepEqual(offsets, [
  { vertex: 1, offset: { x: -1, y: 1 } },
  { vertex: 2, offset: { x: 1, y: 4 } },
]);
assert.deepEqual(blendedCorrectiveOffsets([], nodes, identity), []);

// A sampled deformation marks the vertices of both bracketing keys, and the
// key that holds before the first and after the last time.
const track = {
  attachment: "fabric",
  geometry: { vertices: [], triangles: [] },
  keys: [
    { time_s: 0.5, offsets: [{ vertex: 1, offset: { x: 1, y: 0 } }], interpolation: { mode: "linear" } },
    { time_s: 1.5, offsets: [{ vertex: 3, offset: { x: 0, y: 1 } }], interpolation: { mode: "linear" } },
  ],
};
assert.deepEqual(deformVertices(track, 0), [1]);
assert.deepEqual(deformVertices(track, 0.5), [1]);
assert.deepEqual(deformVertices(track, 1), [1, 3]);
assert.deepEqual(deformVertices(track, 2), [3]);
assert.deepEqual(deformVertices(undefined, 0.5), []);
assert.deepEqual(deformVertices({ ...track, keys: [] }, 0.5), []);
console.log("mesh preview helpers: weights, offsets and deform vertices agree with the runtime");
