// Screen-to-world and world-to-screen checks for the shared stage camera.
//
//   node --test tests/editor-camera.mjs
//
// The same transform feeds the WebGPU frame presentation and the pointer hit
// test, so these checks pin the numbers that drawing and picking share: CSS and
// device pixel ratios, zoom, pan, resize, mirroring and the renderer's single Y
// flip. Picking runs on a synthetic runtime sample, so no browser or GPU is
// needed.

import assert from "node:assert/strict";
import test from "node:test";
import {
  backingSize,
  boundedBackingRatio,
  cameraProjection,
  presentationOf,
  screenToWorld,
  stageView,
  worldToDevice,
  worldToScreen,
  zoomBy,
} from "../src/editorCamera.ts";
import { pickBone } from "../src/renderer/pick.ts";

const close = (actual, expected, message) =>
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    `${message}: ${actual} != ${expected}`,
  );

const points = [
  { x: 0, y: 0 },
  { x: 12.5, y: -73.25 },
  { x: -240, y: 88 },
  { x: 1e4, y: -1e4 },
];

const cameras = [
  { x: 0, y: 0, zoom: 1 },
  { x: -37.5, y: 21.25, zoom: 2.75 },
  { x: 88, y: -12, zoom: 0.4, center: { x: 15, y: -90 } },
  { x: 0, y: 0, zoom: 1.5, center: { x: -3.5, y: 2.25 } },
];

for (const ratio of [1, 1.5, 2, 2.625]) {
  for (const camera of cameras) {
    for (const mirrored of [false, true]) {
      const view = stageView(camera, 0.75, 960, 540, ratio, mirrored);
      for (const world of points) {
        const screen = worldToScreen(view, world);
        const back = screenToWorld(view, screen);
        close(back.x, world.x, `world x at ${ratio}`);
        close(back.y, world.y, `world y at ${ratio}`);
      }
      for (const screen of [
        { x: 0, y: 0 },
        { x: 960, y: 540 },
        { x: 123.5, y: 456.25 },
      ]) {
        const world = screenToWorld(view, screen);
        const back = worldToScreen(view, world);
        close(back.x, screen.x, `screen x at ${ratio}`);
        close(back.y, screen.y, `screen y at ${ratio}`);
      }
    }
  }
}

test("a device position is the renderer presentation pixel", () => {
  for (const ratio of [1, 1.5, 2, 2.625]) {
    for (const camera of cameras) {
      for (const mirrored of [false, true]) {
        const view = stageView(camera, 0.75, 800, 450, ratio, mirrored);
        const presentation = presentationOf(view);
        const sign = mirrored ? -1 : 1;
        for (const world of points) {
          const [x, y] = worldToDevice(view, world);
          // Presentation::to_pixels in avengine-animator-render.
          const unit = 0.75 * presentation.scale;
          const pixelX = world.x * unit * sign + presentation.offsetX;
          const pixelY =
            presentation.frameHeight - (world.y * unit + presentation.offsetY);
          close(x, pixelX, "presentation x");
          close(y, pixelY, "presentation y");
        }
      }
    }
  }
});

test("zoom and pan keep the pane centre fixed and follow the PixiJS stage", () => {
  const base = { x: 0, y: 0, zoom: 1, center: { x: 0, y: -145 } };
  const ratio = 2;
  const world = { x: 20, y: -70 };
  const before = stageView(base, 1, 900, 500, ratio);
  const centre = worldToScreen(before, world);
  const zoomedView = stageView(zoomBy(base, 2), 1, 900, 500, ratio);
  const zoomed = worldToScreen(zoomedView, world);
  close(zoomed.x, 450 + (centre.x - 450) * 2, "zoom x about the pane centre");
  close(zoomed.y, 250 + (centre.y - 250) * 2, "zoom y about the pane centre");
  const pannedView = stageView({ ...base, x: 40, y: -25 }, 1, 900, 500, ratio);
  const panned = worldToScreen(pannedView, world);
  close(panned.x, centre.x + 40, "pan x in CSS pixels");
  close(panned.y, centre.y - 25, "pan y in CSS pixels");
  // The PixiJS placement is the same numbers in CSS pixels.
  const projection = cameraProjection(base, 1);
  close(centre.x, 450 + projection.x + world.x * projection.scale, "Pixi x");
  close(centre.y, 250 + projection.y - world.y * projection.scale, "Pixi y");
});

test("mirroring reflects the pane about the pan position", () => {
  const camera = { x: 60, y: 0, zoom: 1.25 };
  const plain = stageView(camera, 1, 800, 400, 2, false);
  const mirrored = stageView(camera, 1, 800, 400, 2, true);
  const world = { x: 45, y: 30 };
  const right = worldToScreen(plain, world);
  const left = worldToScreen(mirrored, world);
  close(left.x, 800 + 2 * camera.x - right.x, "mirrored x");
  close(left.y, right.y, "mirrored y");
});

