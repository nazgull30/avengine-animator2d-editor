// Capture-side PNG sequence and sprite sheet planning.
//
//   node --test tests/capture-png.mjs
//
// No browser, GPU or WASM package: sequence names, request limits, the padded
// grid borrowed from the existing sprite sheet export and the RGBA compositor
// are all pure. The real encoded pixels are checked by tests/capture-frame.mjs.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { compileModules } from "./transpile-modules.mjs";

const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scratch = await mkdtemp(join(tmpdir(), "capture-png-"));
process.once("exit", () => rm(scratch, { recursive: true, force: true }));

const written = await compileModules(editor, scratch, [
  "src/capture/request.ts",
  "src/capture/alpha.ts",
  "src/capture/png.ts",
  "src/video/codec/names.ts",
  "src/video/codec/errors.ts",
  "src/capture/sheet.ts",
  "src/capture/frame.ts",
  "src/decodedImage.ts",
  "src/capture/fit.ts",
  "src/video/render/fit.ts",
  "src/renderer/gpuPackage.ts",
  "src/renderer/backends.ts",
  "src/renderer/textures.ts",
  "src/video/sheet/plan.ts",
  "src/video/render/plan.ts",
]);

const load = (file) => import(pathToFileURL(written.get(file)).href);
const png = await load("src/capture/png.ts");
const shared = await load("src/video/codec/names.ts");
const sheet = await load("src/capture/sheet.ts");

const camera = { scale: 0.5, origin_px: [160, 80] };

test("sequence entries keep the existing PNG export naming", () => {
  assert.deepEqual(png.sequenceFrameNames("reel", 3), [
    "reel_0001.png",
    "reel_0002.png",
    "reel_0003.png",
  ]);
  assert.deepEqual(png.sequenceFrameNames(undefined, 2), ["sequence_0001.png", "sequence_0002.png"]);
  assert.deepEqual(png.sequenceFrameNames("Fabric Breeze/left", 1), ["Fabric_Breeze_left_0001.png"]);
  assert.deepEqual(png.sequenceFrameNames("...", 1), ["sequence_0001.png"]);
  assert.equal(png.sequenceFrameNames("reel", 4096)[0], "reel_0001.png");
  assert.throws(() => png.sequenceFrameNames("reel", 0), /positive integer/);
});

test("a sequence request resolves camera-independent size, order and alpha", () => {
  const plan = png.planPngSequence({
    width: 320,
    height: 160,
    skin: "fabric",
    camera,
    times_s: [0, 0.5, 0],
  });
  assert.deepEqual(plan, {
    width: 320,
    height: 160,
    alpha: 1,
    times_s: [0, 0.5, 0],
    names: ["sequence_0001.png", "sequence_0002.png", "sequence_0003.png"],
  });
  assert.equal(
    png.planPngSequence({ width: 64, height: 48, skin: "x", camera, alpha: 0, times_s: [0] }).alpha,
    0,
  );
  assert.deepEqual(png.planPngSequence({
    width: 64,
    height: 48,
    skin: "x",
    camera,
    times_s: [0, 1],
    stem: "take",
  }).names, ["take_0001.png", "take_0002.png"]);
});

test("a sequence rejects what one size and one device cannot honour", () => {
  const base = { width: 320, height: 160, skin: "fabric", camera, times_s: [0] };
  const cases = [
    [{ ...base, width: 0 }, /width must be an integer/],
    [{ ...base, height: 4097 }, /height must be an integer/],
    [{ ...base, width: 12.5 }, /width must be an integer/],
    [{ ...base, times_s: [] }, /at least one timestamp/],
    [{ ...base, times_s: [0, -1] }, /times_s\[1\]/],
    [{ ...base, times_s: [0, Number.NaN] }, /times_s\[1\]/],
    [{ ...base, alpha: 2 }, /alpha must be in 0..1/],
    [{ ...base, times_s: Array.from({ length: 4097 }, () => 0) }, /at most 4096/],
    [null, /must be an object/],
  ];
  for (const [input, message] of cases) {
    assert.throws(
      () => png.planPngSequence(input),
      (error) => error.name === "CaptureRequestError" && message.test(error.message),
      String(message),
    );
  }
});

