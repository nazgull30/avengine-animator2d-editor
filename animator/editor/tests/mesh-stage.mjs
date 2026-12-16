// Node acceptance for the shared stage sample pipeline
// (`src/sampleForStage.ts`).
//
//   node --test tests/mesh-stage.mjs
//
// The shared Pixi stage consumes one `StageSample`: an ordinary runtime sample
// plus, only for frames that actually draw a mesh, the matching mesh geometry.
// Angle-modifier and mixed poses are evaluated by Rust, so this test drives the
// real generated WASM package (`animator/crates/wasm/pkg`) through the same
// envelopes the editor session uses and checks that:
//   1. `sampleForStage` pairs every pose with geometry from that same pose;
//   2. `angleForStage` uses the modifier's evaluated pose, not the clip start;
//   3. `mixForStage` covers both mix layers and crossfade blends;
//   4. non-mesh frames never ask for mesh geometry.
// No browser, no captures, no Cargo and no build.

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tmpDir = process.env.TMPDIR ?? editorRoot;
const pkgDir = resolve(editorRoot, "../crates/wasm/pkg");

const source = await readFile(join(editorRoot, "src/sampleForStage.ts"), "utf8");
const transpiled = ts.transpileModule(source, {
  fileName: "sampleForStage.ts",
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    isolatedModules: true,
  },
}).outputText;
const modulePath = join(tmpDir, `mesh-stage-${process.pid}.mjs`);
await writeFile(modulePath, transpiled);
const { sampleForStage, angleForStage, mixForStage } = await import(
  pathToFileURL(modulePath).href
);

let wasmPackage = null;

async function loadWasmPackage() {
  if (wasmPackage) return wasmPackage;
  const js = join(pkgDir, "avengine_animator_wasm.js");
  let bytes;
  try {
    bytes = await readFile(join(pkgDir, "avengine_animator_wasm_bg.wasm"));
  } catch {
    throw new Error(
      `Missing generated WASM package at ${pkgDir}. ` +
        "Build it first with animator/crates/wasm/build.sh; see animator/crates/wasm/README.md.",
    );
  }
  const module = await import(pathToFileURL(js).href);
  module.initSync({ module: bytes });
  wasmPackage = module;
  return module;
}

function envelope(text) {
  const parsed = JSON.parse(text);
  if (!parsed.ok) {
    throw new Error(`${parsed.error?.code}: ${parsed.error?.message}`);
  }
  return parsed;
}

/** The mesh-bearing slice of `AnimatorSession`, over the real WASM store. */
async function open(document, { mesh = true } = {}) {
  const pkg = await loadWasmPackage();
  const backend = new pkg.Animator();
  envelope(backend.load_json(JSON.stringify(document)));
  const calls = { mesh: 0, meshAngle: 0, meshMix: 0, meshCrossfade: 0 };
  return {
    calls,
    session: {
      sample: (request) => envelope(backend.sample_json(JSON.stringify(request))).sample,
      mesh: (request) => {
        calls.mesh += 1;
        return envelope(backend.mesh_json(JSON.stringify(request))).meshes;
      },
      sampleAngle: (sample, preset, angle_deg) =>
        envelope(
          backend.sample_angle_json(JSON.stringify({ sample, preset, angle_deg })),
        ).sample,
      meshAngle: (sample, preset, angle_deg) => {
        calls.meshAngle += 1;
        return envelope(
          backend.mesh_angle_json(JSON.stringify({ sample, preset, angle_deg })),
        ).meshes;
      },
      mix: (request) => envelope(backend.mix_json(JSON.stringify(request))),
      crossfade: (request) => envelope(backend.crossfade_json(JSON.stringify(request))),
      meshMix: (request) => {
        calls.meshMix += 1;
        return envelope(backend.mesh_mix_json(JSON.stringify(request))).meshes;
      },
      meshCrossfade: (request) => {
        calls.meshCrossfade += 1;
        return envelope(backend.mesh_crossfade_json(JSON.stringify(request))).meshes;
      },
    },
    revision: () => backend.revision(),
    // The stage draws geometry from `meshes`; a mesh drawable without one is
    // the regression this file guards.
    expectMeshes: (sample) => {
      if (mesh) assert.equal(sample.meshes?.length, 1, "frame lacks mesh geometry");
      else assert.equal(sample.meshes, undefined, "non-mesh frame gained geometry");
      return sample;
    },
  };
}

const point = (x, y) => ({ x, y });
const rest = (x, y) => ({
  translation: point(x, y),
  rotation_rad: 0,
  scale: point(1, 1),
});

