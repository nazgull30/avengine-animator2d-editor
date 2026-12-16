import { Application } from "pixi.js";
import { scene } from "../src/Stage";
import { rig } from "../src/model";

function check(value, label) {
  if (!value) throw Error(label);
}

export async function test(samples) {
  const app = new Application();
  await app.init({
    width: 960,
    height: 540,
    antialias: true,
    autoStart: false,
    preference: "webgl",
    backgroundAlpha: 0,
  });
  document.body.replaceChildren(app.canvas);
  const draw = scene(app);
  const camera = { x: 0, y: 0, zoom: 1 };
  let selected;
  const shared = {
    camera,
    bones: true,
    preview: false,
    pan: false,
    select: (id) => (selected = id),
    selected: "head",
  };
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
  draw({ ...shared, sample });
  const find = (id) => app.stage.getChildByLabel(id, true);
  const body = find("a0").parent;
  const matrix = find("a2").localTransform;
  check(
    [matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx, matrix.ty].every(
      (v, i) => Math.abs(v - [2, 1, -0.4, 1, 30, -70][i]) < 1e-6,
    ),
    "F M F, including shear",
  );
  check(
    find("a2").containsPoint({ x: 4, y: -4 }) &&
      !find("a2").containsPoint({ x: 4, y: 4 }),
    "polygon Y",
  );
  check(
    find("a0").containsPoint({ x: -9, y: -5 }) &&
      !find("a1").containsPoint({ x: 8, y: 8 }),
    "centered rect/circle",
  );
  sample.slots[1].visible = false;
  sample.drawables = [sample.drawables[2], sample.drawables[0]];
  draw({ ...shared, sample, camera: { x: 12, y: -2, zoom: 1.5 } });
  check(
    body.children.map((v) => v.label).join() === "a2,a0" && !find("a1"),
    "reorder and hide",
  );
  check(find("joint").toGlobal({ x: 0, y: 0 }).x === 537, "camera");
  find("a0").onpointerdown({ button: 0 });
  check(selected === "joint", "slot bone selection");
  draw({ ...shared, sample, preview: true });
  check(
    !find("joint").parent.visible && find("a0").eventMode === "none",
    "preview",
  );
  const frames = [];
  for (const [frame, pose] of Object.entries(samples)) {
    for (const height of [540, 432]) {
      app.renderer.resize(960, height);
      const capture = () => {
        const canvas = document.createElement("canvas");
        canvas.width = 960;
        canvas.height = height;
        canvas.getContext("2d").drawImage(app.canvas, 0, 0);
        return canvas;
      };
      draw({
        ...shared,
        frame: Number(frame),
        selected: 3,
        offsets: rig.map(() => ({ x: 0, y: 0, angle: 0 })),
      });
      const before = capture();
      draw({ ...shared, sample: pose });
      const after = capture();
      draw({
        ...shared,
        sample: {
          ...pose,
          nodes: pose.nodes.toReversed(),
          slots: pose.slots.toReversed(),
        },
      });
      const head = find("orbit.head");
      selected = null;
      head.onpointerdown({ button: 0 });
      check(selected === "head", "Orbit selection with reversed slot/node arrays");
      check(
        head.parent.children.map((v) => v.label).join() ===
          pose.drawables.map((d) => d.attachment_id).join(),
        "Orbit order",
      );
      const pixels = (c) =>
        c.getContext("2d").getImageData(0, 0, 960, height).data;
      const a = pixels(before),
        b = pixels(after);
      let changed = 0,
        painted = 0;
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
      check(head.parent.visible, "sampled artwork visible");
      frames.push({
        frame,
        height,
        painted,
        changed,
        before: before.toDataURL(),
        after: after.toDataURL(),
      });
    }
  }
  app.destroy(true, { children: true });
  return frames;
}
