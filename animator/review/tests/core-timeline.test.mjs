import test from "node:test";
import assert from "node:assert/strict";
import { computeCycle, clipTimeState, frameStepMs, stepClipTime, frameIndexAt, stepFrameIndex } from "../core/timeline.mjs";
import { isReviewError } from "../core/errors.mjs";

test("computeCycle keeps movement and hold separate", () => {
  assert.deepEqual(computeCycle({ durationMs: 2600, holdMs: 350, looping: true }), {
    motionMs: 2600,
    holdMs: 350,
    cycleMs: 2950,
    onceMs: 2600,
    totalMs: 2950,
  });
  assert.deepEqual(computeCycle({ durationMs: 2600, holdMs: 350, looping: false }), {
    motionMs: 2600,
    holdMs: 350,
    cycleMs: 2950,
    onceMs: 2600,
    totalMs: 2600,
  });
});

test("clipTimeState preserves exact real time and holds last pose", () => {
  const clip = { durationMs: 2600, holdMs: 350, looping: true };
  assert.deepEqual(clipTimeState(clip, 0), { timeMs: 0, poseTimeMs: 0, inHold: false, cycleMs: 2950, totalMs: 2950, loop: true });
  assert.equal(clipTimeState(clip, 2600).poseTimeMs, 2600);
  assert.equal(clipTimeState(clip, 2600).inHold, false);
  assert.equal(clipTimeState(clip, 2700).poseTimeMs, 2600);
  assert.equal(clipTimeState(clip, 2700).inHold, true);
  assert.equal(clipTimeState(clip, 2950).timeMs, 0);
  assert.equal(clipTimeState(clip, -20).timeMs, 2930);
  assert.equal(clipTimeState(clip, 99999).timeMs, 99999 % 2950);
  const once = clipTimeState(clip, 99999, { loop: false });
  assert.deepEqual(once, { timeMs: 2600, poseTimeMs: 2600, inHold: false, cycleMs: 2950, totalMs: 2600, loop: false });
  assert.equal(clipTimeState(clip, -5, { loop: false }).timeMs, 0);
});

test("frame stepping moves by 1/fps and wraps or clamps", () => {
  assert.equal(frameStepMs(50), 20);
  const clip = { durationMs: 100, holdMs: 20, looping: true };
  assert.equal(stepClipTime(clip, 0, 1, { fps: 50, loop: true }), 20);
  assert.equal(stepClipTime(clip, 0, -1, { fps: 50, loop: true }), 100);
  assert.equal(stepClipTime(clip, 100, 1, { fps: 50, loop: true }), 0);
  assert.equal(stepClipTime(clip, 120, 1, { fps: 50, loop: true }), 20);
  assert.equal(stepClipTime(clip, 0, -1, { fps: 50, loop: false }), 0);
  assert.equal(stepClipTime(clip, 100, 1, { fps: 50, loop: false }), 100);
  assert.equal(stepClipTime(clip, 80, 5, { fps: 25, loop: false }), 100);
});

test("frameIndexAt and stepFrameIndex stay bounded", () => {
  assert.equal(frameIndexAt(0, 50, 2600), 0);
  assert.equal(frameIndexAt(2599, 50, 2600), 129);
  assert.equal(frameIndexAt(2600, 50, 2600), 129);
  assert.equal(frameIndexAt(2700, 50, 2600, true, 350), 129);
  assert.equal(frameIndexAt(2950, 50, 2600, true, 350), 0);
  assert.equal(frameIndexAt(25, 50, 100), 1);
  assert.equal(stepFrameIndex(0, -1, 5, true), 4);
  assert.equal(stepFrameIndex(0, -1, 5, false), 0);
  assert.equal(stepFrameIndex(4, 1, 5, false), 4);
  assert.equal(stepFrameIndex(4, 1, 5, true), 0);
  assert.equal(stepFrameIndex(0, 1, 0, true), -1);
});

test("timeline rejects invalid input", () => {
  assert.throws(() => computeCycle({ durationMs: -1 }), (error) => isReviewError(error) && error.code === "invalid_argument");
  assert.throws(() => frameStepMs(0), (error) => error.code === "invalid_argument");
  assert.throws(() => frameIndexAt(0, -1, 100), (error) => error.code === "invalid_argument");
});
