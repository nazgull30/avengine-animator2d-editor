// node --experimental-strip-types --test tests/silhouette-balance-model.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  balanceRelationLabel,
  buildBalanceOverlay,
  convexHull,
  formatBalanceDistance,
  formatOverlayPoint,
  silhouetteOutline,
} from "../src/silhouetteBalance.ts";

const identity = { m11: 1, m12: 0, m21: 0, m22: 1, tx: 0, ty: 0 };
const sample = {
  nodes: [],
  slots: [{ id: "slot", bone: "root", visible: true }],
  drawables: [
    {
      slot: "slot",
      attachment_id: "shape",
      attachment_world: { ...identity, ty: -20 },
      pivot: { offset: { x: 0, y: 0 } },
      kind: {
        kind: "rect",
        size: { x: 120, y: 160 },
      },
    },
    {
      slot: "slot",
      attachment_id: "arm",
      attachment_world: { ...identity, tx: 60, ty: 100 },
      pivot: { offset: { x: 0, y: 0 } },
      kind: { kind: "rect", size: { x: 80, y: 80 } },
    },
  ],
};

const report = {
  center_of_mass: {
    total_mass: 3,
    center: { x: 40, y: 40 },
    segments: [],
  },
  support_points: [
    { id: "left", node: "root", kind: "support", local: { x: -60, y: -120 }, world: { x: -60, y: -120 } },
    { id: "right", node: "root", kind: "support", local: { x: 60, y: -120 }, world: { x: 60, y: -120 } },
  ],
  support_region: [{ x: -60, y: -120 }, { x: 60, y: -120 }],
  relation: "inside",
  signed_distance: 20,
};

test("convex hull matches the synthetic fixture reference outline", () => {
  const hull = silhouetteOutline(sample);
  assert.deepEqual(hull, [
    { x: -60, y: -100 },
    { x: 60, y: -100 },
    { x: 100, y: 60 },
    { x: 100, y: 140 },
    { x: 20, y: 140 },
    { x: -60, y: 60 },
  ]);
  assert.deepEqual(convexHull([]), []);
  assert.deepEqual(convexHull([{ x: NaN, y: 0 }]), []);
  assert.deepEqual(convexHull([{ x: 2, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 }]), [
    { x: 0, y: 0 },
    { x: 2, y: 0 },
  ]);
});

test("hidden slots and missing geometry are excluded and reported honestly", () => {
  const hidden = {
    ...sample,
    slots: [{ id: "slot", bone: "root", visible: false }],
  };
  assert.deepEqual(silhouetteOutline(hidden), []);
  const overlay = buildBalanceOverlay(hidden, () => report);
  assert.deepEqual(overlay.silhouette, []);
  assert.match(overlay.silhouetteError, /no visible geometry/);
  assert.equal(overlay.report, report);

  const meshSample = {
    nodes: [],
    slots: [{ id: "meshSlot", bone: "root", visible: true }],
    drawables: [{
      slot: "meshSlot",
      attachment_id: "meshAttachment",
      attachment_world: identity,
      pivot: { offset: { x: 0, y: 0 } },
      kind: { kind: "mesh", asset: "hero", region: null, vertices: [], uvs: [], triangles: [], bone_influences: [] },
    }],
  };
  assert.deepEqual(silhouetteOutline(meshSample), []);
});

test("balance failures never fabricate a center or supports", () => {
  const overlay = buildBalanceOverlay(sample, () => {
    throw new Error("balance center of mass failed: document assigns no segment masses");
  });
  assert.equal(overlay.report, undefined);
  assert.match(overlay.balanceError, /no segment masses/);
  assert.equal(overlay.silhouette.length, 6);
  assert.equal(balanceRelationLabel("inside"), "Inside");
  assert.equal(balanceRelationLabel("boundary"), "Boundary");
  assert.equal(balanceRelationLabel("outside"), "Outside");
  assert.equal(formatOverlayPoint({ x: 40, y: -0 }), "(40, 0)");
  assert.equal(formatBalanceDistance(report), "margin 20 u");
  assert.equal(formatBalanceDistance({ ...report, relation: "outside", signed_distance: -2 }), "gap 2 u");
  assert.equal(formatBalanceDistance({ ...report, relation: "boundary", signed_distance: 0 }), "on boundary");
});
