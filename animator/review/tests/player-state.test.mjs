import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const stateSource = await readFile(new URL("../assets/player/state.js", import.meta.url), "utf8");
vm.runInThisContext(stateSource, { filename: "review/assets/player/state.js" });
const { createPlaybackState } = globalThis.ReviewPlayer;

function syntheticDeck(overrides = {}) {
  return {
    format: "avengine.animator.review",
    version: 1,
    mode: "interactive",
    title: "Synthetic review",
    language: "en",
    background: "#f1eee6",
    capture: { width: 640, height: 480, fps: 50, stepMs: 20 },
    player: { defaultProject: "p0", defaultClip: "attack", loopDefault: true, speeds: [0.25, 0.5, 1, 2] },
    projects: [
      {
        id: "p0",
        name: "Hero <One>",
        clips: [
          { id: "attack", label: "Attack", durationMs: 200, holdMs: 100, looping: false, still: false, camera: { scale: 1, originPx: [320, 240] } },
          { id: "idle", label: "Idle", durationMs: 100, holdMs: 0, looping: true, still: false, camera: { scale: 1, originPx: [320, 240] } },
          { id: "still", label: "Static", durationMs: 0, holdMs: 0, looping: false, still: true, camera: { scale: 0.5, originPx: [100, 80] } }
        ]
      },
      {
        id: "p1",
        name: "Second",
        clips: [
          { id: "wave", label: "Wave", durationMs: 80, holdMs: 40, looping: true, still: false, camera: { scale: 0.8, originPx: [200, 160] } }
        ]
      }
    ],
    ...overrides
  };
}

function makeClock() {
  let nextId = 1;
  let current = 0;
  const callbacks = new Map();
  return {
    now: () => current,
    raf: (callback) => {
      const id = nextId;
      nextId += 1;
      callbacks.set(id, callback);
      return id;
    },
    cancelRaf: (id) => {
      callbacks.delete(id);
    },
    advance: (ms) => {
      current += ms;
      const pending = Array.from(callbacks.values());
      callbacks.clear();
      for (const callback of pending) callback(current);
    },
    pending: () => callbacks.size
  };
}

function makeView(log = [], options = {}) {
  const view = {
    backend: "webgl2",
    adapter: "Stub WebGL2",
    width: 640,
    height: 480,
    zoom: 1,
    panX: 0,
    panY: 0,
    draws: [],
    disposed: 0,
    draw(timeMs) {
      this.draws.push(timeMs);
      log.push(["draw", timeMs]);
      if (options.onDraw) return options.onDraw(timeMs, this);
      return { time_ms: timeMs };
    },
    dispose() {
      this.disposed += 1;
      log.push(["dispose"]);
    },
    getView() {
      return { zoom: this.zoom, panX: this.panX, panY: this.panY };
    },
    setView(next) {
      if (next.zoom !== undefined) this.zoom = next.zoom;
      if (next.panX !== undefined) this.panX = next.panX;
      if (next.panY !== undefined) this.panY = next.panY;
      log.push(["setView", { ...next }]);
    },
    resetView() {
      this.zoom = 1;
      this.panX = 0;
      this.panY = 0;
      log.push(["resetView"]);
    }
  };
  return view;
}

function createState(options = {}) {
  const clock = makeClock();
  const log = options.log || [];
  const events = [];
  const state = createPlaybackState({
    deck: options.deck || syntheticDeck(),
    ...options.state,
    now: clock.now,
    raf: clock.raf,
    cancelRaf: clock.cancelRaf
  });
  state.subscribe((snapshot, reason) => events.push({ reason, snapshot }));
  return { state, clock, log, events };
}

