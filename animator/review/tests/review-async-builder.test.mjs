import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { normalizeReviewRequest, resolveReviewProjects, estimateReview } from "../builder/collect.mjs";
import { buildReviewDeck, buildReviewDeckAsync } from "../builder/manifest.mjs";
import { assembleReviewHtml, assembleReviewHtmlAsync } from "../builder/assemble-html.mjs";
import { bytesToBase64, bytesToBase64Async } from "../core/base64.mjs";
import { sha256Hex, sha256HexAsync } from "../core/sha256.mjs";

function makeFacts(textureSize = 70000) {
  const document = JSON.stringify({ format: "animator", version: 6, name: "Async" }) + "\n";
  const texture = new Uint8Array(textureSize);
  for (let i = 0; i < texture.length; i += 1) texture[i] = (i * 31 + 7) & 255;
  return {
    projects: [
      {
        id: "p0",
        name: "Async",
        source: {
          kind: "editor-current",
          path: null,
          revision: 3,
          documentFormat: "json",
          documentVersion: 6,
          documentSha256: sha256Hex(document),
        },
        document: { format: "json", text: document },
        textures: [{ asset: "body", mime: "image/png", bytes: texture, width: 64, height: 64 }],
        clips: [{ id: "idle", label: "Idle", durationMs: 1000, holdMs: 0, looping: true, still: false }],
      },
    ],
  };
}

function makePlan() {
  return normalizeReviewRequest({
    mode: "interactive",
    title: "Async test",
    language: "en",
    background: "#f1eee6",
    capture: {
      width: 320,
      height: 240,
      fps: 25,
      camera: { scope: "clip", fit: "explicit", explicit: { scale: 0.5, originPx: [160, 120] } },
    },
    inputs: [{ source: "current", baseRevision: 3, id: "p0", name: "Async", clips: null }],
    player: { defaultClip: "idle", loopDefault: true },
  });
}

function makeRuntime(bytes = new Uint8Array(90000).fill(17)) {
  return {
    profile: "webgpu-then-webgl2",
    jsonAdapter: "committed-pkg",
    packages: [
      { id: "adapter", bytes: new Uint8Array(45000).fill(3), mime: "application/wasm" },
      { id: "render-webgl2", bytes, mime: "application/wasm" },
    ],
    glue: { bytes: new TextEncoder().encode("// runtime glue"), mime: "text/javascript" },
  };
}

function makeAssets() {
  return {
    shell: '<!doctype html><html><head><!--REVIEW_STYLE--></head><body><!--REVIEW_DATA--><!--REVIEW_SCRIPT--></body></html>',
    style: "body{margin:0}",
    scripts: {
      state: "globalThis.State=1;",
      wasmMode: "globalThis.Mode=1;",
      ui: "globalThis.Ui=1;",
      bootstrap: "globalThis.Boot=1;",
    },
    runtimeGlue: "globalThis.Glue=1;",
  };
}

test("sha256HexAsync and bytesToBase64Async match the synchronous APIs", async () => {
  for (const length of [0, 1, 2, 3, 55, 56, 63, 64, 65, 4097]) {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i += 1) bytes[i] = (i * 37 + 11) & 255;
    const expected = createHash("sha256").update(bytes).digest("hex");
    assert.equal(sha256Hex(bytes), expected);
    assert.equal(await sha256HexAsync(bytes), expected);
    if (length > 0) assert.equal(await bytesToBase64Async(bytes, { sliceBytes: 7777 }), bytesToBase64(bytes));
  }
  let yields = 0;
  const big = new Uint8Array(200000).fill(9);
  assert.equal(
    await bytesToBase64Async(big, {
      sliceBytes: 9000,
      yieldEveryMs: 0,
      yieldToTask: async () => {
        yields += 1;
      },
    }),
    bytesToBase64(big),
  );
  assert.ok(yields > 0, "large base64 encoding yields between slices");
});

