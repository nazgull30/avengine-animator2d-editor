// node --experimental-strip-types --test tests/silhouette-balance-model.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  balanceRelationLabel,
  buildBalanceOverlay,
  convexHull,
  formatBalanceDistance,
  formatOverlayPoint,
  outlineFromPixels,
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

function area(contour) {
  let total = 0;
  for (let index = 0; index < contour.length; index++) {
    const a = contour[index];
    const b = contour[(index + 1) % contour.length];
    total += a.x * b.y - b.x * a.y;
  }
  return total / 2;
}

function raster(width, height, filled) {
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = filled(x, y) ?? 0;
      const at = (y * width + x) * 4;
      pixels[at] = 240;
      pixels[at + 1] = 240;
      pixels[at + 2] = 240;
      pixels[at + 3] = alpha;
    }
  }
  return pixels;
}

test("rendered outline respects separation, concavity, holes and transparency", () => {
  const width = 16;
  const height = 12;
  // Left block with a one-cell hole, a separated translucent right block, and
  // an almost transparent island that must not appear in the silhouette.
  const pixels = raster(width, height, (x, y) => {
    if (x >= 1 && x <= 4 && y >= 1 && y <= 7)
      return x === 2 && y === 3 ? 0 : 200;
    if (x >= 9 && x <= 12 && y >= 2 && y <= 4) return 24;
    if (x === 14 && y === 9) return 8;
    return 0;
  });
  const contours = outlineFromPixels(pixels, width, height, {
    x: 0,
    y: 0,
    width,
    height,
  });
  assert.equal(contours.length, 3, "expected two outer rings and one hole");
  const outers = contours.filter((contour) => area(contour) > 0);
  const holes = contours.filter((contour) => area(contour) < 0);
  assert.equal(outers.length, 2);
  assert.equal(holes.length, 1);
  assert.equal(area(outers[0]) + area(outers[1]), 40);
  assert.equal(area(holes[0]), -1);
  const left = outers.find((contour) => Math.min(...contour.map((p) => p.x)) < 5);
  const right = outers.find((contour) => contour !== left);
  assert(Math.max(...left.map((p) => p.x)) <= 5, "left block leaked into the gap");
  assert(Math.min(...right.map((p) => p.x)) >= 9, "right block bridged the gap");
  const all = contours.flat();
  assert.equal(Math.min(...all.map((p) => p.x)), 1);
  assert.equal(Math.max(...all.map((p) => p.x)), 13);
  assert.equal(Math.min(...all.map((p) => p.y)), -8);
  assert.equal(Math.max(...all.map((p) => p.y)), -1);

  // The support hull helper stays a separate convex operation and does bridge.
  const hull = convexHull(all);
  assert(hull.length >= 4);
  assert(area(hull) > 40, "convex hull should remain a separate convex operation");
});

test("hidden slots and missing geometry are excluded and reported honestly", () => {
  const hidden = {
    ...sample,
    slots: [{ id: "slot", bone: "root", visible: false }],
  };
  const hiddenOverlay = buildBalanceOverlay(hidden, () => report);
  assert.deepEqual(hiddenOverlay.silhouette, []);
  assert.match(hiddenOverlay.silhouetteError, /no visible geometry/);
  assert.equal(hiddenOverlay.report, report);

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
  const meshOverlay = buildBalanceOverlay(meshSample, () => report);
  assert.deepEqual(meshOverlay.silhouette, []);
  assert.match(meshOverlay.silhouetteError, /no visible geometry/);
  const visibleOverlay = buildBalanceOverlay(sample, () => report);
  assert.equal(visibleOverlay.silhouetteError, undefined);
});

test("balance failures never fabricate a center or supports", () => {
  const overlay = buildBalanceOverlay(sample, () => {
    throw new Error("balance center of mass failed: document assigns no segment masses");
  });
  assert.equal(overlay.report, undefined);
  assert.match(overlay.balanceError, /no segment masses/);
  // The silhouette is sampled geometry, so a balance failure leaves it intact.
  assert.equal(overlay.silhouette.length, 1);
  assert.equal(balanceRelationLabel("inside"), "Inside");
  assert.equal(balanceRelationLabel("boundary"), "Boundary");
  assert.equal(balanceRelationLabel("outside"), "Outside");
  assert.equal(formatOverlayPoint({ x: 40, y: -0 }), "(40, 0)");
  assert.equal(formatBalanceDistance(report), "margin 20 u");
  assert.equal(formatBalanceDistance({ ...report, relation: "outside", signed_distance: -2 }), "gap 2 u");
  assert.equal(formatBalanceDistance({ ...report, relation: "boundary", signed_distance: 0 }), "on boundary");
});
