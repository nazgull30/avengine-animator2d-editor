// node --experimental-strip-types --test tests/motion-path-model.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SPEED_STOPS,
  colorForRatio,
  formatSpeed,
  hexColor,
  motionPathFromPositions,
  speedGradientCss,
  speedRatio,
} from "../src/motionPath.ts";

const close = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) < 1e-12, message ?? `${actual} != ${expected}`);

test("uniform-grid speeds match endpoint and central reference differences in u/s", () => {
  // t = 0, 0.5, 1, 1.5, 2 seconds; x = t^2.
  const path = motionPathFromPositions(
    [0, 0.25, 1, 2.25, 4].map((x) => ({ x, y: 0 })),
    2,
  );
  assert.deepEqual(
    path.points.map((point) => point.time_s),
    [0, 0.5, 1, 1.5, 2],
  );
  // Endpoint speeds are one-sided; interior speeds are (x[i+1] - x[i-1]) / (2 dt).
  const expected = [0.5, 1, 2, 3, 3.5];
  path.points.forEach((point, index) =>
    close(point.speed_units_per_s, expected[index]),
  );
  close(path.min_speed_units_per_s, 0.5);
  close(path.max_speed_units_per_s, 3.5);
  close(path.peak_time_s, 2);
  assert.equal(path.stationary, false);
  path.points.forEach((point, index) => {
    const ratio = expected[index] / 3.5;
    close(point.speed_ratio, ratio);
    assert.equal(point.color, colorForRatio(ratio));
  });
});

test("two-dimensional displacement uses Euclidean magnitude and the clip unit", () => {
  const path = motionPathFromPositions(
    [
      { x: 0, y: 0 },
      { x: 3, y: 4 },
    ],
    1,
  );
  path.points.forEach((point) => close(point.speed_units_per_s, 5));
  close(path.max_speed_units_per_s, 5);
  assert.equal(path.stationary, false);
  assert.equal(formatSpeed(path.max_speed_units_per_s), "5");
  // A one-second clip gives the same displacement twice the speed of a two-second clip.
  const slow = motionPathFromPositions(
    [
      { x: 0, y: 0 },
      { x: 3, y: 4 },
    ],
    2,
  );
  close(slow.max_speed_units_per_s, 2.5);
});

test("stationary and degenerate paths have zero speed, zero ratio and no NaN", () => {
  for (const path of [
    motionPathFromPositions(
      Array.from({ length: 5 }, () => ({ x: 12, y: -7 })),
      2,
    ),
    motionPathFromPositions([{ x: 12, y: -7 }], 2),
    motionPathFromPositions([], 2),
  ]) {
    assert.equal(path.stationary, true);
    assert.equal(path.min_speed_units_per_s, 0);
    assert.equal(path.max_speed_units_per_s, 0);
    assert.equal(path.peak_time_s, 0);
    for (const point of path.points) {
      assert.equal(point.speed_units_per_s, 0);
      assert.equal(point.speed_ratio, 0);
      assert.equal(point.color, SPEED_STOPS[0].color);
      assert(!Number.isNaN(point.time_s));
    }
  }
  assert.equal(formatSpeed(0), "0");
  assert.equal(formatSpeed(-0), "0");
  assert.equal(speedRatio(0, 0), 0);
  assert.equal(speedRatio(10, 0), 0);
});

test("speed ratios clamp and interpolate the legend gradient across the stops", () => {
  assert.equal(speedRatio(-3, 10), 0);
  assert.equal(speedRatio(5, 10), 0.5);
  assert.equal(speedRatio(20, 10), 1);
  assert.equal(speedRatio(5, 0), 0);
  assert.equal(speedRatio(5, Number.NaN), 0);
  assert.equal(colorForRatio(Number.NaN), SPEED_STOPS[0].color);
  assert.equal(colorForRatio(-1), SPEED_STOPS[0].color);
  assert.equal(colorForRatio(2), SPEED_STOPS.at(-1).color);
  for (const stop of SPEED_STOPS)
    assert.equal(colorForRatio(stop.ratio), stop.color);
  const mid = colorForRatio(0.5);
  assert.notEqual(mid, SPEED_STOPS[1].color);
  assert.notEqual(mid, SPEED_STOPS[2].color);
  assert.match(speedGradientCss, /linear-gradient\(to right,/);
  for (const stop of SPEED_STOPS)
    assert(speedGradientCss.includes(hexColor(stop.color)));
  assert.equal(formatSpeed(3.5), "3.5");
  assert.equal(formatSpeed(0.123456), "0.1235");
});
