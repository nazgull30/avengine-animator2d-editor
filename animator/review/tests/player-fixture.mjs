import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ASSET_ROOT = new URL("../assets/", import.meta.url);

export async function loadAssets() {
  const [shell, style, state, ui, bootstrap] = await Promise.all([
    readFile(new URL("shell.html", ASSET_ROOT), "utf8"),
    readFile(new URL("deck.css", ASSET_ROOT), "utf8"),
    readFile(new URL("player/state.js", ASSET_ROOT), "utf8"),
    readFile(new URL("player/ui.js", ASSET_ROOT), "utf8"),
    readFile(new URL("player/bootstrap.js", ASSET_ROOT), "utf8")
  ]);
  return { shell, style, state, ui, bootstrap };
}

export function scriptSafeJson(value) {
  const escapes = { "<": "\\u003c", ">": "\\u003e", "&": "\\u0026", "\u2028": "\\u2028", "\u2029": "\\u2029" };
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (char) => escapes[char]);
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function createPayloads() {
  const encoder = new TextEncoder();
  const records = [
    { id: "p0-doc", kind: "document", mime: "application/json", bytes: encoder.encode(JSON.stringify({ name: "Hero <One>", clips: ["attack", "idle", "slow", "late", "broken", "still"] })) },
    { id: "p0-tex0", kind: "texture", mime: "image/png", bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]) },
    { id: "p1-doc", kind: "document", mime: "application/json", bytes: encoder.encode(JSON.stringify({ name: "Second hero", clips: ["attack", "wave"] })) },
    { id: "rt-webgl2-wasm", kind: "wasm", mime: "application/wasm", bytes: new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 9, 8, 7]) }
  ];
  return records;
}

export function syntheticDeck() {
  const payloads = createPayloads();
  return {
    format: "avengine.animator.review",
    version: 1,
    wire: 1,
    mode: "interactive",
    title: "Synthetic <Review> & \"Test\" <script>window.__pwned=1</script>",
    language: "en",
    background: "#f1eee6",
    capture: {
      width: 640,
      height: 480,
      fps: 50,
      stepMs: 20,
      camera: { scope: "clip", fit: "artwork", paddingPx: 16, explicit: null }
    },
    player: { defaultProject: "p0", defaultClip: "attack", loopDefault: true, speeds: [0.25, 0.5, 1, 2] },
    projects: [
      {
        id: "p0",
        name: "Hero <One>",
        source: { kind: "editor-current", path: null, revision: 3, documentFormat: "json", documentVersion: 6, documentSha256: "0".repeat(64) },
        portrait: null,
        clips: [
          { id: "attack", label: "Attack", durationMs: 200, holdMs: 100, looping: false, still: false, camera: { scale: 1, originPx: [320, 240] } },
          { id: "idle", label: "Idle \"loop\"", durationMs: 100, holdMs: 0, looping: true, still: false, camera: { scale: 1, originPx: [320, 240] } },
          { id: "slow", label: "Slow load", durationMs: 200, holdMs: 0, looping: true, still: false, camera: { scale: 1, originPx: [320, 240] } },
          { id: "late", label: "Late load", durationMs: 200, holdMs: 0, looping: true, still: false, camera: { scale: 1, originPx: [320, 240] } },
          { id: "broken", label: "Broken", durationMs: 200, holdMs: 0, looping: true, still: false, camera: { scale: 1, originPx: [320, 240] } },
          { id: "still", label: "Static pose", durationMs: 0, holdMs: 0, looping: false, still: true, camera: { scale: 0.5, originPx: [100, 80] } }
        ],
        document: { payload: "p0-doc", format: "json", encoding: "utf-8" },
        textures: [{ asset: "body", mime: "image/png", payload: "p0-tex0", width: 1, height: 1, sha256: "1".repeat(64) }]
      },
      {
        id: "p1",
        name: "Второй герой",
        source: { kind: "mcp-project", path: "second/animator.ron", revision: 0, documentFormat: "ron", documentVersion: 6, documentSha256: "2".repeat(64) },
        portrait: null,
        clips: [
          { id: "attack", label: "Атака", durationMs: 80, holdMs: 40, looping: false, still: false, camera: { scale: 0.8, originPx: [200, 160] } },
          { id: "wave", label: "Волна", durationMs: 120, holdMs: 0, looping: true, still: false, camera: { scale: 0.8, originPx: [200, 160] } }
        ],
        document: { payload: "p1-doc", format: "json", encoding: "utf-8" },
        textures: []
      }
    ],
    runtime: {
      profile: "webgpu-then-webgl2",
      jsonAdapter: "committed-pkg",
      packages: [{ id: "render-webgl2", payload: "rt-webgl2-wasm", sha256: sha256(payloads[3].bytes) }]
    },
    payloads: payloads.map((record) => ({
      id: record.id,
      kind: record.kind,
      mime: record.mime,
      byteLength: record.bytes.length,
      sha256: sha256(record.bytes),
      encoding: "base64"
    })),
    warnings: [
      { code: "interactive_extractable", projectId: "p0", clipId: null, message: "Interactive mode embeds rig data and textures that can be extracted." },
      { code: "sample_warning", projectId: "p0", clipId: "attack", message: "Sample <warning> text" }
    ],
    annotations: [],
    comparison: null
  };
}

