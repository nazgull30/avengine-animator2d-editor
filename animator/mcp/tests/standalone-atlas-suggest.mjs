// Region suggestions through the real standalone server and its stdio transport.
//
// `animator_atlas` proposes regions for one atlas page from the sheet's own
// pixels. The geometry is the shared deterministic segmentation the editor and
// the evaluation read, so this suite asserts the shipped server's behaviour
// around it: one compact page at a time under both a row cap and a byte budget,
// explicit merge, split, bounds, accept and reject corrections, stable content
// ids, a reported reply size, and a `create` change the existing `apply`
// operation already validates. The tool never reads a document, never binds a
// bone and never infers a pose, so no test here opens a rig to get a suggestion.
//
// Two pages run for real: a small synthetic page whose shapes are known, and the
// Spineboy example's own 1024 x 256 sheet, which proves the reader scales to a
// packed character atlas with 78 image attachments.
//
// A saved preview sheet is written to a file and the reply carries text only, so
// the review copy never enters a model context.
//
// Run with: node --test animator/mcp/tests/standalone-atlas-suggest.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { decodePng, encodePng } from "../image-labels.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const server = join(here, "..", "server.mjs");
const repoRoot = resolve(here, "../../..");
const fixtureDir = join(repoRoot, "animator/crates/image/tests/fixtures");
const spineboySheet = join(repoRoot, "examples/spineboy/parts/spineboy.png");

/** One blank RGBA sheet. */
function blank(width, height) {
  return { width, height, pixels: Buffer.alloc(width * height * 4) };
}

/** Paint one solid rectangle into a sheet. */
function paint(image, x, y, width, height, [r, g, b, a]) {
  for (let row = y; row < y + height; row += 1) {
    for (let col = x; col < x + width; col += 1) {
      const at = (row * image.width + col) * 4;
      image.pixels[at] = r;
      image.pixels[at + 1] = g;
      image.pixels[at + 2] = b;
      image.pixels[at + 3] = a;
    }
  }
}

/** One server run speaking JSON-RPC over stdio. */
function runStdio(root, calls) {
  const lines = [
    JSON.stringify({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "atlas-suggest", version: "1" },
      },
    }),
    ...calls.map(([id, name, args]) =>
      JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }),
    ),
  ].join("\n");
  const env = { ...process.env, AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root };
  delete env.AVENGINE_ANIMATOR_MCP_BRIDGE;
  const result = spawnSync(process.execPath, [server], {
    input: `${lines}\n`,
    encoding: "utf8",
    env,
    timeout: 180_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr);
  const bodies = new Map();
  const sizes = new Map();
  for (const line of result.stdout.trim().split("\n")) {
    const message = JSON.parse(line);
    if (message.id === 0) continue;
    sizes.set(message.id, Buffer.byteLength(line, "utf8"));
    bodies.set(message.id, message.result);
  }
  return { bodies, sizes };
}

/** The atlas tool entry one live `tools/list` reply advertises. */
function listTools(root) {
  const lines = [
    JSON.stringify({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "atlas-suggest", version: "1" },
      },
    }),
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  ].join("\n");
  const env = { ...process.env, AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root };
  delete env.AVENGINE_ANIMATOR_MCP_BRIDGE;
  const result = spawnSync(process.execPath, [server], {
    input: `${lines}\n`,
    encoding: "utf8",
    env,
    timeout: 60_000,
  });
  assert.equal(result.status, 0, result.stderr);
  const reply = result.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find((message) => message.id === 1);
  return reply.result.tools.find((tool) => tool.name === "animator_atlas");
}

/** The JSON envelope of one text-first result. */
function envelope(results, id) {
  const result = results.bodies.get(id);
  assert.ok(result, `no result for call ${id}`);
  return { ...JSON.parse(result.content[0].text), isError: result.isError };
}

/** Path of an atlas-relative file below the fixture root. */
const at = (name) => `atlas/${name}`;

/** Serialized bytes of one suggestion page's rows, matching the reply's own accounting. */
const rowBytes = (rows) =>
  rows.reduce(
    (total, row, index) => total + Buffer.byteLength(JSON.stringify(row), "utf8") + (index === 0 ? 0 : 1),
    2,
  );

let root;
let spineSize;

