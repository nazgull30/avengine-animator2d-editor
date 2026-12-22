// node --experimental-strip-types --test tests/review-progress-pacing.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CAMERA_PROGRESS_YIELD_INTERVAL_MS,
  createCameraProgressPacer,
} from "../src/review/progressPacing.ts";

test("camera yields wait for elapsed work and flush only the latest update", async () => {
  assert.ok(
    CAMERA_PROGRESS_YIELD_INTERVAL_MS >= 80 && CAMERA_PROGRESS_YIELD_INTERVAL_MS <= 120,
    `default interval ${CAMERA_PROGRESS_YIELD_INTERVAL_MS}ms should stay within 80-120ms`,
  );
  let now = 1000;
  const reported = [];
  let yields = 0;
  const pacer = createCameraProgressPacer({
    report: (fraction, update) => reported.push([fraction, update]),
    yieldTask: async () => {
      yields += 1;
    },
    checkAbort: () => {},
    now: () => now,
  });

  pacer.post(0.23, "first");
  pacer.post(0.31, "latest");
  assert.equal(await pacer.yieldIfDue(), false);
  assert.deepEqual(reported, []);
  assert.equal(yields, 0);

  now += 99;
  pacer.post(0.4, "newer");
  assert.equal(await pacer.yieldIfDue(), false);
  assert.deepEqual(reported, []);

  now += 1;
  assert.equal(await pacer.yieldIfDue(), true);
  assert.deepEqual(reported, [[0.4, "newer"]]);
  assert.equal(yields, 1);

  // The clock restarts when the browser resumes after the yield.
  now += 99;
  pacer.post(0.5, "after");
  assert.equal(await pacer.yieldIfDue(), false);
  assert.deepEqual(reported, [[0.4, "newer"]]);
});

test("resume time is measured after the yield settles and phase boundaries reset pending progress", async () => {
  let now = 2000;
  const reported = [];
  const yields = [];
  const pacer = createCameraProgressPacer({
    report: (fraction, update) => reported.push([fraction, update]),
    yieldTask: async () => {
      yields.push(now);
      now += 250;
    },
    checkAbort: () => {},
    now: () => now,
  });

  pacer.post(0.3, "before-yield");
  now += 100;
  assert.equal(await pacer.yieldIfDue(), true);
  assert.deepEqual(yields, [2100]);
  assert.deepEqual(reported, [[0.3, "before-yield"]]);

  now += 99;
  pacer.post(0.4, "too-early");
  assert.equal(await pacer.yieldIfDue(), false);
  assert.deepEqual(reported, [[0.3, "before-yield"]]);

  // A phase boundary yields itself, drops unpainted camera work and resets the clock.
  pacer.post(0.45, "unpainted");
  pacer.markResumed();
  now += 100;
  assert.equal(await pacer.yieldIfDue(), true);
  assert.deepEqual(reported, [[0.3, "before-yield"]]);
  assert.equal(yields.length, 2);
});

test("abort is checked even when no camera yield is due", async () => {
  let now = 3000;
  let yields = 0;
  let reported = 0;
  const abort = new Error("aborted");
  const pacer = createCameraProgressPacer({
    report: () => {
      reported += 1;
    },
    yieldTask: async () => {
      yields += 1;
    },
    checkAbort: () => {
      throw abort;
    },
    now: () => now,
  });

  pacer.post(0.2, "pending");
  await assert.rejects(pacer.yieldIfDue(), abort);
  assert.equal(yields, 0);
  assert.equal(reported, 0);

  now += 100;
  await assert.rejects(pacer.yieldIfDue(), abort);
  assert.equal(yields, 0);
  assert.equal(reported, 0);
});
