// Behaviour of the shared alpha segmentation used by atlas region suggestions.
//
// Every case builds its own pixels: the synthetic grids pin the rules, and the
// real spineboy page proves the same code on a shipped sheet. The module is
// pure, so the assertions read the returned proposals only and never touch a
// document, a project or a pose.

import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { test } from "node:test";

import {
  ATLAS_SEGMENTATION_FORMAT,
  ATLAS_SEGMENTATION_LIMITS,
  ATLAS_SEGMENTATION_VERSION,
  AlphaSegmentationError,
  mergeProposals,
  segmentAlpha,
  splitProposal,
} from "../atlas-segmentation.mjs";
import { readAlphaMask } from "../image-alpha.mjs";

const ID = /^rg[0-9a-f]{8}$/;
const REPO = new URL("../../../", import.meta.url);

/** One RGBA sheet with the given alpha writer. */
function sheet(width, height, paint) {
  const data = new Uint8Array(width * height * 4);
  paint((x, y, alpha) => {
    data[(y * width + x) * 4 + 3] = alpha;
  });
  return { width, height, data };
}

function fill(rect, alpha, paint) {
  for (let y = rect.y; y < rect.y + rect.height; y += 1)
    for (let x = rect.x; x < rect.x + rect.width; x += 1) paint(x, y, alpha);
}

function rectOf(region) {
  return [region.rect.x, region.rect.y, region.rect.width, region.rect.height];
}

function codes(region) {
  return region.ambiguities.map((entry) => entry.code).sort();
}

function rejection(run) {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof AlphaSegmentationError, `unexpected error ${error}`);
    return error.code;
  }
  return assert.fail("expected a rejection");
}

test("reports separate squares in reading order with stable ids", () => {
  const pixels = sheet(20, 20, (paint) => {
    fill({ x: 12, y: 12, width: 4, height: 5 }, 255, paint);
    fill({ x: 2, y: 2, width: 5, height: 5 }, 255, paint);
  });
  const first = segmentAlpha(pixels);
  const second = segmentAlpha(pixels);
  assert.equal(first.format, ATLAS_SEGMENTATION_FORMAT);
  assert.equal(first.version, ATLAS_SEGMENTATION_VERSION);
  assert.deepEqual(second, first);
  assert.equal(first.regions.length, 2);
  assert.deepEqual(first.regions.map(rectOf), [
    [2, 2, 5, 5],
    [12, 12, 4, 5],
  ]);
  assert.deepEqual(first.regions.map((region) => region.pixels), [25, 20]);
  assert.deepEqual(first.regions.map(codes), [[], []]);
  for (const region of first.regions) {
    assert.match(region.id, ID);
    assert.equal(region.manual, false);
    assert.deepEqual(region.parts, region.id === first.regions[0].id ? ["c0"] : ["c1"]);
    assert.ok(region.confidence > 0 && region.confidence <= 0.99);
    assert.equal(region.coverage, 1);
  }
  assert.notEqual(first.regions[0].id, first.regions[1].id);
  assert.deepEqual(first.stats, {
    pixels: 400,
    foreground: 45,
    partial: 0,
    background: 355,
    components: 2,
    kept: 2,
    dropped: 0,
    corrections: 0,
  });
});

test("reads RGBA, packed bytes and packed floats identically", () => {
  const width = 12;
  const height = 10;
  const rgba = sheet(width, height, (paint) => {
    fill({ x: 1, y: 1, width: 4, height: 4 }, 255, paint);
    fill({ x: 7, y: 5, width: 3, height: 3 }, 128, paint);
  });
  const packed = new Uint8Array(width * height);
  const floats = new Float32Array(width * height);
  for (let index = 0; index < width * height; index += 1) {
    packed[index] = rgba.data[index * 4 + 3];
    floats[index] = packed[index] / 255;
  }
  const fromRgba = segmentAlpha(rgba, { minArea: 1 });
  const fromPacked = segmentAlpha({ width, height, alpha: packed }, { minArea: 1 });
  const fromFloats = segmentAlpha({ width, height, alpha: floats }, { minArea: 1 });
  assert.deepEqual(fromPacked, fromRgba);
  assert.deepEqual(fromFloats, fromRgba);
  assert.deepEqual(fromRgba.regions.map(rectOf), [
    [1, 1, 4, 4],
    [7, 5, 3, 3],
  ]);
  const explicit = segmentAlpha(
    { width, height, data: rgba.data, stride: 4, alphaOffset: 3 },
    { minArea: 1 },
  );
  assert.deepEqual(explicit, fromRgba);
});

