// Independent backend selection, stage lifecycle and the reproducible WebGL2
// fallback package.
//
//   node --test tests/renderer-backends.mjs
//
// The TypeScript modules are transpiled to temporary ESM copies outside the
// checkout and asserted directly. No browser, no GPU and no built package are
// needed: canvases and navigators are stubs, the package cases use a temporary
// directory, and the real package is compared only when it has been built.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scratch = await mkdtemp(join(tmpdir(), "renderer-backends-"));
process.once("exit", () => rm(scratch, { recursive: true, force: true }));

async function load(relativePath, fileName) {
  const source = await readFile(join(editor, relativePath), "utf8");
  const output = ts
    .transpileModule(source, {
      fileName,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
      },
    })
    .outputText
    // Node ESM needs the extension the bundler fills in, and the scratch copies
    // sit beside each other, so a relative import becomes a `.mjs` sibling.
    .replace(/(from\s+"\.\/[^"]+?)"/g, (whole, specifier) =>
      specifier.endsWith(".mjs") ? whole : `${specifier}.mjs"`,
    );
  const file = join(scratch, fileName.replace(/\.tsx?$/, ".mjs"));
  await writeFile(file, output);
  return import(pathToFileURL(file).href);
}

const backends = await load("src/renderer/backends.ts", "backends.ts");
const lifecycleModule = await load("src/renderer/lifecycle.ts", "lifecycle.ts");
const stageHost = await load("src/renderer/stageHost.ts", "stageHost.ts");
// The fallback plugin imports the shared collector; load it into the same scratch
// directory first so the rewritten `.mjs` specifier resolves.
await load("vite.gpuPackage.ts", "vite.gpuPackage.ts");
const webgl2 = await load("vite.webgl2.ts", "vite.webgl2.ts");

/** A detached canvas stub that records which context was asked for. */
function canvasStub() {
  const asked = [];
  const attached = [];
  const canvas = {
    width: 0,
    height: 0,
    asked,
    getContext(kind) {
      asked.push(kind);
      return kind === "webgl2" ? {} : null;
    },
  };
  return { canvas, asked, attached };
}

function documentStub() {
  const created = [];
  return {
    created,
    createElement(tag) {
      assert.equal(tag, "canvas");
      const stub = canvasStub();
      stub.canvas.append = (parent) => stub.attached.push(parent);
      created.push(stub.canvas);
      return stub.canvas;
    },
  };
}

test("Rust mode tries WebGPU first and WebGL2 second", () => {
  assert.deepEqual(
    backends.backendOrder({ webgpu: true, webgl2: true }),
    ["webgpu", "webgl2"],
  );
  assert.deepEqual(
    backends.backendOrder({ webgpu: true, webgl2: false }),
    ["webgpu"],
  );
  assert.deepEqual(
    backends.backendOrder({ webgpu: false, webgl2: true }),
    ["webgl2"],
  );
  assert.deepEqual(backends.backendOrder({ webgpu: false, webgl2: false }), []);
});

test("capabilities come from navigator.gpu and one throwaway canvas", () => {
  assert.deepEqual(
    backends.probeCapabilities({ navigatorLike: { gpu: {} }, documentLike: documentStub() }),
    { webgpu: true, webgl2: true },
  );
  assert.deepEqual(
    backends.probeCapabilities({ navigatorLike: {}, documentLike: documentStub() }),
    { webgpu: false, webgl2: true },
  );
  const refused = {
    createElement() {
      throw new Error("no canvas");
    },
  };
  assert.deepEqual(backends.probeCapabilities({ navigatorLike: {}, documentLike: refused }), {
    webgpu: false,
    webgl2: false,
  });
  assert.equal(backends.webgl2Supported(documentStub()), true);
});

