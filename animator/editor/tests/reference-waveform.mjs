// node --experimental-strip-types --test tests/reference-waveform.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { guideTime } from "../src/audio/reference.ts";
import {
  editorTimeOf,
  sourceWindows,
  waveColumns,
  wavePeaks,
} from "../src/audio/peaks.ts";

// 3 s at 1 kHz with unit impulses at 0.5 s, 1.5 s and 2.5 s.
const rate = 1000;
const samples = {
  id: "clip:impulse.wav:3000:1",
  clip: "clip",
  name: "impulse.wav",
  duration_s: 3,
  sample_rate: rate,
  channels: [Float32Array.from({ length: 3000 }, (_, i) =>
    i % 1000 === 500 ? 1 : 0)],
};
const peaks = wavePeaks(samples);
const offsets = { offset_s: 0, speed: 1, loop: true };

function columns(settings, view) {
  return Array.from(waveColumns(peaks, settings, view));
}

// Cluster the loud columns, then report each run's center in editor seconds.
function peaksAt(levels, view) {
  const runs = [];
  let run = [];
  levels.forEach((level, index) => {
    if (level > 0.9) run.push(index);
    else if (run.length) {
      runs.push(run);
      run = [];
    }
  });
  if (run.length) runs.push(run);
  return runs.map((indices) => {
    const center = indices.reduce((sum, index) => sum + index, 0) / indices.length;
    return view.start_s + (center + 0.5) / view.px_per_s;
  });
}

const near = (actual, expected, tolerance = 1e-9) =>
  assert(Math.abs(actual - expected) < tolerance, `${actual} is not ${expected}`);

// Every expected peak must be found once, inside one column of its time.
function aligned(levels, view, expected) {
  const found = peaksAt(levels, view);
  assert.equal(found.length, expected.length, `${found} is not ${expected}`);
  expected.forEach((time, index) => near(found[index], time, 1 / view.px_per_s));
}

test("peaks keep the impulse position and amplitude", () => {
  assert.equal(peaks.max, 1);
  assert.equal(peaks.id, samples.id);
  assert.equal(peaks.duration_s, 3);
  assert.equal(peaks.bucket_s, 0.016);
});

test("source windows agree with the guide mapping between wraps", () => {
  const settings = { offset_s: 0.25, speed: 2, loop: false };
  const [[from, to]] = sourceWindows(1, 0.5, 3, settings);
  near(from, guideTime(1, 3, settings));
  near(to, guideTime(1.5, 3, settings));
  assert.equal(sourceWindows(2.5, 0.5, 3, settings).length, 0);
  const [[clamped]] = sourceWindows(1.2, 0.5, 3, settings);
  near(clamped, guideTime(1.2, 3, settings));
  assert.equal(sourceWindows(1.2, 0.5, 3, settings)[0][1], 3);
});

test("a loop splits one column span at the source end", () => {
  const settings = { offset_s: 0, speed: 1, loop: true };
  const windows = sourceWindows(2.9, 0.4, 3, settings);
  assert.equal(windows.length, 2);
  near(windows[0][0], 2.9);
  near(windows[0][1], 3);
  near(windows[1][0], 0);
  near(windows[1][1], 0.3);
});

test("offset and speed move the peaks on the editor timeline", () => {
  const view = { start_s: 0, px_per_s: 100, count: 200 };
  aligned(columns(offsets, view), view, [0.5, 1.5]);
  aligned(columns({ offset_s: 0.25, speed: 2, loop: false }, view), view,
    [0.125, 0.625, 1.125]);
});

test("looping repeats the source inside the clip and clamping goes silent", () => {
  const view = { start_s: 0, px_per_s: 100, count: 200 };
  aligned(columns({ offset_s: 0.25, speed: 2, loop: true }, view), view,
    [0.125, 0.625, 1.125, 1.625]);
  aligned(columns({ offset_s: 0.25, speed: 2, loop: false }, view), view,
    [0.125, 0.625, 1.125]);
  const early = columns({ offset_s: -1, speed: 1, loop: false }, { ...view, count: 100 });
  assert.equal(early.filter((level) => level > 0).length, 0);
  aligned(columns({ offset_s: -1, speed: 1, loop: true }, view), view, [0.5, 1.5]);
});

test("a scrolled window keeps the same editor-time scale", () => {
  const view = { start_s: 1.6, px_per_s: 400, count: 320 };
  aligned(columns({ offset_s: 0.25, speed: 2, loop: true }, view), view,
    [1.625, 2.125]);
});

test("the inverse mapping lands on the first cycle only", () => {
  const settings = { offset_s: 0.25, speed: 2, loop: true };
  near(editorTimeOf(2.5, settings, 3), 1.125);
  near(editorTimeOf(0.5, settings, 3), 0.125);
  near(editorTimeOf(2.5, { ...settings, loop: false }, 3), 1.125);
  near(editorTimeOf(0, { ...settings, loop: false, offset_s: 1 }, 3), -0.5);
  assert.equal(editorTimeOf(0, { ...settings, speed: 0 }, 3), undefined);
});
