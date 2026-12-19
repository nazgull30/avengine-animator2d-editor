// Labelled diagnostic sheets and text receipts for atlas region suggestions.
//
// This script is a review aid, not a check. It decodes the shipped spineboy page
// and the deterministic fixtures, runs the blind segmentation once, compares it
// with the authored rectangles read from the example project, and writes PNGs
// that a reviewer can open: authored boxes, suggested boxes and an evaluation
// overlay where green is matched, amber is a split, red is missed and magenta
// marks a dropped component. Every sheet carries readable chips from the bundled
// 5x7 font, so a rectangle named in the receipt is findable in the picture.
//
// Nothing here sends an image to a model: the script writes files under the
// output directory and prints the summary it wrote. The authored rectangle list
// is evaluation input only; the segmentation never sees it.
//
// Usage: node animator/mcp/tests/atlas-region-sheets.mjs [output directory]

import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { decodePng, encodePng, labelGeometry, paintChips } from "../image-labels.mjs";
import { readAlphaMask } from "../image-alpha.mjs";
import {
  authoredRectanglesFromText,
  evaluateAtlasPages,
  evaluateRegionSuggestions,
  recoverBelowMinArea,
} from "../atlas-region-eval.mjs";
import { segmentAlpha } from "../atlas-segmentation.mjs";
import { pagesSheet, regionFixtures } from "./atlas-region-fixtures.mjs";

const REPO = new URL("../../../", import.meta.url);
const OUT = process.argv[2] ?? fileURLToPath(new URL("runs/atlas-suggestions", REPO));

/** Outline colours, one meaning each. */
const COLOUR = Object.freeze({
  authored: [72, 214, 128],
  matched: [96, 200, 255],
  split: [255, 190, 64],
  missed: [255, 88, 88],
  dropped: [255, 64, 208],
  undeclared: [196, 140, 255],
  background: [54, 54, 60],
  alternate: [70, 70, 78],
});
const INK_WHITE = [255, 255, 255];

function image(width, height) {
  return { width, height, pixels: Buffer.alloc(width * height * 4) };
}

function blank(width, height) {
  const canvas = image(width, height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const colour = ((x >> 3) + (y >> 3)) % 2 === 0 ? COLOUR.background : COLOUR.alternate;
      const at = (y * width + x) * 4;
      canvas.pixels[at] = colour[0];
      canvas.pixels[at + 1] = colour[1];
      canvas.pixels[at + 2] = colour[2];
      canvas.pixels[at + 3] = 255;
    }
  }
  return canvas;
}

function plot(canvas, x, y, colour) {
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return;
  const at = (y * canvas.width + x) * 4;
  canvas.pixels[at] = colour[0];
  canvas.pixels[at + 1] = colour[1];
  canvas.pixels[at + 2] = colour[2];
  canvas.pixels[at + 3] = 255;
}

/** Draw a whole-pixel outline, scaled, clamped to the canvas. */
function outline(canvas, rect, colour, scale = 1) {
  const x0 = rect.x * scale;
  const y0 = rect.y * scale;
  const x1 = (rect.x + rect.width) * scale - 1;
  const y1 = (rect.y + rect.height) * scale - 1;
  for (let x = x0; x <= x1; x += 1) {
    plot(canvas, x, y0, colour);
    plot(canvas, x, y1, colour);
  }
  for (let y = y0; y <= y1; y += 1) {
    plot(canvas, x0, y, colour);
    plot(canvas, x1, y, colour);
  }
}

/** Copy one decoded RGBA page into a canvas, alpha-composited, at a whole scale. */
function compose(canvas, source, scale = 1) {
  for (let y = 0; y < source.height; y += 1) {
    for (let x = 0; x < source.width; x += 1) {
      const at = (y * source.width + x) * 4;
      const alpha = source.pixels[at + 3] / 255;
      if (alpha === 0) continue;
      for (let dy = 0; dy < scale; dy += 1) {
        for (let dx = 0; dx < scale; dx += 1) {
          const tx = x * scale + dx;
          const ty = y * scale + dy;
          if (tx >= canvas.width || ty >= canvas.height) continue;
          const to = (ty * canvas.width + tx) * 4;
          for (let channel = 0; channel < 3; channel += 1)
            canvas.pixels[to + channel] = Math.round(
              source.pixels[at + channel] * alpha + canvas.pixels[to + channel] * (1 - alpha),
            );
        }
      }
    }
  }
}

