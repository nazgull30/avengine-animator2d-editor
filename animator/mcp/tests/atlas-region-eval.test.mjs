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
  ATLAS_REGION_EVAL_DEFAULTS,
  ATLAS_REGION_EVAL_FORMAT,
  ATLAS_REGION_EVAL_VERSION,
  AtlasRegionEvalError,
  authoredRectanglesFromText,
  evaluateAtlasPages,
  evaluateRegionSuggestions,
  normalizeRectangles,
  recoverBelowMinArea,
  recoverySchedule,
} from "../atlas-region-eval.mjs";
import {
  fragmentedSheet,
  gridSheet,
  orientedSheet,
  pagesSheet,
  shelfSheet,
  touchingSheet,
} from "./atlas-region-fixtures.mjs";
import { readAlphaMask } from "../image-alpha.mjs";

const REPO = new URL("../../../", import.meta.url);

/** One fixture page under a different page id, pixels and authored list intact. */
function pagesCopy(page, id) {
  return {
    id,
    pixels: page.pixels,
    authored: page.authored.map((rect) => ({ ...rect })),
    corrections: [],
  };
}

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
  assert.ok(recovery.components.every((entry) => /^p1:rg[0-9a-f]{8}$/.test(entry.id)));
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

test("qualifies every identity by page and repeats shared coordinates per page", () => {
  const fixture = pagesSheet();
  const report = evaluateAtlasPages(fixture.pages, { recovery: true });
  assert.equal(report.format, ATLAS_REGION_EVAL_FORMAT);
  assert.equal(report.summary.pages, 2);
  assert.deepEqual(report.summary.pageIds, ["left", "right"]);
  assert.equal(report.summary.authored, 6);
  assert.equal(report.summary.matched, 4);
  assert.equal(report.summary.splits, 2);
  assert.equal(report.summary.merges, 1);
  assert.equal(report.summary.missed, 0);
  assert.equal(report.summary.undeclaredProposals, 1);
  assert.equal(report.summary.rectangleMatches, 2);
  assert.equal(report.summary.repeatedCoordinates, 3);
  const [left, right] = report.pages;
  assert.equal(left.evaluation.authored[0].id, "left:a1");
  assert.equal(right.evaluation.authored[0].id, "right:a1");
  assert.deepEqual(right.evaluation.authored[0].rect, left.evaluation.authored[0].rect);
  assert.ok(left.evaluation.proposals.every((proposal) => proposal.id.startsWith("left:")));
  assert.ok(right.evaluation.proposals.every((proposal) => proposal.id.startsWith("right:")));
  // The same page under a second id keeps every local hash and changes only the
  // page qualification, so a repeated coordinate cannot collide across pages.
  const copy = pagesCopy(fixture.pages[0], "left-copy");
  const mirrored = evaluateAtlasPages([fixture.pages[0], copy]);
  const local = (id) => id.replace(/^[^:]+:/, "");
  assert.deepEqual(
    mirrored.pages[1].evaluation.proposals.map((proposal) => local(proposal.id)),
    mirrored.pages[0].evaluation.proposals.map((proposal) => local(proposal.id)),
  );
  assert.notDeepEqual(
    mirrored.pages[1].evaluation.proposals.map((proposal) => proposal.id),
    mirrored.pages[0].evaluation.proposals.map((proposal) => proposal.id),
  );
  assert.deepEqual(
    mirrored.repeated.map((entry) => entry.pages.map((side) => side.id)),
    [
      ["left:a1", "left-copy:a1"],
      ["left:a2", "left-copy:a2"],
      ["left:a3", "left-copy:a3"],
    ],
  );
  assert.equal(
    new Set([...mirrored.pages[0].evaluation.proposals, ...mirrored.pages[1].evaluation.proposals]
      .map((proposal) => proposal.id)).size,
    mirrored.pages[0].evaluation.proposals.length * 2,
  );
  assert.deepEqual(
    report.repeated.map((entry) => [entry.rect.x, entry.pages.map((side) => side.id)]),
    [
      [2, ["left:a1", "right:a1"]],
      [11, ["left:a2", "right:a2"]],
      [20, ["left:a3", "right:a3"]],
    ],
  );
  assert.deepEqual(
    report.summary.perPage.map((row) => [
      row.page,
      row.matched,
      row.splits,
      row.merges,
      row.undeclaredProposals,
      row.fragments,
      row.undeclaredFragments,
      row.fragmentPixels,
    ]),
    [
      ["left", 2, 1, 0, 0, 1, 0, 4],
      ["right", 2, 1, 1, 1, 1, 0, 4],
    ],
  );
  // One filtered fragment per page: below minArea, inside an authored part, and
  // recovered one rung down the ladder.
  for (const page of report.pages) {
    assert.equal(page.recovery.filtered.fragments, 1);
    assert.equal(page.recovery.filtered.undeclared, 0);
    assert.equal(page.recovery.filtered.fragmentPixels, 4);
    assert.ok(page.recovery.components.every((entry) => entry.id.startsWith(`${page.page}:`)));
    const lowest = page.recovery.ladder[page.recovery.ladder.length - 1];
    assert.equal(lowest.coverage, 1);
    assert.equal(lowest.dropped, 0);
  }
  assert.equal(report.summary.fragments, 2);
  assert.equal(report.summary.fragmentPixels, 8);
});

