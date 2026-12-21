// Focused regression for the Review Player's skeletal overlay drawing.
//
// The live player must draw the same bones, arrowheads, joints and crosshairs
// as the editor overlay (animator/editor/src/renderer/overlays/skeletal.ts):
// screen-constant CSS sizes projected through the player's existing device
// mapping, light #def4ff joints with an ink stroke and four-arm crosshair, and
// #def4ff bone shafts with a filled arrowhead and no dark outline. The test
// drives the real wasm-mode.js in a VM with a deterministic adapter/renderer
// and captures the overlay Canvas2D calls; no build, browser or WASM binary is
// required.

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

test("live bone overlay matches editor shaft, arrowhead, joint and crosshair drawing", async () => {
  const playerSource = await readFile(
    join(ROOT, "animator/review/assets/player/wasm-mode.js"),
    "utf8",
  );

  // World transforms are deliberately folded into world.m11/m21 (the second
  // bone has a non-unit axis length 2) so the test proves the direction is
  // normalized before multiplying the authored bone length.
  const world = (tx, ty, m11 = 1, m21 = 0) => ({
    m11,
    m12: 0,
    m21,
    m22: 1,
    tx,
    ty,
  });
  const document = {
    units: { pixels_per_unit: 1 },
    default_skin: "default",
    skeleton: {
      nodes: [
        { id: "root", parent: null, length: null },
        { id: "arm", parent: "root", length: 10 },
        { id: "rot", parent: "root", length: 5 },
        { id: "degenerate", parent: "root", length: 8 },
        { id: "zero", parent: "root", length: 0 },
      ],
    },
    constraints: [],
    skins: [{ id: "default", slots: [] }],
  };
  const sampleNodes = [
    { id: "root", parent: null, world: world(0, 0) },
    { id: "arm", parent: "root", world: world(10, 20) },
    { id: "rot", parent: "root", world: world(30, 40, 0, 2) },
    { id: "degenerate", parent: "root", world: world(-10, 0, 0, 0) },
    { id: "zero", parent: "root", world: world(0, -10) },
  ];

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
  try {
    mode.setOverlayFlags({ bones: true, meshes: false, ik: false });
    overlayContext.ops = [];
    mode.draw(0);
    const ops = overlayContext.ops;

    // Projection: 640x480 canvas, origin at (320,240), height 480, y flipped.
    // root (0,0) -> (320,240); arm (10,20) -> (330,220), tip (20,20) -> (340,220);
    // rot (30,40) -> (350,200), tip (30,45) -> (350,195);
    // degenerate (-10,0) -> (310,240); zero (0,-10) -> (320,250).
    const strokes = ops.filter((entry) => entry.op === "stroke");
    const fills = ops.filter((entry) => entry.op === "fill");

    assert.equal(
      strokes.some((entry) => entry.style === "rgba(10, 16, 24, 0.75)"),
      false,
      "the old dark bone outline is gone",
    );
    assert.equal(
      fills.some((entry) => entry.style === "#10141b"),
      false,
      "the old dark joint fill is gone",
    );

    // Two positive-length, non-degenerate bones: one horizontal and one that
    // normalizes a (0,2) column to screen-up before applying length 5.
    const shafts = strokes.filter(
      (entry) =>
        entry.style === "#def4ff" &&
        entry.width === 2 &&
        entry.path.length === 2 &&
        entry.path[0][0] === "moveTo" &&
        entry.path[1][0] === "lineTo",
    );
    assert.equal(shafts.length, 2);
    assert.deepEqual(shafts[0].path, [
      ["moveTo", 330, 220],
      ["lineTo", 340, 220],
    ]);
    assert.equal(shafts[0].cap, "round");
    assert.equal(shafts[0].join, "round");
    assert.deepEqual(shafts[1].path, [
      ["moveTo", 350, 200],
      ["lineTo", 350, 195],
    ]);

    // Filled arrowheads: back 9 CSS px, half 4.5 CSS px, alpha 0.9.
    const arrowheads = fills.filter(
      (entry) => entry.style === "#def4ff" && entry.path.length === 4,
    );
    assert.equal(arrowheads.length, 2);
    assert.equal(arrowheads[0].alpha, 0.9);
    assert.deepEqual(arrowheads[0].path, [
      ["moveTo", 340, 220],
      ["lineTo", 331, 215.5],
      ["lineTo", 331, 224.5],
      ["closePath"],
    ]);
    assert.deepEqual(arrowheads[1].path, [
      ["moveTo", 350, 195],
      ["lineTo", 345.5, 204],
      ["lineTo", 354.5, 204],
      ["closePath"],
    ]);

    // Every node contributes a joint: 5 arcs, filled #def4ff and stroked ink.
    const jointFills = fills.filter(
      (entry) =>
        entry.style === "#def4ff" &&
        entry.path.length === 1 &&
        entry.path[0][0] === "arc",
    );
    const jointStrokes = strokes.filter(
      (entry) =>
        entry.style === "#18202d" &&
        entry.width === 1 &&
        entry.path.length === 1 &&
        entry.path[0][0] === "arc",
    );
    assert.equal(jointFills.length, 5);
    assert.equal(jointStrokes.length, 5);
    assert.deepEqual(
      jointFills.map((entry) => [entry.path[0][1], entry.path[0][2], entry.path[0][3]]),
      [
        [320, 240, 3.5],
        [330, 220, 3.5],
        [350, 200, 3.5],
        [310, 240, 3.5],
        [320, 250, 3.5],
      ],
    );
    assert.equal(jointFills[0].alpha, 1);

    // Four screen-space crosshair arms per joint: gap 11, arm 5, width 1.5,
    // butt caps, #def4ff.
    const arms = strokes.filter(
      (entry) => entry.style === "#def4ff" && entry.width === 1.5,
    );
    assert.equal(arms.length, 20);
    for (const arm of arms) {
      assert.equal(arm.cap, "butt");
      assert.equal(arm.dash.length, 0);
    }
    assert.deepEqual(
      arms.slice(0, 4).map((entry) => entry.path),
      [
        [
          ["moveTo", 304, 240],
          ["lineTo", 309, 240],
        ],
        [
          ["moveTo", 331, 240],
          ["lineTo", 336, 240],
        ],
        [
          ["moveTo", 320, 224],
          ["lineTo", 320, 229],
        ],
        [
          ["moveTo", 320, 251],
          ["lineTo", 320, 256],
        ],
      ],
    );

    // Draw order mirrors the editor: each bone shaft immediately followed by
    // its arrowhead, then every joint circle/crosshair.
    const firstJointIndex = ops.findIndex(
      (entry) =>
        entry.op === "fill" &&
        entry.path.length === 1 &&
        entry.path[0][0] === "arc",
    );
    const boneOps = ops.slice(0, firstJointIndex).filter((entry) => entry.op !== "save" && entry.op !== "restore");
    assert.deepEqual(
      boneOps.map((entry) => entry.op),
      ["stroke", "fill", "stroke", "fill"],
    );
  } finally {
    mode.dispose();
  }
});
