// node --experimental-strip-types --test tests/renderer-overlay-canvas.mjs
//
// The Canvas2D painter turns one renderer-independent overlay description into
// drawing commands. A recording context checks the commands, the resolved
// styles, the device-pixel transform and the label box maths without a browser;
// the browser fixture additionally verifies the real pixels.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_OVERLAY_LABEL_STYLE,
  fitOverlayCanvas,
  paintOverlay,
} from "../src/renderer/overlays/canvas.ts";
import {
  DEFAULT_SKELETAL_STYLE,
  pathOverlay,
  skeletalOverlay,
} from "../src/renderer/overlays/index.ts";
import {
  closedPath,
  motion,
  path,
  handles,
  pane,
  view,
} from "./fixtures/webgpu-overlays.mjs";

function fontSizeOf(font) {
  const match = /(\d+(?:\.\d+)?)px/.exec(font ?? "");
  return match ? Number(match[1]) : 11;
}

/** Minimal recording 2D context: enough surface for the painter's commands. */
function recordingContext() {
  const ops = [];
  const state = { globalAlpha: 1, fillStyle: "", strokeStyle: "" };
  const stack = [];
  return {
    ops,
    state,
    font: DEFAULT_OVERLAY_LABEL_STYLE.font,
    textAlign: "start",
    textBaseline: "alphabetic",
    lineWidth: 1,
    lineCap: "round",
    lineJoin: "round",
    get globalAlpha() {
      return state.globalAlpha;
    },
    set globalAlpha(value) {
      state.globalAlpha = value;
      ops.push({ op: "alpha", value });
    },
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(value) {
      state.fillStyle = value;
      ops.push({ op: "fillStyle", value });
    },
    get strokeStyle() {
      return state.strokeStyle;
    },
    set strokeStyle(value) {
      state.strokeStyle = value;
      ops.push({ op: "strokeStyle", value });
    },
    save() {
      stack.push({ ...state, font: this.font, dash: this.dash });
      ops.push({ op: "save" });
    },
    restore() {
      const saved = stack.pop();
      if (saved) {
        Object.assign(state, { fillStyle: saved.fillStyle, strokeStyle: saved.strokeStyle });
        state.globalAlpha = saved.globalAlpha;
        this.font = saved.font;
        this.dash = saved.dash;
      }
      ops.push({ op: "restore" });
    },
    setTransform(a, b, c, d, e, f) {
      ops.push({ op: "setTransform", args: [a, b, c, d, e, f] });
    },
    beginPath() {
      ops.push({ op: "beginPath" });
    },
    moveTo(x, y) {
      ops.push({ op: "moveTo", args: [x, y] });
    },
    lineTo(x, y) {
      ops.push({ op: "lineTo", args: [x, y] });
    },
    closePath() {
      ops.push({ op: "closePath" });
    },
    arc(x, y, r) {
      ops.push({ op: "arc", args: [x, y, r] });
    },
    rect(x, y, width, height) {
      ops.push({ op: "rect", args: [x, y, width, height] });
    },
    roundRect(x, y, width, height, radius) {
      ops.push({ op: "roundRect", args: [x, y, width, height, radius] });
    },
    fill() {
      ops.push({ op: "fill", alpha: state.globalAlpha, style: state.fillStyle });
    },
    stroke() {
      ops.push({ op: "stroke", alpha: state.globalAlpha, style: state.strokeStyle });
    },
    fillText(text, x, y) {
      ops.push({ op: "fillText", args: [text, x, y], style: state.fillStyle, font: this.font });
    },
    clearRect(x, y, width, height) {
      ops.push({ op: "clearRect", args: [x, y, width, height] });
    },
    setLineDash(dash) {
      this.dash = dash;
      ops.push({ op: "setLineDash", dash });
    },
    measureText(text) {
      const size = fontSizeOf(this.font);
      const width = text.length * size * 0.56;
      return {
        width,
        actualBoundingBoxAscent: size * 0.72,
        actualBoundingBoxDescent: size * 0.22,
        fontBoundingBoxAscent: size * 0.8,
        fontBoundingBoxDescent: size * 0.2,
      };
    },
  };
}

const requested = (ctx, name) => ctx.ops.filter((entry) => entry.op === name);