test("a stalled backend is abandoned for the next one and its late host is freed", async () => {
  let settle;
  const late = new Promise((resolve) => {
    settle = resolve;
  });
  const released = [];
  const selection = await backends.selectBackend({
    capabilities: { webgpu: true, webgl2: true },
    documentLike: documentStub(),
    timeoutMs: 10,
    release: (renderer) => released.push(renderer),
    open: async (backend) => (backend === "webgpu" ? late : { backend }),
  });
  assert.equal(selection.kind, "webgl2");
  assert.deepEqual(
    selection.attempts.map((attempt) => [attempt.backend, attempt.ok, attempt.failure]),
    [
      ["webgpu", false, "timeout"],
      ["webgl2", true, undefined],
    ],
  );
  assert.match(selection.attempts[0].detail, /webgpu did not start within 10 ms/);
  assert.deepEqual(released, [], "nothing is released before the late call settles");
  settle({ backend: "webgpu", late: true });
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(
    released.map((renderer) => renderer.late),
    [true],
    "the abandoned host is freed rather than kept behind the fallback",
  );
});

test("a stalled last backend reports an actionable timeout fallback", async () => {
  const released = [];
  const selection = await backends.selectBackend({
    capabilities: { webgpu: false, webgl2: true },
    documentLike: documentStub(),
    timeoutMs: 10,
    release: (renderer) => released.push(renderer),
    open: async () => new Promise(() => {}),
  });
  assert.equal(selection.kind, "unavailable");
  assert.equal(selection.failure, "timeout");
  assert.equal(selection.attempts.length, 1);
  assert.match(selection.detail, /webgl2 did not start within 10 ms/);
  assert.deepEqual(released, [], "a hung call never produces a host to release");
});

test("the fallback opens its own fresh canvas, never the WebGPU one", async () => {
  const documentLike = documentStub();
  const seen = [];
  const selection = await backends.selectBackend({
    capabilities: { webgpu: true, webgl2: true },
    size: { width: 320, height: 180 },
    documentLike,
    open: async (backend, canvas) => {
      seen.push({ backend, canvas });
      if (backend === "webgpu") throw new Error("no usable adapter");
      return { kind: backend };
    },
  });
  assert.equal(selection.kind, "webgl2");
  assert.equal(selection.attempts.length, 2);
  assert.deepEqual(
    selection.attempts.map((attempt) => [attempt.backend, attempt.ok]),
    [
      ["webgpu", false],
      ["webgl2", true],
    ],
  );
  assert.equal(selection.canvas.width, 320);
  assert.equal(selection.canvas.height, 180);
  assert.notEqual(seen[0].canvas, seen[1].canvas, "the fallback canvas is fresh");
  assert.equal(seen[0].canvas.width, 320);
  assert.deepEqual(
    seen.map((entry) => entry.canvas),
    documentLike.created,
    "one canvas per attempt",
  );
});

test("no Rust backend reports an unavailable stage with a localized failure", async () => {
  const selection = await backends.selectBackend({
    capabilities: { webgpu: true, webgl2: true },
    documentLike: documentStub(),
    open: async (backend) => {
      const error = new Error(`${backend} refused`);
      error.failure = backend === "webgl2" ? "package" : "adapter";
      throw error;
    },
  });
  assert.equal(selection.kind, "unavailable");
  assert.equal(selection.failure, "package");
  assert.match(selection.detail, /webgl2 refused/);

  const none = await backends.selectBackend({
    capabilities: { webgpu: false, webgl2: false },
    documentLike: documentStub(),
    open: async () => assert.fail("no backend was offered"),
  });
  assert.equal(none.kind, "unavailable");
  assert.equal(none.failure, "unsupported");
  assert.deepEqual(none.attempts, []);
});

test("a fresh canvas is sized before a context exists and stays detached", () => {
  const documentLike = documentStub();
  const canvas = backends.createFreshCanvas(760, 196, documentLike);
  assert.equal(canvas.width, 760);
  assert.equal(canvas.height, 196);
  assert.deepEqual(canvas.asked, [], "sizing requests no context");
  const zero = backends.createFreshCanvas(0, 0, documentStub());
  assert.equal(zero.width, 1, "a zero-size canvas is never created");
  assert.equal(zero.height, 1);
});

