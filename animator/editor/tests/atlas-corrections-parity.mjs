// The same correction sequence through the independent standalone MCP server.
//
// The browser test proves the editor applies one corrected 18 x 14 crop. This
// headless check replays the identical page and correction order through
// `animator_atlas { operation: "suggest" }` over the shipped stdio server, so
// the geometry the editor wrote can be compared with a caller that never opens
// a document: two proposals, one re-bounded to 18 x 14, the other split at page
// pixel 47, the halves merged and then rejected. The reply is text only and the
// page bytes stay untouched.
//
// Run with: node --test animator/editor/tests/atlas-corrections-parity.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { encodePng } from "../../mcp/image-labels.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const server = resolve(here, "../../mcp/server.mjs");

const width = 64;
const height = 48;

/** One blank RGBA sheet of the correction page. */
function blank() {
  return { width, height, pixels: Buffer.alloc(width * height * 4) };
}

/** Paint one rectangle with an exact RGBA colour. */
function paint(image, x, y, rectWidth, rectHeight, [r, g, b, a]) {
  for (let row = y; row < y + rectHeight; row += 1) {
    for (let col = x; col < x + rectWidth; col += 1) {
      const at = (row * image.width + col) * 4;
      image.pixels[at] = r;
      image.pixels[at + 1] = g;
      image.pixels[at + 2] = b;
      image.pixels[at + 3] = a;
    }
  }
}

/** The page the editor fixture paints: two proposals and one filtered fragment. */
function correctionPage() {
  const image = blank();
  paint(image, 8, 8, 20, 14, [210, 40, 60, 255]);
  // The faint block: above the alpha cutoff, below the solid threshold.
  paint(image, 40, 6, 14, 14, [30, 190, 120, 107]);
  paint(image, 58, 40, 2, 2, [240, 220, 80, 255]);
  return image;
}

let root;
let sheetPath;
let sheetBefore;

/** One `suggest` call through a fresh stdio server process. */
function suggest(corrections) {
  const request = {
    jsonrpc: "2.0",
    id: 0,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "atlas-corrections-parity", version: "1" },
    },
  };
  const call = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "animator_atlas",
      arguments: {
        operation: "suggest",
        path: "atlas/page.json",
        ...(corrections.length ? { corrections } : {}),
      },
    },
  });
  const env = { ...process.env, AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root };
  delete env.AVENGINE_ANIMATOR_MCP_BRIDGE;
  const result = spawnSync(process.execPath, [server], {
    input: `${JSON.stringify(request)}\n${call}\n`,
    encoding: "utf8",
    env,
    timeout: 120_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr);
  const reply = result.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find((message) => message.id === 1);
  assert.ok(reply?.result, `no suggest reply: ${result.stdout}`);
  assert.equal(reply.result.isError, false, JSON.stringify(reply.result));
  return JSON.parse(reply.result.content[0].text);
}

/** The rectangle text a suggestion row reports. */
const rectOf = (row) =>
  `${row.rect.x}, ${row.rect.y}, ${row.rect.width} × ${row.rect.height}`;

/** The rects of one reply, sorted so row order is not asserted. */
const rects = (body) => body.rows.map(rectOf).sort();

/** The row holding one rectangle, so a correction can address its id. */
const rowFor = (body, rect) => {
  const found = body.rows.find((row) => rectOf(row) === rect);
  assert.ok(found, `no proposal at ${rect}: ${rects(body).join(" | ")}`);
  return found;
};

before(async () => {
  root = await mkdtemp(join(tmpdir(), "atlas-corrections-"));
  await mkdir(join(root, "atlas"), { recursive: true });
  const bytes = encodePng(correctionPage());
  sheetPath = join(root, "atlas", "page.png");
  await writeFile(sheetPath, bytes);
  await writeFile(
    join(root, "atlas", "page.json"),
    JSON.stringify({
      format: "avengine.texture-atlas",
      version: 1,
      image: "page.png",
      size: { width, height },
      padding: 1,
      regions: [],
    }),
  );
  sheetBefore = await readFile(sheetPath);
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("the standalone MCP resolves the corrected crop the editor applies", async () => {
  // ---- The page segments into the two proposals and one drop ------------
  const first = suggest([]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(rects(first), ["40, 6, 14 × 14", "8, 8, 20 × 14"]);
  assert.equal(first.stats.corrections, 0);
  assert.deepEqual(first.dropped.reasons, { below_min_area: 1 });
  const crop = rowFor(first, "8, 8, 20 × 14");
  const faint = rowFor(first, "40, 6, 14 × 14");

  // ---- Re-bound the crop to the editor's single 18 x 14 rectangle -------
  const corrections = [
    { kind: "rect", ids: [crop.id], rect: { x: 8, y: 8, width: 18, height: 14 } },
  ];
  const bounded = suggest(corrections);
  assert.deepEqual(rects(bounded), ["40, 6, 14 × 14", "8, 8, 18 × 14"]);
  assert.equal(bounded.stats.corrections, 1);
  assert.equal(rowFor(bounded, "8, 8, 18 × 14").rect.width, 18);
  const boundedCrop = rowFor(bounded, "8, 8, 18 × 14");
  // The 18-wide rectangle keeps ink inside it: the two columns past x=25
  // are outside the crop, so 28 of the original 280 pixels are dropped.
  assert.equal(boundedCrop.pixels, 252);
  assert.ok(
    boundedCrop.ambiguities.includes("manual_rect"),
    JSON.stringify(boundedCrop.ambiguities),
  );

  // ---- Split the faint proposal at page pixel 47 ------------------------
  corrections.push({ kind: "split", ids: [faint.id], axis: "x", at: 47 });
  const split = suggest(corrections);
  assert.deepEqual(rects(split), [
    "40, 6, 7 × 14",
    "47, 6, 7 × 14",
    "8, 8, 18 × 14",
  ]);
  assert.equal(split.stats.corrections, 2);
  const left = rowFor(split, "40, 6, 7 × 14");
  const right = rowFor(split, "47, 6, 7 × 14");

  // ---- Merge the halves, then reject the merged proposal ---------------
  corrections.push({ kind: "merge", ids: [left.id, right.id] });
  const merged = suggest(corrections);
  assert.deepEqual(rects(merged), ["40, 6, 14 × 14", "8, 8, 18 × 14"]);
  assert.equal(merged.stats.corrections, 3);
  const mergedRow = rowFor(merged, "40, 6, 14 × 14");
  assert.ok(
    mergedRow.ambiguities.includes("manual_merge"),
    JSON.stringify(mergedRow.ambiguities),
  );

  corrections.push({ kind: "reject", ids: [mergedRow.id] });
  const final = suggest(corrections);
  assert.deepEqual(rects(final), ["8, 8, 18 × 14"]);
  assert.equal(final.total, 1);
  assert.equal(final.stats.corrections, 4);
  assert.equal(final.dropped.count, 2);
  assert.deepEqual(final.dropped.reasons, {
    below_min_area: 1,
    manual_reject: 1,
  });
  const only = final.rows[0];
  assert.deepEqual(only.rect, { x: 8, y: 8, width: 18, height: 14 });
  assert.equal(only.pixels, 252, "the crop keeps the ink inside its rectangle");
  assert.equal(only.ambiguities.includes("clipped"), false);

  // ---- The suggestion is a preview: the sheet bytes never change --------
  assert.deepEqual(await readFile(sheetPath), sheetBefore);
});
