// Bundled tank example: keyed path travel for the tread band.
//
//   node --test scripts/tank-example.test.mjs
//
// The tank is the repository's only tracked rig. Its thirty-six tread links
// used to carry a baked transform track each; they now ride one closed
// `bone_path` constraint whose `start` channel is keyed in the **Drive** clip,
// so the band travels the authored loop instead of being approximated per
// link. This suite reads the committed document through the prebuilt WASM
// store, so it is a Node-only check with no browser and no Cargo build:
//
//   1. the document is schema v8 and carries one contiguous 36-link chain on a
//      closed path, with no per-tread transform track left in either clip;
//   2. the keyed travel starts at the loop start, stays monotonic and ends one
//      whole loop later at the clip end, so the cycle loops without a seam;
//   3. every link stays on the authored band all cycle and the eleven wheels
//      roll with the band while their axles move within the rim tolerance;
//   4. the **Shoot** clip keeps its recoil and its smoke scale expansion while
//      the five layered smoke slots fade to transparent through slot opacity.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";

import { createStandalone } from "../animator/mcp/standalone.mjs";

const scriptsRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptsRoot, "..");
const docPath = join(repoRoot, "examples/tank/animator.ron");
const LICENSE = join(repoRoot, "examples/tank/license.txt");

const TREADS = Array.from({ length: 36 }, (_, i) => `tread_${String(i + 1).padStart(2, "0")}`);
const PUFFS = ["puff_1", "puff_2", "puff_3", "puff_4", "puff_5"];
/** Wheel art is drawn centred on the bone, so half its image is the rim radius. */
const WHEELS = {
  wheel_big_l: 95.5,
  wheel_big_r: 95.5,
  wheel_mid_1: 68,
  wheel_mid_2: 68,
  wheel_mid_3: 68,
  wheel_mid_4: 68,
  wheel_mid_5: 68,
  wheel_mid_6: 68,
  roller_l: 35.5,
  roller_c: 35.5,
  roller_r: 35.5,
};
const BAND_TOLERANCE = 10;
const RIM_TOLERANCE = 10;

const envelope = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Distance from a point to a closed polyline. */
const toPolyline = (point, vertices) => {
  let best = Infinity;
  for (let i = 0; i < vertices.length; i += 1) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const length2 = ex * ex + ey * ey;
    const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * ex + (point.y - a.y) * ey) / length2));
    best = Math.min(best, Math.hypot(point.x - (a.x + ex * t), point.y - (a.y + ey * t)));
  }
  return best;
};