test("the fallback package resolves under a nested base", () => {
  const base = "https://example.test/releases/v0.1.0/";
  assert.equal(
    backends.backendPackageUrl("webgl2", base).href,
    "https://example.test/releases/v0.1.0/webgl2/",
  );
  assert.equal(
    backends.backendPackageUrl("webgpu", base).href,
    "https://example.test/releases/v0.1.0/webgpu/",
  );
  assert.equal(backends.GPU_MANIFEST, "manifest.json");
});

test("the fallback package is imported once and cached", async () => {
  backends.resetFallbackPackageCache();
  const directory = join(scratch, "fallback-module");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "entry.js"),
    [
      "let inits = 0;",
      "export default async function init() { inits += 1; }",
      "export function webgl2_available() { return true; }",
      "export const BrowserRenderer = { create_webgl2_for_canvas: async () => ({}) };",
      "export function initCount() { return inits; }",
      "",
    ].join("\n"),
  );
  // The served base is the package directory, exactly as the bundle resolves it
  // under a nested path; the manifest entry resolves beside it.
  const base = new URL(`${pathToFileURL(directory).href}/`);
  let fetches = 0;
  const fetchLike = async (url) => {
    fetches += 1;
    assert.equal(new URL(url).href, new URL("manifest.json", base).href);
    return {
      ok: true,
      status: 200,
      async json() {
        return { format: 1, entry: "entry.js", wasm: "entry_bg.wasm", files: [] };
      },
    };
  };
  const module = await backends.loadFallbackPackage(base, fetchLike);
  assert.equal(module.webgl2_available(), true);
  assert.equal(module.initCount(), 1, "the module is initialised once");
  assert.equal(await backends.loadFallbackPackage(base, fetchLike), module);
  assert.equal(fetches, 1, "the manifest is read once per page");

  backends.resetFallbackPackageCache();
  const missing = await backends
    .loadFallbackPackage(base, async () => ({
      ok: false,
      status: 404,
      json: async () => ({}),
    }))
    .catch((error) => error);
  assert.equal(missing.failure, "package");
  assert.match(missing.message, /HTTP 404/);

  backends.resetFallbackPackageCache();
  const refused = await backends
    .loadFallbackPackage(base, async () => ({
      ok: true,
      status: 200,
      json: async () => ({ format: 2, entry: "entry.js", files: [] }),
    }))
    .catch((error) => error);
  assert.equal(refused.failure, "package");
  assert.match(refused.message, /not understood/);
  backends.resetFallbackPackageCache();
});

test("the WebGL2 package collects reproducibly, hashed and ES-module marked", async () => {
  const directory = join(scratch, "webgl2-package");
  await mkdir(directory, { recursive: true });
  const glue = "export default async function init() {}\n";
  const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
  await writeFile(join(directory, "avengine_animator_wasm_render.js"), glue);
  await writeFile(join(directory, "avengine_animator_wasm_render_bg.wasm"), wasm);
  const first = await webgl2.collectWebgl2Package(directory);
  const second = await webgl2.collectWebgl2Package(directory);
  assert.deepEqual(first.manifest, second.manifest, "the manifest is reproducible");
  assert.equal(first.manifest.format, webgl2.WEBGL2_MANIFEST_VERSION);
  assert.equal(first.manifest.entry, "avengine_animator_wasm_render.js");
  assert.equal(first.manifest.wasm, "avengine_animator_wasm_render_bg.wasm");
  assert.deepEqual(first.files.map((file) => file.name), [
    "avengine_animator_wasm_render.js",
    "avengine_animator_wasm_render_bg.wasm",
    "package.json",
  ]);
  const marker = first.files.find((file) => file.name === "package.json");
  assert.equal(new TextDecoder().decode(marker.source), '{\n  "type": "module"\n}\n');
  for (const file of first.files) {
    assert.equal(
      file.sha256,
      createHash("sha256").update(file.source).digest("hex"),
      `${file.name} sha256 matches its bytes`,
    );
    assert.equal(file.bytes, file.source.byteLength);
  }
  assert.equal(await webgl2.collectWebgl2Package(join(scratch, "absent")), null);
  const plugin = webgl2.webgl2Package({ source: directory });
  assert.equal(plugin.name, "avengine-gpu-package-webgl2");
  assert.equal(webgl2.WEBGL2_PACKAGE_DIR, "webgl2");
});

