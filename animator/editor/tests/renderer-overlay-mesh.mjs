// node --experimental-strip-types --test tests/renderer-overlay-mesh.mjs
//
// The mesh and weight overlay description is checked as data: triangle
// wireframe, influence colours, locked cells, the selected vertex, brush
// feedback and vertex hit testing under zoom, pan, mirror and a device-pixel
// camera. No browser and no GPU are involved.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BRUSH_WIDTH,
  LOCK_SIZE,
  SELECTED_RADIUS,
  VERTEX_RADIUS,
  WIREFRAME_WIDTH,
  meshEdges,
  meshOverlay,
  meshVertexAt,
  worldBrushRadius,
} from "../src/renderer/overlays/mesh.ts";
import {
  devicePixels,
  worldToScreen,
} from "../src/renderer/overlays/transform.ts";
import { influenceColor } from "../src/renderer/overlays/weightColors.ts";

const positions = [
  { x: 0, y: 0 },
  { x: 2, y: 0 },
  { x: 2, y: 2 },
  { x: 0, y: 2 },
];
const triangles = [
  [0, 1, 2],
  [0, 2, 3],
];
const view = { x: 320, y: 180, scale: 2.5 };
const cameras = [
  { x: 0, y: 0, scale: 1 },
  view,
  { x: -140, y: 90, scale: 0.35 },
  { x: 640, y: 360, scale: 12 },
  { ...view, mirror: true },
];
const weights = {
  bone_influences: [
    { bone: "root", weights: [0, 0.25, 0.5, 1] },
    { bone: "tip", weights: [1, 1, 1, 1] },
  ],
  bone_weight_locks: [
    { bone: "root", vertices: [1, 3] },
    { bone: "tip", vertices: [0] },
  ],
};
const lines = (scene) => scene.primitives.filter((p) => p.kind === "line");
const circles = (scene) => scene.primitives.filter((p) => p.kind === "circle");
const rects = (scene) => scene.primitives.filter((p) => p.kind === "rect");

test("wireframe draws every shared triangle edge once", () => {
  assert.deepEqual(meshEdges(triangles), [
    [0, 1],
    [1, 2],
    [2, 0],
    [2, 3],
    [3, 0],
  ]);
  const scene = meshOverlay({ positions, triangles, view });
  const edges = lines(scene);
  assert.equal(edges.length, 5);
  assert.equal(edges[0].stroke.width, WIREFRAME_WIDTH);
  const projected = worldToScreen(view, positions[1]);
  assert.equal(edges[0].x2, projected.x);
  assert.equal(edges[0].y2, projected.y);
  assert.equal(meshOverlay({ positions, triangles, view, wireframe: false }).primitives.length, 0);
});

test("vertices use influence colours and only the active bone's locks", () => {
  const scene = meshOverlay({ positions, triangles, view, weights, bone: "root" });
  assert.equal(scene.markers.length, 4);
  const colours = circles(scene)
    .filter((p) => p.fill)
    .map((p) => p.fill.color);
  assert.deepEqual(colours, [0, 0.25, 0.5, 1].map(influenceColor));
  assert.deepEqual(
    scene.markers.map((m) => m.locked),
    [false, true, false, true],
  );
  assert.equal(rects(scene).length, 4);
  for (const [i, marker] of scene.markers.entries()) {
    const projected = worldToScreen(view, positions[i]);
    assert.deepEqual(marker.point, projected);
  }
  assert.equal(rects(scene)[0].width, LOCK_SIZE);
  assert.equal(circles(scene)[0].r, VERTEX_RADIUS);
});

test("switching bone changes colours and locks without moving markers", () => {
  const root = meshOverlay({ positions, triangles, view, weights, bone: "root" });
  const tip = meshOverlay({ positions, triangles, view, weights, bone: "tip" });
  assert.deepEqual(circles(tip)[0].fill, { color: influenceColor(1), alpha: 1 });
  assert.deepEqual(tip.markers.map((m) => m.locked), [true, false, false, false]);
  assert.deepEqual(
    tip.markers.map((m) => m.point),
    root.markers.map((m) => m.point),
  );
});

test("a missing weight row is hidden unless painting", () => {
  assert.equal(meshOverlay({ positions, triangles, view, weights, bone: "arm" }).markers.length, 0);
  const painting = meshOverlay({ positions, triangles, view, weights, bone: "arm", painting: true });
  assert.equal(painting.markers.length, 4);
  assert.equal(circles(painting)[0].fill.color, influenceColor(0));
  assert.equal(painting.markers.some((m) => m.locked), false);
});

test("the selected vertex ring is drawn without a weight row", () => {
  const scene = meshOverlay({ positions, triangles, view, selected: 2 });
  assert.deepEqual(scene.selection, { index: 2, point: worldToScreen(view, positions[2]) });
  assert.equal(scene.markers.length, 0);
  const rings = circles(scene);
  assert.equal(rings.length, 1);
  assert.equal(rings[0].r, SELECTED_RADIUS);
  assert.equal(rings[0].fill, undefined);
  assert.equal(meshOverlay({ positions, triangles, view, selected: 9 }).selection, undefined);
});