export function stubModeSource() {
  return `
(function () {
  "use strict";
  var RP = (globalThis.ReviewPlayer = globalThis.ReviewPlayer || {});
  var stub = (globalThis.__reviewStub = {
    opens: [],
    draws: [],
    disposes: [],
    resizes: [],
    overlays: [],
    ikResets: [],
    pointerDowns: [],
    pointerMoves: [],
    pointerUps: [],
    setViews: [],
    resetViews: [],
    events: [],
    gates: {}
  });
  stub.hold = function hold(key) {
    if (!stub.gates[key]) stub.gates[key] = [];
    var gate = { resolve: null };
    gate.promise = new Promise(function (resolve) { gate.resolve = resolve; });
    stub.gates[key].push(gate);
    return true;
  };
  stub.release = function release(key) {
    var list = stub.gates[key];
    if (!list || !list.length) return false;
    var gate = list.shift();
    if (gate.resolve) {
      var resolve = gate.resolve;
      gate.resolve = null;
      resolve();
    }
    return true;
  };
  function codeError(code, message) {
    var error = new Error(message || code);
    error.code = code;
    return error;
  }
  function abortError() {
    var error = new Error("aborted");
    error.name = "AbortError";
    return error;
  }
  RP.openMode = async function openMode(args) {
    var deck = args.deck;
    var canvas = args.canvas;
    var project = args.project;
    var clip = args.clip;
    var signal = args.signal;
    var payload = args.payload;
    var key = project.id + ":" + clip.id;
    var record = { key: key, projectId: project.id, clipId: clip.id, disposed: false };
    stub.opens.push(record);
    stub.events.push({ type: "open", key: key });
    var docBytes = payload(project.document.payload);
    record.docLength = docBytes.length;
    record.docFirst = docBytes[0];
    record.docIsUint8 = docBytes instanceof Uint8Array;
    var textureLengths = (project.textures || []).map(function (texture) {
      return payload(texture.payload).length;
    });
    record.textureLengths = textureLengths;

    var ignoreAbort = clip.id === "late";
    var gateList = stub.gates[clip.id];
    var gate = gateList && gateList.length ? gateList[0] : null;
    if (gate) {
      await new Promise(function (resolve, reject) {
        var settled = false;
        function detach() {
          var list = stub.gates[clip.id];
          if (!list) return;
          var index = list.indexOf(gate);
          if (index !== -1) list.splice(index, 1);
        }
        function cleanup() { if (signal) signal.removeEventListener("abort", onAbort); }
        function finish() {
          if (settled) return;
          settled = true;
          detach();
          cleanup();
          resolve();
        }
        function onAbort() {
          if (settled || ignoreAbort) return;
          settled = true;
          detach();
          cleanup();
          reject(abortError());
        }
        gate.promise.then(finish);
        if (signal && !ignoreAbort) {
          if (signal.aborted) { onAbort(); return; }
          signal.addEventListener("abort", onAbort, { once: true });
        }
      });
    }
    var delay = !gate && (clip.id === "slow" || clip.id === "late") ? 300 : 0;
    if (delay) {
      await new Promise(function (resolve, reject) {
        var timer = setTimeout(function () {
          if (signal) signal.removeEventListener("abort", onAbort);
          resolve();
        }, delay);
        function onAbort() {
          if (signal) signal.removeEventListener("abort", onAbort);
          if (ignoreAbort) return;
          clearTimeout(timer);
          reject(abortError());
        }
        if (signal && signal.aborted && !ignoreAbort) {
          clearTimeout(timer);
          reject(abortError());
          return;
        }
        if (signal) signal.addEventListener("abort", onAbort, { once: true });
      });
    }
    if (signal && signal.aborted && !ignoreAbort) throw abortError();
    if (clip.id === "broken") throw codeError("missing_texture", "missing texture for test");

    var width = project.id === "p1" ? 320 : 640;
    var height = project.id === "p1" ? 240 : 480;
    canvas.width = width;
    canvas.height = height;
    var ctx = canvas.getContext("2d");
    if (!ctx) throw codeError("render_failed", "no 2d canvas context");
    var viewState = { zoom: 1, panX: 0, panY: 0 };
    var clipIndex = project.clips.findIndex(function (entry) { return entry.id === clip.id; });
    var disposed = false;
    var view;
    function paint(timeMs) {
      ctx.fillStyle = "rgb(" + (Math.floor(timeMs) % 256) + "," + (Math.min(clipIndex, 3) * 50 + 20) + ",30)";
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(10 + (Math.floor(timeMs) % 40), 10, 40, 40);
    }
    view = {
      backend: "webgl2",
      adapter: "Stub WebGL2",
      width: width,
      height: height,
      draw: function draw(timeMs) {
        if (disposed) throw codeError("disposed", "live player disposed");
        stub.draws.push({ key: key, timeMs: timeMs });
        stub.events.push({ type: "draw", key: key });
        paint(timeMs);
        return { time_ms: timeMs, backend: "webgl2" };
      },
      dispose: function dispose() {
        if (disposed) return;
        disposed = true;
        record.disposed = true;
        stub.disposes.push(key);
        stub.events.push({ type: "dispose", key: key });
      },
      getView: function getView() {
        return { zoom: viewState.zoom, panX: viewState.panX, panY: viewState.panY };
      },
      setView: function setView(next) {
        if (next && next.zoom !== undefined) viewState.zoom = next.zoom;
        if (next && next.panX !== undefined) viewState.panX = next.panX;
        if (next && next.panY !== undefined) viewState.panY = next.panY;
        stub.setViews.push({ key: key, zoom: viewState.zoom, panX: viewState.panX, panY: viewState.panY });
      },
      resetView: function resetView() {
        viewState.zoom = 1;
        viewState.panX = 0;
        viewState.panY = 0;
        stub.resetViews.push(key);
      },
      resize: function resize(nextWidth, nextHeight) {
        width = nextWidth;
        height = nextHeight;
        canvas.width = width;
        canvas.height = height;
        view.width = width;
        view.height = height;
        stub.resizes.push({ key: key, width: width, height: height });
      }
    };
    if (project.id === "p1") {
      view.setOverlayFlags = function setOverlayFlags(flags) {
        stub.overlays.push({ key: key, flags: Object.assign({}, flags) });
      };
      view.listIkTargets = function listIkTargets() {
        return [{ nodeId: "hand", label: "Hand IK", world: [10, 20], originalWorld: [10, 20] }];
      };
      view.resetInteractiveTargets = function resetInteractiveTargets() {
        stub.ikResets.push(key);
      };
      view.pointerDown = function pointerDown(x, y, pointerId) {
        stub.pointerDowns.push({ key: key, x: x, y: y, pointerId: pointerId });
        return y < 120;
      };
      view.pointerMove = function pointerMove(x, y, pointerId) {
        stub.pointerMoves.push({ key: key, x: x, y: y, pointerId: pointerId });
      };
      view.pointerUp = function pointerUp(x, y, pointerId) {
        stub.pointerUps.push({ key: key, x: x, y: y, pointerId: pointerId });
      };
    }
    return view;
  };
})();`;
}

