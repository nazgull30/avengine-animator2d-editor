import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeReviewRequest,
  resolveReviewProjects,
  estimateReview,
} from "../builder/collect.mjs";
import { buildReviewDeck, summarizeDeck, summaryPage } from "../builder/manifest.mjs";
import { assembleReviewHtml } from "../builder/assemble-html.mjs";
import { parseEmbeddedDeck, scriptSafeJson } from "../core/safe-json.mjs";
import { isReviewError } from "../core/errors.mjs";
import { DEFAULT_REVIEW_LIMITS } from "../core/limits.mjs";
import { sha256Hex } from "../core/sha256.mjs";

function expectCode(fn, code) {
  assert.throws(fn, (error) => isReviewError(error) && error.code === code);
}

function makeFacts(overrides = {}) {
  const docA = JSON.stringify({ format: "animator", version: 6, name: "Hero A" }) + "\n";
  const docB = JSON.stringify({ format: "animator", version: 6, name: "Hero B" });
  return {
    projects: [
      {
        id: "p0",
        name: "Герой A",
        source: { kind: "editor-current", path: null, revision: 4, format: "json", version: 6, sha256: sha256Hex(docA) },
        document: { format: "json", text: docA },
        textures: [
          { asset: "body", mime: "image/png", bytes: new Uint8Array([1, 2, 3, 4]), width: 32, height: 32 },
          { asset: "weapon", mime: "image/webp", bytes: new Uint8Array([5, 6, 7]), width: 16, height: 16 },
        ],
        clips: [
          { id: "idle", label: "Покой", durationMs: 1200, holdMs: 200, looping: true, still: false },
          { id: "attack", label: "Атака", durationMs: 2600, holdMs: 350, looping: false, still: false },
          { id: "death", label: "Death", durationMs: 1000, holdMs: 650, looping: false, still: true },
        ],
        portrait: { clipId: "idle", box: [1, 2, 3, 4] },
      },
      {
        id: "hero-b",
        name: "Герой A",
        source: { kind: "mcp-project", path: "characters/hero-b/animator.ron", revision: 2, format: "json", version: 6, sha256: sha256Hex(docB) },
        document: { format: "json", text: docB },
        textures: [{ asset: "body", mime: "image/png", bytes: new Uint8Array([8, 9]), width: 8, height: 8 }],
        clips: [
          { id: "attack", label: "Атака", durationMs: 1800, holdMs: 0, looping: false, still: false },
          { id: "run", label: "Run", durationMs: 800, holdMs: 100, looping: true, still: false },
        ],
      },
    ],
    ...overrides,
  };
}

function makePlan(overrides = {}) {
  return normalizeReviewRequest({
    mode: "wasm",
    title: 'Ревью </script><script>alert("x")</script> & "quoted"',
    language: "ru",
    background: "#f1eee6",
    capture: {
      width: 320,
      height: 240,
      fps: 25,
      camera: { scope: "project", fit: "explicit", explicit: { scale: 0.5, originPx: [160, 120] } },
    },
    inputs: [
      { source: "current", baseRevision: 4, name: "Первый", clips: ["idle", { id: "attack", label: "Strike", holdMs: 100, looping: true }] },
      {
        source: "project",
        path: "characters/hero-b/animator.ron",
        id: "hero-b",
        name: "Второй",
        clips: [{ id: "attack", label: "Атака" }, { id: "run", looping: false }],
      },
    ],
    player: { loopDefault: false, speeds: [0.5, 1, 2] },
    output: { path: "review/heroes.html", overwrite: true },
    ...overrides,
  });
}

function fakeAssets(overrides = {}) {
  return {
    shell: '<!doctype html><html><head><meta charset="utf-8"><title>Review</title><!--REVIEW_STYLE--></head><body><div id="review-root"></div><!--REVIEW_DATA--><!--REVIEW_SCRIPT--></body></html>',
    style: "body{margin:0;background:#111;color:#eee}",
    scripts: {
      state: "(function(){globalThis.ReviewPlayer=globalThis.ReviewPlayer||{};ReviewPlayer.state=1;})();",
      wasmMode: "(function(){globalThis.ReviewPlayer.openMode=async function(){return {draw(){},dispose(){}};};})();",
      ui: "(function(){globalThis.ReviewPlayer.ui=1;})();",
      bootstrap: "(function(){globalThis.ReviewPlayer.bootstrap=1;})();",
    },
    runtimeGlue: "(function(){globalThis.ReviewPlayerRuntime={factories:{}};})();",
    ...overrides,
  };
}

