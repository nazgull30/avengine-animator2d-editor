// Bundled Spineboy example: restored `shoot` tint tracks and `portal` clipping.
//
//   node --test scripts/spineboy-example.test.mjs
//
// The upstream export animates six `shoot` slot colours that the rig used to
// drop, so the muzzle glow and four rings drew opaque for their whole visible
// span instead of fading in and out. This suite reads the committed document
// through the prebuilt WASM store, so it needs no browser and no Cargo build:
//
//   1. schema v9 carries six shoot tints with normalized easing and one
//      portal-only mouth opacity step, leaving setup colours intact;
//   2. sampling `shoot` shows the glow rising from transparent to a red-orange
//      flash and back to transparent, the rings fading over their authored
//      alpha curve, and the muzzle dimming while its frames still show;
//   3. the portal reveals the character through one `Portal Aperture` slot range
//      mask on the `clipping` bone: every body slot attaches at the first reveal
//      time, the mouth follows it, and the mask carries an inactive key for each
//      other clip, so nothing outside `portal` is clipped;
//   4. the hoverboard extension and the baked clips keep their exact key
//      counts and sampled worlds, so nothing outside the shoot fade moved.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";

import { createStandalone } from "../animator/mcp/standalone.mjs";

const scriptsRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptsRoot, "..");
const docPath = join(repoRoot, "examples/spineboy/animator.ron");

const MUZZLE = ["muzzle", "muzzle-glow", "muzzle-ring", "muzzle-ring2", "muzzle-ring3", "muzzle-ring4"];
const RINGS = ["muzzle-ring", "muzzle-ring2", "muzzle-ring3", "muzzle-ring4"];

/** Upstream `shoot.slots` colour animation, transcribed from the export. */
const SHOOT_TRACKS = {
  muzzle: [
    { time_s: 0.13333334, color: [1, 1, 1, 1], mode: "linear" },
    { time_s: 0.2, color: [1, 1, 1, 0x62 / 255], mode: "linear" },
  ],
  "muzzle-glow": [
    { time_s: 0, color: [1, 0x0c / 255, 0x0c / 255, 0], mode: "linear" },
    { time_s: 0.03333333, color: [1, 0xc9 / 255, 0xad / 255, 1], mode: "cubic_bezier" },
    { time_s: 0.3, color: [1, 0x40 / 255, 0x0c / 255, 1], mode: "linear" },
    { time_s: 0.6333333, color: [1, 0x0c / 255, 0x0c / 255, 0], mode: "linear" },
  ],
  "muzzle-ring": [
    { time_s: 0.03333333, color: [0xd8 / 255, 0xba / 255, 1, 1], mode: "cubic_bezier" },
    { time_s: 0.23333333, color: [0xd7 / 255, 0xba / 255, 1, 0], mode: "linear" },
  ],
  ...Object.fromEntries(
    ["muzzle-ring2", "muzzle-ring3", "muzzle-ring4"].map((slot) => [
      slot,
      [
        { time_s: 0.03333333, color: [0xd8 / 255, 0xba / 255, 1, 1], mode: "cubic_bezier" },
        { time_s: 0.2, color: [0xd7 / 255, 0xba / 255, 1, 0], mode: "linear" },
      ],
    ]),
  ),
};

/** Every authored transform key of every clip, counted by interpolation. */
const CLIP_KEYS = {
  aim: 29,
  death: 1715,
  hoverboard: 1479,
  idle: 241,
  "idle-turn": 363,
  jump: 893,
  portal: 1692,
  run: 1249,
  "run-to-idle": 233,
  shoot: 78,
  walk: 1144,
};

const close = (left, right, epsilon = 1e-6) => Math.abs(left - right) <= epsilon;

const envelope = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

