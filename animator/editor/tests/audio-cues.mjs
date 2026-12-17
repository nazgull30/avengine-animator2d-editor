// node --experimental-strip-types --test tests/audio-cues.mjs
import assert from "node:assert/strict";
import test from "node:test";
import {
  addCue, cueAtPlayhead, cueMarks, cueOccurrences, cueTime, maxCueOccurrences, maxCues,
  removeCue,
} from "../src/audio/cues.ts";
import { guideTime } from "../src/audio/reference.ts";
import { waveColumns, wavePeaks } from "../src/audio/peaks.ts";

// 3 s at 1 kHz with unit impulses at 0.5 s, 1.5 s and 2.5 s.
const samples = {
  id: "clip:impulse.wav:3000:1",
  clip: "clip",
  name: "impulse.wav",
  duration_s: 3,
  sample_rate: 1000,
  channels: [Float32Array.from({ length: 3000 }, (_, i) => (i % 1000 === 500 ? 1 : 0))],
};
const peaks = wavePeaks(samples);
const plain = { offset_s: 0, speed: 1, loop: true };
const near = (actual, expected, tolerance = 1e-9) =>
  assert(Math.abs(actual - expected) < tolerance, `${actual} is not ${expected}`);

test("markers sit where the sound is heard at the current offset and speed", () => {
  assert.deepEqual(cueOccurrences(0.5, plain, 3, 2), [0.5]);
  // offset 0.25 starts later in the sound, speed 2 halves every editor second
  const fast = { offset_s: 0.25, speed: 2, loop: true };
  near(cueOccurrences(0.5, fast, 3, 2)[0], 0.125);
  // 1.5 s of the sound is heard 0.625 s into the clip, not at 1.5 s.
  near(cueOccurrences(1.5, fast, 3, 2)[0], 0.625);
  // the second cycle of the loop is one source period later in editor time
  const twice = cueOccurrences(0.5, fast, 3, 3.2);
  assert.equal(twice.length, 3);
  near(twice[1] - twice[0], 1.5);
  near(twice[2] - twice[0], 3);
});

test("a clamped lead-in hears nothing and a loop fills it with the wrapped end", () => {
  const late = { offset_s: 1, speed: 1, loop: false };
  assert.deepEqual(cueOccurrences(0.1, late, 3, 2), []);
  near(cueOccurrences(0.5, { offset_s: -1, speed: 1, loop: false }, 3, 2)[0], 1.5);
  // A positive offset hides the first cycle; the loop replays it at 2.5 s.
  near(cueOccurrences(0.5, { offset_s: 1, speed: 1, loop: true }, 3, 3)[0], 2.5);
});

test("an unwrapped hit outside the sound has no editor time", () => {
  const beyond = { offset_s: 4, speed: 1, loop: false };
  assert.deepEqual(cueOccurrences(0.5, beyond, 3, 2), []);
});

test("marker occurrences agree with the columns the strip draws", () => {
  const settings = { offset_s: 0.25, speed: 2, loop: true };
  const view = { start_s: 0, px_per_s: 100, count: 200 };
  const levels = Array.from(waveColumns(peaks, settings, view));
  const loud = levels.flatMap((level, index) => (level > 0.9 ? [index + 0.5] : []));
  // Every impulse of the 3 s sound crosses the 2 s strip once, so the drawn
  // peaks and the marker occurrences name the same editor seconds.
  const marks = [0.5, 1.5, 2.5].flatMap((source_s) =>
    cueOccurrences(source_s, settings, 3, 2));
  assert.equal(loud.length, marks.length);
  marks.sort((a, b) => a - b).forEach((time_s, index) => {
    near(loud[index] / view.px_per_s, time_s, 1 / view.px_per_s);
  });
});

test("a marker's playhead source is the same mapping the transport uses", () => {
  const settings = { offset_s: 0.25, speed: 2, loop: true };
  assert.equal(cueAtPlayhead(1.2, settings, 3), guideTime(1.2, 3, settings));
});

test("markers are added in source order and a repeat of one hit is refused", () => {
  const one = addCue([], 0.5);
  assert.deepEqual(one, [0.5]);
  assert.deepEqual(addCue(one, 0.25), [0.25, 0.5]);
  assert.throws(() => addCue(one, 0.5), /already sits at 0.5 s/);
  assert.throws(() => addCue(one, -1), /not over any part/);
  const full = Array.from({ length: maxCues }, (_, index) => 0.5 + index);
  assert.throws(() => addCue(full, 99), /remove one first/);
});

test("removing one marker leaves the others and their order untouched", () => {
  assert.deepEqual(removeCue([0.25, 0.5, 1.5], 0.5), [0.25, 1.5]);
  assert.deepEqual(removeCue([0.5], 0.5), []);
});

test("a selected repetition resolves to its own editor time", () => {
  const fast = { offset_s: 0.25, speed: 2, loop: true };
  near(cueTime({ source_s: 0.5, cycle: 0 }, fast, 3, 2), 0.125);
  near(cueTime({ source_s: 0.5, cycle: 1 }, fast, 3, 2), 1.625);
  assert.equal(cueTime({ source_s: 0.5, cycle: 2 }, fast, 3, 2), undefined);
});

test("the strip draws only visible repetitions and never stacks them", () => {
  const fast = { offset_s: 0.25, speed: 1, loop: true };
  // A 3 s sound with speed 1 repeats every 3 editor seconds.
  const drawn = cueMarks({
    cues: [0.5], settings: fast, duration_s: 3, clip_s: 10,
    from_s: 0, to_s: 3.1, min_gap_s: 0.1,
  });
  assert.deepEqual(drawn.map((mark) => mark.time_s), [0.25]);
  // Faster than the gap: only the first repetition of the window is kept.
  const dense = cueMarks({
    cues: [0.5], settings: { offset_s: 0, speed: 100, loop: true }, duration_s: 3, clip_s: 10,
    from_s: 0, to_s: 10, min_gap_s: 0.5,
  });
  // The occurrence cap bounds a loop that repeats 33 times a second.
  assert(dense.length * 0.5 <= 10, `kept ${dense.length} marks`);
  assert(dense.length > 8, `kept ${dense.length} marks`);
  assert(dense.every((mark, index) => index === 0 || mark.time_s - dense[index - 1].time_s >= 0.5));
  // A selected repetition is kept even when the window has scrolled past it.
  const apart = cueMarks({
    cues: [0.5], settings: fast, duration_s: 3, clip_s: 10,
    from_s: 5, to_s: 6, min_gap_s: 0.1, pick: { source_s: 0.5, cycle: 0 },
  });
  assert.deepEqual(apart.map((mark) => mark.time_s), [0.25]);
  const near_ = cueMarks({
    cues: [0.5], settings: fast, duration_s: 3, clip_s: 10,
    from_s: 3, to_s: 4, min_gap_s: 0.1, pick: { source_s: 0.5, cycle: 0 },
  });
  assert.deepEqual(near_.map((mark) => mark.time_s), [0.25, 3.25]);
});

test("a marker map stays bounded when a loop repeats very fast", () => {
  const many = cueOccurrences(0.5, { offset_s: 0, speed: 100, loop: true }, 3, 1000);
  assert.equal(many.length, maxCueOccurrences);
});
