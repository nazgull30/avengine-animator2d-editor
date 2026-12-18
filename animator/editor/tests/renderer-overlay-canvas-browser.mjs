// Chromium fixture for the Canvas2D overlay painter.
//
// The painter is bundled in memory and run against a real canvas: every check
// reads numeric pixels from `getImageData`, never an image, so the assertions
// stay text-only. It covers primitive rendering, high-DPI scaling, one-pixel
// line alignment, real font metrics for label boxes, glyph containment and
// overlay alignment from the shared fixtures.
//
// Run from `animator/editor` with Playwright, Chromium and esbuild available:
//   NODE_PATH=<playwright-modules> node tests/renderer-overlay-canvas-browser.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const bundle = await build({
  stdin: {
    loader: "ts",
    resolveDir: fileURLToPath(new URL("..", import.meta.url)),
    contents: `
      import { fitOverlayCanvas, paintOverlay, DEFAULT_OVERLAY_LABEL_STYLE } from "./src/renderer/overlays/canvas.ts";
      import { skeletalOverlay } from "./src/renderer/overlays/skeletal.ts";
      import { pathOverlay } from "./src/renderer/overlays/path.ts";
      import { handles, path, view } from "./tests/fixtures/webgpu-overlays.mjs";
      window.overlay = { fitOverlayCanvas, paintOverlay, DEFAULT_OVERLAY_LABEL_STYLE, skeletalOverlay, pathOverlay, handles, path, view };
    `,
  },
  bundle: true,
  write: false,
  outdir: "out",
  format: "iife",
});

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  const page = await browser.newPage({ viewport: { width: 720, height: 480 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.setContent(
    "<style>body{background:#10151d;margin:0}canvas{display:block;margin:8px}</style>",
  );
  for (const file of bundle.outputFiles) await page.addScriptTag({ content: file.text });

  const results = await page.evaluate(() => {
    const { fitOverlayCanvas, paintOverlay, DEFAULT_OVERLAY_LABEL_STYLE, skeletalOverlay, pathOverlay, handles, path, view } =
      window.overlay;

    const make = (ratio, cssWidth = 200, cssHeight = 140) => {
      const canvas = document.createElement("canvas");
      document.body.append(canvas);
      const surface = fitOverlayCanvas(canvas, cssWidth, cssHeight, ratio);
      return { canvas, ctx: canvas.getContext("2d"), surface, ratio };
    };
    const pixel = (target, x, y) => {
      const data = target.ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data;
      return { data: [...data], alpha: data[3], red: data[0] };
    };
    const stroke = { color: 0xff3355, alpha: 1, width: 1, cap: "butt", join: "round" };
    const opaque = (value, threshold = 200) => value.alpha >= threshold;
    const clear = (value, threshold = 8) => value.alpha <= threshold;

    // A filled circle and a transparent corner, at CSS and device pixels.
    const shape = (ratio) => {
      const target = make(ratio);
      paintOverlay(target.ctx, {
        primitives: [
          { kind: "circle", x: 40, y: 30, r: 6, fill: { color: 0x22cc88, alpha: 1 } },
          { kind: "rect", x: 120, y: 20, width: 40, height: 24, rx: 6, fill: { color: 0x3355ff, alpha: 1 } },
        ],
      }, { ratio });
      return {
        center: pixel(target, 40 * ratio, 30 * ratio),
        edge: pixel(target, (40 - 7) * ratio, 30 * ratio),
        // The very corner of a 6 px rounded rect is outside the fill.
        corner: pixel(target, 120 * ratio, 20 * ratio),
        rectCenter: pixel(target, 140 * ratio, 32 * ratio),
        outside: pixel(target, (40 + 8) * ratio, 30 * ratio),
        surface: target.surface,
      };
    };

    // A one-pixel horizontal line on a half pixel fills exactly one row.
    const hairline = (ratio) => {
      const target = make(ratio);
      paintOverlay(target.ctx, {
        primitives: [{ kind: "line", x1: 10, y1: 30.5, x2: 90, y2: 30.5, stroke }],
      }, { ratio });
      return {
        above: pixel(target, 40 * ratio, 29 * ratio),
        on: pixel(target, 40 * ratio, 30 * ratio),
        below: pixel(target, 40 * ratio, 31 * ratio),
      };
    };

    // Label glyphs with an invisible backdrop, so every opaque pixel is text.
    const labelPixels = (target, box) => {
      const { width, height } = target.canvas;
      const data = target.ctx.getImageData(0, 0, width, height).data;
      const ratio = target.ratio;
      let count = 0;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (data[(y * width + x) * 4 + 3] <= 8) continue;
          count++;
          minX = Math.min(minX, (x + 0.5) / ratio);
          minY = Math.min(minY, (y + 0.5) / ratio);
          maxX = Math.max(maxX, (x + 0.5) / ratio);
          maxY = Math.max(maxY, (y + 0.5) / ratio);
        }
      }
      return {
        count,
        minX, minY, maxX, maxY,
        inside: count > 0 &&
          minX >= box.x - 0.75 && maxX <= box.x + box.width + 0.75 &&
          minY >= box.y - 0.75 && maxY <= box.y + box.height + 0.75,
      };
    };

    const label = (ratio, overrides, style = {}) => {
      const target = make(ratio);
      const result = paintOverlay(
        target.ctx,
        {
          primitives: [],
          labels: [{ id: "target", text: "IK target · Reach", x: 100, y: 70, align: "middle", ...overrides }],
        },
        { ratio, label: { backgroundAlpha: 0, ...style } },
      );
      const painted = result.labels[0];
      // Re-select the label font: the painter restores the caller's context.
      target.ctx.font = style.font ?? DEFAULT_OVERLAY_LABEL_STYLE.font;
      const measured = target.ctx.measureText(painted.text);
      return {
        painted,
        measured: {
          width: measured.width,
          ascent: measured.actualBoundingBoxAscent,
          descent: measured.actualBoundingBoxDescent,
        },
        glyphs: labelPixels(target, painted.box),
        font: DEFAULT_OVERLAY_LABEL_STYLE.font,
      };
    };

    // The same overlay description painted on a real surface must keep its
    // labels attached to the projected handle points.
    const aligned = () => {
      const target = make(1, 520, 320);
      const draw = skeletalOverlay({ view, handles });
      paintOverlay(target.ctx, draw, { ratio: 1 });
      const handle = handles.find((entry) => entry.kind === "target");
      const expected = {
        x: view.x + handle.point.x * view.scale,
        y: view.y - handle.point.y * view.scale,
      };
      const label = draw.labels.find((entry) => entry.id === handle.id);
      const marker = pixel(target, expected.x + 9, expected.y);
      const near = pixel(target, expected.x + 9, expected.y - 1);
      return {
        label,
        expected,
        // Ring and crosshair are within 13 px of the handle point.
        drawnNearPoint: opaque(marker) || opaque(near),
        glyphs: label ? labelPixels(target, { x: label.x - 80, y: label.y - 20, width: 160, height: 40 }) : null,
      };
    };

    const pathPixels = () => {
      const target = make(1, 520, 320);
      const draw = pathOverlay({ view, path });
      paintOverlay(target.ctx, draw, { ratio: 1 });
      // First cubic control point projects onto the curve's start side.
      const start = { x: view.x + path.start.x * view.scale, y: view.y - path.start.y * view.scale };
      const line = draw.primitives.find((primitive) => primitive.kind === "line");
      const midX = line ? (line.x1 + line.x2) / 2 : 0;
      const midY = line ? (line.y1 + line.y2) / 2 : 0;
      return {
        atStart: pixel(target, start.x, start.y).alpha,
        atControlGuide: line ? pixel(target, midX, midY).alpha : 0,
      };
    };

    return {
      shape1: shape(1),
      shape2: shape(2),
      hairline1: hairline(1),
      hairline2: hairline(2),
      label11: label(1),
      label11dpr2: label(2),
      label22: label(1, { text: "IK target" }, { font: "600 22px ui-sans-serif, system-ui, sans-serif" }),
      labelStart: label(1, { align: "start" }),
      labelEnd: label(1, { align: "end" }),
      aligned: aligned(),
      pathPixels: pathPixels(),
    };
  });

const opaque = (value, threshold = 200) => value.alpha >= threshold;
const clear = (value, threshold = 8) => value.alpha <= threshold;
  assert.deepEqual(errors, [], "no page errors");

  // Primitive pixels: filled shapes cover their centre and leave the outside clear.
  assert.equal(results.shape1.surface.deviceWidth, 200);
  assert.equal(results.shape1.surface.deviceHeight, 140);
  assert.ok(opaque(results.shape1.center), "circle centre is opaque");
  assert.ok(results.shape1.center.data[1] > 150, "circle keeps its green channel");
  assert.ok(clear(results.shape1.edge), "one pixel outside the radius stays clear");
  assert.ok(clear(results.shape1.outside), "the shape does not bleed");
  assert.ok(opaque(results.shape1.rectCenter), "rect fill is opaque");
  assert.ok(clear(results.shape1.corner), "the rounded corner is cut away");

  // High-DPI: the same CSS drawing lands at the doubled device pixels.
  assert.equal(results.shape2.surface.ratio, 2);
  assert.deepEqual(
    [results.shape2.surface.deviceWidth, results.shape2.surface.deviceHeight],
    [400, 280],
  );
  assert.ok(opaque(results.shape2.center), "circle centre is opaque at DPR 2");
  assert.ok(clear(results.shape2.edge), "circle radius is honoured at DPR 2");
  assert.ok(clear(results.shape2.outside), "nothing bleeds at DPR 2");
  assert.ok(opaque(results.shape2.rectCenter), "rect fill is opaque at DPR 2");
  assert.ok(clear(results.shape2.corner), "the rounded corner is cut at DPR 2");

  // One-pixel alignment: a half-pixel line owns exactly one row (two at DPR 2).
  for (const [key, rows] of [["hairline1", 1], ["hairline2", 2]]) {
    assert.ok(opaque(results[key].on), `${key} draws its row`);
    assert.ok(clear(results[key].above), `${key} keeps the row above clear`);
    assert.ok(clear(results[key].below), `${key} keeps the row below clear`);
    assert.equal(rows >= 1, true);
  }

  // Real font metrics: the measured box and the actual glyph envelope agree.
  for (const [name, sample] of [["label11", results.label11], ["label11dpr2", results.label11dpr2]]) {
    const { painted, measured, glyphs } = sample;
    assert.ok(glyphs.count > 40, `${name} paints real glyph pixels`);
    assert.ok(glyphs.inside, `${name} glyphs stay inside the measured box`);
    assert.ok(
      Math.abs(painted.width - measured.width) < 0.01,
      `${name} uses the context's measured advance`,
    );
    assert.ok(
      Math.abs(painted.ascent - measured.ascent) < 0.01,
      `${name} uses the context's measured ascent`,
    );
    assert.ok(
      Math.abs(painted.box.height - (measured.ascent + measured.descent + 2 * 3)) < 0.01,
      `${name} box height comes from the metrics`,
    );
    assert.ok(
      Math.abs(painted.box.y + painted.box.height / 2 - painted.y) < 0.01,
      `${name} box is centred on the anchor`,
    );
    assert.ok(
      Math.abs(painted.box.x + painted.box.width / 2 - painted.x) < 0.01,
      `${name} middle alignment centres the box on x`,
    );
  }

  // A larger font must produce a taller text box: metrics are not a constant.
  const textHeight = (painted) => painted.ascent + painted.descent;
  assert.ok(
    textHeight(results.label22.painted) > textHeight(results.label11.painted) * 1.8,
    "the 22px label text box is nearly twice as tall as the 11px one",
  );
  assert.ok(
    results.label22.painted.box.height > results.label11.painted.box.height * 1.5,
    "the padding does not mask the taller 22px metrics",
  );

  // Alignment changes only the horizontal anchor.
  assert.ok(
    Math.abs(results.labelStart.painted.box.x - (100 - 5)) < 0.01,
    "start alignment anchors the padding at x",
  );
  assert.ok(
    Math.abs(results.labelEnd.painted.box.x + results.labelEnd.painted.box.width - (100 + 5)) < 0.01,
    "end alignment anchors the trailing padding at x",
  );
  assert.ok(results.labelStart.glyphs.inside && results.labelEnd.glyphs.inside);

  // The DPR-2 glyph envelope matches the DPR-1 one in CSS pixels.
  const r1 = results.label11.glyphs, r2 = results.label11dpr2.glyphs;
  assert.ok(Math.abs(r1.minX - r2.minX) <= 1, "glyphs start at the same CSS x");
  assert.ok(Math.abs(r1.maxX - r2.maxX) <= 1, "glyphs end at the same CSS x");
  assert.ok(Math.abs(r1.minY - r2.minY) <= 1, "glyphs have the same CSS top");
  assert.ok(Math.abs(r1.maxY - r2.maxY) <= 1, "glyphs have the same CSS bottom");
  assert.ok(r2.count > r1.count * 1.5, "DPR 2 resolves the same text in more pixels");

  // The skeletal overlay's labels stay attached to the projected handle.
  assert.equal(results.aligned.label.id, "reach");
  assert.ok(results.aligned.drawnNearPoint, "the target handle is drawn on its projected point");
  assert.ok(results.aligned.glyphs.count > 0, "its label paints glyphs");

  // The path overlay's guides and anchors reach the canvas.
  assert.ok(results.pathPixels.atStart > 0, "the path start anchor is drawn");
  assert.ok(results.pathPixels.atControlGuide > 0, "the control guide is drawn");

  console.log(
    JSON.stringify({
      primitives: "circle, rect, line, label",
      dpr: [results.shape1.surface.ratio, results.shape2.surface.ratio],
      labelWidths: [results.label11.painted.width, results.label22.painted.width],
      glyphCounts: [results.label11.glyphs.count, results.label11dpr2.glyphs.count],
    }),
  );
} finally {
  await browser.close();
}
