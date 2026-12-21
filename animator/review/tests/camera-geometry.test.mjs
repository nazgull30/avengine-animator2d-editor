import assert from "node:assert/strict";
import test from "node:test";

import {
  boundsFromPose,
  computeCameraFromBounds,
  computeReviewCameras,
  createClipSampling,
  sampleTimesForClip,
  unionCameraBounds,
} from "../builder/camera.mjs";
import { isReviewError } from "../core/errors.mjs";

const identity = { m11: 1, m12: 0, m21: 0, m22: 1, tx: 0, ty: 0 };

function boundsOf(sample, options = {}) {
  return boundsFromPose({ sample, ...options });
}

function drawable(kind, world = identity, extra = {}) {
  return {
    slot: "slot",
    attachment_id: "attachment",
    kind,
    attachment_world: world,
    ...extra,
  };
}

function node(id, tx, ty) {
  return { id, world: { ...identity, tx, ty } };
}

function close(actual, expected, message) {
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    `${message}: ${actual} != ${expected}`,
  );
}

test("unionCameraBounds unions rectangles and keeps copies independent", () => {
  assert.equal(unionCameraBounds(null, null), null);
  const a = { minX: -2, minY: 1, maxX: 4, maxY: 5 };
  const b = { minX: 0, minY: -3, maxX: 8, maxY: 2 };
  const union = unionCameraBounds(a, b);
  assert.deepEqual(union, { minX: -2, minY: -3, maxX: 8, maxY: 5 });
  a.minX = -100;
  assert.equal(union.minX, -2);
});

test("boundsFromPose transforms rect and image corners through attachment_world", () => {
  // 90° rotation: x' = 10 - y, y' = 5 + x; size 4x2 spans +-1 in x, +-2 in y.
  const rotated = { m11: 0, m12: -1, m21: 1, m22: 0, tx: 10, ty: 5 };
  const sample = {
    nodes: [],
    slots: [{ id: "slot", visible: true }],
    drawables: [
      drawable({ kind: "rect", size: { x: 4, y: 2 } }, rotated),
      drawable({ kind: "image", asset: "a", region: null, size: { x: 4, y: 2 } }, rotated),
    ],
  };
  assert.deepEqual(boundsOf(sample), { minX: 9, minY: 3, maxX: 11, maxY: 7 });
});

test("boundsFromPose uses the exact transformed ellipse extent for a circle", () => {
  // x extent = r * hypot(m11, m12); y extent = r * hypot(m21, m22).
  const world = { m11: 2, m12: 1, m21: 0, m22: 3, tx: 4, ty: -2 };
  const sample = {
    nodes: [],
    slots: [],
    drawables: [drawable({ kind: "circle", radius: 2 }, world)],
  };
  const bounds = boundsOf(sample);
  const ex = 2 * Math.hypot(2, 1);
  const ey = 2 * Math.hypot(0, 3);
  close(bounds.minX, 4 - ex, "circle minX");
  close(bounds.maxX, 4 + ex, "circle maxX");
  close(bounds.minY, -2 - ey, "circle minY");
  close(bounds.maxY, -2 + ey, "circle maxY");
});

test("boundsFromPose transforms polygon points", () => {
  const world = { m11: 1, m12: 2, m21: -1, m22: 1, tx: 3, ty: 4 };
  const sample = {
    nodes: [],
    slots: [],
    drawables: [
      drawable(
        {
          kind: "polygon",
          points: [
            { x: 0, y: 0 },
            { x: 2, y: 0 },
            { x: 0, y: 3 },
          ],
        },
        world,
      ),
    ],
  };
  assert.deepEqual(boundsOf(sample), { minX: 3, minY: 2, maxX: 9, maxY: 7 });
});

test("boundsFromPose uses document-space mesh positions and rejects missing meshes", () => {
  const sample = {
    nodes: [],
    slots: [{ id: "slot", visible: true }],
    drawables: [
      drawable(
        {
          kind: "mesh",
          asset: "a",
          region: null,
          vertices: [{ x: -100, y: -100 }],
          uvs: [],
          triangles: [0, 1, 2],
          bone_influences: [],
        },
        { ...identity, tx: 50, ty: 50 },
      ),
    ],
  };
  const meshes = [
    {
      slot: "slot",
      attachment: "attachment",
      positions: [
        { x: -1, y: 2 },
        { x: 5, y: -3 },
        { x: 4, y: 7 },
      ],
      indices: [0, 1, 2],
    },
  ];
  assert.deepEqual(boundsOf(sample, { meshes }), {
    minX: -1,
    minY: -3,
    maxX: 5,
    maxY: 7,
  });
  assert.throws(
    () => boundsOf(sample, { meshes: [] }),
    (error) => isReviewError(error) && error.code === "render_failed",
  );
});