describe("tank example tread path travel", () => {
  let tools;
  let document;

  const sample = async (clip, time_s, nodes) =>
    envelope(await tools.call("animator_sample", { skin: "tank", clip, time_s, nodes })).sample;
  const worldPoints = (sampleResult, ids) =>
    Object.fromEntries(ids.map((id) => {
      const node = sampleResult.nodes.find((entry) => entry.id === id);
      return [id, { x: node.world.tx, y: node.world.ty }];
    }));

  test.before(async () => {
    tools = await createStandalone();
    envelope(await tools.call("animator_open", { content: await readFile(docPath, "utf8") }));
    document = envelope(await tools.call("animator_inspect", { mode: "snapshot" })).document;
  });

  test.after(async () => {
    await tools.close();
  });

  test("schema v8 carries the whole band on one closed path", () => {
    assert.equal(document.schema_version, 8);
    const constraints = (document.constraints ?? []).filter((entry) => entry.kind.kind === "bone_path");
    assert.equal(constraints.length, 1);
    const [path] = constraints;
    assert.deepEqual(path.kind.chain, TREADS, "the chain is the thirty-six links in order");
    const parents = new Map(document.skeleton.nodes.map((node) => [node.id, node.parent]));
    for (let i = 1; i < TREADS.length; i += 1) {
      assert.equal(parents.get(TREADS[i]), TREADS[i - 1], `${TREADS[i]} is a child of ${TREADS[i - 1]}`);
    }
    assert.equal(path.kind.path.closed, true);
    assert.ok(path.kind.path.segments.length > 0);
    assert.ok(path.kind.spacing > 0, "one link of the band is a positive joint distance");
    assert.equal(path.enabled, true);
    assert.equal(path.blend, 1);
  });

  test("every clip animates the band through the path, not per link", () => {
    for (const clip of document.clips) {
      assert.deepEqual(
        clip.transform_tracks.filter((track) => TREADS.includes(track.node)).map((track) => track.node),
        [],
        `${clip.id} carries no per-tread transform track`,
      );
    }
    const drive = document.clips.find((clip) => clip.id === "drive");
    assert.equal(drive.path_tracks.length, 1);
    assert.equal(drive.path_tracks[0].spacing.length, 0, "the joint distance stays authored");
  });

  test("the keyed travel is one whole loop per cycle", async () => {
    const drive = document.clips.find((clip) => clip.id === "drive");
    const [track] = drive.path_tracks;
    const keys = track.start;
    assert.ok(keys.length >= 8, `expected a sampled travel curve, got ${keys.length} keys`);
    assert.equal(keys[0].time_s, 0);
    assert.equal(keys.at(-1).time_s, drive.duration_s);
    for (let i = 1; i < keys.length; i += 1) {
      assert.ok(keys[i].value >= keys[i - 1].value, `travel never reverses at ${keys[i].time_s}s`);
    }
    // A closed path repeats with its own arc length, so ending exactly one
    // length later is what makes the cycle seamless.
    const constraint = document.constraints.find((entry) => entry.id === track.constraint);
    const segments = constraint.kind.path.segments;
    let loop = distance(constraint.kind.path.start, segments[0].to);
    for (let i = 1; i < segments.length; i += 1) loop += distance(segments[i - 1].to, segments[i].to);
    loop += distance(segments.at(-1).to, constraint.kind.path.start);
    assert.ok(
      Math.abs(keys.at(-1).value - loop) < loop * 0.02,
      `the cycle covers one loop (${keys.at(-1).value.toFixed(1)} of ${loop.toFixed(1)} units)`,
    );

    const startPose = await sample("drive", 0, TREADS);
    const endPose = await sample("drive", drive.duration_s, TREADS);
    const start = worldPoints(startPose, TREADS);
    const end = worldPoints(endPose, TREADS);
    const seam = Math.max(...TREADS.map((id) => distance(start[id], end[id])));
    assert.ok(seam < 0.5, `the loop seam closes (worst link moved ${seam.toFixed(3)} units)`);
  });

  test("every wheel rolls the keyed distance and settles with the band", async () => {
    const drive = document.clips.find((clip) => clip.id === "drive");
    const keys = drive.path_tracks[0].start;
    const loop = keys.at(-1).value;
    // Normalized reference beats: the suspension settles after travel stops.
    for (const [time, fraction] of [[2, 0.275], [3.5, 0.7], [4.833333, 1]]) {
      const key = keys.find((entry) => Math.abs(entry.time_s - time) < 0.001);
      assert.ok(key && Math.abs(key.value / loop - fraction) < 0.001, `drive beat at ${time}s`);
    }
    const wheels = Object.keys(WHEELS);
    const start = await sample("drive", 0, wheels);
    for (let i = 1; i < keys.length; i += 1) {
      const a = keys[i - 1];
      const b = keys[i];
      // Check interpolation too, including the final hold and loop wrap.
      for (const t of [0.5, 1]) {
        const time = a.time_s + t * (b.time_s - a.time_s);
        const travel = a.value + t * (b.value - a.value);
        const pose = await sample("drive", time, wheels);
        for (const { id, world } of pose.nodes) {
          const initial = start.nodes.find((node) => node.id === id).world;
          const scale = Math.hypot(initial.m11, initial.m21);
          assert.ok(Math.abs(scale - 1) < 0.02, `${id} retains its authored size`);
          const angle = Math.atan2(initial.m21, initial.m11) + travel / (WHEELS[id] * scale);
          const error = Math.hypot(world.m11 - scale * Math.cos(angle), world.m21 - scale * Math.sin(angle));
          assert.ok(error < 0.0001, `${id} slips at ${time}s`);
        }
      }
    }
  });

  test("the band stays on the authored loop and on the eleven wheels", async () => {
    const drive = document.clips.find((clip) => clip.id === "drive");
    const rest = worldPoints(await sample("drive", 0, [...TREADS, ...Object.keys(WHEELS)]), [...TREADS, ...Object.keys(WHEELS)]);
    const band = TREADS.map((id) => rest[id]);
    const steps = 137;
    const moving = new Set();
    const wheelGaps = [];
    for (let step = 0; step <= steps; step += 1) {
      const time_s = (drive.duration_s * step) / steps;
      const pose = await sample("drive", time_s, [...TREADS, ...Object.keys(WHEELS)]);
      const points = worldPoints(pose, [...TREADS, ...Object.keys(WHEELS)]);
      const offBand = Math.max(...TREADS.map((id) => toPolyline(points[id], band)));
      assert.ok(offBand <= BAND_TOLERANCE, `at ${time_s.toFixed(2)}s the band stays on the loop (${offBand.toFixed(2)} units)`);
      for (const [id, radius] of Object.entries(WHEELS)) {
        const { world } = pose.nodes.find((node) => node.id === id);
        wheelGaps.push(toPolyline(points[id], band) - radius * Math.hypot(world.m11, world.m21));
        if (distance(points[id], rest[id]) > 0.5) moving.add(id);
      }
    }
    assert.equal(moving.size, 11, "all eleven axles respond to the bumps");
    const lowest = Math.min(...wheelGaps);
    const highest = Math.max(...wheelGaps);
    assert.ok(lowest >= -RIM_TOLERANCE, `no wheel sinks into the band (${lowest.toFixed(2)} units inside the rim)`);
    assert.ok(highest <= RIM_TOLERANCE, `no wheel floats off the band (${highest.toFixed(2)} units outside the rim)`);
  });

  test("shoot keeps the recoil and the smoke expansion", async () => {
    const shoot = document.clips.find((clip) => clip.id === "shoot");
    const samples = [];
    for (let step = 0; step <= 8; step += 1) {
      const time_s = (shoot.duration_s * step) / 8;
      samples.push({ time_s, sample: await sample("shoot", time_s, ["muzzle", "cannon_mount", ...PUFFS]) });
    }
    const muzzle = samples.map(({ sample: pose }) => worldPoints(pose, ["muzzle"]).muzzle);
    const travel = Math.max(...muzzle.map((point) => distance(point, muzzle[0])));
    assert.ok(travel > 20, `the muzzle still recoils (${travel.toFixed(1)} units)`);

    const scalePeak = PUFFS.map((id) => Math.max(...samples.map(({ sample: pose }) => pose.nodes.find((node) => node.id === id).local.scale.x)));
    for (const [index, peak] of scalePeak.entries()) {
      assert.ok(peak > 1.5, `${PUFFS[index]} still expands (peak scale ${peak.toFixed(2)})`);
    }
  });

  test("the five layered smoke slots fade through slot opacity", async () => {
    const shoot = document.clips.find((clip) => clip.id === "shoot");
    assert.equal(shoot.color_tracks.length, PUFFS.length, "one colour track per layered smoke slot");
    const slots = new Set(shoot.color_tracks.map((track) => track.slot));
    for (const id of PUFFS) assert.ok(slots.has(`slot.${id}`), `slot.${id} fades`);

    const alphaAt = async (time_s) => {
      const pose = await sample("shoot", time_s, []);
      const slots = Object.fromEntries((pose.slots ?? []).map((slot) => [slot.id, slot]));
      return PUFFS.map((id) => slots[`slot.${id}`]?.tint?.a ?? 1);
    };
    const early = await alphaAt(0.6);
    const late = await alphaAt(shoot.duration_s);
    assert.deepEqual(early, [1, 1, 1, 1, 1], "the smoke is opaque while it expands");
    assert.deepEqual(late, [0, 0, 0, 0, 0], "every layer is fully transparent by the last frame");
  });

  test("the pack keeps its upstream terms", async () => {
    const license = await readFile(LICENSE, "utf8");
    assert.match(license, /Esoteric Software LLC/);
    assert.match(license, /may not be used for commercial use/);
  });
});
