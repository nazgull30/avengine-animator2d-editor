// node --experimental-strip-types --test tests/setup-bone-pick.mjs
//
// Setup bone picking over a synthetic rig: the drawn joint and shaft geometry,
// the reach of each feature, the joint-over-shaft priority that keeps a shared
// origin on the joint, and the mirrored projection. Every check reads numbers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { boneHitAt, boneHits } from "../src/renderer/overlays/bones.ts";

/** World matrices with no rotation or scale: a bone along +X from (tx, ty). */
const bone = (tx, ty, m11 = 1, m21 = 0) => ({
  m11,
  m12: 0,
  m21,
  m22: 1,
  tx,
  ty,
});
const view = { x: 0, y: 0, scale: 1 };
const nodes = [
  { id: "root", world: bone(0, 0) },
  { id: "arm", world: bone(0, 0) },
  { id: "tip", world: bone(40, 0) },
];
const skeleton = [
  { id: "root", length: 40 },
  { id: "arm", length: 40 },
  { id: "tip", length: null },
];

test("a joint and its shaft project through the shared view", () => {
  const hits = boneHits(skeleton, nodes, view);
  assert.deepEqual(
    hits.map((hit) => [hit.id, Math.round(hit.start.x), Math.round(hit.start.y), Math.round(hit.length)]),
    [
      ["root", 0, 0, 40],
      ["arm", 0, 0, 40],
      ["tip", 40, 0, 0],
    ],
  );
  // Screen Y grows downwards, so a bone along world +Y points up the screen.
  const [up] = boneHits([{ id: "arm", length: 10 }], [{ id: "arm", world: bone(0, 0, 0, 1) }], view);
  assert.equal(Math.round(up.end.y), -10);
});

test("a click inside a shaft picks that bone and outside it picks nothing", () => {
  const hits = boneHits(skeleton, nodes, view);
  assert.equal(boneHitAt(hits, { x: 20, y: 2 }), "arm");
  assert.equal(boneHitAt(hits, { x: 20, y: 20 }), null);
  assert.equal(boneHitAt(hits, { x: -30, y: 0 }), null);
});

test("a joint wins over the shaft of another bone at the same point", () => {
  // The root shaft and the arm shaft overlap exactly; the later bone is drawn
  // on top, and a shared origin stays on one of them rather than nothing.
  const hits = boneHits(skeleton, nodes, view);
  assert.equal(boneHitAt(hits, { x: 3, y: 1 }), "arm");
  // A zero-length bone is a joint-only target at its origin.
  assert.equal(boneHitAt(hits, { x: 40, y: 1 }), "tip");
});

test("the mirrored view reflects the shaft and keeps the joint reachable", () => {
  const hits = boneHits(skeleton, nodes, { ...view, mirror: true });
  const [root] = hits;
  assert.equal(Math.round(root.end.x), -40);
  assert.equal(boneHitAt(hits, { x: -20, y: 1 }), "arm");
  assert.equal(boneHitAt(hits, { x: 20, y: 1 }), null);
});

test("bones without a sampled node are skipped", () => {
  const hits = boneHits([{ id: "missing", length: 10 }], nodes, view);
  assert.deepEqual(hits, []);
  assert.equal(boneHitAt(hits, { x: 0, y: 0 }), null);
});
