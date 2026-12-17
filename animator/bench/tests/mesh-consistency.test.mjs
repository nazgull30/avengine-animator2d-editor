//! Reference-frame consistency for the mesh-load comparison.
//!
//! The comparison only holds if a heavier mesh load leaves every already
//! measured frame byte-identical: the same skeleton pose, the same base-rig
//! drawables and the same deformed vertices for a mesh both loads share. These
//! checks sample fixed times through the committed WebAssembly store, which is
//! the same sampler the editor and the browser harness call, and compare text
//! values instead of images so the result is reproducible on any host.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { buildLargeProject } from "../project.mjs";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "../../crates/wasm/pkg");
const glue = await import(pathToFileURL(join(packageRoot, "avengine_animator_wasm.js")).href);
glue.initSync({ module: readFileSync(join(packageRoot, "avengine_animator_wasm_bg.wasm")) });

/// Sample one clip time in a fresh store and return the shared sample record.
function sampleAt(content, timeS) {
  const store = new glue.Animator();
  try {
    const opened = JSON.parse(store.load_json(content));
    assert.equal(opened.ok, true, JSON.stringify(opened).slice(0, 300));
    const envelope = JSON.parse(
      store.sample_json(JSON.stringify({ clip: "gen.clip.0", skin: "orbit", time_s: timeS })),
    );
    assert.equal(envelope.ok, true, JSON.stringify(envelope).slice(0, 300));
    return envelope.sample;
  } finally {
    store.free();
  }
}

/// Base-rig drawables: the rig the fixture inherits from the Orbit demo.
const base = (sample) => sample.drawables.filter((drawable) => !drawable.attachment_id.startsWith("gen.mesh."));

const FRAME_TIMES = [0, 0.25, 0.5, 1, 1.75];

const lean = buildLargeProject({ meshes: 2, meshColumns: 3, meshRows: 2 });
const wide = buildLargeProject({ meshes: 6, meshColumns: 3, meshRows: 2 });

test("mesh load does not change the skeleton pose", () => {
  for (const timeS of FRAME_TIMES) {
    const light = sampleAt(lean.content, timeS);
    const heavy = sampleAt(wide.content, timeS);
    assert.deepEqual(heavy.nodes, light.nodes, `pose differs at ${timeS}s`);
    assert.deepEqual(heavy.slots.filter((slot) => !slot.id.startsWith("gen.slot.")), light.slots.filter((slot) => !slot.id.startsWith("gen.slot.")));
  }
});

test("mesh load does not change base-rig drawables", () => {
  for (const timeS of FRAME_TIMES) {
    const light = base(sampleAt(lean.content, timeS));
    const heavy = base(sampleAt(wide.content, timeS));
    assert.deepEqual(heavy, light, `base drawables differ at ${timeS}s`);
  }
});

test("a mesh shared by both loads deforms identically", () => {
  for (const timeS of FRAME_TIMES) {
    const light = sampleAt(lean.content, timeS).drawables.find((drawable) => drawable.attachment_id === "gen.mesh.0");
    const heavy = sampleAt(wide.content, timeS).drawables.find((drawable) => drawable.attachment_id === "gen.mesh.0");
    assert.ok(light && heavy, "gen.mesh.0 must be drawn in both loads");
    assert.deepEqual(heavy.kind.vertices, light.kind.vertices, `vertices differ at ${timeS}s`);
    assert.deepEqual(heavy.kind.triangles, light.kind.triangles);
  }
});

test("repeated samples of one frame are identical", () => {
  const first = sampleAt(lean.content, 0.5);
  const second = sampleAt(lean.content, 0.5);
  assert.deepEqual(second, first);
});

test("drawable count follows the mesh count", () => {
  const light = sampleAt(lean.content, 0.5);
  const heavy = sampleAt(wide.content, 0.5);
  const lightMeshes = light.drawables.filter((drawable) => drawable.kind.kind === "mesh").length;
  const heavyMeshes = heavy.drawables.filter((drawable) => drawable.kind.kind === "mesh").length;
  assert.equal(lightMeshes, 2);
  assert.equal(heavyMeshes, 6);
  assert.equal(heavy.drawables.length - light.drawables.length, 4);
});

/// The controls `sample-isolation.mjs` measures must stay loadable and keep the
/// same drawables, otherwise a timing difference would be a document difference.
test("frame controls keep the sampled drawables", () => {
  const document = JSON.parse(lean.content);
  const base = sampleAt(lean.content, 0.5).drawables.map((drawable) => drawable.attachment_id).sort();
  const strip = (kind) => {
    const copy = structuredClone(document);
    for (const clip of copy.clips) {
      if (kind === "no-deform" || kind === "no-tracks") clip.mesh_deform_tracks = [];
      if (kind === "no-tracks") clip.transform_tracks = [];
    }
    if (kind === "rigid") {
      for (const skin of copy.skins) {
        for (const slot of skin.slots) {
          for (const attachment of slot.attachments) {
            if (attachment.kind?.kind !== "mesh") continue;
            const count = attachment.kind.vertices.length;
            attachment.kind.bone_influences = [{ bone: slot.bone ?? "root", weights: Array(count).fill(1) }];
          }
        }
      }
    }
    return JSON.stringify(copy);
  };
  for (const kind of ["no-deform", "no-tracks", "rigid"]) {
    const sample = sampleAt(strip(kind), 0.5);
    assert.deepEqual(sample.drawables.map((drawable) => drawable.attachment_id).sort(), base, `${kind} changed the drawables`);
  }
});
