// Bundled mix-and-match example: eye attachment visibility across outfits.
//
//   node --test scripts/mix-and-match-example.test.mjs
//
// The rig used to carry no attachment track at all, so neither **Blink** nor
// **Dress-up** ever hid the eyes even though all twelve outfits offer the six
// eye parts the archive animates. This suite reads the committed document
// through the prebuilt WASM store, so it is a Node-only check with no browser
// and no Cargo build:
//
//   1. the document keeps its schema v2 header, its twelve combined outfits and
//      the six eye slots every one of them repaints;
//   2. **Blink** and **Dress-up** carry the archive's own six attachment tracks
//      with the archive's key times, and no other clip carries one;
//   3. each track hides the slot and then names the part again, and the runtime
//      resolves that name inside whichever outfit is active, so switching
//      skins neither loses the blink nor pins one skin's attachment ids;
//   4. the eleven authored clips keep their durations and transform keys, and
//      representative poses sample exactly as they did before the tracks were
//      added, so the visibility edit moved nothing else.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";

import { createStandalone } from "../animator/mcp/standalone.mjs";

const scriptsRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptsRoot, "..");
const docPath = join(repoRoot, "examples/mix-and-match/animator.ron");
const LICENSE = join(repoRoot, "examples/mix-and-match/license.txt");

const EYES = [
  "eye-back-iris",
  "eye-back-pupil",
  "eye-back-white",
  "eye-front-iris",
  "eye-front-pupil",
  "eye-front-white",
];

/** The archive's own attachment key times, hide first on each pair. */
const HIDE_SHOW = {
  blink: [[0.03333333, null], [0.07315152, "show"]],
  "dress-up": [[0.13333334, null], [0.17315152, "show"], [2.266667, null], [2.3, "show"]],
};

/** Archive clip extents: the last key of each upstream animation. */
const DURATIONS = {
  aware: 1.066667,
  blink: 1.032043,
  dance: 0.5,
  "dress-up": 2.766667,
  idle: 1.166667,
  walk: 0.666667,
};

const TRANSFORM_TRACKS = {
  aware: [76, 1528],
  blink: [14, 87],
  dance: [100, 2061],
  "dress-up": [108, 4610],
  idle: [83, 895],
  walk: [103, 3503],
};

/** World origins that sampling reported before the attachment tracks landed. */
const POSES = [
  ["mix-and-match", "blink", 0.5, { hips: [2.635, 286.645], head: [-24.258, 480.757] }],
  ["mix-and-match", "dance", 0.5, { hips: [2.635, 286.645], head: [-24.258, 480.757] }],
  ["mix-and-match:girl", "walk", 0.5, { hips: [2.635, 283.237], head: [1.451, 477.931] }],
  ["mix-and-match:boy", "idle", 0.5, { hips: [13.334, 283.629], head: [-15.37, 483.098] }],
];

const envelope = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

