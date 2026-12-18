// node --experimental-strip-types --test tests/renderer-reference-ghosts.mjs
//
// The onion window and the pinned pose are checked against the existing PixiJS
// behaviour: the farthest of up to four neighbouring frames per side, clip-edge
// limits, loop wrapping, the past/future tints, an injected frame provider that
// may refuse or throw, and a pinned sample that is never resampled.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ghostTints,
  guideMarker,
  pinnedTint,
  planOnionSkins,
  planPinnedPose,
} from "../src/renderer/reference/index.ts";
import { frameLog, pinned, sample, view } from "./fixtures/webgpu-reference.mjs";

const close = (actual, expected, message) =>
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    message ?? `${actual} != ${expected}`,
  );

const onion = {
  onion: true,
  frame: 10,
  frame_count: 48,
  loop: false,
};

test("one ghost per side at the farthest of four frames", () => {
  const log = frameLog();
  const { ghosts, error } = planOnionSkins(onion, log.frames);
  assert.equal(error, undefined);
  assert.deepEqual(
    ghosts.map((ghost) => [ghost.role, ghost.distance, ghost.frame, ghost.time_s]),
    [
      ["past", 4, 6, 6 / 24],
      ["future", 4, 14, 14 / 24],
    ],
  );
  assert.deepEqual(log.times, [6 / 24, 14 / 24]);
  assert.deepEqual(ghosts[0].tint, ghostTints.past);
  assert.deepEqual(ghosts[1].tint, ghostTints.future);
  assert.equal(ghostTints.past.color, 0x56caff);
  assert.equal(ghostTints.past.body_alpha, 0.4);
  assert.equal(ghostTints.future.color, 0xff799e);
  assert.equal(ghostTints.future.body_alpha, 0.24);
});

test("ghosts stop at the clip start and end", () => {
  const start = planOnionSkins({ ...onion, frame: 2 }, frameLog().frames);
  assert.deepEqual(
    start.ghosts.map((ghost) => [ghost.role, ghost.distance, ghost.frame]),
    [
      ["past", 2, 0],
      ["future", 4, 6],
    ],
  );
  const end = planOnionSkins({ ...onion, frame: 46 }, frameLog().frames);
  assert.deepEqual(
    end.ghosts.map((ghost) => [ghost.role, ghost.distance, ghost.frame]),
    [
      ["past", 4, 42],
      ["future", 2, 48],
    ],
  );
});

test("a looping clip wraps the window and keeps its radius", () => {
  const wrapped = planOnionSkins(
    { ...onion, frame: 0, loop: true },
    frameLog().frames,
  );
  assert.deepEqual(
    wrapped.ghosts.map((ghost) => [ghost.role, ghost.distance, ghost.frame]),
    [
      ["past", 4, 44],
      ["future", 4, 4],
    ],
  );
  // A short clip halves its radius so neither side repeats the current frame.
  const short = planOnionSkins(
    { ...onion, frame: 1, frame_count: 6, loop: true },
    frameLog().frames,
  );
  assert.deepEqual(
    short.ghosts.map((ghost) => ghost.distance),
    [3, 3],
  );
});

test("the onion window is off without the flag or a clip", () => {
  assert.equal(
    planOnionSkins({ ...onion, onion: false }, frameLog().frames).ghosts.length,
    0,
  );
  assert.equal(
    planOnionSkins({ ...onion, frame_count: 0 }, frameLog().frames).ghosts.length,
    0,
  );
});

test("widening per side draws the nearest ghost last", () => {
  const log = frameLog();
  const { ghosts } = planOnionSkins(
    { ...onion, per_side: 2 },
    log.frames,
  );
  assert.deepEqual(
    ghosts.map((ghost) => [ghost.role, ghost.distance]),
    [
      ["past", 4],
      ["past", 3],
      ["future", 4],
      ["future", 3],
    ],
  );
  assert.deepEqual(log.times, [6 / 24, 7 / 24, 14 / 24, 13 / 24]);
  // Four per side is the cap.
  assert.equal(
    planOnionSkins({ ...onion, per_side: 9 }, frameLog().frames).ghosts.length,
    8,
  );
});

test("a refusing or throwing provider is skipped and reported", () => {
  const missing = planOnionSkins(onion, (time_s) =>
    time_s < 0.5 ? sample(time_s) : undefined,
  );
  assert.deepEqual(
    missing.ghosts.map((ghost) => ghost.role),
    ["past"],
  );
  assert.equal(missing.error, undefined);
  const throwing = planOnionSkins(onion, (time_s) => {
    if (time_s < 0.5) throw new Error("missing frame");
    return sample(time_s);
  });
  assert.deepEqual(
    throwing.ghosts.map((ghost) => ghost.role),
    ["future"],
  );
  assert.match(throwing.error, /^Overlay: Error: missing frame$/);
});

test("the clip duration clamps the last sampled time", () => {
  const { ghosts } = planOnionSkins(
    { ...onion, frame: 47, duration_s: 2 },
    frameLog().frames,
  );
  close(ghosts[0].time_s, 43 / 24);
  close(ghosts[1].time_s, 2);
});

test("the joint marker uses the shared camera and keeps a screen radius", () => {
  const log = frameLog();
  const { ghosts } = planOnionSkins(onion, log.frames, view, "orbit.root");
  for (const ghost of ghosts) {
    const tx = ghost.time_s;
    close(ghost.marker.x, view.x + tx * view.scale);
    close(ghost.marker.y, view.y - tx * view.scale);
    assert.equal(ghost.marker.radius, 3);
  }
  assert.equal(planOnionSkins(onion, log.frames, view).ghosts[0].marker, undefined);
  assert.equal(
    planOnionSkins(onion, log.frames, view, "missing.joint").ghosts[0].marker,
    undefined,
  );
  const direct = guideMarker(sample(3), view, "orbit.root");
  assert.deepEqual(direct, { x: 646, y: 354, radius: 3 });
});

test("the pinned pose keeps its captured sample and drops in preview", () => {
  const capture = pinned(2.5);
  const layer = planPinnedPose(capture, {
    preview: false,
    view,
    selected: "orbit.root",
  });
  assert.equal(layer.sample, capture.sample);
  assert.equal(layer.layer, "pinned");
  assert.equal(layer.clip, "idle");
  assert.equal(layer.skin, "default");
  assert.equal(layer.time_s, 0.5);
  assert.deepEqual(layer.tint, pinnedTint);
  assert.equal(pinnedTint.color, 0x9fe8ff);
  assert.equal(pinnedTint.body_alpha, 0.3);
  close(layer.marker.x, view.x + 2.5 * view.scale);
  close(layer.marker.y, view.y - 2.5 * view.scale);
  assert.equal(planPinnedPose(capture, { preview: true }), undefined);
  assert.equal(planPinnedPose(undefined, { preview: false }), undefined);
});
