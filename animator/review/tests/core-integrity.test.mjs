import test from "node:test";
import assert from "node:assert/strict";
import { normalizeReviewRequest, resolveReviewProjects, estimateReview } from "../builder/collect.mjs";
import { buildReviewDeck } from "../builder/manifest.mjs";
import { assembleReviewHtml } from "../builder/assemble-html.mjs";
import { validateDeck } from "../core/format.mjs";
import { isReviewError } from "../core/errors.mjs";
import { sha256Hex } from "../core/sha256.mjs";

function expectCode(fn, code) {
  assert.throws(fn, (error) => isReviewError(error) && error.code === code);
}

const DOC_A = JSON.stringify({ format: "animator", version: 6, name: "Hero A" }) + "\n";
const DOC_B = JSON.stringify({ format: "animator", version: 6, name: "Hero B" });

function makePlan(overrides = {}) {
  return normalizeReviewRequest({
    mode: "interactive",
    capture: {
      width: 320,
      height: 240,
      fps: 25,
      camera: { scope: "clip", fit: "explicit", explicit: { scale: 0.5, originPx: [160, 120] } },
    },
    inputs: [
      { source: "current", baseRevision: 4, clips: ["idle"] },
      { source: "project", path: "characters/hero-b/animator.ron", id: "hero-b", clips: ["attack"] },
    ],
    ...overrides,
  });
}

function makeFacts() {
  return {
    projects: [
      {
        id: "p0",
        name: "Hero A",
        source: { kind: "editor-current", path: null, revision: 4, format: "json", version: 6, sha256: sha256Hex(DOC_A) },
        document: { format: "json", text: DOC_A },
        textures: [],
        clips: [{ id: "idle", label: "Idle", durationMs: 1000, holdMs: 0, looping: true, still: false }],
      },
      {
        id: "hero-b",
        name: "Hero B",
        source: {
          kind: "mcp-project",
          path: "characters/hero-b/animator.ron",
          revision: 0,
          format: "json",
          version: 6,
          sha256: sha256Hex(DOC_B),
        },
        document: { format: "json", text: DOC_B },
        textures: [],
        clips: [{ id: "attack", label: "Attack", durationMs: 1200, holdMs: 100, looping: false, still: false }],
      },
    ],
  };
}

const RUNTIME = { packages: [{ id: "json", bytes: new Uint8Array([1, 2, 3]) }] };

function builtDeck(plan = makePlan(), facts = makeFacts()) {
  const projects = estimateReview(plan, facts, { runtimeBytes: 32 }).resolvedProjects;
  return buildReviewDeck({ plan, projects, runtime: RUNTIME });
}

function fakeAssets() {
  return {
    shell: '<!doctype html><html><head><!--REVIEW_STYLE--></head><body><!--REVIEW_DATA--><!--REVIEW_SCRIPT--></body></html>',
    style: "body{margin:0}",
    scripts: {
      state: "(function(){})();",
      wasmMode: "(function(){})();",
      ui: "(function(){})();",
      bootstrap: "(function(){})();",
    },
    runtimeGlue: "(function(){})();",
  };
}

test("resolveReviewProjects cross-checks revision, source identity, path and document SHA", () => {
  const plan = makePlan();
  assert.equal(resolveReviewProjects(plan, makeFacts()).length, 2);

  const stale = makeFacts();
  stale.projects[0].source.revision = 3;
  expectCode(() => resolveReviewProjects(plan, stale), "stale_revision");

  const wrongKind = makeFacts();
  wrongKind.projects[1].source.kind = "editor-current";
  wrongKind.projects[1].source.path = null;
  expectCode(() => resolveReviewProjects(plan, wrongKind), "invalid_argument");

  const swapped = makeFacts();
  swapped.projects[1].source.path = "characters/hero-a/animator.ron";
  expectCode(() => resolveReviewProjects(plan, swapped), "invalid_argument");

  const badTextSha = makeFacts();
  badTextSha.projects[0].document.text = `${DOC_A} `;
  expectCode(() => resolveReviewProjects(plan, badTextSha), "invalid_argument");

  const badDeclaredSha = makeFacts();
  badDeclaredSha.projects[1].source.sha256 = "0".repeat(64);
  expectCode(() => resolveReviewProjects(plan, badDeclaredSha), "invalid_argument");

  const badFormat = makeFacts();
  badFormat.projects[1].document.format = "ron";
  expectCode(() => resolveReviewProjects(plan, badFormat), "invalid_argument");

  const projectRevisionPlan = makePlan({
    inputs: [{ source: "project", path: "characters/hero-b/animator.ron", id: "hero-b", baseRevision: 1, clips: ["attack"] }],
  });
  expectCode(
    () => resolveReviewProjects(projectRevisionPlan, { projects: [makeFacts().projects[1]] }),
    "stale_revision",
  );
});

