#!/usr/bin/env node
// Offline WebGL2 Review Player IK/overlay browser check.
//
//   NODE_PATH=<playwright-modules> node animator/review/tests/ik-player.mjs [outDir]
//
// Exercises the live WASM player with a real textured rig that has an enabled
// IK constraint and a skinned mesh: sampled bone/mesh/IK overlays, mouse and
// touch target dragging, reset, camera transforms, playback and clip/project
// switching. Uses the committed JSON adapter and the working WebGL2 package in
// runs/offline-wasm-proof/pkg-webgl (no build step, no network).

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";

import { assembleReviewHtml } from "../builder/assemble-html.mjs";
import { buildRuntimeScript } from "../builder/wasm-inline.mjs";
import { Animator as NodeAnimator, initSync as initNodeAdapter } from "../../crates/wasm/pkg/avengine_animator_wasm.js";
import { boundsFromPose } from "../builder/camera.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");
const OUT_DIR = resolve(process.argv[2] || join(ROOT, "runs/ik-player"));

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch (error) {
  console.error(`failed: playwright is unavailable (${String(error.message).split("\n")[0]})`);
  process.exit(1);
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function scriptSafeJson(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

async function readText(relative) {
  return readFile(join(ROOT, relative), "utf8");
}

async function readBytes(relative) {
  return readFile(join(ROOT, relative));
}

function findRendererPackage() {
  const override = process.env.AVENGINE_ANIMATOR_REVIEW_RENDER_PKG;
  const candidates = [
    override,
    "runs/offline-wasm-proof/pkg-webgl",
    "animator/crates/wasm-render/pkg-webgl",
    "runs/wasm-render-webgl",
    "animator/crates/wasm-render/pkg",
  ].filter(Boolean);
  for (const candidate of candidates) {
    const dir = resolve(ROOT, candidate);
    if (
      existsSync(join(dir, "avengine_animator_wasm_render.js")) &&
      existsSync(join(dir, "avengine_animator_wasm_render_bg.wasm"))
    ) {
      return dir;
    }
  }
  return null;
}

function payloadTag(id, bytes) {
  const encoded = Buffer.from(bytes).toString("base64");
  return `<script type="application/octet-stream" data-payload="${id}" data-bytes="${bytes.length}">${encoded}</script>`;
}

function decodePng(buffer) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!buffer.subarray(0, 8).equals(signature)) throw new Error("not a PNG screenshot");
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
  }
  if (bitDepth !== 8 || interlace !== 0) {
    throw new Error(`unsupported screenshot PNG (depth ${bitDepth}, interlace ${interlace})`);
  }
  const channels =
    colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0;
  if (channels === 0) throw new Error(`unsupported screenshot color type ${colorType}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  let previous = Buffer.alloc(stride);
  let cursor = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[cursor];
    cursor += 1;
    const row = Buffer.from(raw.subarray(cursor, cursor + stride));
    cursor += stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? row[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;
      let value = row[x];
      if (filter === 1) value = (value + left) & 255;
      else if (filter === 2) value = (value + up) & 255;
      else if (filter === 3) value = (value + ((left + up) >> 1)) & 255;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value = (value + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft)) & 255;
      } else if (filter !== 0) {
        throw new Error(`unsupported PNG filter ${filter}`);
      }
      row[x] = value;
    }
    row.copy(pixels, y * stride);
    previous = row;
  }
  const rgba = Buffer.alloc(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    const source = index * channels;
    const target = index * 4;
    if (channels >= 3) {
      rgba[target] = pixels[source];
      rgba[target + 1] = pixels[source + 1];
      rgba[target + 2] = pixels[source + 2];
      rgba[target + 3] = channels === 4 ? pixels[source + 3] : 255;
    } else {
      rgba[target] = pixels[source];
      rgba[target + 1] = pixels[source];
      rgba[target + 2] = pixels[source];
      rgba[target + 3] = channels === 2 ? pixels[source + 1] : 255;
    }
  }
  return { width, height, rgba };
}

const BACKGROUND = [0x10, 0x18, 0x20];

function imageStats(image) {
  let painted = 0;
  let minX = image.width;
  let minY = image.height;
  let maxX = -1;
  let maxY = -1;
  const colours = new Set();
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const at = (y * image.width + x) * 4;
      const r = image.rgba[at];
      const g = image.rgba[at + 1];
      const b = image.rgba[at + 2];
      if (
        Math.abs(r - BACKGROUND[0]) > 3 ||
        Math.abs(g - BACKGROUND[1]) > 3 ||
        Math.abs(b - BACKGROUND[2]) > 3
      ) {
        painted += 1;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (colours.size <= 4096) colours.add((r << 16) | (g << 8) | b);
      }
    }
  }
  return { width: image.width, height: image.height, painted, colours: colours.size, box: painted > 0 ? [minX, minY, maxX, maxY] : null, hash: sha256(image.rgba).slice(0, 16) };
}

function imageDiff(first, second) {
  if (first.width !== second.width || first.height !== second.height) {
    return { sameSize: false, differingPixels: -1, maxChannelDelta: 255 };
  }
  let differingPixels = 0;
  let maxChannelDelta = 0;
  for (let at = 0; at < first.rgba.length; at += 4) {
    let pixelDelta = 0;
    for (let channel = 0; channel < 3; channel += 1) {
      const delta = Math.abs(first.rgba[at + channel] - second.rgba[at + channel]);
      if (delta > pixelDelta) pixelDelta = delta;
      if (delta > maxChannelDelta) maxChannelDelta = delta;
    }
    if (pixelDelta > 0) differingPixels += 1;
  }
  return { sameSize: true, differingPixels, maxChannelDelta };
}

function assertCheck(condition, message) {
  if (!condition) throw new Error(message);
}

function near(value, expected, tolerance, label) {
  assertCheck(
    Math.abs(value - expected) <= tolerance,
    `${label}: expected ${expected} +/- ${tolerance}, got ${value}`,
  );
}

// ---------------------------------------------------------------------------
// Build the real textured IK + mesh document and deck.

const baseDoc = JSON.parse(await readText("animator/editor/tests/fixtures/textured/rig.json"));
const bodyPng = await readBytes("animator/editor/tests/fixtures/textured/parts/body.png");
const headPng = await readBytes("animator/editor/tests/fixtures/textured/parts/head.png");

function buildDocument({ withIk, withMesh, name }) {
  const doc = structuredClone(baseDoc);
  doc.name = name;
  const hold = structuredClone(doc.clips[0]);
  hold.id = "hold";
  hold.name = "Hold";
  hold.duration_s = 0.5;
  hold.looping = true;
  hold.transform_tracks = [];
  hold.influence_tracks = [];
  hold.events = [];
  doc.clips = [doc.clips[0], hold];
  doc.clips[0].influence_tracks = [];
  if (withIk) {
    doc.constraints = [
      {
        id: "arm_two_bone",
        name: "Two Bone Arm IK",
        enabled: true,
        blend: 1,
        kind: {
          kind: "two_bone_ik",
          root: "body",
          mid: "arm",
          tip: "forearm",
          target: "ik_target",
          pole: { x: 0.5, y: 2 }
        }
      }
    ];
  } else {
    doc.constraints = [];
  }
  if (withMesh) {
    doc.slots.push({
      id: "mesh_slot",
      name: "Mesh Slot",
      bone: "root",
      layer: "base",
      default_attachment: "mesh_art",
      draw_order: 2,
    });
    doc.skins[0].slots.push({
      slot: "mesh_slot",
      attachments: [
        {
          id: "mesh_art",
          name: "Mesh Art",
          pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
          kind: {
            kind: "mesh",
            asset: "body",
            region: null,
            vertices: [
              { x: 0, y: 1.1 },
              { x: 0.9, y: 1.1 },
              { x: 0.9, y: 2.0 },
              { x: 0, y: 2.0 },
            ],
            uvs: [
              { x: 0, y: 0 },
              { x: 1, y: 0 },
              { x: 1, y: 1 },
              { x: 0, y: 1 },
            ],
            triangles: [
              [0, 1, 2],
              [0, 2, 3],
            ],
            bone_influences: [],
          },
        },
      ],
    });
  }
  return doc;
}

const docP0 = buildDocument({ withIk: true, withMesh: true, name: "Textured IK Mesh" });
const docP1 = buildDocument({ withIk: false, withMesh: false, name: "Plain Textured" });
const docP0Bytes = new TextEncoder().encode(JSON.stringify(docP0));
const docP1Bytes = new TextEncoder().encode(JSON.stringify(docP1));

const wasmModeSource = await readText("animator/review/assets/player/wasm-mode.js");
const adapterGlue = await readText("animator/crates/wasm/pkg/avengine_animator_wasm.js");
const adapterWasm = await readBytes("animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm");
const rendererDir = findRendererPackage();
if (!rendererDir) {
  console.error("failed: no WebGL2 wasm-render package found; expected runs/offline-wasm-proof/pkg-webgl");
  process.exit(1);
}
const rendererGlue = await readFile(join(rendererDir, "avengine_animator_wasm_render.js"), "utf8");
const rendererWasm = await readFile(join(rendererDir, "avengine_animator_wasm_render_bg.wasm"));

const runtimeScript = buildRuntimeScript({
  adapter: { key: "json-adapter", glueSource: adapterGlue },
  renderer: { key: "render-webgl2", glueSource: rendererGlue },
});

const captureWidth = 480;
const captureHeight = 360;
const CLIP_CAMERA = { scale: 96, originPx: [150, 290] };

function expectedArtworkBox(document, clipId, timeMs, camera) {
  initNodeAdapter({ module: adapterWasm });
  const animator = new NodeAnimator();
  try {
    const loaded = JSON.parse(animator.load_json(JSON.stringify(document)));
    if (!loaded.ok) throw new Error("expected geometry load failed");
    const snapshot = JSON.parse(animator.snapshot_json());
    const doc = typeof snapshot.document === "string" ? JSON.parse(snapshot.document) : snapshot.document;
    const request = JSON.stringify({ clip: clipId, pose: null, skin: doc.default_skin, time_s: timeMs / 1000 });
    const sampled = JSON.parse(animator.sample_json(request));
    if (!sampled.ok) throw new Error("expected geometry sample failed");
    const meshResult = JSON.parse(animator.mesh_json(request));
    if (!meshResult.ok) throw new Error("expected geometry mesh failed");
    const ikTargets = (doc.constraints ?? [])
      .filter((constraint) => constraint.enabled !== false && constraint.kind && (constraint.kind.kind === "ik" || constraint.kind.kind === "two_bone_ik"))
      .map((constraint) => constraint.kind.target);
    const bounds = boundsFromPose({ sample: sampled.sample, meshes: meshResult.meshes, mode: "artwork", ikTargets });
    return {
      minX: camera.originPx[0] + bounds.minX * camera.scale,
      maxX: camera.originPx[0] + bounds.maxX * camera.scale,
      minY: camera.originPx[1] - bounds.maxY * camera.scale,
      maxY: camera.originPx[1] - bounds.minY * camera.scale,
    };
  } finally {
    animator.free();
  }
}

const EXPECTED_BASELINE_BOX = expectedArtworkBox(docP0, "aim_cycle", 0, CLIP_CAMERA);

const deck = {
  format: "avengine.animator.review",
  version: 1,
  wire: 1,
  mode: "interactive",
  title: "Textured IK overlays",
  language: "en",
  background: "#101820",
  capture: {
    width: captureWidth,
    height: captureHeight,
    fps: 50,
    stepMs: 20,
    camera: { scope: "clip", fit: "explicit", paddingPx: 0, explicit: { scale: CLIP_CAMERA.scale, originPx: CLIP_CAMERA.originPx } },
  },
  player: { defaultProject: "p0", defaultClip: "aim_cycle", loopDefault: true, speeds: [0.25, 0.5, 1, 2] },
  projects: [
    {
      id: "p0",
      name: "Textured IK Mesh",
      source: {
        kind: "editor-current",
        path: null,
        revision: 3,
        documentFormat: "json",
        documentVersion: 2,
        documentSha256: sha256(docP0Bytes),
      },
      clips: [
        { id: "aim_cycle", label: "Aim Cycle", durationMs: 1000, holdMs: 0, looping: true, still: false, camera: CLIP_CAMERA },
        { id: "hold", label: "Hold", durationMs: 500, holdMs: 0, looping: true, still: false, camera: CLIP_CAMERA },
      ],
      document: { payload: "p0-doc", format: "json", encoding: "utf-8" },
      textures: [
        { asset: "body", mime: "image/png", payload: "p0-tex0", width: 1, height: 1, sha256: sha256(bodyPng) },
        { asset: "head", mime: "image/png", payload: "p0-tex1", width: 1, height: 1, sha256: sha256(headPng) },
      ],
    },
    {
      id: "p1",
      name: "Plain Textured",
      source: {
        kind: "mcp-project",
        path: "plain/animator.json",
        revision: 1,
        documentFormat: "json",
        documentVersion: 2,
        documentSha256: sha256(docP1Bytes),
      },
      clips: [
        { id: "aim_cycle", label: "Aim Cycle", durationMs: 1000, holdMs: 0, looping: true, still: false, camera: CLIP_CAMERA },
        { id: "hold", label: "Hold", durationMs: 500, holdMs: 0, looping: true, still: false, camera: CLIP_CAMERA },
      ],
      document: { payload: "p1-doc", format: "json", encoding: "utf-8" },
      textures: [
        { asset: "body", mime: "image/png", payload: "p1-tex0", width: 1, height: 1, sha256: sha256(bodyPng) },
        { asset: "head", mime: "image/png", payload: "p1-tex1", width: 1, height: 1, sha256: sha256(headPng) },
      ],
    },
  ],
  runtime: {
    profile: "webgl2",
    jsonAdapter: "committed-pkg",
    packages: [
      { id: "json-adapter", payload: "rt-json-wasm" },
      { id: "render-webgl2", payload: "rt-webgl2-wasm" },
    ],
  },
  payloads: [
    { id: "p0-doc", kind: "document", mime: "application/json", byteLength: docP0Bytes.length, sha256: sha256(docP0Bytes), encoding: "base64" },
    { id: "p1-doc", kind: "document", mime: "application/json", byteLength: docP1Bytes.length, sha256: sha256(docP1Bytes), encoding: "base64" },
    { id: "p0-tex0", kind: "texture", mime: "image/png", byteLength: bodyPng.length, sha256: sha256(bodyPng), encoding: "base64" },
    { id: "p0-tex1", kind: "texture", mime: "image/png", byteLength: headPng.length, sha256: sha256(headPng), encoding: "base64" },
    { id: "p1-tex0", kind: "texture", mime: "image/png", byteLength: bodyPng.length, sha256: sha256(bodyPng), encoding: "base64" },
    { id: "p1-tex1", kind: "texture", mime: "image/png", byteLength: headPng.length, sha256: sha256(headPng), encoding: "base64" },
    { id: "rt-json-wasm", kind: "wasm", mime: "application/wasm", byteLength: adapterWasm.length, sha256: sha256(adapterWasm), encoding: "base64" },
    { id: "rt-webgl2-wasm", kind: "wasm", mime: "application/wasm", byteLength: rendererWasm.length, sha256: sha256(rendererWasm), encoding: "base64" },
  ],
  warnings: [],
  annotations: [],
  comparison: null,
};

const payloadMap = new Map([
  ["p0-doc", docP0Bytes],
  ["p1-doc", docP1Bytes],
  ["p0-tex0", new Uint8Array(bodyPng)],
  ["p0-tex1", new Uint8Array(headPng)],
  ["p1-tex0", new Uint8Array(bodyPng)],
  ["p1-tex1", new Uint8Array(headPng)],
  ["rt-json-wasm", new Uint8Array(adapterWasm)],
  ["rt-webgl2-wasm", new Uint8Array(rendererWasm)],
]);

const harness = `
(function () {
  "use strict";
  var payloadTags = new Map();
  var nodes = document.querySelectorAll("script[data-payload]");
  for (var i = 0; i < nodes.length; i += 1) payloadTags.set(nodes[i].dataset.payload, nodes[i].textContent);
  var deck = JSON.parse(document.getElementById("review-deck").textContent);
  var canvas = document.getElementById("stage");
  function decodeBase64(text) {
    var binary = atob(text);
    var bytes = new Uint8Array(binary.length);
    for (var at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at);
    return bytes;
  }
  var cache = new Map();
  function payload(id) {
    if (!payloadTags.has(id)) return undefined;
    if (!cache.has(id)) cache.set(id, decodeBase64(payloadTags.get(id)));
    return cache.get(id);
  }
  function pick(projectId) {
    var project = deck.projects.find(function (entry) { return entry.id === (projectId || deck.player.defaultProject); });
    var clip = project.clips.find(function (entry) { return entry.id === (deck.player.defaultClip || project.clips[0].id); }) || project.clips[0];
    return { project: project, clip: clip };
  }
  window.__ik = {
    deck: deck,
    canvas: canvas,
    modes: new Map(),
    nextId: 1,
    payload: payload,
    async open(options) {
      options = options || {};
      var selected = pick(options.projectId);
      var controller = new AbortController();
      var started = performance.now();
      try {
        var mode = await ReviewPlayer.openMode({ deck: deck, canvas: canvas, project: selected.project, clip: selected.clip, signal: controller.signal, payload: payload });
        var id = this.nextId++;
        this.modes.set(id, { mode: mode, controller: controller });
        return {
          id: id,
          backend: mode.backend,
          adapter: mode.adapter,
          width: mode.width,
          height: mode.height,
          hasDownload: typeof mode.download !== "undefined",
          keys: Object.keys(mode),
          capabilities: mode.overlayCapabilities,
          elapsedMs: Number((performance.now() - started).toFixed(1)),
        };
      } catch (error) {
        return { error: { message: String(error && error.message ? error.message : error), code: error && error.code ? error.code : null } };
      }
    },
    call(id, method, args) {
      var entry = this.modes.get(id);
      if (!entry) return { ok: false, error: { message: "unknown mode", code: "unknown_mode" } };
      try {
        var result = entry.mode[method].apply(entry.mode, args || []);
        return { ok: true, result: result };
      } catch (error) {
        return { ok: false, error: { message: String(error && error.message ? error.message : error), code: error && error.code ? error.code : null, name: error && error.name ? error.name : null } };
      }
    },
    dispose(id) {
      var entry = this.modes.get(id);
      if (!entry) return { ok: false };
      try {
        entry.mode.dispose();
        return { ok: true, disposed: entry.mode.disposed, overlayCanvases: document.querySelectorAll("[data-review-overlay-canvas]").length };
      } catch (error) {
        return { ok: false, error: { message: String(error) } };
      }
    },
    cssPoint(id, world) {
      var entry = this.modes.get(id);
      var mode = entry.mode;
      var view = mode.getView();
      var ppu = 1;
      var deviceX = world[0] * ppu * view.scale + view.offsetX;
      var deviceY = mode.height - (world[1] * ppu * view.scale + view.offsetY);
      var rect = canvas.getBoundingClientRect();
      return {
        x: rect.left + deviceX * (rect.width / mode.width),
        y: rect.top + deviceY * (rect.height / mode.height),
        localX: deviceX * (rect.width / mode.width),
        localY: deviceY * (rect.height / mode.height),
        deviceX: deviceX,
        deviceY: deviceY,
      };
    },
    overlayStats() {
      var overlay = document.querySelector("[data-review-overlay-canvas]");
      if (!overlay) return { present: false };
      var ctx = overlay.getContext("2d");
      var data = ctx.getImageData(0, 0, overlay.width, overlay.height).data;
      var painted = 0;
      for (var at = 3; at < data.length; at += 4) if (data[at] > 0) painted += 1;
      return { present: true, width: overlay.width, height: overlay.height, painted: painted };
    },
    overlayAlphaAt(x, y) {
      var overlay = document.querySelector("[data-review-overlay-canvas]");
      if (!overlay) return 0;
      var ctx = overlay.getContext("2d");
      var data = ctx.getImageData(Math.max(0, Math.round(x)), Math.max(0, Math.round(y)), 1, 1).data;
      return data[3];
    },
  };
  window.__ikReady = true;
})();
`;

function buildDirectHtml() {
  const tags = Array.from(payloadMap.entries()).map(([id, bytes]) => payloadTag(id, bytes)).join("\n");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src blob: data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'" />
    <link rel="icon" href="data:," />
    <title>IK live Review Player test</title>
    <style>
      html, body { margin: 0; padding: 0; background: #101820; }
      #stage-wrap { position: relative; display: inline-block; }
      #stage { display: block; width: ${captureWidth}px; height: ${captureHeight}px; }
    </style>
  </head>
  <body>
    <div id="stage-wrap"><canvas id="stage" width="${captureWidth}" height="${captureHeight}"></canvas></div>
    <script type="application/json" id="review-deck">${scriptSafeJson(deck)}</script>
    ${tags}
    <script>window.__networkCalls = [];
      (function () {
        var originalFetch = window.fetch;
        window.fetch = function () { window.__networkCalls.push("fetch"); return Promise.reject(new Error("offline test: fetch disabled")); };
        var originalOpen = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function () { window.__networkCalls.push("xhr"); return originalOpen.apply(this, arguments); };
      })();
    </script>
    <script data-runtime-glue="1">${runtimeScript}</script>
    <script data-wasm-mode="1">${wasmModeSource}</script>
    <script data-test-harness="1">${harness}</script>
  </body>
</html>
`;
}