function chipGeometry(maxChars, lines = 1) {
  return labelGeometry({ cell_width: 128, cell_height: 32, max_chars: maxChars, line_count: lines });
}

/** Paint one label at a rectangle, kept inside the canvas. */
function label(canvas, geometry, rect, lines) {
  const width = geometry.chip_width;
  const height = geometry.chip_height;
  const x = Math.max(0, Math.min(canvas.width - width, rect.x));
  const y = Math.max(0, Math.min(canvas.height - height, rect.y));
  paintChips(canvas, [{ rect: { x, y, width, height }, geometry, lines, ink: INK_WHITE }]);
}

function write(name, canvas) {
  const file = `${OUT}/${name}`;
  writeFileSync(file, encodePng(canvas));
  return file;
}

function rectLabel(index, prefix, rect) {
  return `${prefix}${String(index + 1).padStart(2, "0")} ${rect.width}x${rect.height}`;
}

function readPage() {
  const file = new URL("examples/spineboy/parts/spineboy.png", REPO);
  if (statSync(file).size < 1024) throw new Error("the spineboy page is a Git LFS placeholder");
  const bytes = readFileSync(file);
  return {
    bytes,
    authored: readFileSync(new URL("examples/spineboy/animator.ron", REPO), "utf8"),
  };
}

function writeSpineboySheets(receipt) {
  const page = readPage();
  const mask = readAlphaMask(page.bytes, null, () => {}, 1 << 20);
  const pixels = { width: mask.width, height: mask.height, alpha: mask.coverage };
  const authored = authoredRectanglesFromText(page.authored);
  const segmentation = segmentAlpha(pixels);
  const evaluation = evaluateRegionSuggestions(pixels, authored, { segmentation });
  const recovery = recoverBelowMinArea(pixels, authored);
  const source = decodePng(page.bytes);
  const scale = 2;
  const width = source.width * scale;
  const height = source.height * scale;
  const geometry = chipGeometry(13);

  const authoredSheet = blank(width, height);
  compose(authoredSheet, source, scale);
  authored.forEach((rect, index) => {
    outline(authoredSheet, rect, COLOUR.authored, scale);
    label(authoredSheet, geometry, { x: rect.x * scale, y: rect.y * scale }, [
      rectLabel(index, "A", rect),
    ]);
  });
  receipt.sheets.push(write("spineboy-authored.png", authoredSheet));

  const suggestedSheet = blank(width, height);
  compose(suggestedSheet, source, scale);
  const proposals = evaluation.proposals;
  proposals.forEach((proposal, index) => {
    const colour =
      proposal.status === "merge"
        ? COLOUR.split
        : proposal.status === "incidental" || proposal.status === "undeclared"
          ? COLOUR.undeclared
          : COLOUR.matched;
    outline(suggestedSheet, proposal.rect, colour, scale);
    label(suggestedSheet, geometry, { x: proposal.rect.x * scale, y: proposal.rect.y * scale }, [
      `${String(index + 1).padStart(2, "0")} ${proposal.confidence.toFixed(2)}`,
    ]);
  });
  receipt.sheets.push(write("spineboy-suggested.png", suggestedSheet));

  const coverageSheet = blank(width, height);
  compose(coverageSheet, source, scale);
  evaluation.authored.forEach((entry, index) => {
    const colour =
      entry.status === "split"
        ? COLOUR.split
        : entry.status === "missed"
          ? COLOUR.missed
          : COLOUR.authored;
    outline(coverageSheet, entry.rect, colour, scale);
    label(coverageSheet, geometry, { x: entry.rect.x * scale, y: entry.rect.y * scale }, [
      `${rectLabel(index, "A", entry.rect)} ${entry.status}`.slice(0, 13),
    ]);
  });
  for (const drop of segmentation.dropped) {
    outline(coverageSheet, drop.rect, COLOUR.dropped, scale);
    for (let step = 0; step < 3; step += 1)
      plot(coverageSheet, drop.rect.x * scale + step, drop.rect.y * scale + step, COLOUR.dropped);
  }
  receipt.sheets.push(write("spineboy-coverage.png", coverageSheet));

  receipt.spineboy = {
    page: `${mask.width}x${mask.height}`,
    authored: authored.length,
    summary: evaluation.summary,
    splits: evaluation.authored
      .filter((entry) => entry.status === "split")
      .map((entry) => ({ rect: entry.rect, coverage: entry.coverage, proposals: entry.proposals })),
    missed: evaluation.authored
      .filter((entry) => entry.status === "missed" || entry.missedSmallPart)
      .map((entry) => ({
        rect: entry.rect,
        inkPixels: entry.inkPixels,
        uncoveredPixels: entry.uncoveredPixels,
        missedSmallPart: entry.missedSmallPart,
      })),
    confidence: {
      min: evaluation.summary.confidenceMin,
      mean: evaluation.summary.confidenceMean,
      max: evaluation.summary.confidenceMax,
      belowHalf: evaluation.summary.confidenceBelowHalf,
      splitSides: evaluation.authored
        .filter((entry) => entry.status === "split")
        .flatMap((entry) => entry.proposals.map((side) => side.confidence)),
    },
    padded: evaluation.authored
      .filter((entry) => entry.padding !== null)
      .map((entry) => ({ rect: entry.rect, inkBox: entry.inkBox, padding: entry.padding }))
      .slice(0, 8),
    droppedListed: segmentation.dropped.length,
    recovery: {
      baseline: recovery.baseline,
      components: recovery.components.length,
      fragments: recovery.fragments,
      undeclared: recovery.undeclared,
      pixels: recovery.pixels,
      ladder: recovery.ladder,
      smallest: recovery.components.slice(-8),
    },
  };
}