test("keeps antialiased fringe inside the shape", () => {
  const pixels = sheet(15, 15, (paint) => {
    for (let y = 2; y < 12; y += 1)
      for (let x = 2; x < 12; x += 1) {
        const dx = x - 6.5;
        const dy = y - 6.5;
        const distance = Math.sqrt(dx * dx + dy * dy);
        if (distance <= 4) paint(x, y, 255);
        else if (distance <= 5) paint(x, y, 40);
      }
  });
  const result = segmentAlpha(pixels);
  assert.equal(result.regions.length, 1);
  assert.ok(result.stats.partial > 0);
  assert.deepEqual(rectOf(result.regions[0]), [2, 2, 10, 10]);
  assert.deepEqual(codes(result.regions[0]), []);
  assert.ok(result.regions[0].pixels > 64);
  const tight = segmentAlpha(pixels, { alphaCutoff: 0.5 });
  assert.deepEqual(rectOf(tight.regions[0]), [3, 3, 8, 8]);
  assert.equal(tight.stats.partial, 0);
  assert.ok(tight.regions[0].pixels < result.regions[0].pixels);
});

test("reports fringe-only ink as faint instead of dropping it", () => {
  const pixels = sheet(10, 10, (paint) => fill({ x: 3, y: 3, width: 4, height: 4 }, 60, paint));
  const result = segmentAlpha(pixels);
  assert.equal(result.regions.length, 1);
  assert.equal(result.regions[0].solid, 0);
  assert.deepEqual(codes(result.regions[0]), ["faint"]);
  assert.ok(result.regions[0].confidence < 0.6);
});

test("reports corner contact without joining the shapes", () => {
  const pixels = sheet(12, 12, (paint) => {
    fill({ x: 1, y: 1, width: 4, height: 4 }, 255, paint);
    fill({ x: 5, y: 5, width: 4, height: 4 }, 255, paint);
  });
  const result = segmentAlpha(pixels);
  assert.equal(result.regions.length, 2);
  const [upper, lower] = result.regions;
  assert.deepEqual(codes(upper), ["diagonal_contact"]);
  assert.deepEqual(codes(lower), ["diagonal_contact"]);
  assert.deepEqual(upper.ambiguities[0].with, [lower.id]);
  assert.deepEqual(lower.ambiguities[0].with, [upper.id]);
  const joined = segmentAlpha(pixels, { connectivity: 8 });
  assert.equal(joined.regions.length, 1);
  assert.deepEqual(rectOf(joined.regions[0]), [1, 1, 8, 8]);
});

test("reports a rectangle within one pixel as adjacent", () => {
  const pixels = sheet(14, 10, (paint) => {
    fill({ x: 1, y: 2, width: 4, height: 4 }, 255, paint);
    fill({ x: 6, y: 2, width: 4, height: 4 }, 255, paint);
  });
  const result = segmentAlpha(pixels);
  assert.equal(result.regions.length, 2);
  assert.deepEqual(codes(result.regions[0]), ["adjacent"]);
  assert.deepEqual(result.regions[0].ambiguities[0].with, [result.regions[1].id]);
  // A cut can leave two proposals sharing a pixel edge; only then the stronger
  // "touching" reason replaces "adjacent".
  const bridged = sheet(20, 10, (paint) => {
    fill({ x: 2, y: 2, width: 6, height: 6 }, 255, paint);
    fill({ x: 12, y: 2, width: 6, height: 6 }, 255, paint);
    fill({ x: 8, y: 4, width: 4, height: 1 }, 255, paint);
  });
  const cut = segmentAlpha(bridged, {
    corrections: [{ kind: "split", parts: ["c0"], axis: "x", at: 10 }],
  });
  assert.deepEqual(cut.regions.map(codes), [["manual_split", "touching"], ["manual_split", "touching"]]);
});

test("reports a sparse stroke as fragmented and an edge shape as clipped", () => {
  const sparse = sheet(20, 20, (paint) => {
    for (let step = 0; step < 16; step += 1) paint(2 + step, 2 + step, 255);
  });
  const streaked = segmentAlpha(sparse, { connectivity: 8 });
  assert.equal(streaked.regions.length, 1);
  assert.deepEqual(codes(streaked.regions[0]), ["fragmented"]);
  assert.ok(streaked.regions[0].coverage < 0.15);
  assert.ok(streaked.regions[0].confidence < 0.6);

  const edge = sheet(10, 10, (paint) => fill({ x: 0, y: 3, width: 5, height: 3 }, 255, paint));
  const clipped = segmentAlpha(edge, { minArea: 1 });
  assert.deepEqual(codes(clipped.regions[0]), ["clipped"]);
  assert.ok(clipped.regions[0].confidence < 0.95);

  const line = sheet(10, 10, (paint) => fill({ x: 2, y: 2, width: 6, height: 1 }, 255, paint));
  assert.deepEqual(codes(segmentAlpha(line, { minArea: 1 }).regions[0]), ["hairline"]);
});

