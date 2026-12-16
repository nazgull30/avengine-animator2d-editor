// node --experimental-strip-types --test tests/weight-stroke.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { weightStroke } from "../src/weightStroke.ts";

function stroke(delta) {
  const kind = {
    bone_influences: [
      { bone: "paint", weights: [0, 0.1, 0.5, 1] },
      { bone: "a", weights: [0.25, 0.2, 0.5, 0] },
      { bone: "b", weights: [0.5, 0.3, 0, 0] },
      { bone: "c", weights: [0.25, 0.4, 0, 0] },
    ],
    bone_weight_locks: [{ bone: "paint", vertices: [2] }, { bone: "c", vertices: [0, 1, 3] }],
  };
  const mesh = { slot: "s", attachment: "m", positions: [0, 10, 20, 30].map(x => ({ x, y: 1 })) };
  const before = structuredClone(kind);
  const draft = weightStroke({ mesh, kind, bone: "paint", radius: 2, delta });
  for (const x of [-5, 35, -5]) draft.sweep({ x, y: 0 });
  assert.deepEqual(kind, before);
  return draft.command;
}

test("a fast pass and retrace affect each eligible vertex once and preserve locked cells", () => {
  const { vertices, bone_influences: rows } = stroke(0.375);
  assert.deepEqual(vertices, [0, 1]);
  assert.deepEqual(rows.map(row => row.weights[0]), [0.375, 0.125, 0.25, 0.25]);
  assert.equal(rows[3].weights[1], 0.4);
  assert.equal(rows[0].weights[1], 0.475);
  assert.ok(Math.abs(rows.reduce((sum, row) => sum + row.weights[1], 0) - 1) < 1e-12);
});

test("saturation respects the locked budget and reduction splits between zero peers", () => {
  assert.deepEqual(stroke(1).bone_influences[0].weights, [0.75, 0.6]);
  const { vertices, bone_influences: rows } = stroke(-1);
  assert.deepEqual(vertices, [1, 3]);
  assert.deepEqual(rows.map(row => row.weights[1]), [0, 0.5, 0.5, 0]);
});

test("a brush stroke on a link edits the canonical source attachment", () => {
  const kind = { bone_influences: [{ bone: "paint", weights: [0, 0] }, { bone: "a", weights: [1, 1] }] };
  const positions = [{ x: 0, y: 0 }, { x: 10, y: 0 }];
  // A linked mesh draws its own identity but shares the source geometry, and the
  // weight commands only accept concrete meshes.
  const linked = { slot: "body", attachment: "link", source_attachment: "source", positions };
  const plain = { slot: "body", attachment: "source", source_attachment: "source", positions };
  const linkedStroke = weightStroke({ mesh: linked, kind, bone: "paint", radius: 2, delta: 0.5 });
  linkedStroke.sweep({ x: 0, y: 0 });
  const plainStroke = weightStroke({ mesh: plain, kind, bone: "paint", radius: 2, delta: 0.5 });
  plainStroke.sweep({ x: 0, y: 0 });

  assert.equal(linkedStroke.command.attachment, "source");
  assert.deepEqual(linkedStroke.command, plainStroke.command);
  assert.equal(linkedStroke.command.vertices.length, 1);
});
