// Node checks for the live Rust WASM Review Player asset packaging.
//
// These tests use the real committed player files, the real committed JSON
// adapter package and the real WebGL2 package from the documented production
// build outputs (preferring the official wasm-render pkg-webgl when present)
// through production discovery or an explicit trusted host override. Product
// discovery itself is guarded against any `runs/` dependency.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import {
  REVIEW_GPU_MANIFEST,
  buildReviewAssets,
  buildReviewRuntime,
  loadReviewWebgl2Package,
  normalizeReviewPackageManifest,
} from "../builder/assets.mjs";
import { REVIEW_WEBGL2_PACKAGE_ENV, loadReviewAssets } from "../builder/assets.node.mjs";
import { RUNTIME_GLOBAL } from "../builder/wasm-inline.mjs";
import {
  LEGACY_WEBGL2_PACKAGE_ENV,
  OFFICIAL_WEBGL2_DIR,
  PRODUCTION_WEBGL2_DIRS,
  loadTestReviewAssets,
  normalizeTestReviewEnv,
  requireTestWebgl2Dir,
  resolveProductionWebgl2Dir,
  resolveTestWebgl2Dir,
} from "./webgl2-package.mjs";
import { normalizeReviewRequest, resolveReviewProjects, estimateReview } from "../builder/collect.mjs";
import { buildReviewDeck } from "../builder/manifest.mjs";
import { assembleReviewHtml } from "../builder/assemble-html.mjs";
import { sha256Hex } from "../core/sha256.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");
const COMMITTED_ADAPTER_DIR = join(ROOT, "animator/crates/wasm/pkg");

function hasPackage(directory) {
  return (
    existsSync(join(directory, "avengine_animator_wasm_render.js")) &&
    existsSync(join(directory, "avengine_animator_wasm_render_bg.wasm"))
  );
}

function testPackageDir() {
  return requireTestWebgl2Dir({ env: process.env, root: ROOT });
}

function explicitPackageDir() {
  const official = join(ROOT, OFFICIAL_WEBGL2_DIR);
  return hasPackage(official) ? official : testPackageDir();
}

function runGlue(source) {
  const sandbox = { WebAssembly, TextDecoder, TextEncoder, console };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: "review-runtime-glue.js" });
  return sandbox;
}

function bytesEqual(actual, expected) {
  return Buffer.compare(Buffer.from(actual), expected) === 0;
}

test("loadReviewAssets loads the committed player, JSON adapter and real WebGL2 package", async () => {
  const packageDir = explicitPackageDir();
  const assets = await loadReviewAssets({ env: { [REVIEW_WEBGL2_PACKAGE_ENV]: packageDir } });

  assert.equal(assets.runtime.profile, "webgpu-then-webgl2");
  assert.equal(assets.runtime.jsonAdapter, "committed-pkg");
  assert.deepEqual(
    assets.runtime.packages.map((pkg) => pkg.id),
    ["adapter", "render-webgl2"],
  );
  assert.equal(new Set(assets.runtime.packages.map((pkg) => pkg.id)).size, 2);
  for (const pkg of assets.runtime.packages) assert.equal(pkg.mime, "application/wasm");

  const adapterWasm = await readFile(join(COMMITTED_ADAPTER_DIR, "avengine_animator_wasm_bg.wasm"));
  const rendererWasm = await readFile(
    join(packageDir, "avengine_animator_wasm_render_bg.wasm"),
  );
  assert.equal(bytesEqual(assets.runtime.packages[0].bytes, adapterWasm), true);
  assert.equal(bytesEqual(assets.runtime.packages[1].bytes, rendererWasm), true);

  assert.equal(assets.runtime.glue.mime, "text/javascript");
  assert.equal(bytesEqual(assets.runtime.glue.bytes, Buffer.from(assets.runtimeGlue, "utf8")), true);

  const expectedShell = await readFile(join(ROOT, "animator/review/assets/shell.html"), "utf8");
  assert.equal(assets.shell, expectedShell);
  assert.match(assets.style, /@media \(max-width: 860px\)/);
  assert.match(assets.scripts.state, /RP\.createPlaybackState\s*=/);
  assert.match(assets.scripts.wasmMode, /(?:ReviewPlayer|RP)\.openMode\s*=/);
  assert.match(assets.scripts.ui, /RP\.mountReviewPlayer\s*=/);
  assert.match(assets.scripts.bootstrap, /RP\.mountReviewPlayer/);

  // The inline glue registers the agreed package ids and role aliases.
  const sandbox = runGlue(assets.runtimeGlue);
  const factories = sandbox[RUNTIME_GLOBAL].factories;
  assert.deepEqual(Object.keys(factories).sort(), ["adapter", "render-webgl2", "renderer"]);
  assert.equal(factories.renderer, factories["render-webgl2"]);
  assert.equal(typeof factories.adapter, "function");

  // Both real wasm packages instantiate from the embedded bytes offline.
  const [adapterModule, rendererModule] = await Promise.all([
    factories.adapter(assets.runtime.packages[0].bytes),
    factories["render-webgl2"](assets.runtime.packages[1].bytes),
  ]);
  assert.equal(typeof adapterModule.Animator, "function");
  assert.equal(typeof rendererModule.BrowserRenderer.create_webgl2_for_canvas, "function");
  assert.equal(rendererModule.webgl2_available(), false);
  const animator = new adapterModule.Animator();
  animator.free();
});