test("separates pixel coverage from exact rectangle matches", () => {
  const grid = gridSheet();
  const evaluation = evaluateRegionSuggestions(grid.pixels, grid.authored);
  assert.equal(evaluation.summary.coverage, 1, "every declared pixel sits in a proposal");
  assert.equal(evaluation.summary.rectangleMatches, 6);
  assert.equal(evaluation.summary.inkBoxMatches, 6);
  assert.equal(evaluation.summary.undeclaredProposals, 1);
  assert.equal(evaluation.summary.undeclaredInk, 25);
  assert.equal(evaluation.summary.dropped, 0);
  assert.equal(evaluation.summary.ambiguousAuthored, 0);
  const left = evaluateAtlasPages(pagesSheet().pages).pages[0].evaluation;
  assert.equal(left.summary.coverage, 0.9804, "the split part keeps most of its ink");
  assert.equal(left.summary.rectangleMatches, 2, "but only two boxes are matched exactly");
  const split = left.authored[2];
  assert.equal(split.status, "split");
  assert.ok(split.ambiguities.some((item) => item.code === "bounds_differ"));
  const shelf = shelfSheet();
  const shelfReport = evaluateRegionSuggestions(shelf.pixels, shelf.authored);
  assert.equal(shelfReport.summary.coverage, 0.9878);
  assert.equal(shelfReport.summary.rectangleMatches, 3);
  assert.equal(shelfReport.summary.inkBoxMatches, 5);
  assert.equal(shelfReport.summary.merges, 1);
  assert.equal(shelfReport.summary.missed, 0);
  assert.equal(shelfReport.summary.dropped, 1);
  assert.equal(shelfReport.summary.droppedFragments, 1);
  assert.equal(shelfReport.summary.droppedPixels, 4);
  assert.equal(shelfReport.summary.undeclaredProposals, 0);
  assert.equal(shelfReport.summary.paddedRectangles, 3);
});

test("reports both quarter-turn anchorings and never infers the turn", () => {
  const fixture = orientedSheet();
  const evaluation = evaluateRegionSuggestions(fixture.pixels, fixture.authored);
  const turned = evaluation.authored[1];
  assert.equal(turned.orientation, "rotated");
  assert.deepEqual(
    turned.rotation.candidates.map((candidate) => candidate.convention),
    ["top-left", "centered"],
  );
  assert.deepEqual(turned.rotation.candidates[0].rect, { x: 20, y: 4, width: 10, height: 4 });
  assert.deepEqual(turned.rotation.candidates[1].rect, { x: 17, y: 7, width: 10, height: 4 });
  assert.equal(turned.rotation.candidates[0].iou, 1);
  assert.ok(turned.rotation.candidates[1].iou < 0.5);
  assert.equal(turned.rotation.best.convention, "top-left");
  assert.ok(turned.ambiguities.some((item) => item.code === "rotation_not_inferable"));
  assert.equal(evaluation.summary.rotatedRectangles, 1);
  assert.equal(evaluation.summary.rotatedTopLeft, 1);
  assert.equal(evaluation.summary.rotatedCentered, 0);
  assert.equal(evaluation.summary.rotatedNotInferable, 1);
  const square = evaluation.authored[0];
  assert.equal(square.rotation.best, null, "a square box has no distinct transpose");
});

