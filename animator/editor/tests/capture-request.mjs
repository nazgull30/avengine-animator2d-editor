// Clean capture request, alpha, sheet and bridge envelope checks.
//
//   node --test tests/capture-request.mjs
//
// The real TypeScript modules are transpiled to a temporary tree outside the
// checkout. No browser, GPU or WASM package is needed: these cases cover the
// validation, the explicit camera/time/alpha contract, deterministic sheet
// order and the exact bridge envelopes the transport already accepts.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { compileModules } from "./transpile-modules.mjs";

const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scratch = await mkdtemp(join(tmpdir(), "capture-request-"));
process.once("exit", () => rm(scratch, { recursive: true, force: true }));

const written = await compileModules(editor, scratch, [
  "src/capture/request.ts",
  "src/capture/alpha.ts",
  "src/capture/sheet.ts",
  "src/capture/png.ts",
  "src/video/codec/names.ts",
  "src/video/codec/errors.ts",
  "src/capture/frame.ts",
  "src/decodedImage.ts",
  "src/capture/fit.ts",
  "src/capture/stageView.ts",
  "src/editorCamera.ts",
  "src/capture/handler.ts",
  "src/capture/preview.ts",
  "src/video/sheet/plan.ts",
  "src/video/render/plan.ts",
  "src/capture/bridge.ts",
  "src/capture/overlay.ts",
  "src/renderer/overlays/live.ts",
  "src/renderer/overlays/path.ts",
  "src/renderer/overlays/skeletal.ts",
  "src/renderer/overlays/canvas.ts",
  "src/renderer/overlays/primitives.ts",
  "src/renderer/overlays/transform.ts",
  "src/overlays.ts",
  "src/motionPath.ts",
  "src/sampleForStage.ts",
  "src/model.ts",
  "src/video/render/fit.ts",
  "src/renderer/gpuPackage.ts",
  "src/renderer/backends.ts",
  "src/renderer/textures.ts",
  "src/decodedImage.ts",
]);

const load = (file) => import(pathToFileURL(written.get(file)).href);
const request = await load("src/capture/request.ts");
const alpha = await load("src/capture/alpha.ts");
const sheet = await load("src/capture/sheet.ts");
const preview = await load("src/capture/preview.ts");
const bridge = await load("src/capture/bridge.ts");
const stage = await load("src/capture/stageView.ts");

const camera = { scale: 0.5, origin_px: [160, 80] };
const base = { width: 320, height: 160, skin: "fabric", time_s: 0.25, camera };

test("a capture request resolves every default explicitly", () => {
  const resolved = request.normalizeCaptureRequest(base);
  assert.deepEqual(resolved, {
    width: 320,
    height: 160,
    clip: null,
    skin: "fabric",
    pose: null,
    time_s: 0.25,
    camera: { scale: 0.5, origin_px: [160, 80] },
    alpha: 1,
    // A clean request resolves the one-clip plan it renders, so a caller can
    // compare plans without re-deriving them.
    plan: '{"skin":"fabric","pose":null,"clip":null,"layers":[],"crossfade":null}',
  });
  const mirrored = request.normalizeCaptureRequest({
    ...base,
    camera: { scale: 0.5, origin_px: [160, 80], mirror_x: true },
  });
  assert.deepEqual(mirrored.camera, {
    scale: 0.5,
    origin_px: [160, 80],
    mirror_x: true,
  });
});

test("a request rejects what the offscreen path cannot honour", () => {
  const cases = [
    [{ ...base, width: 0 }, /width must be an integer/],
    [{ ...base, height: 4097 }, /height must be an integer/],
    [{ ...base, width: 12.5 }, /width must be an integer/],
    [{ ...base, skin: "" }, /skin must be a non-empty id/],
    [{ ...base, clip: 7 }, /clip must be a non-empty id/],
    [{ ...base, time_s: -1 }, /time_s must not be negative/],
    [{ ...base, time_s: Number.NaN }, /time_s must be a finite number/],
    [{ ...base, camera: { scale: 0, origin_px: [0, 0] } }, /camera.scale/],
    [{ ...base, camera: { scale: 1, origin_px: [0] } }, /camera.origin_px/],
    [{ ...base, camera: { scale: 1, origin_px: [0, Number.POSITIVE_INFINITY] } }, /origin_px\[1\]/],
    [{ ...base, camera: { scale: 1, origin_px: [0, 0], mirror_x: "yes" } }, /camera.mirror_x/],
    [{ ...base, alpha: 2 }, /alpha must be in 0..1/],
    [{ ...base, camera: undefined }, /camera must be an object/],
    [[], /must be an object/],
  ];
  for (const [input, message] of cases) {
    assert.throws(
      () => request.normalizeCaptureRequest(input),
      (error) => {
        assert.equal(error.name, "CaptureRequestError");
        assert.equal(error.code, "invalid_request");
        assert.match(error.message, message);
        return true;
      },
    );
  }
});