test("shared host loader fetches only the manifest, glue and wasm through injected fetch", async () => {
  const packageDir = testPackageDir();
  const glue = await readFile(
    join(packageDir, "avengine_animator_wasm_render.js"),
    "utf8",
  );
  const wasm = await readFile(join(packageDir, "avengine_animator_wasm_render_bg.wasm"));
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url: String(url), cache: init?.cache });
    if (String(url).endsWith(`/${REVIEW_GPU_MANIFEST}`)) {
      return { ok: false, status: 404 };
    }
    if (String(url).endsWith("/avengine_animator_wasm_render.js")) {
      return { ok: true, status: 200, text: async () => glue };
    }
    if (String(url).endsWith("/avengine_animator_wasm_render_bg.wasm")) {
      return { ok: true, status: 200, arrayBuffer: async () => wasm };
    }
    throw new Error(`unexpected URL ${url}`);
  };

  const loaded = await loadReviewWebgl2Package({
    baseUrl: "https://trusted.test/webgl2",
    fetchImpl,
  });
  assert.equal(loaded.manifest, null);
  assert.equal(loaded.glueSource, glue);
  assert.equal(bytesEqual(loaded.wasmBytes, wasm), true);
  assert.deepEqual(
    requests.map((entry) => entry.url),
    [
      "https://trusted.test/webgl2/manifest.json",
      "https://trusted.test/webgl2/avengine_animator_wasm_render.js",
      "https://trusted.test/webgl2/avengine_animator_wasm_render_bg.wasm",
    ],
  );
  assert.ok(requests.every((entry) => entry.cache === "no-store"));
});

test("shared host loader honors a built package manifest and rejects unsafe manifests", async () => {
  const glue = "function initSync() {} export function x() {}";
  const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
  const manifest = {
    format: 1,
    entry: "render.js",
    wasm: "render.wasm",
    files: [
      { name: "render.js", bytes: glue.length, sha256: "" },
      { name: "render.wasm", bytes: wasm.byteLength, sha256: "" },
    ],
  };
  const requested = [];
  const fetchImpl = async (url) => {
    requested.push(String(url));
    if (String(url).endsWith("/manifest.json")) {
      return { ok: true, status: 200, text: async () => JSON.stringify(manifest) };
    }
    if (String(url).endsWith("/render.js")) {
      return { ok: true, status: 200, text: async () => glue };
    }
    if (String(url).endsWith("/render.wasm")) {
      return { ok: true, status: 200, arrayBuffer: async () => wasm };
    }
    return { ok: false, status: 404 };
  };
  const loaded = await loadReviewWebgl2Package({
    baseUrl: new URL("https://trusted.test/webgl2/"),
    fetchImpl,
  });
  assert.equal(loaded.glueSource, glue);
  assert.equal(bytesEqual(loaded.wasmBytes, wasm), true);
  assert.equal(loaded.manifest?.entry, "render.js");
  assert.equal(requested.length, 3);

  assert.throws(
    () => normalizeReviewPackageManifest({ ...manifest, entry: "../escape.js" }),
    (error) => error.code === "wasm_package_unavailable",
  );
  assert.throws(
    () => normalizeReviewPackageManifest({ ...manifest, format: 2 }),
    (error) => error.code === "wasm_package_unavailable",
  );
});

