// node --experimental-strip-types --test tests/fit-sample.mjs
//
// A whole-clip fit samples the live clip a fixed number of times, so the work
// stays bounded for a clip of any length and the sampled times always include
// the pose on screen.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FIT_SAMPLE_INTERVALS, fitSampleTimes } from "../src/fitSample.ts";

test("a whole-clip fit samples a bounded number of frames", () => {
  const short = fitSampleTimes(1, 0.4);
  const long = fitSampleTimes(60 * 60, 1234.5);
  const bound = FIT_SAMPLE_INTERVALS + 2;
  assert.ok(short.length <= bound, `${short.length} samples for a one second clip`);
  assert.ok(long.length <= bound, `${long.length} samples for an hour long clip`);
  // The current frame is added only when it is not already one of the even
  // frames, so both clips cost the same fixed work.
  assert.equal(long.length, short.length);
  assert.ok(short.includes(0.4));
  assert.equal(short[0], 0);
  assert.equal(short.at(-1), 1);
  assert.equal(long[0], 0);
  assert.equal(long.at(-1), 3600);
});

test("a whole-clip fit is sorted, unique and safe without a duration", () => {
  const times = fitSampleTimes(2, 1.2);
  assert.deepEqual([...times].sort((a, b) => a - b), times);
  assert.equal(new Set(times).size, times.length);
  assert.equal(times.at(-1), 2);
  assert.deepEqual(fitSampleTimes(0, 5), [0]);
  assert.deepEqual(fitSampleTimes(Number.NaN, 5), [0]);
  assert.deepEqual(fitSampleTimes(Number.NEGATIVE_INFINITY, 0), [0]);
  assert.deepEqual(fitSampleTimes(1, -3)[0], 0);
});
