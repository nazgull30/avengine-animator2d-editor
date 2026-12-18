// Bundled raptor example: restored walk tint and authored draw-order breakpoint.
//
//   node --test scripts/raptor-example.test.mjs
//
// The raptor came in through the atlas import with two gaps against its
// upstream Spine 4.3 archive: its **Walk** clip carried no slot tint tracks, so
// the tail shadow drew as a solid black patch and the jaw interior stayed white,
// and **Jump** and **Roar** stored nine draw-order keys each where the archive
// authors one key over two slot offsets. This suite reads the committed document
// through the prebuilt WASM store, so it is a Node-only check with no browser
// and no Cargo build:
//
//   1. the two rest tints are restored and the walk tint tracks carry exactly
//      the upstream keys, times and per-segment interpolation;
//   2. Jump and Roar draw the archive's one authored breakpoint as a total order
//      over the nine grouped slots, with the two upstream offsets intact and no
//      tie the runtime would have to break by slot index;
//   3. sampling the walk clock produces the upstream fade: the shadow reaches
//      20% alpha at the mid key and is fully clear at both ends, and the jaw
//      interior brightens to 0x80 at its key;
//   4. the transform, attachment and draw-order tracks are untouched, so only
//      the colour coverage changed.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";

import { createStandalone } from "../animator/mcp/standalone.mjs";

const scriptsRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptsRoot, "..");
const docPath = join(repoRoot, "examples/raptor/animator.ron");

/** Upstream slot colours: `raptor-jaw-inside` 0x646464ff, `tail-shadow` 00000000. */
const JAW_INSIDE = 100 / 255;
const JAW_INSIDE_LIGHT = 128 / 255;
const EMPTY = 0;
/** Upstream walk shadow alpha keys: 0 -> 0x33 -> 0 over 0 / 0.6 / 1.2333333. */
const SHADOW_FAINT = 51 / 255;

/** Upstream walk transform and interpolation census, unchanged by this task. */
const CLIPS = {
  "gun-grab": { duration_s: 0.6666667, transform_tracks: 3, eased_keys: 16, linear_keys: 21 },
  "gun-holster": { duration_s: 0.6666667, transform_tracks: 3, eased_keys: 13, linear_keys: 5 },
  jump: { duration_s: 1.5333333, transform_tracks: 55, eased_keys: 325, linear_keys: 730 },
  roar: { duration_s: 2.1333334, transform_tracks: 72, eased_keys: 503, linear_keys: 1275 },
  walk: { duration_s: 1.2666677, transform_tracks: 56, eased_keys: 192, linear_keys: 806 },
};


const envelope = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

