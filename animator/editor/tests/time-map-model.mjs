// node --experimental-strip-types --test tests/time-map-model.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_TIME_MAP_SPEED,
  MIN_TIME_MAP_SPEED,
  segmentTimeMap,
} from "../src/timeMap.ts";

const points = (map) =>
  map.points.map((point) => [point.playback_s, point.source_s]);

const close = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) < 1e-12, message ?? `${actual} != ${expected}`);

test("a middle segment plays faster and the remainder keeps the clip endpoint", () => {
  assert.deepEqual(points(segmentTimeMap(2, 0.5, 1.5, 2)), [
    [0, 0],
    [0.5, 0.5],
    [1, 1.5],
    [2, 2],
  ]);
  // The selected source segment takes half the playback time, and the tail
  // stretches over the rest.
  const map = segmentTimeMap(2, 0.5, 1.5, 2);
  const segment = map.points.find((point) => point.source_s === 1.5);
  assert.equal(segment.playback_s, 1);
  const tail = map.points.at(-1);
  assert.deepEqual([tail.playback_s, tail.source_s], [2, 2]);
});

test("a segment from zero maps only its endpoints and keeps the tail", () => {
  assert.deepEqual(points(segmentTimeMap(2, 0, 1, 2)), [
    [0, 0],
    [0.5, 1],
    [2, 2],
  ]);
});

test("a segment ending at the clip end retimes the earlier content", () => {
  assert.deepEqual(points(segmentTimeMap(2, 1, 2, 2)), [
    [0, 0],
    [1.5, 1],
    [2, 2],
  ]);
  // Authored 1..2s now plays during the last half second.
  close(
    (2 - 1) / (2 - 1.5),
    2,
    "selected segment should play at the requested speed",
  );
});

test("1x is the identity map and slow segments shorten the tail", () => {
  assert.deepEqual(points(segmentTimeMap(2, 0.5, 1.5, 1)), [
    [0, 0],
    [0.5, 0.5],
    [1.5, 1.5],
    [2, 2],
  ]);
  assert.deepEqual(points(segmentTimeMap(2, 0.5, 1, 0.5)), [
    [0, 0],
    [0.5, 0.5],
    [1.5, 1],
    [2, 2],
  ]);
});

test("invalid ranges and speeds are rejected without producing a map", () => {
  const cases = [
    [0, 0, 1, 1],
    [2, 1.5, 1, 1],
    [2, -0.1, 1, 1],
    [2, 0, 2.1, 1],
    [2, 0, 1, 0],
    [2, 0, 1, Number.NaN],
    [2, 0, 1, MIN_TIME_MAP_SPEED / 2],
    [2, 0, 1, MAX_TIME_MAP_SPEED * 2],
  ];
  for (const [duration, start, end, speed] of cases)
    assert.throws(() => segmentTimeMap(duration, start, end, speed));
});

test("a segment that cannot fit in the fixed duration is rejected", () => {
  assert.throws(
    () => segmentTimeMap(2, 0.1, 2, 0.1),
    /more playback time/,
  );
  assert.throws(
    () => segmentTimeMap(2, 0.5, 1.5, 0.4),
    /more playback time/,
  );
  assert.throws(
    () => segmentTimeMap(2, 0, 2, 2),
    /new duration/,
  );
});
