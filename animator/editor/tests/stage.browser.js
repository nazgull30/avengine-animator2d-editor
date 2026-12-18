import { cameraProjection } from "../src/editorCamera";
import { pickDrawable, pickBone } from "../src/renderer/pick";
import { paintPose } from "./fixtures/posePainter.mjs";

function check(value, label) {
  if (!value) throw Error(label);
}

// Document-space point through one attachment.
function through(world, local) {
  return {
    x: world.m11 * local.x + world.m12 * local.y + world.tx,
    y: world.m21 * local.x + world.m22 * local.y + world.ty,
  };
}

function only(sample, drawable) {
  return { ...sample, drawables: [drawable] };
}

function pixelAt(canvas, point) {
  return canvas
    .getContext("2d", { willReadFrequently: true })
    .getImageData(Math.round(point.x), Math.round(point.y), 1, 1).data;
}

function capture(source, width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d").drawImage(source, 0, 0);
  return canvas;
}

export async function test(samples) {
  const width = 960;
  const height = 540;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  document.body.replaceChildren(canvas);
  const camera = { x: 0, y: 0, zoom: 1 };
  const world = { m11: 2, m12: 0.4, m21: -1, m22: 1, tx: 30, ty: 70 };
  const shapes = [
    { kind: "rect", size: { x: 20, y: 12 } },
    { kind: "circle", radius: 9 },
    {
      kind: "polygon",
      points: [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        { x: 0, y: 20 },
      ],
    },
  ];
  const sample = {
    nodes: [{ id: "joint", world }],
    slots: shapes.map((_, i) => ({
      id: `s${i}`,
      bone: "joint",
      visible: true,
    })),
    drawables: shapes.map((kind, i) => ({
      slot: `s${i}`,
      attachment_id: `a${i}`,
      kind,
      attachment_world: world,
      pivot: { offset: { x: 8, y: 4 } },
    })),
  };
  const paint = (value, options = {}) =>
    paintPose(canvas, value, undefined, { camera, ...options });
  check(!paint(sample).length, "synthetic diagnostics");
  // F M F, including shear: the world matrix and Y reflection map a local point
  // onto the pane, with the camera projection on top. Both values are the
  // literal frame matrix components the stage has always used.
  const projected = cameraProjection(camera);
  const screen = {
    x: width / 2 + projected.x + (2 * 4 + -0.4 * 4 + 30),
    y: height / 2 + projected.y + (1 * 4 + 1 * 4 + -70),
  };
  check(
    pixelAt(canvas, screen)[3] > 0,
    "F M F, including shear: sampled polygon covers its mapped point",
  );
  const polygon = only(sample, sample.drawables[2]);
  check(
    pickDrawable(polygon, through(world, { x: 4, y: 4 })) &&
      !pickDrawable(polygon, through(world, { x: 4, y: -4 })),
    "polygon Y",
  );
  const rect = only(sample, sample.drawables[0]);
  const circle = only(sample, sample.drawables[1]);
  check(
    pickDrawable(rect, through(world, { x: -9, y: -5 })) &&
      !pickDrawable(rect, through(world, { x: 8, y: 8 })) &&
      !pickDrawable(circle, through(world, { x: 8, y: 8 })) &&
      pickDrawable(circle, through(world, { x: 0, y: 8 })),
    "centered rect/circle",
  );
  sample.slots[1].visible = false;
  sample.drawables = [sample.drawables[2], sample.drawables[0]];
  const panned = { x: 12, y: -2, zoom: 1.5 };
  paint(sample, { camera: panned });
  const hiddenSpot = through(world, { x: -1, y: 8.3 });
  const panProjection = cameraProjection(panned);
  check(
    !pickDrawable(sample, hiddenSpot),
    "reorder and hide: hidden slot is not pickable",
  );
  check(
    Math.abs(
      width / 2 + panProjection.x + 1.5 * world.tx - 537,
    ) < 1e-6,
    "camera",
  );
  check(
    pickBone(sample, through(world, { x: 9, y: 5 })) === "joint",
    "slot bone selection",
  );
  const artwork = canvas.toDataURL();
  paint(sample, { camera: panned, preview: true });
  check(canvas.toDataURL() === artwork, "preview leaves the artwork unchanged");
  const frames = [];
  for (const [frame, pose] of Object.entries(samples)) {
    for (const viewHeight of [540, 432]) {
      canvas.height = viewHeight;
      paint({ nodes: [], slots: [], drawables: [] });
      const blank = capture(canvas, width, viewHeight);
      paint(pose);
      const after = capture(canvas, width, viewHeight);
      const reversed = {
        ...pose,
        nodes: pose.nodes.toReversed(),
        slots: pose.slots.toReversed(),
      };
      paint(reversed);
      check(
        canvas.toDataURL() === after.toDataURL(),
        "Orbit order ignores reversed node and slot arrays",
      );
      const head = pose.drawables.find(
        (drawable) => drawable.attachment_id === "orbit.head",
      );
      check(
        !head ||
          pickBone(pose, through(head.attachment_world, { x: 0, y: 0 })) ===
            "head",
        "Orbit selection",
      );
      const a = blank.getContext("2d").getImageData(0, 0, width, viewHeight).data;
      const b = after.getContext("2d").getImageData(0, 0, width, viewHeight).data;
      let changed = 0;
      let painted = 0;
      for (let i = 0; i < a.length; i += 4) {
        if (b[i + 3]) painted++;
        if (
          a[i] !== b[i] ||
          a[i + 1] !== b[i + 1] ||
          a[i + 2] !== b[i + 2] ||
          a[i + 3] !== b[i + 3]
        )
          changed++;
      }
      frames.push({
        frame,
        height: viewHeight,
        painted,
        changed,
        before: blank.toDataURL(),
        after: after.toDataURL(),
      });
    }
  }
  return frames;
}
