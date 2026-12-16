// Path and identifier grammar of a portable project.
//
//   node --test tests/portable-paths.mjs
//
// No browser, no captures: the module is transpiled to a temporary ESM copy and
// asserted directly.

import assert from "node:assert/strict";
import { test } from "node:test";

import { loadPortable } from "./portable-harness.mjs";

const { io } = await loadPortable();
const limits = io.DEFAULT_LIMITS;
const rules = { limits, texture: true, what: "texture path" };

function rejects(value, code, fragment) {
  assert.throws(
    () => io.validateRelativePath(value, rules),
    (error) => {
      assert.equal(error.name, "PortableIoError");
      assert.equal(error.code, code, `unexpected code for ${JSON.stringify(value)}`);
      if (fragment) assert.match(error.message, fragment);
      return true;
    },
  );
}

test("accepts canonical texture paths unchanged", () => {
  for (const value of [
    "body.png",
    "parts/body.png",
    "art/parts/arms/forearm.L.webp",
    "a_b-c/d.e.png",
    "Völkchen/körper.png",
  ])
    assert.equal(io.validateRelativePath(value, rules), value);
});

test("rejects absolute, traversal, dot, empty and padded segments", () => {
  rejects("/etc/passwd.png", "path_invalid", /relative/);
  rejects("~/body.png", "path_invalid", /relative/);
  rejects("../body.png", "path_invalid", /dot segments/);
  rejects("parts/../../body.png", "path_invalid", /dot segments/);
  rejects("parts/./body.png", "path_invalid", /dot segments/);
  rejects("parts//body.png", "path_invalid", /empty segment/);
  rejects("parts/body.png/", "path_invalid", /empty segment/);
  rejects(" parts/body.png", "path_invalid", /padded|space/);
  rejects("parts /body.png", "path_invalid", /space/);
  rejects("", "path_invalid", /non-empty/);
});

test("rejects separators, scheme, escapes and control characters", () => {
  rejects("parts\\body.png", "path_invalid", /must not contain "\\"/);
  rejects("C:/art/body.png", "path_invalid", /":"/);
  rejects("https://example.com/body.png", "path_invalid", /":"/);
  rejects("parts%2Fbody.png", "path_invalid", /"%"/);
  rejects("parts/body.png?cache=1", "path_invalid", /\?/);
  rejects("parts/body.png#top", "path_invalid", /#/);
  rejects("parts/bo\u0000dy.png", "path_invalid", /control/);
  rejects("parts/bo\u001fdy.png", "path_invalid", /control/);
  rejects("parts/bo\u007fdy.png", "path_invalid", /control/);
});

test("rejects paths that are not a PNG or WebP file", () => {
  rejects("parts/body.gif", "texture_extension", /\.png or \.webp/);
  rejects("parts/body.PNG", "texture_extension", /\.png or \.webp/);
  rejects("parts/body.png.exe", "texture_extension", /\.png or \.webp/);
  rejects("parts/body", "texture_extension", /\.png or \.webp/);
  rejects("parts/.png", "texture_extension", /\.png or \.webp/);
  rejects("parts/", "path_invalid", /empty segment/);
});

test("rejects paths over the length and segment bounds", () => {
  rejects("a".repeat(limits.maxPathLength + 1) + ".png", "path_invalid", /characters/);
  rejects(Array.from({ length: limits.maxPathSegments + 1 }, () => "a").join("/") + ".png",
    "path_invalid",
    /segments/,
  );
});

test("non-texture paths skip the extension rule but not the rest", () => {
  const general = { limits, what: "project path" };
  assert.equal(io.validateRelativePath("animator.ron", general), "animator.ron");
  assert.equal(io.validateRelativePath("parts/readme.txt", general), "parts/readme.txt");
  assert.throws(() => io.validateRelativePath("../animator.ron", general), {
    code: "path_invalid",
  });
});

test("validates asset ids against the schema identifier grammar", () => {
  for (const value of ["body", "_private", "A1", "orbit.body-1:x", "a".repeat(128)])
    assert.equal(io.validateAssetId(value), value);
  for (const [value, fragment] of [
    ["", /non-empty/],
    ["1body", /identifier/],
    ["-body", /identifier/],
    ["body part", /identifier/],
    ["body/png", /identifier/],
    ["a".repeat(129), /characters/],
    [42, /non-empty/],
  ])
    assert.throws(() => io.validateAssetId(value), (error) => {
      assert.equal(error.code, "asset_invalid");
      assert.match(error.message, fragment);
      return true;
    });
});

test("validates a whole textures map and rejects duplicates and case collisions", () => {
  assert.deepEqual(
    { ...io.validateTextureMap({ body: "parts/body.png" }, limits) },
    { body: "parts/body.png" },
  );
  assert.deepEqual({ ...io.validateTextureMap(null, limits) }, {});
  assert.deepEqual({ ...io.validateTextureMap({}, limits) }, {});

  assert.throws(
    () =>
      io.validateTextureMap(
        { body: "parts/body.png", head: "parts/body.png" },
        limits,
      ),
    { code: "path_duplicate" },
  );
  assert.throws(
    () =>
      io.validateTextureMap(
        { body: "parts/body.png", head: "parts/Body.png" },
        limits,
      ),
    { code: "path_case_collision" },
  );
  assert.throws(() => io.validateTextureMap([], limits), { code: "asset_invalid" });
  assert.throws(
    () => io.validateTextureMap({ "not an id": "parts/body.png" }, limits),
    { code: "asset_invalid" },
  );
});

test("default limits are positive and generous enough for an art project", () => {
  assert.deepEqual(Object.keys(limits).sort(), [
    "maxArchiveBytes",
    "maxDepth",
    "maxDocumentBytes",
    "maxEntries",
    "maxPathLength",
    "maxPathSegments",
    "maxTextureBytes",
    "maxTotalBytes",
  ]);
  for (const value of Object.values(limits)) assert.ok(value > 0);
});