function writeFixtureSheets(receipt) {
  const scale = 8;
  const geometry = chipGeometry(12);
  for (const fixture of regionFixtures()) {
    const evaluation = evaluateRegionSuggestions(fixture.pixels, fixture.authored);
    const canvas = blank(fixture.pixels.width * scale, fixture.pixels.height * scale);
    // Paint the fixture ink itself, so the reader sees what the pass saw.
    for (let y = 0; y < fixture.pixels.height; y += 1) {
      for (let x = 0; x < fixture.pixels.width; x += 1) {
        if (fixture.pixels.alpha[y * fixture.pixels.width + x] < 13) continue;
        for (let dy = 0; dy < scale; dy += 1)
          for (let dx = 0; dx < scale; dx += 1)
            plot(canvas, x * scale + dx, y * scale + dy, [210, 210, 216]);
      }
    }
    fixture.authored.forEach((rect, index) => {
      outline(canvas, rect, COLOUR.authored, scale);
      label(canvas, geometry, { x: rect.x * scale, y: rect.y * scale }, [rectLabel(index, "A", rect)]);
    });
    evaluation.proposals.forEach((proposal, index) => {
      const colour = proposal.status === "owned" ? COLOUR.matched : COLOUR.undeclared;
      outline(canvas, proposal.rect, colour, scale);
      label(canvas, geometry, { x: proposal.rect.x * scale, y: (proposal.rect.y + 4) * scale }, [
        rectLabel(index, "P", proposal.rect),
      ]);
    });
    receipt.sheets.push(write(`fixture-${fixture.name}.png`, canvas));
    receipt.fixtures.push({ name: fixture.name, summary: evaluation.summary });
  }
}

/**
 * Two pages with the same authored coordinates, each painted with its own
 * classification and one row per page in the receipt.
 */