test("boundsFromPose skips hidden slots and falls back to nodes only without artwork", () => {
  const sample = {
    nodes: [node("root", 12, -4)],
    slots: [{ id: "hidden", visible: false }],
    drawables: [
      drawable({ kind: "rect", size: { x: 500, y: 500 } }, identity, { slot: "hidden" }),
    ],
  };
  // No visible artwork and no IK target: the node origin gives a measurable pose.
  assert.deepEqual(boundsOf(sample), { minX: 12, minY: -4, maxX: 12, maxY: -4 });
  // Document mode includes every node origin, not only fallback/IK targets.
  const withArt = {
    nodes: [node("root", 100, 50), node("far", -80, 60)],
    slots: [{ id: "slot", visible: true }],
    drawables: [drawable({ kind: "rect", size: { x: 2, y: 2 } }, identity)],
  };
  assert.deepEqual(boundsOf(withArt), { minX: -1, minY: -1, maxX: 1, maxY: 1 });
  assert.deepEqual(
    boundsOf(withArt, { mode: "document" }),
    { minX: -80, minY: -1, maxX: 100, maxY: 60 },
  );
});

test("boundsFromPose artwork includes visibly drawn IK targets but excludes invisible nodes", () => {
  const nodes = [node("root", 100, 100), node("ik_target", -20, 30), node("other", 300, -300)];
  const artwork = drawable({ kind: "rect", size: { x: 2, y: 2 } });
  const visibleTarget = {
    nodes,
    slots: [
      { id: "slot", bone: "root", visible: true },
      { id: "target_slot", bone: "ik_target", visible: true },
    ],
    drawables: [artwork, drawable({ kind: "rect", size: { x: 2, y: 2 } }, identity, { slot: "target_slot" })],
  };
  assert.deepEqual(boundsOf(visibleTarget, { ikTargets: ["ik_target"] }), {
    minX: -20,
    minY: -1,
    maxX: 1,
    maxY: 30,
  });

  // A driven-but-invisible target (no drawn slot on its bone or descendants)
  // never stretches the artwork camera.
  const invisibleTarget = {
    nodes,
    slots: [{ id: "slot", bone: "root", visible: true }],
    drawables: [artwork],
  };
  assert.deepEqual(boundsOf(invisibleTarget, { ikTargets: ["ik_target"] }), {
    minX: -1,
    minY: -1,
    maxX: 1,
    maxY: 1,
  });

  // A hidden slot bound to the target is still invisible.
  const hiddenTarget = {
    nodes,
    slots: [
      { id: "slot", bone: "root", visible: true },
      { id: "target_slot", bone: "ik_target", visible: false },
    ],
    drawables: [artwork, drawable({ kind: "rect", size: { x: 2, y: 2 } }, identity, { slot: "target_slot" })],
  };
  assert.deepEqual(boundsOf(hiddenTarget, { ikTargets: ["ik_target"] }), {
    minX: -1,
    minY: -1,
    maxX: 1,
    maxY: 1,
  });

  // Visible artwork on a descendant bone keeps the target node in bounds.
  const childTarget = {
    nodes: [
      node("root", 100, 100),
      { ...node("ik_target", -20, 30), parent: "root" },
      { ...node("ik_child", 0, 0), parent: "ik_target" },
    ],
    slots: [
      { id: "slot", bone: "root", visible: true },
      { id: "child_slot", bone: "ik_child", visible: true },
    ],
    drawables: [artwork, drawable({ kind: "rect", size: { x: 2, y: 2 } }, identity, { slot: "child_slot" })],
  };
  assert.deepEqual(boundsOf(childTarget, { ikTargets: ["ik_target"] }), {
    minX: -20,
    minY: -1,
    maxX: 1,
    maxY: 30,
  });

  // An unknown target id falls back to artwork-only bounds.
  assert.deepEqual(boundsOf(visibleTarget, { ikTargets: ["missing"] }), {
    minX: -1,
    minY: -1,
    maxX: 1,
    maxY: 1,
  });
});

