// node --experimental-strip-types --test tests/review-export-progress.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  countUncachedTextureReads,
  createReviewProgressTracker,
  planReviewWork,
  selectReviewClipFacts,
} from "../src/review/exportProgress.ts";
import { createClipSampling } from "../../review/builder/camera.mjs";
import { createCameraProgressPacer } from "../src/review/progressPacing.ts";

test("work plan sums only executed stages with exact documented units", () => {
  const full = planReviewWork({
    textureCount: 3,
    uncachedTextureReads: 2,
    payloadCount: 7,
    assetUnits: 5,
    cameraSamples: 40,
  });
  assert.deepEqual(
    {
      collectUnits: full.collectUnits,
      assetUnits: full.assetUnits,
      estimateUnits: full.estimateUnits,
      cameraSamples: full.cameraSamples,
      deckUnits: full.deckUnits,
      assembleUnits: full.assembleUnits,
      htmlUnits: full.htmlUnits,
      totalUnits: full.totalUnits,
    },
    {
      collectUnits: 6,
      assetUnits: 5,
      estimateUnits: 1,
      cameraSamples: 40,
      deckUnits: 8,
      assembleUnits: 7,
      htmlUnits: 1,
      totalUnits: 68,
    },
  );

  const absentStages = planReviewWork({
    textureCount: 0,
    uncachedTextureReads: 0,
    payloadCount: 1,
    assetUnits: 0,
    cameraSamples: 0,
  });
  assert.deepEqual(
    {
      collectUnits: absentStages.collectUnits,
      assetUnits: absentStages.assetUnits,
      estimateUnits: absentStages.estimateUnits,
      cameraSamples: absentStages.cameraSamples,
      deckUnits: absentStages.deckUnits,
      assembleUnits: absentStages.assembleUnits,
      htmlUnits: absentStages.htmlUnits,
      totalUnits: absentStages.totalUnits,
    },
    {
      collectUnits: 1,
      assetUnits: 0,
      estimateUnits: 1,
      cameraSamples: 0,
      deckUnits: 2,
      assembleUnits: 1,
      htmlUnits: 1,
      totalUnits: 6,
    },
  );
  assert.throws(
    () =>
      planReviewWork({
        textureCount: -1,
        uncachedTextureReads: 0,
        payloadCount: 1,
        assetUnits: 0,
        cameraSamples: 0,
      }),
    RangeError,
  );
});

test("tracker is monotonic completed/total and only finish reaches 1", () => {
  const plan = planReviewWork({
    textureCount: 2,
    uncachedTextureReads: 1,
    payloadCount: 4,
    assetUnits: 2,
    cameraSamples: 5,
  });
  assert.equal(plan.totalUnits, 22);
  const events = [];
  const tracker = createReviewProgressTracker({
    plan,
    emit: (fraction, update) => events.push({ fraction, ...update }),
  });

  for (let i = 0; i < 4; i += 1) {
    tracker.advance("collect", 1, plan.collectUnits, "collect-steps");
  }
  assert.equal(events.at(-1).completedUnits, 4);
  assert.equal(events.at(-1).fraction, 4 / 22);

  tracker.advance("assets", 1, 2, "runtime-steps");
  tracker.advance("assets", 1, 2, "runtime-steps");
  tracker.advance("estimate", 1, 1, "budget-checks");
  assert.equal(tracker.completedUnits, 7);

  const startCount = events.length;
  tracker.progressTo("camera", 0, 5, "camera-samples");
  assert.equal(tracker.completedUnits, 7, "entering a phase does not advance units");
  assert.equal(events.length, startCount + 1);
  assert.equal(events.at(-1).phase, "camera");
  assert.equal(events.at(-1).fraction, 7 / 22);

  tracker.progressTo("camera", 2, 5, "camera-samples");
  assert.equal(events.at(-1).completedUnits, 9);
  tracker.progressTo("camera", 5, 5, "camera-samples");
  assert.equal(tracker.completedUnits, 12);
  const afterCamera = events.length;
  tracker.progressTo("camera", 3, 5, "camera-samples");
  assert.equal(tracker.completedUnits, 12, "camera progress never moves backwards");
  assert.equal(events.length, afterCamera);

  for (let i = 0; i < 5; i += 1) tracker.advance("deck", 1, 5, "deck-steps");
  for (let i = 0; i < 4; i += 1) tracker.advance("assemble", 1, 4, "payloads");
  assert.equal(tracker.completedUnits, 21);
  assert.equal(tracker.completedUnits, plan.totalUnits - 1);
  assert.ok(events.every((event) => event.fraction < 1));
  assert.ok(events.every((event, index) => index === 0 || event.fraction >= events[index - 1].fraction));

  tracker.finish("done", 1, "html-steps");
  const last = events.at(-1);
  assert.equal(last.phase, "done");
  assert.equal(last.fraction, 1);
  assert.equal(last.completedUnits, plan.totalUnits);
  assert.equal(last.phaseCompleted, 1);
  assert.equal(last.phaseTotal, 1);
  const afterFinish = events.length;
  assert.throws(() => tracker.advance("deck", 1, 5, "deck-steps"), /finished/);
  assert.equal(events.length, afterFinish);
});