/** Write both fixture pages: a known small sheet and the real Spineboy sheet. */
async function writeFixtures() {
  root = await mkdtemp(join(tmpdir(), "atlas-suggest-"));
  await mkdir(join(root, "atlas"), { recursive: true });

  const hero = blank(96, 48);
  paint(hero, 4, 4, 10, 10, [220, 60, 60, 255]);
  paint(hero, 24, 4, 10, 10, [60, 200, 90, 255]);
  paint(hero, 48, 4, 10, 10, [90, 120, 255, 255]);
  paint(hero, 60, 30, 8, 8, [240, 200, 40, 255]);
  // Two pixels of half alpha: a real component that default min_area drops.
  paint(hero, 90, 2, 2, 2, [255, 255, 255, 128]);
  await writeFile(join(root, at("hero.png")), encodePng(hero));
  await writeFile(
    join(root, at("hero.json")),
    JSON.stringify({
      format: "avengine.texture-atlas",
      version: 1,
      image: "hero.png",
      size: { width: 96, height: 48 },
      padding: 1,
      regions: [
        { asset: "hero", x: 4, y: 4, width: 10, height: 10, source: { width: 10, height: 10 } },
      ],
    }),
  );

  const bytes = await readFile(spineboySheet);
  spineSize = decodePng(bytes);
  await writeFile(join(root, at("spine.png")), bytes);
  await writeFile(
    join(root, at("spine.json")),
    JSON.stringify({
      format: "avengine.texture-atlas",
      version: 1,
      image: "spine.png",
      size: { width: spineSize.width, height: spineSize.height },
      padding: 2,
      regions: [],
    }),
  );
}