test("async deck and HTML builders match synchronous output and progress counts", async () => {
  const plan = makePlan();
  const facts = makeFacts();
  const runtime = makeRuntime();
  const assets = makeAssets();
  const resolved = estimateReview(plan, facts, { runtimeBytes: 0 }).resolvedProjects;
  const projects = resolved.map((project) => ({
    ...project,
    clips: project.clips.map((clip) => ({ ...clip, camera: { scale: 0.5, originPx: [160, 120] } })),
  }));

  const syncDeck = buildReviewDeck({ plan, projects, runtime, limits: plan.limits });
  const syncHtml = assembleReviewHtml({ deck: syncDeck.deck, payloads: syncDeck.payloads, assets, limits: plan.limits });

  const deckProgress = [];
  const htmlProgress = [];
  let progressYields = 0;
  const digestCache = new WeakMap();
  const asyncDeck = await buildReviewDeckAsync({
    plan,
    projects,
    runtime,
    limits: plan.limits,
    digestCache,
    progress: async (update) => {
      deckProgress.push(update.completed);
      progressYields += 1;
      await Promise.resolve();
    },
  });
  const asyncHtml = await assembleReviewHtmlAsync({
    deck: asyncDeck.deck,
    payloads: asyncDeck.payloads,
    assets,
    limits: plan.limits,
    digestCache,
    progress: async (update) => {
      htmlProgress.push(update.completed);
    },
    yieldToTask: async () => {
      progressYields += 1;
    },
  });

  assert.deepEqual(asyncDeck.deck, syncDeck.deck);
  assert.deepEqual(asyncDeck.summary, syncDeck.summary);
  assert.equal(asyncHtml.html, syncHtml.html);
  assert.equal(asyncHtml.sha256, syncHtml.sha256);
  assert.deepEqual(asyncHtml.bytes, syncHtml.bytes);
  assert.deepEqual(deckProgress, syncDeck.deck.payloads.map((_, index) => index + 1));
  assert.deepEqual(htmlProgress, syncDeck.deck.payloads.map((_, index) => index + 1));
  assert.ok(progressYields >= syncDeck.deck.payloads.length);
});

test("async HTML builder rejects tampered payloads and cancellation", async () => {
  const plan = makePlan();
  const facts = makeFacts(1024);
  const runtime = makeRuntime(new Uint8Array(1024).fill(5));
  const assets = makeAssets();
  const projects = resolveReviewProjects(plan, facts, { limits: plan.limits }).map((project) => ({
    ...project,
    clips: project.clips.map((clip) => ({ ...clip, camera: { scale: 0.5, originPx: [160, 120] } })),
  }));
  const built = await buildReviewDeckAsync({ plan, projects, runtime, limits: plan.limits });
  const tampered = built.payloads.map((record) => ({ ...record, bytes: record.bytes.slice() }));
  tampered[0].bytes[0] ^= 0xff;
  await assert.rejects(
    () => assembleReviewHtmlAsync({ deck: built.deck, payloads: tampered, assets, limits: plan.limits }),
    (error) => error?.code === "invalid_argument" && /SHA-256 mismatch/.test(error.message),
  );

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () =>
      assembleReviewHtmlAsync({
        deck: built.deck,
        payloads: built.payloads,
        assets,
        limits: plan.limits,
        signal: controller.signal,
      }),
    (error) => error?.name === "AbortError",
  );
  await assert.rejects(
    () => bytesToBase64Async(new Uint8Array(8000).fill(1), { signal: controller.signal, sliceBytes: 3000 }),
    (error) => error?.name === "AbortError",
  );
});

test("resolveReviewProjects can reuse a caller-supplied document digest cache", () => {
  const plan = makePlan();
  const facts = makeFacts(32);
  const text = facts.projects[0].document.text;
  const cache = new Map([[text, facts.projects[0].source.documentSha256]]);
  const resolved = resolveReviewProjects(plan, facts, { limits: plan.limits, documentDigestCache: cache });
  assert.equal(resolved[0].document.text, text);
  const wrong = new Map([[text, "0".repeat(64)]]);
  assert.throws(
    () => resolveReviewProjects(plan, facts, { limits: plan.limits, documentDigestCache: wrong }),
    (error) => error?.code === "invalid_argument" && /source\.sha256/.test(error.message),
  );
});