test("state starts loading and uses deck defaults; attach clears loading and draws pose zero", () => {
  const { state, clock, log, events } = createState();
  let snap = state.snapshot();
  assert.equal(snap.projectId, "p0");
  assert.equal(snap.clipId, "attack");
  assert.equal(snap.loading, true);
  assert.equal(snap.playing, true);
  assert.equal(snap.durationMs, 200);
  assert.equal(snap.holdMs, 100);
  assert.equal(snap.stepMs, 20);
  assert.equal(snap.loop, true);
  assert.equal(snap.frameCount, 11);
  assert.equal(clock.pending(), 0);

  const view = makeView(log);
  assert.equal(state.attachView(view, snap.generation), true);
  snap = state.snapshot();
  assert.equal(snap.loading, false);
  assert.equal(snap.error, null);
  assert.equal(snap.backend, "webgl2");
  assert.deepEqual(view.draws, [0]);
  assert.equal(clock.pending(), 1);
  assert.equal(events.at(-1).reason, "view");
});

test("looping advances motion, holds the last pose during hold, and wraps without double seam", () => {
  const { state, clock, log } = createState();
  const view = makeView(log);
  const generation = state.snapshot().generation;
  state.attachView(view, generation);
  clock.advance(120);
  assert.ok(Math.abs(state.snapshot().timeMs - 120) < 1e-6);
  clock.advance(110); // elapsed 230, inside 200+100 hold
  let snap = state.snapshot();
  assert.equal(snap.playing, true);
  assert.ok(Math.abs(snap.timeMs - 200) < 1e-6);
  assert.ok(snap.poseTimeMs <= 199.999 && snap.poseTimeMs > 199.99);
  assert.equal(snap.progress, 1);
  clock.advance(80); // elapsed 310 -> wraps to 10
  snap = state.snapshot();
  assert.ok(Math.abs(snap.timeMs - 10) < 1e-6);
  assert.ok(Math.abs(snap.elapsedMs - 10) < 1e-6);
});

test("once mode stops at movement end with no repeat hold", () => {
  const { state, clock, log } = createState();
  state.attachView(makeView(log), state.snapshot().generation);
  state.setLoop(false);
  clock.advance(260);
  const snap = state.snapshot();
  assert.equal(snap.playing, false);
  assert.equal(snap.timeMs, 200);
  assert.equal(snap.cycleMs, 200);
  assert.equal(clock.pending(), 0);
  const drawsBefore = log.filter((entry) => entry[0] === "draw").length;
  clock.advance(200);
  assert.equal(log.filter((entry) => entry[0] === "draw").length, drawsBefore);
});

test("pause freezes pixels and time; resume continues from the same moment; speed scales time", () => {
  const { state, clock, log } = createState();
  const view = makeView(log);
  state.attachView(view, state.snapshot().generation);
  clock.advance(60);
  assert.ok(Math.abs(state.snapshot().timeMs - 60) < 1e-6);
  state.pause();
  const drawCount = view.draws.length;
  clock.advance(500);
  assert.equal(view.draws.length, drawCount);
  assert.ok(Math.abs(state.snapshot().timeMs - 60) < 1e-6);
  assert.equal(clock.pending(), 0);
  state.play();
  state.setSpeed(2);
  clock.advance(30);
  assert.ok(Math.abs(state.snapshot().timeMs - 120) < 1e-6);
  assert.equal(state.snapshot().speed, 2);
});

test("seek and step clamp inside the clip and pause playback", () => {
  const { state, clock, log } = createState();
  const view = makeView(log);
  state.attachView(view, state.snapshot().generation);
  state.seekMs(1000);
  assert.equal(state.snapshot().playing, false);
  assert.equal(state.snapshot().timeMs, 200);
  assert.equal(state.snapshot().elapsedMs, 200);
  state.seekMs(-50);
  assert.equal(state.snapshot().timeMs, 0);
  state.step(2);
  assert.equal(state.snapshot().timeMs, 40);
  state.step(-1);
  assert.equal(state.snapshot().timeMs, 20);
  state.seekMs(200);
  state.step(-1);
  assert.equal(state.snapshot().timeMs, 180);
  state.step(99);
  assert.equal(state.snapshot().timeMs, 200);
  assert.equal(state.snapshot().frameIndex, 10);
  assert.equal(clock.pending(), 0);
});

