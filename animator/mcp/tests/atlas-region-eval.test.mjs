// Behaviour of the atlas suggestion evaluation against authored rectangles.
//
// The fixtures pin the classification rules on hand-counted sheets, and the
// shipped spineboy page proves the same code on a real packed sheet: 40 authored
// rectangles, 78 attachments and 42 components below the default minimum area.
// The assertions read numbers only; no image leaves the machine.

import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { test } from "node:test";

import {
  ATLAS_REGION_EVAL_FORMAT,
  ATLAS_REGION_EVAL_VERSION,
  AtlasRegionEvalError,
  authoredRectanglesFromText,
  evaluateRegionSuggestions,
  normalizeRectangles,
  recoverBelowMinArea,
  recoverySchedule,
} from "../atlas-region-eval.mjs";
import { fragmentedSheet, orientedSheet, touchingSheet } from "./atlas-region-fixtures.mjs";
import { readAlphaMask } from "../image-alpha.mjs";

const REPO = new URL("../../../", import.meta.url);

function codes(region) {
  return region.ambiguities.map((entry) => entry.code).sort();
}

function rejection(run) {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof AtlasRegionEvalError, `unexpected error ${error}`);
    return error.code;
  }
  return assert.fail("expected a rejection");
}

test("normalises an authored list by deduplicating and reading order", () => {
  const rects = normalizeRectangles([
    [10, 4, 6, 6],
    { x: 2, y: 4, width: 6, height: 6 },
    [10, 4, 6, 6],
    { x: 2, y: 2, width: 4, height: 4 },
  ]);
  assert.deepEqual(
    rects.map((rect) => [rect.x, rect.y, rect.width, rect.height]),
    [
      [2, 2, 4, 4],
      [2, 4, 6, 6],
      [10, 4, 6, 6],
    ],
  );
  assert.equal(rejection(() => normalizeRectangles("nope")), "invalid_rectangles");
  assert.equal(rejection(() => normalizeRectangles([[0, 0, 0, 4]])), "invalid_rectangles");
  assert.equal(rejection(() => normalizeRectangles([[-1, 0, 4, 4]])), "invalid_rectangles");
  assert.equal(rejection(() => normalizeRectangles([[0.5, 0, 4, 4]])), "invalid_rectangles");
});

test("reads authored rectangles out of document text", () => {
  const text = [
    "attachments: [",
    "  (id: \"a\", kind: image(region: Some((10, 4, 6, 6)))),",
    "  (id: \"b\", kind: image(region: Some((10, 4, 6, 6)))),",
    "  (id: \"c\", kind: image(region: None)),",
    "  (id: \"d\", kind: image(region: Some((2, 2, 4, 4)))),",
    "]",
  ].join("\n");
  const rects = authoredRectanglesFromText(text);
  assert.deepEqual(
    rects.map((rect) => [rect.x, rect.y, rect.width, rect.height]),
    [
      [2, 2, 4, 4],
      [10, 4, 6, 6],
    ],
  );
  assert.equal(rejection(() => authoredRectanglesFromText(null)), "invalid_rectangles");
});

test("reports a bridged pair as one merge over two authored parts", () => {
  const fixture = touchingSheet();
  const evaluation = evaluateRegionSuggestions(fixture.pixels, fixture.authored);
  assert.equal(evaluation.format, ATLAS_REGION_EVAL_FORMAT);
  assert.equal(evaluation.version, ATLAS_REGION_EVAL_VERSION);
  assert.equal(evaluation.summary.authored, 4);
  assert.equal(evaluation.summary.matched, 4);
  assert.equal(evaluation.summary.splits, 0);
  assert.equal(evaluation.summary.merges, 1);
  assert.equal(evaluation.summary.coverage, 1);
  assert.equal(evaluation.summary.undeclaredInk, 4, "the bridge is not inside an authored box");
  const merge = evaluation.proposals.find((proposal) => proposal.status === "merge");
  assert.equal(merge.authored.length, 2);
  assert.deepEqual(
    merge.authored.map((side) => side.share),
    [0.5, 0.5],
  );
  assert.deepEqual(
    merge.authored.map((side) => [side.rect.x, side.rect.y]),
    [
      [2, 2],
      [14, 2],
    ],
  );
});