describe("spineboy example shoot tints and portal reveals", () => {
  let tools;
  let document;

  const sample = async (clip, time_s) => envelope(await tools.call("animator_sample", { skin: "spineboy", clip, time_s })).sample;
  const slotAt = async (clip, time_s, slot) => (await sample(clip, time_s)).slots.find((entry) => entry.id === slot);
  const tintOf = (slot) => slot.tint ?? { r: 1, g: 1, b: 1, a: 1 };

  const before = async () => {
    tools = await createStandalone();
    const opened = envelope(await tools.call("animator_open", { content: await readFile(docPath, "utf8") }));
    assert.equal(opened.ok, true);
    document = JSON.parse(envelope(await tools.call("animator_export", { format: "json" })).document);
  };

  test("only shoot and the portal mouth override setup colours", async () => {
    await before();
    assert.equal(document.schema_version, 9, "animated mask keys need schema v9");
    for (const [id, expected] of Object.entries(CLIP_KEYS)) {
      const clip = document.clips.find((entry) => entry.id === id);
      const keys = clip.transform_tracks.reduce(
        (total, track) => total + ["translation", "rotation", "scale"].reduce((sum, channel) => sum + (track[channel] ?? []).length, 0),
        0,
      );
      assert.equal(keys, expected, `${id} keeps its ${expected} transform keys`);
      if (id === "shoot") assert.equal(clip.color_tracks.length, 6);
      else {
        assert.deepEqual((clip.color_tracks ?? []).map(({ slot }) => slot), id === "portal" ? ["mouth"] : []);
        const pose = await sample(id, clip.duration_s / 2);
        for (const slot of [...MUZZLE, "mouth"]) {
          const setup = document.slots.find((entry) => entry.id === slot);
          assert.deepEqual(tintOf(pose.slots.find((entry) => entry.id === slot)), tintOf(setup), `${id}: ${slot}`);
        }
      }
    }
    await tools.close();
  });

  test("each shoot tint track keeps its upstream keys, colours and curves", async () => {
    await before();
    const shoot = document.clips.find((entry) => entry.id === "shoot");
    for (const slot of MUZZLE) {
      const track = shoot.color_tracks.find((entry) => entry.slot === slot);
      const expected = SHOOT_TRACKS[slot];
      if (!expected) {
        assert.equal(track, undefined, `${slot} keeps its identity tint without a track`);
        continue;
      }
      assert.equal(track.keys.length, expected.length, `${slot} key count`);
      track.keys.forEach((key, index) => {
        const want = expected[index];
        assert.ok(close(key.time_s, want.time_s), `${slot} key ${index} time ${key.time_s} vs ${want.time_s}`);
        [key.color.r, key.color.g, key.color.b, key.color.a].forEach((channel, at) =>
          assert.ok(close(channel, want.color[at]), `${slot} key ${index} channel ${at}`),
        );
        assert.equal(key.interpolation.mode, want.mode, `${slot} key ${index} interpolation`);
        if (want.mode === "cubic_bezier") {
          assert.notDeepEqual(key.interpolation.control1, key.interpolation.control2, `${slot} keeps distinct handles`);
        }
      });
    }
    // Spine's handles use absolute seconds and channel values. Check the
    // resulting curves at 4/30 s, not the raw handles as normalized easing.
    const pose = await sample("shoot", 4 / 30);
    const tint = (id) => tintOf(pose.slots.find((entry) => entry.id === id));
    assert.ok(close(tint("muzzle-glow").g, 0.74634, 1e-4));
    assert.ok(close(tint("muzzle-ring").a, 0.87144, 1e-4));
    for (const slot of RINGS.slice(1)) assert.ok(close(tint(slot).a, 0.79795, 1e-4), slot);
    await tools.close();
  });

  test("the setup pose carries the authored rest tints", async () => {
    await before();
    const tint = (id) => document.slots.find((entry) => entry.id === id)?.tint ?? { r: 1, g: 1, b: 1, a: 1 };
    assert.deepEqual(tint("muzzle-glow"), { r: 1, g: 1, b: 1, a: 0 }, "the glow is invisible at rest");
    for (const slot of RINGS) assert.deepEqual(tint(slot), { r: 0xd8 / 255, g: 0xba / 255, b: 1, a: 1 }, `${slot} rest tint`);
    assert.deepEqual(tint("muzzle"), { r: 1, g: 1, b: 1, a: 1 }, "the muzzle keeps the identity tint");
    await tools.close();
  });

  test("the muzzle glow fades in and out instead of drawing opaque", async () => {
    await before();
    const at = async (time_s) => tintOf(await slotAt("shoot", time_s, "muzzle-glow"));
    assert.ok(close((await at(0)).a, 0), "transparent on the first frame");
    const bright = await at(0.03333334);
    assert.ok(close(bright.a, 1), `opaque on the flash frame, got ${bright.a}`);
    assert.ok(bright.r > bright.g && bright.g > bright.b, "the flash is the authored warm red");
    assert.ok(close((await at(0.6333333)).a, 0), "transparent again on the last frame");
    const middle = await at(0.4);
    assert.ok(middle.a > 0 && middle.a < 1, `the tail fades through ${middle.a}`);
    // The glow attachment stays visible while its tint carries the fade.
    assert.equal((await slotAt("shoot", 0.4, "muzzle-glow")).visible, true);
    await tools.close();
  });

  test("the four rings fade out before their attachments clear", async () => {
    await before();
    for (const slot of RINGS) {
      const start = tintOf(await slotAt("shoot", 0.03333334, slot));
      assert.ok(close(start.a, 1), `${slot} starts opaque`);
      const middle = tintOf(await slotAt("shoot", 0.13333334, slot));
      assert.ok(middle.a > 0 && middle.a < 1, `${slot} mid-fade alpha ${middle.a}`);
      const end = tintOf(await slotAt("shoot", 0.23333334, slot));
      assert.ok(close(end.a, 0), `${slot} ends transparent`);
      assert.ok(end.r < 1 && end.g < 1, `${slot} keeps its blue-grey colour`);
    }
    const ring2 = await slotAt("shoot", 0.20000001, "muzzle-ring2");
    assert.equal(ring2.visible, false, "ring2 clears at its authored 0.2 s");
    await tools.close();
  });

  test("the muzzle keeps its authored dim tail", async () => {
    await before();
    assert.ok(close(tintOf(await slotAt("shoot", 0.1, "muzzle")).a, 1), "opaque before the authored dim key");
    assert.ok(close(tintOf(await slotAt("shoot", 0.2, "muzzle")).a, 0x62 / 255), "the upstream 62 alpha tail holds");
    await tools.close();
  });

  test("attachment reveals keep their authored frames", async () => {
    await before();
    const shoot = document.clips.find((entry) => entry.id === "shoot");
    const track = (clip, slot) => clip.attachment_tracks.find((entry) => entry.slot === slot);
    assert.deepEqual(track(shoot, "muzzle").keys.map((key) => key.time_s), [0, 0.03333333, 0.06666667, 0.1, 0.13333334, 0.16666667, 0.2]);
    assert.deepEqual(track(shoot, "muzzle").keys.map((key) => key.attachment), [
      null,
      "muzzle.muzzle01",
      "muzzle.muzzle02",
      "muzzle.muzzle03",
      "muzzle.muzzle04",
      "muzzle.muzzle05",
      null,
    ]);
    assert.deepEqual(track(shoot, "muzzle-ring").keys.map((key) => key.time_s), [0, 0.03333333, 0.23333333]);
    for (const slot of ["muzzle-ring2", "muzzle-ring3", "muzzle-ring4"]) {
      assert.deepEqual(track(shoot, slot).keys.map((key) => key.time_s), [0, 0.03333333, 0.2]);
    }

    const portal = document.clips.find((entry) => entry.id === "portal");
    const mouth = track(portal, "mouth");
    assert.deepEqual(mouth.keys.map((key) => key.time_s), [0, 0.9, 2.266667], "the mouth reveal no longer drifts to 1.225 s");
    assert.deepEqual(mouth.keys.map((key) => key.attachment), [null, "mouth.mouth-grind", "mouth.mouth-smile"]);
    const headReveal = track(portal, "head").keys.find((key) => key.attachment).time_s;
    for (const time of [0.9, 1.1, headReveal - 0.001]) {
      assert.equal(tintOf(await slotAt("portal", time, "mouth")).a, 0, `no detached mouth at ${time}`);
    }
    assert.equal(tintOf(await slotAt("portal", headReveal, "mouth")).a, 1);
    const reveals = portal.attachment_tracks
      .filter((entry) => entry.slot !== "mouth" && entry.keys.some((key) => key.time_s > 1 && key.time_s < 2))
      .map((entry) => Math.min(...entry.keys.filter((key) => key.attachment).map((key) => key.time_s)))
      .sort((left, right) => left - right);
    assert.ok(reveals.length >= 20, `portal still reveals ${reveals.length} slots`);
    assert.ok(reveals[0] > 1 && reveals[0] < 1.2, `first reveal at ${reveals[0]} s`);
    assert.ok(reveals.at(-1) < 1.3, `last reveal at ${reveals.at(-1)} s`);
    await tools.close();
  });

  test("the portal clipping bone carries one aperture mask", async () => {
    await before();
    // A Spine clipping attachment is a clip-scoped draw-order mask. The portal
    // now uses the schema v9 equivalent: one slot range mask on the portal's own
    // `clipping` bone, keyed active for `portal` only.
    const clipping = document.slots.find((entry) => entry.id === "clipping");
    assert.equal(clipping.default_attachment, null);
    for (const clip of document.clips) {
      const track = clip.attachment_tracks.find((entry) => entry.slot === "clipping");
      assert.equal(track, undefined, `${clip.id} does not key the clipping slot`);
    }
    assert.deepEqual(document.masks, [], "no layer mask was needed");
    assert.equal(document.slot_range_masks.length, 1);
    const [aperture] = document.slot_range_masks;
    assert.equal(aperture.id, "portal-aperture");
    assert.equal(aperture.bone, "clipping");
    assert.deepEqual(aperture.range, { first: "rear-upper-arm", last: "front-fist" });
    assert.equal(aperture.invert, false);
    assert.equal(aperture.polygon.length, 4, "one rectangle is enough for a straight mouth");
    const tracks = new Map(aperture.clip_tracks.map((entry) => [entry.clip, entry.keys]));
    const shape = (keys) => keys.map(({ time_s, active, offsets }) => ({ time_s, active, offsets: offsets ?? [] }));
    assert.deepEqual(shape(tracks.get("portal")), [
      { time_s: 0, active: false, offsets: [] },
      { time_s: 1.1083333333333334, active: true, offsets: [] },
    ]);
    for (const clip of document.clips) {
      if (clip.id === "portal") continue;
      assert.deepEqual(shape(tracks.get(clip.id)), [{ time_s: 0, active: false, offsets: [] }], `${clip.id} is unclipped`);
    }
    // The reveal is one attachment step per body slot, not eighteen staggered
    // pops, and the aperture supplies the visible edge instead.
    const portal = document.clips.find((entry) => entry.id === "portal");
    const reveals = new Map(
      portal.attachment_tracks
        .filter((entry) => entry.keys.length === 2 && entry.keys[0].attachment === null)
        .map((entry) => [entry.slot, entry.keys[1].time_s]),
    );
    assert.equal(reveals.size, 17, "seventeen body slots attach together");
    assert.deepEqual([...new Set(reveals.values())], [1.1083333333333334]);
    const mouthStep = portal.color_tracks.find((entry) => entry.slot === "mouth").keys;
    assert.ok(close(mouthStep[1].time_s, 1.1083333333333334), "the face arrives with the body");
    for (const time_s of [1.09, 1.2, 3.1]) {
      const slot = await slotAt("portal", time_s, "clipping");
      assert.equal(slot.visible, false, `the clipping slot draws nothing at ${time_s} s`);
    }
    for (const time_s of [0, 1.2, 2.2]) {
      const clipped = (await sample("idle", time_s)).drawables.filter((entry) => entry.clip_mask);
      assert.deepEqual(clipped, [], `idle keeps every drawable unclipped at ${time_s} s`);
    }
    await tools.close();
  });

  test("the hoverboard extension and baked clips keep their sampled worlds", async () => {
    await before();
    const hoverboard = document.clips.find((entry) => entry.id === "hoverboard");
    assert.equal(hoverboard.mesh_deform_tracks.length, 4, "the four authored board deform tracks stay");
    for (const track of hoverboard.mesh_deform_tracks) assert.equal(track.keys.length, 13);

    const anchors = {
      0: { hip: [-53.721338, 279.367982], head: [9.116234, 423.621384], board: [-10.19841, 68.228454] },
      0.5: { hip: [-22.056107, 362.131819], head: [30.671139, 509.926545], board: [10.322237, 154.267217] },
    };
    for (const [time_s, wanted] of Object.entries(anchors)) {
      const pose = await sample("hoverboard", Number(time_s));
      const world = (id) => pose.nodes.find((node) => node.id === id).world;
      for (const [id, point] of [["hip", wanted.hip], ["head", wanted.head], ["hoverboard-controller", wanted.board]]) {
        const matrix = world(id);
        assert.ok(close(matrix.tx, point[0], 1e-3) && close(matrix.ty, point[1], 1e-3), `${id} at ${time_s} s stays at its baked pose`);
      }
    }
    // The loop still closes on the same pose.
    const start = await sample("hoverboard", 0);
    const end = await sample("hoverboard", 1);
    for (const node of start.nodes) {
      const other = end.nodes.find((entry) => entry.id === node.id);
      assert.ok(close(node.world.tx, other.world.tx, 1e-3) && close(node.world.ty, other.world.ty, 1e-3), `${node.id} loops`);
    }
    await tools.close();
  });
});