const DIRECT_PATH = join(OUT_DIR, "ik-direct.html");
const ASSEMBLED_PATH = join(OUT_DIR, "ik-assembled.html");

await mkdir(OUT_DIR, { recursive: true });
await writeFile(DIRECT_PATH, buildDirectHtml());

const [shellHtml, deckCss, stateSource, uiSource, bootstrapSource] = await Promise.all([
  readText("animator/review/assets/shell.html"),
  readText("animator/review/assets/deck.css"),
  readText("animator/review/assets/player/state.js"),
  readText("animator/review/assets/player/ui.js"),
  readText("animator/review/assets/player/bootstrap.js"),
]);
const assembled = assembleReviewHtml({
  deck,
  payloads: deck.payloads.map((meta) => ({
    id: meta.id,
    kind: meta.kind,
    mime: meta.mime,
    bytes: payloadMap.get(meta.id),
  })),
  assets: {
    shell: shellHtml,
    style: deckCss,
    runtimeGlue: runtimeScript,
    scripts: {
      state: stateSource,
      wasmMode: wasmModeSource,
      ui: uiSource,
      bootstrap: bootstrapSource,
    },
  },
});
await writeFile(ASSEMBLED_PATH, assembled.html);

// ---------------------------------------------------------------------------
// Browser run.