test("every primitive kind traces its geometry and resolved style", () => {
  const ctx = recordingContext();
  const draw = [
    {
      kind: "line",
      x1: 1,
      y1: 2,
      x2: 3,
      y2: 4,
      stroke: { color: 0x112233, alpha: 0.5, width: 2, cap: "butt", join: "miter" },
    },
    {
      kind: "polyline",
      points: [
        { x: 0, y: 0 },
        { x: 5, y: 0 },
        { x: 5, y: 5 },
      ],
      closed: true,
      stroke: { color: 0x445566, alpha: 0.75, width: 1, cap: "round", join: "round" },
    },
    {
      kind: "polygon",
      points: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
        { x: 2, y: 0 },
      ],
      fill: { color: 0x778899, alpha: 0.9 },
      stroke: { color: 0xaabbcc, alpha: 0.4, width: 1.5, cap: "square", join: "bevel" },
    },
    {
      kind: "circle",
      x: 10,
      y: 11,
      r: 4,
      fill: { color: 0x010203, alpha: 1 },
      stroke: { color: 0x040506, alpha: 0.6, width: 1, cap: "round", join: "round" },
    },
    {
      kind: "rect",
      x: 20,
      y: 21,
      width: 8,
      height: 6,
      rx: 2,
      fill: { color: 0x070809, alpha: 0.85 },
      stroke: { color: 0x0a0b0c, alpha: 1, width: 1, cap: "butt", join: "miter" },
    },
  ];
  const result = paintOverlay(ctx, { primitives: draw });
  assert.equal(result.primitives, draw.length);
  assert.deepEqual(requested(ctx, "moveTo").map((entry) => entry.args), [
    [1, 2],
    [0, 0],
    [0, 0],
  ]);
  assert.deepEqual(requested(ctx, "lineTo").map((entry) => entry.args), [
    [3, 4],
    [5, 0],
    [5, 5],
    [1, 1],
    [2, 0],
  ]);
  // Lines stay open; the polyline closes because it is marked closed.
  assert.equal(requested(ctx, "closePath").length, 2);
  assert.deepEqual(requested(ctx, "arc").map((entry) => entry.args), [[10, 11, 4]]);
  assert.deepEqual(requested(ctx, "roundRect").map((entry) => entry.args), [
    [20, 21, 8, 6, 2],
    // The label backdrop is absent, so only the rect primitive rounds.
  ]);
  assert.deepEqual(
    requested(ctx, "stroke").map((entry) => [entry.style, entry.alpha]),
    [
      ["#112233", 0.5],
      ["#445566", 0.75],
      ["#aabbcc", 0.4],
      ["#040506", 0.6],
      ["#0a0b0c", 1],
    ],
  );
  assert.deepEqual(
    requested(ctx, "fill").map((entry) => [entry.style, entry.alpha]),
    [
      ["#778899", 0.9],
      ["#010203", 1],
      ["#070809", 0.85],
    ],
  );
  assert.deepEqual(ctx.ops.filter((entry) => entry.op === "setLineDash").map((e) => e.dash), [
    [],
    [],
    [],
    [],
    [],
  ]);
});

test("one dashed primitive does not leak its pattern into the next", () => {
  const ctx = recordingContext();
  paintOverlay(ctx, {
    primitives: [
      {
        kind: "line",
        x1: 0,
        y1: 0,
        x2: 10,
        y2: 0,
        stroke: { color: 0xffffff, alpha: 1, width: 1, cap: "butt", join: "round", dash: [4, 2] },
      },
      {
        kind: "line",
        x1: 0,
        y1: 4,
        x2: 10,
        y2: 4,
        stroke: { color: 0xffffff, alpha: 1, width: 1, cap: "butt", join: "round" },
      },
    ],
  });
  assert.deepEqual(ctx.ops.filter((entry) => entry.op === "setLineDash").map((e) => e.dash), [
    [4, 2],
    [],
  ]);
});

