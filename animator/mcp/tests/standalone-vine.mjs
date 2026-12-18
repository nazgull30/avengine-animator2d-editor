// Dedicated checks for the bundled vine example.
//
// The vine is the repository's path-constraint growth example: four driver
// bones shape a weighted path, a thirteen-bone chain rides it in chain-scale
// placement, and the Grow clip keys the drivers, the path spacing, the growing
// scale and the slot colour. Sway stays a looped idle sway on the same drivers.
//
// Run with: node --test animator/mcp/tests/standalone-vine.mjs
//
// The upstream Spine project is third-party data and is not committed. To
// compare sampled landmarks against it, generate a JSON file of
// `{ samples: [{ clip, time_s, nodes: { "<id>": [x, y] } }] }` from
// EsotericSoftware/spine-runtimes at cdcc18c (examples/vine/export/vine-pro.json)
// and point ANIMATOR_VINE_REFERENCE at it; the comparison is skipped without it.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";

import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const projectDir = join(repoRoot, "examples/vine");
const envelope = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};

const DRIVERS = ["vine-control1", "vine-control2", "vine-control3", "vine-control4"];
const CHAIN = Array.from({ length: 13 }, (_, index) => `vine${index + 1}`);
const GROW_END = 11.433333;

describe("vine example", () => {
  const open = async () => {
    const tools = await createStandalone();
    const text = await readFile(join(projectDir, "animator.ron"), "utf8");
    const opened = envelope(await tools.call("animator_open", { content: text }));
    assert.equal(opened.ok, true);
    return { tools, text, opened };
  };

  test("is a schema v8 weighted path rig with four drivers and a thirteen-bone chain", async () => {
    const { tools } = await open();
    try {
      const snapshot = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
      const document = snapshot.document;
      assert.equal(document.schema_version, 8);
      const nodes = new Map(document.skeleton.nodes.map((node) => [node.id, node]));
      for (const id of DRIVERS) assert.ok(nodes.has(id), `missing driver ${id}`);
      for (const [index, id] of CHAIN.entries()) {
        const node = nodes.get(id);
        assert.ok(node, `missing chain bone ${id}`);
        assert.equal(node.length, 74);
        assert.equal(node.parent, index === 0 ? "root" : CHAIN[index - 1]);
      }
      assert.deepEqual([...nodes.keys()].filter((id) => id.startsWith("segment_")), []);

      assert.equal(document.constraints.length, 1);
      const constraint = document.constraints[0];
      assert.equal(constraint.kind.kind, "weighted_path");
      assert.equal(constraint.kind.mode, "chain_scale");
      assert.deepEqual(constraint.kind.chain, CHAIN);
      assert.ok(constraint.kind.spacing > 0);

      const path = constraint.kind.path;
      const points = [path.start, ...path.segments.flatMap((segment) => [segment.control1, segment.control2, segment.to])];
      assert.equal(path.segments.length, 5);
      assert.equal(points.length, 16);
      const driven = new Set();
      for (const point of points) {
        assert.ok(point.influences.length >= 1);
        const total = point.influences.reduce((sum, influence) => sum + influence.weight, 0);
        assert.ok(Math.abs(total - 1) < 1e-6);
        for (const influence of point.influences) {
          assert.ok(DRIVERS.includes(influence.node), `unexpected driver ${influence.node}`);
          driven.add(influence.node);
        }
      }
      assert.deepEqual([...driven].sort(), [...DRIVERS].sort());
    } finally {
      await tools.close();
    }
  });

  test("Grow keys the drivers, path spacing, growth scale and slot colour", async () => {
    const { tools } = await open();
    try {
      const snapshot = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
      const grow = snapshot.document.clips.find((clip) => clip.id === "grow");
      assert.equal(grow.duration_s, GROW_END);
      assert.equal(grow.looping, false);
      const tracks = new Map(grow.transform_tracks.map((track) => [track.node, track]));
      for (const id of DRIVERS) {
        assert.ok(tracks.get(id)?.rotation.length >= 4, `${id} rotation keys`);
        assert.ok(tracks.get(id)?.scale.length >= 3, `${id} scale keys`);
      }
      const vine1 = tracks.get("vine1");
      assert.ok(vine1?.scale.length >= 3);

      assert.equal(grow.path_tracks.length, 1);
      const spacing = grow.path_tracks[0].spacing;
      assert.ok(spacing.length >= 3);
      assert.ok(spacing.every((key) => key.value > 0));
      // The chain starts collapsed and grows past its authored 74 unit pitch.
      assert.ok(spacing[0].value < 1);
      assert.ok(spacing.some((key) => key.value > 88));

      assert.equal(grow.color_tracks.length, 1);
      const colors = grow.color_tracks[0].keys;
      assert.equal(colors.length, 2);
      assert.equal(colors.at(-1).time_s.toFixed(6), "10.366667");
      const rgba = colors[0].color;
      assert.deepEqual(
        [rgba.r, rgba.g, rgba.b, rgba.a].map((channel) => Math.round(channel * 255)),
        [255, 203, 115, 255],
      );
      const end = colors[1].color;
      assert.deepEqual(
        [end.r, end.g, end.b, end.a].map((channel) => Math.round(channel * 255)),
        [254, 250, 255, 255],
      );
    } finally {
      await tools.close();
    }
  });

  test("Sway stays a looped five second idle sway on the drivers", async () => {
    const { tools } = await open();
    try {
      const snapshot = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
      const sway = snapshot.document.clips.find((clip) => clip.id === "sway");
      assert.equal(sway.duration_s, 5);
      assert.equal(sway.looping, true);
      const tracks = new Map(sway.transform_tracks.map((track) => [track.node, track]));
      for (const id of DRIVERS) assert.ok(tracks.get(id)?.rotation.length >= 8, `${id} sway keys`);
      for (const id of CHAIN) assert.equal(tracks.has(id), false, `${id} must not be keyed`);

      const tips = [];
      for (const step of [0, 1, 2, 3, 4]) {
        const sample = envelope(await tools.call("animator_sample", { clip: "sway", skin: "vine", time_s: step * 1.25 }));
        const tip = sample.sample.nodes.find((node) => node.id === "vine13");
        tips.push(tip.world);
      }
      const range = Math.max(...tips.map((tip) => tip.tx)) - Math.min(...tips.map((tip) => tip.tx));
      assert.ok(range > 60, `idle sway x range ${range}`);
      const loop = envelope(await tools.call("animator_sample", { clip: "sway", skin: "vine", time_s: 5 }));
      const closed = loop.sample.nodes.find((node) => node.id === "vine13");
      assert.ok(Math.hypot(closed.world.tx - tips[0].tx, closed.world.ty - tips[0].ty) < 0.01);
    } finally {
      await tools.close();
    }
  });

  test("Grow grows the chain, keeps it finite and reopens byte-identically", async () => {
    const { tools, text } = await open();
    try {
      const starts = ["vine1", "vine13"];
      const at = async (time_s) => {
        const sample = envelope(await tools.call("animator_sample", { clip: "grow", skin: "vine", time_s }));
        const byId = new Map(sample.sample.nodes.map((node) => [node.id, node.world]));
        return { base: byId.get(starts[0]), tip: byId.get(starts[1]) };
      };
      const first = await at(0);
      const grown = await at(7.6);
      const last = await at(GROW_END);
      assert.ok(Math.hypot(first.base.tx, first.base.ty) < 12);
      assert.ok(last.tip.ty > 780, `settled tip y ${last.tip.ty}`);
      const middle = await at(3.4);
      // Check the last bone's origin both between driver scale keys and at
      // full extension of the drivers. Small spacing errors compound over 12 spans.
      for (const [pose, x, y] of [[middle, 48.27, 1001.56], [grown, 7.49, 876.82]]) {
        const drift = Math.hypot(pose.tip.tx - x, pose.tip.ty - y);
        assert.ok(drift < 4, `Grow tip drift ${drift} near (${x}, ${y})`);
      }
      for (const pose of [first, grown, last, middle]) {
        for (const point of [pose.base, pose.tip]) {
          assert.ok(Number.isFinite(point.tx) && Number.isFinite(point.ty));
        }
      }

      const exported = envelope(await tools.call("animator_export", { format: "ron" }));
      assert.equal(exported.document, text, "reopening and exporting keeps the file bytes");
    } finally {
      await tools.close();
    }
  });

  test("keeps the third-party licence beside the document", async () => {
    const licence = await readFile(join(projectDir, "license.txt"), "utf8");
    assert.ok(licence.trim().length > 0);
    assert.match(licence, /commercial use/i);
  });

  test("matches the upstream landmarks when reference data is supplied", async (t) => {
    const referencePath = process.env.ANIMATOR_VINE_REFERENCE;
    if (!referencePath) {
      t.skip("set ANIMATOR_VINE_REFERENCE to a JSON of upstream landmark samples");
      return;
    }
    const reference = JSON.parse(await readFile(referencePath, "utf8"));
    const { tools } = await open();
    try {
      // The reference estimates segment lengths with four chords, then
      // subdivides each cubic into ten chords for distance lookup.
      const tolerance = 40;
      let worst = 0;
      for (const sample of reference.samples) {
        const sampled = envelope(await tools.call("animator_sample", { clip: sample.clip, skin: "vine", time_s: sample.time_s }));
        const byId = new Map(sampled.sample.nodes.map((node) => [node.id, node.world]));
        for (const [id, [x, y]] of Object.entries(sample.nodes)) {
          const world = byId.get(id);
          const distance = Math.hypot(world.tx - x, world.ty - y);
          worst = Math.max(worst, distance);
          assert.ok(distance <= tolerance, `${id} at ${sample.clip}@${sample.time_s}: ${distance.toFixed(2)}`);
        }
      }
      assert.ok(worst <= tolerance);
    } finally {
      await tools.close();
    }
  });
});