const launchOptions = {
  headless: true,
  args: [
    "--disable-features=WebGPU",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--no-first-run",
  ],
};
if (process.env.CHROMIUM_PATH) launchOptions.executablePath = process.env.CHROMIUM_PATH;

const browser = await chromium.launch(launchOptions);
const evidence = { checks: {}, screenshots: {}, overlay: {}, ui: {} };

try {
  // -------------------------------------------------------------------------
  // A. Direct mode API: overlays, drag, touch, reset, camera, playback.
  {
    const context = await browser.newContext({
      offline: true,
      viewport: { width: 700, height: 600 },
      deviceScaleFactor: 1,
    });
    await context.setOffline(true);
    const page = await context.newPage();
    const requests = [];
    const pageErrors = [];
    page.on("request", (request) => requests.push(request.url()));
    page.on("pageerror", (error) => pageErrors.push(String(error?.stack || error)));
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "gpu", { configurable: true, get: () => undefined });
    });
    await page.goto(pathToFileURL(DIRECT_PATH).href, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__ikReady === true, null, { timeout: 60_000 });

    const opened = await page.evaluate(() => window.__ik.open());
    assertCheck(!opened.error, `direct open failed: ${JSON.stringify(opened.error)}`);
    assertCheck(opened.backend === "webgl2", `backend ${opened.backend}`);
    assertCheck(opened.width === captureWidth && opened.height === captureHeight, `size ${opened.width}x${opened.height}`);
    assertCheck(opened.hasDownload === false, "live mode must not expose download");
    assertCheck(opened.capabilities.bones === true, "bones capability");
    assertCheck(opened.capabilities.meshes === true, "mesh capability");
    assertCheck(opened.capabilities.ik === true, "ik capability");
    const modeId = opened.id;
    evidence.checks.directOpen = opened;

    async function call(method, args = []) {
      const result = await page.evaluate(([id, name, methodArgs]) => window.__ik.call(id, name, methodArgs), [modeId, method, args]);
      assertCheck(result.ok, `${method} failed: ${JSON.stringify(result.error)}`);
      return result.result;
    }
    async function draw(timeMs) {
      const receipt = await call("draw", [timeMs]);
      return receipt;
    }
    async function screenshot(name) {
      const buffer = await page.locator("#stage").screenshot({ type: "png" });
      await writeFile(join(OUT_DIR, `${name}.png`), buffer);
      const image = decodePng(buffer);
      evidence.screenshots[name] = imageStats(image);
      return image;
    }
    async function overlayStats() {
      return page.evaluate(() => window.__ik.overlayStats());
    }

    const baseline0 = await draw(0);
    assertCheck(baseline0.meshes > 0, "direct frame must render mesh geometry");
    await call("setOverlayFlags", [{ bones: false, meshes: false, ik: false }]);
    await draw(0);
    const shot0 = await screenshot("direct-baseline-0");
    assertCheck(evidence.screenshots["direct-baseline-0"].painted > 4000, `textured baseline painted ${evidence.screenshots["direct-baseline-0"].painted}`);
    assertCheck(evidence.screenshots["direct-baseline-0"].colours > 1, `textured baseline colours ${evidence.screenshots["direct-baseline-0"].colours}`);
    const paintedBox = evidence.screenshots["direct-baseline-0"].box;
    assertCheck(paintedBox, "textured baseline painted no bounds");
    for (const [label, actual, expected] of [
      ["minX", paintedBox[0], EXPECTED_BASELINE_BOX.minX],
      ["minY", paintedBox[1], EXPECTED_BASELINE_BOX.minY],
      ["maxX", paintedBox[2], EXPECTED_BASELINE_BOX.maxX],
      ["maxY", paintedBox[3], EXPECTED_BASELINE_BOX.maxY],
    ]) {
      near(actual, expected, 3, `off-center textured artwork ${label}`);
    }

    const sampleBaseline0 = await call("sampleAt", [0]);
    assertCheck(Array.isArray(sampleBaseline0.meshes) && sampleBaseline0.meshes.length >= 1, "sampleAt must return sampled meshes");
    assertCheck(sampleBaseline0.meshes[0].positions.length >= 4, "mesh positions");
    assertCheck(sampleBaseline0.ikTargets.length === 1, `ik targets ${sampleBaseline0.ikTargets.length}`);
    const baseTarget = sampleBaseline0.ikTargets[0];
    assertCheck(baseTarget.nodeId === "ik_target", `target node ${baseTarget.nodeId}`);
    near(baseTarget.world[0], 1.5, 0.0001, "baseline target x");
    near(baseTarget.world[1], 0.5, 0.0001, "baseline target y");
    near(baseTarget.originalWorld[0], 1.5, 0.0001, "baseline original target x");
    const baseNodes = new Map(sampleBaseline0.nodes.map((node) => [node.id, node]));
    const baseArm = { x: baseNodes.get("arm").world.tx, y: baseNodes.get("arm").world.ty };
    const baseForearm = { x: baseNodes.get("forearm").world.tx, y: baseNodes.get("forearm").world.ty };

    const listed = await call("listIkTargets");
    assertCheck(listed.length === 1 && listed[0].nodeId === "ik_target", "listIkTargets");
    assertCheck(/Two Bone Arm IK/.test(listed[0].label), `label ${listed[0].label}`);

    // Overlay availability and actual paint:
    await call("setOverlayFlags", [{ bones: false, meshes: false, ik: false }]);
    let overlayInfo = await overlayStats();
    assertCheck(overlayInfo.present === true, "overlay canvas present");
    assertCheck(overlayInfo.painted === 0, `overlays off must clear overlay (${overlayInfo.painted})`);
    await call("setOverlayFlags", [{ bones: true }]);
    const bonesInfo = await overlayStats();
    assertCheck(bonesInfo.painted > 150, `bones overlay painted ${bonesInfo.painted}`);
    await call("setOverlayFlags", [{ bones: false, meshes: true, ik: false }]);
    const meshInfo = await overlayStats();
    assertCheck(meshInfo.painted > 60, `mesh overlay painted ${meshInfo.painted}`);
    await call("setOverlayFlags", [{ bones: true, meshes: true, ik: true }]);
    const allInfo = await overlayStats();
    assertCheck(allInfo.painted > bonesInfo.painted && allInfo.painted > meshInfo.painted, `combined overlay painted ${allInfo.painted}`);
    evidence.overlay = { off: overlayInfo, bones: bonesInfo, meshes: meshInfo, all: allInfo };

    // Target marker lands on the projected sampled target position.
    const markerPoint = await page.evaluate(([id, world]) => window.__ik.cssPoint(id, world), [modeId, baseTarget.world]);
    const alphaAtMarker = await page.evaluate(([x, y]) => window.__ik.overlayAlphaAt(x, y), [markerPoint.deviceX, markerPoint.deviceY]);
    assertCheck(alphaAtMarker > 0, `IK marker alpha at ${Math.round(markerPoint.deviceX)},${Math.round(markerPoint.deviceY)} was ${alphaAtMarker}`);
    const documentedMarker = {
      x: CLIP_CAMERA.originPx[0] + baseTarget.world[0] * CLIP_CAMERA.scale,
      y: CLIP_CAMERA.originPx[1] - baseTarget.world[1] * CLIP_CAMERA.scale,
    };
    near(markerPoint.deviceX, documentedMarker.x, 0.001, "marker documented device x");
    near(markerPoint.deviceY, documentedMarker.y, 0.001, "marker documented device y");
    const documentedAlpha = await page.evaluate(([x, y]) => window.__ik.overlayAlphaAt(x, y), [documentedMarker.x, documentedMarker.y]);
    assertCheck(documentedAlpha > 0, `IK marker missing at documented top-origin y ${documentedMarker.y}`);
    const flippedY = captureHeight - (baseTarget.world[1] * CLIP_CAMERA.scale + CLIP_CAMERA.originPx[1]);
    const flippedAlpha = await page.evaluate(([x, y]) => window.__ik.overlayAlphaAt(x, y), [documentedMarker.x, flippedY]);
    assertCheck(flippedAlpha === 0, `IK marker still present at mirrored renderer y ${flippedY}`);

    // Camera zoom/pan changes overlay alignment and hit testing.
    await call("setView", [{ zoom: 1.75, panX: 26, panY: -14 }]);
    await draw(0);
    const zoomedPoint = await page.evaluate(([id, world]) => window.__ik.cssPoint(id, world), [modeId, baseTarget.world]);
    const zoomedAlpha = await page.evaluate(([x, y]) => window.__ik.overlayAlphaAt(x, y), [zoomedPoint.deviceX, zoomedPoint.deviceY]);
    assertCheck(zoomedAlpha > 0, `zoomed IK marker alpha ${zoomedAlpha}`);
    await call("setOverlayFlags", [{ bones: false, meshes: false, ik: false }]);
    await draw(0);
    const shotZoom = await screenshot("direct-zoom");
    const zoomDiff = imageDiff(shot0, shotZoom);
    assertCheck(zoomDiff.differingPixels > 1000, `zoom must change pixels (${zoomDiff.differingPixels})`);
    await call("setOverlayFlags", [{ bones: false, meshes: false, ik: true }]);
    const oldMiss = await page.evaluate(([id, point]) => {
      var entry = window.__ik.modes.get(id);
      return entry.mode.pointerDown(point.localX, point.localY, 91);
    }, [modeId, markerPoint]);
    assertCheck(oldMiss === false, "old unzoomed target position must not hit after zoom");
    const zoomHit = await page.evaluate(([id, world]) => {
      var entry = window.__ik.modes.get(id);
      var point = window.__ik.cssPoint(id, world);
      var rect = window.__ik.canvas.getBoundingClientRect();
      var hit = entry.mode.pointerDown(point.deviceX * (rect.width / entry.mode.width), point.deviceY * (rect.height / entry.mode.height), 92);
      entry.mode.pointerUp(point.deviceX * (rect.width / entry.mode.width), point.deviceY * (rect.height / entry.mode.height), 92);
      return hit;
    }, [modeId, baseTarget.world]);
    assertCheck(zoomHit === true, "zoomed IK target must hit with camera transform");
    await call("resetView");
    await call("resetInteractiveTargets");
    await call("setOverlayFlags", [{ bones: false, meshes: false, ik: false }]);
    await draw(0);

    // Mouse-style API drag.
    const baseline500 = await draw(500);
    const shot500 = await screenshot("direct-baseline-500");
    const sampleBaseline500 = await call("sampleAt", [500]);
    await draw(0);
    await call("setOverlayFlags", [{ bones: false, meshes: false, ik: true }]);
    const mouseDrag = await page.evaluate(([id, world]) => {
      var entry = window.__ik.modes.get(id);
      var mode = entry.mode;
      var point = window.__ik.cssPoint(id, world);
      var down = mode.pointerDown(point.localX, point.localY, 7);
      var move = mode.pointerMove(point.localX + 40, point.localY - 30, 7);
      var up = mode.pointerUp(point.localX + 40, point.localY - 30, 7);
      var after = mode.listIkTargets();
      var sample = mode.sampleAt(0);
      return { down: down, move: move, up: up, after: after[0], sample: sample };
    }, [modeId, baseTarget.world]);
    assertCheck(mouseDrag.down === true && mouseDrag.move === true && mouseDrag.up === true, `mouse drag results ${JSON.stringify(mouseDrag)}`);
    near(mouseDrag.after.world[0], 1.5 + 40 / (CLIP_CAMERA.scale * 1), 0.02, "mouse dragged target x");
    near(mouseDrag.after.world[1], 0.5 + 30 / (CLIP_CAMERA.scale * 1), 0.02, "mouse dragged target y");
    near(mouseDrag.after.originalWorld[0], 1.5, 0.0001, "mouse original target x stays");
    near(mouseDrag.after.originalWorld[1], 0.5, 0.0001, "mouse original target y stays");
    const draggedNodes = new Map(mouseDrag.sample.nodes.map((node) => [node.id, node]));
    const draggedArm = { x: draggedNodes.get("arm").world.tx, y: draggedNodes.get("arm").world.ty };
    const draggedForearm = { x: draggedNodes.get("forearm").world.tx, y: draggedNodes.get("forearm").world.ty };
    assertCheck(
      Math.hypot(draggedForearm.x - baseForearm.x, draggedForearm.y - baseForearm.y) > 0.05 ||
        Math.hypot(draggedArm.x - baseArm.x, draggedArm.y - baseArm.y) > 0.05,
      "dragging IK target must move the solved IK chain",
    );
    await call("setOverlayFlags", [{ bones: false, meshes: false, ik: false }]);
    const shotDrag = await screenshot("direct-mouse-drag");
    const dragDiff = imageDiff(shot0, shotDrag);
    assertCheck(dragDiff.differingPixels > 500, `IK drag must change rendered pixels (${dragDiff.differingPixels})`);
    evidence.checks.mouseDrag = {
      down: mouseDrag.down,
      moved: mouseDrag.after.world,
      original: mouseDrag.after.originalWorld,
      differingPixels: dragDiff.differingPixels,
      armDelta: Math.hypot(draggedArm.x - baseArm.x, draggedArm.y - baseArm.y),
      forearmDelta: Math.hypot(draggedForearm.x - baseForearm.x, draggedForearm.y - baseForearm.y),
    };

    // Override persists at another time without touching the original adapter.
    await draw(500);
    const override500 = await call("listIkTargets");
    near(override500[0].world[0], mouseDrag.after.world[0], 0.02, "override target x at 500ms");
    near(override500[0].world[1], mouseDrag.after.world[1], 0.02, "override target y at 500ms");
    await call("resetInteractiveTargets");
    const shotReset500 = await screenshot("direct-reset-500");
    const reset500Diff = imageDiff(shot500, shotReset500);
    assertCheck(reset500Diff.differingPixels === 0, `reset at 500ms must restore original frame (${reset500Diff.differingPixels})`);
    const resetSample500 = await call("sampleAt", [500]);
    assertCheck(resetSample500.ikTargets[0].world[0] === sampleBaseline500.ikTargets[0].world[0], "reset target x at 500ms");
    assertCheck(resetSample500.ikTargets[0].world[1] === sampleBaseline500.ikTargets[0].world[1], "reset target y at 500ms");
    await draw(0);
    const shotReset0 = await screenshot("direct-reset-0");
    const reset0Diff = imageDiff(shot0, shotReset0);
    assertCheck(reset0Diff.differingPixels === 0, `reset at 0ms must restore original frame (${reset0Diff.differingPixels})`);
    const sampleReset0 = await call("sampleAt", [0]);
    assertCheck(JSON.stringify(sampleReset0.nodes) === JSON.stringify(sampleBaseline0.nodes), "reset must restore original sampled clip exactly");
    evidence.checks.reset = {
      reset500DifferingPixels: reset500Diff.differingPixels,
      reset0DifferingPixels: reset0Diff.differingPixels,
      target0: sampleReset0.ikTargets[0],
    };

    // Touch-style drag via pointerId.
    await call("setOverlayFlags", [{ bones: false, meshes: false, ik: true }]);
    const touchDrag = await page.evaluate(([id, world]) => {
      var entry = window.__ik.modes.get(id);
      var mode = entry.mode;
      var point = window.__ik.cssPoint(id, world);
      var down = mode.pointerDown(point.localX, point.localY, 41);
      var move = mode.pointerMove(point.localX - 32, point.localY + 22, 41);
      var up = mode.pointerUp(point.localX - 32, point.localY + 22, 41);
      var after = mode.listIkTargets();
      return { down: down, move: move, up: up, after: after[0] };
    }, [modeId, baseTarget.world]);
    assertCheck(touchDrag.down === true && touchDrag.move === true && touchDrag.up === true, `touch drag results ${JSON.stringify(touchDrag)}`);
    near(touchDrag.after.world[0], 1.5 - 32 / CLIP_CAMERA.scale, 0.02, "touch dragged target x");
    near(touchDrag.after.world[1], 0.5 - 22 / CLIP_CAMERA.scale, 0.02, "touch dragged target y");
    await call("resetInteractiveTargets");
    await draw(0);
    evidence.checks.touchDrag = { down: touchDrag.down, moved: touchDrag.after.world };

    // Programmatic target setter and invalid ids.
    const programmatic = await call("setInteractiveTarget", ["ik_target", { x: 1.2, y: 0.9 }]);
    assertCheck(programmatic === true, "setInteractiveTarget exposed target");
    const afterSet = await call("sampleAt", [0]);
    near(afterSet.ikTargets[0].world[0], 1.2, 0.001, "programmatic target x");
    near(afterSet.ikTargets[0].world[1], 0.9, 0.001, "programmatic target y");
    const unknownSet = await call("setInteractiveTarget", ["unknown_node", { x: 1, y: 1 }]);
    assertCheck(unknownSet === false, "unknown target must be rejected");
    await call("resetInteractiveTargets");
    await draw(0);

    const disposed = await page.evaluate(([id]) => window.__ik.dispose(id), [modeId]);
    assertCheck(disposed.ok === true && disposed.disposed === true && disposed.overlayCanvases === 0, `dispose ${JSON.stringify(disposed)}`);
    const afterDispose = await page.evaluate(([id]) => window.__ik.call(id, "sampleAt", [0]), [modeId]);
    assertCheck(afterDispose.ok === false && afterDispose.error.code === "disposed", "sampleAt after dispose must reject disposed");
    const network = await page.evaluate(() => window.__networkCalls.slice());
    assertCheck(network.length === 0, `direct harness network calls ${network}`);
    assertCheck(requests.every((url) => /^(file:|data:|blob:)/.test(url)), `unexpected direct request ${requests.find((url) => !/^(file:|data:|blob:)/.test(url))}`);
    assertCheck(pageErrors.length === 0, `direct page errors ${pageErrors.join("\n")}`);
    evidence.checks.directNetwork = { requests: requests.length, network, pageErrors: pageErrors.length };
    await context.close();
  }

  // -------------------------------------------------------------------------
  // B. Full assembled player UI: toggles, mouse/touch drag, playback, switches.
  {
    const context = await browser.newContext({
      offline: true,
      hasTouch: true,
      viewport: { width: 1100, height: 860 },
      deviceScaleFactor: 1,
    });
    await context.setOffline(true);
    const page = await context.newPage();
    const requests = [];
    const pageErrors = [];
    const consoleErrors = [];
    page.on("request", (request) => requests.push(request.url()));
    page.on("pageerror", (error) => pageErrors.push(String(error?.stack || error)));
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "gpu", { configurable: true, get: () => undefined });
    });
    await page.goto(pathToFileURL(ASSEMBLED_PATH).href, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => {
      const root = document.getElementById("review-root");
      return document.documentElement.dataset.reviewReady === "true" && root && root.dataset.reviewState === "ready";
    }, null, { timeout: 60_000 });

    async function stateOf() {
      return page.evaluate(() => {
        const s = window.ReviewPlayer.getState();
        return { projectId: s.projectId, clipId: s.clipId, playing: s.playing, loading: s.loading, error: s.error, timeMs: s.timeMs, view: s.view };
      });
    }
    async function pauseAtZero() {
      const snap = await stateOf();
      if (snap.playing) await page.locator('[data-action="play"]').click();
      await page.locator("[data-review-scrub]").evaluate((element) => {
        element.value = "0";
        element.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.waitForTimeout(30);
    }
    async function uiShot(name) {
      const buffer = await page.locator("[data-review-canvas]").screenshot({ type: "png" });
      await writeFile(join(OUT_DIR, `${name}.png`), buffer);
      const image = decodePng(buffer);
      evidence.screenshots[name] = imageStats(image);
      return image;
    }
    async function overlayPainted() {
      return page.evaluate(() => {
        const overlay = document.querySelector("[data-review-overlay-canvas]");
        if (!overlay) return 0;
        const data = overlay.getContext("2d").getImageData(0, 0, overlay.width, overlay.height).data;
        let painted = 0;
        for (let at = 3; at < data.length; at += 4) if (data[at] > 0) painted += 1;
        return painted;
      });
    }
    async function targetCss() {
      return page.evaluate(() => {
        const canvas = document.querySelector("[data-review-canvas]");
        const snap = window.ReviewPlayer.getState();
        const rect = canvas.getBoundingClientRect();
        const width = canvas.width;
        const height = canvas.height;
        const viewZoom = snap.view.zoom || 1;
        const panX = snap.view.panX || 0;
        const panY = snap.view.panY || 0;
        const captureWidth = 480;
        const captureHeight = 360;
        const scaleToCanvas = Math.min(width / captureWidth, height / captureHeight);
        const baseScale = 96 * scaleToCanvas;
        const baseOriginX = width / 2 + (150 - captureWidth / 2) * scaleToCanvas;
        const baseOriginY = height - (height / 2 + (290 - captureHeight / 2) * scaleToCanvas);
        const cssRatio = canvas.clientWidth > 0 ? width / canvas.clientWidth : 1;
        const scale = baseScale * viewZoom;
        const offsetX = (width / 2) * (1 - viewZoom) + viewZoom * baseOriginX + panX * cssRatio;
        const offsetY = (height / 2) * (1 - viewZoom) + viewZoom * baseOriginY - panY * cssRatio;
        const world = { x: 1.5, y: 0.5 };
        const deviceX = world.x * scale + offsetX;
        const deviceY = height - (world.y * scale + offsetY);
        return {
          x: rect.left + deviceX * (rect.width / width),
          y: rect.top + deviceY * (rect.height / height),
          localX: deviceX * (rect.width / width),
          localY: deviceY * (rect.height / height),
        };
      });
    }

    await pauseAtZero();
    const uiBaseline = await uiShot("ui-baseline-0");
    assertCheck(evidence.screenshots["ui-baseline-0"].painted > 4000, `UI baseline painted ${evidence.screenshots["ui-baseline-0"].painted}`);
    assertCheck(await page.locator("[data-review-live-tools]").isVisible(), "live tools visible for IK rig");
    assertCheck(await page.locator('[data-review-overlay="bones"]').isVisible(), "bones toggle visible");
    assertCheck(await page.locator('[data-review-overlay="meshes"]').isVisible(), "mesh toggle visible for mesh rig");
    assertCheck(await page.locator('[data-review-overlay="ik"]').isVisible(), "IK toggle visible");
    assertCheck(await page.locator('[data-action="reset-ik"]').isVisible(), "reset IK visible");

    await page.locator('[data-review-overlay="bones"]').check();
    await page.locator('[data-review-overlay="meshes"]').check();
    const uiOverlayPainted = await overlayPainted();
    assertCheck(uiOverlayPainted > 120, `UI overlays painted ${uiOverlayPainted}`);
    evidence.overlay.ui = { painted: uiOverlayPainted };
    await page.locator('[data-review-overlay="bones"]').uncheck();
    await page.locator('[data-review-overlay="meshes"]').uncheck();
    await page.waitForTimeout(50);

    // Mouse drag in UI (default camera, paused at zero).
    const target = await targetCss();
    await page.mouse.move(target.x, target.y);
    await page.mouse.down();
    await page.mouse.move(target.x + 30, target.y - 18, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(50);
    const uiDragShot = await uiShot("ui-mouse-drag");
    const uiDragDiff = imageDiff(uiBaseline, uiDragShot);
    assertCheck(uiDragDiff.differingPixels > 400, `UI mouse IK drag changed pixels ${uiDragDiff.differingPixels}`);
    await page.locator('[data-action="reset-ik"]').click();
    await page.waitForTimeout(50);
    const uiResetShot = await uiShot("ui-reset");
    const uiResetDiff = imageDiff(uiBaseline, uiResetShot);
    assertCheck(uiResetDiff.differingPixels === 0, `UI reset restored pixels (${uiResetDiff.differingPixels})`);

    // Touch pointer events through the real UI pointer pipeline.
    const viewport = page.locator("[data-review-stage]");
    await page.evaluate(([point]) => {
      const targetNode = document.querySelector("[data-review-stage]");
      const rect = document.querySelector("[data-review-canvas]").getBoundingClientRect();
      const clientX = point.x;
      const clientY = point.y;
      function dispatch(type, x, y) {
        targetNode.dispatchEvent(new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 51,
          pointerType: "touch",
          isPrimary: true,
          button: 0,
          buttons: type === "pointerup" ? 0 : 1,
          clientX: x,
          clientY: y,
        }));
      }
      dispatch("pointerdown", clientX, clientY);
      dispatch("pointermove", clientX - 26, clientY + 17);
      dispatch("pointerup", clientX - 26, clientY + 17);
    }, [target]);
    await page.waitForTimeout(50);
    const uiTouchShot = await uiShot("ui-touch-drag");
    const uiTouchDiff = imageDiff(uiBaseline, uiTouchShot);
    assertCheck(uiTouchDiff.differingPixels > 300, `UI touch IK drag changed pixels ${uiTouchDiff.differingPixels}`);
    await page.locator('[data-action="reset-ik"]').click();
    await page.waitForTimeout(50);
    const uiTouchReset = await uiShot("ui-touch-reset");
    assertCheck(imageDiff(uiBaseline, uiTouchReset).differingPixels === 0, "UI touch reset restored pixels");
    evidence.ui = { mouseDragDiff: uiDragDiff.differingPixels, touchDragDiff: uiTouchDiff.differingPixels };

    // Playback continues after IK edits and reset.
    await page.locator('[data-action="play"]').click();
    await page.waitForTimeout(180);
    const playing = await stateOf();
    assertCheck(playing.playing === true && playing.timeMs > 30, `playback should advance (${JSON.stringify(playing)})`);
    await page.locator('[data-action="play"]').click();

    // Switching clips disposes the edited view; coming back restores the clip.
    await pauseAtZero();
    const t2 = await targetCss();
    await page.mouse.move(t2.x, t2.y);
    await page.mouse.down();
    await page.mouse.move(t2.x + 22, t2.y - 12, { steps: 3 });
    await page.mouse.up();
    await page.locator('[data-clip-id="hold"]').click();
    await page.waitForFunction(() => window.ReviewPlayer.getState().clipId === "hold" && !window.ReviewPlayer.getState().loading);
    await page.locator('[data-clip-id="aim_cycle"]').click();
    await page.waitForFunction(() => window.ReviewPlayer.getState().clipId === "aim_cycle" && !window.ReviewPlayer.getState().loading);
    await pauseAtZero();
    const switchedShot = await uiShot("ui-switch-back");
    assertCheck(imageDiff(uiBaseline, switchedShot).differingPixels === 0, "returning to the clip must restore the original pose");
    evidence.ui.switchDiff = imageDiff(uiBaseline, switchedShot).differingPixels;

    // Project without IK or mesh hides unavailable controls but keeps bones.
    await page.locator('[data-project-id="p1"]').click();
    await page.waitForFunction(() => window.ReviewPlayer.getState().projectId === "p1" && !window.ReviewPlayer.getState().loading);
    await page.waitForFunction(() => {
      const root = document.getElementById("review-root");
      return root && root.dataset.reviewState === "ready";
    });
    assertCheck(await page.locator('[data-review-overlay="bones"]').isVisible(), "p1 bones toggle visible");
    assertCheck(await page.locator('[data-review-overlay="meshes"]').isVisible() === false, "p1 mesh toggle hidden");
    assertCheck(await page.locator('[data-review-overlay="ik"]').isVisible() === false, "p1 IK toggle hidden");
    assertCheck(await page.locator('[data-action="reset-ik"]').isVisible() === false, "p1 reset IK hidden");
    assertCheck(await page.locator("[data-review-live-tools]").isVisible(), "p1 keeps bones-only live tools visible");
    evidence.ui.p1Controls = await page.evaluate(() => ({
      bones: !document.querySelector('[data-review-overlay-label="bones"]').hidden,
      meshes: !document.querySelector('[data-review-overlay-label="meshes"]').hidden,
      ik: !document.querySelector('[data-review-overlay-label="ik"]').hidden,
      resetIk: !document.querySelector('[data-action="reset-ik"]').hidden,
      toolsHidden: document.querySelector("[data-review-live-tools]").hidden,
    }));
    await page.locator('[data-project-id="p0"]').click();
    await page.waitForFunction(() => window.ReviewPlayer.getState().projectId === "p0" && !window.ReviewPlayer.getState().loading);
    await page.waitForTimeout(50);
    assertCheck(await page.locator('[data-review-overlay="meshes"]').isVisible(), "p0 mesh toggle restored");

    assertCheck(requests.every((url) => /^(file:|data:|blob:)/.test(url)), `unexpected UI request ${requests.find((url) => !/^(file:|data:|blob:)/.test(url))}`);
    assertCheck(pageErrors.length === 0, `UI page errors ${pageErrors.join("\n")}`);
    assertCheck(consoleErrors.length === 0, `UI console errors ${consoleErrors.join("\n")}`);
    evidence.checks.uiNetwork = { requests: requests.length, pageErrors: pageErrors.length, consoleErrors: consoleErrors.length };
    await context.close();
  }

  evidence.ok = true;
  await writeFile(join(OUT_DIR, "ik-player-receipt.json"), JSON.stringify(evidence, null, 2));
  console.log(`ok: ${OUT_DIR}/ik-player-receipt.json`);
} catch (error) {
  evidence.ok = false;
  evidence.error = String(error?.stack || error);
  await writeFile(join(OUT_DIR, "ik-player-receipt.json"), JSON.stringify(evidence, null, 2));
  console.error(String(error?.stack || error));
  process.exitCode = 1;
} finally {
  await browser.close();
}
