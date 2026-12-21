// Focused regression for the Review Player's skeletal overlay drawing.
//
// The live player draws visible tapered bone shapes (outlined, translucent
// fill, small round joints) instead of the old crosshair markers. Authored
// bone lengths keep their endpoint formula; length-less nodes infer one
// parent-to-child segment from the evaluated hierarchy, skipping helpers,
// IK targets, shadow helpers, explicit zero lengths and duplicate segments.
// The test drives the real wasm-mode.js in a VM with a deterministic
// adapter/renderer and captures the overlay Canvas2D calls; no build, browser
// or WASM binary is required.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");

function createRecordingContext() {
  const state = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    globalAlpha: 1,
    lineCap: "butt",
    lineJoin: "miter",
    lineDash: [],
  };
  const ctx = {
    ops: [],
    _path: [],
    _stack: [],
    save() {
      this._stack.push({ ...state, lineDash: state.lineDash.slice() });
      this.ops.push({ op: "save" });
    },
    restore() {
      const previous = this._stack.pop();
      if (previous) {
        Object.assign(state, previous);
        state.lineDash = previous.lineDash.slice();
      }
      this.ops.push({ op: "restore" });
    },
    setTransform() {},
    clearRect() {
      this.ops = [];
    },
    beginPath() {
      this._path = [];
    },
    moveTo(x, y) {
      this._path.push(["moveTo", x, y]);
    },
    lineTo(x, y) {
      this._path.push(["lineTo", x, y]);
    },
    arc(x, y, radius, start, end) {
      this._path.push(["arc", x, y, radius, start, end]);
    },
    rect(x, y, width, height) {
      this._path.push(["rect", x, y, width, height]);
    },
    closePath() {
      this._path.push(["closePath"]);
    },
    setLineDash(dash) {
      state.lineDash = Array.isArray(dash) ? dash.slice() : [];
    },
    getLineDash() {
      return state.lineDash.slice();
    },
    fill() {
      this.ops.push({
        op: "fill",
        style: state.fillStyle,
        alpha: state.globalAlpha,
        path: this._path.slice(),
      });
    },
    stroke() {
      this.ops.push({
        op: "stroke",
        style: state.strokeStyle,
        width: state.lineWidth,
        alpha: state.globalAlpha,
        cap: state.lineCap,
        join: state.lineJoin,
        dash: state.lineDash.slice(),
        path: this._path.slice(),
      });
    },
    fillText() {},
  };
  for (const property of [
    "fillStyle",
    "strokeStyle",
    "lineWidth",
    "globalAlpha",
    "lineCap",
    "lineJoin",
  ]) {
    Object.defineProperty(ctx, property, {
      get() {
        return state[property];
      },
      set(value) {
        state[property] = value;
      },
    });
  }
  return ctx;
}

function world(tx, ty, m11 = 1, m21 = 0) {
  return { m11, m12: 0, m21, m22: 1, tx, ty };
}