function meshDocument() {
  return {
    schema_version: 2,
    name: "mesh_stage",
    units: { pixels_per_unit: 1 },
    skeleton: {
      nodes: [
        {
          id: "root",
          name: "Root",
          parent: null,
          rest: rest(5, 7),
          local: rest(5, 7),
          length: null,
        },
      ],
    },
    clips: [
      {
        id: "turn",
        name: "Turn",
        duration_s: 1,
        looping: false,
        mask: null,
        transform_tracks: [
          {
            node: "root",
            translation: [],
            scale: [],
            rotation: [
              { time_s: 0, value: 0, interpolation: { mode: "linear" } },
              { time_s: 1, value: Math.PI / 2, interpolation: { mode: "linear" } },
            ],
          },
        ],
        attachment_tracks: [],
        draw_order_tracks: [],
        events: [],
      },
    ],
    slots: [
      {
        id: "cloth",
        name: "Cloth",
        bone: "root",
        layer: "base",
        default_attachment: "cloth_mesh",
        draw_order: 0,
      },
    ],
    skins: [
      {
        id: "default",
        name: "Default",
        slots: [
          {
            slot: "cloth",
            attachments: [
              {
                id: "cloth_mesh",
                name: "Cloth Mesh",
                pivot: { offset: point(0, 0), rotation_rad: 0 },
                kind: {
                  kind: "mesh",
                  asset: "atlas",
                  region: [0, 0, 4, 4],
                  vertices: [point(0, 0), point(2, 0), point(0, 2)],
                  uvs: [point(0, 1), point(1, 1), point(0, 0)],
                  triangles: [[0, 1, 2]],
                  bone_influences: [],
                },
              },
            ],
          },
        ],
      },
    ],
    default_skin: "default",
    layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
  };
}

function positions(mesh) {
  return mesh.positions.map(({ x, y }) => [x, y]);
}

function close(actual, expected, label) {
  assert.equal(actual.length, expected.length, `${label} vertex count`);
  actual.forEach(([x, y], index) => {
    assert.ok(
      Math.abs(x - expected[index][0]) < 1e-9 && Math.abs(y - expected[index][1]) < 1e-9,
      `${label} vertex ${index} is ${x},${y}`,
    );
  });
}

// A quarter turn about (5, 7) maps (7, 7) to (5, 9) and (5, 9) to (3, 7).
const BASE = [
  [5, 7],
  [7, 7],
  [5, 9],
];
const TURNED = [
  [5, 7],
  [5, 9],
  [3, 7],
];

test("ordinary samples keep their original wire shape", async () => {
  // A rect attachment never resolves geometry, so no mesh envelope is called.
  const document = meshDocument();
  document.skins[0].slots[0].attachments[0].kind = {
    kind: "rect",
    size: point(4, 4),
  };
  const { session, calls, expectMeshes } = await open(document, { mesh: false });
  const sample = expectMeshes(
    sampleForStage(session, { clip: null, pose: null, skin: "default", time_s: 0 }),
  );
  assert.equal(calls.mesh, 0, "non-mesh frame asked for geometry");
  assert.equal(sample.drawables.length, 1);
  assert.equal(sample.drawables[0].kind.kind, "rect");
});

test("sampleForStage pairs an ordinary pose with its own geometry", async () => {
  const { session, calls, expectMeshes, revision } = await open(meshDocument());
  const request = { clip: "turn", pose: null, skin: "default", time_s: 0 };
  const start = expectMeshes(sampleForStage(session, request));
  close(positions(start.meshes[0]), BASE, "t0");
  const end = expectMeshes(sampleForStage(session, { ...request, time_s: 1 }));
  close(positions(end.meshes[0]), TURNED, "t1");
  assert.equal(calls.mesh, 2);
  assert.equal(revision(), 0, "sampling must not change the revision");
});

test("angleForStage uses the modifier's evaluated pose", async () => {
  const { session, calls, expectMeshes } = await open(meshDocument());
  const request = { clip: "turn", pose: null, skin: "default", time_s: 0 };
  const preset = {
    version: 1,
    clip: "turn",
    joints: [{ node: "root", weight: 1, min_deg: 0, max_deg: 90 }],
  };
  const plain = sampleForStage(session, request);
  const turned = expectMeshes(angleForStage(session, request, preset, 90));
  close(positions(turned.meshes[0]), TURNED, "angle");
  assert.notDeepEqual(positions(turned.meshes[0]), positions(plain.meshes[0]));
  // The geometry must agree with the sample the same call produced: a rigid
  // mesh keeps the sampled attachment world, never a re-sampled pose.
  const world = turned.drawables[0].attachment_world;
  const vertices = meshDocument().skins[0].slots[0].attachments[0].kind.vertices;
  close(
    positions(turned.meshes[0]),
    vertices.map((vertex) => [
      world.m11 * vertex.x + world.m12 * vertex.y + world.tx,
      world.m21 * vertex.x + world.m22 * vertex.y + world.ty,
    ]),
    "angle geometry",
  );
  assert.equal(calls.meshAngle, 1);
});

test("mixForStage covers mixed layers and crossfades", async () => {
  const { session, calls, expectMeshes } = await open(meshDocument());
  const common = { pose: null, skin: "default", discrete_policy: "topmost_active_layer" };
  const mixed = expectMeshes(
    mixForStage(session, {
      ...common,
      layers: [{ clip: "turn", time_s: 1, weight: 1, mode: "override" }],
    }),
  );
  close(positions(mixed.meshes[0]), TURNED, "mix");
  const blent = expectMeshes(
    mixForStage(session, {
      ...common,
      from_clip: "turn",
      from_time_s: 0,
      to_clip: "turn",
      to_time_s: 1,
      blend: 0.5,
      mask: null,
    }),
  );
  const midpoint = sampleForStage(session, {
    clip: "turn",
    pose: null,
    skin: "default",
    time_s: 0.5,
  });
  close(positions(blent.meshes[0]), positions(midpoint.meshes[0]), "crossfade");
  assert.equal(calls.meshMix, 1);
  assert.equal(calls.meshCrossfade, 1);
});