test("drops a speck below minArea and keeps it through accept", () => {
  const pixels = sheet(12, 8, (paint) => {
    paint(1, 1, 255);
    fill({ x: 4, y: 2, width: 4, height: 4 }, 255, paint);
  });
  const result = segmentAlpha(pixels);
  assert.equal(result.regions.length, 1);
  assert.equal(result.dropped.length, 1);
  assert.equal(result.dropped[0].pixels, 1);
  assert.equal(result.dropped[0].reason.code, "below_min_area");
  assert.deepEqual(result.dropped[0].parts, ["c0"]);
  assert.equal(result.stats.dropped, 1);

  const accepted = segmentAlpha(pixels, {
    corrections: [{ kind: "accept", parts: ["c0"] }],
  });
  assert.equal(accepted.regions.length, 2);
  const small = accepted.regions[0];
  assert.deepEqual(rectOf(small), [1, 1, 1, 1]);
  assert.equal(small.manual, true);
  assert.ok(codes(small).includes("below_min_area"));
  assert.ok(small.confidence <= 0.05 + 0.45 * 1 + 0.35 * 1 + 0.2 - 0.25);
  assert.equal(accepted.stats.dropped, 0);
});

test("rejects a proposal explicitly", () => {
  const pixels = sheet(20, 10, (paint) => {
    fill({ x: 1, y: 1, width: 4, height: 4 }, 255, paint);
    fill({ x: 12, y: 1, width: 4, height: 4 }, 255, paint);
  });
  const result = segmentAlpha(pixels);
  const rejected = segmentAlpha(pixels, {
    corrections: [{ kind: "reject", ids: [result.regions[0].id] }],
  });
  assert.deepEqual(rejected.regions.map(rectOf), [[12, 1, 4, 4]]);
  assert.equal(rejected.stats.dropped, 1);
  assert.ok(rejected.dropped.some((entry) => entry.reason.code === "manual_reject"));
  assert.deepEqual(rejected.dropped[0].parts, ["c0"]);
});

test("splits a bridged shape along a line and a rectangle", () => {
  const pixels = sheet(20, 12, (paint) => {
    fill({ x: 2, y: 2, width: 6, height: 6 }, 255, paint);
    fill({ x: 12, y: 2, width: 6, height: 6 }, 255, paint);
    fill({ x: 8, y: 4, width: 4, height: 1 }, 255, paint);
  });
  const whole = segmentAlpha(pixels);
  assert.equal(whole.regions.length, 1);
  assert.deepEqual(rectOf(whole.regions[0]), [2, 2, 16, 6]);

  const byLine = segmentAlpha(pixels, {
    corrections: [{ kind: "split", parts: ["c0"], axis: "x", at: 10 }],
  });
  assert.equal(byLine.regions.length, 2);
  assert.deepEqual(byLine.regions.map(rectOf), [
    [2, 2, 8, 6],
    [10, 2, 8, 6],
  ]);
  assert.deepEqual(byLine.regions.map((region) => region.manual), [true, true]);
  assert.ok(byLine.regions.every((region) => codes(region).includes("manual_split")));
  assert.ok(byLine.regions.every((region) => region.id !== whole.regions[0].id));

  const byRect = segmentAlpha(pixels, {
    corrections: [
      { kind: "split", ids: [whole.regions[0].id], rect: { x: 0, y: 0, width: 10, height: 12 } },
    ],
  });
  assert.deepEqual(byRect.regions.map(rectOf), [
    [2, 2, 8, 6],
    [10, 2, 8, 6],
  ]);

  const emptySide = segmentAlpha(pixels, {
    corrections: [{ kind: "split", parts: ["c0"], axis: "y", at: 0 }],
  });
  assert.equal(emptySide.regions.length, 1);
  assert.deepEqual(rectOf(emptySide.regions[0]), [2, 2, 16, 6]);
  assert.ok(emptySide.dropped.some((entry) => entry.reason.code === "split_empty"));
});

