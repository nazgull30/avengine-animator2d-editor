#!/usr/bin/env node
// Offline browser regression: the live Review Player reports a useful error and
// never presents a fake frame when the browser offers no WebGL2 context.
//
//   NODE_PATH=<playwright-modules> node animator/review/tests/webgl2-unavailable.mjs [outDir]
//
// Uses the real production player shell/scripts, the committed JSON adapter and
// the production-discovered WebGL2 package (optional
// AVENGINE_ANIMATOR_REVIEW_WEBGL2_PACKAGE or legacy
// AVENGINE_ANIMATOR_REVIEW_RENDER_PKG override). Chromium runs offline with
// WebGL2 blocked by an init script; English and Russian decks are checked for
// the localized error, disabled playback, zero painted canvas pixels and no
// network requests.

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { assembleReviewHtml } from "../builder/assemble-html.mjs";
import { scriptSafeJson } from "../core/safe-json.mjs";
import { loadTestReviewAssets, rendererPackageFromAssets } from "./webgl2-package.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");
const OUT_DIR = resolve(process.argv[2] || join(ROOT, "runs/webgl2-unavailable"));

const EXPECTED = {
  en: {
    lang: "en",
    title: "No WebGL2",
    errorBase: "Playback is unavailable for this clip.",
    live: "Live",
  },
  ru: {
    lang: "ru",
    title: "No WebGL2",
    errorBase: "Воспроизведение этого клипа недоступно.",
    live: "В реальном времени",
  },
};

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

function assertCheck(condition, message) {
  if (!condition) throw new Error(message);
}

async function readText(relative) {
  return readFile(join(ROOT, relative), "utf8");
}

async function readBytes(relative) {
  return readFile(join(ROOT, relative));
}

function payloadTag(id, bytes) {
  const encoded = Buffer.from(bytes).toString("base64");
  return `<script type="application/octet-stream" data-payload="${id}" data-bytes="${bytes.byteLength}">${encoded}</script>`;
}

function payloadMeta(id, kind, mime, bytes) {
  return {
    id,
    kind,
    mime,
    byteLength: bytes.byteLength,
    sha256: sha256(bytes),
    encoding: "base64",
  };
}

function makeDeck(language, bytes) {
  const { documentPayload, texturePayload, adapterWasm, rendererWasm, glueBytes } = bytes;
  return {
    format: "avengine.animator.review",
    version: 1,
    wire: 1,
    mode: "interactive",
    title: EXPECTED[language].title,
    language,
    background: "#101820",
    capture: {
      width: 640,
      height: 480,
      fps: 50,
      stepMs: 20,
      camera: { scope: "clip", fit: "artwork", paddingPx: 16, explicit: null },
    },
    player: { defaultProject: "p0", defaultClip: "breeze", loopDefault: true, speeds: [0.25, 0.5, 1, 2] },
    projects: [
      {
        id: "p0",
        name: "Fabric",
        source: {
          kind: "editor-current",
          path: null,
          revision: 1,
          documentFormat: "ron",
          documentVersion: 2,
          documentSha256: sha256(documentPayload),
        },
        clips: [
          {
            id: "breeze",
            label: "Breeze",
            durationMs: 2000,
            holdMs: 0,
            looping: true,
            still: false,
            camera: { scale: 1.2, originPx: [320, 240] },
          },
        ],
        document: { payload: "p0-doc", format: "ron", encoding: "utf-8" },
        textures: [
          {
            asset: "fabric",
            mime: "image/png",
            payload: "p0-tex0",
            width: 0,
            height: 0,
            sha256: sha256(texturePayload),
          },
        ],
      },
    ],
    runtime: {
      profile: "webgpu-then-webgl2",
      jsonAdapter: "committed-pkg",
      packages: [
        { id: "adapter", payload: "rt-adapter-wasm" },
        { id: "render-webgl2", payload: "rt-render-webgl2-wasm" },
      ],
      glue: "rt-glue-js",
    },
    payloads: [
      payloadMeta("p0-doc", "document", "text/plain", documentPayload),
      payloadMeta("p0-tex0", "texture", "image/png", texturePayload),
      payloadMeta("rt-adapter-wasm", "wasm", "application/wasm", adapterWasm),
      payloadMeta("rt-render-webgl2-wasm", "wasm", "application/wasm", rendererWasm),
      payloadMeta("rt-glue-js", "glue", "text/javascript", glueBytes),
    ],
    warnings: [],
    annotations: [],
    comparison: null,
  };
}

