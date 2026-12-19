// The Spineboy portal reveal: one aperture clip mask instead of staggered pops.
//
// The example used to reveal the character out of the portal with eighteen
// attachment keys staggered across 0.18 s: at 1.15 s the legs stood alone as
// whole sprites, the torso joined them at 1.19 s and the head only at 1.29 s, so
// any single frame in between showed a dismembered pose and only 24 fps playback
// hid the pops. The document now attaches every body part at the first reveal
// time and clips the whole body range with one static aperture polygon on the
// portal's own `clipping` bone, which cuts the character while he travels through
// the mouth. This file pins that arrangement through the standalone MCP surface,
// so a document or tool regression fails here instead of in a screenshot.
//
// Coverage:
//
//   1. the portal clip keeps one reveal key per body slot, all at the same time,
//      while the non-reveal attachment keys (the mouth expression) survive;
//   2. the mask covers the body draw order only, keeps its aperture polygon and
//      carries an inactive key for every other clip, so unrelated clips and the
//      portal's own flare and background slots are never clipped;
//   3. sampling before, during and after the reveal resolves the mask on the body
//      drawables and shows the boundary advancing instead of parts popping in;
//   4. the example still round-trips through export and reopen.
//
// Run with: node --test animator/mcp/tests/standalone-spineboy-portal.mjs

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { composeTargets } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const spineboy = await readFile(join(repoRoot, "examples/spineboy/animator.ron"), "utf8");

const BODY = [
  "rear-upper-arm", "rear-bracer", "gun", "rear-foot", "rear-thigh", "rear-shin",
  "neck", "torso", "front-upper-arm", "head", "eye", "front-thigh", "front-foot",
  "front-shin", "mouth", "goggles", "front-bracer", "front-fist",
];
const REVEAL_S = 1.1083333333333334;
const MASK = "portal-aperture";
const SKIN = "spineboy";

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

/// A polygon that is the *hidden* side of the aperture at a sampled time.
const inside = (polygon, point) => {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    ) {
      hit = !hit;
    }
  }
  return hit;
};

const inverse = (matrix) => {
  const determinant = matrix.m11 * matrix.m22 - matrix.m12 * matrix.m21;
  const inverse = {
    m11: matrix.m22 / determinant,
    m12: -matrix.m12 / determinant,
    m21: -matrix.m21 / determinant,
    m22: matrix.m11 / determinant,
  };
  inverse.tx = -(inverse.m11 * matrix.tx + inverse.m12 * matrix.ty);
  inverse.ty = -(inverse.m21 * matrix.tx + inverse.m22 * matrix.ty);
  return inverse;
};