test("computeCameraFromBounds fits bounds into the padded capture frame with a Y-up flip", () => {
  const bounds = { minX: -10, minY: -5, maxX: 30, maxY: 15 };
  const camera = computeCameraFromBounds(bounds, {
    width: 100,
    height: 80,
    paddingPx: 10,
  });
  close(camera.scale, 2, "fitted scale");
  close(camera.originPx[0], 30, "origin x");
  close(camera.originPx[1], 50, "origin y");
  const project = (x, y) => [
    camera.originPx[0] + x * camera.scale,
    camera.originPx[1] - y * camera.scale,
  ];
  assert.deepEqual(project(bounds.minX, bounds.maxY), [10, 20]);
  assert.deepEqual(project(bounds.maxX, bounds.minY), [90, 60]);
});

test("computeCameraFromBounds handles one-axis, point and empty bounds deterministically", () => {
  const flatX = computeCameraFromBounds(
    { minX: 0, minY: 5, maxX: 10, maxY: 5 },
    { width: 120, height: 80, paddingPx: 10 },
  );
  close(flatX.scale, 10, "flat x fits width");
  close(flatX.originPx[0], 10, "flat x left edge");
  close(flatX.originPx[1], 40 + 5 * 10, "flat x keeps y centre");

  const point = computeCameraFromBounds(
    { minX: 4, minY: -6, maxX: 4, maxY: -6 },
    { width: 120, height: 80, paddingPx: 10 },
  );
  assert.deepEqual(point, { scale: 1, originPx: [56, 34] });

  const empty = computeCameraFromBounds(null, { width: 120, height: 80, paddingPx: 10 });
  assert.deepEqual(empty, { scale: 1, originPx: [60, 40] });

  assert.throws(
    () => computeCameraFromBounds(null, { width: 0, height: 80 }),
    (error) => isReviewError(error) && error.code === "invalid_argument",
  );
});

test("clip sampling covers motion at stepMs plus the exact end and hold adds no pose", () => {
  const nonLoop = createClipSampling({ id: "a", durationMs: 1000, looping: false }, 20);
  assert.equal(nonLoop.count, 51);
  assert.equal(nonLoop.timeAt(0), 0);
  assert.equal(nonLoop.timeAt(25), 500);
  assert.equal(nonLoop.timeAt(50), 1000);

  // A non-multiple duration includes its exact endpoint after the last grid step.
  const odd = sampleTimesForClip({ id: "b", durationMs: 1010, looping: false }, 20);
  assert.equal(odd.length, 52);
  assert.equal(odd[50], 1000);
  assert.equal(odd[51], 1010);

  // Looping clips sample just before wrap instead of duplicating t = 0 at the seam.
  const loop = sampleTimesForClip({ id: "c", durationMs: 1000, looping: true, holdMs: 350 }, 20);
  assert.equal(loop.length, 51);
  assert.ok(loop[50] > 980 && loop[50] < 1000, `loop end ${loop[50]}`);

  assert.deepEqual(sampleTimesForClip({ id: "s", durationMs: 1000, still: true }, 20), [0]);
  assert.deepEqual(sampleTimesForClip({ id: "z", durationMs: 0, looping: true }, 20), [0]);
  assert.throws(
    () => createClipSampling({ id: "x", durationMs: 100 }, 0),
    (error) => isReviewError(error) && error.code === "invalid_argument",
  );
});

test("fit explicit passes through without a WASM engine and clones per clip", async () => {
  const plan = {
    capture: {
      width: 640,
      height: 480,
      stepMs: 20,
      camera: {
        scope: "project",
        fit: "explicit",
        paddingPx: 16,
        explicit: { scale: 0.5, originPx: [320, 240] },
      },
    },
  };
  const projects = [
    { id: "p0", document: {}, clips: [{ id: "a" }, { id: "b" }] },
    { id: "p1", document: {}, clips: [{ id: "c" }] },
  ];
  const cameras = await computeReviewCameras({ plan, projects });
  assert.deepEqual(cameras.p0.a, { scale: 0.5, originPx: [320, 240] });
  assert.deepEqual(cameras.p0.b, { scale: 0.5, originPx: [320, 240] });
  assert.deepEqual(cameras.p1.c, { scale: 0.5, originPx: [320, 240] });
  assert.notEqual(cameras.p0.a, cameras.p0.b);
});
