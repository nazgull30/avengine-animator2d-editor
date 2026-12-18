// Chromium check for chain-scale path placement on a changing weighted curve.
//
// The committed WASM package is served from a loopback static server and
// driven in headless Chromium through the public `Animator` API. Every check
// reads sampled JSON numbers, never an image.
//
// Run from `animator/editor` with Playwright and Chromium available:
//   node tests/path-chain-scale-browser.mjs

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = resolve(root, "../crates/wasm/pkg");

const media = { ".js": "text/javascript", ".wasm": "application/wasm", ".json": "application/json" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://127.0.0.1").pathname;
  const file = join(pkgDir, path === "/" ? "index.html" : path);
  try {
    const info = await stat(file);
    if (!info.isFile()) throw Error("not a file");
    response.writeHead(200, { "content-type": media[file.slice(file.lastIndexOf("."))] ?? "text/plain" });
    createReadStream(file).pipe(response);
  } catch {
    response.writeHead(404).end("missing");
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

const transform = (x, y) => ({
  translation: { x, y }, rotation_rad: 0, scale: { x: 1, y: 1 },
});
const node = (id, parent, x) => ({
  id, name: id, parent, rest: transform(x, 0), local: transform(x, 0), length: null,
});
const bound = (x, y) => ({ point: { x, y }, influences: [{ node: "d1", weight: 1 }] });
const path = {
  start: bound(0, 0),
  segments: [{ kind: "line", to: bound(3, 0) }],
  closed: false,
};
const document = (mode) => ({
  schema_version: 6,
  name: "chain_scale_browser",
  units: { pixels_per_unit: 1 },
  default_skin: "default",
  skeleton: { nodes: [node("root", null, 0), node("mid", "root", 0), node("tip", "mid", 1),
    node("d1", "root", 0)] },
  slots: [],
  skins: [{ id: "default", name: "Default", slots: [] }],
  clips: [],
  layers: [],
  poses: [{
    id: "lifted", name: "Lifted",
    nodes: [{ node: "d1", transform: transform(0, 2) }],
  }],
  constraints: [{
    id: "pin", name: "Pin", enabled: true, blend: 1,
    kind: { kind: "weighted_path", chain: ["mid", "tip"], path, spacing: 2, start: 0,
      ...(mode ? { mode } : {}) },
  }],
});

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin);
  const sampled = await page.evaluate(async ({ tangent, scaled }) => {
    const module = await import("/avengine_animator_wasm.js");
    await module.default();
    const animator = new module.Animator();
    const run = (document, pose) => {
      const opened = JSON.parse(animator.load_json(JSON.stringify(document)));
      if (!opened.ok) return { error: opened.error };
      const result = JSON.parse(animator.sample_json(
        JSON.stringify({ clip: null, pose, skin: "default", time_s: 0 })));
      if (!result.ok) return { error: result.error };
      const byId = new Map(result.sample.nodes.map((entry) => [entry.id, entry]));
      return ["mid", "tip"].map((id) => byId.get(id));
    };
    return {
      tangent: run(tangent, null),
      defaultMode: run({ ...tangent, constraints: tangent.constraints.map((entry) => ({
        ...entry, kind: { ...entry.kind, mode: undefined } })) }, null),
      scaledBind: run(scaled, null),
      scaledLifted: run(scaled, "lifted"),
    };
  }, { tangent: document(null), scaled: document("chain_scale") });

  for (const key of ["tangent", "defaultMode", "scaledBind", "scaledLifted"]) {
    assert.ok(Array.isArray(sampled[key]), `${key}: ${JSON.stringify(sampled[key]?.error)}`);
  }
  const origin0 = ({ world }) => [world.tx, world.ty];
  assert.deepEqual(origin0(sampled.scaledBind[0]), [0, 0]);
  const close = (actual, expected, label) => {
    assert.ok(Math.abs(actual - expected) < 1e-9, `${label}: expected ${expected}, got ${actual}`);
  };
  close(sampled.scaledBind[1].world.tx, 2, "chain-scale tip spans the first sample");
  // The default mode and explicit tangent agree, and tangent keeps scale one.
  assert.deepEqual(sampled.defaultMode.map(origin0), sampled.tangent.map(origin0));
  close(sampled.tangent[0].local.scale.x, 1, "tangent keeps sampled scale");
  // The driver lifts the live curve; the chain spans it again at the new pose.
  assert.deepEqual(origin0(sampled.scaledLifted[0]), [0, 2]);
  close(sampled.scaledLifted[1].world.tx, 2, "chain-scale tip spans the lifted sample");
  close(sampled.scaledLifted[1].world.ty, 2, "chain-scale tip follows the live curve");
  close(sampled.scaledBind[0].local.scale.x, 2, "first bone stretches to span the chord");
  assert.deepEqual(errors, []);
  console.log("PASS: Chromium chain-scale placement on a changing weighted curve");
} finally {
  await browser.close();
  server.close();
}