describe("mix-and-match example eye visibility", () => {
  let tools;
  let document;

  test.before(async () => {
    tools = await createStandalone();
    envelope(await tools.call("animator_open", { content: await readFile(docPath, "utf8") }));
    document = envelope(await tools.call("animator_inspect", { mode: "snapshot" })).document;
  });

  test.after(async () => {
    await tools.close();
  });

  const sample = async (skin, clip, time_s, nodes = []) =>
    envelope(await tools.call("animator_sample", { skin, clip, time_s, nodes })).sample;

  test("the licence and the twelve combined outfits survive", async () => {
    const licence = await readFile(LICENSE, "utf8");
    assert.match(licence, /Copyright \(c\) 2019-2025, Esoteric Software LLC/, "the bundled licence is the upstream one");
    assert.match(licence, /may not be used for commercial use/, "the art terms are the upstream ones");
    assert.equal(document.schema_version, 2);
    assert.deepEqual(
      document.skins.map((skin) => skin.id),
      [
        "mix-and-match",
        "mix-and-match:spring-cape-hat",
        "mix-and-match:spring-cape-boots",
        "mix-and-match:spring-cape-amber-eyes",
        "mix-and-match:spring-cape-long-hair",
        "mix-and-match:winter-red-cape",
        "mix-and-match:winter-red-hat",
        "mix-and-match:winter-red-boots",
        "mix-and-match:winter-red-teal-eyes",
        "mix-and-match:winter-red-long-hair",
        "mix-and-match:boy",
        "mix-and-match:girl",
      ],
      "the example keeps its twelve outfits",
    );
  });

  test("every outfit repaints all six eye slots from the same part names", () => {
    for (const skin of document.skins) {
      for (const slot of EYES) {
        const entry = skin.slots.find((candidate) => candidate.slot === slot);
        assert.ok(entry, `${skin.id} carries ${slot}`);
        assert.ok(entry.attachments.length > 0, `${skin.id} paints ${slot}`);
        for (const attachment of entry.attachments) {
          assert.equal(attachment.name, slot, `${attachment.id} keeps the part name`);
          assert.ok(attachment.id.endsWith(`.${slot}`), `${attachment.id} names the eye part`);
        }
      }
    }
  });

  test("blink and dress-up carry the archive's six tracks and key times", () => {
    for (const clip of document.clips) {
      const expected = HIDE_SHOW[clip.id];
      if (!expected) {
        assert.equal(clip.attachment_tracks.length, 0, `${clip.id} keys no attachment`);
        continue;
      }
      assert.deepEqual(clip.attachment_tracks.map((track) => track.slot).sort(), [...EYES].sort());
      assert.ok(Math.abs(clip.duration_s - DURATIONS[clip.id]) < 1e-5, `${clip.id} keeps its archive extent`);
      for (const track of clip.attachment_tracks) {
        assert.equal(track.keys.length, expected.length, `${clip.id}/${track.slot} keeps every key`);
        expected.forEach(([time_s, show], index) => {
          const key = track.keys[index];
          assert.ok(Math.abs(key.time_s - time_s) < 1e-6, `${clip.id}/${track.slot} key ${index} at ${time_s}`);
          if (show === null) assert.equal(key.attachment, null, `${clip.id}/${track.slot} hides at ${time_s}`);
          else assert.match(key.attachment, new RegExp(`\\.${track.slot}\\.${track.slot}$`), `${clip.id}/${track.slot} names the part`);
          assert.ok(key.time_s <= clip.duration_s, `${track.slot} key fits the clip`);
        });
      }
    }
  });

  test("the visibility resolves inside every outfit without moving the pose", async () => {
    for (const skin of document.skins) {
      const own = Object.fromEntries(
        EYES.map((slot) => [
          slot,
          skin.slots.find((entry) => entry.slot === slot).attachments[0].id,
        ]),
      );
      for (const [clip, hiddenAt, shownAt] of [
        ["blink", 0.05, 0.1],
        ["dress-up", 2.28, 2.35],
      ]) {
        const hidden = await sample(skin.id, clip, hiddenAt);
        const shown = await sample(skin.id, clip, shownAt);
        for (const slot of EYES) {
          assert.equal(hidden.slots.find((entry) => entry.id === slot).attachment_id, null, `${skin.id} ${clip} hides ${slot}`);
          assert.equal(
            shown.slots.find((entry) => entry.id === slot).attachment_id,
            own[slot],
            `${skin.id} ${clip} shows its own ${slot}`,
          );
        }
      }
    }
    for (const [skin, clip, time_s, expected] of POSES) {
      const result = await sample(skin, clip, time_s, Object.keys(expected));
      for (const node of result.nodes) {
        const [x, y] = expected[node.id];
        assert.ok(Math.abs(node.world.tx - x) < 0.002, `${skin} ${clip} ${node.id} x ${node.world.tx} vs ${x}`);
        assert.ok(Math.abs(node.world.ty - y) < 0.002, `${skin} ${clip} ${node.id} y ${node.world.ty} vs ${y}`);
      }
    }
  });

  test("the other clips keep their durations, tracks and keys", () => {
    for (const clip of document.clips) {
      assert.ok(Math.abs(clip.duration_s - DURATIONS[clip.id]) < 1e-5, `${clip.id} keeps its archive extent`);
      const [tracks, keys] = TRANSFORM_TRACKS[clip.id];
      assert.equal(clip.transform_tracks.length, tracks, `${clip.id} track count`);
      assert.equal(
        clip.transform_tracks.reduce(
          (total, track) => total + track.translation.length + track.rotation.length + track.scale.length,
          0,
        ),
        keys,
        `${clip.id} key count`,
      );
      assert.deepEqual(clip.draw_order_tracks, [], `${clip.id} keys no draw order`);
    }
  });

  test("the committed document reopens byte for byte with its tracks", async () => {
    const saved = envelope(await tools.call("animator_export", { format: "ron" })).document;
    envelope(await tools.call("animator_open", { content: saved }));
    const reopened = envelope(await tools.call("animator_export", { format: "ron" })).document;
    assert.equal(reopened, saved, "a reopen and export keeps every byte");
    const reparsed = envelope(await tools.call("animator_inspect", { mode: "snapshot" })).document;
    for (const id of ["blink", "dress-up"]) {
      const clip = reparsed.clips.find((candidate) => candidate.id === id);
      assert.equal(clip.attachment_tracks.length, EYES.length, `${id} keeps its six tracks after reopening`);
    }
  });
});