test("merges proposals into a pixel-accurate union", () => {
  const pixels = sheet(20, 12, (paint) => {
    fill({ x: 2, y: 2, width: 4, height: 4 }, 255, paint);
    fill({ x: 12, y: 2, width: 4, height: 4 }, 255, paint);
  });
  const result = segmentAlpha(pixels);
  const merged = segmentAlpha(pixels, {
    corrections: [{ kind: "merge", ids: result.regions.map((region) => region.id) }],
  });
  assert.equal(merged.regions.length, 1);
  const union = merged.regions[0];
  assert.deepEqual(rectOf(union), [2, 2, 14, 4]);
  assert.equal(union.pixels, 32);
  assert.equal(union.manual, true);
  assert.deepEqual(union.parts, ["c0", "c1"]);
  assert.deepEqual(codes(union), ["manual_merge"]);
  assert.ok(union.confidence < result.regions[0].confidence + 0.01);
  assert.deepEqual(
    segmentAlpha(pixels, {
      corrections: [{ kind: "merge", parts: ["c0", "c1"] }],
    }),
    merged,
  );

  const arithmetic = mergeProposals(result, result.regions.map((region) => region.id));
  assert.deepEqual(rectOf(arithmetic), [2, 2, 14, 4]);
  assert.equal(arithmetic.pixels, 32);
  assert.equal(arithmetic.manual, true);
  assert.ok(codes(arithmetic).includes("manual_merge"));
  assert.ok(arithmetic.confidence >= 0.05 && arithmetic.confidence <= 0.99);
});

test("splitProposal cuts a merged proposal into two proposals", () => {
  const pixels = sheet(20, 12, (paint) => {
    fill({ x: 2, y: 2, width: 4, height: 4 }, 255, paint);
    fill({ x: 12, y: 2, width: 4, height: 4 }, 255, paint);
  });
  const merged = segmentAlpha(pixels, {
    corrections: [{ kind: "merge", parts: ["c0", "c1"] }],
  });
  assert.equal(merged.regions.length, 1);
  const halves = splitProposal(pixels, merged, merged.regions[0].id, { axis: "x", at: 10 });
  assert.deepEqual(halves.map(rectOf), [
    [2, 2, 4, 4],
    [12, 2, 4, 4],
  ]);
  assert.equal(halves.reduce((sum, half) => sum + half.pixels, 0), 32);
  assert.ok(halves.every((half) => half.manual));
  assert.deepEqual(rejection(() => splitProposal(pixels, merged, "rg00000000", { axis: "x", at: 4 })), "unknown_region");
});

test("bounds proposals by maxRegions and keeps the largest", () => {
  const pixels = sheet(40, 40, (paint) => {
    fill({ x: 1, y: 1, width: 10, height: 10 }, 255, paint);
    fill({ x: 20, y: 1, width: 8, height: 8 }, 255, paint);
    fill({ x: 1, y: 20, width: 6, height: 6 }, 255, paint);
    fill({ x: 20, y: 20, width: 4, height: 4 }, 255, paint);
  });
  const result = segmentAlpha(pixels, { maxRegions: 2 });
  assert.deepEqual(result.regions.map((region) => region.pixels), [100, 64]);
  assert.equal(result.stats.kept, 2);
  assert.equal(result.stats.dropped, 2);
  assert.equal(result.dropped.filter((entry) => entry.reason.code === "region_limit").length, 2);
});

test("truncates the dropped list but still counts every drop", () => {
  const pixels = sheet(90, 4, (paint) => {
    for (let index = 0; index < 40; index += 1) paint(1 + index * 2, 1, 255);
  });
  const result = segmentAlpha(pixels);
  assert.equal(result.regions.length, 0);
  assert.equal(result.stats.dropped, 40);
  assert.equal(result.dropped.length, ATLAS_SEGMENTATION_LIMITS.maxDropped);
  assert.equal(result.droppedTruncated, true);
  assert.ok(result.dropped.every((entry) => entry.reason.code === "below_min_area"));
});

