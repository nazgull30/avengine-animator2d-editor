// node --experimental-strip-types --test tests/renderer-overlay-skeletal.mjs
//
// Skeletal overlay drawing is checked against the shared world-to-screen
// projection: bone endpoints, arrow tips, joint crosshairs, every supported
// handle kind, world axes and handle sizes under zoom, pan and mirror.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_SKELETAL_STYLE,
  skeletalOverlay,
  worldToScreen,
} from "../src/renderer/overlays/index.ts";
import {
  bones,
  handles,
  joints,
  pane,
  view,
} from "./fixtures/webgpu-overlays.mjs";

const close = (actual, expected, message) =>
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    message ?? `${actual} != ${expected}`,
  );

const circles = (draw) => draw.primitives.filter((p) => p.kind === "circle");
const rects = (draw) => draw.primitives.filter((p) => p.kind === "rect");
const polygons = (draw) => draw.primitives.filter((p) => p.kind === "polygon");
const polylines = (draw) => draw.primitives.filter((p) => p.kind === "polyline");

test("bones project both endpoints and orient their arrowhead", () => {
  const draw = skeletalOverlay({ view, bones: [bones[0]] });
  assert.equal(draw.primitives.length, 2);
  const [shaft, head] = draw.primitives;
  assert.equal(shaft.kind, "polyline");
  assert.deepEqual(shaft.points, [
    worldToScreen(view, bones[0].from),
    worldToScreen(view, bones[0].to),
  ]);
  assert.equal(shaft.stroke.color, DEFAULT_SKELETAL_STYLE.boneSelected);
  assert.equal(head.kind, "polygon");
  assert.equal(head.points.length, 3);
  close(head.points[0].x, worldToScreen(view, bones[0].to).x);
  close(head.points[0].y, worldToScreen(view, bones[0].to).y);
});

test("a zero-length bone draws its shaft without an arrowhead", () => {
  const draw = skeletalOverlay({ view, bones: [bones[2]] });
  assert.equal(draw.primitives.length, 1);
  assert.equal(draw.primitives[0].kind, "polyline");
});

test("joints sit on the projected point with screen-constant markers", () => {
  for (const scale of [0.4, 2.5, 9]) {
    const camera = { ...view, scale };
    const draw = skeletalOverlay({ view: camera, joints: [joints[1]] });
    const marker = circles(draw)[0];
    close(marker.x, worldToScreen(camera, joints[1].point).x);
    close(marker.y, worldToScreen(camera, joints[1].point).y);
    close(marker.r, DEFAULT_SKELETAL_STYLE.jointRadius);
    assert.equal(marker.fill.color, DEFAULT_SKELETAL_STYLE.joint);
    const cross = draw.primitives.filter((p) => p.kind === "line");
    assert.equal(cross.length, 4);
    // Two short arms per axis, all clear of the joint dot.
    cross.forEach((arm) => assert.ok(Math.hypot(arm.x2 - arm.x1, arm.y2 - arm.y1) === 5));
  }
});

test("every supported handle kind has a shape", () => {
  const kinds = new Set(handles.map((handle) => handle.kind));
  assert.deepEqual(
    [...kinds].sort(),
    ["aim", "anchor", "control", "joint", "lock", "point", "pole", "target"].sort(),
  );
  for (const kind of kinds) {
    const draw = skeletalOverlay({
      view,
      handles: handles.filter((handle) => handle.kind === kind),
    });
    assert.ok(draw.primitives.length > 0, `${kind} drew nothing`);
    assert.ok(draw.primitives.every((p) => !("x" in p) || Number.isFinite(p.x ?? 0)));
  }
});

test("targets carry a link, a ring, axes, a dot and a measured label slot", () => {
  const handle = handles.find((candidate) => candidate.kind === "target");
  const draw = skeletalOverlay({ view, handles: [handle] });
  assert.equal(draw.primitives.length, 7);
  const ring = circles(draw)[0],
    dot = circles(draw)[1];
  close(ring.r, 9);
  close(dot.r, 2);
  close(ring.x, worldToScreen(view, handle.point).x);
  close(dot.x, worldToScreen(view, handle.point).x);
  assert.equal(draw.labels.length, 1);
  assert.equal(draw.labels[0].text, "Target");
  close(draw.labels[0].x, worldToScreen(view, handle.point).x + 38);
});

test("look-at and foot-lock handles keep their editor captions", () => {
  const aim = skeletalOverlay({ view, handles: handles.filter((h) => h.kind === "aim") });
  const lock = skeletalOverlay({ view, handles: handles.filter((h) => h.kind === "lock") });
  assert.equal(aim.labels[0].text, "Look at");
  assert.equal(lock.labels[0].text, "Lock");
});

