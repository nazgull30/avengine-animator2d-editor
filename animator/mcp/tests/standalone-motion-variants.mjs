// Deterministic motion-variant preview and interval bake over the committed
// WebAssembly package.
//
// The same closed `MotionVariantsRequest` drives two calls: `animator_variants`
// previews the overlay without mutating anything, and `animator_apply` with
// `bake_motion_variant` writes a selected interval into editable local keys in
// one revision. The test compares the preview locals with the baked document's
// samples at every frame, checks that keys outside the interval survive, and
// verifies rollback on a rejected bake.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const orbitRon = await readFile(join(repoRoot, "examples/orbit/animator.ron"), "utf8");

const envelope = (result) => JSON.parse(result.content[0].text);

const TIMES = [0.5, 0.75, 1, 1.25, 1.5];
const NODES = ["forearm.R", "root", "pelvis", "head"];

const request = () => ({
  clip: "wave",
  skin: "orbit",
  seed: 5,
  count: 2,
  key_interval_s: 0.5,
  channels: [
    {
      node: "forearm.R",
      translation_units: { x: 0.15, y: 0 },
      rotation_rad: 0.1,
    },
  ],
  support: { node: "forearm.R" },
  sample_count: 21,
});

const bake = (extra = {}) => ({
  type: "bake_motion_variant",
  request: request(),
  variant: 0,
  start_s: 0.5,
  end_s: 1.5,
  fps: 20,
  ...extra,
});

async function openOrbit(tools) {
  const opened = envelope(await tools.call("animator_open", { content: orbitRon }));
  assert.equal(opened.ok, true);
  assert.equal(opened.revision, 0);
}

function localOf(sample, nodeId) {
  const node = sample.nodes.find((entry) => entry.id === nodeId);
  assert.ok(node, `sample has node ${nodeId}`);
  return node.local;
}

function assertLocal(actual, expected, label) {
  for (const field of ["translation", "scale"]) {
    assert.ok(
      Math.abs(actual[field].x - expected[field].x) <= 1e-9,
      `${label} ${field}.x ${actual[field].x} != ${expected[field].x}`,
    );
    assert.ok(
      Math.abs(actual[field].y - expected[field].y) <= 1e-9,
      `${label} ${field}.y ${actual[field].y} != ${expected[field].y}`,
    );
  }
  assert.ok(
    Math.abs(actual.rotation_rad - expected.rotation_rad) <= 1e-9,
    `${label} rotation_rad ${actual.rotation_rad} != ${expected.rotation_rad}`,
  );
}

describe("standalone motion-variant preview and bake", () => {
  let tools;
  before(async () => {
    tools = await createStandalone();
  });
  after(async () => {
    await tools.close();
  });

  test("preview is deterministic and never mutates the document", async () => {
    await openOrbit(tools);
    const before = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
    const preview = envelope(
      await tools.call("animator_variants", { request: request(), times_s: TIMES, nodes: NODES }),
    );
    assert.equal(preview.ok, true);
    assert.equal(preview.revision, 0);
    assert.equal(preview.variants.length, 2);
    assert.deepEqual(
      preview.variants.map((variant) => variant.index),
      [0, 1],
    );
    for (const variant of preview.variants) {
      assert.equal(variant.duration_s, 2);
      assert.ok(variant.support_drift.max_drift_units <= 1e-9);
      assert.equal(variant.samples.length, TIMES.length);
      assert.deepEqual(
        variant.samples[0].nodes.map((node) => node.id),
        NODES,
      );
    }
    assert.notDeepEqual(
      preview.variants[0].samples.map((sample) => sample.nodes[0].local),
      preview.variants[1].samples.map((sample) => sample.nodes[0].local),
    );

    const repeat = envelope(
      await tools.call("animator_variants", { request: request(), times_s: TIMES, nodes: NODES }),
    );
    assert.deepEqual(repeat, preview);
    const after = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.deepEqual(after, before);
  });

  test("bake reproduces preview locals, preserves outside keys and undoes once", async () => {
    await openOrbit(tools);
    const preview = envelope(
      await tools.call("animator_variants", { request: request(), times_s: TIMES, nodes: NODES }),
    );
    const source = envelope(await tools.call("animator_inspect", { mode: "snapshot" })).document.clips.find(
      (clip) => clip.id === "wave",
    );
    const before = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));

    const applied = envelope(await tools.call("animator_apply", { base_revision: 0, command: bake() }));
    assert.equal(applied.ok, true);
    assert.equal(applied.revision, 1);

    const baked = envelope(await tools.call("animator_inspect", { mode: "snapshot" })).document.clips.find(
      (clip) => clip.id === "wave",
    );
    const sourceRoot = source.transform_tracks.find((track) => track.node === "root");
    const bakedRoot = baked.transform_tracks.find((track) => track.node === "root");
    const outside = (track, channel) =>
      track[channel].filter((key) => key.time_s < 0.5 || key.time_s > 1.5);
    // The support correction shifts the root inside the interval, but every
    // authored root key outside it keeps its time, value and interpolation.
    assert.deepEqual(outside(bakedRoot, "rotation"), outside(sourceRoot, "rotation"));
    assert.deepEqual(outside(bakedRoot, "translation"), outside(sourceRoot, "translation"));

    for (const time_s of TIMES) {
      const sampled = envelope(
        await tools.call("animator_sample", {
          clip: "wave",
          skin: "orbit",
          time_s,
          nodes: NODES,
        }),
      );
      assert.equal(sampled.ok, true);
      const expected = preview.variants[0].samples.find((sample) => sample.time_s === time_s);
      for (const node of expected.nodes) {
        assertLocal(localOf(sampled.sample, node.id), node.local, `${time_s}s ${node.id}`);
      }
    }

    // The bake is one revision: a single undo restores the authored clip.
    const undone = envelope(await tools.call("animator_undo", { base_revision: 1 }));
    assert.equal(undone.ok, true);
    assert.deepEqual(
      envelope(await tools.call("animator_inspect", { mode: "snapshot" })).document,
      before.document,
    );
  });

  test("a rejected bake rolls back and leaves the document untouched", async () => {
    await openOrbit(tools);
    const before = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));

    for (const [command, code] of [
      [bake({ start_s: 1.5, end_s: 0.5 }), "invalid_argument"],
      [bake({ fps: 0 }), "invalid_argument"],
      [bake({ variant: 9 }), "invalid_argument"],
      [{ ...bake(), request: { ...request(), clip: "missing" } }, "unknown_id"],
    ]) {
      const result = await tools.call("animator_apply", { base_revision: 0, command });
      assert.equal(result.isError, true);
      const body = envelope(result);
      assert.equal(body.ok, false);
      assert.equal(body.error.code, code);
    }
    assert.deepEqual(
      envelope(await tools.call("animator_inspect", { mode: "snapshot" })),
      before,
    );
  });
});
