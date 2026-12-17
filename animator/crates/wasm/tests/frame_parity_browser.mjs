// Real-browser half of the native/browser frame parity check.
//
//   NODE_PATH=<playwright-modules> CHROMIUM_PATH=<chromium> \
//     node animator/crates/wasm/tests/frame_parity_browser.mjs
//
// Chromium loads the committed browser WebAssembly package over HTTP, samples
// the same fixture and requests as `animator/crates/wasm/tests/frame_parity.rs`,
// and its frames are compared with the native snapshot
// `tests/fixtures/frame_parity_native.json` at the shared tolerance. Nothing is
// rendered: this covers the compiled sampler and mesh binding in the browser
// engine, not PixiJS rasterisation.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { compareFrames, frameOf, TOLERANCE } from "./frame_parity_support.mjs";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  throw Error(
    "Playwright is not resolvable; install it and point NODE_PATH at its node_modules (see animator/editor/README.md)",
  );
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../../..");
const fixtureDir = join(here, "fixtures");
const pkgDir = join(repoRoot, "animator/crates/wasm/pkg");

const fixture = JSON.parse(await readFile(join(fixtureDir, "frame_parity.json"), "utf8"));
const expected = JSON.parse(await readFile(join(fixtureDir, "frame_parity_native.json"), "utf8"));
assert.equal(expected.format, 1);
assert.equal(
  expected.frames.length,
  fixture.requests.length,
  "snapshot frame count matches the fixture; regenerate with UPDATE_FRAME_PARITY=1",
);

/** Serve the package and a blank page; the browser fetches the module itself. */
const assets = new Map([
  ["/pkg/avengine_animator_wasm.js", ["avengine_animator_wasm.js", "text/javascript; charset=utf-8"]],
  ["/pkg/avengine_animator_wasm_bg.wasm", ["avengine_animator_wasm_bg.wasm", "application/wasm"]],
]);
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://127.0.0.1").pathname;
  if (path === "/") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end("<!doctype html><meta charset=\"utf-8\"><title>frame parity</title><body>");
    return;
  }
  const asset = assets.get(path);
  if (!asset) {
    response.writeHead(404).end("not found");
    return;
  }
  try {
    const body = await readFile(join(pkgDir, asset[0]));
    response.writeHead(200, { "content-type": asset[1] }).end(body);
  } catch (error) {
    response.writeHead(500).end(String(error));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

const documents = [];
for (const document of fixture.documents) {
  documents.push({
    id: document.id,
    format: document.format,
    text: await readFile(join(repoRoot, document.path), "utf8"),
  });
}

let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  await page.goto(origin);
  const results = await page.evaluate(async ({ documents, requests }) => {
    const { default: init, Animator } = await import("/pkg/avengine_animator_wasm.js");
    await init();
    const texts = new Map(documents.map((document) => [document.id, document]));
    return requests.map((request) => {
      const document = texts.get(request.document);
      if (!document) throw Error(`missing document ${request.document}`);
      const animator = new Animator();
      const loaded = JSON.parse(
        document.format === "ron" ? animator.load_ron(document.text) : animator.load_json(document.text),
      );
      const body = JSON.stringify({ skin: request.skin, time_s: request.time_s });
      const wire = JSON.parse(body);
      if (request.clip) wire.clip = request.clip;
      if (request.pose) wire.pose = request.pose;
      const requestText = JSON.stringify(wire);
      const first = animator.sample_json(requestText);
      const deterministic = first === animator.sample_json(requestText);
      return {
        id: request.id,
        loaded,
        deterministic,
        sample: JSON.parse(first),
        meshes: JSON.parse(animator.mesh_json(requestText)),
      };
    });
  }, { documents, requests: fixture.requests });

  assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join("\n")}`);

  const mismatches = [];
  const worst = { value: 0, path: "$" };
  for (const [index, request] of fixture.requests.entries()) {
    const result = results[index];
    assert.equal(result.id, request.id);
    assert.equal(result.loaded.ok, true, `${request.id}: ${JSON.stringify(result.loaded.error)}`);
    assert.ok(result.deterministic, `${request.id}: browser sampling is not deterministic`);
    assert.equal(result.sample.ok, true, `${request.id}: ${JSON.stringify(result.sample.error)}`);
    assert.equal(result.meshes.ok, true, `${request.id}: ${JSON.stringify(result.meshes.error)}`);

    const actual = frameOf(request, result.sample.sample, result.meshes.meshes);
    const frame = compareFrames(expected.frames[index], actual);
    if (frame.worst.value > worst.value) Object.assign(worst, frame.worst);
    mismatches.push(...frame.mismatches.map((message) => `${request.id}: ${message}`));
    console.log(`${request.id}: worst difference ${frame.worst.value} at ${frame.worst.path}`);
  }

  console.log(
    `Chromium frame parity: ${fixture.requests.length} frames, maximum difference ${worst.value} at ${worst.path} (tolerance ${TOLERANCE})`,
  );
  assert.deepEqual(mismatches, [], `Chromium/native frame mismatches:\n${mismatches.join("\n")}`);
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
}