async function openFixture(document, sampleNodes) {
  const playerSource = await readFile(
    join(ROOT, "animator/review/assets/player/wasm-mode.js"),
    "utf8",
  );

  class FakeAnimator {
    load_ron() {
      return JSON.stringify({ ok: true, revision: 0 });
    }
    load_json() {
      return JSON.stringify({ ok: true, revision: 0 });
    }
    snapshot_json() {
      return JSON.stringify({ ok: true, document });
    }
    sample_json() {
      return JSON.stringify({ ok: true, sample: { nodes: sampleNodes } });
    }
    mesh_json() {
      return JSON.stringify({ ok: true, meshes: [] });
    }
    export_ron() {
      return JSON.stringify({ ok: true, document: "(document)" });
    }
    free() {}
  }

  const renderer = {
    adapter_name: "focused-bone-overlay",
    adapter_backend: "webgl2",
    max_texture_dimension: 4096,
    missing_texture_batches: 0,
    device_is_lost: false,
    context_lost: false,
    load_ron() {},
    upload_texture() {},
    set_plan() {},
    set_presentation() {},
    clear_frames() {},
    encode_plan_frame() {
      return {
        time_s: 0,
        items: 0,
        quads: 0,
        meshes: 0,
        mesh_vertices: 0,
        mesh_indices: 0,
        planned_draws: 0,
        free() {},
      };
    },
    draw() {
      return 0;
    },
    resize() {},
    preview_ron() {},
    clear_preview() {},
    free() {},
  };

  const overlayContext = createRecordingContext();
  const overlayCanvas = {
    width: 0,
    height: 0,
    style: {},
    getContext(kind) {
      return kind === "2d" ? overlayContext : null;
    },
    getBoundingClientRect() {
      return {
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        width: overlayCanvas.width,
        height: overlayCanvas.height,
      };
    },
    parentNode: null,
  };
  const mainCanvas = {
    width: 640,
    height: 480,
    clientWidth: 640,
    clientHeight: 480,
    style: {},
    parentNode: null,
    getBoundingClientRect() {
      return { x: 0, y: 0, left: 0, top: 0, width: 640, height: 480 };
    },
    getContext() {
      return {};
    },
  };

  const sandbox = {
    TextDecoder,
    TextEncoder,
    console,
    ReviewPlayerRuntime: {
      factories: {
        adapter: async () => ({ Animator: FakeAnimator }),
        renderer: async () => ({
          BrowserRenderer: {
            async create_webgl2_for_canvas() {
              return renderer;
            },
          },
        }),
      },
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(playerSource, sandbox, { filename: "wasm-mode.js" });

  const deck = {
    format: "avengine.animator.review",
    version: 1,
    mode: "interactive",
    capture: { width: 640, height: 480 },
    runtime: {
      packages: [
        { id: "json-adapter", role: "json-adapter", payload: "adapter-wasm" },
        { id: "render-webgl2", role: "render-webgl2", payload: "renderer-wasm" },
      ],
    },
  };
  const project = {
    id: "p0",
    name: "Bone overlay fixture",
    document: { payload: "doc-ron", format: "ron" },
    textures: [],
    clips: [
      {
        id: "pose",
        durationMs: 1000,
        camera: { scale: 1, originPx: [320, 240] },
      },
    ],
  };
  const payload = (id) => {
    if (id === "doc-ron") return new TextEncoder().encode("(document)");
    if (id === "adapter-wasm") return new Uint8Array([1]);
    if (id === "renderer-wasm") return new Uint8Array([2]);
    return undefined;
  };

  const mode = await sandbox.ReviewPlayer.openMode({
    deck,
    canvas: mainCanvas,
    project,
    clip: project.clips[0],
    payload,
    overlayCanvas,
  });
  mode.setOverlayFlags({ bones: true, meshes: false, ik: false });
  overlayContext.ops = [];
  mode.draw(0);
  return { mode, ops: overlayContext.ops };
}

const baseDocument = (nodes, extra = {}) => ({
  units: { pixels_per_unit: 1 },
  default_skin: "default",
  skeleton: { nodes },
  slots: [],
  constraints: [],
  skins: [{ id: "default", slots: [] }],
  ...extra,
});

const polygonFills = (ops) =>
  ops.filter(
    (entry) =>
      entry.op === "fill" &&
      entry.style === "#b0cfe6" &&
      entry.alpha === 0.32 &&
      entry.path.length === 5,
  );
const jointFills = (ops) =>
  ops.filter(
    (entry) =>
      entry.op === "fill" &&
      entry.style === "#b0cfe6" &&
      entry.alpha === 1 &&
      entry.path.length === 1 &&
      entry.path[0][0] === "arc",
  );
const jointStrokes = (ops) =>
  ops.filter(
    (entry) =>
      entry.op === "stroke" &&
      entry.style === "#18202d" &&
      entry.width === 1 &&
      entry.path.length === 1 &&
      entry.path[0][0] === "arc",
  );

test("live bone overlay draws tapered outlined bone shapes and small round joints", async () => {
  const document = baseDocument([
    { id: "root", parent: null, length: null },
    { id: "arm", parent: "root", length: 10 },
    { id: "rot", parent: "root", length: 5 },
    { id: "degenerate", parent: "root", length: 8 },
    { id: "zero", parent: "root", length: 0 },
  ]);
  const sampleNodes = [
    { id: "root", parent: null, world: world(0, 0) },
    { id: "arm", parent: "root", world: world(10, 20) },
    { id: "rot", parent: "root", world: world(30, 40, 0, 2) },
    { id: "degenerate", parent: "root", world: world(-10, 0, 0, 0) },
    { id: "zero", parent: "root", world: world(0, -10) },
  ];

  const { mode, ops } = await openFixture(document, sampleNodes);
  try {
    assert.equal(
      ops.some(
        (entry) =>
          entry.op === "stroke" && entry.style === "rgba(10, 16, 24, 0.75)",
      ),
      false,
      "the old dark bone outline is gone",
    );
    assert.equal(
      ops.some((entry) => entry.op === "fill" && entry.style === "#10141b"),
      false,
      "the old dark joint fill is gone",
    );
    assert.equal(
      ops.some(
        (entry) =>
          entry.op === "stroke" &&
          entry.style === "#def4ff" &&
          entry.width === 1.5,
      ),
      false,
      "the old crosshair arms are gone",
    );

    // Projection: origin (320,240), y flipped. arm (10,20) -> (330,220) with
    // tip (20,20) -> (340,220); rot (30,40) -> (350,200) with the (0,2) column
    // normalized to screen-up and length 5 -> (350,195). Degenerate and
    // explicit zero lengths produce no authored shaft.
    const fills = polygonFills(ops);
    assert.equal(fills.length, 2);
    assert.deepEqual(fills[0].path, [
      ["moveTo", 330, 220],
      ["lineTo", 332.5, 221.25],
      ["lineTo", 340, 220],
      ["lineTo", 332.5, 218.75],
      ["closePath"],
    ]);
    assert.deepEqual(fills[1].path, [
      ["moveTo", 350, 200],
      ["lineTo", 351.25, 197.5],
      ["lineTo", 350, 195],
      ["lineTo", 348.75, 197.5],
      ["closePath"],
    ]);

    const boneStrokes = ops.filter(
      (entry) =>
        entry.op === "stroke" &&
        entry.path.length === 5 &&
        (entry.style === "#18202d" || entry.style === "#b0cfe6"),
    );
    assert.equal(boneStrokes.length, 4);
    assert.deepEqual(
      boneStrokes.map((entry) => [entry.style, entry.width, entry.alpha]),
      [
        ["#18202d", 1.5, 1],
        ["#b0cfe6", 0.75, 1],
        ["#18202d", 1.5, 1],
        ["#b0cfe6", 0.75, 1],
      ],
    );

    // Every finite node keeps a small round joint at its origin.
    const joints = jointFills(ops);
    assert.equal(joints.length, 5);
    assert.deepEqual(
      joints.map((entry) => [entry.path[0][1], entry.path[0][2], entry.path[0][3]]),
      [
        [320, 240, 2.5],
        [330, 220, 2.5],
        [350, 200, 2.5],
        [310, 240, 2.5],
        [320, 250, 2.5],
      ],
    );
    assert.equal(jointStrokes(ops).length, 5);

    const firstJointIndex = ops.findIndex(
      (entry) =>
        entry.op === "fill" &&
        entry.path.length === 1 &&
        entry.path[0][0] === "arc",
    );
    assert.notEqual(firstJointIndex, -1);
    const boneOps = ops
      .slice(0, firstJointIndex)
      .filter((entry) => entry.op !== "save" && entry.op !== "restore");
    assert.deepEqual(
      boneOps.map((entry) => entry.op),
      ["fill", "stroke", "stroke", "fill", "stroke", "stroke"],
    );
  } finally {
    mode.dispose();
  }
});

test("missing bone lengths infer parent-child shafts and skip helpers, targets, shadows and duplicates", async () => {
  const document = baseDocument(
    [
      { id: "root", name: "Root", parent: null, length: null },
      { id: "body", name: "Body", parent: "root", length: null },
      { id: "head", name: "Head", parent: "body", length: null },
      { id: "arm", name: "Arm", parent: "body", length: null },
      { id: "head_copy", name: "Head copy", parent: "body", length: null },
      { id: "zero", name: "Zero", parent: "body", length: 0 },
      { id: "helper", name: "Helper", parent: "root", length: null },
      { id: "target", name: "Target", parent: "root", length: null },
      { id: "shadow", name: "Shadow", parent: "root", length: null },
    ],
    {
      slots: [
        { id: "slot.body", bone: "body" },
        { id: "slot.head", bone: "head" },
        { id: "slot.arm", bone: "arm" },
        { id: "slot.head_copy", bone: "head_copy" },
        { id: "slot.target", bone: "target" },
        { id: "slot.shadow", bone: "shadow" },
      ],
      constraints: [
        {
          id: "ik",
          enabled: true,
          kind: {
            kind: "two_bone_ik",
            root: "arm",
            mid: "arm",
            tip: "arm",
            target: "target",
          },
        },
      ],
    },
  );
  const sampleNodes = [
    { id: "root", parent: null, world: world(0, 0) },
    { id: "body", parent: "root", world: world(0, 10) },
    { id: "head", parent: "body", world: world(0, 50) },
    { id: "arm", parent: "body", world: world(20, 10) },
    { id: "head_copy", parent: "body", world: world(0, 50) },
    { id: "zero", parent: "body", world: world(0, 10) },
    { id: "helper", parent: "root", world: world(50, 50) },
    { id: "target", parent: "root", world: world(30, 30) },
    { id: "shadow", parent: "root", world: world(-10, 0) },
  ];

  const { mode, ops } = await openFixture(document, sampleNodes);
  try {
    // Only root->body, body->head and body->arm survive: helper, target,
    // shadow and explicit zero are skipped, and head_copy duplicates the
    // body->head segment at the same evaluated position.
    const fills = polygonFills(ops);
    assert.equal(fills.length, 3);
    assert.deepEqual(
      fills.map((entry) => [
        [entry.path[0][1], entry.path[0][2]],
        [entry.path[2][1], entry.path[2][2]],
      ]),
      [
        [[320, 240], [320, 230]],
        [[320, 230], [320, 190]],
        [[320, 230], [340, 230]],
      ],
    );

    const joints = jointFills(ops);
    assert.equal(joints.length, 4);
    assert.deepEqual(
      joints.map((entry) => [entry.path[0][1], entry.path[0][2]]),
      [
        [320, 240],
        [320, 230],
        [320, 190],
        [340, 230],
      ],
    );
    assert.equal(jointStrokes(ops).length, 4);
  } finally {
    mode.dispose();
  }
});
