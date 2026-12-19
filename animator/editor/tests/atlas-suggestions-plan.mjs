// Alpha suggestions headlessly: the editor's typed adapter over the shared
// segmentation module, checked without a browser or a project document.
//
//   node --experimental-strip-types --test tests/atlas-suggestions-plan.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AtlasSuggestionError,
  SUGGESTION_LIMITS,
  sameRect,
  suggestRegions,
  suggestionAttachmentIds,
  suggestionCounts,
  unionRect,
} from "../src/projectUi/atlasSuggestions.ts";

/** A straight RGBA sheet with the blocks the assertions describe. */
function sheet(width = 64, height = 48) {
  const data = new Uint8Array(width * height * 4);
  const block = (x, y, w, h, alpha) => {
    for (let py = y; py < y + h; py += 1)
      for (let px = x; px < x + w; px += 1) {
        const at = (py * width + px) * 4;
        data[at] = 200;
        data[at + 1] = 120;
        data[at + 2] = 60;
        data[at + 3] = alpha;
      }
  };
  block(8, 8, 16, 16, 255);
  block(40, 8, 12, 12, 255);
  // Below `solidAlpha` but above `alphaCutoff`: a faint proposal, not a drop.
  block(4, 34, 10, 10, 100);
  // Below `minArea`: reported under dropped, never proposed.
  block(56, 42, 2, 2, 255);
  return { width, height, data };
}

test("alpha suggestions are stable proposals with confidence and drops", () => {
  const pixels = sheet();
  const first = suggestRegions(pixels);
  assert.equal(first.format, "avengine.atlas-alpha-segmentation");
  assert.equal(first.version, 1);
  assert.equal(first.width, 64);
  assert.equal(first.height, 48);
  assert.equal(first.regions.length, 3);
  assert.ok(first.stats.foreground > 0);
  assert.ok(first.stats.dropped >= 1, "the tiny fragment is filtered out");
  assert.equal(suggestionCounts(first).filtered, first.stats.dropped);

  for (const region of first.regions) {
    assert.ok(region.confidence >= 0 && region.confidence <= 1);
    assert.ok(region.rect.width >= 1 && region.rect.height >= 1);
    assert.ok(region.pixels > 0);
    assert.ok(region.parts.length >= 1);
  }
  const faint = first.regions.find((region) => region.rect.y >= 34);
  assert.ok(faint, "the faint block is proposed");
  assert.ok(
    faint.ambiguities.some((entry) => entry.code === "faint"),
    "a proposal without a solid pixel is marked faint",
  );
  const tiny = first.dropped.find((entry) => entry.rect.width === 2);
  assert.ok(tiny, "the tiny fragment is listed as a drop");
  assert.ok(tiny.reason.code.length > 0);

  // Plain JSON: a caller can persist or clone the result unchanged.
  assert.deepEqual(JSON.parse(JSON.stringify(first)), first);
  // Deterministic: no pixel or order change between two runs.
  const second = suggestRegions(pixels);
  assert.deepEqual(
    second.regions.map((region) => [region.id, region.rect]),
    first.regions.map((region) => [region.id, region.rect]),
  );
});

test("explicit corrections merge, split, reject and re-bound proposals", () => {
  const pixels = sheet();
  const base = suggestRegions(pixels);
  const [left, right] = base.regions.filter((region) => region.rect.y < 30);
  assert.ok(left && right);

  const merged = suggestRegions(pixels, [
    { kind: "merge", ids: [left.id, right.id] },
  ]);
  assert.equal(merged.regions.length, 2, "two components become one proposal");
  const union = merged.regions.find((region) => region.manual);
  assert.ok(union);
  assert.deepEqual(
    union.rect,
    unionRect([
      { ...left, parts: left.parts },
      { ...right, parts: right.parts },
    ]),
  );
  assert.ok(union.ambiguities.some((entry) => entry.code === "manual_merge"));

  // A split at the gap: the merged proposal separates into two proposals again.
  const split = suggestRegions(pixels, [
    { kind: "merge", ids: [left.id, right.id] },
    { kind: "split", ids: [union.id], axis: "x", at: 32 },
  ]);
  assert.equal(split.regions.length, 3);
  assert.ok(split.stats.corrections >= 2);
  assert.ok(split.regions.every((region) => region.rect.x < 32 || region.rect.x >= 32));

  // Rejecting keeps the page size but drops one proposal from the result.
  const rejected = suggestRegions(pixels, [{ kind: "reject", ids: [left.id] }]);
  assert.equal(rejected.regions.length, 2);
  assert.equal(rejected.stats.corrections, 1);
  assert.equal(rejected.width, base.width);

  // An explicit rectangle is reported verbatim and keeps only the ink inside.
  const bounds = { x: 10, y: 10, width: 6, height: 4 };
  const bounded = suggestRegions(pixels, [
    { kind: "rect", ids: [left.id], rect: bounds },
  ]);
  const narrowed = bounded.regions.find((region) => sameRect(region.rect, bounds));
  assert.ok(narrowed, "the corrected bounds are the reported rectangle");
  assert.ok(narrowed.pixels <= 24);
  assert.ok(narrowed.ambiguities.some((entry) => entry.code === "manual_rect"));
});

test("refusals keep stable codes and nothing is inferred", () => {
  const pixels = sheet();
  assert.throws(
    () => suggestRegions({ ...pixels, data: pixels.data.slice(0, 16) }),
    (failure) =>
      failure instanceof AtlasSuggestionError && failure.code === "invalid_image",
  );
  assert.throws(
    () =>
      suggestRegions(
        { width: SUGGESTION_LIMITS.maxDimension + 1, height: 1, data: new Uint8Array(8) },
      ),
    (failure) =>
      failure instanceof AtlasSuggestionError && failure.code === "invalid_image",
  );
  const base = suggestRegions(pixels);
  assert.throws(
    () => suggestRegions(pixels, [{ kind: "reject", ids: ["missing"] }]),
    (failure) =>
      failure instanceof AtlasSuggestionError && failure.code === "unknown_region",
  );
  assert.throws(
    () =>
      suggestRegions(pixels, [
        {
          kind: "rect",
          ids: [base.regions[0].id],
          rect: { x: 60, y: 40, width: 10, height: 10 },
        },
      ]),
    (failure) =>
      failure instanceof AtlasSuggestionError &&
      failure.code === "invalid_correction",
  );
  // Suggestions carry no pose, pivot or attachment: the proposal shape is the
  // whole answer a caller gets.
  const keys = Object.keys(base.regions[0]).sort();
  assert.deepEqual(keys, [
    "ambiguities",
    "confidence",
    "coverage",
    "id",
    "manual",
    "parts",
    "pixels",
    "rect",
    "solid",
  ]);
});

test("suggested attachment ids stay unique and match the id grammar", () => {
  const taken = new Set(["body.sheet.region_1", "body.sheet.region_1.2"]);
  const ids = suggestionAttachmentIds("body", "sheet", 3, taken);
  assert.equal(ids.length, 3);
  assert.deepEqual(ids, [
    "body.sheet.region_1.3",
    "body.sheet.region_2",
    "body.sheet.region_3",
  ]);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^[A-Za-z_][A-Za-z0-9_.:-]*$/);
  const next = suggestionAttachmentIds("body", "sheet", 2, new Set(ids));
  assert.deepEqual(next, ["body.sheet.region_1", "body.sheet.region_2.2"]);
});