test("normalizeReviewRequest normalizes defaults, wasm alias, ordering and overrides", () => {
  const plan = makePlan();
  assert.equal(plan.mode, "interactive");
  assert.equal(plan.background, "#F1EEE6");
  assert.equal(plan.capture.stepMs, 40);
  assert.equal(plan.capture.camera.fit, "explicit");
  assert.deepEqual(plan.inputs.map((input) => input.id), ["p0", "hero-b"]);
  assert.deepEqual(plan.inputs[0].clips, [
    { id: "idle" },
    { id: "attack", label: "Strike", holdMs: 100, looping: true },
  ]);
  assert.equal(plan.inputs[1].path, "characters/hero-b/animator.ron");
  assert.equal(plan.inputs[0].baseRevision, 4);
  assert.equal(plan.player.loopDefault, false);
  assert.deepEqual(plan.player.speeds, [0.5, 1, 2]);
  assert.deepEqual(plan.output, { path: "review/heroes.html", overwrite: true });
  const defaults = normalizeReviewRequest({ inputs: [{ source: "current", baseRevision: 0 }] });
  assert.equal(defaults.mode, "interactive");
  assert.equal(defaults.title, "Animation Review");
  assert.equal(defaults.language, "en");
  assert.equal(defaults.capture.width, 1280);
  assert.equal(defaults.capture.height, 960);
  assert.equal(defaults.capture.fps, 50);
  assert.equal(defaults.capture.stepMs, 20);
  assert.equal(defaults.inputs[0].clips, null);
  assert.equal(defaults.output, null);
});

test("normalizeReviewRequest rejects GIF and invalid requests", () => {
  expectCode(() => normalizeReviewRequest({ mode: "gif", inputs: [{ source: "current", baseRevision: 0 }] }), "unsupported_mode");
  expectCode(() => normalizeReviewRequest({ mode: "video", inputs: [{ source: "current", baseRevision: 0 }] }), "unsupported_mode");
  expectCode(() => normalizeReviewRequest({ inputs: [{ source: "current" }] }), "invalid_argument");
  expectCode(() => normalizeReviewRequest({ inputs: [] }), "invalid_argument");
  expectCode(() => normalizeReviewRequest({ inputs: [{ source: "project", path: "../secret" }] }), "path_escape");
  expectCode(() => normalizeReviewRequest({ inputs: [{ source: "current", baseRevision: 0 }, { source: "current", baseRevision: 0, id: "p0" }] }), "invalid_argument");
  expectCode(() => normalizeReviewRequest({ inputs: [{ source: "current", baseRevision: 0, clips: [] }] }), "invalid_argument");
  expectCode(() => normalizeReviewRequest({ inputs: [{ source: "current", baseRevision: 0, clips: ["a", "a"] }] }), "invalid_argument");
  expectCode(() => normalizeReviewRequest({ background: "red", inputs: [{ source: "current", baseRevision: 0 }] }), "invalid_argument");
  expectCode(() => normalizeReviewRequest({ capture: { width: 4096, height: 4096 }, inputs: [{ source: "current", baseRevision: 0 }] }), "budget_exceeded");
  expectCode(() => normalizeReviewRequest({ player: { speeds: [1, 1] }, inputs: [{ source: "current", baseRevision: 0 }] }), "invalid_argument");
  expectCode(() => normalizeReviewRequest({ output: { path: "/tmp/out.html" }, inputs: [{ source: "current", baseRevision: 0 }] }), "path_escape");
  expectCode(() => normalizeReviewRequest({ title: "x".repeat(201), inputs: [{ source: "current", baseRevision: 0 }] }), "invalid_argument");
});

test("normalizeReviewRequest enforces project and clip budgets", () => {
  const limits = { ...DEFAULT_REVIEW_LIMITS, maxProjects: 1, maxTotalClips: 2 };
  expectCode(() => normalizeReviewRequest({ inputs: [{ source: "current", baseRevision: 0 }, { source: "current", baseRevision: 0 }] }, limits), "budget_exceeded");
  expectCode(
    () => normalizeReviewRequest({ inputs: [{ source: "current", baseRevision: 0, clips: ["a", "b", "c"] }] }, limits),
    "budget_exceeded",
  );
});