test("applies explicit bound corrections and echoes what they replaced", () => {
  const fixture = touchingSheet();
  const plain = evaluateRegionSuggestions(fixture.pixels, fixture.authored);
  assert.equal(plain.summary.corrected, 0);
  assert.equal(plain.summary.merges, 1);
  const collapsed = evaluateRegionSuggestions(fixture.pixels, fixture.authored, {
    corrections: [
      {
        kind: "replace",
        targets: [
          { x: 2, y: 2, width: 10, height: 10 },
          { x: 14, y: 2, width: 10, height: 10 },
        ],
        bounds: { x: 2, y: 2, width: 22, height: 10 },
        note: "the authored list declares one bridged part as two",
      },
    ],
  });
  assert.equal(collapsed.summary.authored, 3);
  assert.equal(collapsed.summary.merges, 0);
  assert.equal(collapsed.summary.matched, 3);
  assert.equal(collapsed.summary.undeclaredInk, 0);
  assert.equal(collapsed.summary.corrected, 1);
  assert.equal(collapsed.corrections.applied, 1);
  assert.equal(
    collapsed.corrections.list[0].note,
    "the authored list declares one bridged part as two",
  );
  const union = collapsed.authored[0];
  assert.deepEqual(union.rect, { x: 2, y: 2, width: 22, height: 10 });
  assert.deepEqual(union.declared, { x: 2, y: 2, width: 10, height: 10 });
  assert.equal(union.replaced.length, 1);
  assert.deepEqual(union.replaced[0], {
    rect: { x: 14, y: 2, width: 10, height: 10 },
    previousId: "p1:a2",
  });
  assert.ok(union.ambiguities.some((item) => item.code === "manual_correction"));

  const shelf = shelfSheet();
  const clipped = evaluateRegionSuggestions(shelf.pixels, shelf.authored, {
    corrections: [
      {
        kind: "rect",
        target: { x: 40, y: 14, width: 10, height: 6 },
        bounds: { x: 40, y: 14, width: 6, height: 6 },
        note: "six pixels are visible before the page edge",
      },
    ],
  });
  const entry = clipped.authored.find((item) => item.rect.x === 40);
  assert.equal(entry.corrected, true);
  assert.deepEqual(entry.declared, { x: 40, y: 14, width: 10, height: 6 });
  assert.equal(entry.boundsMatch, true);
  assert.ok(entry.ambiguities.some((item) => item.code === "edge_clipped"));
  assert.ok(!entry.ambiguities.some((item) => item.code === "declared_outside_page"));
  assert.equal(clipped.summary.corrected, 1);

  const shrunk = evaluateRegionSuggestions(shelf.pixels, shelf.authored, {
    corrections: [
      {
        kind: "rect",
        target: { x: 30, y: 22, width: 12, height: 8 },
        bounds: { x: 38, y: 26, width: 2, height: 2 },
        note: "the declared box held one speck",
      },
    ],
  });
  assert.equal(shrunk.summary.missed, 1, "a correction changes bounds, never the minimum area");
  assert.equal(shrunk.summary.missedSmallParts, 1);

  const grid = gridSheet();
  const added = evaluateRegionSuggestions(grid.pixels, grid.authored, {
    corrections: [
      {
        kind: "add",
        bounds: { x: 32, y: 15, width: 5, height: 5 },
        note: "the undeclared block is a declared part",
      },
    ],
  });
  assert.equal(added.summary.authored, 7);
  assert.equal(added.summary.added, 1);
  assert.equal(added.summary.matched, 7);
  assert.equal(added.summary.undeclaredProposals, 0);
  assert.equal(added.summary.undeclaredInk, 0);
  assert.equal(rejection(() => evaluateRegionSuggestions(fixture.pixels, fixture.authored, {
    corrections: [
      {
        kind: "rect",
        target: { x: 99, y: 99, width: 6, height: 6 },
        bounds: { x: 0, y: 0, width: 4, height: 4 },
      },
    ],
  })), "unknown_authored");
  assert.equal(rejection(() => evaluateRegionSuggestions(fixture.pixels, fixture.authored, {
    corrections: [{ kind: "nope", bounds: { x: 0, y: 0, width: 4, height: 4 } }],
  })), "invalid_corrections");
});

