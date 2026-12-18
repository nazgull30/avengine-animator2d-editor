// node --experimental-strip-types --test tests/renderer-overlay-live.mjs
//
// Live skeletal and path overlays are derived from one sampled pose and one
// authored skeleton: bone roots and directions, joint selection, degenerate
// transforms, the motion guide and the mirrored camera. The checks read plain
// numbers, never an image.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  liveOverlays,
  skeletonFromSample,
  worldToScreen,
} from "../src/renderer/overlays/index.ts";
import { view } from "./fixtures/webgpu-overlays.mjs";

const close = (actual, expected, message) =>
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    message ?? `${actual} != ${expected}`,
  );

const affine = (tx, ty, angle = 0) => ({
  m11: Math.cos(angle),
  m12: -Math.sin(angle),
  m21: Math.sin(angle),
  m22: Math.cos(angle),
  tx,
  ty,
});

const sample = {
  nodes: [
    { id: "root", world: affine(0, 0, 0) },
    { id: "arm", world: affine(2, 0, Math.PI / 2) },
    { id: "singular", world: { ...affine(3, 1), m11: 0, m21: 0 } },
  ],
  slots: [],
  drawables: [],
};

const skeleton = [
  { id: "root", length: 2 },
  { id: "arm", length: 1 },
  { id: "singular", length: 1 },
];

test("bones follow the sampled local X axis and authored length", () => {
  const { bones, joints } = skeletonFromSample(sample, skeleton, "arm");
  assert.equal(bones.length, 2, "a degenerate axis contributes no bone");
  const [root, arm] = bones;
  close(root.from.x, 0);
  close(root.from.y, 0);
  close(root.to.x, 2);
  close(root.to.y, 0);
  close(arm.from.x, 2);
  close(arm.to.x, 2);
  close(arm.to.y, 1);
  assert.equal(joints.length, 3, "every sampled node keeps its joint");
  assert.equal(joints.find((joint) => joint.id === "arm").selected, true);
  assert.equal(joints.find((joint) => joint.id === "root").selected, false);
});

test("a missing length or a non-finite world leaves the joint alone", () => {
  const { bones } = skeletonFromSample(
    {
      nodes: [
        { id: "a", world: affine(0, 0) },
        { id: "b", world: { ...affine(1, 1), tx: Number.NaN } },
      ],
      slots: [],
      drawables: [],
    },
    [{ id: "a", length: null }],
    "a",
  );
  assert.equal(bones.length, 0);
});

test("the live description projects through the shared camera", () => {
  const draws = liveOverlays({
    view,
    sample,
    skeleton,
    selected: "arm",
  });
  assert.equal(draws.length, 1, "one skeletal layer");
  assert.ok(draws[0].primitives.length > 0);
  const { bones } = skeletonFromSample(sample, skeleton, "arm");
  const projected = worldToScreen(view, bones[0].from);
  const line = draws[0].primitives.find(
    (primitive) => primitive.kind === "polyline" && primitive.points.length === 2,
  );
  const startsAtRoot = draws[0].primitives.some(
    (primitive) =>
      primitive.kind === "polyline" &&
      Math.abs(primitive.points[0].x - projected.x) < 1e-9 &&
      Math.abs(primitive.points[0].y - projected.y) < 1e-9,
  );
  assert.ok(line && startsAtRoot, "a bone starts at the projected root");
});

test("motion guides draw without an authored path", () => {
  const motion = {
    points: [
      { x: 0, y: 0, time_s: 0, speed: 1, color: 0x74f4d0 },
      { x: 1, y: 0, time_s: 0.5, speed: 2, color: 0xffbc68 },
    ],
  };
  const draws = liveOverlays({
    view,
    sample,
    skeleton,
    selected: "arm",
    bones: false,
    motion,
  });
  assert.equal(draws.length, 1);
  assert.ok(draws[0].primitives.length >= 3, "segment plus endpoint dots");
  assert.equal(draws[0].labels.length, 0);
});

test("an authored path keeps its anchors and adds the guide", () => {
  const path = {
    start: { x: 0, y: 0 },
    segments: [{ kind: "line", to: { x: 1, y: 1 } }],
    closed: false,
  };
  const motion = {
    points: [
      { x: 0, y: 0, time_s: 0, speed: 1, color: 0x74f4d0 },
      { x: 1, y: 1, time_s: 0.5, speed: 2, color: 0xffbc68 },
    ],
  };
  const draws = liveOverlays({
    view,
    sample,
    skeleton,
    selected: "arm",
    bones: false,
    path,
    motion,
  });
  assert.equal(draws.length, 1);
  const anchors = draws[0].primitives.filter(
    (primitive) => primitive.kind === "rect",
  );
  assert.ok(anchors.length >= 2, "start and end anchors");
  assert.ok(
    draws[0].primitives.length > anchors.length,
    "the motion guide shares the layer",
  );
});

test("the mirrored camera keeps the overlay on the same world point", () => {
  const mirrored = { ...view, mirror: true };
  const draws = liveOverlays({
    view: mirrored,
    sample,
    skeleton,
    selected: "arm",
    extent: { width: 800, height: 600 },
  });
  const projected = worldToScreen(mirrored, { x: 2, y: 0 });
  const found = draws[0].primitives.some(
    (primitive) =>
      primitive.kind === "polyline" &&
      primitive.points.some(
        (point) =>
          Math.abs(point.x - projected.x) < 1e-9 &&
          Math.abs(point.y - projected.y) < 1e-9,
      ),
  );
  assert.ok(found, "the bone tip lands where the mirrored camera says");
});

test("a dragged handle leaves its authored point in the overlay", () => {
  const handles = [
    {
      id: "arm",
      kind: "joint",
      label: "Move arm",
      point: { x: 2, y: 0 },
    },
  ];
  const drawn = liveOverlays({
    view,
    sample,
    skeleton,
    selected: "arm",
    handles,
  });
  const idle = worldToScreen(view, { x: 2, y: 0 });
  const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < 25;
  const atPoint = (draw, point) =>
    draw[0].primitives.some((primitive) => {
      if (primitive.kind === "line")
        return (
          near({ x: primitive.x1, y: primitive.y1 }, point) ||
          near({ x: primitive.x2, y: primitive.y2 }, point)
        );
      if (primitive.kind === "circle")
        return near({ x: primitive.x, y: primitive.y }, point);
      if (primitive.kind === "polyline")
        return primitive.points.some((candidate) => near(candidate, point));
      if (primitive.kind === "rect")
        return near(
          { x: primitive.x + primitive.width / 2, y: primitive.y + primitive.height / 2 },
          point,
        );
      return false;
    });
  const atIdle = atPoint(drawn, idle);
  assert.ok(atIdle, "the handle starts at its authored world point");
  const moved = liveOverlays({
    view,
    sample,
    skeleton,
    selected: "arm",
    handles,
    moving: "arm",
    draft: { x: 3, y: 2 },
  });
  const target = worldToScreen(view, { x: 3, y: 2 });
  const atDraft = atPoint(moved, target);
  assert.ok(atDraft, "the draft world point drives the drawn handle");
});
