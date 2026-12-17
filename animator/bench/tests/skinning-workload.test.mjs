//! Checks for the matched skinning workload used by `skinning-match.mjs`.
//!
//! The browser comparison is only matched if both sides read the same data, so
//! these tests pin the workload's determinism, its weight range and the reference
//! math against hand-computed affine transforms. No timing is asserted.

import assert from "node:assert/strict";
import { test } from "node:test";

import { buildSkinningWorkload, maxDifference, skinCpu } from "../skinning-workload.mjs";

test("the workload is deterministic and bounded", () => {
  const first = buildSkinningWorkload({ vertices: 512 });
  const second = buildSkinningWorkload({ vertices: 512 });
  assert.equal(first.vertices, 512);
  assert.equal(first.positions.length, 1024);
  assert.deepEqual(Array.from(first.positions), Array.from(second.positions));
  assert.deepEqual(Array.from(first.weights), Array.from(second.weights));
  assert.deepEqual(first.bones, second.bones);
  for (const weight of first.weights) {
    assert.ok(weight >= 0 && weight <= 1, `weight ${weight} out of range`);
  }
});

test("a zero weight follows the first bone and a one weight the second", () => {
  const work = buildSkinningWorkload({ vertices: 4 });
  const [first, second] = work.bones;
  const positions = Float32Array.from([3, -2, 0, 0, 7, 5, -1.5, 2.25]);
  const zero = skinCpu({ vertices: 4, positions, weights: Float32Array.from([0, 0, 0, 0]), bones: work.bones });
  const one = skinCpu({ vertices: 4, positions, weights: Float32Array.from([1, 1, 1, 1]), bones: work.bones });
  for (let index = 0; index < 4; index += 1) {
    const x = positions[index * 2];
    const y = positions[index * 2 + 1];
    assert.ok(Math.abs(zero[index * 2] - (first.a * x + first.c * y + first.tx)) < 1e-6);
    assert.ok(Math.abs(zero[index * 2 + 1] - (first.b * x + first.d * y + first.ty)) < 1e-6);
    assert.ok(Math.abs(one[index * 2] - (second.a * x + second.c * y + second.tx)) < 1e-6);
    assert.ok(Math.abs(one[index * 2 + 1] - (second.b * x + second.d * y + second.ty)) < 1e-6);
  }
});

test("a half weight is the midpoint of the two bones", () => {
  const work = buildSkinningWorkload({ vertices: 2 });
  const positions = Float32Array.from([10, 20, -4, 6]);
  const weights = Float32Array.from([0.5, 0]);
  const out = skinCpu({ vertices: 2, positions, weights, bones: work.bones });
  const [first, second] = work.bones;
  const x = positions[0];
  const y = positions[1];
  const expectedX = (first.a * x + first.c * y + first.tx + second.a * x + second.c * y + second.tx) / 2;
  const expectedY = (first.b * x + first.d * y + first.ty + second.b * x + second.d * y + second.ty) / 2;
  assert.ok(Math.abs(out[0] - expectedX) < 1e-5);
  assert.ok(Math.abs(out[1] - expectedY) < 1e-5);
});

test("the difference helper reports the largest component change", () => {
  assert.equal(maxDifference(Float32Array.from([1, 2]), Float32Array.from([1, 2])), 0);
  assert.equal(maxDifference(Float32Array.from([1, 2]), Float32Array.from([1, 2.5])), 0.5);
});
