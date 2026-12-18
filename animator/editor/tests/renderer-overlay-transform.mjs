// node --experimental-strip-types --test tests/renderer-overlay-transform.mjs
//
// The overlay camera and its draw primitives are checked numerically: world to
// screen, screen to world, mirror, device pixels and every primitive's screen
// geometry. No browser and no GPU are involved.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  circle,
  devicePixels,
  line,
  polygon,
  polyline,
  primitiveBounds,
  rect,
  resolveFill,
  resolveStroke,
  screenLength,
  screenToWorld,
  worldPerPixel,
  worldToScreen,
} from "../src/renderer/overlays/index.ts";
import { view } from "./fixtures/webgpu-overlays.mjs";

const close = (actual, expected, message) =>
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    message ?? `${actual} != ${expected}`,
  );

test("world to screen flips Y and applies pan and zoom", () => {
  close(worldToScreen(view, { x: 3, y: -4 }).x, 320 + 3 * 2.5, "x");
  close(worldToScreen(view, { x: 3, y: -4 }).y, 180 - -4 * 2.5, "y");
  const origin = worldToScreen(view, { x: 0, y: 0 });
  assert.deepEqual(origin, { x: view.x, y: view.y });
});

test("screen to world inverts the camera at every zoom and pan", () => {
  const cameras = [
    { x: 0, y: 0, scale: 1 },
    view,
    { x: -140, y: 90, scale: 0.35 },
    { x: 640, y: 360, scale: 12 },
    { ...view, mirror: true },
  ];
  const worlds = [
    { x: 0, y: 0 },
    { x: 3.25, y: -1.75 },
    { x: -12.5, y: 8.125 },
  ];
  for (const camera of cameras)
    for (const point of worlds) {
      const back = screenToWorld(camera, worldToScreen(camera, point));
      close(back.x, point.x, `x at ${camera.scale}`);
      close(back.y, point.y, `y at ${camera.scale}`);
    }
});

test("mirror reflects X around the world origin and keeps Y", () => {
  const mirrored = { ...view, mirror: true };
  close(worldToScreen(mirrored, { x: 3, y: -4 }).x, 320 - 3 * 2.5);
  close(worldToScreen(mirrored, { x: 3, y: -4 }).y, 180 + 4 * 2.5);
  close(worldToScreen(mirrored, { x: 0, y: 1 }).x, 320);
});

test("lengths and pointer deltas stay positive and finite", () => {
  close(screenLength(view, 4), 10);
  close(worldPerPixel(view), 0.4);
  assert.equal(screenLength({ x: 0, y: 0, scale: -3 }, 2), 6);
  assert.equal(worldPerPixel({ x: 0, y: 0, scale: 0 }), 0);
  assert.ok(Number.isFinite(worldToScreen({ x: 0, y: 0, scale: NaN }, { x: 1, y: 1 }).x));
  assert.deepEqual(screenToWorld({ x: 0, y: 0, scale: 0 }, { x: 5, y: 5 }), {
    x: 0,
    y: 0,
  });
});

test("device pixels scale the whole projection by the pixel ratio", () => {
  for (const ratio of [1, 1.5, 2, 3]) {
    const css = worldToScreen(view, { x: 1.2, y: -0.7 });
    const device = worldToScreen(devicePixels(view, ratio), { x: 1.2, y: -0.7 });
    close(device.x, css.x * ratio);
    close(device.y, css.y * ratio);
  }
  assert.deepEqual(devicePixels(view, 0), { ...view, mirror: undefined });
});

test("line and polyline project their world vertices", () => {
  const stroke = { color: 0x123456, width: 2.5, alpha: 0.5 };
  const segment = line(view, { x: 1, y: 2 }, { x: -1, y: -2 }, stroke);
  const a = worldToScreen(view, { x: 1, y: 2 });
  const b = worldToScreen(view, { x: -1, y: -2 });
  assert.deepEqual([segment.x1, segment.y1, segment.x2, segment.y2], [a.x, a.y, b.x, b.y]);
  assert.deepEqual(segment.stroke, resolveStroke(stroke));

  const shape = polyline(
    view,
    [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
    ],
    { color: 0xffffff },
    true,
  );
  assert.equal(shape.closed, true);
  assert.deepEqual(shape.points[1], worldToScreen(view, { x: 1, y: 0 }));
  assert.equal(shape.stroke.width, 1);
  assert.equal(shape.stroke.cap, "round");
});

test("handle circles keep a screen radius under zoom", () => {
  for (const scale of [0.25, 1, 4, 16]) {
    const marker = circle(
      { x: 100, y: 100, scale },
      { x: 2, y: -3 },
      9,
      { fill: { color: 0x65ffcf, alpha: 0.8 }, stroke: { color: 0x18202d, width: 1 } },
    );
    close(marker.r, 9);
    close(marker.x, 100 + 2 * scale);
    close(marker.y, 100 + 3 * scale);
    assert.deepEqual(marker.fill, resolveFill({ color: 0x65ffcf, alpha: 0.8 }));
  }
});

test("rects center on the point and cap their corner radius", () => {
  const box = rect({ x: 40, y: 60 }, 10, 18, { rx: 20, fill: { color: 0xffbc68 } });
  assert.deepEqual([box.x, box.y, box.width, box.height], [35, 51, 10, 18]);
  assert.equal(box.rx, 5);
  assert.equal(rect({ x: 0, y: 0 }, 10, 10).rx, 0);
});

test("primitive bounds include circles and rects", () => {
  const stroke = { color: 0x000000 };
  assert.deepEqual(
    primitiveBounds(circle(view, { x: 1, y: 1 }, 4, { fill: { color: 0 } })),
    { minX: 320 + 2.5 - 4, minY: 180 - 2.5 - 4, maxX: 320 + 2.5 + 4, maxY: 180 - 2.5 + 4 },
  );
  assert.deepEqual(primitiveBounds(line(view, { x: 0, y: 0 }, { x: 1, y: 0 }, stroke)), {
    minX: view.x,
    minY: view.y,
    maxX: view.x + 2.5,
    maxY: view.y,
  });
  const triangle = polygon(
    [
      { x: 1, y: 2 },
      { x: 5, y: 2 },
      { x: 3, y: 8 },
    ],
    { color: 0xffffff },
  );
  assert.deepEqual(primitiveBounds(triangle), { minX: 1, minY: 2, maxX: 5, maxY: 8 });
});