test("resize and device pixel ratio keep CSS positions", () => {
  const camera = { x: 10, y: -20, zoom: 1.1 };
  const small = stageView(camera, 1, 640, 360, 1);
  const large = stageView(camera, 1, 1280, 720, 2);
  close(small.ratio, 1, "small ratio");
  close(large.ratio, 2, "large ratio");
  close(large.width, 2560, "backing width");
  assert.deepEqual(backingSize(801, 451, 1.5), {
    width: Math.round(801 * 1.5),
    height: Math.round(451 * 1.5),
  });
  const world = { x: 0, y: -100 };
  const a = worldToScreen(small, world);
  const b = worldToScreen(large, world);
  // Doubling the pane and the ratio keeps the CSS position at the same affine
  // offset from each pane's own centre.
  close(a.x - 320, b.x - 640, "relative x across resize");
  close(a.y - 180, b.y - 360, "relative y across resize");
});

test("a wide pane never asks for a surface beyond the device limit", () => {
  // The WebGL2 host negotiates a 2048 texture envelope, which a 1032 px pane
  // at ratio 2 would exceed; the stage has to present at the capped ratio.
  const capped = boundedBackingRatio(2, 2048, 1032, 471);
  close(capped, 2048 / 1032, "capped ratio");
  const size = backingSize(1032, 471, capped);
  assert.ok(
    size.width <= 2048 && size.height <= 2048,
    `backing ${size.width}x${size.height}`
  );
  close(boundedBackingRatio(2, 8192, 1032, 471), 2, "a roomy device keeps ratio 2");
  close(boundedBackingRatio(1, 2048, 760, 318), 1, "ratio 1 stays untouched");
  close(boundedBackingRatio(2, 0, 1032, 471), 2, "an unknown limit keeps the ratio");
});

function sample(drawables, slots = [{ id: "slot", bone: "bone", visible: true }]) {
  return { nodes: [], slots, drawables };
}

const identity = { m11: 1, m12: 0, m21: 0, m22: 1, tx: 0, ty: 0 };
const rect = (attachment, world = identity, size = { x: 40, y: 20 }) => ({
  slot: "slot",
  attachment_id: attachment,
  attachment_world: world,
  pivot: { offset: { x: 0, y: 0 } },
  kind: { kind: "rect", size },
});

test("picking selects the front-most visible shape under the pointer", () => {
  const front = rect("front", { m11: 1, m12: 0, m21: 0, m22: 1, tx: 10, ty: 0 });
  const back = rect("back", { m11: 1, m12: 0, m21: 0, m22: 1, tx: 0, ty: 0 });
  const stage = sample([back, front], [
    { id: "slot", bone: "front_bone", visible: true },
  ]);
  assert.equal(pickBone(stage, { x: 0, y: 0 }), "front_bone");
  assert.equal(pickBone(stage, { x: -15, y: 0 }), "front_bone");
  assert.equal(pickBone(stage, { x: -30, y: 0 }), null);
  assert.equal(pickBone(stage, { x: 45, y: 12 }), null);
  const hidden = sample([back], [{ id: "slot", bone: "bone", visible: false }]);
  assert.equal(pickBone(hidden, { x: 0, y: 0 }), null);
});

test("picking respects rotation, circles, polygons and meshes", () => {
  const rotated = rect("rotated", {
    m11: Math.SQRT1_2,
    m12: -Math.SQRT1_2,
    m21: Math.SQRT1_2,
    m22: Math.SQRT1_2,
    tx: 0,
    ty: 0,
  });
  assert.equal(pickBone(sample([rotated]), { x: 13, y: 13 }), "bone");
  assert.equal(pickBone(sample([rotated]), { x: 0, y: 20 }), null);
  const circle = {
    ...rect("circle"),
    kind: { kind: "circle", radius: 10 },
  };
  assert.equal(pickBone(sample([circle]), { x: 6, y: 8 }), "bone");
  assert.equal(pickBone(sample([circle]), { x: 6, y: 9 }), null);
  const polygon = {
    ...rect("polygon"),
    kind: {
      kind: "polygon",
      points: [
        { x: -10, y: -10 },
        { x: 10, y: -10 },
        { x: 0, y: 10 },
      ],
    },
  };
  assert.equal(pickBone(sample([polygon]), { x: 0, y: 5 }), "bone");
  assert.equal(pickBone(sample([polygon]), { x: 9, y: 8 }), null);
  const mesh = {
    ...rect("mesh"),
    kind: { kind: "mesh", asset: "a", vertices: [], uvs: [], triangles: [] },
  };
  const stage = {
    ...sample([mesh]),
    meshes: [
      {
        slot: "slot",
        attachment: "mesh",
        source_attachment: "mesh",
        layer: "layer",
        draw_order: 0,
        asset: "a",
        region: null,
        position_space: "document",
        uv_space: "region",
        positions: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 0, y: 100 },
        ],
        uvs: [],
        indices: [0, 1, 2],
      },
    ],
  };
  assert.equal(pickBone(stage, { x: 20, y: 20 }), "bone");
  assert.equal(pickBone(stage, { x: 90, y: 90 }), null);
});

test("a mirrored pane picks the world point the pointer is drawn over", () => {
  const camera = { x: 0, y: 0, zoom: 1.5 };
  const view = stageView(camera, 1, 640, 360, 2, true);
  const world = { x: 30, y: -12 };
  const drawable = rect("mirrored", {
    m11: 1,
    m12: 0,
    m21: 0,
    m22: 1,
    tx: world.x,
    ty: world.y,
  });
  const screen = worldToScreen(view, world);
  const picked = screenToWorld(view, screen);
  assert.equal(pickBone(sample([drawable]), picked), "bone");
});