function writePagesSheets(receipt) {
  const fixture = pagesSheet();
  const report = evaluateAtlasPages(fixture.pages, { recovery: true });
  const scale = 8;
  const geometry = chipGeometry(10);
  for (const page of fixture.pages) {
    const entry = report.pages.find((candidate) => candidate.page === page.id);
    const canvas = blank(page.pixels.width * scale, page.pixels.height * scale);
    for (let y = 0; y < page.pixels.height; y += 1) {
      for (let x = 0; x < page.pixels.width; x += 1) {
        if (page.pixels.alpha[y * page.pixels.width + x] < 13) continue;
        for (let dy = 0; dy < scale; dy += 1)
          for (let dx = 0; dx < scale; dx += 1)
            plot(canvas, x * scale + dx, y * scale + dy, [210, 210, 216]);
      }
    }
    entry.evaluation.authored.forEach((part, index) => {
      const colour =
        part.status === "split"
          ? COLOUR.split
          : part.status === "missed"
            ? COLOUR.missed
            : COLOUR.authored;
      outline(canvas, part.rect, colour, scale);
      label(canvas, geometry, { x: part.rect.x * scale, y: part.rect.y * scale }, [
        rectLabel(index, "A", part.rect),
      ]);
    });
    entry.evaluation.proposals.forEach((proposal, index) => {
      const colour =
        proposal.status === "merge"
          ? COLOUR.split
          : proposal.status === "owned"
            ? COLOUR.matched
            : COLOUR.undeclared;
      outline(canvas, proposal.rect, colour, scale);
      label(canvas, geometry, { x: proposal.rect.x * scale, y: (proposal.rect.y + 4) * scale }, [
        rectLabel(index, "P", proposal.rect),
      ]);
    });
    receipt.sheets.push(write(`fixture-pages-${page.id}.png`, canvas));
    receipt.pageReports.push({
      page: page.id,
      size: `${entry.evaluation.page.width}x${entry.evaluation.page.height}`,
      summary: entry.evaluation.summary,
      filtered: entry.recovery.filtered,
      baseline: entry.recovery.baseline,
    });
  }
  receipt.pages = { summary: report.summary, repeated: report.repeated };
}