test("refuses shapes and options outside the documented bounds", () => {
  assert.equal(rejection(() => segmentAlpha({ width: 0, height: 4, alpha: new Uint8Array(0) })), "invalid_image");
  assert.equal(rejection(() => segmentAlpha({ width: 9000, height: 1, alpha: new Uint8Array(1) })), "image_too_large");
  assert.equal(
    rejection(() => segmentAlpha({ width: 10, height: 10, alpha: new Uint8Array(10) })),
    "invalid_image",
  );
  assert.equal(
    rejection(() => segmentAlpha({ width: 4, height: 4, data: new Uint8Array(16), stride: 2 })),
    "unsupported_stride",
  );
  assert.equal(
    rejection(() => segmentAlpha({ width: 4, height: 4, data: [1, 2, 3] })),
    "unsupported_data",
  );
  assert.equal(
    rejection(() => segmentAlpha({ width: 8, height: 8, alpha: new Uint8Array(64) }, { maxPixels: 32 })),
    "image_too_large",
  );
  assert.equal(
    rejection(() => segmentAlpha({ width: 4, height: 4, alpha: new Uint8Array(16) }, { alphaCutoff: 2 })),
    "invalid_options",
  );
  assert.equal(
    rejection(() =>
      segmentAlpha(
        { width: 4, height: 4, alpha: new Uint8Array(16) },
        { alphaCutoff: 0.6, solidAlpha: 0.4 },
      ),
    ),
    "invalid_options",
  );
  assert.equal(
    rejection(() => segmentAlpha({ width: 4, height: 4, alpha: new Uint8Array(16) }, { minarea: 2 })),
    "invalid_options",
  );
  assert.equal(
    rejection(() => segmentAlpha({ width: 4, height: 4, alpha: new Uint8Array(16) }, { connectivity: 6 })),
    "invalid_options",
  );
  assert.equal(
    rejection(() => segmentAlpha({ width: 4, height: 4, alpha: new Uint8Array(16) }, { corrections: {} })),
    "invalid_options",
  );
  assert.equal(
    rejection(() =>
      segmentAlpha(
        { width: 4, height: 4, alpha: new Uint8Array(16) },
        { corrections: new Array(ATLAS_SEGMENTATION_LIMITS.maxCorrections + 1).fill({ kind: "accept", parts: ["c0"] }) },
      ),
    ),
    "too_many_corrections",
  );
});

test("refuses corrections that name nothing", () => {
  const pixels = sheet(10, 10, (paint) => fill({ x: 1, y: 1, width: 4, height: 4 }, 255, paint));
  assert.equal(
    rejection(() => segmentAlpha(pixels, { corrections: [{ kind: "merge", ids: ["rg00000000"] }] })),
    "unknown_region",
  );
  assert.equal(
    rejection(() => segmentAlpha(pixels, { corrections: [{ kind: "accept", parts: ["c9"] }] })),
    "unknown_region",
  );
  assert.equal(
    rejection(() => segmentAlpha(pixels, { corrections: [{ kind: "merge", ids: [segmentAlpha(pixels).regions[0].id] }] })),
    "invalid_correction",
  );
  assert.equal(
    rejection(() => segmentAlpha(pixels, { corrections: [{ kind: "paint", parts: ["c0"] }] })),
    "invalid_correction",
  );
  assert.equal(
    rejection(() => segmentAlpha(pixels, { corrections: [{ kind: "accept" }] })),
    "invalid_correction",
  );
  assert.equal(
    rejection(() =>
      segmentAlpha(pixels, { corrections: [{ kind: "split", parts: ["c0"], axis: "z", at: 2 }] }),
    ),
    "invalid_correction",
  );
});

