// node --experimental-strip-types --test tests/shear-affine.mjs
//
// Affine coordinates of a sheared pose read by the editing surfaces: bone
// direction and joint origins, the screen projection of those points, and the
// analytic pointer pick against a skewed sprite rect and a skinned mesh whose
// vertices were resolved by the runtime. Every check reads plain numbers, never
// an image, and uses a matrix whose linear part is deliberately not a pure
// rotation-plus-scale.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  liveOverlays,
  skeletonFromSample,
  worldToScreen,
} from "../src/renderer/overlays/index.ts";
import { pickBone, pickDrawable } from "../src/renderer/pick.ts";

const close = (actual, expected, message) =>
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    message ?? `${actual} != ${expected}`,
  );

const IDENTITY = { m11: 1, m12: 0, m21: 0, m22: 1, tx: 0, ty: 0 };

const compose = (a, b) => ({
  m11: a.m11 * b.m11 + a.m12 * b.m21,
  m12: a.m11 * b.m12 + a.m12 * b.m22,
  m21: a.m21 * b.m11 + a.m22 * b.m21,
  m22: a.m21 * b.m12 + a.m22 * b.m22,
  tx: a.m11 * b.tx + a.m12 * b.ty + a.tx,
  ty: a.m21 * b.tx + a.m22 * b.ty + a.ty,
});

const through = (m, point) => ({
  x: m.m11 * point.x + m.m12 * point.y + m.tx,
  y: m.m21 * point.x + m.m22 * point.y + m.ty,
});

// `T * R * Sh * S` with a 90-degree rotation, a double X scale and shear.
const parent = {
  m11: 0.4,
  m12: -1,
  m21: 2,
  m22: 0.3,
  tx: 10,
  ty: -4,
};
const armLocal = { m11: 0.4, m12: 2, m21: -1, m22: 0.3, tx: 3, ty: 1 };
const arm = compose(parent, armLocal);

const view = { x: 100, y: 200, scale: 2 };

const rectDrawable = {
  slot: "banner",
  attachment_id: "banner_rect",
  attachment_world: { m11: 1, m12: 0.8, m21: 0, m22: 1, tx: 0, ty: 0 },
  pivot: { offset: { x: 0, y: 0 } },
  kind: { kind: "rect", size: { x: 4, y: 2 } },
};

const shearedSample = {
  nodes: [
    { id: "root", world: parent },
    { id: "arm", world: arm },
  ],
  slots: [{ id: "banner", bone: "arm", visible: true }],
  drawables: [rectDrawable],
};

const skeleton = [
  { id: "root", length: 2 },
  { id: "arm", length: 1 },
];

test("sheared joints and bones read the sampled affine, not a TRS rebuild", () => {
  const { bones, joints } = skeletonFromSample(shearedSample, skeleton, "arm");

  assert.equal(joints.length, 2);
  const root = joints.find((joint) => joint.id === "root");
  const armJoint = joints.find((joint) => joint.id === "arm");
  close(root.point.x, parent.tx, "root joint x");
  close(root.point.y, parent.ty, "root joint y");
  close(armJoint.point.x, arm.tx, "child joint x");
  close(armJoint.point.y, arm.ty, "child joint y");
  assert.equal(armJoint.selected, true);

  // The bone grows along the sampled local X column (m11, m21), which shear
  // tilts away from the unit circle direction a rotation-only read would use.
  const rootBone = bones.find((bone) => bone.id === "root");
  const axis = Math.hypot(parent.m11, parent.m21);
  close(rootBone.to.x, parent.tx + (parent.m11 / axis) * 2, "bone x");
  close(rootBone.to.y, parent.ty + (parent.m21 / axis) * 2, "bone y");
  assert.notEqual(parent.m12, 0, "the matrix really carries shear");
  assert.notEqual(parent.m21 * parent.m11, 0, "the X axis is slanted");
  // A rotation-only read would put the child origin wherever the rotation
  // points; the sampled affine keeps the exact composed translation.
  close(arm.tx, parent.m11 * armLocal.tx + parent.m12 * armLocal.ty + parent.tx);
});

test("picking follows the skewed rect instead of its axis-aligned bounds", () => {
  // Local (1.9, 0.9) maps to (2.62, 0.9) under the shear, outside the
  // axis-aligned box [-2, 2] x [-1, 1] a bounding-box pick would accept.
  const insideSkew = { x: 2.62, y: 0.9 };
  const insideLocal = { x: 1.9, y: 0.9 };
  const mirrored = { x: 2.62, y: -0.9 };
  const probe = through(rectDrawable.attachment_world, insideLocal);
  close(probe.x, insideSkew.x, "probe x");
  close(probe.y, insideSkew.y, "probe y");
  assert.equal(Math.abs(probe.x) > 2, true, "the probe leaves the AABB");

  assert.equal(pickDrawable(shearedSample, insideSkew)?.drawable.attachment_id, "banner_rect");
  assert.equal(pickBone(shearedSample, insideSkew), "arm");
  // The same X on the other side of the box is outside the parallelogram.
  assert.equal(pickDrawable(shearedSample, mirrored), null);
  // And the inverse transform keeps accepting a genuinely local point.
  assert.equal(pickDrawable(shearedSample, { x: 0, y: 0 })?.slot.id, "banner");
});

test("weighted mesh picking uses the skinned, sheared vertex positions", () => {
  // The runtime resolved these vertices through the sheared bone matrices.
  const positions = [
    { x: 10.17, y: -5.535 },
    { x: 10.63, y: -1.645 },
    { x: 8.75, y: -5.745 },
  ];
  const sample = {
    nodes: shearedSample.nodes,
    slots: [{ id: "body", bone: "arm", visible: true }],
    drawables: [
      {
        slot: "body",
        attachment_id: "skin",
        attachment_world: IDENTITY,
        pivot: { offset: { x: 0, y: 0 } },
        kind: { kind: "mesh", asset: "hero", vertices: [], uvs: [], triangles: [[0, 1, 2]] },
      },
    ],
    meshes: [
      { slot: "body", attachment: "skin", positions, indices: [0, 1, 2] },
    ],
  };
  const midpoint = {
    x: (positions[0].x + positions[1].x + positions[2].x) / 3,
    y: (positions[0].y + positions[1].y + positions[2].y) / 3,
  };
  assert.equal(pickBone(sample, midpoint), "arm");
  assert.equal(pickDrawable(sample, { x: 100, y: 100 }), null);
});

test("overlay screen projection keeps a sheared joint under the camera", () => {
  const draw = liveOverlays({ view, sample: shearedSample, skeleton, selected: "arm" })[0];
  const projected = worldToScreen(view, { x: arm.tx, y: arm.ty });
  // The joint markers are screen-space circles at the projected affine origin.
  const marker = draw.primitives.find(
    (primitive) =>
      primitive.kind === "circle" &&
      Math.abs(primitive.x - projected.x) < 1e-6 &&
      Math.abs(primitive.y - projected.y) < 1e-6,
  );
  assert.ok(marker, "a joint marker is drawn at the sampled world origin");
  // The bone segment starts at the same projected root and tilts with X.
  const start = draw.primitives.some(
    (primitive) =>
      primitive.kind === "polyline" &&
      Math.abs(primitive.points[0].x - projected.x) < 1e-6 &&
      Math.abs(primitive.points[0].y - projected.y) < 1e-6,
  );
  assert.equal(start, true, "a bone starts at the sampled child origin");
});