test("separates a missed small part from incidental drops and an undeclared region", () => {
  const fixture = fragmentedSheet();
  const evaluation = evaluateRegionSuggestions(fixture.pixels, fixture.authored);
  assert.equal(evaluation.summary.missed, 1);
  assert.equal(evaluation.summary.missedSmallParts, 1);
  assert.equal(evaluation.summary.dropped, 3);
  assert.equal(evaluation.summary.droppedFragments, 3);
  assert.equal(evaluation.summary.droppedUndeclared, 0);
  assert.equal(evaluation.summary.droppedPixels, 24);
  assert.equal(evaluation.summary.undeclaredProposals, 1);
  assert.equal(evaluation.summary.incidentalProposals, 0);
  const dashes = evaluation.authored[0];
  assert.equal(dashes.status, "missed");
  assert.equal(dashes.missedSmallPart, true);
  assert.equal(dashes.coverage, 0);
  const cross = evaluation.authored[1];
  assert.equal(cross.status, "matched");
  assert.equal(cross.missedSmallPart, false);
  const proposal = evaluation.proposals.find((entry) => entry.id === cross.suggested.id);
  assert.equal(proposal.pixels, 29);
  const segment = evaluateRegionSuggestions(fixture.pixels, fixture.authored).authored;
  assert.ok(segment.every((entry) => ["missed", "matched"].includes(entry.status)));
  assert.equal(typeof evaluation.summary.confidenceMean, "number");
});

test("scores a padded box against its ink and names a transposed box", () => {
  const fixture = orientedSheet();
  const evaluation = evaluateRegionSuggestions(fixture.pixels, fixture.authored);
  assert.equal(evaluation.summary.matched, 2);
  assert.equal(evaluation.summary.paddedRectangles, 2);
  assert.equal(evaluation.summary.rotatedRectangles, 1);
  const padded = evaluation.authored[0];
  assert.deepEqual(padded.padding, { left: 1, top: 1, right: 1, bottom: 1 });
  assert.deepEqual(padded.inkBox, { x: 3, y: 3, width: 6, height: 6 });
  assert.equal(padded.suggested.iou, 1, "the tighter ink box is the fair target");
  assert.equal(padded.orientation, "aligned");
  const turned = evaluation.authored[1];
  assert.equal(turned.orientation, "rotated");
  assert.equal(turned.rotated.iou, 1);
  assert.ok(turned.suggested.iou < 0.5, "the upright candidate does not fit");
  assert.equal(turned.suggested.rect.width, 10);
});

test("lists every dropped component and offers a halving minimum-area ladder", () => {
  const fixture = fragmentedSheet();
  const recovery = recoverBelowMinArea(fixture.pixels, fixture.authored);
  assert.equal(recovery.baseline.dropped, 3);
  assert.equal(recovery.baseline.truncated, false);
  assert.equal(recovery.components.length, 3);
  assert.equal(recovery.fragments, 3);
  assert.equal(recovery.undeclared, 0);
  assert.equal(recovery.pixels, 24);
  assert.ok(recovery.components.every((entry) => /^rg[0-9a-f]{8}$/.test(entry.id)));
  assert.deepEqual(recovery.components.map((entry) => entry.parts.length), [1, 1, 1]);
  assert.deepEqual(recovery.ladder.map((rung) => rung.minArea), [16, 8, 4, 2, 1]);
  assert.deepEqual(recoverySchedule(1), [1]);
  const lowest = recovery.ladder[recovery.ladder.length - 1];
  assert.equal(lowest.dropped, 0);
  assert.equal(lowest.coverage, 1);
  assert.equal(lowest.missedSmallParts, 0);
  assert.ok(lowest.kept > recovery.ladder[0].kept);
  assert.equal(rejection(() => recoverySchedule(0)), "invalid_options");
});

test("refuses a result without regions", () => {
  const fixture = touchingSheet();
  assert.equal(
    rejection(() => evaluateRegionSuggestions(fixture.pixels, fixture.authored, { segmentation: {} })),
    "invalid_segmentation",
  );
  assert.equal(
    rejection(() => evaluateRegionSuggestions(fixture.pixels, fixture.authored, { matchShare: 2 })),
    "invalid_options",
  );
});

function spineboyPage(context) {
  const page = new URL("examples/spineboy/parts/spineboy.png", REPO);
  const document = new URL("examples/spineboy/animator.ron", REPO);
  let bytes;
  try {
    if (statSync(page).size < 1024) throw new Error("placeholder");
    bytes = readFileSync(page);
  } catch {
    context.skip("the spineboy page is not available in this checkout");
    return null;
  }
  return { page, document, bytes, file: readFileSync(document, "utf8") };
}

