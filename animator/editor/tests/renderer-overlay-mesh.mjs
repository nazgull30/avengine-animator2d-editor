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
  CORRECTIVE_DASH,
  CORRECTIVE_GUIDE_WIDTH,
  CORRECTIVE_INK,
  CORRECTIVE_RADIUS,
  DEFORM_INK,
  DEFORM_RADIUS,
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

const corrective = [
  { vertex: 1, offset: { x: 0.4, y: -0.2 } },
  { vertex: 3, offset: { x: 0, y: 0 } },
];

test("the corrective preview is independent of the weight rows", () => {
  for (const camera of cameras) {
    const scene = meshOverlay({ positions, triangles, view: camera, corrective });
    assert.equal(scene.markers.length, 0, "no weight row is required");
    assert.equal(scene.corrective.length, 2);
    const spokes = lines(scene).filter((p) => p.stroke.color === CORRECTIVE_INK);
    assert.equal(spokes.length, 2);
    assert.deepEqual(spokes[0].stroke.dash, CORRECTIVE_DASH);
    assert.equal(spokes[0].stroke.width, CORRECTIVE_GUIDE_WIDTH);
    const first = scene.corrective[0];
    assert.deepEqual(first.point, worldToScreen(camera, positions[1]));
    assert.deepEqual(
      first.displaced,
      worldToScreen(camera, { x: 2.4, y: -0.2 }),
      `displaced point under ${JSON.stringify(camera)}`,
    );
    const ghost = circles(scene).filter((p) => p.stroke?.color === CORRECTIVE_INK);
    assert.equal(ghost.length, 2);
    assert.equal(ghost[0].r, CORRECTIVE_RADIUS, "the ghost keeps its screen radius");
    assert.equal(ghost[0].fill, undefined);
    assert.equal(meshVertexAt(positions, camera, first.point), 1);
  }
  assert.equal(meshOverlay({ positions, triangles, view, wireframe: false, corrective }).corrective.length, 2);
});

test("the deform accent marks keyed vertices without touching the palette", () => {
  const plain = meshOverlay({ positions, triangles, view, weights, bone: "root" });
  const scene = meshOverlay({ positions, triangles, view, weights, bone: "root", deform: [0, 2, 9] });
  assert.deepEqual(scene.deform.map((m) => m.index), [0, 2], "out-of-range indices are skipped");
  assert.deepEqual(
    scene.markers.map((m) => m.point),
    plain.markers.map((m) => m.point),
    "weight markers do not move",
  );
  assert.deepEqual(
    circles(scene).map((p) => p.fill?.color ?? null),
    circles(plain).map((p) => p.fill?.color ?? null),
    "no weight fill is recoloured",
  );
  const diamonds = scene.primitives.filter((p) => p.kind === "polygon");
  assert.equal(diamonds.length, 2);
  assert.equal(diamonds[0].stroke.color, DEFORM_INK);
  assert.equal(diamonds[0].points.length, 4);
  const centre = worldToScreen(view, positions[0]);
  assert.deepEqual(diamonds[0].points[0], { x: centre.x, y: centre.y - DEFORM_RADIUS });
  assert.deepEqual(diamonds[0].points[2], { x: centre.x, y: centre.y + DEFORM_RADIUS });
  assert.equal(diamonds[0].fill, undefined);
});

test("corrective and deform accents draw together, after the weight markers", () => {
  const scene = meshOverlay({
    positions,
    triangles,
    view: { ...view, mirror: true },
    weights,
    bone: "root",
    selected: 1,
    brush: { center: { x: 1, y: 1 }, radius: 12 },
    corrective,
    deform: [0],
  });
  const order = scene.primitives.map((p) =>
    p.stroke?.color === CORRECTIVE_INK
      ? "corrective"
      : p.kind === "polygon"
        ? "deform"
        : p.kind === "rect"
          ? "lock"
          : p.kind === "line"
            ? "edge"
            : p.fill
              ? "weight"
              : "other",
  );
  assert.deepEqual(order.slice(0, 5), ["edge", "edge", "edge", "edge", "edge"]);
  assert.equal(order.filter((kind) => kind === "weight").length, 4);
  assert.ok(order.lastIndexOf("weight") < order.indexOf("corrective"), "accents draw over the fills");
  assert.ok(order.indexOf("corrective") < order.indexOf("deform"));
  assert.equal(scene.corrective[0].point.x, 2 * view.x - worldToScreen(view, positions[1]).x);
  assert.equal(meshOverlay({ positions, triangles, view, corrective: [{ vertex: 9, offset: { x: 1, y: 1 } }] }).corrective.length, 0);
  assert.equal(
    meshOverlay({ positions, triangles, view, corrective: [{ vertex: 0, offset: { x: Number.NaN, y: 0 } }] }).corrective.length,
    0,
  );
});
