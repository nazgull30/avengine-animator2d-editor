import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { sha256Hex, sha256Bytes } from "../core/sha256.mjs";
import { bytesToBase64, base64ToBytes } from "../core/base64.mjs";
import { scriptSafeJson, parseEmbeddedDeck, parseScriptJson } from "../core/safe-json.mjs";
import { DEFAULT_REVIEW_LIMITS, resolveReviewLimits, describeReviewLimits } from "../core/limits.mjs";
import { reviewError, isReviewError, asReviewError, REVIEW_ERROR_CODES } from "../core/errors.mjs";

test("sha256 matches node:crypto for unicode and binary", () => {
  const samples = ["", "abc", "Привет мир\n", "\u0000\u00ff", new Uint8Array(1024).fill(0xab)];
  for (const sample of samples) {
    const expected = crypto.createHash("sha256").update(sample).digest("hex");
    assert.equal(sha256Hex(sample), expected);
  }
  const big = new Uint8Array(70000);
  for (let i = 0; i < big.length; i += 1) big[i] = (i * 31) & 255;
  assert.equal(sha256Hex(big), crypto.createHash("sha256").update(big).digest("hex"));
  assert.equal(sha256Bytes("abc").length, 32);
});

test("base64 roundtrip and strict validation", () => {
  for (const length of [0, 1, 2, 3, 4, 5, 6, 7, 100, 24577]) {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i += 1) bytes[i] = (i * 97 + 13) & 255;
    const encoded = bytesToBase64(bytes);
    assert.equal(encoded, Buffer.from(bytes).toString("base64"));
    assert.deepEqual(base64ToBytes(encoded), bytes);
  }
  assert.throws(() => base64ToBytes("abc"), (error) => isReviewError(error) && error.code === "decode_error");
  assert.throws(() => base64ToBytes("!!!!"), (error) => error.code === "decode_error");
  assert.throws(() => base64ToBytes("YQ==YQ=="), (error) => error.code === "decode_error");
});

test("scriptSafeJson escapes script-closing and separators", () => {
  const value = { title: "</script><script>alert(1)</script>&\u2028\u2029" };
  const json = scriptSafeJson(value);
  assert.ok(!json.includes("<"));
  assert.ok(!json.includes(">"));
  assert.ok(!json.includes("&"));
  assert.ok(!json.includes("\u2028"));
  assert.ok(!json.includes("\u2029"));
  assert.deepEqual(parseScriptJson(json), value);
  assert.throws(() => parseScriptJson("{bad"), (error) => error.code === "invalid_deck");
});

test("limits defaults and env overrides are validated", () => {
  assert.equal(DEFAULT_REVIEW_LIMITS.maxProjects, 32);
  assert.equal(DEFAULT_REVIEW_LIMITS.maxTotalClips, 512);
  assert.equal(DEFAULT_REVIEW_LIMITS.maxHtmlBytes, 256 * 1024 * 1024);
  assert.equal(DEFAULT_REVIEW_LIMITS.maxTextureSide, 2048);
  const limits = resolveReviewLimits(
    {
      AVENGINE_ANIMATOR_REVIEW_LIMITS: JSON.stringify({ maxProjects: 5, maxTotalClips: 7 }),
      AVENGINE_ANIMATOR_REVIEW_MAX_SIDE: "1024",
      AVENGINE_ANIMATOR_REVIEW_MAX_HTML_BYTES: "123456",
    },
    { jobTtlMs: 1000 },
  );
  assert.equal(limits.maxProjects, 5);
  assert.equal(limits.maxTotalClips, 7);
  assert.equal(limits.maxSide, 1024);
  assert.equal(limits.maxHtmlBytes, 123456);
  assert.equal(limits.jobTtlMs, 1000);
  assert.deepEqual(describeReviewLimits(limits), limits);
  assert.notEqual(describeReviewLimits(limits), limits);
  assert.throws(() => resolveReviewLimits({ AVENGINE_ANIMATOR_REVIEW_LIMITS: "{bad" }), (error) => error.code === "invalid_argument");
  assert.throws(() => resolveReviewLimits({ AVENGINE_ANIMATOR_REVIEW_LIMITS: JSON.stringify({ gif: 1 }) }), (error) => error.code === "invalid_argument");
  assert.throws(() => resolveReviewLimits({ AVENGINE_ANIMATOR_REVIEW_MAX_SIDE: "0" }), (error) => error.code === "invalid_argument");
  assert.throws(() => resolveReviewLimits({ AVENGINE_ANIMATOR_REVIEW_MAX_SIDE: "abc" }), (error) => error.code === "invalid_argument");
});

test("error helpers preserve codes and details", () => {
  const error = reviewError("budget_exceeded", "too big", { clipId: "a" });
  assert.ok(error instanceof Error);
  assert.ok(isReviewError(error));
  assert.deepEqual(error.toJSON(), { code: "budget_exceeded", message: "too big", details: { clipId: "a" } });
  assert.equal(asReviewError(new Error("boom"), "render_failed").code, "render_failed");
  assert.ok(REVIEW_ERROR_CODES.includes("budget_exceeded"));
  assert.ok(REVIEW_ERROR_CODES.includes("unsupported_mode"));
});

test("parseEmbeddedDeck rejects duplicate or missing blocks", () => {
  assert.throws(() => parseEmbeddedDeck("<html></html>"), (error) => error.code === "invalid_deck");
  const duplicated = '<script type="application/json" id="review-deck">{}</script><script type="application/json" id="review-deck">{}</script>';
  assert.throws(() => parseEmbeddedDeck(duplicated), (error) => error.code === "invalid_deck");
});