before(async () => {
  await writeFixtures();
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("animator_atlas suggest", () => {
  test("advertises the suggestion arguments and both fixture pages", () => {
    const tool = listTools(root);
    const enumValues = tool.inputSchema.properties.operation.enum;
    assert.ok(enumValues.includes("suggest"), JSON.stringify(enumValues));
    for (const key of [
      "corrections",
      "alpha_cutoff",
      "solid_alpha",
      "connectivity",
      "min_area",
      "sparse_coverage",
      "max_regions",
      "asset_prefix",
      "include_dropped",
      "save_path",
    ]) {
      assert.ok(tool.inputSchema.properties[key], `tools/list must advertise ${key}`);
    }
    // Discovery: one `pages` call names both records before any pixel is read.
    const results = runStdio(root, [
      [1, "animator_atlas", { operation: "pages", paths: [at("hero.json"), at("spine.json")] }],
    ]);
    const body = envelope(results, 1);
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.total_pages, 2);
    assert.deepEqual(
      body.pages.map((page) => [page.page, page.size.width, page.size.height]),
      [
        [at("hero.json"), 96, 48],
        [at("spine.json"), spineSize.width, spineSize.height],
      ],
    );
    assert.ok(results.sizes.get(1) < 4096, `pages reply ${results.sizes.get(1)} B`);
  });

  test("returns one compact, bounded page of proposals in page coordinates", () => {
    const results = runStdio(root, [
      [1, "animator_atlas", { operation: "suggest", path: at("hero.json") }],
    ]);
    const body = envelope(results, 1);
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.operation, "suggest");
    assert.equal(body.page, at("hero.json"));
    assert.deepEqual(body.sheet, { path: at("hero.png"), width: 96, height: 48 });
    // Four solid shapes are proposals; the two-pixel component is dropped.
    assert.equal(body.total, 4);
    assert.equal(body.returned, 4);
    assert.equal(body.truncated, false);
    assert.equal(body.next_cursor, null);
    assert.deepEqual(body.dropped, { count: 1, reasons: { below_min_area: 1 }, truncated: false });
    for (const row of body.rows) {
      for (const key of Object.keys(row)) {
        assert.ok(
          ["id", "rect", "pixels", "coverage", "confidence", "ambiguities"].includes(key),
          `a compact suggestion row carries no ${key}`
        );
      }
      assert.match(row.id, /^rg[0-9a-f]{8}$/);
      assert.ok(row.rect.x + row.rect.width <= 96);
      assert.ok(row.rect.y + row.rect.height <= 48);
      assert.ok(row.confidence > 0 && row.confidence <= 1);
    }
    assert.equal(new Set(body.rows.map((row) => row.id)).size, 4);
    // The reply states its own size and stays well under the documented budget.
    assert.ok(body.bytes > 0 && body.bytes < body.limits.max_suggest_page_bytes);
    assert.ok(results.sizes.get(1) < body.limits.max_suggest_page_bytes + 4096);
    assert.equal(
      body.limits.max_suggest_page_bytes,
      8192,
      "the row budget is part of the advertised contract",
    );
  });

  test("segments a static WebP sheet through the shared decoder", async () => {
    await writeFile(join(root, at("lossy.webp")), await readFile(join(fixtureDir, "lossy_alpha.webp")));
    await writeFile(
      join(root, at("lossy.json")),
      JSON.stringify({
        format: "avengine.texture-atlas",
        version: 1,
        image: "lossy.webp",
        size: { width: 8, height: 8 },
        padding: 0,
        regions: [{ asset: "quad", x: 0, y: 0, width: 4, height: 4, source: { width: 4, height: 4 } }],
      }),
    );
    const body = envelope(
      runStdio(root, [[1, "animator_atlas", { operation: "suggest", path: at("lossy.json"), min_area: 1 }]]),
      1,
    );
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.deepEqual(body.sheet, { path: at("lossy.webp"), width: 8, height: 8 });
    assert.ok(body.total >= 1, `WebP suggestions ${body.total}`);
    for (const row of body.rows) {
      assert.ok(row.rect.x + row.rect.width <= 8);
      assert.ok(row.rect.y + row.rect.height <= 8);
    }
  });

  test("stops the real Spineboy page at the row and byte budget and resumes", () => {
    const first = envelope(
      runStdio(root, [
        [1, "animator_atlas", { operation: "suggest", path: at("spine.json"), limit: 8 }],
      ]),
      1,
    );
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.ok(first.total > 20, `the spineboy page holds ${first.total} proposals`);
    assert.equal(first.returned, 8);
    assert.equal(first.truncated, true);
    assert.equal(first.next_cursor, 8);
    assert.ok(rowBytes(first.rows) <= first.limits.max_suggest_page_bytes);
    // Every row stays inside the sheet and the page holds no duplicate id.
    for (const row of first.rows) {
      assert.ok(row.rect.x + row.rect.width <= spineSize.width, JSON.stringify(row.rect));
      assert.ok(row.rect.y + row.rect.height <= spineSize.height, JSON.stringify(row.rect));
    }
    assert.equal(new Set(first.rows.map((row) => row.id)).size, first.rows.length);

    // The second page resumes without repeating a row, and the ids of a
    // repeated run are identical, so an id stays addressable between calls.
    const rest = envelope(
      runStdio(root, [
        [1, "animator_atlas", { operation: "suggest", path: at("spine.json"), limit: 8, cursor: 8 }],
      ]),
      1,
    );
    assert.equal(rest.cursor, 8);
    assert.deepEqual(
      rest.rows.filter((row) => first.rows.some((seen) => seen.id === row.id)),
      [],
      "the second page never repeats a row from the first"
    );
    const again = envelope(
      runStdio(root, [
        [1, "animator_atlas", { operation: "suggest", path: at("spine.json"), limit: 8 }],
      ]),
      1,
    );
    assert.deepEqual(again.rows.map((row) => row.id), first.rows.map((row) => row.id));
  });

  test("applies explicit merge, split, bounds, accept and reject", () => {
    const base = envelope(
      runStdio(root, [
        [1, "animator_atlas", { operation: "suggest", path: at("hero.json") }],
      ]),
      1,
    );
    const ids = base.rows.map((row) => row.id);
    const results = runStdio(root, [
      [
        1,
        "animator_atlas",
        { operation: "suggest", path: at("hero.json"), corrections: [{ kind: "merge", ids: [ids[0], ids[1]] }] },
      ],
      [
        2,
        "animator_atlas",
        {
          operation: "suggest",
          path: at("hero.json"),
          corrections: [{ kind: "split", ids: [ids[0]], axis: "x", at: base.rows[0].rect.x + 5 }],
        },
      ],
      [
        3,
        "animator_atlas",
        {
          operation: "suggest",
          path: at("hero.json"),
          corrections: [
            { kind: "rect", ids: [ids[0]], rect: { x: 4, y: 4, width: 6, height: 6 } },
          ],
        },
      ],
      [
        4,
        "animator_atlas",
        {
          operation: "suggest",
          path: at("hero.json"),
          min_area: 1_000_000,
          include_dropped: true,
        },
      ],
      [
        5,
        "animator_atlas",
        { operation: "suggest", path: at("hero.json"), corrections: [{ kind: "reject", ids: [ids[2]] }] },
      ],
    ]);

    // merge: one proposal fewer, reading order kept, the union box reported.
    const merged = envelope(results, 1);
    assert.equal(merged.ok, true, JSON.stringify(merged));
    assert.equal(merged.total, 3);
    const union = merged.rows.find((row) => row.manual === true);
    assert.ok(union, JSON.stringify(merged.rows));
    assert.deepEqual(union.rect, {
      x: Math.min(base.rows[0].rect.x, base.rows[1].rect.x),
      y: Math.min(base.rows[0].rect.y, base.rows[1].rect.y),
      width:
        Math.max(
          base.rows[0].rect.x + base.rows[0].rect.width,
          base.rows[1].rect.x + base.rows[1].rect.width,
        ) - Math.min(base.rows[0].rect.x, base.rows[1].rect.x),
      height:
        Math.max(
          base.rows[0].rect.y + base.rows[0].rect.height,
          base.rows[1].rect.y + base.rows[1].rect.height,
        ) - Math.min(base.rows[0].rect.y, base.rows[1].rect.y),
    });

    // split: the same ink in two boxes whose pixel counts add back up.
    const split = envelope(results, 2);
    assert.equal(split.ok, true, JSON.stringify(split));
    assert.equal(split.total, 5);
    assert.equal(split.stats.foreground, base.stats.foreground);
    assert.equal(
      split.rows.reduce((sum, row) => sum + row.pixels, 0),
      base.rows.reduce((sum, row) => sum + row.pixels, 0),
    );
    assert.ok(split.rows.some((row) => row.manual === true));

    // rect: the explicit bounds replace the fitted box and coverage uses them.
    const bounds = envelope(results, 3);
    assert.equal(bounds.ok, true, JSON.stringify(bounds));
    const explicit = bounds.rows.find((row) => row.manual === true);
    assert.deepEqual(explicit.rect, { x: 4, y: 4, width: 6, height: 6 });
    assert.equal(explicit.pixels, 36);
    assert.equal(explicit.coverage, 1);

    // accept: everything is below min_area, and one explicit id is kept anyway.
    const allDropped = envelope(results, 4);
    assert.equal(allDropped.ok, true, JSON.stringify(allDropped));
    assert.equal(allDropped.returned, 0);
    assert.equal(allDropped.dropped.count, 5);
    assert.ok(Array.isArray(allDropped.dropped.rows) && allDropped.dropped.rows.length === 5);
    const accepted = envelope(
      runStdio(root, [
        [
          1,
          "animator_atlas",
          {
            operation: "suggest",
            path: at("hero.json"),
            min_area: 1_000_000,
            corrections: [{ kind: "accept", ids: [allDropped.dropped.rows[0].id] }],
          },
        ],
      ]),
      1,
    );
    assert.equal(accepted.ok, true, JSON.stringify(accepted));
    assert.equal(accepted.returned, 1);
    assert.equal(accepted.rows[0].manual, true);
    assert.equal(accepted.rows[0].id, allDropped.dropped.rows[0].id);

    // reject: the proposal leaves the page and carries its reason.
    const rejected = envelope(results, 5);
    assert.equal(rejected.ok, true, JSON.stringify(rejected));
    assert.equal(rejected.total, 3);
    assert.equal(rejected.rows.some((row) => row.id === ids[2]), false);
    assert.equal(rejected.dropped.count, 2);
    assert.equal(rejected.dropped.reasons.manual_reject, 1);
  });

  test("refuses an id it cannot name and a request it cannot bound", () => {
    const results = runStdio(root, [
      [
        1,
        "animator_atlas",
        { operation: "suggest", path: at("hero.json"), corrections: [{ kind: "reject", ids: ["rgdeadbeef"] }] },
      ],
      [2, "animator_atlas", { operation: "suggest", paths: [at("hero.json"), at("spine.json")] }],
      [
        3,
        "animator_atlas",
        {
          operation: "suggest",
          path: at("hero.json"),
          corrections: Array.from({ length: 33 }, () => ({ kind: "accept", parts: ["c0"] })),
        },
      ],
      [4, "animator_atlas", { operation: "suggest", path: at("hero.json"), asset_prefix: "9spine_" }],
      [
        5,
        "animator_atlas",
        {
          operation: "suggest",
          path: at("hero.json"),
          corrections: [{ kind: "rect", parts: ["c0"], rect: { x: 90, y: 40, width: 10, height: 10 } }],
        },
      ],
      [6, "animator_atlas", { operation: "suggest", path: at("hero.json"), limit: 25 }],
    ]);
    const unknown = envelope(results, 1);
    assert.equal(unknown.ok, false);
    assert.equal(unknown.error.code, "unknown_region");
    assert.equal(envelope(results, 2).error.code, "suggest_page_required");
    assert.equal(envelope(results, 3).error.code, "too_many_corrections");
    assert.equal(envelope(results, 4).error.code, "invalid_argument");
    // The shared segmentation keeps the sheet bound: a rectangle outside it fails.
    const outside = envelope(results, 5);
    assert.equal(outside.ok, false);
    assert.equal(outside.error.code, "invalid_correction");
    assert.equal(envelope(results, 6).error.code, "invalid_argument");
  });

  test("never reads a document, binds a bone or infers a pose", () => {
    const results = runStdio(root, [
      [1, "animator_atlas", { operation: "suggest", path: at("hero.json"), asset_prefix: "hero_" }],
    ]);
    const body = envelope(results, 1);
    assert.equal(body.ok, true, JSON.stringify(body));
    for (const key of ["document", "revision", "pose", "skeleton", "skins", "attachments"]) {
      assert.equal(Object.hasOwn(body, key), false, `a suggestion must not report ${key}`);
    }
    for (const row of body.rows) {
      for (const key of ["attachment", "bone", "slot", "skin", "pivot", "trim", "rotated"]) {
        assert.equal(Object.hasOwn(row, key), false, `a suggestion row must not carry ${key}`);
      }
      // Naming happens only because a prefix was supplied, and it is built from
      // the content id rather than guessed from the shape.
      assert.equal(row.asset, `hero_${row.id.slice(2)}`);
    }
  });

  test("emits the create change the existing apply operation validates", async () => {
    const before = await readFile(join(root, at("hero.json")), "utf8");
    const suggestion = envelope(
      runStdio(root, [
        [1, "animator_atlas", { operation: "suggest", path: at("hero.json"), asset_prefix: "hero_" }],
      ]),
      1,
    );
    assert.equal(suggestion.ok, true, JSON.stringify(suggestion));
    for (const row of suggestion.rows) {
      assert.deepEqual(row.change, {
        kind: "create",
        asset: row.asset,
        x: row.rect.x,
        y: row.rect.y,
        width: row.rect.width,
        height: row.rect.height,
      });
    }
    // `apply` preview runs the identical validation without writing either side.
    const applied = envelope(
      runStdio(root, [
        [
          1,
          "animator_atlas",
          {
            operation: "apply",
            path: at("hero.json"),
            preview: true,
            changes: suggestion.rows.map((row) => row.change),
          },
        ],
      ]),
      1,
    );
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(await readFile(join(root, at("hero.json")), "utf8"), before);
  });

  test("refuses a save whose directory does not exist", () => {
    const results = runStdio(root, [
      [
        1,
        "animator_atlas",
        {
          operation: "preview",
          path: at("hero.json"),
          limit: 4,
          cell_width: 96,
          cell_height: 96,
          save_path: "missing/hero-sheet.png",
        },
      ],
    ]);
    const missing = envelope(results, 1);
    assert.equal(missing.ok, false, JSON.stringify(missing));
    assert.equal(missing.error.code, "file_not_found");
  });

  test("writes the review sheet as a file with no image item in the reply", async () => {
    await mkdir(join(root, "reviews"), { recursive: true });
    const results = runStdio(root, [
      [
        1,
        "animator_atlas",
        {
          operation: "preview",
          path: at("hero.json"),
          limit: 4,
          cell_width: 96,
          cell_height: 96,
          save_path: "reviews/hero-sheet.png",
        },
      ],
      [
        2,
        "animator_atlas",
        {
          operation: "preview",
          path: at("hero.json"),
          limit: 4,
          cell_width: 96,
          cell_height: 96,
          save_path: "reviews/hero-sheet.png",
        },
      ],
    ]);
    const saved = envelope(results, 1);
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(results.bodies.get(1).content.length, 1, "a saved sheet returns text only");
    assert.equal(results.bodies.get(1).content[0].type, "text");
    assert.equal(saved.sheet.saved.path, "reviews/hero-sheet.png");
    assert.ok(saved.sheet.saved.bytes > 0);
    assert.match(saved.sheet.saved.sha256, /^[0-9a-f]{64}$/);
    const png = await readFile(join(root, "reviews/hero-sheet.png"));
    assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
    assert.equal(png.length, saved.sheet.saved.bytes);
    // A second save to the same path is refused rather than replacing bytes.
    const again = envelope(results, 2);
    assert.equal(again.ok, false);
    assert.equal(again.error.code, "save_target_exists");
  });

  test("refuses a review sheet aimed at a page's own source image", async () => {
    const results = runStdio(root, [
      [
        1,
        "animator_atlas",
        {
          operation: "preview",
          path: at("hero.json"),
          limit: 2,
          cell_width: 64,
          cell_height: 64,
          save_path: at("hero.png"),
        },
      ],
    ]);
    const body = envelope(results, 1);
    assert.equal(body.ok, false, JSON.stringify(body));
    assert.equal(body.error.code, "save_target_source_image");
    assert.deepEqual(body.error.sources, [at("hero.json")]);
    // The sheet bytes are untouched, so the refusal wrote nothing.
    const bytes = await readFile(join(root, at("hero.png")));
    assert.deepEqual([...bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  });

  test("refuses a source image two records alias, and names both", async () => {
    await writeFile(
      join(root, at("hero-alias.json")),
      JSON.stringify({
        format: "avengine.texture-atlas",
        version: 1,
        image: "hero.png",
        size: { width: 96, height: 48 },
        padding: 1,
        regions: [],
      }),
    );
    const results = runStdio(root, [
      [
        1,
        "animator_atlas",
        {
          operation: "preview",
          paths: [at("hero.json"), at("hero-alias.json")],
          limit: 2,
          cell_width: 64,
          cell_height: 64,
          save_path: at("hero.png"),
        },
      ],
    ]);
    const body = envelope(results, 1);
    assert.equal(body.ok, false, JSON.stringify(body));
    assert.equal(body.error.code, "save_target_source_image");
    assert.deepEqual(body.error.sources.sort(), [at("hero-alias.json"), at("hero.json")]);
  });

  test("refuses a save at a locked texture alias of the open document", async () => {
    const node = (id, parent) => ({
      id,
      name: id,
      parent,
      rest: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
      local: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
      length: null,
    });
    const document = {
      schema_version: 2,
      name: "atlas_locks",
      units: { pixels_per_unit: 1 },
      skeleton: { nodes: [node("root", null)] },
      slots: [],
      layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
      // Two ids declare one file; the second id holds the lock.
      textures: { hero: at("hero.png"), hero_alias: at("hero.png") },
      skins: [{ id: "default", name: "Default", slots: [] }],
      default_skin: "default",
      locked_assets: ["hero_alias"],
    };
    const results = runStdio(root, [
      [1, "animator_open", { content: JSON.stringify(document) }],
      [
        2,
        "animator_atlas",
        {
          operation: "preview",
          path: at("hero.json"),
          limit: 2,
          cell_width: 64,
          cell_height: 64,
          save_path: at("hero.png"),
        },
      ],
    ]);
    const opened = envelope(results, 1);
    assert.equal(opened.ok, true, JSON.stringify(opened));
    const body = envelope(results, 2);
    assert.equal(body.ok, false, JSON.stringify(body));
    assert.equal(body.error.code, "save_target_locked");
    assert.deepEqual(body.error.aliases, ["hero_alias"]);
    assert.match(body.error.message, /hero_alias/);
  });
});
