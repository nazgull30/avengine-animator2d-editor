// Browser-WebAssembly half of the native/browser frame parity check.
//
//   node --test animator/crates/wasm/tests/frame_parity.mjs
//
// The shared fixture names documents and SampleRequests, the committed
// `frame_parity_native.json` holds the same frames sampled by the host Rust
// runtime through `animator/crates/wasm/tests/frame_parity.rs`, and this check
// samples them again through the committed browser WebAssembly package. Node
// loads exactly the module the React editor loads, so no browser or Cargo build
// is needed; only the compiled target differs.
//
// Regenerate the native snapshot after an intended runtime change with:
//
//   UPDATE_FRAME_PARITY=1 cargo test --locked -p avengine-animator-wasm \
//     --test frame_parity

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

/** Absolute tolerance for every sampled number, in rig units or radians.
 *
 * Both targets run the same `f64` runtime, so the only expected divergence is
 * the platform libm behind `sin`, `cos` and `atan2`, whose results may differ
 * by a few ulps on large-world rigs. A nanometre-scale bound stays far below
 * the smallest authored distance while still allowing that last-bit noise. */
const TOLERANCE = 1e-9;

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../../..");
const fixtureDir = join(here, "fixtures");
const pkgDir = join(repoRoot, "animator/crates/wasm/pkg");

const fixture = JSON.parse(await readFile(join(fixtureDir, "frame_parity.json"), "utf8"));
const expected = JSON.parse(await readFile(join(fixtureDir, "frame_parity_native.json"), "utf8"));

const glue = join(pkgDir, "avengine_animator_wasm.js");
const bytes = await readFile(join(pkgDir, "avengine_animator_wasm_bg.wasm"));
const wasm = await import(pathToFileURL(glue).href);
wasm.initSync({ module: bytes });

/** Load one fixture document through the adapter's own validation. */
function openDocument(document) {
  const text = readFile(join(repoRoot, document.path), "utf8");
  return Promise.resolve(text).then((body) => {
    const animator = new wasm.Animator();
    const envelope = JSON.parse(
      document.format === "ron" ? animator.load_ron(body) : animator.load_json(body),
    );
    assert.equal(envelope.ok, true, `${document.id}: ${JSON.stringify(envelope.error)}`);
    assert.equal(envelope.revision, 0);
    return animator;
  });
}

/** The adapter accepts only its own request members, never the fixture id. */
function wireRequest(request) {
  const body = { skin: request.skin, time_s: request.time_s };
  if (request.clip) body.clip = request.clip;
  if (request.pose) body.pose = request.pose;
  return JSON.stringify(body);
}

function vec2(value) {
  return { x: value.x, y: value.y };
}

function frameOf(request, animator) {
  const envelope = JSON.parse(animator.sample_json(wireRequest(request)));
  assert.equal(envelope.ok, true, `${request.id}: ${JSON.stringify(envelope.error)}`);
  const sampled = envelope.sample;
  const meshes = JSON.parse(animator.mesh_json(wireRequest(request)));
  assert.equal(meshes.ok, true, `${request.id}: ${JSON.stringify(meshes.error)}`);
  return {
    id: request.id,
    document: request.document,
    clip: request.clip ?? null,
    pose: request.pose ?? null,
    skin: request.skin,
    time_s: request.time_s,
    nodes: sampled.nodes.map((node) => ({
      id: node.id,
      parent: node.parent,
      local: {
        translation: vec2(node.local.translation),
        rotation_rad: node.local.rotation_rad,
        scale: vec2(node.local.scale),
      },
      world: {
        m11: node.world.m11,
        m12: node.world.m12,
        m21: node.world.m21,
        m22: node.world.m22,
        tx: node.world.tx,
        ty: node.world.ty,
      },
    })),
    meshes: meshes.meshes.map((mesh) => ({
      slot: mesh.slot,
      attachment: mesh.attachment,
      source_attachment: mesh.source_attachment,
      layer: mesh.layer,
      draw_order: mesh.draw_order,
      asset: mesh.asset,
      region: mesh.region,
      positions: mesh.positions.map(vec2),
      uvs: mesh.uvs.map(vec2),
      indices: mesh.indices,
    })),
  };
}

/** Recursively compare numbers with TOLERANCE and track the worst difference. */
function compare(left, right, path, worst) {
  if (typeof left === "number" && typeof right === "number") {
    const difference = Math.abs(left - right);
    if (difference > worst.value) worst.value = difference, worst.path = path;
    assert.ok(
      difference <= TOLERANCE,
      `${path}: ${left} vs ${right} differs by ${difference} > ${TOLERANCE}`,
    );
    return;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    assert.ok(Array.isArray(left) && Array.isArray(right), `${path}: array shape differs`);
    assert.equal(left.length, right.length, `${path}: array lengths differ`);
    left.forEach((entry, index) => compare(entry, right[index], `${path}[${index}]`, worst));
    return;
  }
  if (left && right && typeof left === "object") {
    assert.deepEqual(Object.keys(left).sort(), Object.keys(right).sort(), `${path}: keys differ`);
    for (const key of Object.keys(left)) compare(left[key], right[key], `${path}.${key}`, worst);
    return;
  }
  assert.deepEqual(left, right, `${path}: value differs`);
}

test("browser WebAssembly frames match the native snapshot", async (t) => {
  assert.equal(expected.format, 1);
  assert.equal(
    expected.frames.length,
    fixture.requests.length,
    "snapshot frame count matches the fixture; regenerate with UPDATE_FRAME_PARITY=1",
  );
  const documents = new Map();
  for (const document of fixture.documents) documents.set(document.id, await openDocument(document));

  const mismatches = [];
  for (const [index, request] of fixture.requests.entries()) {
    const animator = documents.get(request.document);
    assert.ok(animator, `${request.id}: document ${request.document} is loaded`);
    const actual = frameOf(request, animator);
    assert.deepEqual(actual, frameOf(request, animator), `${request.id}: sampling is not deterministic`);

    const worst = { value: 0, path: "$" };
    try {
      compare(expected.frames[index], actual, `frames[${index}]`, worst);
    } catch (error) {
      mismatches.push(`${request.id}: ${error.message}`);
      continue;
    }
    t.diagnostic(`${request.id}: worst difference ${worst.value} at ${worst.path}`);
  }
  assert.deepEqual(mismatches, [], `WASM/native frame mismatches:\n${mismatches.join("\n")}`);
});