test("a sheet reuses the existing export grid, padding and side ceiling", () => {
  const plan = sheet.planCaptureSheet({
    width: 64,
    height: 48,
    skin: "fabric",
    camera,
    background: "#203040",
    padding: 5,
    columns: 2,
    times_s: [0, 0.5, 1],
  });
  assert.equal(plan.alpha, 0);
  assert.deepEqual(plan.layout, {
    frameCount: 3,
    columns: 2,
    rows: 2,
    cellWidth: 64,
    cellHeight: 48,
    padding: 5,
    width: 2 * 64 + 3 * 5,
    height: 2 * 48 + 3 * 5,
  });
  assert.deepEqual(plan.times_s, [0, 0.5, 1]);
  assert.equal(plan.settings.background, "#203040");
  assert.equal(plan.settings.transparent, false);

  const auto = sheet.planCaptureSheet({
    width: 64,
    height: 48,
    skin: "fabric",
    camera,
    background: "transparent",
    times_s: [0, 0.5, 1],
  });
  assert.equal(auto.layout.columns, 2);
  assert.equal(auto.layout.padding, 0);
  assert.equal(auto.settings.transparent, true);
});

test("a reel may name one clip per frame instead of timestamps", () => {
  const plan = png.planPngSequence({
    width: 64,
    height: 48,
    skin: "fabric",
    camera,
    frames: [
      { clip: "wave", time_s: 0 },
      { clip: "settle", time_s: 0.5 },
      { clip: null, time_s: 1 },
    ],
  });
  assert.deepEqual(plan.times_s, [0, 0.5, 1]);
  assert.deepEqual(plan.names, [
    "sequence_0001.png",
    "sequence_0002.png",
    "sequence_0003.png",
  ]);
  const sheetPlan = sheet.planCaptureSheet({
    width: 64,
    height: 48,
    skin: "fabric",
    camera,
    background: "transparent",
    columns: 2,
    frames: [
      { clip: "wave", time_s: 0 },
      { clip: "settle", time_s: 0.5 },
      { clip: "wave", time_s: 1 },
    ],
  });
  assert.equal(sheetPlan.layout.frameCount, 3);
  assert.deepEqual(sheetPlan.times_s, [0, 0.5, 1]);

  const bad = [
    [{ width: 64, height: 48, skin: "x", camera, times_s: [0], frames: [{ clip: "a", time_s: 0 }] }, /either times_s or frames/],
    [{ width: 64, height: 48, skin: "x", camera, frames: [] }, /at least one frame/],
    [{ width: 64, height: 48, skin: "x", camera, frames: [{ clip: "a", time_s: -1 }] }, /frames\[0\]\.time_s must not be negative/],
    [{ width: 64, height: 48, skin: "x", camera, frames: [{ clip: "", time_s: 0 }] }, /frames\[0\]\.clip must be a non-empty id/],
  ];
  for (const [input, message] of bad) {
    assert.throws(
      () => png.planPngSequence(input),
      (error) => error.name === "CaptureRequestError" && message.test(error.message),
      String(message),
    );
  }
});

test("capture naming is the shared PNG export naming", () => {
  const names = shared;
  for (const stem of [undefined, "reel", "Fabric Breeze/left", "...", "take_2"]) {
    for (const count of [1, 3, 12, 1000]) {
      assert.deepEqual(png.sequenceFrameNames(stem, count), names.pngFrameNames(stem, count));
      assert.equal(png.sequenceStem(stem), names.safeStem(stem));
    }
  }
});

