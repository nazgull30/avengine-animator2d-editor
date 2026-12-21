import test from "node:test";
import assert from "node:assert/strict";
import {
  REVIEW_FORMAT,
  REVIEW_VERSION,
  REVIEW_WIRE,
  normalizeReviewMode,
  safeRelativePath,
  validateDeck,
} from "../core/format.mjs";
import { isReviewError } from "../core/errors.mjs";
import { DEFAULT_REVIEW_LIMITS } from "../core/limits.mjs";

const SHA = "a".repeat(64);
const SHA_B = "b".repeat(64);

function baseDeck() {
  return {
    format: REVIEW_FORMAT,
    version: REVIEW_VERSION,
    wire: REVIEW_WIRE,
    mode: "interactive",
    title: "Review <b>&\"'",
    language: "ru",
    background: "#f1eee6",
    capture: {
      width: 1280,
      height: 960,
      fps: 50,
      stepMs: 20,
      camera: { scope: "clip", fit: "artwork", paddingPx: 16, explicit: null },
    },
    player: { defaultProject: "p0", defaultClip: "idle", loopDefault: true, speeds: [0.25, 0.5, 1, 2] },
    projects: [
      {
        id: "p0",
        name: "Герой",
        source: {
          kind: "mcp-project",
          path: "characters/hero/animator.ron",
          revision: 3,
          documentFormat: "ron",
          documentVersion: 6,
          documentSha256: SHA,
        },
        portrait: { clipId: "idle", box: [1, 2, 3, 4] },
        clips: [
          {
            id: "idle",
            label: "Покой",
            durationMs: 1200,
            holdMs: 200,
            looping: true,
            still: false,
            camera: { scale: 0.4, originPx: [640, 480] },
          },
          {
            id: "attack",
            label: "Attack",
            durationMs: 2600,
            holdMs: 350,
            looping: false,
            still: false,
            camera: { scale: 0.4, originPx: [640, 480] },
          },
        ],
        document: { payload: "p0-doc", format: "ron", encoding: "utf-8" },
        textures: [
          { asset: "body", mime: "image/png", payload: "p0-tex0", width: 64, height: 64, sha256: SHA_B },
        ],
      },
    ],
    runtime: {
      profile: "webgpu-then-webgl2",
      jsonAdapter: "committed-pkg",
      packages: [
        { id: "json", payload: "rt-json-wasm" },
        { id: "render-webgl2", payload: "rt-webgl2-wasm" },
      ],
      glue: null,
    },
    payloads: [
      { id: "p0-doc", kind: "document", mime: "text/plain", byteLength: 10, sha256: SHA, encoding: "base64" },
      { id: "p0-tex0", kind: "texture", mime: "image/png", byteLength: 20, sha256: SHA_B, encoding: "base64" },
      { id: "rt-json-wasm", kind: "wasm", mime: "application/wasm", byteLength: 30, sha256: SHA, encoding: "base64" },
      { id: "rt-webgl2-wasm", kind: "wasm", mime: "application/wasm", byteLength: 40, sha256: SHA_B, encoding: "base64" },
    ],
    warnings: [{ code: "interactive_extractable", message: "Extractable data", projectId: "p0", clipId: "idle" }],
    annotations: [],
    comparison: null,
  };
}

function expectCode(fn, code) {
  assert.throws(fn, (error) => isReviewError(error) && error.code === code);
}

test("normalizeReviewMode accepts wasm alias and rejects GIF", () => {
  assert.equal(normalizeReviewMode(undefined), "interactive");
  assert.equal(normalizeReviewMode("interactive"), "interactive");
  assert.equal(normalizeReviewMode("wasm"), "interactive");
  expectCode(() => normalizeReviewMode("gif"), "unsupported_mode");
  expectCode(() => normalizeReviewMode("video"), "unsupported_mode");
});

test("safeRelativePath rejects absolute and traversal paths", () => {
  assert.equal(safeRelativePath("a/./b//c"), "a/b/c");
  for (const bad of ["/abs", "C:/x", "\\\\server\\x", "../x", "a/../../b", "a\\b", "", "."]) {
    assert.throws(() => safeRelativePath(bad), (error) => error.code === "path_escape" || error.code === "invalid_argument");
  }
});

test("validateDeck normalizes a valid interactive deck", () => {
  const deck = validateDeck(baseDeck());
  assert.equal(deck.mode, "interactive");
  assert.equal(deck.background, "#F1EEE6");
  assert.deepEqual(deck.player.speeds, [0.25, 0.5, 1, 2]);
  assert.equal(deck.projects[0].source.path, "characters/hero/animator.ron");
  assert.equal(deck.projects[0].clips.length, 2);
  assert.equal(deck.runtime.glue, null);
  assert.deepEqual(deck.annotations, []);
  assert.equal(deck.comparison, null);
});

test("validateDeck rejects GIF mode and GIF fields/payloads", () => {
  const gifMode = baseDeck();
  gifMode.mode = "gif";
  expectCode(() => validateDeck(gifMode), "unsupported_mode");

  const clipGif = baseDeck();
  clipGif.projects[0].clips[0].gif = { payload: "p0-c0-gif" };
  expectCode(() => validateDeck(clipGif), "invalid_deck");

  const projectGif = baseDeck();
  projectGif.projects[0].gif = { payload: "p0-c0-gif" };
  expectCode(() => validateDeck(projectGif), "invalid_deck");

  const payloadKind = baseDeck();
  payloadKind.payloads[0].kind = "gif";
  expectCode(() => validateDeck(payloadKind), "invalid_deck");
});

