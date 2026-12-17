// Browser-WebAssembly half of the native/browser frame parity check.
//
//   node --test animator/crates/wasm/tests/frame_parity.mjs
//
// The shared fixture names documents and SampleRequests, the committed
// `frame_parity_native.json` holds the same frames sampled by the host Rust
// runtime through `animator/crates/wasm/tests/frame_parity.rs`, and this check
// samples them again through the committed browser WebAssembly package. Node
// loads exactly the module the React editor loads, so no browser or Cargo build
// is needed; only the compiled target differs. `frame_parity_browser.mjs` runs
// the same comparison in real Chromium.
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

import { compareFrames, frameOf } from "./frame_parity_support.mjs";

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
async function openDocument(document) {
  const text = await readFile(join(repoRoot, document.path), "utf8");
  const animator = new wasm.Animator();
  const envelope = JSON.parse(
    document.format === "ron" ? animator.load_ron(text) : animator.load_json(text),
  );
  assert.equal(envelope.ok, true, `${document.id}: ${JSON.stringify(envelope.error)}`);
  assert.equal(envelope.revision, 0);
  return animator;
}

/** The adapter accepts only its own request members, never the fixture id. */
function wireRequest(request) {
  const body = { skin: request.skin, time_s: request.time_s };
  if (request.clip) body.clip = request.clip;
  if (request.pose) body.pose = request.pose;
  return JSON.stringify(body);
}

function frameFromAdapter(request, animator) {
  const sampled = JSON.parse(animator.sample_json(wireRequest(request)));
  assert.equal(sampled.ok, true, `${request.id}: ${JSON.stringify(sampled.error)}`);
  const meshes = JSON.parse(animator.mesh_json(wireRequest(request)));
  assert.equal(meshes.ok, true, `${request.id}: ${JSON.stringify(meshes.error)}`);
  return frameOf(request, sampled.sample, meshes.meshes);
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
  const worst = { value: 0, path: "$" };
  for (const [index, request] of fixture.requests.entries()) {
    const animator = documents.get(request.document);
    assert.ok(animator, `${request.id}: document ${request.document} is loaded`);
    const actual = frameFromAdapter(request, animator);
    assert.deepEqual(actual, frameFromAdapter(request, animator), `${request.id}: sampling is not deterministic`);

    const frame = compareFrames(expected.frames[index], actual);
    if (frame.worst.value > worst.value) Object.assign(worst, frame.worst);
    mismatches.push(...frame.mismatches.map((message) => `${request.id}: ${message}`));
  }
  t.diagnostic(`maximum numeric difference ${worst.value} at ${worst.path}`);
  assert.deepEqual(mismatches, [], `WASM/native frame mismatches:\n${mismatches.join("\n")}`);
});