describe("spineboy portal reveal", () => {
  let tools;
  let opened;

  before(async () => {
    tools = composeTargets(await createStandalone());
    opened = envelopeOf(await tools.call("animator_open", { content: spineboy }));
  });

  after(async () => {
    await tools.close();
  });

  const sampleAt = async (clip, time_s) =>
    envelopeOf(await tools.call("animator_sample", { clip, skin: SKIN, time_s })).sample;

  test("the document opens as a v9 example with the portal clip intact", async () => {
    assert.equal(opened.ok, true);
    assert.equal(opened.summary.name, "Spineboy");
    assert.equal(opened.summary.default_skin, SKIN);
    assert.deepEqual(opened.summary.clip_ids, [
      "aim", "death", "hoverboard", "idle", "idle-turn", "jump", "portal", "run",
      "run-to-idle", "shoot", "walk",
    ]);
    // The summary counts the document's layer masks; the portal aperture is a
    // slot range mask, which `animator_select` reports beside them.
    const masks = envelopeOf(await tools.call("animator_select", { kinds: ["clip_mask"] })).targets;
    assert.deepEqual(masks.map((mask) => mask.id), [MASK]);
  });

  test("one reveal key per body slot, at the first reveal time", async () => {
    const snapshot = envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" })).document;
    assert.equal(snapshot.schema_version, 9);
    const portal = snapshot.clips.find((clip) => clip.id === "portal");
    const attached = portal.attachment_tracks
      .filter((track) => track.keys?.length === 2 && track.keys[0].attachment === null)
      .map((track) => track.slot)
      .sort();
    assert.deepEqual(
      attached,
      BODY.filter((slot) => slot !== "mouth").sort(),
      "every body slot attaches at one time",
    );
    for (const track of portal.attachment_tracks) {
      if (!attached.includes(track.slot)) continue;
      assert.equal(track.keys[1].time_s, REVEAL_S, `${track.slot} attaches at the reveal start`);
      assert.ok(track.keys[1].attachment !== null, `${track.slot} attaches real art`);
    }
    // The mouth keeps its own expression timing: it is a face cue, not the reveal.
    const mouth = portal.attachment_tracks.find((track) => track.slot === "mouth");
    assert.ok(mouth.keys.length >= 2);
    assert.ok(mouth.keys.some((key) => key.time_s !== REVEAL_S));
  });

  test("the aperture covers the body range and no other clip", async () => {
    const targets = envelopeOf(await tools.call("animator_select", { kinds: ["clip_mask"] })).targets;
    assert.equal(targets.length, 1);
    const [mask] = targets;
    assert.equal(mask.id, MASK);
    assert.equal(mask.bone, "clipping");
    assert.deepEqual(mask.range, { first: "rear-upper-arm", last: "front-fist" });
    assert.equal(mask.invert, false);
    assert.ok(mask.polygon.length >= 3);
    const tracks = new Map(mask.clip_tracks.map((track) => [track.clip, track.keys]));
    assert.deepEqual(
      tracks.get("portal"),
      [
        { time_s: 0, active: false, offsets: [] },
        { time_s: REVEAL_S, active: true, offsets: [] },
      ],
      "the aperture opens exactly when the reveal starts",
    );
    for (const [clip, keys] of tracks) {
      if (clip === "portal") continue;
      assert.deepEqual(
        keys,
        [{ time_s: 0, active: false, offsets: [] }],
        `${clip} turns the aperture off`,
      );
    }
  });

  test("sampling cuts the body instead of popping parts in", async () => {
    const targets = envelopeOf(await tools.call("animator_select", { kinds: ["clip_mask"] })).targets;
    const [mask] = targets;
    const rows = [];
    for (const time_s of [REVEAL_S, 1.15, 1.2, 1.26, 1.3, 1.5]) {
      const sample = await sampleAt("portal", time_s);
      const bone = inverse(sample.nodes.find((node) => node.id === mask.bone).world);
      const body = sample.drawables.filter(
        (drawable) => BODY.includes(drawable.slot) && drawable.attachment_id !== null,
      );
      const hidden = body.filter((drawable) => {
        const point = {
          x: bone.m11 * drawable.attachment_world.tx + bone.m12 * drawable.attachment_world.ty + bone.tx,
          y: bone.m21 * drawable.attachment_world.tx + bone.m22 * drawable.attachment_world.ty + bone.ty,
        };
        return !inside(mask.polygon, point);
      });
      rows.push({ time_s, body: body.length, hidden: hidden.length });
      // Every body drawable belongs to the aperture: no part escapes the clip.
      assert.ok(
        body.every((drawable) => drawable.clip_mask === MASK || drawable.clip_mask === undefined),
        `only ${MASK} clips the body at ${time_s} s`,
      );
    }
    assert.deepEqual(
      rows.map((row) => row.body),
      [18, 18, 18, 18, 18, 18],
      "all body parts are attached from the first reveal frame",
    );
    const hidden = rows.map((row) => row.hidden);
    assert.ok(hidden[0] === 18, `every part is behind the aperture at the start (${hidden[0]})`);
    assert.ok(hidden[hidden.length - 1] === 0, `every part has passed at the end (${hidden[hidden.length - 1]})`);
    for (let index = 1; index < hidden.length; index += 1) {
      assert.ok(
        hidden[index] <= hidden[index - 1],
        `the reveal never puts a part back behind the aperture (${hidden.join("/")})`,
      );
    }
  });

  test("an unrelated clip never sees the aperture", async () => {
    for (const clip of ["idle", "walk", "shoot"]) {
      const sample = await sampleAt(clip, 0);
      assert.equal(
        sample.drawables.filter((drawable) => drawable.clip_mask).length,
        0,
        `${clip} is unclipped at 0 s`,
      );
    }
  });

  test("the example round-trips through export", async () => {
    const exported = envelopeOf(await tools.call("animator_export", { format: "ron" }));
    const reopened = envelopeOf(await tools.call("animator_open", { content: exported.document }));
    assert.equal(reopened.ok, true);
    const masks = envelopeOf(await tools.call("animator_select", { kinds: ["clip_mask"] })).targets;
    assert.deepEqual(masks.map((mask) => mask.id), [MASK]);
    assert.deepEqual(reopened.summary.clip_ids, opened.summary.clip_ids);
    // The atlas map and the licence beside the document are not the mask's business.
    assert.match(exported.document, /"spineboy": "parts\/spineboy\.png"/);
  });
});