test("evaluates the shipped spineboy page against its 40 authored rectangles", (context) => {
  const page = spineboyPage(context);
  if (page === null) return;
  const mask = readAlphaMask(page.bytes, null, () => {}, 1 << 20);
  const pixels = { width: mask.width, height: mask.height, alpha: mask.coverage };
  const authored = authoredRectanglesFromText(page.file);
  assert.equal(authored.length, 40);
  const first = evaluateRegionSuggestions(pixels, authored);
  const second = evaluateRegionSuggestions(pixels, authored);
  assert.deepEqual(second.summary, first.summary);
  assert.equal(first.summary.matched, 38);
  assert.equal(first.summary.splits, 2);
  assert.equal(first.summary.merges, 0);
  assert.equal(first.summary.missed, 0);
  assert.equal(first.summary.missedSmallParts, 0);
  assert.equal(first.summary.paddedRectangles, 20);
  assert.equal(first.summary.rotatedRectangles, 0);
  assert.ok(first.summary.coverage >= 0.999, `coverage ${first.summary.coverage}`);
  assert.equal(first.summary.uncoveredPixels, 53);
  assert.equal(first.summary.declaredInk, first.summary.foreground);
  assert.equal(first.summary.dropped, 32);
  assert.equal(first.summary.droppedUnlisted, 10);
  assert.equal(first.summary.droppedTruncated, true);
  assert.equal(first.summary.confidenceMin, 0.05);
  assert.equal(first.summary.confidenceMax, 0.99);
  assert.equal(first.summary.confidenceBelowHalf, 18);
  assert.ok(
    first.summary.confidenceMin < first.summary.confidenceMean &&
      first.summary.confidenceMean < first.summary.confidenceMax,
    "the confidence aggregate spans the proposals it summarises",
  );
  const split = first.authored.filter((entry) => entry.status === "split");
  assert.deepEqual(
    split.map((entry) => [entry.rect.x, entry.rect.y, entry.rect.width, entry.rect.height]),
    [
      [2, 36, 68, 38],
      [813, 100, 125, 125],
    ],
  );
  assert.ok(split.every((entry) => entry.proposals.every((side) => Number.isFinite(side.confidence))));
  assert.equal(new Set(first.proposals.map((p) => p.id)).size, first.summary.proposals);
  context.diagnostic(
    `spineboy: ${first.summary.matched}/40 matched, ${first.summary.splits} splits, ${first.summary.merges} merges, coverage ${first.summary.coverage}`,
  );
});

test("recovers all 42 dropped spineboy components beyond the truncated list", (context) => {
  const page = spineboyPage(context);
  if (page === null) return;
  const mask = readAlphaMask(page.bytes, null, () => {}, 1 << 20);
  const pixels = { width: mask.width, height: mask.height, alpha: mask.coverage };
  const authored = authoredRectanglesFromText(page.file);
  const recovery = recoverBelowMinArea(pixels, authored);
  assert.equal(recovery.baseline.dropped, 42);
  assert.equal(recovery.baseline.listed, 32);
  assert.equal(recovery.baseline.truncated, true);
  assert.equal(recovery.components.length, 42);
  assert.equal(recovery.fragments, 42, "every drop lies inside an authored part");
  assert.equal(recovery.undeclared, 0);
  assert.equal(recovery.pixels, 100);
  assert.ok(recovery.components.every((entry) => entry.pixels <= 11));
  assert.deepEqual(recovery.ladder.map((rung) => rung.minArea), [16, 8, 4, 2, 1]);
  assert.equal(recovery.ladder[0].matched, 38);
  assert.equal(recovery.ladder[recovery.ladder.length - 1].kept, 101);
  assert.equal(recovery.ladder[recovery.ladder.length - 1].dropped, 0);
  context.diagnostic(
    `spineboy drops: ${recovery.components.length} components, ${recovery.pixels} px, all fragments`,
  );
});

test("stays free of DOM and Node imports so the browser can reuse it", () => {
  const source = readFileSync(new URL("../atlas-region-eval.mjs", import.meta.url), "utf8");
  assert.ok(!/from\s+["']node:/.test(source), "no node: import");
  assert.ok(!/\bdocument\.|\bwindow\.|\bnavigator\.|require\(/.test(source), "no DOM or CommonJS");
  const segmentation = readFileSync(new URL("../atlas-segmentation.mjs", import.meta.url), "utf8");
  assert.ok(!/from\s+["']node:/.test(segmentation), "no node: import");
});