test("restart returns to zero and plays; still clips never play, step, or seek", () => {
  const { state, clock, log } = createState();
  const view = makeView(log);
  state.attachView(view, state.snapshot().generation);
  clock.advance(100);
  state.pause();
  state.restart();
  assert.equal(state.snapshot().playing, true);
  assert.equal(state.snapshot().timeMs, 0);
  clock.advance(20);
  assert.equal(state.snapshot().timeMs, 20);

  state.selectClip("still");
  const stillSnap = state.snapshot();
  assert.equal(stillSnap.loading, true);
  assert.equal(stillSnap.playing, false);
  const stillView = makeView(log);
  state.attachView(stillView, stillSnap.generation);
  const snapshot = state.snapshot();
  assert.equal(snapshot.still, true);
  assert.equal(snapshot.playing, false);
  assert.equal(snapshot.frameCount, 1);
  state.play();
  state.step(1);
  state.seekMs(50);
  assert.equal(state.snapshot().timeMs, 0);
  assert.equal(state.snapshot().playing, false);
});

test("explicit still flag is authoritative over duration for zero-duration animated clips", () => {
  const deck = syntheticDeck();
  deck.projects[0].clips.push(
    { id: "zero-animated", label: "Zero Animated", durationMs: 0, holdMs: 0, looping: true, still: false, camera: { scale: 1, originPx: [320, 240] } },
    { id: "positive-static", label: "Positive Static", durationMs: 500, holdMs: 100, looping: true, still: true, camera: { scale: 1, originPx: [320, 240] } },
  );
  const { state, log } = createState({ deck });
  state.attachView(makeView(log), state.snapshot().generation);
  assert.equal(state.selectClip("zero-animated"), true);
  let snap = state.snapshot();
  assert.equal(snap.still, false);
  assert.equal(snap.playing, true);
  state.attachView(makeView(log), snap.generation);
  snap = state.snapshot();
  assert.equal(snap.still, false);
  assert.equal(snap.playing, true);
  assert.equal(snap.frameCount, 1);
  state.play();
  assert.equal(state.snapshot().playing, true, "animated zero-duration clip remains playable");
  assert.equal(state.selectClip("positive-static"), true);
  snap = state.snapshot();
  assert.equal(snap.still, true);
  assert.equal(snap.playing, false);
  state.attachView(makeView(log), snap.generation);
  assert.equal(state.snapshot().still, true);
  assert.equal(state.snapshot().playing, false);
  assert.equal(state.snapshot().frameCount, 1);
});

test("clip and project selection dispose old views, reset time, and reject stale generations", () => {
  const { state, log, events } = createState();
  const view1 = makeView(log);
  state.attachView(view1, state.snapshot().generation);
  const oldGeneration = state.snapshot().generation;

  assert.equal(state.selectClip("idle"), true);
  assert.equal(view1.disposed, 1);
  let snap = state.snapshot();
  assert.equal(snap.clipId, "idle");
  assert.equal(snap.generation, oldGeneration + 1);
  assert.equal(snap.loading, true);
  assert.equal(snap.timeMs, 0);
  assert.equal(snap.playing, true);
  assert.equal(state.getView(), null);
  assert.equal(events.at(-1).reason, "selection");

  const staleView = makeView(log);
  assert.equal(state.attachView(staleView, oldGeneration).valueOf(), false);
  assert.equal(staleView.disposed, 1);
  const view2 = makeView(log);
  assert.equal(state.attachView(view2, snap.generation), true);
  assert.equal(state.snapshot().loading, false);
  assert.deepEqual(view2.draws, [0]);

  state.selectProject("p1");
  snap = state.snapshot();
  assert.equal(snap.projectId, "p1");
  assert.equal(snap.clipId, "wave");
  assert.equal(view2.disposed, 1);
  assert.equal(snap.loading, true);
  assert.equal(snap.durationMs, 80);
  assert.equal(snap.holdMs, 40);
  assert.equal(snap.view.zoom, 1);
});

