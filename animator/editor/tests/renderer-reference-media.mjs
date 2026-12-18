// node --experimental-strip-types --test tests/renderer-reference-media.mjs
//
// Reference media is checked numerically against the DOM ghost layer it
// replaces: contain fit, offset/scale placement, opacity and scale clamping,
// offset/speed/loop seeks and the device-pixel rect. No browser, no GPU.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clampReferenceOpacity,
  clampReferenceScale,
  containRect,
  planReferenceMedia,
  referenceRect,
  referenceRectInDevicePixels,
} from "../src/renderer/reference/index.ts";
import {
  imageSource,
  portrait,
  settings,
  stageView,
  videoSource,
  widescreen,
} from "./fixtures/webgpu-reference.mjs";

const close = (actual, expected, message) =>
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    message ?? `${actual} != ${expected}`,
  );

test("contain fit letterboxes like object-fit contain", () => {
  assert.deepEqual(containRect(widescreen, stageView), {
    x: 0,
    y: 0,
    width: 1280,
    height: 720,
  });
  assert.deepEqual(containRect(portrait, stageView), {
    x: 280,
    y: 0,
    width: 720,
    height: 720,
  });
  assert.equal(containRect({ width: 0, height: 10 }, stageView), undefined);
  assert.equal(containRect(portrait, { width: 0, height: 0 }), undefined);
});

test("offset and scale move the fitted content about the view centre", () => {
  const rect = referenceRect(portrait, stageView, { x: 40, y: -20, scale: 1.5 });
  assert.deepEqual(rect, { x: 140, y: -200, width: 1080, height: 1080 });
  assert.deepEqual(referenceRect(portrait, stageView, { x: 0, y: 0, scale: 1 }), {
    x: 280,
    y: 0,
    width: 720,
    height: 720,
  });
  assert.equal(
    referenceRect({ width: 0, height: 0 }, stageView, { x: 0, y: 0, scale: 1 }),
    undefined,
  );
});

test("opacity and scale stay inside the control bounds", () => {
  assert.equal(clampReferenceOpacity(1.4), 1);
  assert.equal(clampReferenceOpacity(-1), 0);
  assert.equal(clampReferenceOpacity(Number.NaN), 0);
  assert.equal(clampReferenceScale(0.001), 0.01);
  assert.equal(clampReferenceScale(500), 100);
  assert.equal(clampReferenceScale(Number.NaN), 1);
  assert.equal(clampReferenceScale(-3), 0.01);
});

test("a video seeks through offset, speed and loop", () => {
  const base = {
    source: videoSource,
    settings: { ...settings, offset_s: 2, speed: 2 },
    time_s: 1.5,
    view: stageView,
    natural: widescreen,
  };
  // 1.5 * 2 + 2 = 5, clamped to the source length without looping.
  close(planReferenceMedia({ ...base, duration_s: 4 }).seek_s, 4, "clamped");
  // The same 5 wraps to 1 with looping.
  close(
    planReferenceMedia({
      ...base,
      settings: { ...base.settings, loop: true },
      duration_s: 4,
    }).seek_s,
    1,
    "wrapped",
  );
  // A negative offset never seeks before the start.
  close(
    planReferenceMedia({
      ...base,
      settings: { ...settings, offset_s: -1, speed: 2 },
      time_s: 0.25,
      duration_s: 4,
    }).seek_s,
    0,
    "start",
  );
});

test("an image and an undecoded video carry no seek", () => {
  const image = planReferenceMedia({
    source: imageSource,
    settings,
    time_s: 3,
    duration_s: 8,
    view: stageView,
    natural: widescreen,
  });
  assert.equal(image.kind, "image");
  assert.equal("seek_s" in image, false);
  const undecoded = planReferenceMedia({
    source: videoSource,
    settings,
    time_s: 3,
    duration_s: 0,
    view: stageView,
    natural: widescreen,
  });
  assert.equal("seek_s" in undecoded, false);
});

test("the plan keeps placement while hidden and resolves the loop flags", () => {
  const plan = planReferenceMedia({
    source: videoSource,
    settings: { ...settings, visible: false, opacity: 1.7, loop: true, speed: 0 },
    time_s: 1,
    duration_s: 4,
    view: stageView,
    natural: widescreen,
  });
  assert.equal(plan.visible, false);
  assert.equal(plan.opacity, 1);
  assert.equal(plan.loop, true);
  assert.equal(plan.speed, 1);
  assert.equal(plan.layer, "reference");
  assert.deepEqual(plan.rect, { x: 0, y: 0, width: 1280, height: 720 });
});

test("no source plans nothing", () => {
  assert.equal(
    planReferenceMedia({
      settings,
      time_s: 0,
      duration_s: 0,
      view: stageView,
      natural: widescreen,
    }),
    undefined,
  );
});

test("a device-pixel rect scales by the capped ratio", () => {
  const plan = planReferenceMedia({
    source: imageSource,
    settings,
    time_s: 0,
    duration_s: 0,
    view: stageView,
    natural: portrait,
  });
  assert.deepEqual(referenceRectInDevicePixels(plan, 2), {
    x: 560,
    y: 0,
    width: 1440,
    height: 1440,
  });
  assert.deepEqual(referenceRectInDevicePixels(plan, 0), plan.rect);
});