export async function buildFixture(options = {}) {
  const assets = await loadAssets();
  const deck = options.deck || syntheticDeck();
  const payloadRecords = options.payloads || createPayloads();
  const includeStub = options.includeStub !== false;
  const stubSource = options.stubSource !== undefined ? options.stubSource : (includeStub ? stubModeSource() : "");
  const dataParts = [`<script type="application/json" id="review-deck">${scriptSafeJson(deck)}</script>`];
  for (const record of payloadRecords) {
    dataParts.push(
      `<script type="application/octet-stream" data-payload="${record.id}" data-kind="${record.kind}" data-sha256="${sha256(record.bytes)}">${Buffer.from(record.bytes).toString("base64")}</script>`
    );
  }
  const scripts = [stubSource, assets.state, assets.ui, assets.bootstrap].filter(Boolean).join("\n;\n");
  let html = assets.shell;
  html = html.replace("<!--REVIEW_STYLE-->", `<style>${assets.style}</style>`);
  html = html.replace("<!--REVIEW_DATA-->", dataParts.join("\n"));
  html = html.replace("<!--REVIEW_SCRIPT-->", `<script>${scripts}</script>`);
  const directory = await mkdtemp(join(tmpdir(), "review-player-test-"));
  const filePath = join(directory, "fixture.html");
  await writeFile(filePath, html, "utf8");
  return {
    filePath,
    url: pathToFileURL(filePath).href,
    html,
    directory,
    cleanup: () => rm(directory, { recursive: true, force: true })
  };
}

export async function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    "/tmp/pw166/node_modules/playwright",
    "/tmp/pw166/node_modules/playwright-core",
    "playwright",
    "playwright-core"
  ].filter(Boolean);
  const require = createRequire(import.meta.url);
  for (const candidate of candidates) {
    try {
      const loaded = require(candidate);
      if (loaded && loaded.chromium) return loaded;
      if (loaded && loaded.default && loaded.default.chromium) return loaded.default;
    } catch (ignored) {
      /* try next candidate */
    }
  }
  return null;
}