const close = (actual, expected, tolerance, label) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected} ± ${tolerance}, got ${actual}`,
  );

const interpolationMode = (key) => key.interpolation?.mode ?? "linear";

const keyCensus = (keys) => {
  const census = { linear: 0, stepped: 0, cubic_bezier: 0 };
  for (const key of keys) {
    const mode = interpolationMode(key);
    census[mode] += 1;
  }
  return census;
};

/** Upstream attachment-track coverage, unchanged by this task. */
const ATTACHMENT_TRACKS = {
  "gun-grab": 2,
  "gun-holster": 2,
  jump: 1,
  roar: 1,
  walk: 1,
};

describe("raptor example", () => {
  let tools;
  let document;

  test("opens the committed document", async () => {
    tools = await createStandalone();
    const opened = envelope(await tools.call("animator_open", { content: await readFile(docPath, "utf8") }));
    assert.equal(opened.revision, 0);
    const snapshot = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
    document = snapshot.document;
  });

  test("keeps the imported transform and attachment coverage", () => {
    assert.equal(document.schema_version, 7, "the tint tracks bring the document to schema v7");
    assert.deepEqual(
      document.clips.map((clip) => clip.id),
      Object.keys(CLIPS),
      "all five upstream clips are present",
    );
    for (const clip of document.clips) {
      const expected = CLIPS[clip.id];
      close(clip.duration_s, expected.duration_s, 5e-7, `${clip.id} duration`);
      assert.equal(clip.transform_tracks.length, expected.transform_tracks, `${clip.id} transform tracks`);
      const census = { linear: 0, stepped: 0, cubic_bezier: 0 };
      for (const track of clip.transform_tracks) {
        for (const channel of ["translation", "rotation", "scale", "shear"]) {
          const value = track[channel];
          const keys = Array.isArray(value) ? value : (value?.keys ?? []);
          for (const [mode, count] of Object.entries(keyCensus(keys))) census[mode] += count;
        }
      }
      assert.equal(census.cubic_bezier, expected.eased_keys, `${clip.id} eased keys survive the import`);
      assert.equal(census.linear, expected.linear_keys, `${clip.id} linear keys survive the import`);
      assert.equal(
        (clip.attachment_tracks ?? []).length,
        ATTACHMENT_TRACKS[clip.id],
        `${clip.id} attachment tracks`,
      );
    }
  });

  test("restores both upstream rest tints", () => {
    const tintOf = (id) => document.slots.find((slot) => slot.id === id)?.tint;
    const jawRest = tintOf("raptor-jaw-inside");
    for (const channel of ["r", "g", "b"]) close(jawRest[channel], JAW_INSIDE, 1e-12, `rest jaw ${channel}`);
    assert.equal(jawRest.a, 1);
    assert.deepEqual(tintOf("tail-shadow"), { r: 0, g: 0, b: 0, a: 0 });
    assert.equal(document.slots.filter((slot) => slot.tint).length, 2, "no other slot carries a tint");
  });

  test("carries the two upstream walk colour tracks", () => {
    const walk = document.clips.find((clip) => clip.id === "walk");
    assert.deepEqual(
      walk.color_tracks.map((track) => track.slot),
      ["raptor-jaw-inside", "tail-shadow"],
    );
    for (const clip of document.clips) {
      if (clip.id !== "walk") assert.equal((clip.color_tracks ?? []).length, 0, `${clip.id} has no colour track`);
    }

    const jaw = walk.color_tracks.find((track) => track.slot === "raptor-jaw-inside");
    assert.deepEqual(
      jaw.keys.map((key) => [key.time_s, interpolationMode(key)]),
      [
        [0, "linear"],
        [0.6333333, "linear"],
        [1.2666667, "linear"],
      ],
    );
    for (const [index, channel] of [JAW_INSIDE, JAW_INSIDE_LIGHT, JAW_INSIDE].entries()) {
      close(jaw.keys[index].color.r, channel, 1e-12, `jaw key ${index} red`);
    }

    const shadow = walk.color_tracks.find((track) => track.slot === "tail-shadow");
    assert.deepEqual(
      shadow.keys.map((key) => key.time_s),
      [0, 0.6, 1.2333333],
    );
    for (const [index, alpha] of [EMPTY, SHADOW_FAINT, EMPTY].entries()) {
      close(shadow.keys[index].color.a, alpha, 1e-12, `shadow key ${index} alpha`);
    }
    // The archive stores absolute Bézier control points; the schema normalises
    // them to the segment, so the fade shape is compared in normalised space.
    const [fadeIn, fadeOut, hold] = shadow.keys;
    assert.deepEqual(interpolationMode(fadeIn), "cubic_bezier");
    assert.deepEqual(interpolationMode(fadeOut), "cubic_bezier");
    assert.equal(interpolationMode(hold), "linear");
    close(fadeIn.interpolation.control1.x, 0.15833333 / 0.6, 1e-6, "fade in c1x");
    close(fadeIn.interpolation.control1.y, 0, 1e-9, "fade in c1y");
    close(fadeIn.interpolation.control2.x, 0.4411699 / 0.6, 1e-6, "fade in c2x");
    close(fadeIn.interpolation.control2.y, 0.2010742 / 0.2, 1e-6, "fade in c2y");
    close(fadeOut.interpolation.control1.x, (0.805408 - 0.6) / 0.6333333, 1e-6, "fade out c1x");
    close(fadeOut.interpolation.control1.y, (0.19957875 - 0.2) / -0.2, 1e-6, "fade out c1y");
    close(fadeOut.interpolation.control2.x, (1.075 - 0.6) / 0.6333333, 1e-6, "fade out c2x");
    close(fadeOut.interpolation.control2.y, 1, 1e-9, "fade out c2y");
  });

  test("keeps the jump and roar draw order as one authored breakpoint", () => {
    const staticOrder = Object.fromEntries(document.slots.map((slot) => [slot.id, slot.draw_order ?? 0]));
    for (const clip of document.clips) {
      if (clip.id !== "jump" && clip.id !== "roar") {
        assert.equal((clip.draw_order_tracks ?? []).length, 0, `${clip.id} carries no draw-order track`);
        continue;
      }
      // The archive authors one breakpoint over two offsets. The rig stores the
      // resulting total order as one key per slot, and trimming it back to the
      // two offset slots would tie the moved slot with its neighbour, which the
      // runtime then breaks by slot index; the browser check measures that
      // difference, so the faithful snapshot stays.
      assert.equal(clip.draw_order_tracks.length, 9, `${clip.id} orders the nine grouped slots`);
      const orders = [];
      for (const track of clip.draw_order_tracks) {
        assert.equal(track.keys.length, 1, `${clip.id}/${track.slot} keeps one key`);
        assert.equal(track.keys[0].time_s, 0);
        orders.push(track.keys[0].draw_order);
      }
      assert.deepEqual(
        orders.slice().sort((left, right) => left - right),
        Array.from({ length: 9 }, (_, index) => 21 + index),
        `${clip.id} draw order is a total order over the authored group`,
      );
      const keyed = Object.fromEntries(
        clip.draw_order_tracks.map((track) => [track.slot, track.keys[0].draw_order]),
      );
      assert.equal(keyed["front-thigh"], staticOrder["front-thigh"] - 5, "front-thigh jumps five places back");
      assert.equal(keyed["raptor-horn"], staticOrder["raptor-horn"] + 4, "raptor-horn moves four places forward");
    }
  });

  test("samples the upstream fade and jaw shade", async () => {
    const tintAt = async (time) => {
      const sample = envelope(await tools.call("animator_sample", { clip: "walk", skin: "raptor", time_s: time })).sample;
      const slot = (id) => sample.slots.find((entry) => entry.id === id)?.tint ?? { r: 1, g: 1, b: 1, a: 1 };
      return { shadow: slot("tail-shadow"), jaw: slot("raptor-jaw-inside") };
    };

    for (const [time, alpha] of [
      [0, 0],
      [0.3, 0.1005],
      [0.6, SHADOW_FAINT],
      [1.2333333, 0],
      [1.2666677, 0],
    ]) {
      const { shadow } = await tintAt(time);
      close(shadow.a, alpha, 1e-3, `walk t=${time} shadow alpha`);
      assert.deepEqual([shadow.r, shadow.g, shadow.b], [0, 0, 0], `walk t=${time} shadow stays black`);
    }
    for (const [time, channel] of [
      [0, JAW_INSIDE],
      [0.6333333, JAW_INSIDE_LIGHT],
      [1.2666677, JAW_INSIDE],
    ]) {
      const { jaw } = await tintAt(time);
      close(jaw.r, channel, 1e-6, `walk t=${time} jaw red`);
      assert.deepEqual([jaw.g, jaw.b, jaw.a], [jaw.r, jaw.r, 1], `walk t=${time} jaw is a grey`);
    }

    // Outside Walk the rest tint holds, so the shadow stays clear in Jump.
    const jump = envelope(await tools.call("animator_sample", { clip: "jump", skin: "raptor", time_s: 0 })).sample;
    assert.equal(jump.slots.find((entry) => entry.id === "tail-shadow")?.tint?.a ?? 0, 0);
    close(jump.slots.find((entry) => entry.id === "raptor-jaw-inside").tint.r, JAW_INSIDE, 1e-9, "jump jaw grey");
  });

  test("closes the standalone session", async () => {
    await tools.close();
  });
});
