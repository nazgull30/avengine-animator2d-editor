// node --experimental-strip-types --test tests/renderer-overlay-path.mjs
//
// Path overlay drawing is checked numerically: cubic flattening against the
// analytic curve, projected anchors and controls, live drafts, closing lines
// and the sampled motion guide colours.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CURVE_STEPS,
  DEFAULT_PATH_STYLE,
  directPointPrimitive,
  flattenCubic,
  flattenPath,
  pathOverlay,
  pathPrimitives,
  worldToScreen,
} from "../src/renderer/overlays/index.ts";
import {
  closedPath,
  motion,
  path,
  view,
} from "./fixtures/webgpu-overlays.mjs";

const close = (actual, expected, message) =>
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    message ?? `${actual} != ${expected}`,
  );

test("a cubic flattening starts and ends on its anchors", () => {
  const points = flattenCubic(
    { x: -2, y: 1 },
    { x: -1, y: 2.4 },
    { x: 0.4, y: 2.2 },
    { x: 1.1, y: 1 },
  );
  assert.deepEqual(points[0], { x: -2, y: 1 });
  assert.deepEqual(points.at(-1), { x: 1.1, y: 1 });
  assert.equal(points.length, CURVE_STEPS + 1);
});

test("a symmetric cubic midpoint matches the analytic curve", () => {
  const points = flattenCubic(
    { x: 0, y: 0 },
    { x: 0, y: 4 },
    { x: 4, y: 4 },
    { x: 4, y: 0 },
    64,
  );
  // At t = 0.5 the analytic point is (2, 3).
  const middle = points[32];
  close(middle.x, 2, "midpoint x");
  close(middle.y, 3, "midpoint y");
  // Every segment is on the same curve, so no subdivision point jumps.
  for (let index = 1; index < points.length; index++) {
    const step = Math.hypot(
      points[index].x - points[index - 1].x,
      points[index].y - points[index - 1].y,
    );
    assert.ok(step < 0.5, `step ${step} at ${index}`);
  }
});

test("a path flattening counts cubic steps and closes a route", () => {
  const open = flattenPath(path, 4);
  assert.equal(open[0].x, path.start.x);
  assert.deepEqual(open.at(-1), path.segments.at(-1).to);
  assert.equal(open.length, 1 + 4 + 1);
  const closed = flattenPath(closedPath, 4);
  assert.deepEqual(closed.at(-1), closedPath.start);
  assert.equal(closed.length, 1 + 2 + 1);
});

test("the route polyline projects every flattened point", () => {
  const draw = pathPrimitives({ view, path });
  const route = draw.primitives.find((p) => p.kind === "polyline");
  const expected = flattenPath(path).map((point) => worldToScreen(view, point));
  assert.deepEqual(route.points, expected);
  assert.equal(route.closed, false);
  assert.equal(route.stroke.color, DEFAULT_PATH_STYLE.path);
  assert.equal(route.stroke.width, DEFAULT_PATH_STYLE.curveWidth);
});

test("anchors are centred on the projected path vertices", () => {
  const draw = pathPrimitives({ view, path });
  const anchors = draw.primitives.filter((p) => p.kind === "rect");
  assert.equal(anchors.length, 1 + path.segments.length);
  [path.start, ...path.segments.map((segment) => segment.to)].forEach(
    (point, index) => {
      const projected = worldToScreen(view, point);
      close(anchors[index].x + anchors[index].width / 2, projected.x);
      close(anchors[index].y + anchors[index].height / 2, projected.y);
      assert.equal(anchors[index].width, DEFAULT_PATH_STYLE.anchorSize);
    },
  );
});

test("a cubic segment draws two links and two control circles", () => {
  const draw = pathPrimitives({ view, path });
  assert.equal(draw.primitives.filter((p) => p.kind === "line").length, 2);
  const controls = draw.primitives.filter((p) => p.kind === "circle");
  assert.equal(controls.length, 2);
  close(controls[0].x, worldToScreen(view, path.segments[0].control1).x);
  close(controls[1].x, worldToScreen(view, path.segments[0].control2).x);
  close(controls[0].r, DEFAULT_PATH_STYLE.controlRadius * 0.8);
});