test("the painter applies and restores one device-pixel transform", () => {
  const ctx = recordingContext();
  paintOverlay(ctx, { primitives: [] }, { ratio: 2 });
  assert.deepEqual(requested(ctx, "setTransform")[0].args, [2, 0, 0, 2, 0, 0]);
  assert.equal(requested(ctx, "save").length, 1);
  assert.equal(requested(ctx, "restore").length, 1);
  // An absent or invalid ratio falls back to CSS pixels.
  for (const ratio of [undefined, 0, -1, Number.NaN]) {
    const fallback = recordingContext();
    paintOverlay(fallback, { primitives: [] }, { ratio });
    assert.deepEqual(requested(fallback, "setTransform")[0].args, [1, 0, 0, 1, 0, 0]);
  }
});

test("label boxes come from the measured font, centred on the anchor", () => {
  const ctx = recordingContext();
  const labels = [
    { id: "start", text: "Target", x: 100, y: 50, align: "start" },
    { id: "middle", text: "Lock", x: 100, y: 80, align: "middle" },
    { id: "end", text: "+ Pole", x: 100, y: 110, align: "end" },
  ];
  const result = paintOverlay(ctx, { primitives: [], labels });
  assert.equal(result.labels.length, 3);
  for (const painted of result.labels) {
    const text = ctx.measureText(painted.text);
    assert.ok(Math.abs(painted.width - text.width) < 1e-9);
    assert.ok(Math.abs(painted.ascent - text.actualBoundingBoxAscent) < 1e-9);
    assert.ok(
      Math.abs(
        painted.box.y + painted.box.height / 2 - painted.y,
      ) < 1e-9,
      "the unrounded box is centred on the label anchor",
    );
    assert.ok(
      Math.abs(painted.box.height - (text.actualBoundingBoxAscent + text.actualBoundingBoxDescent +
        DEFAULT_OVERLAY_LABEL_STYLE.paddingY * 2)) < 1e-9,
    );
    assert.equal(painted.box.width, text.width + DEFAULT_OVERLAY_LABEL_STYLE.paddingX * 2);
  }
  const [start, middle, end] = result.labels;
  assert.ok(Math.abs(start.box.x - (100 - DEFAULT_OVERLAY_LABEL_STYLE.paddingX)) < 1e-9);
  assert.ok(
    Math.abs(middle.box.x - (100 - middle.width / 2 - DEFAULT_OVERLAY_LABEL_STYLE.paddingX)) < 1e-9,
  );
  assert.ok(
    Math.abs(end.box.x - (100 - end.width - DEFAULT_OVERLAY_LABEL_STYLE.paddingX)) < 1e-9,
  );
  // Each label draws one backdrop and one text run, both with the measured box.
  const backdrop = requested(ctx, "roundRect");
  assert.equal(backdrop.length, 3);
  assert.equal(requested(ctx, "fillText").length, 3);
  requested(ctx, "fillText").forEach((entry, index) => {
    const painted = result.labels[index];
    assert.ok(Math.abs(entry.args[2] - (painted.box.y + DEFAULT_OVERLAY_LABEL_STYLE.paddingY +
      painted.ascent)) < 1e-9, "baseline sits at padding plus the measured ascent");
  });
  assert.deepEqual(
    requested(ctx, "fillText").map((entry) => entry.style),
    [DEFAULT_OVERLAY_LABEL_STYLE.color, DEFAULT_OVERLAY_LABEL_STYLE.color, DEFAULT_OVERLAY_LABEL_STYLE.color]
      .map((color) => `#${color.toString(16).padStart(6, "0")}`),
  );
});

test("an injected measurement wins over the context font", () => {
  const ctx = recordingContext();
  const result = paintOverlay(
    ctx,
    { primitives: [], labels: [{ id: "a", text: "IK target", x: 0, y: 0, align: "middle" }] },
    {
      measureText: () => ({
        width: 40,
        actualBoundingBoxAscent: 6,
        actualBoundingBoxDescent: 2,
        fontBoundingBoxAscent: 7,
        fontBoundingBoxDescent: 3,
      }),
    },
  );
  assert.equal(result.labels[0].width, 40);
  assert.equal(result.labels[0].ascent, 6);
  assert.equal(result.labels[0].descent, 2);
  assert.equal(
    result.labels[0].box.height,
    8 + DEFAULT_OVERLAY_LABEL_STYLE.paddingY * 2,
  );
});

