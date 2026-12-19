// Reference projects for downstream visual regression.
//
//   node --test reference/projects.test.mjs
//
// The five projects cover a simple chain, a complex rig, a mechanical
// object, a deforming mesh and a shape-only fixture. Each document is loaded
// through the committed WASM package in Node, so no browser, Cargo build or
// capture is involved. The snapshots below are text metrics taken from the
// shared sampler: world translations for every node and every visible
// attachment, the silhouette bounds and, for mesh attachments, the skinned
// vertex positions. A downstream visual test can compare a rendered frame
// against these anchors even when it cannot run this sampler.
//
// Regenerate the committed snapshot after an intended pose change with:
//
//   UPDATE_REFERENCE_METRICS=1 node --test reference/projects.test.mjs

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, test } from "node:test";

const referenceRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(referenceRoot, "..");
const pkgDir = join(repoRoot, "animator/crates/wasm/pkg");
const metricsPath = join(referenceRoot, "metrics.json");
const updateMetrics = process.env.UPDATE_REFERENCE_METRICS === "1";

/** Documented sampling points. Poses use `time_s: 0` because the sampler
 * requires the field even when a named pose replaces the clip. */
const PROJECTS = [
  {
    id: "orbit",
    role: "mechanical object",
    dir: "examples/orbit",
    skin: "orbit",
    samples: [
      { id: "wave@0.0", clip: "wave", time_s: 0 },
      { id: "wave@0.5", clip: "wave", time_s: 0.5 },
      { id: "wave@1.0", clip: "wave", time_s: 1 },
    ],
    anchors: {
      // The wave clip lifts and lowers the right chain; these document it.
      "wave@0.0": { nodes: { pelvis: [0, 117], head: [0, 199] } },
      "wave@0.5": { nodes: { pelvis: [0, 117] } },
    },
  },
  {
    id: "chain",
    role: "simple chain",
    dir: "reference/chain",
    skin: "chain",
    samples: [
      { id: "hang", pose: "hang", time_s: 0 },
      { id: "coil", pose: "coil", time_s: 0 },
      { id: "reach", pose: "reach", time_s: 0 },
      { id: "swing@0.5", clip: "swing", time_s: 0.5 },
      { id: "swing@1.0", clip: "swing", time_s: 1 },
    ],
    anchors: {
      hang: { nodes: { tip: [150, 0] } },
      coil: { nodes: { tip: [76.022, 16.638] } },
      reach: { nodes: { tip: [141.067, 53.047] } },
    },
  },
  {
    id: "marionette",
    role: "complex rig",
    dir: "reference/marionette",
    skin: "marionette",
    samples: [
      { id: "rest", pose: "rest", time_s: 0 },
      { id: "salute", pose: "salute", time_s: 0 },
      { id: "crouch", pose: "crouch", time_s: 0 },
      { id: "wave@0.75", clip: "wave", time_s: 0.75 },
      { id: "stride@0.5", clip: "stride", time_s: 0.5 },
    ],
    anchors: {
      rest: { nodes: { hand_l: [-80, 150], hand_r: [80, 150] } },
      salute: { nodes: { hand_r: [55, 195] } },
      crouch: { nodes: { hips: [0, 60], foot_l: [-30, 15], foot_r: [30, 15] } },
    },
  },
  {
    id: "mesh",
    role: "deforming mesh",
    dir: "reference/mesh",
    skin: "mesh",
    samples: [
      { id: "flat", pose: "flat", time_s: 0 },
      { id: "arch", pose: "arch", time_s: 0 },
      { id: "wave@0.0", clip: "wave", time_s: 0 },
      { id: "wave@0.5", clip: "wave", time_s: 0.5 },
      { id: "wave@1.0", clip: "wave", time_s: 1 },
    ],
    anchors: {
      // The wave clip bends the quad; the far edge follows the second bone.
      arch: { nodes: { arm_b: [35.103, 19.177] } },
      "wave@0.5": { nodes: { arm_b: [36.018, 17.399] } },
    },
  },
  {
    id: "shear",
    role: "sheared affine fixture",
    dir: "reference/shear",
    skin: "shear",
    samples: [
      { id: "fold@0.0", clip: "fold", time_s: 0 },
      { id: "fold@0.5", clip: "fold", time_s: 0.5 },
      { id: "fold@1.0", clip: "fold", time_s: 1 },
    ],
    anchors: {
      // The arm origin follows the sheared torso: 140 * -0.15 on Y at half.
      "fold@0.5": { nodes: { torso: [0, 0], arm: [140, -21] } },
      "fold@1.0": { nodes: { arm: [140, -42] } },
    },
  },
  {
    id: "gate",
    role: "shape-only fixture",
    dir: "reference/gate",
    skin: "gate",
    samples: [
      { id: "swing@0.0", clip: "swing", time_s: 0 },
      { id: "swing@0.5", clip: "swing", time_s: 0.5 },
      { id: "drop@1.0", clip: "drop", time_s: 1 },
      { id: "drop@2.0", clip: "drop", time_s: 2 },
    ],
    anchors: {
      "swing@0.5": { nodes: { latch: [93.241, 237.499] } },
      "drop@1.0": { nodes: { bar: [0, 60], latch: [150, 60] } },
    },
  },
];