test("missing built package and missing asset parts name components without host paths", async () => {
  const empty = await mkdtemp(join(tmpdir(), "arp14-assets-"));
  try {
    await assert.rejects(
      () => loadReviewAssets({ env: { [REVIEW_WEBGL2_PACKAGE_ENV]: empty } }),
      (error) => {
        assert.equal(error.code, "wasm_package_unavailable");
        assert.match(error.message, /WebGL2 renderer/);
        assert.equal(error.message.includes(empty), false);
        assert.equal(error.message.includes(tmpdir()), false);
        return true;
      },
    );
  } finally {
    await rm(empty, { recursive: true, force: true });
  }

  assert.throws(
    () => buildReviewAssets({ shell: "x", style: "y", scripts: {} }),
    (error) => error.code === "wasm_package_unavailable" && /Review Player state script/.test(error.message),
  );
  assert.throws(
    () =>
      buildReviewAssets({
        shell: "x",
        style: "y",
        scripts: {
          state: "a",
          wasmMode: "b",
          ui: "c",
          bootstrap: "d",
          gifMode: "not allowed",
        },
      }),
    (error) => error.code === "invalid_argument",
  );
});

test("product asset discovery contains no runs/ path dependency", async () => {
  const source = await readFile(join(ROOT, "animator/review/builder/assets.node.mjs"), "utf8");
  assert.equal(/\bruns\//.test(source), false);
  assert.match(source, /animator\/editor\/dist\/webgl2/);
  assert.match(source, /animator\/crates\/wasm-render\/pkg-webgl/);

  const helper = await readFile(join(ROOT, "animator/review/tests/webgl2-package.mjs"), "utf8");
  assert.equal(/\bruns\//.test(helper), false);
  assert.equal(/offline-wasm-proof/.test(helper), false);
  assert.match(helper, /animator\/crates\/wasm-render\/pkg-webgl/);
  for (const relative of [
    "animator/review/tests/live-player.mjs",
    "animator/review/tests/ik-player.mjs",
    "animator/review/tests/webgl2-unavailable.mjs",
  ]) {
    const text = await readFile(join(ROOT, relative), "utf8");
    assert.equal(/offline-wasm-proof/.test(text), false, `${relative} must not reference the old runs fixture`);
    assert.equal(/runs\/offline-wasm-proof/.test(text), false, `${relative} must not reference the old runs fixture`);
  }
});

test("production discovery loads a real built WebGL2 package without overrides", async () => {
  const productionDir = resolveProductionWebgl2Dir(ROOT);
  assert.ok(
    productionDir,
    `no built WebGL2 package found under ${PRODUCTION_WEBGL2_DIRS.join(" or ")}; build animator/crates/wasm-render/pkg-webgl or animator/editor/dist/webgl2`,
  );
  assert.equal(resolveTestWebgl2Dir({ env: {}, root: ROOT }), productionDir);

  const assets = await loadReviewAssets({ env: {} });
  const renderer = assets.runtime.packages.find((pkg) => pkg.id === "render-webgl2");
  assert.ok(renderer, "production load must include the WebGL2 renderer package");
  const expected = await readFile(join(productionDir, "avengine_animator_wasm_render_bg.wasm"));
  assert.equal(bytesEqual(renderer.bytes, expected), true);
  const expectedGlue = await readFile(join(productionDir, "avengine_animator_wasm_render.js"), "utf8");
  assert.match(assets.runtimeGlue, /ReviewPlayerRuntime/);
  assert.ok(expectedGlue.trim().length > 0);
});

test("test package helper accepts explicit overrides and maps the legacy env name", async () => {
  const explicit = explicitPackageDir();
  assert.equal(
    resolveTestWebgl2Dir({ env: { [REVIEW_WEBGL2_PACKAGE_ENV]: explicit }, root: ROOT }),
    resolve(explicit),
  );
  assert.equal(
    resolveTestWebgl2Dir({ env: { [LEGACY_WEBGL2_PACKAGE_ENV]: explicit }, root: ROOT }),
    resolve(explicit),
  );
  assert.equal(
    normalizeTestReviewEnv({ [LEGACY_WEBGL2_PACKAGE_ENV]: explicit })[REVIEW_WEBGL2_PACKAGE_ENV],
    explicit,
  );
  const loaded = await loadTestReviewAssets({ env: { [LEGACY_WEBGL2_PACKAGE_ENV]: explicit } });
  assert.deepEqual(
    loaded.runtime.packages.map((pkg) => pkg.id),
    ["adapter", "render-webgl2"],
  );
});

test("loaded assets build and assemble a real deck with no duplicate payloads", async () => {
  const assets = await loadReviewAssets({ env: { [REVIEW_WEBGL2_PACKAGE_ENV]: explicitPackageDir() } });
  const documentText = JSON.stringify({ format: "animator", version: 6, name: "Hero" }) + "\n";
  const plan = normalizeReviewRequest({
    mode: "wasm",
    title: "Assets integration",
    capture: {
      width: 320,
      height: 240,
      fps: 25,
      camera: { scope: "clip", fit: "explicit", explicit: { scale: 0.5, originPx: [160, 120] } },
    },
    inputs: [{ source: "current", baseRevision: 1, clips: ["idle"] }],
  });
  const facts = {
    projects: [
      {
        id: "p0",
        name: "Hero",
        source: {
          kind: "editor-current",
          path: null,
          revision: 1,
          format: "json",
          version: 6,
          sha256: sha256Hex(documentText),
        },
        document: { format: "json", text: documentText },
        textures: [{ asset: "body", mime: "image/png", bytes: new Uint8Array([1, 2, 3, 4]), width: 2, height: 2 }],
        clips: [{ id: "idle", label: "Idle", durationMs: 1000, holdMs: 100, looping: true, still: false }],
      },
    ],
  };
  const resolved = resolveReviewProjects(plan, facts);
  const estimated = estimateReview(plan, facts, {
    runtimeBytes:
      assets.runtime.packages.reduce((total, pkg) => total + pkg.bytes.byteLength, 0) +
      assets.runtime.glue.bytes.byteLength,
  });
  const built = buildReviewDeck({
    plan,
    projects: resolved,
    runtime: assets.runtime,
    warnings: estimated.warnings,
  });
  const payloadIds = built.payloads.map((entry) => entry.id);
  assert.deepEqual(payloadIds, [
    "p0-doc",
    "p0-tex0",
    "rt-adapter-wasm",
    "rt-render-webgl2-wasm",
    "rt-glue-js",
  ]);
  assert.equal(new Set(payloadIds).size, payloadIds.length);
  assert.deepEqual(
    built.deck.runtime.packages.map((pkg) => ({ id: pkg.id, payload: pkg.payload })),
    [
      { id: "adapter", payload: "rt-adapter-wasm" },
      { id: "render-webgl2", payload: "rt-render-webgl2-wasm" },
    ],
  );
  assert.equal(built.deck.runtime.glue, "rt-glue-js");

  const html = assembleReviewHtml({
    deck: built.deck,
    payloads: built.payloads,
    assets: {
      shell: assets.shell,
      style: assets.style,
      scripts: assets.scripts,
      runtimeGlue: assets.runtimeGlue,
    },
  });
  assert.ok(html.bytes.byteLength > 20_000_000);
  for (const id of payloadIds) {
    assert.equal(html.html.split(`data-payload="${id}"`).length - 1, 1);
  }
  assert.ok(html.html.indexOf("ReviewPlayerRuntime") < html.html.indexOf("RP.createPlaybackState"));
});

test("shared runtime builder validates real wasm module bytes", async () => {
  const glue = await readFile(join(COMMITTED_ADAPTER_DIR, "avengine_animator_wasm.js"), "utf8");
  const minimal = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  assert.equal(WebAssembly.validate(minimal), true);
  const built = buildReviewRuntime({
    adapter: { glueSource: glue, wasmBytes: minimal },
    renderer: { glueSource: glue, wasmBytes: minimal },
  });
  assert.equal(built.runtime.packages.length, 2);
  assert.throws(
    () =>
      buildReviewRuntime({
        adapter: { glueSource: glue, wasmBytes: new Uint8Array([1, 2, 3]) },
        renderer: { glueSource: glue, wasmBytes: minimal },
      }),
    (error) =>
      error.code === "wasm_package_unavailable" &&
      /JSON adapter/.test(error.message) &&
      /valid WebAssembly/.test(error.message),
  );
  assert.throws(
    () =>
      buildReviewRuntime({
        adapter: { glueSource: glue, wasmBytes: minimal },
        renderer: { glueSource: glue, wasmBytes: new Uint8Array([0x00, 0x61, 0x73, 0x6d]) },
      }),
    (error) =>
      error.code === "wasm_package_unavailable" &&
      /WebGL2 renderer/.test(error.message) &&
      /valid WebAssembly/.test(error.message),
  );
});