test("a real skeletal description paints its primitives and handle labels", () => {
  const ctx = recordingContext();
  const draw = skeletalOverlay({ view, handles, extent: pane });
  const result = paintOverlay(ctx, draw);
  assert.equal(result.primitives, draw.primitives.length);
  assert.equal(result.labels.length, draw.labels.length);
  assert.ok(result.labels.length > 0);
  assert.deepEqual(
    result.labels.map((label) => label.id),
    draw.labels.map((label) => label.id),
  );
  // Labels follow the same camera as the handles, so a pan moves box and text.
  const panned = paintOverlay(recordingContext(), skeletalOverlay({
    view: { ...view, x: view.x + 40, y: view.y - 25 },
    handles,
  }));
  panned.labels.forEach((label, index) => {
    assert.ok(Math.abs(label.box.x - result.labels[index].box.x - 40) < 1e-9);
    assert.ok(Math.abs(label.box.y - result.labels[index].box.y + 25) < 1e-9);
  });
});

test("path and motion descriptions paint without labels", () => {
  const ctx = recordingContext();
  const draw = pathOverlay({ view, path, motion });
  const result = paintOverlay(ctx, draw);
  assert.equal(draw.labels.length, 0);
  assert.equal(result.primitives, draw.primitives.length);
  assert.ok(result.primitives > 10);
  assert.equal(requested(ctx, "fillText").length, 0);
  const closed = pathOverlay({ view, path: closedPath });
  paintOverlay(recordingContext(), closed);
  assert.ok(closed.primitives.some((primitive) => primitive.kind === "polyline" && primitive.closed));
});

test("the paint result and label boxes are plain serializable data", () => {
  const draw = skeletalOverlay({ view, handles });
  const result = paintOverlay(recordingContext(), draw);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test("fitOverlayCanvas rounds a device-pixel backing store and keeps CSS size", () => {
  const canvas = {
    width: 0,
    height: 0,
    style: {},
    cleared: [],
    context: recordingContext(),
    getContext() {
      return this.context;
    },
  };
  for (const [cssWidth, cssHeight, ratio, expected] of [
    [320, 180, 1, [320, 180]],
    [320, 180, 2, [640, 360]],
    [320.4, 180.6, 1.5, [480, 272]],
    [320, 180, 0, [320, 180]],
  ]) {
    const surface = fitOverlayCanvas(canvas, cssWidth, cssHeight, ratio);
    assert.deepEqual([surface.deviceWidth, surface.deviceHeight], expected);
    assert.deepEqual([canvas.width, canvas.height], expected);
    assert.equal(surface.ratio, ratio > 0 ? ratio : 1);
    assert.equal(canvas.style.width, `${surface.cssWidth}px`);
    assert.equal(canvas.style.height, `${surface.cssHeight}px`);
    assert.deepEqual(requested(canvas.context, "setTransform")[0].args, [1, 0, 0, 1, 0, 0]);
  }
  assert.equal(DEFAULT_SKELETAL_STYLE.boneWidth > 0, true);

test("a mesh-style description with extra fields still paints", () => {
  // The mesh builder returns `{ primitives, markers, selection, brush }`; only
  // the shared primitive list is the painter's input, so mesh overlays draw
  // without the painter depending on that module.
  const ctx = recordingContext();
  const draw = {
    primitives: [
      {
        kind: "polyline",
        points: [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
        ],
        closed: false,
        stroke: { color: 0x10141b, alpha: 0.75, width: 1, cap: "round", join: "round" },
      },
      { kind: "circle", x: 10, y: 0, r: 5, fill: { color: 0x2563eb, alpha: 1 } },
      { kind: "rect", x: 4, y: -4, width: 12, height: 8, rx: 0, stroke: { color: 0xffffff, alpha: 1, width: 2, cap: "butt", join: "round" } },
    ],
    markers: [{ index: 1, point: { x: 10, y: 0 }, locked: true, selected: false }],
    selection: { index: 1, point: { x: 10, y: 0 } },
    brush: { x: 6, y: 2, radius: 9 },
  };
  const result = paintOverlay(ctx, draw, { ratio: 2 });
  assert.equal(result.primitives, 3);
  assert.equal(result.labels.length, 0);
  assert.deepEqual(requested(ctx, "strokeStyle").map((entry) => entry.value), [
    "#10141b",
    "#ffffff",
  ]);
  assert.deepEqual(requested(ctx, "setTransform")[0].args, [2, 0, 0, 2, 0, 0]);
});
});