test("a sheet rejects padding, cell, column and workload limits", () => {
  const base = {
    width: 64,
    height: 48,
    skin: "fabric",
    camera,
    background: "transparent",
    times_s: [0],
  };
  const cases = [
    [{ ...base, width: 31 }, /cellWidth must be an integer from 32 to 2160/],
    [{ ...base, height: 2161 }, /cellHeight must be an integer from 32 to 2160/],
    [{ ...base, padding: 129 }, /padding must be an integer from 0 to 128/],
    [{ ...base, columns: 0 }, /columns must be an integer from 1 to 4096/],
    [{ ...base, background: "red" }, /background must be #RRGGBB or transparent/],
    [{ ...base, skin: "" }, /skin must be a non-empty id/],
    [{ ...base, alpha: -0.1 }, /alpha must be in 0..1/],
    [{ ...base, times_s: [] }, /at least one timestamp/],
    [{ ...base, times_s: Array.from({ length: 4097 }, () => 0) }, /at most 4096/],
    [{ ...base, times_s: [0, -2] }, /times_s\[1\]/],
    [
      { ...base, width: 2160, padding: 0, columns: 4, times_s: [0, 1, 2, 3] },
      /the limit is 8192 px per side/,
    ],
  ];
  for (const [input, message] of cases) {
    assert.throws(
      () => sheet.planCaptureSheet(input),
      (error) => error.name === "CaptureRequestError" && message.test(error.message),
      String(message),
    );
  }
});

function frame(value, width = 2, height = 1) {
  const rgba = new Uint8Array(width * height * 4);
  for (let at = 0; at < rgba.length; at += 4) {
    rgba[at] = value;
    rgba[at + 1] = value;
    rgba[at + 2] = value;
    rgba[at + 3] = 255;
  }
  return { width, height, rgba };
}

const manual = {
  frameCount: 3,
  columns: 2,
  rows: 2,
  cellWidth: 2,
  cellHeight: 1,
  padding: 1,
  width: 7,
  height: 5,
};

const pixel = (rgba, layout, x, y) => {
  const at = (y * layout.width + x) * 4;
  return [...rgba.subarray(at, at + 4)];
};

test("an opaque sheet fills padding and unused cells behind ordered frames", () => {
  const { width, height, rgba } = sheet.composeSheetImage(
    [frame(11), frame(22), frame(33)],
    manual,
    "#203040",
  );
  assert.equal(width, 7);
  assert.equal(height, 5);
  assert.deepEqual(pixel(rgba, manual, 0, 0), [32, 48, 64, 255], "outer padding is the fill");
  assert.deepEqual(pixel(rgba, manual, 1, 1), [11, 11, 11, 255], "cell 0 sits after the padding");
  assert.deepEqual(pixel(rgba, manual, 4, 1), [22, 22, 22, 255], "cell 1 follows cell 0");
  assert.deepEqual(pixel(rgba, manual, 1, 3), [33, 33, 33, 255], "cell 2 starts the next row");
  assert.deepEqual(pixel(rgba, manual, 3, 1), [32, 48, 64, 255], "the gutter keeps the fill");
  assert.deepEqual(pixel(rgba, manual, 4, 3), [32, 48, 64, 255], "the unused cell keeps the fill");
  assert.deepEqual(pixel(rgba, manual, 6, 4), [32, 48, 64, 255], "the right and bottom padding");
});

test("a transparent sheet keeps padded pixels keyed", () => {
  const { rgba } = sheet.composeSheetImage([frame(11), frame(22), frame(33)], manual, "transparent");
  assert.deepEqual(pixel(rgba, manual, 0, 0), [0, 0, 0, 0]);
  assert.deepEqual(pixel(rgba, manual, 1, 1), [11, 11, 11, 255]);
  const extra = sheet.composeSheetImage([frame(7)], { ...manual, frameCount: 1 }, "transparent");
  assert.deepEqual(pixel(extra.rgba, { ...manual, frameCount: 1 }, 4, 1), [0, 0, 0, 0]);
});

test("a semi-transparent capture blends over the opaque fill", () => {
  const source = { width: 2, height: 1, rgba: new Uint8Array([200, 200, 200, 128, 0, 0, 0, 0]) };
  const layout = { ...manual, frameCount: 1 };
  const { rgba } = sheet.composeSheetImage([source], layout, "#640000");
  assert.deepEqual(pixel(rgba, layout, 1, 1), [150, 100, 100, 255]);
  assert.deepEqual(pixel(rgba, layout, 2, 1), [100, 0, 0, 255], "a keyed pixel shows the fill");
});

test("the compositor rejects frames that do not match the planned cells", () => {
  assert.throws(
    () => sheet.composeSheetImage([frame(1), frame(2)], manual, "#000000"),
    /3-cell sheet needs 3 frames/,
  );
  assert.throws(
    () => sheet.composeSheetImage([frame(1, 3, 1), frame(2), frame(3)], manual, "#000000"),
    /every sheet frame must be 2x1/,
  );
  assert.throws(
    () => sheet.composeSheetImage([frame(1), frame(2), frame(3)], manual, "blue"),
    /background must be #RRGGBB or transparent/,
  );
});