test("resolveReviewProjects applies overrides and rejects unknown clips", () => {
  const plan = makePlan();
  const facts = makeFacts();
  const resolved = resolveReviewProjects(plan, facts);
  assert.equal(resolved.length, 2);
  assert.equal(resolved[0].id, "p0");
  assert.equal(resolved[0].name, "Первый");
  assert.deepEqual(resolved[0].clips.map((clip) => clip.id), ["idle", "attack"]);
  assert.equal(resolved[0].clips[1].label, "Strike");
  assert.equal(resolved[0].clips[1].holdMs, 100);
  assert.equal(resolved[0].clips[1].looping, true);
  assert.equal(resolved[0].clips[1].durationMs, 2600);
  assert.equal(resolved[1].id, "hero-b");
  assert.equal(resolved[1].name, "Второй");
  assert.deepEqual(resolved[1].clips.map((clip) => clip.id), ["attack", "run"]);
  assert.equal(resolved[1].clips[1].looping, false);
  assert.equal(resolved[0].source.path, null);
  assert.equal(resolved[1].source.path, "characters/hero-b/animator.ron");

  const unknownPlan = makePlan({ inputs: [{ source: "current", baseRevision: 4, clips: ["missing"] }] });
  expectCode(() => resolveReviewProjects(unknownPlan, { projects: [makeFacts().projects[0]] }), "unknown_id");
  expectCode(() => resolveReviewProjects(plan, { projects: [makeFacts().projects[0]] }), "invalid_argument");
  const mismatched = makeFacts();
  mismatched.projects[0].id = "wrong";
  expectCode(() => resolveReviewProjects(plan, mismatched), "invalid_argument");
});

test("estimateReview computes interactive budgets and warnings", () => {
  const plan = makePlan();
  const facts = makeFacts();
  const estimate = estimateReview(plan, facts, { runtimeBytes: 500 });
  assert.equal(estimate.mode, "interactive");
  assert.equal(estimate.frames, 0);
  assert.equal(estimate.resolvedProjects.length, 2);
  assert.ok(estimate.estimatedBytes > 500);
  assert.ok(estimate.htmlEstimatedBytes > estimate.estimatedBytes);
  assert.ok(estimate.warnings.some((warning) => warning.code === "interactive_extractable"));

  const limits = { ...DEFAULT_REVIEW_LIMITS, maxTotalTextureBytes: 5 };
  expectCode(() => estimateReview(plan, facts, { limits }), "budget_exceeded");
  const tinyHtml = { ...DEFAULT_REVIEW_LIMITS, maxHtmlBytes: 100 };
  expectCode(() => estimateReview(plan, facts, { limits: tinyHtml }), "budget_exceeded");
  expectCode(() => estimateReview(plan, facts, { runtimeBytes: -1 }), "invalid_argument");
});

function attachCameras(projects) {
  for (const project of projects) {
    for (const clip of project.clips) {
      clip.camera = { scale: 0.5, originPx: [160, 120] };
    }
  }
  return projects;
}

function buildDeck(extra = {}) {
  const plan = makePlan();
  const facts = makeFacts();
  const estimate = estimateReview(plan, facts, { runtimeBytes: 120 });
  const projects = attachCameras(estimate.resolvedProjects);
  const runtime = {
    profile: "webgpu-then-webgl2",
    jsonAdapter: "committed-pkg",
    packages: [
      { id: "json", payloadId: "rt-json-wasm", bytes: new Uint8Array([0, 97, 115, 109]), mime: "application/wasm" },
      { id: "render-webgl2", payloadId: "rt-webgl2-wasm", bytes: new Uint8Array([1, 2, 3, 4, 5]) },
    ],
    glue: { bytes: new TextEncoder().encode("(function(){})();") },
  };
  return {
    plan,
    facts,
    estimate,
    result: buildReviewDeck({ plan, projects, runtime, warnings: estimate.warnings, ...extra }),
  };
}

