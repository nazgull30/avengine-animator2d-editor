// Data-only acceptance for the rehearsal clock (transition sequences and the
// synchronized side-by-side comparison). No browser, no images, no document
// mutation: the test loads the real WASM animator package in Node, wraps it in a
// counting sampler, and drives the pure clock source that ships with the editor.
//
//   node --test tests/rehearsal-clock.mjs
//
// The clock is transpiled in-process, so the assertions cover the shipped
// source rather than a copy.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = resolve(editorRoot, "../crates/wasm/pkg");
const source = await readFile(join(editorRoot, "src/rehearsal/clock.ts"), "utf8");
const code = ts.transpileModule(source, {
  fileName: "clock.ts",
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    isolatedModules: true,
  },
}).outputText;
const clock = await import(
  `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
);
const {
  RehearsalError,
  compileSequence,
  frameAt,
  resolveSequenceTime,
  comparePlayhead,
  sampleComparison,
} = clock;

// ---- real runtime ----------------------------------------------------------

const glue = await import(join(pkgDir, "avengine_animator_wasm.js"));
glue.initSync({
  module: new WebAssembly.Module(
    await readFile(join(pkgDir, "avengine_animator_wasm_bg.wasm")),
  ),
});

const demo = JSON.parse(
  await readFile(join(editorRoot, "demo/orbit.json"), "utf8"),
);
const TRACK_NODE = demo.clips[0].transform_tracks[0].node;
const SKIN = demo.skins[0].id;

/** Clone the demo clip into a linear rotation track with an exact duration. */
function makeClip(id, duration_s, looping, rotations) {
  return {
    ...demo.clips[0],
    id,
    name: id,
    duration_s,
    looping,
    transform_tracks: [
      {
        ...demo.clips[0].transform_tracks[0],
        rotation: rotations.map((value, time_s) => ({
          value,
          time_s,
          interpolation: { mode: "linear" },
        })),
      },
    ],
  };
}

const CLIPS = [
  makeClip("A", 2, false, [0.2, 0.2]),
  makeClip("B", 2, false, [0.8, 0.6]),
  makeClip("C", 1, true, [0, 1]),
];

function rotationOf(sample, node = TRACK_NODE) {
  return sample.nodes.find((entry) => entry.id === node).local.rotation_rad;
}

/**
 * Real WASM sampler. Records every request so the test can prove the clock
 * makes exactly one read-only call per frame and never oversamples.
 */
function createSession(clips = CLIPS) {
  const animator = new glue.Animator();
  const loaded = JSON.parse(
    animator.load_json(JSON.stringify({ ...demo, clips })),
  );
  assert.equal(loaded.ok, true, "demo document must load");
  assert.equal(loaded.revision, 0);
  const calls = { sample: [], crossfade: [] };
  const decode = (envelope, what) => {
    const response = JSON.parse(envelope);
    assert.equal(response.ok, true, `${what} failed: ${envelope.slice(0, 200)}`);
    assert.equal(
      response.revision,
      animator.revision(),
      `${what} reported an unexpected revision`,
    );
    return response;
  };
  const session = {
    sample(request) {
      calls.sample.push({ ...request });
      return decode(
        animator.sample_json(JSON.stringify(request)),
        "sample",
      ).sample;
    },
    crossfade(request) {
      calls.crossfade.push({ ...request });
      return decode(
        animator.crossfade_json(JSON.stringify(request)),
        "crossfade",
      );
    },
  };
  return { animator, session, calls };
}

const STAGE = { pose: null, skin: SKIN };

function codeOf(fn) {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof RehearsalError, `expected RehearsalError, got ${error}`);
    return error.code;
  }
  return assert.fail("expected a RehearsalError");
}

// ---- compilation -----------------------------------------------------------

test("compiles ordered entries, repeats and clamped boundary fades", () => {
  const sequence = compileSequence(
    [
      { clip: "A", duration_s: 1 },
      { clip: "B", duration_s: 0.2, fade_in_s: 2 },
      { clip: "A", duration_s: 0.5, fade_in_s: 2, easing: "smooth" },
      { clip: "A", duration_s: 3, fade_in_s: 0.5 },
    ],
    { looping: false },
  );
  assert.deepEqual(sequence.starts_s, [0, 1, 1.2, 1.7]);
  assert.equal(sequence.duration_s, 4.7);
  assert.equal(sequence.looping, false);
  // Entry order and repeats survive compilation.
  assert.deepEqual(
    sequence.entries.map((entry) => entry.clip),
    ["A", "B", "A", "A"],
  );
  assert.equal(sequence.boundaries.length, 3);
  assert.deepEqual(
    sequence.boundaries.map((boundary) => boundary.requested_s),
    [2, 2, 0.5],
  );
  // A fade may not outlive either adjacent slot, so a 2 s request becomes the
  // shorter slot: that is the clamp that keeps three clips from mixing.
  assert.equal(sequence.boundaries[0].fade_s, 0.2);
  assert.deepEqual(sequence.boundaries[0].limited_by, [
    "outgoing-entry",
    "incoming-entry",
  ]);
  assert.equal(sequence.boundaries[1].fade_s, 0.2);
  assert.deepEqual(sequence.boundaries[1].limited_by, [
    "outgoing-entry",
    "incoming-entry",
  ]);
  assert.equal(sequence.boundaries[1].easing, "smooth");
  assert.equal(sequence.boundaries[2].fade_s, 0.5);
  assert.deepEqual(sequence.boundaries[2].limited_by, []);
  // No two fade regions overlap anywhere on the timeline.
  for (let first = 0; first < sequence.boundaries.length; first += 1) {
    for (let second = first + 1; second < sequence.boundaries.length; second += 1) {
      const a = sequence.boundaries[first];
      const b = sequence.boundaries[second];
      assert.ok(
        a.at_s + a.fade_s <= b.at_s || b.at_s + b.fade_s <= a.at_s,
        `fade regions ${first} and ${second} overlap`,
      );
    }
  }
});

test("rejects malformed entries before any sampling", () => {
  assert.equal(codeOf(() => compileSequence([])), "empty-sequence");
  assert.equal(
    codeOf(() => compileSequence([{ clip: "A", duration_s: 0 }])),
    "invalid-duration",
  );
  assert.equal(
    codeOf(() => compileSequence([{ clip: "A", duration_s: Number.NaN }])),
    "invalid-duration",
  );
  assert.equal(
    codeOf(() =>
      compileSequence([{ clip: "A", duration_s: 1, fade_in_s: 0.5 }]),
    ),
    "first-entry-fade",
  );
  assert.equal(
    codeOf(() => compileSequence([{ clip: "A", duration_s: 1, fade_in_s: -1 }])),
    "invalid-fade",
  );
  assert.equal(
    codeOf(() =>
      compileSequence([
        { clip: "A", duration_s: 1 },
        { clip: "B", duration_s: 1, easing: "ease-in-out" },
      ]),
    ),
    "invalid-easing",
  );
  assert.equal(codeOf(() => compileSequence([{ clip: "", duration_s: 1 }])), "invalid-clip");
});

// ---- sequence frames -------------------------------------------------------

test("a cut resolves to exactly one sample at the incoming local time", () => {
  const { session, calls } = createSession();
  const sequence = compileSequence([
    { clip: "A", duration_s: 2 },
    { clip: "B", duration_s: 2 },
  ]);
  const frame = frameAt(sequence, 2.5, STAGE, session);
  assert.equal(calls.sample.length, 1);
  assert.equal(calls.crossfade.length, 0);
  assert.equal(frame.boundary, null);
  assert.equal(frame.blend, 0);
  assert.equal(frame.layers.length, 1);
  assert.equal(frame.layers[0].index, 1);
  assert.equal(frame.layers[0].clip, "B");
  assert.equal(frame.layers[0].local_time_s, 0.5);
  assert.equal(frame.layers[0].weight, 1);
  assert.equal(calls.sample[0].clip, "B");
  assert.equal(calls.sample[0].time_s, 0.5);
  assert.equal(frame.sample.time_s, 0.5);
  // The very last instant before the cut is still the outgoing clip.
  const before = frameAt(sequence, 1.999, STAGE, session);
  assert.equal(before.layers[0].clip, "A");
});

test("a fade inside the boundary blends two clips at their real local times", () => {
  const { session, calls } = createSession();
  const sequence = compileSequence([
    { clip: "A", duration_s: 2 },
    { clip: "B", duration_s: 2, fade_in_s: 1 },
  ]);
  // Boundary at 2 s, fade over [2, 3]: the midpoint is 2.5 s.
  const frame = frameAt(sequence, 2.5, STAGE, session);
  assert.equal(calls.sample.length, 0);
  assert.equal(calls.crossfade.length, 1);
  assert.equal(frame.boundary, 0);
  assert.equal(frame.blend, 0.5);
  assert.equal(frame.layers.length, 2);
  assert.deepEqual(frame.layers[0], {
    index: 0,
    clip: "A",
    local_time_s: 2.5,
    weight: 0.5,
  });
  assert.deepEqual(frame.layers[1], {
    index: 1,
    clip: "B",
    local_time_s: 0.5,
    weight: 0.5,
  });
  // The request reaching the runtime is the documented crossfade seam.
  const request = calls.crossfade[0];
  assert.deepEqual(
    {
      from_clip: request.from_clip,
      from_time_s: request.from_time_s,
      to_clip: request.to_clip,
      to_time_s: request.to_time_s,
      blend: request.blend,
      skin: request.skin,
      discrete_policy: request.discrete_policy,
    },
    {
      from_clip: "A",
      from_time_s: 2.5,
      to_clip: "B",
      to_time_s: 0.5,
      blend: 0.5,
      skin: SKIN,
      discrete_policy: "topmost_active_layer",
    },
  );
  // Real transition, not a cut: the midpoint is the average of the two clips
  // sampled at those exact local times.
  const outgoing = session.sample({ clip: "A", pose: null, skin: SKIN, time_s: 2.5 });
  const incoming = session.sample({ clip: "B", pose: null, skin: SKIN, time_s: 0.5 });
  assert.ok(
    Math.abs(rotationOf(outgoing) - rotationOf(incoming)) > 0.1,
    "the two clips must differ for the transition to be observable",
  );
  assert.ok(
    Math.abs(
      rotationOf(frame.sample) - (rotationOf(outgoing) + rotationOf(incoming)) / 2,
    ) < 1e-12,
    "a 0.5 blend is the exact midpoint of the two local samples",
  );
  // The fade endpoints are pure clips and never pay for a mix call.
  const before = frameAt(sequence, 2, STAGE, session);
  assert.equal(before.blend, 0);
  assert.equal(before.layers.length, 1);
  assert.equal(before.layers[0].clip, "A");
  assert.equal(before.layers[0].local_time_s, 2);
  const after = frameAt(sequence, 3, STAGE, session);
  assert.equal(after.layers.length, 1);
  assert.equal(after.layers[0].clip, "B");
  assert.equal(after.layers[0].local_time_s, 1);
  assert.equal(calls.crossfade.length, 1);
});

test("smooth easing reshapes the blend but keeps the exact endpoints", () => {
  const linear = compileSequence([
    { clip: "A", duration_s: 2 },
    { clip: "B", duration_s: 2, fade_in_s: 1 },
  ]);
  const smooth = compileSequence([
    { clip: "A", duration_s: 2 },
    { clip: "B", duration_s: 2, fade_in_s: 1, easing: "smooth" },
  ]);
  const { session } = createSession();
  const linearFrame = frameAt(linear, 2.25, STAGE, session);
  const smoothFrame = frameAt(smooth, 2.25, STAGE, session);
  assert.equal(linearFrame.blend, 0.25);
  assert.equal(smoothFrame.blend, 0.15625);
  assert.ok(
    Math.abs(
      rotationOf(smoothFrame.sample) - rotationOf(linearFrame.sample),
    ) > 1e-6,
    "easing must change the rendered sample",
  );
  for (const at of [2, 3]) {
    const a = frameAt(linear, at, STAGE, session);
    const b = frameAt(smooth, at, STAGE, session);
    assert.equal(a.layers.length, 1);
    assert.equal(b.layers.length, 1);
    assert.equal(rotationOf(a.sample), rotationOf(b.sample));
  }
});

test("repeats and clamped fades never mix three clips", () => {
  // B is shorter than both of its neighbours' fade requests: without the clamp
  // the two fade regions would overlap and mix A, B and C at once.
  const sequence = compileSequence([
    { clip: "A", duration_s: 1 },
    { clip: "B", duration_s: 0.2, fade_in_s: 2 },
    { clip: "C", duration_s: 2, fade_in_s: 2 },
    { clip: "A", duration_s: 1, fade_in_s: 0.5 },
  ]);
  const { session, calls } = createSession();
  const step = 1 / 240;
  let twoLayerFrames = 0;
  const seenBoundaries = new Set();
  const sampleBefore = calls.sample.length;
  const crossfadeBefore = calls.crossfade.length;
  for (let index = 0; index <= Math.round(4.2 / step); index += 1) {
    const at = index * step;
    const frame = frameAt(sequence, at, STAGE, session);
    assert.ok(frame.layers.length <= 2, `${at}s mixed ${frame.layers.length} clips`);
    if (frame.layers.length === 2) {
      twoLayerFrames += 1;
      seenBoundaries.add(frame.boundary);
      assert.ok(frame.blend > 0 && frame.blend < 1);
      assert.ok(Math.abs(frame.layers[0].weight + frame.layers[1].weight - 1) < 1e-12);
      assert.notEqual(frame.layers[0].clip + frame.layers[0].index, frame.layers[1].clip + frame.layers[1].index);
    }
  }
  assert.ok(twoLayerFrames > 0, "the sweep must exercise at least one fade");
  assert.deepEqual([...seenBoundaries].sort(), [0, 1, 2]);
  // Exactly one read-only call per frame: a crossfade inside a fade, a sample
  // everywhere else.
  const sampleCalls = calls.sample.length - sampleBefore;
  const crossfadeCalls = calls.crossfade.length - crossfadeBefore;
  assert.equal(sampleCalls + crossfadeCalls, Math.round(4.2 / step) + 1);
  assert.ok(crossfadeCalls > 0 && sampleCalls > 0);
});

// ---- endpoints, loops and seeks -------------------------------------------

test("loop and clamp endpoints are exact in both directions", () => {
  const cut = compileSequence([
    { clip: "A", duration_s: 1 },
    { clip: "B", duration_s: 1 },
  ]);
  assert.deepEqual(resolveSequenceTime(cut, -3), { time_s: 0, wrapped: false });
  assert.deepEqual(resolveSequenceTime(cut, 0), { time_s: 0, wrapped: false });
  assert.deepEqual(resolveSequenceTime(cut, 1), { time_s: 1, wrapped: false });
  assert.deepEqual(resolveSequenceTime(cut, 2), { time_s: 2, wrapped: false });
  assert.deepEqual(resolveSequenceTime(cut, 9), { time_s: 2, wrapped: false });
  assert.equal(codeOf(() => resolveSequenceTime(cut, Number.POSITIVE_INFINITY)), "non-finite-time");

  const looping = compileSequence(
    [
      { clip: "A", duration_s: 1 },
      { clip: "B", duration_s: 1 },
    ],
    { looping: true },
  );
  assert.deepEqual(resolveSequenceTime(looping, 2), { time_s: 0, wrapped: true });
  assert.deepEqual(resolveSequenceTime(looping, 2.5), { time_s: 0.5, wrapped: true });
  assert.deepEqual(resolveSequenceTime(looping, -0.5), { time_s: 1.5, wrapped: true });
  assert.deepEqual(resolveSequenceTime(looping, -2), { time_s: 0, wrapped: true });

  const { session } = createSession();
  // Clamp: the last entry is sampled at its own end and the runtime clamps the
  // non-looping clip there rather than extrapolating.
  const end = frameAt(cut, 9, STAGE, session);
  assert.equal(end.time_s, 2);
  assert.equal(end.layers[0].clip, "B");
  assert.equal(end.layers[0].local_time_s, 1);
  assert.equal(end.sample.time_s, 1);
  // Sequence loop: 2.5 s wraps to 0.5 s inside the first clip.
  const wrapped = frameAt(looping, 2.5, STAGE, session);
  assert.equal(wrapped.wrapped, true);
  assert.equal(wrapped.time_s, 0.5);
  assert.equal(wrapped.layers[0].clip, "A");
  assert.equal(wrapped.layers[0].local_time_s, 0.5);
});

test("a looping clip inside the sequence wraps and a cut clip clamps", () => {
  const { session } = createSession();
  // C loops over 1 s; the clock passes the raw local time and the runtime
  // normalizes it, so a fade tail past the clip end wraps to the clip start.
  const sequence = compileSequence([
    { clip: "C", duration_s: 3 },
    { clip: "C", duration_s: 1 },
  ]);
  const tail = frameAt(sequence, 2.5, STAGE, session);
  assert.equal(tail.layers[0].local_time_s, 2.5);
  assert.equal(tail.sample.time_s, 0.5);
  const clamped = frameAt(sequence, 3.5, STAGE, session);
  assert.equal(clamped.layers[0].clip, "A".replace("A", "C"));
  assert.equal(clamped.layers[0].local_time_s, 0.5);
});

test("backwards seeks reproduce the forward frames exactly", () => {
  const sequence = compileSequence([
    { clip: "A", duration_s: 1.5 },
    { clip: "B", duration_s: 1, fade_in_s: 0.5, easing: "smooth" },
    { clip: "C", duration_s: 2, fade_in_s: 0.75 },
  ]);
  const times = [];
  for (let index = 0; index <= 60; index += 1) times.push(index * 0.07);
  const record = (at, calls) => {
    const { session } = calls;
    const frame = frameAt(sequence, at, STAGE, session);
    return JSON.stringify({
      time_s: frame.time_s,
      index: frame.index,
      boundary: frame.boundary,
      blend: frame.blend,
      layers: frame.layers,
      sample_time_s: frame.sample.time_s,
      rotation: rotationOf(frame.sample),
    });
  };
  const forward = times.map((at) => record(at, createSession()));
  const backward = [...times].reverse().map((at) => record(at, createSession()));
  assert.deepEqual(backward, [...forward].reverse());
});

// ---- no history mutation ---------------------------------------------------

test("the clock never mutates the document, revision or history", () => {
  const { animator, session, calls } = createSession();
  const sequence = compileSequence(
    [
      { clip: "A", duration_s: 1 },
      { clip: "B", duration_s: 0.5, fade_in_s: 0.4 },
      { clip: "C", duration_s: 2, fade_in_s: 0.3 },
    ],
    { looping: true },
  );
  const before = animator.snapshot_json();
  for (let index = 0; index <= 100; index += 1) {
    frameAt(sequence, -1 + index * 0.045, STAGE, session);
  }
  const plan = comparePlayhead(
    { clip: "A", duration_s: 2 },
    { clip: "B", duration_s: 2 },
    0.75,
    { mode: "seconds", offset_s: -0.25 },
  );
  sampleComparison(plan, STAGE, session);
  assert.equal(animator.snapshot_json(), before, "document changed");
  assert.equal(animator.revision(), 0);
  const undo = JSON.parse(animator.undo(0));
  assert.equal(undo.ok, false);
  assert.equal(undo.error.code, "invalid_argument");
  assert.equal(undo.error.message, "nothing to undo");
  assert.ok(calls.sample.length > 0 && calls.crossfade.length > 0);
});

// ---- side-by-side comparison ----------------------------------------------

test("normalized comparison keeps both clips at the same progress", () => {
  const primary = { clip: "A", duration_s: 2 };
  const secondary = { clip: "B", duration_s: 1 };
  for (const [playhead, progress] of [
    [0, 0],
    [0.5, 0.25],
    [1, 0.5],
    [2, 1],
    [3.5, 1],
    [-1, 0],
  ]) {
    const plan = comparePlayhead(primary, secondary, playhead, { mode: "normalized" });
    assert.equal(plan.mode, "normalized");
    assert.equal(plan.offset_s, 0);
    assert.equal(plan.primary.progress, progress);
    assert.equal(plan.secondary.progress, progress);
    assert.equal(plan.primary.time_s, progress * 2);
    assert.equal(plan.secondary.time_s, progress * 1);
  }
  const { session, calls } = createSession();
  const plan = comparePlayhead(primary, secondary, 0.5, { mode: "normalized" });
  const samples = sampleComparison(plan, STAGE, session);
  assert.equal(calls.sample.length, 2);
  assert.equal(calls.crossfade.length, 0);
  assert.equal(samples.primary.time_s, 0.5);
  assert.equal(samples.secondary.time_s, 0.25);
});

test("seconds comparison shares the playhead and adds a signed offset", () => {
  const primary = { clip: "A", duration_s: 2 };
  const secondary = { clip: "B", duration_s: 2 };
  const at = (playhead, offset_s, looping = false) =>
    comparePlayhead(primary, { ...secondary, looping }, playhead, {
      mode: "seconds",
      offset_s,
    });

  const same = at(1.5, 0);
  assert.equal(same.primary.time_s, 1.5);
  assert.equal(same.secondary.time_s, 1.5);
  assert.equal(same.primary.progress, 0.75);

  const ahead = at(1.5, 0.25);
  assert.equal(ahead.secondary.time_s, 1.75);
  assert.equal(ahead.offset_s, 0.25);

  const behind = at(1.5, -0.75);
  assert.equal(behind.primary.time_s, 1.5);
  assert.equal(behind.secondary.time_s, 0.75);

  // A negative offset that reaches before the clip start clamps.
  const clamped = at(0.25, -1);
  assert.equal(clamped.primary.time_s, 0.25);
  assert.equal(clamped.secondary.time_s, 0);
  assert.equal(clamped.secondary.progress, 0);

  // Past the end: the primary clamps, and a looping secondary wraps.
  const past = at(3, 0.5);
  assert.equal(past.primary.time_s, 2);
  assert.equal(past.primary.progress, 1);
  assert.equal(past.secondary.time_s, 2);
  const wrapped = at(3, 0.5, true);
  assert.equal(wrapped.secondary.time_s, 0.5);
  assert.equal(wrapped.secondary.progress, 0.25);

  assert.equal(codeOf(() => at(1, Number.NaN)), "invalid-offset");
  assert.equal(
    codeOf(() =>
      comparePlayhead(
        { clip: "A", duration_s: 0 },
        secondary,
        0,
        { mode: "seconds" },
      ),
    ),
    "invalid-duration",
  );
  assert.equal(
    codeOf(() => comparePlayhead(primary, secondary, Number.NaN)),
    "non-finite-time",
  );
});

test("side-by-side sampling is exactly two read-only calls", () => {
  const { animator, session, calls } = createSession();
  const plan = comparePlayhead(
    { clip: "A", duration_s: 2 },
    { clip: "C", duration_s: 1, looping: true },
    1.5,
    { mode: "seconds", offset_s: 0.4 },
  );
  const samples = sampleComparison(plan, { ...STAGE, discrete_policy: "bottommost_active_layer" }, session);
  assert.equal(calls.sample.length, 2);
  assert.equal(calls.crossfade.length, 0);
  assert.deepEqual(
    calls.sample.map((request) => [request.clip, Math.round(request.time_s * 1e9) / 1e9]),
    [
      ["A", 1.5],
      ["C", 0.9],
    ],
  );
  assert.equal(samples.primary.time_s, 1.5);
  assert.ok(Math.abs(samples.secondary.time_s - 0.9) < 1e-12);
  assert.notEqual(rotationOf(samples.primary), rotationOf(samples.secondary));
  assert.equal(animator.revision(), 0);
  assert.equal(animator.snapshot_json(), animator.snapshot_json());
});