test("keeps multi-page corrections scoped and refuses ambiguous pages", () => {
  const fixture = pagesSheet();
  assert.equal(rejection(() => evaluateAtlasPages([])), "invalid_pages");
  assert.equal(
    rejection(() =>
      evaluateAtlasPages([
        { id: "left", pixels: fixture.pages[0].pixels, authored: fixture.pages[0].authored },
        { id: "left", pixels: fixture.pages[1].pixels, authored: fixture.pages[1].authored },
      ]),
    ),
    "invalid_pages",
  );
  assert.equal(rejection(() => evaluateAtlasPages(fixture.pages, {
    corrections: [{ kind: "add", bounds: { x: 1, y: 1, width: 2, height: 2 } }],
  })), "invalid_corrections");
  const scoped = evaluateAtlasPages(fixture.pages, {
    corrections: [
      {
        kind: "add",
        page: "right",
        bounds: { x: 30, y: 20, width: 5, height: 5 },
        note: "the undeclared block is a declared part",
      },
    ],
  });
  assert.equal(scoped.summary.added, 1);
  assert.equal(scoped.pages[0].evaluation.summary.added, 0);
  assert.equal(scoped.pages[1].evaluation.summary.added, 1);
  assert.equal(scoped.pages[1].evaluation.summary.matched, 3);
  assert.equal(scoped.pages[1].evaluation.summary.undeclaredProposals, 0);
  assert.equal(scoped.pages[1].evaluation.summary.undeclaredInk, 6);
});

test("echoes the default thresholds so no sheet tunes them", () => {
  for (const fixture of [touchingSheet(), fragmentedSheet(), orientedSheet(), shelfSheet(), gridSheet()]) {
    const evaluation = evaluateRegionSuggestions(fixture.pixels, fixture.authored);
    assert.deepEqual({ ...evaluation.settings }, { ...ATLAS_REGION_EVAL_DEFAULTS, minArea: 16 });
  }
  const pages = evaluateAtlasPages(pagesSheet().pages);
  assert.deepEqual({ ...pages.settings }, { ...ATLAS_REGION_EVAL_DEFAULTS, minArea: 16 });
  assert.equal(pages.summary.fragments, null, "recovery is opt-in");
  assert.equal(pages.summary.minArea, 16);
});

test("names the two shipped split parts by page-qualified authored id", (context) => {
  const page = spineboyPage(context);
  if (page === null) return;
  const mask = readAlphaMask(page.bytes, null, () => {}, 1 << 20);
  const pixels = { width: mask.width, height: mask.height, alpha: mask.coverage };
  const authored = authoredRectanglesFromText(page.file);
  const evaluation = evaluateRegionSuggestions(pixels, authored, { pageId: "spineboy" });
  const split = evaluation.authored.filter((entry) => entry.status === "split");
  assert.deepEqual(
    split.map((entry) => entry.id),
    ["spineboy:a18", "spineboy:a35"],
  );
  const debris = split[0];
  assert.deepEqual(
    [debris.rect.x, debris.rect.y, debris.rect.width, debris.rect.height],
    [2, 36, 68, 38],
  );
  assert.ok(debris.ambiguities.some((item) => item.code === "bounds_differ"));
  assert.ok(!debris.ambiguities.some((item) => item.code === "low_confidence_split"));
  const ring = split[1];
  assert.deepEqual(
    [ring.rect.x, ring.rect.y, ring.rect.width, ring.rect.height],
    [813, 100, 125, 125],
  );
  assert.ok(ring.ambiguities.some((item) => item.code === "low_confidence_split"));
  assert.equal(ring.rotation.best, null, "a square part has no transposed footprint");
  assert.ok(
    evaluation.proposals.every((proposal) => proposal.id.startsWith("spineboy:")),
  );
  assert.equal(evaluation.page.id, "spineboy");
  context.diagnostic(`spineboy splits: ${split.map((entry) => entry.id).join(", ")}`);
});

test("stays free of DOM and Node imports so the browser can reuse it", () => {
  const source = readFileSync(new URL("../atlas-region-eval.mjs", import.meta.url), "utf8");
  assert.ok(!/from\s+["']node:/.test(source), "no node: import");
  assert.ok(!/\bdocument\.|\bwindow\.|\bnavigator\.|require\(/.test(source), "no DOM or CommonJS");
  const segmentation = readFileSync(new URL("../atlas-segmentation.mjs", import.meta.url), "utf8");
  assert.ok(!/from\s+["']node:/.test(segmentation), "no node: import");
});