test("resolveReviewProjects accepts a directory project input resolving to animator.ron", () => {
  const facts = { projects: [makeFacts().projects[1]] };
  for (const inputPath of ["characters/hero-b", "characters/hero-b/animator.ron"]) {
    const plan = makePlan({ inputs: [{ source: "project", path: inputPath, id: "hero-b", clips: ["attack"] }] });
    const [resolved] = resolveReviewProjects(plan, facts);
    assert.equal(resolved.source.path, "characters/hero-b/animator.ron");
  }
});

test("buildReviewDeck re-checks revision, source path and document SHA against embedded bytes", () => {
  const plan = makePlan();
  const projects = () => estimateReview(plan, makeFacts(), { runtimeBytes: 32 }).resolvedProjects;

  const stale = projects();
  stale[0].source.revision = 99;
  expectCode(() => buildReviewDeck({ plan, projects: stale, runtime: RUNTIME }), "stale_revision");

  const swapped = projects();
  swapped[1].source.path = "characters/hero-a/animator.ron";
  expectCode(() => buildReviewDeck({ plan, projects: swapped, runtime: RUNTIME }), "invalid_argument");

  const badSha = projects();
  badSha[0].source.documentSha256 = "f".repeat(64);
  expectCode(() => buildReviewDeck({ plan, projects: badSha, runtime: RUNTIME }), "invalid_argument");

  const changedText = projects();
  changedText[0].document.text = `${DOC_A}changed`;
  expectCode(() => buildReviewDeck({ plan, projects: changedText, runtime: RUNTIME }), "invalid_argument");

  const badFormat = projects();
  badFormat[0].document.format = "ron";
  expectCode(() => buildReviewDeck({ plan, projects: badFormat, runtime: RUNTIME }), "invalid_argument");

  const built = buildReviewDeck({ plan, projects: projects(), runtime: RUNTIME });
  const shaById = new Map(built.deck.payloads.map((entry) => [entry.id, entry.sha256]));
  assert.equal(built.deck.projects[0].source.documentSha256, shaById.get("p0-doc"));
  assert.equal(built.deck.projects[1].source.documentSha256, shaById.get("p1-doc"));
});

test("validateDeck and assembleReviewHtml cross-check declared source SHA against payload metadata and bytes", () => {
  const { deck, payloads } = builtDeck();
  assert.equal(assembleReviewHtml({ deck, payloads, assets: fakeAssets() }).mime, "text/html");

  const badSource = JSON.parse(JSON.stringify(deck));
  badSource.projects[0].source.documentSha256 = "b".repeat(64);
  expectCode(() => validateDeck(badSource), "invalid_deck");
  expectCode(() => assembleReviewHtml({ deck: badSource, payloads, assets: fakeAssets() }), "invalid_deck");

  const badFormat = JSON.parse(JSON.stringify(deck));
  badFormat.projects[0].document.format = "ron";
  expectCode(() => validateDeck(badFormat), "invalid_deck");

  const metadataAndSourceOnly = JSON.parse(JSON.stringify(deck));
  const forgedSha = sha256Hex("forged-document-bytes");
  metadataAndSourceOnly.projects[0].source.documentSha256 = forgedSha;
  metadataAndSourceOnly.payloads.find((entry) => entry.id === "p0-doc").sha256 = forgedSha;
  assert.doesNotThrow(() => validateDeck(metadataAndSourceOnly));
  expectCode(
    () => assembleReviewHtml({ deck: metadataAndSourceOnly, payloads, assets: fakeAssets() }),
    "invalid_argument",
  );
});