test("the plan carries the document ids but no time", () => {
  const resolved = request.normalizeCaptureRequest({ ...base, clip: "breeze", pose: "settled", alpha: 0 });
  const plan = JSON.parse(request.capturePlan(resolved));
  assert.deepEqual(plan, {
    skin: "fabric",
    pose: "settled",
    clip: "breeze",
    layers: [],
    crossfade: null,
  });
  assert.equal("time_s" in plan, false, "the plan is independent of the playhead");
  assert.equal(request.samePlan(resolved, resolved), true);
  const other = request.normalizeCaptureRequest({ ...base, clip: "gust", pose: "settled" });
  assert.equal(request.samePlan(resolved, other), false);
});

test("a request may name the plan it renders", () => {
  const plan = JSON.stringify({
    skin: "fabric",
    pose: null,
    clip: "breeze",
    layers: [],
    crossfade: { clip: "gust", offset_s: 0.25, weight: 0.4, mask: null },
  });
  assert.equal(request.normalizeCaptureRequest({ ...base, clip: "breeze", plan }).plan, plan);
  assert.throws(
    () => request.normalizeCaptureRequest({ ...base, plan: "" }),
    /plan must be a JSON string/,
  );
  assert.throws(
    () => request.normalizeCaptureRequest({ ...base, plan: 7 }),
    /plan must be a JSON string/,
  );
});

test("the shared clear colour is the value the capture treats as background", () => {
  assert.deepEqual([...request.CAPTURE_CLEAR_RGBA8], [10, 13, 18, 255]);
});

const presented = {
  widthCss: 400,
  heightCss: 200,
  width: 800,
  height: 400,
  ratio: 2,
  pixelsPerUnit: 1,
  zoom: 1.5,
  scale: 1.5,
  unit: 3,
  signX: 1,
  pivotX: 0,
  pivotY: 0,
  offsetX: 123.5,
  offsetY: 456.25,
  frameHeight: 400,
  mirrored: false,
  originX: 0,
  originY: 0,
};

test("a stage capture keeps the presented camera it was drawn with", () => {
  const full = stage.stageCapture(presented, 1024);
  assert.equal(full.factor, 1);
  assert.equal(full.width, 800);
  assert.equal(full.height, 400);
  assert.deepEqual(full.camera, { scale: 3, origin_px: [123.5, 456.25] });
  const capped = stage.stageCapture({ ...presented, mirrored: true }, 400);
  assert.equal(capped.factor, 0.5);
  assert.equal(capped.width, 400);
  assert.equal(capped.height, 200);
  assert.deepEqual(capped.camera, {
    scale: 1.5,
    origin_px: [61.75, 228.125],
    mirror_x: true,
  });
  assert.throws(() => stage.stageCapture({ ...presented, pixelsPerUnit: 0 }, 1024), /pixels-per-unit/);
});

test("an opaque capture leaves every readback byte unchanged", () => {
  const clear = request.CAPTURE_CLEAR_RGBA8;
  const pixels = new Uint8Array([
    ...clear,
    200, 210, 220, 255,
  ]);
  const result = alpha.applyBackgroundAlpha(pixels, 1);
  assert.equal(result.background, 1);
  assert.deepEqual([...result.rgba], [...pixels]);
});

test("a transparent capture clears only the shared clear colour", () => {
  const clear = request.CAPTURE_CLEAR_RGBA8;
  const pixels = new Uint8Array([...clear, ...clear, 200, 210, 220, 255]);
  const result = alpha.applyBackgroundAlpha(pixels, 0);
  assert.equal(result.background, 2);
  assert.deepEqual([...result.rgba], [0, 0, 0, 0, 0, 0, 0, 0, 200, 210, 220, 255]);
});

test("a partial alpha fades the background without touching artwork", () => {
  const clear = request.CAPTURE_CLEAR_RGBA8;
  const pixels = new Uint8Array([...clear, 200, 210, 220, 255]);
  const result = alpha.applyBackgroundAlpha(pixels, 0.5);
  assert.deepEqual([...result.rgba], [10, 13, 18, 128, 200, 210, 220, 255]);
});

