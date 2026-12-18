// node --experimental-strip-types --test tests/silhouette-alpha-model.mjs
//
// The balance silhouette normally comes from a real offscreen Rust render, so
// these checks pin the two pieces that connect that render to the overlay: the
// pixel-to-document mapping, and the precedence between a traced portrait and
// the bounded geometric fallback. Cutout holes must stay holes, and the
// portrait camera must frame the sampled bounds in the target it asks for.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildBalanceOverlay,
  outlineFromCapturePixels,
  ringArea,
  silhouetteCapture,
} from "../src/silhouetteBalance.ts";

function area(contour) {
  return ringArea(contour);
}

function bbox(contour) {
  return [
    Math.min(...contour.map((point) => point.x)),
    Math.min(...contour.map((point) => point.y)),
    Math.max(...contour.map((point) => point.x)),
    Math.max(...contour.map((point) => point.y)),
  ];
}

/** One filled frame with a two-by-two transparent hole, 12 by 8 pixels. */
function cutout() {
  const width = 12;
  const height = 8;
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inside = x >= 2 && x <= 9 && y >= 1 && y <= 6;
      const hole = x >= 5 && x <= 6 && y >= 3 && y <= 4;
      pixels[(y * width + x) * 4 + 3] = inside && !hole ? 255 : 0;
    }
  }
  return { width, height, pixels };
}

const halfScaleView = { unit: 2, originX: 0, originY: 0, height: 8 };

test("a rendered cutout keeps its transparent hole in document space", () => {
  const { width, height, pixels } = cutout();
  const contours = outlineFromCapturePixels(
    pixels,
    width,
    height,
    halfScaleView,
  );
  assert.equal(contours.length, 2, "expected one outer ring and one hole");
  const outer = contours.find((contour) => area(contour) > 0);
  const hole = contours.find((contour) => area(contour) < 0);
  assert(outer && hole, "an outer ring is counter-clockwise, a hole clockwise");
  assert.equal(area(outer), 12, "8x6 pixels at half scale is 12 square units");
  assert.equal(area(hole), -1, "a 2x2 pixel hole is one square unit");
  // Columns grow from the capture origin; rows flip around the target height.
  assert.deepEqual(bbox(outer), [1, 0.5, 5, 3.5]);
  assert.deepEqual(bbox(hole), [2.5, 1.5, 3.5, 2.5]);
  assert(
    bbox(hole)[0] > bbox(outer)[0] &&
      bbox(hole)[2] < bbox(outer)[2] &&
      bbox(hole)[1] > bbox(outer)[1] &&
      bbox(hole)[3] < bbox(outer)[3],
    "the hole sits inside the filled artwork",
  );
});

test("an empty or degenerate capture has no contour and no throw", () => {
  assert.deepEqual(
    outlineFromCapturePixels(new Uint8Array(16), 2, 2, halfScaleView),
    [],
  );
  assert.deepEqual(outlineFromCapturePixels(new Uint8Array(16), 0, 2, halfScaleView), []);
  assert.deepEqual(
    outlineFromCapturePixels(new Uint8Array(16), 2, 2, { ...halfScaleView, unit: 0 }),
    [],
  );
});

test("the portrait camera frames the sampled bounds inside its target", () => {
  const capture = silhouetteCapture(
    { minX: -10, minY: -20, maxX: 30, maxY: 40 },
    2,
    64,
  );
  assert.equal(capture.width, 44);
  assert.equal(capture.height, 64);
  assert.equal(capture.camera.scale, 0.5);
  assert.deepEqual(capture.camera.origin_px, [12, 22]);
  const { unit, originX, originY, height } = capture.view;
  assert.equal(unit, 1, "two project units per pixel at the fitted scale");
  const column = (x) => originX + x * unit;
  const row = (y) => height - (y * unit + originY);
  assert(Math.abs(column(-10) - 2) < 1e-9, "left bound keeps its margin");
  assert(Math.abs(column(30) - (capture.width - 2)) < 1e-9, "right bound keeps its margin");
  assert(Math.abs(row(40) - 2) < 1e-9, "top bound is the document maximum");
  assert(Math.abs(row(-20) - (capture.height - 2)) < 1e-9, "bottom bound stays inside");
});

test("a traced portrait wins and the geometric fallback only covers failure", () => {
  const identity = { m11: 1, m12: 0, m21: 0, m22: 1, tx: 0, ty: 0 };
  const sample = {
    nodes: [],
    slots: [{ id: "slot", bone: "root", visible: true }],
    drawables: [
      {
        slot: "slot",
        attachment_id: "shape",
        attachment_world: identity,
        pivot: { offset: { x: 0, y: 0 } },
        kind: { kind: "rect", size: { x: 100, y: 100 } },
      },
    ],
  };
  const report = {
    center_of_mass: { total_mass: 1, center: { x: 0, y: 0 }, segments: [] },
    support_points: [],
    support_region: [],
    relation: "inside",
    signed_distance: 0,
  };
  const traced = [
    [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ],
  ];
  const rendered = buildBalanceOverlay(sample, () => report, {
    contours: traced,
  });
  assert.equal(rendered.silhouette, traced);
  assert.equal(rendered.silhouetteError, undefined);

  // A successful render that covered nothing is a truthful empty silhouette.
  const empty = buildBalanceOverlay(sample, () => report, { contours: [] });
  assert.deepEqual(empty.silhouette, []);
  assert.match(empty.silhouetteError, /no rendered pixels/);

  // A capture failure keeps the bounded geometric approximation.
  const failed = buildBalanceOverlay(sample, () => report, {
    contours: [],
    error: "no offscreen device",
  });
  assert.equal(failed.silhouette.length, 1);
  assert(ringArea(failed.silhouette[0]) > 0);
  assert.equal(failed.silhouetteError, undefined);
});
