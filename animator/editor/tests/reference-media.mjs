// node --experimental-strip-types --test tests/reference-media.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { defaults, mediaKind, referenceTime, videoFollower } from "../src/reference/media.ts";

test("raster images and local videos only", () => {
  assert.equal(mediaKind({ name: "frame.PNG", type: "" }), "image");
  assert.equal(mediaKind({ name: "movie", type: "video/webm" }), "video");
  assert.throws(() => mediaKind({ name: "file.mp4", type: "audio/mp4" }));
  assert.throws(() => mediaKind({ name: "file.svg", type: "image/svg+xml" }));
});

test("media clock uses seconds, signed offset, separate loop and speed", () => {
  const view = { ...defaults, speed: 2, offset_s: -0.5 };
  assert.equal(referenceTime(0, 3, view), 0);
  assert.equal(referenceTime(1, 3, view), 1.5);
  assert.equal(referenceTime(2, 3, view), 3);
  view.loop = true;
  assert.equal(referenceTime(0, 3, view), 2.5);
  assert.equal(referenceTime(1.75, 3, view), 0);
  assert.equal(referenceTime(8, 3, view), 0.5);
  assert.equal(referenceTime(1, Infinity, view), undefined);
  assert.equal(referenceTime(NaN, 3, view), undefined);
});

class Video extends EventTarget {
  readyState = 0;
  duration = 4;
  videoWidth = 100;
  seeks = [];
  pause() { this.paused = true; }
  removeAttribute(name) { assert.equal(name, "src"); this.removed = true; }
  load() { assert.ok(this.removed); this.unloaded = true; }
  set currentTime(t) { this.seeks.push(t); this.seeking = true; }
  complete() { this.seeking = false; this.dispatchEvent(new Event("seeked")); }
}

test("play, scrub backwards, hide, resume and dispose without independent playback", () => {
  const el = new Video();
  const follower = videoFollower(el, assert.fail);
  assert.ok(el.muted && el.paused);
  follower.update(1, defaults);
  assert.deepEqual(el.seeks, []);
  el.readyState = 1;
  el.dispatchEvent(new Event("loadedmetadata"));
  follower.update(2, defaults);
  follower.update(3, defaults);
  assert.deepEqual(el.seeks, [1]);
  el.complete();
  follower.update(0.5, defaults);
  el.complete();
  el.complete();
  follower.update(3, { ...defaults, visible: false });
  assert.deepEqual(el.seeks, [1, 3, 0.5]);
  follower.update(3, defaults);
  follower.update(2, defaults);
  follower.dispose();
  el.complete();
  assert.ok(el.unloaded);
  assert.deepEqual(el.seeks, [1, 3, 0.5, 3]);
});

test("seek failure is reported rather than escaping into the editor", () => {
  const el = new Video();
  el.readyState = 1;
  Object.defineProperty(el, "currentTime", { set() { throw new Error("unsupported"); } });
  let errors = 0;
  const follower = videoFollower(el, () => errors++);
  follower.update(1, defaults);
  assert.equal(errors, 1);
  follower.dispose();
});

test("an in-flight seek consumes the newest target in both directions", () => {
  const el = new Video();
  el.duration = 10;
  el.readyState = 1;
  const follower = videoFollower(el, assert.fail);
  follower.update(4, defaults);
  assert.deepEqual(el.seeks, [4]);
  follower.update(2, defaults);
  assert.deepEqual(el.seeks, [4]);
  el.complete();
  assert.deepEqual(el.seeks, [4, 2]);
  follower.update(4.5, defaults);
  assert.deepEqual(el.seeks, [4, 2]);
  el.complete();
  assert.deepEqual(el.seeks, [4, 2, 4.5]);
  follower.update(1, defaults);
  el.complete();
  assert.deepEqual(el.seeks, [4, 2, 4.5, 1]);
  follower.dispose();
});

test("a hidden reference holds its frame and catches up when shown", () => {
  const el = new Video();
  el.readyState = 1;
  const follower = videoFollower(el, assert.fail);
  follower.update(2, { ...defaults, visible: false });
  assert.deepEqual(el.seeks, []);
  follower.update(2, defaults);
  assert.deepEqual(el.seeks, [2]);
  follower.update(3, { ...defaults, visible: false });
  el.complete();
  follower.update(3, defaults);
  assert.deepEqual(el.seeks, [2, 3]);
  follower.dispose();
});
