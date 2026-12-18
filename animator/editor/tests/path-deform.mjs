// Pure keyed-path-deformation geometry, without a browser.
//
//   node --experimental-strip-types --test tests/path-deform.mjs
//
// The panel and the stage share this model: authored point order, sparse
// offsets merged from one grip drag, the sampled displacement at a time, and the
// deformed guide the overlay paints.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  deformBonePath,
  offsetMap,
  restPoints,
  sampleOffset,
  sparse,
  trackPoints,
  withOffset,
} from "../src/pathDeform.ts";

const bonePath = () => ({
  kind: "bone_path",
  chain: ["root", "mid", "tip"],
  start: 0,
  spacing: 1,
  path: {
    start: { x: 0, y: 0 },
    segments: [
      { kind: "line", to: { x: 2, y: 0 } },
      {
        kind: "cubic",
        control1: { x: 3, y: 1 },
        control2: { x: 4, y: 1 },
        to: { x: 5, y: 0 },
      },
    ],
    closed: false,
  },
});

const weightedPath = () => ({
  kind: "weighted_path",
  chain: ["root", "mid", "tip"],
  start: 0,
  spacing: 1,
  path: {
    start: { point: { x: 0, y: 0 } },
    segments: [
      { kind: "line", to: { point: { x: 2, y: 0 } } },
    ],
  },
});

const linear = { mode: "linear" };

test("authored points read in start, control and end order", () => {
  assert.deepEqual(restPoints(bonePath()), [
    { x: 0, y: 0 },
    { x: 2, y: 0 },
    { x: 3, y: 1 },
    { x: 4, y: 1 },
    { x: 5, y: 0 },
  ]);
  assert.deepEqual(restPoints(weightedPath()), [
    { x: 0, y: 0 },
    { x: 2, y: 0 },
  ]);
});

test("a bound track keeps its topology points", () => {
  const deform = {
    topology: { points: [{ x: 0, y: 0 }, { x: 9, y: 9 }], closed: false },
    keys: [],
  };
  assert.deepEqual(trackPoints(deform, bonePath()), deform.topology.points);
  assert.equal(trackPoints(undefined, bonePath()).length, 5);
});

test("one grip drag merges into the sparse offset list", () => {
  const first = withOffset(undefined, 1, { x: 2, y: 0 }, { x: 2.5, y: 1 });
  assert.deepEqual(first, [{ point: 1, offset: { x: 0.5, y: 1 } }]);
  const key = { time_s: 0, offsets: first, interpolation: linear };
  const second = withOffset(key, 3, { x: 4, y: 1 }, { x: 4, y: 2.5 });
  assert.deepEqual(second, [
    { point: 1, offset: { x: 0.5, y: 1 } },
    { point: 3, offset: { x: 0, y: 1.5 } },
  ]);
  // Returning to rest drops the point instead of keeping a zero entry.
  assert.deepEqual(withOffset(key, 1, { x: 2, y: 0 }, { x: 2, y: 0 }), []);
});

test("sparse offsets are canonical and reject repeats by index order", () => {
  const list = sparse([
    [3, { x: 0, y: 1 }],
    [0, { x: 1, y: 0 }],
    [2, { x: 0, y: 0 }],
  ]);
  assert.deepEqual(list.map((entry) => entry.point), [0, 3]);
});

test("sampling holds outside the keys and eases between them", () => {
  const keys = [
    { time_s: 0, offsets: [{ point: 1, offset: { x: 0, y: 0 } }], interpolation: linear },
    { time_s: 1, offsets: [{ point: 1, offset: { x: 2, y: 4 } }], interpolation: linear },
  ];
  assert.deepEqual(sampleOffset(keys, -0.5, 1), { x: 0, y: 0 });
  assert.deepEqual(sampleOffset(keys, 2, 1), { x: 2, y: 4 });
  assert.deepEqual(sampleOffset(keys, 0.5, 1), { x: 1, y: 2 });
  assert.deepEqual(sampleOffset(keys, 0.5, 0), { x: 0, y: 0 });
  const stepped = [{ ...keys[0], interpolation: { mode: "stepped" } }, keys[1]];
  assert.deepEqual(sampleOffset(stepped, 0.5, 1), { x: 0, y: 0 });
});

test("the deformed guide applies offsets to the drawn path", () => {
  const key = {
    time_s: 0,
    offsets: [
      { point: 3, offset: { x: 0.5, y: -1 } },
      { point: 0, offset: { x: 1, y: 1 } },
    ],
    interpolation: linear,
  };
  assert.deepEqual(offsetMap(key).get(3), { x: 0.5, y: -1 });
  const drawn = deformBonePath(bonePath().path, key);
  assert.deepEqual(drawn.start, { x: 1, y: 1 });
  assert.deepEqual(drawn.segments[1].control2, { x: 4.5, y: 0 });
  assert.deepEqual(drawn.segments[1].to, { x: 5, y: 0 });
  assert.deepEqual(deformBonePath(bonePath().path, undefined), bonePath().path);
});