test("the built fallback package collects reproducibly", async (t) => {
  const directory = join(editor, "..", "crates", "wasm-render", "pkg-webgl");
  const first = await webgl2.collectWebgl2Package(directory);
  if (!first) {
    t.diagnostic(
      "no built WebGL2 package; run animator/crates/wasm-render/build-webgl.sh to check the shipped bytes",
    );
    return;
  }
  const second = await webgl2.collectWebgl2Package(directory);
  assert.deepEqual(first.manifest, second.manifest);
  const wasm = first.files.find((file) => file.name.endsWith("_bg.wasm"));
  assert.ok(wasm.bytes > 1_000_000, "the wasm module is the real package");
  assert.match(wasm.sha256, /^[0-9a-f]{64}$/);
  t.diagnostic(
    `webgl2 package: wasm ${wasm.bytes} B sha256 ${wasm.sha256.slice(0, 12)}…, ${first.files.length} files`,
  );
});

/** A renderer stub that records every call a lifecycle makes. */
function rendererStub(name) {
  return { name, applied: [], painted: [], released: 0 };
}

test("one generation applies the snapshot once, and a present paints the playhead", async () => {
  const state = { ron: "project", plan: '{"skin":"a"}', time_s: 0.25 };
  const renderer = rendererStub("first");
  const events = [];
  const lifecycle = lifecycleModule.createStageLifecycle({
    create: async () => renderer,
    snapshot: () => ({
      ron: state.ron,
      plan: state.plan,
      time_s: state.time_s,
      width: 320,
      height: 180,
      assets: ["atlas"],
    }),
    apply: (target, snapshot) => target.applied.push(snapshot),
    paint: (target, snapshot) => {
      target.painted.push(snapshot.time_s);
      return 0;
    },
    release: (target) => {
      target.released += 1;
    },
    onStatus: (generation, kind) => events.push([generation, kind]),
  });

  assert.equal(lifecycle.state(), "idle");
  assert.equal(lifecycle.generation(), 0);
  assert.equal(lifecycle.present(), undefined, "nothing presents before a host exists");

  assert.equal(await lifecycle.start(), true);
  assert.equal(await lifecycle.start(), true, "a repeated start joins the generation");
  assert.equal(lifecycle.generation(), 1);
  assert.equal(renderer.applied.length, 1);
  assert.equal(renderer.applied[0].ron, "project");

  state.time_s = 0.5;
  assert.equal(lifecycle.present(), 0);
  assert.deepEqual(renderer.painted, [0.5], "the editor clock is the only clock");
  assert.deepEqual(events, [
    [1, "building"],
    [1, "ready"],
  ]);
});

test("a restored context rebuilds the generation and replays the current state", async () => {
  const document = { ron: "v1", plan: "p1", time_s: 0.25, revision: 1 };
  const created = [];
  const released = [];
  let fallback;
  const lifecycle = lifecycleModule.createStageLifecycle({
    create: async () => {
      const renderer = rendererStub(`gen-${created.length + 1}`);
      created.push(renderer);
      return renderer;
    },
    snapshot: () => ({
      ron: document.ron,
      plan: document.plan,
      time_s: document.time_s,
      width: 320,
      height: 180,
      assets: [],
    }),
    apply: (renderer, snapshot) => renderer.applied.push(snapshot),
    paint: (renderer, snapshot) => {
      renderer.painted.push(snapshot.time_s);
      return 0;
    },
    release: (renderer) => released.push(renderer.name),
    onFallback: (failure, detail) => {
      fallback = { failure, detail };
    },
  });

  await lifecycle.start();
  // The user keeps editing while the surface is gone.
  document.ron = "v2 with an unsaved note";
  document.plan = "p2";
  document.time_s = 0.75;
  const revision = document.revision;

  assert.equal(await lifecycle.rebuild("context-restored"), true);
  assert.equal(lifecycle.generation(), 2);
  assert.deepEqual(released, ["gen-1"], "the lost generation is released once");
  assert.deepEqual(created.map((renderer) => renderer.name), ["gen-1", "gen-2"]);
  assert.equal(created[1].applied.length, 1);
  assert.equal(created[1].applied[0].ron, "v2 with an unsaved note");
  assert.equal(created[1].applied[0].plan, "p2");
  assert.equal(created[1].applied[0].time_s, 0.75);
  assert.equal(document.revision, revision, "replay never modifies the document");
  assert.equal(fallback, undefined);

  lifecycle.present();
  assert.deepEqual(created[1].painted, [0.75], "the replayed playhead is the current one");

  lifecycle.dispose();
  assert.deepEqual(released, ["gen-1", "gen-2"]);
  assert.equal(lifecycle.state(), "disposed");
  assert.equal(await lifecycle.rebuild("context-restored"), false);
  assert.equal(lifecycle.present(), undefined);
});