test("selection keeps the same clip id across projects when it exists", () => {
  const deck = syntheticDeck();
  deck.projects[1].clips.unshift({ id: "attack", label: "Second attack", durationMs: 40, holdMs: 0, looping: true, still: false, camera: { scale: 1, originPx: [0, 0] } });
  const { state } = createState({ deck });
  assert.equal(state.selectProject("p1"), true);
  assert.equal(state.snapshot().clipId, "attack");
  assert.equal(state.snapshot().projectId, "p1");
});

test("view errors stop playback and are surfaced; retrying the same clip reloads", () => {
  const { state, log } = createState();
  const failing = makeView(log, {
    onDraw(timeMs, view) {
      if (timeMs > 0) {
        const error = new Error("renderer lost");
        error.code = "renderer_lost";
        throw error;
      }
      return { time_ms: timeMs };
    }
  });
  state.attachView(failing, state.snapshot().generation);
  state.seekMs(20);
  const snap = state.snapshot();
  assert.equal(snap.playing, false);
  assert.equal(snap.error.code, "renderer_lost");
  assert.equal(state.selectClip("attack"), true);
  assert.equal(failing.disposed, 1);
  assert.equal(state.snapshot().loading, true);
  assert.equal(state.snapshot().error, null);
});

test("setViewError marks loading complete, stops playback, and exposes a stable code", () => {
  const { state, clock } = createState();
  const error = new Error("missing texture");
  error.code = "missing_texture";
  state.setViewError(error);
  const snap = state.snapshot();
  assert.equal(snap.loading, false);
  assert.equal(snap.playing, false);
  assert.equal(snap.error.code, "missing_texture");
  assert.equal(clock.pending(), 0);
});

test("view camera changes call the live view and reset restores recorded camera", () => {
  const { state, log } = createState();
  const view = makeView(log);
  state.attachView(view, state.snapshot().generation);
  state.setViewCamera({ zoom: 2, panX: 15, panY: -8 });
  assert.equal(view.zoom, 2);
  assert.equal(view.panX, 15);
  assert.equal(view.panY, -8);
  assert.deepEqual(state.snapshot().view, { zoom: 2, panX: 15, panY: -8 });
  state.setViewCamera({ zoom: 100, panX: 0, panY: 0 });
  assert.equal(state.snapshot().view.zoom, 8);
  state.resetViewCamera();
  assert.equal(view.zoom, 1);
  assert.equal(view.panX, 0);
  assert.equal(view.panY, 0);
  assert.deepEqual(state.snapshot().view, { zoom: 1, panX: 0, panY: 0 });
  assert.ok(log.some((entry) => entry[0] === "setView"));
  assert.ok(log.some((entry) => entry[0] === "resetView"));
});

test("camera changes redraw a view that has no view methods", () => {
  const { state, log } = createState();
  const plain = { draw(timeMs) { log.push(["draw", timeMs]); }, dispose() { log.push(["dispose"]); } };
  state.attachView(plain, state.snapshot().generation);
  const draws = log.filter((entry) => entry[0] === "draw").length;
  state.setViewCamera({ zoom: 1.5, panX: 4, panY: 5 });
  assert.equal(log.filter((entry) => entry[0] === "draw").length, draws + 1);
  assert.deepEqual(state.snapshot().view, { zoom: 1.5, panX: 4, panY: 5 });
});

test("dispose cancels timers, disposes the live view, and ignores later ticks", () => {
  const { state, clock, log } = createState();
  const view = makeView(log);
  state.attachView(view, state.snapshot().generation);
  assert.equal(clock.pending(), 1);
  state.dispose();
  assert.equal(view.disposed, 1);
  assert.equal(clock.pending(), 0);
  const draws = view.draws.length;
  clock.advance(500);
  assert.equal(view.draws.length, draws);
});

test("wasm mode alias normalizes to interactive", () => {
  const deck = syntheticDeck({ mode: "wasm" });
  const { state } = createState({ deck });
  assert.equal(state.snapshot().mode, "interactive");
});