function buildHtml(assets, deck, payloadBytes) {
  return assembleReviewHtml({
    deck,
    payloads: deck.payloads.map((meta) => ({
      id: meta.id,
      kind: meta.kind,
      mime: meta.mime,
      bytes: payloadBytes.get(meta.id),
    })),
    assets: {
      shell: assets.shell,
      style: assets.style,
      runtimeGlue: assets.runtimeGlue,
      scripts: assets.scripts,
    },
  });
}

let assets;
try {
  assets = await loadTestReviewAssets({ env: process.env });
} catch (error) {
  console.error(`failed: ${error?.message || error}`);
  process.exit(1);
}

const rendererPkg = rendererPackageFromAssets(assets);
const adapterPkg = assets.runtime.packages.find((pkg) => pkg.id === "adapter");
if (!adapterPkg) {
  console.error("failed: loaded Review Player assets contain no JSON adapter package");
  process.exit(1);
}

const documentPayload = new TextEncoder().encode(await readText("examples/fabric/animator.ron"));
const texturePayload = new Uint8Array(await readBytes("examples/fabric/parts/fabric.png"));
const adapterWasm = adapterPkg.bytes;
const rendererWasm = rendererPkg.bytes;
const glueBytes = assets.runtime.glue.bytes;

const payloadBytes = new Map([
  ["p0-doc", documentPayload],
  ["p0-tex0", texturePayload],
  ["rt-adapter-wasm", adapterWasm],
  ["rt-render-webgl2-wasm", rendererWasm],
  ["rt-glue-js", glueBytes],
]);

const fixtures = {};
for (const language of Object.keys(EXPECTED)) {
  const deck = makeDeck(language, { documentPayload, texturePayload, adapterWasm, rendererWasm, glueBytes });
  const assembled = buildHtml(assets, deck, payloadBytes);
  const filePath = join(OUT_DIR, `webgl2-unavailable-${language}.html`);
  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(filePath, assembled.html);
  fixtures[language] = {
    deck,
    path: filePath,
    url: pathToFileURL(filePath).href,
    bytes: assembled.byteLength,
    sha256: assembled.sha256,
  };
}

async function blockWebgl2(context) {
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "gpu", { configurable: true, get: () => undefined });
    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type) {
      if (/^(webgl2?|experimental-webgl)$/i.test(String(type))) return null;
      return originalGetContext.apply(this, arguments);
    };
    if (typeof OffscreenCanvas === "function") {
      const originalOffscreen = OffscreenCanvas.prototype.getContext;
      OffscreenCanvas.prototype.getContext = function (type) {
        if (/^(webgl2?|experimental-webgl)$/i.test(String(type))) return null;
        return originalOffscreen.apply(this, arguments);
      };
    }
    window.__networkCalls = [];
    window.fetch = function () {
      window.__networkCalls.push("fetch");
      return Promise.reject(new Error("offline test: fetch disabled"));
    };
    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function () {
      window.__networkCalls.push("xhr");
      return originalOpen.apply(this, arguments);
    };
    if (window.WebSocket) {
      const OriginalWebSocket = window.WebSocket;
      window.WebSocket = function () {
        window.__networkCalls.push("websocket");
        return new OriginalWebSocket(...arguments);
      };
      window.WebSocket.prototype = OriginalWebSocket.prototype;
    }
    if (window.EventSource) {
      const OriginalEventSource = window.EventSource;
      window.EventSource = function () {
        window.__networkCalls.push("eventsource");
        return new OriginalEventSource(...arguments);
      };
      window.EventSource.prototype = OriginalEventSource.prototype;
    }
  });
}

const launchOptions = {
  headless: true,
  args: [
    "--disable-features=WebGPU",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--no-first-run",
    "--disable-webgl",
    "--disable-webgl2",
  ],
};
if (process.env.CHROMIUM_PATH) launchOptions.executablePath = process.env.CHROMIUM_PATH;

const browser = await chromium.launch(launchOptions);
const checks = {};
const failures = [];