test("a rejected host or apply falls back instead of crashing", async () => {
  const failures = [];
  const refused = lifecycleModule.createStageLifecycle({
    create: async () => {
      const error = new Error("no usable adapter");
      error.failure = "adapter";
      throw error;
    },
    snapshot: () => assert.fail("a failed build reads no state"),
    apply: () => assert.fail("a failed build applies nothing"),
    paint: () => assert.fail("a failed build paints nothing"),
    onFallback: (failure, detail) => failures.push([failure, detail]),
  });
  assert.equal(await refused.start(), false);
  assert.equal(refused.state(), "failed");
  assert.deepEqual(failures, [["adapter", "no usable adapter"]]);

  const released = [];
  const broken = lifecycleModule.createStageLifecycle({
    create: async () => rendererStub("broken"),
    snapshot: () => ({ ron: "", plan: "", time_s: 0, width: 1, height: 1, assets: [] }),
    apply: () => {
      throw new Error("document rejected");
    },
    paint: () => assert.fail("a failed generation paints nothing"),
    release: (renderer) => released.push(renderer.name),
    onFallback: (failure) => failures.push([failure, "document rejected"]),
  });
  assert.equal(await broken.start(), false);
  assert.deepEqual(failures[1], ["exception", "document rejected"]);
  assert.deepEqual(released, ["broken"], "a generation that cannot apply is released");
});

test("a restored canvas context rebuilds through the event bridge", async () => {
  const listeners = new Map();
  const canvas = {
    addEventListener(type, handler) {
      listeners.set(type, handler);
    },
    removeEventListener(type) {
      listeners.delete(type);
    },
  };
  let rebuilt = 0;
  let lost = 0;
  const lifecycle = {
    state: () => "ready",
    generation: () => 1,
    renderer: () => undefined,
    start: async () => true,
    rebuild: async () => {
      rebuilt += 1;
      return true;
    },
    present: () => 0,
    dispose: () => {},
  };
  const detach = lifecycleModule.watchContext(canvas, lifecycle, {
    lost: () => {
      lost += 1;
    },
  });
  let prevented = 0;
  listeners.get("webglcontextlost")({ preventDefault: () => (prevented += 1) });
  assert.equal(prevented, 1, "a lost context is acknowledged so it can be restored");
  assert.equal(lost, 1);
  listeners.get("webglcontextrestored")();
  await new Promise((resolve_) => setImmediate(resolve_));
  assert.equal(rebuilt, 1, "the restored context rebuilds the renderer");
  detach();
  assert.equal(listeners.size, 0);
});
test("a disposal during creation releases the arriving host instead of adopting it", async () => {
  let arrive;
  const released = [];
  let applied = 0;
  const lifecycle = lifecycleModule.createStageLifecycle({
    create: () =>
      new Promise((resolve) => {
        arrive = resolve;
      }),
    snapshot: () => ({ ron: "r", plan: "p", time_s: 0, width: 8, height: 8, assets: [] }),
    apply: () => {
      applied += 1;
    },
    paint: () => 0,
    release: (renderer) => released.push(renderer.name),
  });

  const starting = lifecycle.start();
  // The user switched project or closed the stage while its device was still
  // being requested: the host arrives after the generation was cancelled.
  lifecycle.dispose();
  arrive(rendererStub("late"));

  assert.equal(await starting, false, "a cancelled build reports no presented stage");
  assert.deepEqual(released, ["late"], "the cancelled host is released exactly once");
  assert.equal(applied, 0, "a cancelled host never receives the document");
  assert.equal(lifecycle.state(), "disposed");
  assert.equal(lifecycle.renderer(), undefined);
});