const round = (value) => {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
};

let wasm = null;
async function loadWasm() {
  if (wasm) return wasm;
  const glue = join(pkgDir, "avengine_animator_wasm.js");
  const bytes = await readFile(join(pkgDir, "avengine_animator_wasm_bg.wasm"));
  const module = await import(pathToFileURL(glue).href);
  module.initSync({ module: bytes });
  wasm = module;
  return module;
}

async function openProject(project) {
  const module = await loadWasm();
  const animator = new module.Animator();
  const text = await readFile(join(repoRoot, project.dir, "animator.ron"), "utf8");
  const loaded = JSON.parse(animator.load_ron(text));
  assert.equal(loaded.ok, true, `${project.id}: ${JSON.stringify(loaded.error)}`);
  assert.equal(loaded.revision, 0);
  return { animator, text };
}

function sampleProject(animator, project, sample) {
  const request = { skin: project.skin, time_s: sample.time_s };
  if (sample.clip) request.clip = sample.clip;
  if (sample.pose) request.pose = sample.pose;
  const envelope = JSON.parse(animator.sample_json(JSON.stringify(request)));
  assert.equal(envelope.ok, true, `${project.id}/${sample.id}: ${JSON.stringify(envelope.error)}`);
  const value = envelope.sample;
  // Mesh geometry uses the same request, exactly as the stage sources it, so
  // a pose and its deformation can never drift apart in the snapshot.
  if (
    value.drawables.some(
      ({ kind }) => kind.kind === "mesh" || kind.kind === "linked_mesh",
    )
  ) {
    const meshes = JSON.parse(animator.mesh_json(JSON.stringify(request)));
    assert.equal(meshes.ok, true, `${project.id}/${sample.id}: ${JSON.stringify(meshes.error)}`);
    value.meshes = meshes.meshes;
  }
  return value;
}

/** Text metrics for one sampled pose, rounded for stable snapshots. */
function metricsOf(sample, project, spec) {
  const nodes = {};
  for (const node of sample.nodes) nodes[node.id] = [round(node.world.tx), round(node.world.ty)];
  const slots = sample.slots.map((slot) => ({
    id: slot.id,
    attachment: slot.attachment_id,
    draw_order: slot.draw_order,
    visible: slot.visible,
    pivot: [round(slot.attachment_world.tx), round(slot.attachment_world.ty)],
  }));
  const xs = slots.map((slot) => slot.pivot[0]);
  const ys = slots.map((slot) => slot.pivot[1]);
  const bounds = [
    round(Math.min(...xs)),
    round(Math.min(...ys)),
    round(Math.max(...xs)),
    round(Math.max(...ys)),
  ];
  return {
    project: project.id,
    role: project.role,
    skin: project.skin,
    clip: spec.clip ?? null,
    pose: spec.pose ?? null,
    time_s: spec.time_s,
    nodes,
    slots,
    bounds,
    drawables: sample.drawables.length,
    meshes: (sample.meshes ?? []).map((mesh) => ({
      attachment: mesh.attachment,
      slot: mesh.slot,
      positions: mesh.positions.map(({ x, y }) => [round(x), round(y)]),
    })),
  };
}