test("brush feedback keeps a screen radius while the artwork zooms", () => {
  for (const scale of [0.35, 1, 2.5, 12]) {
    const camera = { ...view, scale };
    const scene = meshOverlay({
      positions,
      triangles,
      view: camera,
      brush: { center: { x: 1, y: 0.5 }, radius: 18 },
    });
    assert.deepEqual(scene.brush, {
      ...worldToScreen(camera, { x: 1, y: 0.5 }),
      radius: 18,
    });
    const brush = circles(scene).at(-1);
    assert.equal(brush.r, 18);
    assert.equal(brush.stroke.width, BRUSH_WIDTH);
    assert.equal(worldBrushRadius(camera, 18), 18 / scale);
  }
  assert.equal(
    meshOverlay({ positions, triangles, view, brush: { center: { x: 0, y: 0 }, radius: 0 } }).brush,
    undefined,
  );
});

test("an unusable camera returns no geometry", () => {
  for (const scale of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
    const scene = meshOverlay({
      positions,
      triangles,
      view: { ...view, scale },
      weights,
      bone: "root",
      selected: 1,
      brush: { center: { x: 0, y: 0 }, radius: 10 },
    });
    assert.deepEqual(scene.primitives, []);
    assert.deepEqual(scene.markers, []);
    assert.equal(scene.selection, undefined);
    assert.equal(scene.brush, undefined);
  }
});

test("drawn vertex positions hit the same vertex at every camera", () => {
  for (const camera of cameras) {
    const scene = meshOverlay({ positions, triangles, view: camera, weights, bone: "root" });
    for (const marker of scene.markers) {
      assert.equal(
        meshVertexAt(positions, camera, marker.point),
        marker.index,
        `camera ${JSON.stringify(camera)} vertex ${marker.index}`,
      );
      assert.equal(meshVertexAt(positions, camera, marker.point, 1), marker.index);
    }
  }
});

test("a mirrored camera reflects the wireframe around the world origin", () => {
  const plain = meshOverlay({ positions, triangles, view });
  const mirrored = meshOverlay({ positions, triangles, view: { ...view, mirror: true } });
  assert.equal(lines(plain).length, lines(mirrored).length);
  for (const [i, edge] of lines(plain).entries()) {
    assert.equal(lines(mirrored)[i].x1, 2 * view.x - edge.x1);
    assert.equal(lines(mirrored)[i].x2, 2 * view.x - edge.x2);
    assert.equal(lines(mirrored)[i].y1, edge.y1);
  }
});

test("a device-pixel camera doubles geometry and keeps hit alignment", () => {
  const css = meshOverlay({ positions, triangles, view, weights, bone: "root", selected: 1 });
  const deviceView = devicePixels(view, 2);
  const device = meshOverlay({ positions, triangles, view: deviceView, weights, bone: "root", selected: 1 });
  for (const [i, marker] of css.markers.entries()) {
    assert.deepEqual(device.markers[i].point, { x: marker.point.x * 2, y: marker.point.y * 2 });
    assert.equal(meshVertexAt(positions, deviceView, device.markers[i].point, SELECTED_RADIUS * 2), marker.index);
  }
  assert.equal(circles(device)[0].r, VERTEX_RADIUS);
  assert.equal(device.selection.point.x, css.selection.point.x * 2);
});

test("the description is stateless across undo, redo and cancellation", () => {
  const first = meshOverlay({ positions, triangles, view, weights, bone: "root", selected: 1 });
  const edited = {
    bone_influences: [{ bone: "root", weights: [0.4, 0.4, 0.1, 0.1] }],
    bone_weight_locks: weights.bone_weight_locks,
  };
  const second = meshOverlay({ positions, triangles, view, weights: edited, bone: "root", selected: 1 });
  assert.notDeepEqual(second.primitives, first.primitives);
  assert.deepEqual(
    meshOverlay({ positions, triangles, view, weights, bone: "root", selected: 1 }),
    first,
    "undo restores the identical description",
  );
  assert.deepEqual(
    meshOverlay({ positions, triangles, view, weights: edited, bone: "root", selected: 1 }),
    second,
    "redo restores the identical description",
  );
  const painting = { center: { x: 1, y: 1 }, radius: 20 };
  const during = meshOverlay({ positions, triangles, view, brush: painting });
  const cancelled = meshOverlay({ positions, triangles, view });
  assert.ok(during.brush);
  assert.deepEqual(cancelled, meshOverlay({ positions, triangles, view }));
  assert.equal(cancelled.brush, undefined);
  assert.deepEqual(cancelled.primitives, meshOverlay({ positions, triangles, view }).primitives);
});

test("hit testing keeps the nearest vertex and rejects unusable input", () => {
  const camera = { x: 0, y: 0, scale: 100 };
  const near = [
    { x: 0, y: 0 },
    { x: 0.05, y: 0 },
  ];
  const pointer = worldToScreen(camera, { x: 0.049, y: 0 });
  assert.equal(meshVertexAt(near, camera, pointer), 1);
  assert.equal(meshVertexAt(near, camera, { x: 5000, y: 5000 }), undefined);
  assert.equal(meshVertexAt(near, { ...camera, scale: 0 }, pointer), undefined);
  assert.equal(meshVertexAt(near, camera, pointer, -1), undefined);
});