test("a sheet keeps frames in request order and exact cell sizes", () => {
  const frame = (value) => ({
    width: 2,
    height: 1,
    rgba: new Uint8Array([value, value, value, 255, value, value, value, 255]),
  });
  const frames = [frame(11), frame(22), frame(33)];
  const { layout, rgba } = sheet.composeSheet(frames, 2);
  assert.deepEqual(layout, {
    columns: 2,
    rows: 2,
    width: 4,
    height: 2,
    cell_width: 2,
    cell_height: 1,
  });
  assert.equal(rgba.length, 4 * 2 * 4);
  const cell = (index) => {
    const column = index % 2;
    const row = Math.floor(index / 2);
    const start = (row * layout.width + column * 2) * 4;
    return [...rgba.subarray(start, start + 4)];
  };
  assert.deepEqual(cell(0), [11, 11, 11, 255]);
  assert.deepEqual(cell(1), [22, 22, 22, 255]);
  assert.deepEqual(cell(2), [33, 33, 33, 255]);
  assert.deepEqual(
    [...rgba.subarray(24, 28)],
    [0, 0, 0, 0],
    "the fourth cell of three frames stays empty",
  );
  assert.throws(() => sheet.composeSheet([], 1), /at least one frame/);
  assert.throws(() => sheet.composeSheet([frame(1), { ...frame(2), width: 3 }], 1), /same size/);
  assert.throws(() => sheet.sheetLayout([frame(1)], 2), /columns/);
});

test("preview geometry is known before a frame is rendered", () => {
  assert.deepEqual(
    preview.previewLayout({ ...base, width: 64, height: 48, times_s: [0, 0.5, 1] }, 3),
    { columns: 3, rows: 1, width: 192, height: 48, cell_width: 64, cell_height: 48 },
  );
});

test("a bridge preview maps to one explicit capture request", () => {
  const request_ = {
    clip: "breeze",
    skin: "fabric",
    times_s: [0, 0.5],
    cell_width: 320,
    cell_height: 160,
    columns: 2,
    bones: false,
  };
  const capture = bridge.bridgePreviewCapture(request_, camera);
  assert.deepEqual(capture, {
    width: 320,
    height: 160,
    clip: "breeze",
    skin: "fabric",
    pose: null,
    times_s: [0, 0.5],
    columns: 2,
    camera,
    alpha: 1,
  });
  assert.deepEqual(bridge.centeredCamera(320, 160), { scale: 1, origin_px: [160, 80] });
});

test("the clean capture refuses overlays instead of changing the picture", () => {
  const request_ = {
    clip: "breeze",
    skin: "fabric",
    times_s: [0],
    cell_width: 320,
    cell_height: 160,
    columns: 1,
    bones: true,
  };
  assert.throws(
    () => bridge.bridgePreviewCapture(request_, camera),
    (error) => error.code === "unsupported" && /bone overlay/.test(error.message),
  );
  const overlays = { ...request_, bones: false, overlays: ["motion_path"] };
  assert.throws(
    () => bridge.bridgePreviewCapture(overlays, camera),
    (error) => error.code === "unsupported" && /diagnostic overlays/.test(error.message),
  );
  const tooWide = { ...request_, bones: false, cell_width: 2048 };
  assert.throws(
    () => bridge.bridgePreviewCapture(tooWide, camera),
    (error) => error.code === "invalid_request" && /1\.\.1024/.test(error.message),
  );
});

test("a captured screenshot keeps the envelope the bridge validates", () => {
  const png = "iVBORw0KGgo=";
  const result = bridge.bridgeScreenshotResult(png, 7, 320, 160);
  assert.equal(result.isError, false);
  assert.equal(result.content.length, 2);
  assert.deepEqual(JSON.parse(result.content[0].text), {
    ok: true,
    revision: 7,
    mode: "stage",
    width: 320,
    height: 160,
  });
  assert.deepEqual(result.content[1], { type: "image", mimeType: "image/png", data: png });
  assert.throws(
    () => bridge.bridgeScreenshotResult(png, 7, 1025, 160),
    (error) => error.code === "invalid_request",
  );
  assert.throws(
    () => bridge.bridgeScreenshotResult("", 7, 320, 160),
    (error) => error.code === "invalid_request",
  );
});