function assertAnchors(project, sample, spec) {
  const anchors = project.anchors[spec.id]?.nodes ?? {};
  for (const [id, [tx, ty]] of Object.entries(anchors)) {
    const node = sample.nodes.find((entry) => entry.id === id);
    assert.ok(node, `${project.id}/${spec.id}: node ${id} is missing`);
    assert.ok(Math.abs(node.world.tx - tx) <= 0.01, `${project.id}/${spec.id}: ${id}.tx ${node.world.tx} != ${tx}`);
    assert.ok(Math.abs(node.world.ty - ty) <= 0.01, `${project.id}/${spec.id}: ${id}.ty ${node.world.ty} != ${ty}`);
  }
  for (const node of sample.nodes) {
    for (const value of [node.world.m11, node.world.m12, node.world.m21, node.world.m22, node.world.tx, node.world.ty]) {
      assert.ok(Number.isFinite(value), `${project.id}/${spec.id}: ${node.id} has a non-finite transform`);
    }
  }
  assert.ok(sample.slots.every((slot) => Number.isFinite(slot.attachment_world.tx)), `${project.id}/${spec.id}: slot pivot is not finite`);
  for (const mesh of sample.meshes ?? []) {
    assert.ok(mesh.positions.length > 0, `${project.id}/${spec.id}: mesh ${mesh.attachment} has no vertices`);
    for (const vertex of mesh.positions) {
      assert.ok(
        Number.isFinite(vertex.x) && Number.isFinite(vertex.y),
        `${project.id}/${spec.id}: mesh ${mesh.attachment} has a non-finite vertex`
      );
    }
  }
}
const expected = JSON.parse(await readFile(metricsPath, "utf8"));
const actual = { format: 1, samples: {} };

for (const project of PROJECTS) {
  describe(`${project.id} (${project.role})`, () => {
    test("loads the committed RON and round-trips it unchanged", async () => {
      const { animator, text } = await openProject(project);
      const exported = JSON.parse(animator.export_ron());
      assert.equal(exported.ok, true);
      const reloaded = JSON.parse(new wasm.Animator().load_ron(exported.document));
      assert.equal(reloaded.ok, true);
      assert.equal(exported.document, text, `${project.id}: committed RON is not canonical`);
      // No reference fixture keys mesh geometry: a weighted mesh bends through
      // its bones and skin, so the exported document must carry no deformation
      // track and the shear fixture's fold cannot come from per-key vertices.
      assert.equal(
        /mesh_deform_tracks/.test(exported.document),
        false,
        `${project.id}: the fixture authored mesh deformation keys`,
      );
    });

    test("keeps its rig structure", async () => {
      const { animator } = await openProject(project);
      const summary = JSON.parse(animator.rig_summary_json("{}"));
      assert.equal(summary.ok, true);
      const expectedChains = { orbit: 6, chain: 1, marionette: 9, mesh: 1, gate: 3, shear: 1 }[project.id];
      assert.equal(summary.total_chains, expectedChains);
    });

    for (const spec of project.samples) {
      test(`reference pose ${spec.id}`, async () => {
        const { animator } = await openProject(project);
        const first = sampleProject(animator, project, spec);
        const second = sampleProject(animator, project, spec);
        assert.deepEqual(first, second, `${project.id}/${spec.id}: sampling is not deterministic`);
        assertAnchors(project, first, spec);
        if (spec.pose === "arch") {
          // The quad edge opposite the root follows the second bone.
          const [meshEntry] = first.meshes;
          assert.ok(meshEntry, `${project.id}/${spec.id}: mesh geometry is missing`);
          const far = meshEntry.positions[2];
          assert.ok(
            far.x < 72 && far.y > 10,
            `${project.id}/${spec.id}: mesh did not deform`
          );
        }
        actual.samples[`${project.id}/${spec.id}`] = metricsOf(first, project, spec);
      });
    }
  });
}

test("committed metrics match the sampled reference poses", async (t) => {
  if (updateMetrics) {
    await writeFile(metricsPath, `${JSON.stringify(actual, null, 2)}\n`);
    t.diagnostic(`updated ${metricsPath}`);
    return;
  }
  assert.deepEqual(actual, expected);
});
