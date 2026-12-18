// Chromium fixture for the mesh editing overlay painted by the shared Canvas2D
// painter.
//
// The mesh description is bundled in memory and painted onto a real canvas at
// device-pixel ratios 1 and 2 under five cameras. Every check reads numeric
// pixels from `getImageData`, so the assertions stay text-only: influence
// colours, per-bone weight locks, the selection ring, the brush ring, the
// corrective and deform accents, and vertex hit alignment between the drawn
// pixel and `meshVertexAt`.
//
// Run from `animator/editor` with Playwright, Chromium and esbuild available:
//   NODE_PATH=<playwright-modules> node tests/renderer-overlay-mesh-browser.mjs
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
      import { fitOverlayCanvas, paintOverlay } from "./src/renderer/overlays/canvas.ts";
      import {
        CORRECTIVE_INK,
        CORRECTIVE_RADIUS,
        DEFORM_INK,
        DEFORM_RADIUS,
        LOCK_SIZE,
        SELECTED_RADIUS,
        meshOverlay,
        meshVertexAt,
      } from "./src/renderer/overlays/mesh.ts";
      import { weightColors, influenceColor } from "./src/renderer/overlays/weightColors.ts";
      window.meshOverlayTest = {
        fitOverlayCanvas, paintOverlay, CORRECTIVE_INK, CORRECTIVE_RADIUS, DEFORM_INK,
        DEFORM_RADIUS, LOCK_SIZE, SELECTED_RADIUS, meshOverlay, meshVertexAt,
        weightColors, influenceColor,
      };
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
  await page.setContent("<style>body{background:#10151d;margin:0}canvas{display:block;margin:8px}</style>");
  for (const file of bundle.outputFiles) await page.addScriptTag({ content: file.text });

  const results = await page.evaluate(() => {
    const api = window.meshOverlayTest;
    const {
      fitOverlayCanvas, paintOverlay, CORRECTIVE_INK, CORRECTIVE_RADIUS, DEFORM_INK,
      DEFORM_RADIUS, LOCK_SIZE, SELECTED_RADIUS, meshOverlay, meshVertexAt, influenceColor,
    } = api;

    // A quad with an interior vertex, so the middle vertex has no triangle edge
    // through its lock square or its selection ring.
    const positions = [
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 2 },
      { x: 0, y: 2 },
      { x: 1, y: 1 },
    ];
    const triangles = [
      [0, 1, 4],
      [1, 2, 4],
      [2, 3, 4],
      [3, 0, 4],
    ];
    const weights = {
      bone_influences: [
        { bone: "root", weights: [0, 0.25, 0.5, 1, 0.75] },
        { bone: "tip", weights: [1, 1, 1, 1, 1] },
      ],
      bone_weight_locks: [
        { bone: "root", vertices: [4] },
        { bone: "tip", vertices: [0] },
      ],
    };
    const cameras = {
      base: { x: 210, y: 160, scale: 40 },
      pan: { x: 150, y: 210, scale: 40 },
      zoomedIn: { x: 210, y: 160, scale: 64 },
      zoomedOut: { x: 210, y: 160, scale: 20 },
      mirror: { x: 210, y: 160, scale: 40, mirror: true },
    };
    const corrective = [{ vertex: 1, offset: { x: 0.4, y: -0.2 } }];
    const deform = [2];
    const brush = { center: { x: 1.3, y: 1.6 }, radius: 10 };

    const project = (view, point) => ({
      x: view.x + (view.mirror ? -point.x : point.x) * view.scale,
      y: view.y - point.y * view.scale,
    });
    const rgbOf = (color) => [(color >> 16) & 255, (color >> 8) & 255, color & 255];

    const make = (ratio) => {
      const canvas = document.createElement("canvas");
      document.body.append(canvas);
      const surface = fitOverlayCanvas(canvas, 420, 320, ratio);
      return { canvas, ctx: canvas.getContext("2d"), surface, ratio };
    };
    const sample = (target, cssX, cssY) => {
      const data = target.ctx.getImageData(
        Math.round(cssX * target.ratio),
        Math.round(cssY * target.ratio),
        1,
        1,
      ).data;
      return [data[0], data[1], data[2], data[3]];
    };
    const near = (px, rgb, tolerance = 40) =>
      px[3] > 40 &&
      Math.abs(px[0] - rgb[0]) <= tolerance &&
      Math.abs(px[1] - rgb[1]) <= tolerance &&
      Math.abs(px[2] - rgb[2]) <= tolerance;
    // Three CSS-pixel samples around the point: strokes are hairline thin and
    // their exact device pixel depends on the ratio.
    const anyNear = (target, x, y, rgb, tolerance) => {
      for (const dx of [-0.5, 0, 0.5])
        for (const dy of [-0.5, 0, 0.5])
          if (near(sample(target, x + dx, y + dy), rgb, tolerance)) return true;
      return false;
    };
    const anyOpaque = (target, x, y) => {
      for (const dx of [-0.5, 0, 0.5])
        for (const dy of [-0.5, 0, 0.5])
          if (sample(target, x + dx, y + dy)[3] > 20) return true;
      return false;
    };
    // `avoid` skips the arc facing the corrective spoke, which is also magenta.
    const ring = (target, center, radius, rgb, steps = 24, avoid) => {
      let hits = 0;
      let minAlpha = 255;
      let maxAlpha = 0;
      let counted = 0;
      const avoidAngle = avoid ? Math.atan2(avoid.y - center.y, avoid.x - center.x) : undefined;
      for (let i = 0; i < steps; i++) {
        const angle = (i / steps) * Math.PI * 2;
        if (avoidAngle !== undefined) {
          const delta = Math.abs(((angle - avoidAngle + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
          if (delta < 0.8) continue;
        }
        counted++;
        const x = center.x + Math.cos(angle) * radius;
        const y = center.y + Math.sin(angle) * radius;
        if (anyNear(target, x, y, rgb)) hits++;
        const alpha = sample(target, x, y)[3];
        minAlpha = Math.min(minAlpha, alpha);
        maxAlpha = Math.max(maxAlpha, alpha);
      }
      return { hits, minAlpha, maxAlpha, steps: counted };
    };
    const compass = (center, offset) =>
      [0, 1, 2, 3, 4, 5, 6, 7].map((step) => {
        const angle = (step / 8) * Math.PI * 2;
        return {
          x: center.x + Math.cos(angle) * offset,
          y: center.y + Math.sin(angle) * offset,
        };
      });
    const anyWhiteOf = (target, points) =>
      points.some((point) => anyNear(target, point.x, point.y, [255, 255, 255], 60));

    const white = [255, 255, 255];

    // The weight editing scene: palette fills, locks, selection and brush.
    const painting = (view, ratio, bone) => {
      const target = make(ratio);
      const scene = meshOverlay({
        positions,
        triangles,
        view,
        weights,
        bone,
        selected: 2,
        brush,
      });
      paintOverlay(target.ctx, scene, { ratio });
      const markers = scene.markers.map((marker) => {
        const expected = rgbOf(influenceColor(
          weights.bone_influences.find((row) => row.bone === bone).weights[marker.index],
        ));
        return {
          index: marker.index,
          point: marker.point,
          expected,
          drawn: sample(target, marker.point.x, marker.point.y).slice(0, 3),
          painted: anyNear(target, marker.point.x, marker.point.y, expected),
          hit: meshVertexAt(positions, view, { x: marker.point.x + 0.5, y: marker.point.y - 0.5 }),
          hitAtCentre: meshVertexAt(positions, view, marker.point),
          // A pointer one pixel outside the drawn fill still picks the vertex.
          hitAtEdge: meshVertexAt(positions, view, { x: marker.point.x, y: marker.point.y + 4 }),
        };
      });
      const centre = project(view, positions[4]);
      const corner = project(view, positions[0]);
      const selectedPoint = project(view, positions[2]);
      const plainPoint = project(view, positions[3]);
      const brushCentre = project(view, brush.center);
      const lockOffset = LOCK_SIZE / 2;
      return {
        bone,
        ratio,
        camera: view,
        markers,
        locked: anyWhiteOf(target, compass(centre, lockOffset)),
        cornerLocked: anyWhiteOf(target, compass(corner, lockOffset)),
        selection: anyWhiteOf(target, [
          {
            x: selectedPoint.x + Math.cos(Math.PI / 4) * SELECTED_RADIUS,
            y: selectedPoint.y + Math.sin(Math.PI / 4) * SELECTED_RADIUS,
          },
        ]),
        selectionElsewhere: anyWhiteOf(target, [
          {
            x: plainPoint.x + Math.cos(Math.PI / 4) * SELECTED_RADIUS,
            y: plainPoint.y + Math.sin(Math.PI / 4) * SELECTED_RADIUS,
          },
        ]),
        brushRing: anyNear(target, brushCentre.x + brush.radius, brushCentre.y, white, 60),
        // The corrective and deform accents stay off a weight-only scene.
        noCorrectiveInk: !anyNear(target, brushCentre.x, brushCentre.y, rgbOf(CORRECTIVE_INK), 30),
        surface: target.surface,
      };
    };

    // The independent corrective and deform accents, painted without weights.
    const accents = (view, ratio) => {
      const target = make(ratio);
      const scene = meshOverlay({ positions, triangles, view, corrective, deform });
      paintOverlay(target.ctx, scene, { ratio });
      const base = scene.corrective[0].point;
      const ghost = scene.corrective[0].displaced;
      const magenta = rgbOf(CORRECTIVE_INK);
      const lime = rgbOf(DEFORM_INK);
      const diamond = scene.primitives.find((primitive) => primitive.kind === "polygon");
      let spoke = 0;
      for (let step = 1; step <= 8; step++) {
        if (anyNear(target, base.x + ((ghost.x - base.x) * step) / 9, base.y + ((ghost.y - base.y) * step) / 9, magenta)) {
          spoke++;
        }
      }
      return {
        ratio,
        camera: view,
        markers: scene.markers.length,
        ghostRing: ring(target, ghost, CORRECTIVE_RADIUS, magenta),
        outsideRing: ring(target, ghost, CORRECTIVE_RADIUS + 5, magenta, 24, base),
        spoke,
        baseHit: meshVertexAt(positions, view, base),
        ghostHit: meshVertexAt(positions, view, ghost),
        deform: {
          colour: anyNear(target, diamond.points[0].x, diamond.points[0].y, lime),
          second: anyNear(target, diamond.points[1].x, diamond.points[1].y, lime),
          radius: Math.abs(Math.hypot(diamond.points[0].x - diamond.points[2].x, diamond.points[0].y - diamond.points[2].y) - DEFORM_RADIUS * 2) < 0.5,
          elsewhere: anyNear(target, base.x, base.y, lime, 30),
        },
        deformHit: meshVertexAt(positions, view, scene.deform[0].point),
        surface: target.surface,
      };
    };

    const out = { painting: [], accents: [] };
    for (const [name, view] of Object.entries(cameras)) {
      for (const ratio of [1, 2]) {
        out.painting.push({
          name,
          root: painting(view, ratio, "root"),
          tip: painting(view, ratio, "tip"),
        });
        out.accents.push({ name, ...accents(view, ratio) });
      }
    }
    return out;
  });

  assert.deepEqual(errors, [], "no page errors");
  assert.equal(results.painting.length, 10, "five cameras at two ratios");

  for (const entry of results.painting) {
    for (const scene of [entry.root, entry.tip]) {
      const label = `${entry.name} DPR ${scene.ratio} bone ${scene.bone}`;
      assert.deepEqual(
        [scene.surface.deviceWidth, scene.surface.deviceHeight],
        scene.ratio === 1 ? [420, 320] : [840, 640],
        `${label} backing store`,
      );
      assert.equal(scene.markers.length, 5, `${label} paints every vertex`);
      for (const marker of scene.markers) {
        assert.ok(marker.painted, `${label} vertex ${marker.index} keeps its palette colour`);
        assert.equal(marker.hit, marker.index, `${label} vertex ${marker.index} hit alignment`);
        assert.equal(marker.hitAtCentre, marker.index, `${label} vertex ${marker.index} centre hit`);
        assert.equal(marker.hitAtEdge, marker.index, `${label} vertex ${marker.index} edge hit`);
      }
      // Every painted fill is a distinct palette entry of the weight it stores.
      if (scene.bone === "root") {
        const painted = scene.markers.map((marker) => marker.drawn.join(","));
        assert.equal(new Set(painted).size, 5, `${label} fills differ per weight`);
      }
    }
    // Locks are per bone: the interior vertex only in one scene, the corner in
    // the other, and neither square reaches the neighbouring vertex.
    assert.ok(entry.root.locked, `${entry.name} root locks the interior vertex`);
    assert.ok(!entry.root.cornerLocked, `${entry.name} root leaves the corner unlocked`);
    assert.ok(entry.tip.cornerLocked, `${entry.name} tip locks the corner vertex`);
    assert.ok(!entry.tip.locked, `${entry.name} tip leaves the interior vertex unlocked`);
    for (const scene of [entry.root, entry.tip]) {
      assert.ok(scene.selection, `${entry.name} DPR ${scene.ratio} draws the selection ring`);
      assert.ok(!scene.selectionElsewhere, `${entry.name} DPR ${scene.ratio} ring stays on the selected vertex`);
      assert.ok(scene.brushRing, `${entry.name} DPR ${scene.ratio} draws the brush ring`);
      assert.ok(scene.noCorrectiveInk, `${entry.name} DPR ${scene.ratio} keeps accents off a weight scene`);
    }
  }

  for (const entry of results.accents) {
    const label = `${entry.name} DPR ${entry.ratio}`;
    assert.equal(entry.markers, 0, `${label} corrective preview needs no weight row`);
    assert.ok(entry.ghostRing.hits >= entry.ghostRing.steps * 0.25, `${label} ghost ring draws`);
    assert.ok(
      entry.ghostRing.maxAlpha - entry.ghostRing.minAlpha > 40,
      `${label} ghost ring is dashed`,
    );
    assert.ok(entry.spoke >= 1, `${label} corrective spoke leaves the authored point`);
    assert.ok(entry.outsideRing.hits === 0, `${label} ghost ring keeps its screen radius`);
    assert.ok(entry.baseHit === 1, `${label} the authored vertex still picks vertex 1`);
    assert.equal(entry.ghostHit, undefined, `${label} the displaced ghost is outside the pick radius`);
    assert.ok(entry.deform.colour, `${label} deform diamond draws its top point`);
    assert.ok(entry.deform.second, `${label} deform diamond draws its side point`);
    assert.ok(entry.deform.radius, `${label} deform diamond keeps its screen radius`);
    assert.ok(!entry.deform.elsewhere, `${label} deform accent stays off the corrective vertex`);
    assert.equal(entry.deformHit, 2, `${label} deform marker hits id 2 vertex`);
  }

  console.log(
    JSON.stringify({
      cameras: results.painting.length / 2,
      ratios: [...new Set(results.painting.map((entry) => entry.root.ratio))],
      vertices: results.painting[0].root.markers.length,
      locks: results.painting.map((entry) => entry.root.locked && entry.tip.cornerLocked),
    }),
  );
} finally {
  await browser.close();
}
