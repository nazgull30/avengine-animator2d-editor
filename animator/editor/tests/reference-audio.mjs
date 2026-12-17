// node --experimental-strip-types --test tests/reference-audio.mjs
import assert from "node:assert/strict";
import test from "node:test";
import {
  audioKind,
  guideDefaults,
  guideDrift,
  guideTime,
  guideTransport,
  trackIdentity,
} from "../src/audio/reference.ts";

const samples = {
  id: "clip:a.wav:4:1",
  clip: "clip",
  name: "a.wav",
  duration_s: 3,
  sample_rate: 44100,
  channels: [new Float32Array(132300)],
};

function sink() {
  let clock = 0;
  const starts = [];
  const stops = 0;
  let open;
  return {
    starts,
    get stops() { return stops; },
    advance(seconds) { clock += seconds; },
    now: () => clock,
    start(_samples, offset_s, loop) {
      const voice = { offset: offset_s, loop, stopped: false };
      starts.push(voice);
      open = voice;
      return {
        stop() {
          voice.stopped = true;
          open = undefined;
        },
      };
    },
    get open() { return open; },
  };
}

test("local audio types only", () => {
  assert.equal(audioKind({ name: "cue.wav", type: "" }), "audio");
  assert.equal(audioKind({ name: "cue", type: "audio/mpeg" }), "audio");
  assert.equal(audioKind({ name: "tape.m4a", type: "" }), "audio");
  assert.throws(() => audioKind({ name: "frame.png", type: "image/png" }));
  assert.throws(() => audioKind({ name: "movie.mp4", type: "video/mp4" }));
});

test("one mapping drives the guide, the waveform and cues", () => {
  const view = { offset_s: -0.5, speed: 2, loop: false };
  assert.equal(guideTime(0, 3, view), 0);
  assert.equal(guideTime(1, 3, view), 1.5);
  assert.equal(guideTime(2, 3, view), 3);
  assert.equal(guideTime(9, 3, view), 3);
  assert.equal(guideTime(0, 3, { ...view, loop: true }), 2.5);
  assert.equal(guideTime(8, 3, { ...view, loop: true }), 0.5);
  assert.equal(guideTime(NaN, 3, guideDefaults), undefined);
  assert.equal(guideTime(0, 0, guideDefaults), undefined);
});

const near = (actual, expected) => assert(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

test("drift is the shortest signed distance, so a wrap is not a jump", () => {
  near(guideDrift(1.2, 1, 3, false), 0.2);
  near(guideDrift(2.98, 0.02, 3, true), -0.04);
  near(guideDrift(0.02, 2.98, 3, true), 0.04);
  near(guideDrift(2.98, 0.02, 3, false), 2.96);
});

test("seek forward, seek back, pause and resume keep one audible position", () => {
  const io = sink();
  const errors = [];
  const transport = guideTransport(io, (message) => errors.push(message));
  transport.load(samples);
  assert.equal(transport.position(), 0);

  transport.sync({ time_s: 1, playing: true, muted: false, settings: guideDefaults });
  assert.equal(io.starts.length, 1);
  assert.equal(io.starts[0].offset, 1);
  assert.equal(io.starts[0].loop, true);
  io.advance(0.25);
  near(transport.position(), 1.25);

  // Following the playhead does not restart while the drift stays small.
  transport.sync({ time_s: 1.25, playing: true, muted: false, settings: guideDefaults });
  assert.equal(io.starts.length, 1);

  // Seeking forward and backward restarts exactly on the new mapping.
  transport.sync({ time_s: 2.5, playing: true, muted: false, settings: guideDefaults });
  assert.equal(io.starts.length, 2);
  assert.equal(io.starts[1].offset, 2.5);
  assert.ok(io.starts[0].stopped);
  io.advance(0.1);
  transport.sync({ time_s: 0.5, playing: true, muted: false, settings: guideDefaults });
  assert.equal(io.starts.length, 3);
  assert.equal(io.starts[2].offset, 0.5);
  near(transport.position(), 0.5);

  // Pause stops the voice and parks the position on the playhead.
  transport.sync({ time_s: 0.75, playing: false, muted: false, settings: guideDefaults });
  assert.equal(io.open, undefined);
  assert.equal(transport.position(), 0.75);

  // Resume starts where the pause parked it, not where the sound stopped.
  transport.sync({ time_s: 0.75, playing: true, muted: false, settings: guideDefaults });
  assert.equal(io.starts.length, 4);
  assert.equal(io.starts[3].offset, 0.75);
  assert.deepEqual(errors, []);
  transport.dispose();
});

test("looping playback wraps without restarting the voice", () => {
  const io = sink();
  const transport = guideTransport(io, assert.fail);
  transport.load(samples);
  transport.sync({ time_s: 2.9, playing: true, muted: false, settings: guideDefaults });
  assert.equal(io.starts.length, 1);
  io.advance(0.3);
  near(transport.position(), 0.2);
  transport.sync({ time_s: 0.2, playing: true, muted: false, settings: guideDefaults });
  assert.equal(io.starts.length, 1);
  // Turning the loop off is a new mode, so the voice restarts once.
  transport.sync({ time_s: 0.2, playing: true, muted: false, settings: { ...guideDefaults, loop: false } });
  assert.equal(io.starts.length, 2);
  assert.equal(io.starts[1].loop, false);
  transport.dispose();
});

test("mute, offset, bad settings and removal never leave a voice running", () => {
  const io = sink();
  const transport = guideTransport(io, assert.fail);
  transport.load(samples);
  transport.sync({ time_s: 1, playing: true, muted: false, settings: guideDefaults });
  assert.ok(io.open);

  transport.sync({ time_s: 1, playing: true, muted: true, settings: guideDefaults });
  assert.equal(io.open, undefined);
  assert.equal(transport.position(), 1);

  transport.sync({ time_s: 0, playing: true, muted: false, settings: { ...guideDefaults, offset_s: 0.5 } });
  assert.equal(io.starts.at(-1).offset, 0.5);

  transport.sync({ time_s: 1, playing: true, muted: false, settings: { ...guideDefaults, speed: NaN } });
  assert.equal(io.open, undefined);

  transport.sync({ time_s: 1, playing: true, muted: false, settings: guideDefaults });
  assert.ok(io.open);
  transport.clear();
  assert.equal(io.open, undefined);
  assert.equal(transport.samples, undefined);
  assert.equal(transport.position(), 0);
  transport.dispose();
});

test("a failing sound is reported instead of escaping into the editor", () => {
  const errors = [];
  const transport = guideTransport({
    now: () => 0,
    start() { throw new Error("no audio device"); },
  }, (message) => errors.push(message));
  transport.load(samples);
  transport.sync({ time_s: 0, playing: true, muted: false, settings: guideDefaults });
  assert.deepEqual(errors, ["no audio device"]);
  assert.equal(transport.position(), 0);
  transport.dispose();
});

test("track identity is the file plus its clip slot", () => {
  const file = { name: "cue.wav", size: 10, lastModified: 20 };
  assert.equal(trackIdentity(file, "clip.a"), "clip.a:cue.wav:10:20");
  assert.notEqual(trackIdentity(file, "clip.a"), trackIdentity(file, "clip.b"));
});