test("a closed route marks the polyline closed", () => {
  const draw = pathPrimitives({ view, path: closedPath });
  const route = draw.primitives.find((p) => p.kind === "polyline");
  assert.equal(route.closed, true);
});

test("a live draft replaces only the dragged start", () => {
  const draft = { x: -2.6, y: 0.2 };
  const draw = pathPrimitives({ view, path, moving: "start", draft });
  const route = draw.primitives.find((p) => p.kind === "polyline");
  assert.deepEqual(route.points[0], worldToScreen(view, draft));
  const anchor = draw.primitives.filter((p) => p.kind === "rect")[0];
  close(anchor.x + anchor.width / 2, worldToScreen(view, draft).x);
  assert.deepEqual(path.start, { x: -2, y: 1 });
});

test("a live draft moves a control but not its anchors", () => {
  const draft = { x: -0.6, y: 2.9 };
  const draw = pathPrimitives({ view, path, moving: "1 control1", draft });
  const control = draw.primitives.filter((p) => p.kind === "circle")[0];
  close(control.x, worldToScreen(view, draft).x);
  close(control.y, worldToScreen(view, draft).y);
  const route = draw.primitives.find((p) => p.kind === "polyline");
  assert.deepEqual(route.points[0], worldToScreen(view, path.start));
});

test("the motion guide keeps sampled speed colours on segments and dots", () => {
  const draw = pathOverlay({ view, path, motion });
  const guides = draw.primitives
    .filter((p) => p.kind === "polyline")
    .filter((p) => p.stroke.width === DEFAULT_PATH_STYLE.motionWidth);
  assert.equal(guides.length, motion.points.length - 1);
  guides.forEach((guide, index) => {
    assert.equal(guide.stroke.color, motion.points[index + 1].color);
    assert.deepEqual(guide.points[0], worldToScreen(view, motion.points[index]));
    assert.deepEqual(guide.points[1], worldToScreen(view, motion.points[index + 1]));
  });
  const dots = draw.primitives.filter((p) => p.kind === "circle").slice(-motion.points.length);
  assert.equal(dots[0].r, 4);
  assert.equal(dots[1].r, 2.3);
  assert.equal(dots.at(-1).r, 4);
  assert.equal(dots[2].fill.color, motion.points[2].color);
});

test("direct motion points draw a fixed diamond at the projection", () => {
  const shape = directPointPrimitive(view, { x: 1, y: -1 }, true);
  const center = worldToScreen(view, { x: 1, y: -1 });
  assert.equal(shape.kind, "polygon");
  assert.equal(shape.points.length, 4);
  close((shape.points[0].x + shape.points[2].x) / 2, center.x);
  close((shape.points[0].y + shape.points[2].y) / 2, center.y);
  assert.equal(shape.fill.color, DEFAULT_PATH_STYLE.path);
});

test("path drawing stays aligned under pan, zoom and mirror", () => {
  const cameras = [
    { x: 0, y: 0, scale: 1 },
    { ...view, mirror: true },
    { x: -120, y: 300, scale: 0.25 },
    { x: 48, y: 24, scale: 21 },
  ];
  for (const camera of cameras) {
    const draw = pathOverlay({ view: camera, path, motion });
    const expected = flattenPath(path).map((point) => worldToScreen(camera, point));
    const route = draw.primitives.find(
      (p) => p.kind === "polyline" && p.stroke.color === DEFAULT_PATH_STYLE.path,
    );
    assert.deepEqual(route.points, expected);
    const anchor = draw.primitives.filter((p) => p.kind === "rect")[0];
    const start = worldToScreen(camera, path.start);
    close(anchor.x + anchor.width / 2, start.x);
    close(anchor.y + anchor.height / 2, start.y);
  }
});

test("the draw description is plain serializable data", () => {
  const draw = pathOverlay({ view, path, motion, moving: "1 to", draft: { x: 1, y: 2 } });
  const once = JSON.stringify(draw);
  assert.equal(JSON.stringify(JSON.parse(once)), once);
});