async function checkLanguage(language) {
  const expected = EXPECTED[language];
  const fixture = fixtures[language];
  const context = await browser.newContext({
    offline: true,
    viewport: { width: 900, height: 760 },
    deviceScaleFactor: 1,
  });
  await context.setOffline(true);
  await blockWebgl2(context);
  const page = await context.newPage();
  const requests = [];
  const pageErrors = [];
  const consoleErrors = [];
  page.on("request", (request) => requests.push({ url: request.url(), type: request.resourceType() }));
  page.on("pageerror", (error) => pageErrors.push(String(error?.stack || error)));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });

  try {
    await page.goto(fixture.url, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => {
        const root = document.getElementById("review-root");
        if (document.documentElement.dataset.reviewReady !== "true" || !root) return false;
        if (root.dataset.reviewState === "error") return true;
        const state = window.ReviewPlayer && window.ReviewPlayer.getState && window.ReviewPlayer.getState();
        return Boolean(state && !state.loading && state.error);
      },
      null,
      { timeout: 60_000 },
    );

    const ui = await page.evaluate(() => {
      const snapshot = window.ReviewPlayer.getState();
      const root = document.getElementById("review-root");
      const canvas = document.querySelector("[data-review-canvas]");
      const overlay = document.querySelector("[data-review-error]");
      const status = document.querySelector("[data-review-status]");
      const play = document.querySelector('[data-action="play"]');
      const restart = document.querySelector('[data-action="restart"]');
      const scrub = document.querySelector("[data-review-scrub]");
      const live = document.querySelector("[data-review-backend]");
      let painted = -1;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        painted = 0;
        for (let at = 0; at < data.length; at += 4) {
          if (data[at] || data[at + 1] || data[at + 2] || data[at + 3]) painted += 1;
        }
      }
      return {
        error: snapshot.error
          ? {
              code: snapshot.error.code ?? null,
              message:
                typeof snapshot.error.message === "string" ? snapshot.error.message : null,
            }
          : null,
        backend: snapshot.backend ?? null,
        loading: snapshot.loading,
        playing: snapshot.playing,
        timeMs: snapshot.timeMs,
        projectId: snapshot.projectId,
        clipId: snapshot.clipId,
        lang: document.documentElement.lang,
        title: document.title,
        rootState: root.dataset.reviewState,
        errorVisible: Boolean(overlay && !overlay.hidden),
        errorText: overlay ? overlay.textContent || "" : "",
        statusText: status ? status.textContent || "" : "",
        playDisabled: Boolean(play && play.disabled),
        restartDisabled: Boolean(restart && restart.disabled),
        scrubDisabled: Boolean(scrub && scrub.disabled),
        liveText: live ? live.textContent || "" : "",
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        painted,
        overlayCanvasCount: document.querySelectorAll("[data-review-overlay-canvas]").length,
        hasView: Boolean(snapshot.view && typeof snapshot.view.draw === "function"),
      };
    });

    assertCheck(ui.error && ui.error.code === "unsupported", `UI error code: ${JSON.stringify(ui.error)}`);
    assertCheck(ui.backend === null, `UI backend should be empty without WebGL2, got ${ui.backend}`);
    assertCheck(ui.loading === false, "UI must settle after the WebGL2 failure");
    assertCheck(ui.playing === false && ui.timeMs === 0, `UI must not play without WebGL2 (${ui.playing}/${ui.timeMs})`);
    assertCheck(ui.lang === expected.lang, `document lang ${ui.lang} != ${expected.lang}`);
    assertCheck(ui.title === expected.title, `document title ${ui.title} != ${expected.title}`);
    assertCheck(ui.projectId === "p0" && ui.clipId === "breeze", `selection ${ui.projectId}/${ui.clipId}`);
    assertCheck(ui.rootState === "error", `root state ${ui.rootState} != error`);
    assertCheck(ui.errorVisible, "localized error overlay is not visible");
    assertCheck(
      ui.errorText === `${expected.errorBase} (unsupported)`,
      `unexpected localized error text: ${JSON.stringify(ui.errorText)}`,
    );
    assertCheck(
      ui.statusText.includes(expected.errorBase) && ui.statusText.includes("(unsupported)"),
      `unexpected status text: ${JSON.stringify(ui.statusText)}`,
    );
    assertCheck(ui.playDisabled && ui.restartDisabled && ui.scrubDisabled, "transport controls must be disabled");
    assertCheck(ui.liveText === expected.live, `live badge ${JSON.stringify(ui.liveText)} != ${JSON.stringify(expected.live)}`);
    assertCheck(!/WebGL2/i.test(ui.liveText), "live badge must not claim a WebGL2 backend");
    assertCheck(ui.canvasWidth === 640 && ui.canvasHeight === 480, `canvas backing ${ui.canvasWidth}x${ui.canvasHeight}`);
    assertCheck(ui.painted === 0, `canvas shows ${ui.painted} painted pixels (fake frame)`);
    assertCheck(ui.overlayCanvasCount === 0, `unexpected overlay canvases: ${ui.overlayCanvasCount}`);
    assertCheck(ui.hasView === false, "UI must not attach a live view without WebGL2");

    const direct = await page.evaluate(async () => {
      const deck = JSON.parse(document.getElementById("review-deck").textContent);
      const payload = window.ReviewPlayer.createReviewPayloadReader(document);
      const canvas = document.createElement("canvas");
      canvas.width = 160;
      canvas.height = 120;
      canvas.style.width = "160px";
      canvas.style.height = "120px";
      canvas.style.display = "block";
      document.body.appendChild(canvas);
      let mode = null;
      let error = null;
      try {
        mode = await window.ReviewPlayer.openMode({
          deck,
          canvas,
          project: deck.projects[0],
          clip: deck.projects[0].clips[0],
          payload,
        });
      } catch (caught) {
        error = {
          name: caught && caught.name ? caught.name : null,
          code: caught && caught.code ? caught.code : null,
          message: caught && caught.message ? caught.message : String(caught),
        };
      }
      let painted = -1;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        painted = 0;
        for (let at = 0; at < data.length; at += 4) {
          if (data[at] || data[at + 1] || data[at + 2] || data[at + 3]) painted += 1;
        }
      }
      if (mode && typeof mode.dispose === "function") mode.dispose();
      return {
        returned: Boolean(mode),
        error,
        width: canvas.width,
        height: canvas.height,
        painted,
        overlayCanvases: document.querySelectorAll("[data-review-overlay-canvas]").length,
      };
    });

    assertCheck(direct.returned === false, "openMode must reject when WebGL2 is unavailable");
    assertCheck(direct.error && direct.error.code === "unsupported", `direct error code: ${JSON.stringify(direct.error)}`);
    assertCheck(/WebGL2/i.test(direct.error.message), `direct error message is not useful: ${direct.error.message}`);
    assertCheck(direct.width === 160 && direct.height === 120, `direct canvas backing ${direct.width}x${direct.height}`);
    assertCheck(direct.painted === 0, `direct canvas shows ${direct.painted} painted pixels (fake frame)`);
    assertCheck(direct.overlayCanvases === 0, `direct open created ${direct.overlayCanvases} overlay canvases`);

    const networkCalls = await page.evaluate(() => window.__networkCalls.slice());
    const externalRequests = requests.filter((request) => !request.url.startsWith("file://"));
    const companionRequests = requests.filter(
      (request) => request.url.startsWith("file://") && request.url !== fixture.url,
    );
    assertCheck(networkCalls.length === 0, `instrumented network calls ${JSON.stringify(networkCalls)}`);
    assertCheck(externalRequests.length === 0, `external requests ${JSON.stringify(externalRequests)}`);
    assertCheck(companionRequests.length === 0, `companion file requests ${JSON.stringify(companionRequests)}`);
    assertCheck(pageErrors.length === 0, `page errors ${JSON.stringify(pageErrors)}`);
    assertCheck(consoleErrors.length === 0, `console errors ${JSON.stringify(consoleErrors)}`);

    checks[language] = {
      ui,
      direct,
      network: { calls: networkCalls, requests: requests.length },
      pageErrors,
      consoleErrors,
    };
  } finally {
    await context.close();
  }
}