test("buildReviewDeck builds interactive payloads, metadata and summary", () => {
  const { result } = buildDeck();
  const { deck, payloads, summary } = result;
  assert.equal(deck.mode, "interactive");
  assert.equal(deck.projects.length, 2);
  assert.deepEqual(deck.projects[0].clips.map((clip) => clip.id), ["idle", "attack"]);
  assert.equal(deck.projects[1].clips[0].label, "Атака");
  assert.equal(deck.projects[0].clips[0].camera.scale, 0.5);
  assert.equal(deck.projects[0].source.path, null);
  assert.equal(deck.projects[1].source.path, "characters/hero-b/animator.ron");
  assert.deepEqual(
    payloads.map((entry) => entry.id),
    ["p0-doc", "p0-tex0", "p0-tex1", "p1-doc", "p1-tex0", "rt-json-wasm", "rt-webgl2-wasm", "rt-glue-js"],
  );
  assert.deepEqual(deck.payloads.map((entry) => entry.kind), [
    "document",
    "texture",
    "texture",
    "document",
    "texture",
    "wasm",
    "wasm",
    "glue",
  ]);
  assert.equal(deck.runtime.glue, "rt-glue-js");
  assert.deepEqual(deck.runtime.packages, [
    { id: "json", payload: "rt-json-wasm" },
    { id: "render-webgl2", payload: "rt-webgl2-wasm" },
  ]);
  assert.ok(deck.payloads.every((entry) => entry.byteLength > 0));
  assert.ok(deck.payloads.every((entry) => /^[0-9a-f]{64}$/.test(entry.sha256)));
  assert.equal(deck.warnings.some((warning) => warning.code === "interactive_extractable"), true);
  assert.equal(deck.warnings.filter((warning) => warning.code === "interactive_extractable").length, 1);
  assert.equal(summary.counts.projects, 2);
  assert.equal(summary.counts.clips, 4);
  assert.equal(summary.counts.frames, 0);
  assert.equal(summary.counts.textures, 3);
  assert.equal(summary.counts.payloads, 8);
  assert.equal(summary.durations.length, 4);
  assert.equal(summary.durations[1].label, "Strike");
  assert.equal(summary.durations[1].holdMs, 100);
  assert.equal(summary.projects[0].source.path, null);
  const page = summaryPage(summary, { cursor: 1, limit: 2 });
  assert.equal(page.total, 4);
  assert.equal(page.items.length, 2);
  assert.equal(page.nextCursor, 3);
  assert.equal(summaryPage(summary, { cursor: 3, limit: 2 }).nextCursor, null);
  expectCode(() => summaryPage(summary, { cursor: -1 }), "invalid_argument");
});

test("buildReviewDeck rejects missing clip camera, bad runtime and mismatched ids", () => {
  const plan = makePlan();
  const estimate = estimateReview(plan, makeFacts());
  const projects = estimate.resolvedProjects;
  const runtime = { packages: [{ id: "json", bytes: new Uint8Array([1]) }] };
  const artworkPlan = { ...plan, capture: { ...plan.capture, camera: { ...plan.capture.camera, fit: "artwork", explicit: null } } };
  expectCode(() => buildReviewDeck({ plan: artworkPlan, projects, runtime }), "invalid_argument");
  attachCameras(projects);
  expectCode(() => buildReviewDeck({ plan, projects, runtime: { packages: [] } }), "invalid_argument");
  expectCode(() => buildReviewDeck({ plan, projects: projects.slice(0, 1), runtime }), "invalid_argument");
  const badGlue = { packages: [{ id: "json", bytes: new Uint8Array([1]) }], glue: { bytes: "no" } };
  expectCode(() => buildReviewDeck({ plan, projects, runtime: badGlue }), "invalid_argument");
  expectCode(() => buildReviewDeck({ plan: { ...plan, mode: "gif" }, projects, runtime }), "unsupported_mode");
  expectCode(
    () => buildReviewDeck({ plan: { ...plan, player: { ...plan.player, defaultClip: "nope" } }, projects, runtime }),
    "unknown_id",
  );
});

test("assembleReviewHtml embeds safe data and roundtrips payloads", () => {
  const { result } = buildDeck();
  const { deck, payloads } = result;
  const output = assembleReviewHtml({ deck, payloads, assets: fakeAssets() });
  assert.equal(output.mime, "text/html");
  assert.equal(output.byteLength, output.bytes.length);
  assert.equal(output.sha256, sha256Hex(output.bytes));
  assert.ok(!output.html.includes("<!--REVIEW_STYLE-->"));
  assert.ok(!output.html.includes("<!--REVIEW_DATA-->"));
  assert.ok(!output.html.includes("<!--REVIEW_SCRIPT-->"));
  assert.ok(output.html.includes("<style>body{margin:0"));
  assert.ok(output.html.includes('id="review-deck"'));
  assert.ok(output.html.includes("data-payload=\"p0-doc\""));
  assert.ok(!output.html.includes("</script><script>alert"));
  assert.ok(output.html.includes("\\u003c/script\\u003e\\u003cscript\\u003ealert"));
  const parsed = parseEmbeddedDeck(output.html);
  assert.equal(parsed.deck.title, deck.title);
  assert.equal(parsed.deck.mode, "interactive");
  assert.equal(parsed.payloads.size, payloads.length);
  for (const record of payloads) {
    assert.deepEqual(parsed.payloads.get(record.id), record.bytes);
  }
  // script order: runtimeGlue, state, wasmMode, ui, bootstrap
  const scriptIndex = output.html.indexOf("ReviewPlayerRuntime");
  const stateIndex = output.html.indexOf("ReviewPlayer.state");
  const wasmIndex = output.html.indexOf("ReviewPlayer.openMode");
  const uiIndex = output.html.indexOf("ReviewPlayer.ui");
  const bootIndex = output.html.indexOf("ReviewPlayer.bootstrap");
  assert.ok(scriptIndex > 0 && stateIndex > scriptIndex && wasmIndex > stateIndex && uiIndex > wasmIndex && bootIndex > uiIndex);
});