function writeReceipt(receipt) {
  const summary = {
    title: "Atlas region suggestion diagnostics",
    note: "Blind alpha suggestions compared with authored rectangles for review only; no image was sent to a model.",
    sheets: receipt.sheets.map((file) => file.replace(`${OUT}/`, "")),
    spineboy: receipt.spineboy,
    fixtures: receipt.fixtures,
    pages: receipt.pages,
    pageReports: receipt.pageReports,
  };
  writeFileSync(`${OUT}/summary.json`, `${JSON.stringify(summary, null, 2)}\n`);
  const lines = [
    "# Atlas region suggestion diagnostics",
    "",
    "Blind alpha suggestions compared with authored rectangles for review only.",
    "The authored list is evaluation input; the segmentation never sees it.",
    "",
    "## Sheets",
    "",
    ...summary.sheets.map((name) => `- \`${name}\``),
    "",
    "## Spineboy",
    "",
    `Page ${receipt.spineboy.page}, ${receipt.spineboy.authored} authored rectangles.`,
    "",
    "| Metric | Value |",
    "| --- | --- |",
    ...Object.entries(receipt.spineboy.summary).map(([key, value]) => `| ${key} | ${value} |`),
    "",
    "### Split authored parts",
    "",
    ...receipt.spineboy.splits.map(
      (entry) =>
        `- \`${entry.rect.x},${entry.rect.y},${entry.rect.width},${entry.rect.height}\`: ${entry.proposals
          .map((side) => `${side.share} share at ${side.confidence} confidence`)
          .join(", ")}`,
    ),
    "",
    "### Missed authored parts",
    "",
    ...(receipt.spineboy.missed.length === 0
      ? ["None: every authored part keeps ink in a kept proposal."]
      : receipt.spineboy.missed.map(
          (entry) =>
            `- \`${entry.rect.x},${entry.rect.y},${entry.rect.width},${entry.rect.height}\`: ${entry.uncoveredPixels} of ${entry.inkPixels} px uncovered${entry.missedSmallPart ? ", a missed small part" : ""}`,
        )),
    "",
    "### Minimum-area recovery",
    "",
    "| minArea | kept | dropped | matched | splits | merges | coverage | confidence |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...receipt.spineboy.recovery.ladder.map(
      (rung) =>
        `| ${rung.minArea} | ${rung.kept} | ${rung.dropped} | ${rung.matched} | ${rung.splits} | ${rung.merges} | ${rung.coverage} | ${rung.confidenceMean} |`,
    ),
    "",
    "### Confidence",
    "",
    `Proposal confidence ranges ${receipt.spineboy.confidence.min} to ${receipt.spineboy.confidence.max} with a mean of ${receipt.spineboy.confidence.mean}; ${receipt.spineboy.confidence.belowHalf} proposals sit below 0.5.`,
    "",
    `Beyond the listed ${receipt.spineboy.recovery.baseline.listed} drops: ${receipt.spineboy.recovery.components} components, ${receipt.spineboy.recovery.pixels} px, ${receipt.spineboy.recovery.fragments} inside an authored part and ${receipt.spineboy.recovery.undeclared} undeclared.`,
    "",
    "## Fixtures",
    "",
    ...receipt.fixtures.map(
      (fixture) =>
        `- \`${fixture.name}\`: ${fixture.summary.matched} matched, ${fixture.summary.splits} splits, ${fixture.summary.merges} merges, ${fixture.summary.missedSmallParts} missed small parts, ${fixture.summary.droppedFragments} incidental drops, ${fixture.summary.undeclaredProposals} undeclared proposals.`,
    ),
    "",
    "## Pages",
    "",
    `${receipt.pages.summary.pages} pages with repeated authored coordinates: ${receipt.pages.summary.authored} authored rectangles, ${receipt.pages.summary.matched} matched, ${receipt.pages.summary.splits} splits, ${receipt.pages.summary.merges} merges, ${receipt.pages.summary.missed} missed, ${receipt.pages.summary.undeclaredProposals} false positives and ${receipt.pages.summary.fragments} filtered fragments at ${receipt.pages.summary.fragmentPixels} px.`,
    "",
    "| page | authored | matched | missed | splits (oversegmentation) | merges | false positives | filtered fragments | undeclared fragments | coverage |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...receipt.pageReports.map(
      (row) =>
        `| ${row.page} | ${row.summary.authored} | ${row.summary.matched} | ${row.summary.missed} | ${row.summary.splits} | ${row.summary.merges} | ${row.summary.undeclaredProposals} | ${row.filtered.fragments} | ${row.filtered.undeclared} | ${row.summary.coverage} |`,
    ),
    "",
    "### Repeated coordinates",
    "",
    ...receipt.pages.repeated.map(
      (entry) =>
        `- \`${entry.rect.x},${entry.rect.y},${entry.rect.width},${entry.rect.height}\`: ${entry.pages
          .map((side) => `${side.id} ${side.status}`)
          .join(", ")}`,
    ),
    "",
  ];
  writeFileSync(`${OUT}/summary.md`, `${lines.join("\n")}`);
}

function main() {
  mkdirSync(OUT, { recursive: true });
  const receipt = { sheets: [], fixtures: [], pageReports: [] };
  writeSpineboySheets(receipt);
  writeFixtureSheets(receipt);
  writePagesSheets(receipt);
  writeReceipt(receipt);
  const { summary } = receipt.spineboy;
  process.stdout.write(
    [
      `sheets: ${receipt.sheets.length} under ${OUT}`,
      `spineboy: ${summary.matched}/${summary.authored} matched, ${summary.splits} splits, ${summary.merges} merges, ${summary.missedSmallParts} missed small parts, coverage ${summary.coverage}`,
      `drops: ${receipt.spineboy.recovery.components} components, ${receipt.spineboy.recovery.pixels} px, ${receipt.spineboy.recovery.fragments} fragments, ${receipt.spineboy.recovery.undeclared} undeclared`,
      `confidence: ${summary.confidenceMin}..${summary.confidenceMax}, mean ${summary.confidenceMean}, ${summary.confidenceBelowHalf} below 0.5`,
      `pages: ${receipt.pages.summary.matched} matched, ${receipt.pages.summary.splits} splits, ${receipt.pages.summary.merges} merges, ${receipt.pages.summary.undeclaredProposals} false positives, ${receipt.pages.summary.fragments} filtered fragments`,
      "",
    ].join("\n"),
  );
}

main();