test("a second start joins the build in flight instead of racing a device", async () => {
  const created = [];
  let arrive;
  const lifecycle = lifecycleModule.createStageLifecycle({
    create: () => {
      const renderer = rendererStub(`gen-${created.length + 1}`);
      created.push(renderer.name);
      return new Promise((resolve) => {
        arrive = () => resolve(renderer);
      });
    },
    snapshot: () => ({ ron: "r", plan: "p", time_s: 0, width: 8, height: 8, assets: [] }),
    apply: () => {},
    paint: () => 0,
  });

  const first = lifecycle.start();
  const second = lifecycle.start();
  arrive();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.deepEqual(created, ["gen-1"], "one device is requested for one mount");
  assert.equal(lifecycle.generation(), 1);
  lifecycle.dispose();
});

/** A primary-stage host stub that records its own disposal. */
function hostStub(backend, overrides = {}) {
  const host = {
    backend,
    module: {},
    canvas: { removed: 0, remove() { this.removed += 1; } },
    renderer: {
      device_is_lost: false,
      context_lost: false,
      freed: 0,
      free() {
        this.freed += 1;
      },
    },
    ...overrides,
  };
  return host;
}

test("a project open adopts the kept host instead of creating a second device", () => {
  stageHost.releaseStageHost();
  const host = hostStub("webgpu");
  stageHost.keepStageHost(host);
  assert.equal(stageHost.cachedStageHost(), host);
  assert.equal(stageHost.takeStageHost("webgpu"), host, "the same host is handed to the next open");
  assert.equal(host.renderer.freed, 0, "adopting a host does not free it");
  assert.equal(host.canvas.removed, 0, "adopting a host keeps its canvas");
  assert.equal(stageHost.takeStageHost("webgpu"), undefined, "a host is adopted once");
});

test("an incompatible backend and a lost host are never reused", () => {
  stageHost.releaseStageHost();
  const webgpu = hostStub("webgpu");
  stageHost.keepStageHost(webgpu);
  assert.equal(stageHost.takeStageHost("webgl2"), undefined);
  assert.equal(webgpu.renderer.freed, 0, "a different backend leaves the host cached");

  const webgl2 = hostStub("webgl2");
  stageHost.keepStageHost(webgl2);
  assert.equal(webgpu.renderer.freed, 1, "keeping another backend frees the previous host");
  assert.equal(webgpu.canvas.removed, 1);

  webgl2.renderer.device_is_lost = true;
  assert.equal(stageHost.takeStageHost("webgl2"), undefined, "a lost device is not reused");
  assert.equal(webgl2.renderer.freed, 1, "the lost generation is freed once");
  assert.equal(webgl2.canvas.removed, 1);
});

test("a lost WebGL2 context is discarded so the restore rebuilds on a new canvas", () => {
  stageHost.releaseStageHost();
  const host = hostStub("webgl2");
  host.renderer.context_lost = true;
  stageHost.keepStageHost(host);
  assert.equal(stageHost.cachedStageHost(), undefined, "a lost context is not kept");
  assert.equal(host.renderer.freed, 1);
  assert.equal(host.canvas.removed, 1);
});

test("leaving the Rust stage frees the kept host exactly once", () => {
  stageHost.releaseStageHost();
  const host = hostStub("webgpu");
  stageHost.keepStageHost(host);
  stageHost.releaseStageHost();
  assert.equal(stageHost.cachedStageHost(), undefined);
  assert.equal(host.renderer.freed, 1);
  assert.equal(host.canvas.removed, 1);
  stageHost.releaseStageHost();
  assert.equal(host.renderer.freed, 1, "releasing an empty cache frees nothing else");
});