test("applies an explicit rectangle correction to one proposal", () => {
  const pixels = sheet(16, 16, (paint) => {
    fill({ x: 4, y: 4, width: 4, height: 4 }, 255, paint);
    fill({ x: 11, y: 11, width: 2, height: 2 }, 255, paint);
  });
  const result = segmentAlpha(pixels);
  const both = segmentAlpha(pixels, { minArea: 1 });
  const tight = result.regions[0];
  assert.deepEqual(rectOf(tight), [4, 4, 4, 4]);
  const padded = segmentAlpha(pixels, {
    corrections: [{ kind: "rect", ids: [tight.id], rect: { x: 3, y: 3, width: 6, height: 6 } }],
  });
  const widened = padded.regions.find((region) => region.manual);
  assert.deepEqual(rectOf(widened), [3, 3, 6, 6]);
  assert.equal(widened.pixels, 16);
  assert.equal(widened.coverage, 0.4444);
  assert.deepEqual(codes(widened), ["manual_rect"]);
  assert.notEqual(widened.id, tight.id);
  assert.equal(padded.stats.corrections, 1);

  const trimmed = segmentAlpha(pixels, {
    minArea: 1,
    corrections: [{ kind: "rect", parts: ["c0"], rect: { x: 5, y: 5, width: 2, height: 2 } }],
  });
  const kept = trimmed.regions.find((region) => region.manual);
  assert.deepEqual(rectOf(kept), [5, 5, 2, 2]);
  assert.equal(kept.pixels, 4);

  const empty = segmentAlpha(pixels, {
    minArea: 1,
    corrections: [{ kind: "rect", ids: [tight.id], rect: { x: 0, y: 0, width: 2, height: 2 } }],
  });
  assert.equal(empty.regions.length, 1);
  assert.deepEqual(rectOf(empty.regions[0]), [11, 11, 2, 2]);
  assert.ok(empty.dropped.some((entry) => entry.reason.code === "rect_empty"));

  assert.equal(
    rejection(() =>
      segmentAlpha(pixels, {
        corrections: [{ kind: "rect", ids: [tight.id], rect: { x: 14, y: 14, width: 4, height: 4 } }],
      }),
    ),
    "invalid_correction",
  );
  assert.equal(
    rejection(() =>
      segmentAlpha(pixels, {
        corrections: [
          {
            kind: "rect",
            ids: both.regions.map((region) => region.id),
            rect: { x: 4, y: 4, width: 4, height: 4 }
          },
        ],
      }),
    ),
    "invalid_correction",
  );
  assert.equal(
    rejection(() =>
      segmentAlpha(pixels, {
        corrections: [{ kind: "rect", parts: ["c0"], rect: { x: 4, y: 4, width: 0, height: 2 } }],
      }),
    ),
    "invalid_correction",
  );
});

test("stays free of DOM and Node imports so the browser can reuse it", () => {
  const source = readFileSync(new URL("../atlas-segmentation.mjs", import.meta.url), "utf8");
  assert.ok(!/from\s+["']node:/.test(source), "no node: import");
  assert.ok(!/\bdocument\.|\bwindow\.|\bnavigator\.|require\(/.test(source), "no DOM or CommonJS");
  assert.ok(!/^\s*import\b/m.test(source), "no imports at all");
});

test("segments the shipped spineboy page deterministically", (context) => {
  const page = new URL("../../../examples/spineboy/parts/spineboy.png", import.meta.url);
  let bytes;
  try {
    if (statSync(page).size < 1024) throw new Error("placeholder");
    bytes = readFileSync(page);
  } catch {
    context.skip("the spineboy page is not available in this checkout");
    return;
  }
  const mask = readAlphaMask(bytes, null, () => {}, 1 << 20);
  assert.equal(mask.width, 1024);
  assert.equal(mask.height, 256);
  const first = segmentAlpha({ width: mask.width, height: mask.height, alpha: mask.coverage });
  const second = segmentAlpha({ width: mask.width, height: mask.height, alpha: mask.coverage });
  assert.deepEqual(second, first);
  assert.ok(first.regions.length > 10, `expected many parts, got ${first.regions.length}`);
  assert.ok(first.regions.length < first.stats.components);
  assert.equal(first.regions.length + first.stats.dropped, first.stats.components);
  const ids = new Set(first.regions.map((region) => region.id));
  assert.equal(ids.size, first.regions.length);
  let covered = 0;
  for (const region of first.regions) {
    assert.match(region.id, ID);
    assert.ok(region.rect.width > 0 && region.rect.height > 0);
    assert.ok(region.rect.x >= 0 && region.rect.y >= 0);
    assert.ok(region.rect.x + region.rect.width <= mask.width);
    assert.ok(region.rect.y + region.rect.height <= mask.height);
    assert.ok(region.pixels >= 16 && region.pixels <= mask.width * mask.height);
    assert.ok(region.confidence >= 0.05 && region.confidence <= 0.99);
    assert.ok(region.rect.width * region.rect.height < mask.width * mask.height);
    covered += region.pixels;
  }
  assert.ok(covered <= first.stats.foreground);
  const largest = first.regions.reduce((best, region) => (region.pixels > best.pixels ? region : best));
  const halves = splitProposal(
    { width: mask.width, height: mask.height, alpha: mask.coverage },
    first,
    largest.id,
    { axis: "x", at: largest.rect.x + Math.floor(largest.rect.width / 2) },
  );
  assert.ok(halves.length >= 1 && halves.length <= 2);
  assert.equal(halves.reduce((sum, half) => sum + half.pixels, 0), largest.pixels);
  context.diagnostic(
    `page ${mask.width}x${mask.height}: ${first.regions.length} proposals, ${first.stats.dropped} drops, ${first.stats.components} components, ${first.stats.foreground} foreground pixels`,
  );
});