test("a proposed IK pole is dashed and labelled, a real pole is not", () => {
  const proposed = handles.find((handle) => handle.kind === "pole");
  const draw = skeletalOverlay({ view, handles: [proposed] });
  const shape = polygons(draw)[0];
  assert.deepEqual(shape.stroke.dash, [4, 2]);
  assert.equal(draw.labels[0].text, "+ Pole");

  const real = skeletalOverlay({ view, handles: [{ ...proposed, proposed: false }] });
  assert.equal(polygons(real)[0].stroke.dash, undefined);
  assert.equal(real.labels[0].text, "Pole");
});

test("anchors, controls and direct points use their existing shapes", () => {
  const anchor = skeletalOverlay({
    view,
    handles: handles.filter((handle) => handle.kind === "anchor"),
  });
  const box = rects(anchor)[0];
  assert.equal(box.width, 10);
  assert.equal(box.height, 10);
  close(box.x + box.width / 2, worldToScreen(view, { x: -2, y: 1 }).x);

  const control = skeletalOverlay({
    view,
    handles: handles.filter((handle) => handle.kind === "control"),
  });
  close(circles(control)[0].r, 5);
  assert.equal(control.primitives.filter((p) => p.kind === "line").length, 1);

  const point = skeletalOverlay({
    view,
    handles: handles.filter((handle) => handle.kind === "point"),
  });
  assert.equal(polygons(point)[0].points.length, 4);
});

test("a joint handle draws only its crosshair and link", () => {
  const handle = handles.find((candidate) => candidate.kind === "joint");
  const draw = skeletalOverlay({ view, handles: [handle] });
  assert.equal(draw.labels.length, 0);
  assert.equal(draw.primitives.filter((p) => p.kind === "line").length, 5);
  assert.equal(circles(draw).length, 0);
});

test("world axes cross the projected origin across the pane", () => {
  const draw = skeletalOverlay({ view, extent: pane });
  const origin = worldToScreen(view, { x: 0, y: 0 });
  const [horizontal, vertical] = draw.primitives;
  assert.equal(horizontal.kind, "line");
  assert.equal(horizontal.y1, origin.y);
  assert.equal(horizontal.y2, origin.y);
  assert.deepEqual([horizontal.x1, horizontal.x2], [0, pane.width]);
  assert.equal(vertical.x1, origin.x);
  assert.equal(vertical.x2, origin.x);
  assert.deepEqual([vertical.y1, vertical.y2], [0, pane.height]);
});

test("skeletal primitives stay aligned under pan, zoom and mirror", () => {
  const cameras = [
    { x: 0, y: 0, scale: 1 },
    { x: 640, y: 360, scale: 4 },
    { x: -80, y: 40, scale: 0.3, mirror: true },
    { x: 12, y: -30, scale: 18 },
  ];
  for (const camera of cameras) {
    const draw = skeletalOverlay({
      view: camera,
      bones,
      joints,
      handles,
      extent: pane,
    });
    for (const handle of handles) {
      if (handle.kind === "joint") continue;
      const projected = worldToScreen(camera, handle.point);
      const centerOf = (primitive) => {
        if (primitive.kind === "circle") return { x: primitive.x, y: primitive.y };
        if (primitive.kind === "rect")
          return {
            x: primitive.x + primitive.width / 2,
            y: primitive.y + primitive.height / 2,
          };
        if (primitive.kind === "polygon") {
          const sum = primitive.points.reduce(
            (total, point) => ({ x: total.x + point.x, y: total.y + point.y }),
            { x: 0, y: 0 },
          );
          return { x: sum.x / primitive.points.length, y: sum.y / primitive.points.length };
        }
        return undefined;
      };
      const marker = draw.primitives.find(
        (primitive) =>
          centerOf(primitive) &&
          Math.abs(centerOf(primitive).x - projected.x) < 1e-6 &&
          Math.abs(centerOf(primitive).y - projected.y) < 1e-6,
      );
      assert.ok(marker, `${handle.kind} drifted at scale ${camera.scale}`);
    }
    for (const joint of joints) {
      const projected = worldToScreen(camera, joint.point);
      assert.ok(
        circles(draw).some(
          (marker) =>
            Math.abs(marker.x - projected.x) < 1e-6 &&
            Math.abs(marker.y - projected.y) < 1e-6,
        ),
        `joint ${joint.id} drifted`,
      );
    }
    assert.equal(polylines(draw).length, bones.length);
  }
});

test("style overrides reach the drawn primitives", () => {
  const draw = skeletalOverlay({
    view,
    bones: [bones[1]],
    joints: [joints[1]],
    style: { bone: 0xff0000, boneWidth: 5, jointRadius: 8 },
  });
  const shaft = polylines(draw)[0];
  assert.equal(shaft.stroke.color, 0xff0000);
  assert.equal(shaft.stroke.width, 5);
  close(circles(draw)[0].r, 8);
});

test("the draw description is plain serializable data", () => {
  const draw = skeletalOverlay({ view, bones, joints, handles, extent: pane });
  const once = JSON.stringify(draw);
  assert.equal(JSON.stringify(JSON.parse(once)), once);
});
