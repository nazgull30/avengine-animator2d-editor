// node --experimental-strip-types --test tests/capture-overlay.mjs
//
// The overlay camera one clean stage screenshot derives from its capture target.
// A requested overlay must land on the captured artwork pixels, so the camera is
// checked against the target's own origin, scale, device pixel ratio and mirror.
// The checks read plain numbers, never an image, so they need no browser and no
// GPU; the painted pixels are covered by tests/capture-bridge.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { captureOverlayView, stageCapture } from "../src/capture/stageView.ts";
import { overlayTransform, stageView } from "../src/editorCamera.ts";
import { devicePixels } from "../src/renderer/overlays/transform.ts";

const close = (actual, expected, message) =>
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    message ?? `${actual} != ${expected}`,
  );

test("the capture overlay camera matches the frame the Rust pass renders", () => {
  const camera = { x: 12, y: -8, zoom: 1.6, center: { x: 3, y: 2 } };
  for (const [ratio, mirrored] of [
    [1, false],
    [2, false],
    [2, true],
  ]) {
    const view = stageView(camera, 100, 320, 180, ratio, mirrored);
    const target = stageCapture(view, 1024);
    const overlay = captureOverlayView(view, target.factor);
    // The overlay origin is the capture camera origin under the shared Y flip,
    // and its scale is the device-pixel scale the target was captured at.
    close(overlay.x, target.camera.origin_px[0], "overlay origin x");
    close(overlay.y, target.height - target.camera.origin_px[1], "overlay origin y");
    close(overlay.scale, view.unit * target.factor, "overlay scale");
    assert.equal(overlay.mirror, mirrored);
    assert.deepEqual(
      overlay,
      devicePixels(overlayTransform(view), ratio * target.factor),
    );
  }
});

test("a capped target keeps the overlay on the captured framing", () => {
  const view = stageView(
    { x: 0, y: 0, zoom: 1, center: { x: 0, y: 0 } },
    100,
    800,
    400,
    2,
    false,
  );
  const target = stageCapture(view, 512);
  assert.equal(target.factor, 0.32);
  assert.equal(target.width, 512);
  const overlay = captureOverlayView(view, target.factor);
  // The uniform shrink reaches scale and origin together, so the artwork and
  // its overlays keep one framing at the smaller capture resolution.
  close(overlay.scale, view.unit * target.factor);
  close(overlay.x, target.width / 2);
  close(overlay.y, target.height / 2);
  // The device pixel ratio is part of the camera, not a separate paint pass.
  close(captureOverlayView(view, 1).scale, view.unit);
});