test("validateDeck rejects wrong format, version and wire", () => {
  const badFormat = baseDeck();
  badFormat.format = "other";
  expectCode(() => validateDeck(badFormat), "unsupported_format");
  const badVersion = baseDeck();
  badVersion.version = 2;
  expectCode(() => validateDeck(badVersion), "unsupported_format");
  const badWire = baseDeck();
  badWire.wire = 2;
  expectCode(() => validateDeck(badWire), "unsupported_format");
});

test("validateDeck rejects hostile references, duplicates and unreferenced payloads", () => {
  const missing = baseDeck();
  missing.payloads = missing.payloads.filter((entry) => entry.id !== "p0-doc");
  expectCode(() => validateDeck(missing), "invalid_deck");

  const unreferenced = baseDeck();
  unreferenced.payloads.push({ id: "extra", kind: "wasm", mime: "application/wasm", byteLength: 1, sha256: SHA, encoding: "base64" });
  expectCode(() => validateDeck(unreferenced), "invalid_deck");

  const wrongKind = baseDeck();
  wrongKind.projects[0].document.payload = "p0-tex0";
  expectCode(() => validateDeck(wrongKind), "invalid_deck");

  const duplicateProject = baseDeck();
  duplicateProject.projects.push({ ...baseDeck().projects[0], document: { ...baseDeck().projects[0].document }, textures: [] });
  expectCode(() => validateDeck(duplicateProject), "invalid_deck");

  const duplicateClip = baseDeck();
  duplicateClip.projects[0].clips.push({ ...duplicateClip.projects[0].clips[0] });
  expectCode(() => validateDeck(duplicateClip), "invalid_deck");

  const duplicatePayload = baseDeck();
  duplicatePayload.payloads.push({ ...duplicatePayload.payloads[0] });
  expectCode(() => validateDeck(duplicatePayload), "invalid_deck");

  const badPayloadId = baseDeck();
  badPayloadId.payloads[0].id = "bad id<script>";
  badPayloadId.projects[0].document.payload = "bad id<script>";
  expectCode(() => validateDeck(badPayloadId), "invalid_deck");
});

test("validateDeck enforces path safety, hashes and schema", () => {
  const traversal = baseDeck();
  traversal.projects[0].source.path = "../secret.ron";
  expectCode(() => validateDeck(traversal), "path_escape");

  const absolute = baseDeck();
  absolute.projects[0].source.path = "/Users/me/secret.ron";
  expectCode(() => validateDeck(absolute), "path_escape");

  const badSha = baseDeck();
  badSha.payloads[0].sha256 = "not-a-hash";
  expectCode(() => validateDeck(badSha), "invalid_deck");

  const badMime = baseDeck();
  badMime.projects[0].textures[0].mime = "image/gif";
  expectCode(() => validateDeck(badMime), "invalid_deck");

  const badPortrait = baseDeck();
  badPortrait.projects[0].portrait.clipId = "missing";
  expectCode(() => validateDeck(badPortrait), "invalid_deck");

  const badDefault = baseDeck();
  badDefault.player.defaultClip = "missing";
  expectCode(() => validateDeck(badDefault), "invalid_deck");

  const badSpeed = baseDeck();
  badSpeed.player.speeds = [1, 1];
  expectCode(() => validateDeck(badSpeed), "invalid_deck");

  const badWarning = baseDeck();
  badWarning.warnings[0].projectId = "nope";
  expectCode(() => validateDeck(badWarning), "invalid_deck");
});

test("validateDeck enforces budgets and ignores prototype pollution", () => {
  const huge = baseDeck();
  huge.capture.width = 4096;
  huge.capture.height = 4096;
  expectCode(() => validateDeck(huge), "budget_exceeded");

  const tinyLimits = { ...DEFAULT_REVIEW_LIMITS, maxHtmlBytes: 10 };
  expectCode(() => validateDeck(baseDeck(), { limits: tinyLimits }), "budget_exceeded");

  const polluted = JSON.parse(
    JSON.stringify(baseDeck()).replace('"annotations":[]', '"annotations":[],"__proto__":{"polluted":true}'),
  );
  const normalized = validateDeck(polluted);
  assert.equal({}.polluted, undefined);
  assert.equal(normalized.polluted, undefined);
  assert.deepEqual(normalized.annotations, []);

  const extra = baseDeck();
  extra.futureField = { huge: true };
  extra.projects[0].clips[0].futureClipField = 1;
  extra.annotations = [{ kind: "comment", text: "hi" }];
  extra.comparison = { enabled: false };
  const normalizedExtra = validateDeck(extra);
  assert.equal(normalizedExtra.futureField, undefined);
  assert.equal(normalizedExtra.projects[0].clips[0].futureClipField, undefined);
  assert.deepEqual(normalizedExtra.annotations, [{ kind: "comment", text: "hi" }]);
  assert.deepEqual(normalizedExtra.comparison, { enabled: false });
});

test("validateDeck rejects circular annotations instead of crashing", () => {
  const circular = baseDeck();
  const node = {};
  node.self = node;
  circular.annotations = [node];
  expectCode(() => validateDeck(circular), "invalid_deck");
});