test("pacer flush emits the pending update without yielding and keeps abort checks", async () => {
  let now = 0;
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
  pacer.post(0.2, "first");
  pacer.post(0.4, "latest");
  assert.equal(await pacer.yieldIfDue(), false);
  pacer.flush();
  assert.deepEqual(reported, [[0.4, "latest"]]);
  assert.equal(yields, 0);
  pacer.flush();
  assert.equal(reported.length, 1);

  const abort = new Error("aborted");
  let checks = 0;
  const aborted = createCameraProgressPacer({
    report: () => {},
    yieldTask: async () => {},
    checkAbort: () => {
      checks += 1;
      throw abort;
    },
    now: () => now,
  });
  aborted.post(0.1, "pending");
  assert.throws(() => aborted.flush(), abort);
  assert.equal(checks, 1);
});

test("duplicate File assets without a cache count both reads; cache reuse counts one or zero", () => {
  const file = {};
  assert.equal(
    countUncachedTextureReads(["a", "b"], () => file, null),
    2,
    "without a cache the source reads the same File again",
  );
  assert.equal(
    countUncachedTextureReads(["a", "b"], () => file, { get: () => undefined }),
    1,
    "an empty export cache is populated by the first read",
  );
  assert.equal(
    countUncachedTextureReads(["a", "b"], () => file, { get: () => new Uint8Array([1]) }),
    0,
    "preflight cache hits skip both reads",
  );
});

test("advance clamps phase completion to phaseTotal and never inflates completed units", () => {
  const plan = planReviewWork({
    textureCount: 2,
    uncachedTextureReads: 0,
    payloadCount: 2,
    assetUnits: 0,
    cameraSamples: 0,
  });
  const events = [];
  const tracker = createReviewProgressTracker({
    plan,
    emit: (fraction, update) => events.push({ fraction, ...update }),
  });
  tracker.advance("collect", 3, plan.collectUnits, "collect-steps");
  tracker.advance("collect", 2, plan.collectUnits, "collect-steps");
  assert.equal(tracker.completedUnits, plan.collectUnits);
  assert.equal(events.at(-1).phaseCompleted, plan.collectUnits);
  assert.equal(events.at(-1).phaseCompleted, events.at(-1).phaseTotal);
  assert.ok(events.every((event) => event.phaseCompleted <= event.phaseTotal));
});

test("camera sample planning applies normalized clip overrides such as looping", () => {
  const raw = [{ id: "clip", label: "Clip", durationMs: 20.001, holdMs: 0, looping: true, still: false }];
  const looping = selectReviewClipFacts(raw, [{ id: "clip", looping: true }]);
  const oneShot = selectReviewClipFacts(raw, [{ id: "clip", looping: false, label: "One shot", holdMs: 250 }]);
  assert.deepEqual(oneShot, [
    { id: "clip", label: "One shot", durationMs: 20.001, holdMs: 250, looping: false, still: false },
  ]);
  assert.equal(createClipSampling(looping[0], 20).count, 2);
  assert.equal(createClipSampling(oneShot[0], 20).count, 3);
});