try {
  for (const language of Object.keys(EXPECTED)) {
    await checkLanguage(language);
  }
} catch (error) {
  failures.push(String(error?.message || error));
} finally {
  await browser.close();
}

const receipt = {
  status: failures.length === 0 ? "ok" : "failed",
  command: "NODE_PATH=<playwright-modules> node animator/review/tests/webgl2-unavailable.mjs",
  browser: { name: "chromium", version: "offline file:// WebGL2 unavailable", headless: true },
  fixtures: Object.fromEntries(
    Object.entries(fixtures).map(([language, fixture]) => [
      language,
      { path: fixture.path, bytes: fixture.bytes, sha256: fixture.sha256 },
    ]),
  ),
  players: {
    wasmMode: { bytes: assets.scripts.wasmMode.length, sha256: sha256(assets.scripts.wasmMode) },
    adapterWasm: { bytes: adapterWasm.byteLength, sha256: sha256(adapterWasm) },
    rendererWasm: { bytes: rendererWasm.byteLength, sha256: sha256(rendererWasm) },
  },
  checks,
  failures,
};
await writeFile(join(OUT_DIR, "webgl2-unavailable-receipt.json"), JSON.stringify(receipt, null, 2));

console.log(`WebGL2 unavailable review player check: ${receipt.status}`);
console.log(`output: ${OUT_DIR}`);
for (const [language, result] of Object.entries(checks)) {
  console.log(
    `${language}: error=${result.ui.error?.code} canvasPainted=${result.ui.painted} directPainted=${result.direct.painted} text=${JSON.stringify(result.ui.errorText)}`,
  );
}
for (const failure of failures) console.log(`failed: ${failure}`);
process.exitCode = failures.length === 0 ? 0 : 1;