test("assembleReviewHtml accepts complete runtime script tags and rejects unsafe sources", () => {
  const { result } = buildDeck();
  const { deck, payloads } = result;
  const tagged = fakeAssets({ runtimeGlue: '<script>(function(){globalThis.ReviewPlayerRuntime={factories:{}};})();</script>\n' });
  const output = assembleReviewHtml({ deck, payloads, assets: tagged });
  assert.ok(output.html.includes("<script>(function(){globalThis.ReviewPlayerRuntime"));
  assert.ok(output.html.includes("ReviewPlayer.state"));

  expectCode(() => assembleReviewHtml({ deck, payloads, assets: fakeAssets({ runtimeGlue: "x();</script><script>bad()" }) }), "invalid_argument");
  expectCode(() => assembleReviewHtml({ deck, payloads, assets: fakeAssets({ style: "x</style><script>bad()" }) }), "invalid_argument");
  const badScript = fakeAssets();
  badScript.scripts.ui = "x();</script><script>bad()";
  expectCode(() => assembleReviewHtml({ deck, payloads, assets: badScript }), "invalid_argument");
  const badMarkup = fakeAssets({ runtimeGlue: "<script>x()</script>junk" });
  expectCode(() => assembleReviewHtml({ deck, payloads, assets: badMarkup }), "invalid_argument");
  const badShell = fakeAssets({ shell: "<html><!--REVIEW_STYLE--><!--REVIEW_DATA--></html>" });
  expectCode(() => assembleReviewHtml({ deck, payloads, assets: badShell }), "invalid_deck");
  const dupShell = fakeAssets({ shell: "<html><!--REVIEW_STYLE--><!--REVIEW_STYLE--><!--REVIEW_DATA--><!--REVIEW_SCRIPT--></html>" });
  expectCode(() => assembleReviewHtml({ deck, payloads, assets: dupShell }), "invalid_deck");
  const gifAssets = fakeAssets();
  gifAssets.scripts.gifMode = "x();";
  expectCode(() => assembleReviewHtml({ deck, payloads, assets: gifAssets }), "invalid_argument");
  expectCode(() => assembleReviewHtml({ deck, payloads, assets: fakeAssets({ encoder: "x();" }) }), "invalid_argument");
  expectCode(() => assembleReviewHtml({ deck, payloads, assets: fakeAssets({ runtimeGlue: "" }) }), "invalid_argument");
});

test("assembleReviewHtml validates payload integrity and budgets", () => {
  const { result } = buildDeck();
  const { deck, payloads } = result;
  const tampered = payloads.map((record) => ({ ...record, bytes: record.bytes.slice() }));
  tampered[0].bytes[0] ^= 0xff;
  expectCode(() => assembleReviewHtml({ deck, payloads: tampered, assets: fakeAssets() }), "invalid_argument");
  expectCode(() => assembleReviewHtml({ deck, payloads: payloads.slice(0, 1), assets: fakeAssets() }), "invalid_argument");
  const extra = [...payloads, { id: "leak", kind: "document", mime: "text/plain", bytes: new Uint8Array([1]) }];
  expectCode(() => assembleReviewHtml({ deck, payloads: extra, assets: fakeAssets() }), "invalid_argument");
  const wrongKind = payloads.map((record) => (record.id === "p0-doc" ? { ...record, kind: "wasm" } : record));
  expectCode(() => assembleReviewHtml({ deck, payloads: wrongKind, assets: fakeAssets() }), "invalid_argument");
  const tinyLimits = { ...DEFAULT_REVIEW_LIMITS, maxHtmlBytes: 200 };
  expectCode(() => assembleReviewHtml({ deck, payloads, assets: fakeAssets(), limits: tinyLimits }), "budget_exceeded");
});

test("summarizeDeck validates and scriptSafeJson keeps hostile text inert", () => {
  const { result } = buildDeck();
  const summary = summarizeDeck(result.deck);
  assert.equal(summary.mode, "interactive");
  assert.equal(summary.runtime.glue, "rt-glue-js");
  const json = scriptSafeJson(result.deck);
  assert.ok(!json.includes("</script>"));
  expectCode(() => summarizeDeck({ ...result.deck, format: "nope" }), "unsupported_format");
});
