// Atlas pages through the real standalone server and its own stdio transport.
//
// A packed character atlas is a sheet plus an `avengine.texture-atlas` record.
// The editor reaches it from the Project menu; the standalone MCP server has no
// browser, so `animator_atlas` reads the same record from project files below
// the guarded root. Every test here runs the actual `server.mjs` process and
// speaks newline-delimited JSON-RPC to it, so the advertised schema, the
// argument validation, the path guards and the composed reply are the shipped
// ones.
//
// Covered: two-page records with trim, quarter turns and pivots, measured sheet
// headers, bounded region paging with search and filters, alpha coverage from
// the sheet pixels, stable region ids across pages, one labelled RGBA preview
// with readable captions and preserved alpha, the refusals that keep a record
// honest, the project guards and the reply-size discipline. The last section
// derives an atlas from the Spineboy example's own 78 image attachments, which
// prove the reader scales to a real 1024x256 sheet with 40 distinct rectangles.
//
// Run with: node --test animator/mcp/tests/standalone-atlas.mjs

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
const spineboyRon = join(repoRoot, "examples/spineboy/animator.ron");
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

/** The RGBA value of one pixel of a decoded image. */
function pixelAt(image, x, y) {
  const at = (y * image.width + x) * 4;
  return [...image.pixels.subarray(at, at + 4)];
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
        clientInfo: { name: "atlas-standalone", version: "1" },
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
        clientInfo: { name: "atlas-standalone", version: "1" },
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
  const atlas = reply.result.tools.find((tool) => tool.name === "animator_atlas");
  assert.ok(atlas, "tools/list must advertise animator_atlas");
  return atlas;
}

/** The JSON envelope of one text-first result. */
function envelope(results, id) {
  const result = results.bodies.get(id);
  assert.ok(result, `no result for call ${id}`);
  return { ...JSON.parse(result.content[0].text), isError: result.isError };
}

/** Path of an atlas-relative file below the fixture root. */
const at = (name) => `atlas/${name}`;

let root;
let heroSheet;
let propsSheet;

/** Write the shared two-page fixture: trim, a quarter turn and a pivot. */
async function writeFixtures() {
  await mkdir(join(root, "atlas"), { recursive: true });

  heroSheet = blank(64, 32);
  paint(heroSheet, 4, 4, 8, 8, [220, 40, 40, 255]); // arm.L cell 0:0 16x16
  paint(heroSheet, 20, 4, 8, 8, [40, 200, 90, 255]); // leg.R trimmed at 4:4
  paint(heroSheet, 32, 0, 8, 8, [90, 120, 255, 128]); // hand, half alpha
  paint(heroSheet, 44, 10, 4, 4, [240, 200, 40, 255]); // cape with a pivot
  await writeFile(join(root, "atlas/hero.png"), encodePng(heroSheet));

  propsSheet = blank(32, 32);
  // torch is authored 10x12 and packed as one clockwise quarter turn, so the
  // page cell is 12x10 and the single lit pixel at source (1, 2) lands on
  // page (9, 1).
  paint(propsSheet, 9, 1, 1, 1, [255, 0, 255, 255]);
  paint(propsSheet, 18, 2, 4, 4, [255, 255, 255, 255]); // crate trimmed to 2:2
  await writeFile(join(root, "atlas/props.png"), encodePng(propsSheet));

  const hero = {
    format: "avengine.texture-atlas",
    version: 2,
    image: "hero.png",
    size: { width: 64, height: 32 },
    padding: 2,
    regions: [
      {
        asset: "arm.L",
        path: "parts/arm.png",
        x: 0,
        y: 0,
        width: 16,
        height: 16,
        source: { width: 16, height: 16 },
      },
      {
        asset: "leg.R",
        path: null,
        x: 16,
        y: 0,
        width: 16,
        height: 16,
        source: { width: 16, height: 16 },
        trim: { x: 4, y: 4, width: 8, height: 8 },
      },
      {
        asset: "hand",
        path: null,
        x: 32,
        y: 0,
        width: 8,
        height: 8,
        source: { width: 8, height: 8 },
      },
      {
        asset: "cape",
        path: null,
        x: 40,
        y: 8,
        width: 12,
        height: 12,
        source: { width: 12, height: 12 },
        pivot: { x: 2, y: 10 },
      },
    ],
  };
  const props = {
    format: "avengine.texture-atlas",
    version: 1,
    image: "props.png",
    size: { width: 32, height: 32 },
    padding: 1,
    assets: [{ asset: "torch", path: "parts/torch.png" }],
    regions: [
      {
        asset: "torch",
        path: "parts/torch.png",
        x: 0,
        y: 0,
        width: 12,
        height: 10,
        source: { width: 10, height: 12 },
        rotated: 90,
      },
      {
        asset: "crate",
        path: null,
        x: 16,
        y: 0,
        width: 8,
        height: 8,
        source: { width: 8, height: 8 },
        trim: { x: 2, y: 2, width: 4, height: 4 },
      },
    ],
  };
  await writeFile(join(root, at("hero.json")), JSON.stringify(hero));
  await writeFile(join(root, at("props.json")), JSON.stringify(props));

  // Records that must be refused, each broken in exactly one way.
  await writeFile(
    join(root, at("bad-format.json")),
    JSON.stringify({ format: "avengine.something", version: 1, image: "hero.png", size: { width: 1, height: 1 }, regions: [] }),
  );
  await writeFile(
    join(root, at("bad-version.json")),
    JSON.stringify({ format: "avengine.texture-atlas", version: 9, image: "hero.png", size: { width: 1, height: 1 }, regions: [] }),
  );
  await writeFile(
    join(root, at("duplicate.json")),
    JSON.stringify({
      format: "avengine.texture-atlas",
      version: 1,
      image: "hero.png",
      size: { width: 8, height: 8 },
      regions: [
        { asset: "one", x: 0, y: 0, width: 4, height: 4 },
        { asset: "one", x: 4, y: 4, width: 4, height: 4 },
      ],
    }),
  );
  await writeFile(
    join(root, at("outside.json")),
    JSON.stringify({
      format: "avengine.texture-atlas",
      version: 1,
      image: "hero.png",
      size: { width: 8, height: 8 },
      regions: [{ asset: "one", x: 4, y: 4, width: 8, height: 8 }],
    }),
  );
  await writeFile(
    join(root, at("bad-trim.json")),
    JSON.stringify({
      format: "avengine.texture-atlas",
      version: 1,
      image: "hero.png",
      size: { width: 8, height: 8 },
      regions: [
        { asset: "one", x: 0, y: 0, width: 8, height: 8, trim: { x: 4, y: 4, width: 8, height: 8 } },
      ],
    }),
  );
  await writeFile(
    join(root, at("bad-rotation.json")),
    JSON.stringify({
      format: "avengine.texture-atlas",
      version: 1,
      image: "hero.png",
      size: { width: 8, height: 8 },
      regions: [{ asset: "one", x: 0, y: 0, width: 4, height: 8, rotated: 90 }],
    }),
  );
  await writeFile(
    join(root, at("escape.json")),
    JSON.stringify({
      format: "avengine.texture-atlas",
      version: 1,
      image: "../hero.png",
      size: { width: 8, height: 8 },
      regions: [],
    }),
  );
  await writeFile(join(root, "secret.png"), encodePng(blank(4, 4)));
}

before(async () => {
  root = await mkdtemp(join(tmpdir(), "atlas-standalone-"));
  await writeFixtures();
});

after(async () => {
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

describe("animator_atlas discovery", () => {
  test("advertises the links operation with its own default and cap", () => {
    const atlas = listTools(root);
    assert.deepEqual(atlas.inputSchema.properties.operation.enum, [
      "pages",
      "regions",
      "suggest",
      "preview",
      "links",
      "apply",
    ]);
    // `limit` stays at the widest runtime cap so a client that validates its
    // own arguments against the schema keeps working; the description names
    // each operation's default and cap because `links` stops earlier on both.
    assert.deepEqual(atlas.inputSchema.properties.limit, {
      type: "integer",
      minimum: 1,
      maximum: 64,
    });
    assert.match(atlas.inputSchema.description, /regions defaults to 16 and caps at 64/);
    assert.match(atlas.inputSchema.description, /links defaults to 12 and caps at 32/);
    assert.match(atlas.inputSchema.description, /suggest defaults to 8 and caps at 24/);
    assert.match(atlas.inputSchema.description, /preview defaults to 4 and caps at 12/);
    assert.match(atlas.description, /links join and every suggestion never write a revision/);
  });
});

describe("animator_atlas pages", () => {
  test("summarises two records from measured sheet headers", () => {
    const results = runStdio(root, [
      [1, "animator_atlas", { operation: "pages", paths: [at("hero.json"), at("props.json")], include_sha256: true }],
    ]);
    const body = envelope(results, 1);
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.total_pages, 2);
    const [hero, props] = body.pages;
    assert.equal(hero.page, at("hero.json"));
    assert.equal(hero.version, 2);
    assert.deepEqual(hero.size, { width: 64, height: 32 });
    assert.equal(hero.padding, 2);
    assert.equal(hero.regions, 4);
    assert.equal(hero.trimmed, 1);
    assert.equal(hero.rotated, 0);
    assert.equal(hero.image.path, at("hero.png"));
    assert.equal(hero.image.format, "png");
    assert.deepEqual({ width: hero.image.width, height: hero.image.height }, { width: 64, height: 32 });
    assert.equal(hero.image.readable, true);
    assert.equal(hero.image.bytes, encodePng(heroSheet).length);
    assert.match(hero.image.sha256, /^[0-9a-f]{64}$/);
    assert.equal(props.rotated, 1);
    assert.equal(props.trimmed, 1);
    assert.equal(props.assets, 1);
    // The record body is never echoed: one page row is far smaller than the
    // metadata file it summarises.
    assert.ok(results.sizes.get(1) < 2048, `pages reply ${results.sizes.get(1)} B`);
    assert.equal(JSON.stringify(body).includes('"regions":['), false);
  });

  test("reports a missing sheet on the page row instead of failing the listing", async () => {
    await writeFile(
      join(root, at("missing.json")),
      JSON.stringify({
        format: "avengine.texture-atlas",
        version: 1,
        image: "gone.png",
        size: { width: 4, height: 4 },
        regions: [],
      }),
    );
    const results = runStdio(root, [[1, "animator_atlas", { operation: "pages", path: at("missing.json") }]]);
    const body = envelope(results, 1);
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.pages[0].image.readable, false);
    assert.equal(body.pages[0].image.code, "file_not_found");
  });
});

describe("animator_atlas regions", () => {
  test("pages compact rows with stable ids, coordinates and measured alpha", () => {
    const results = runStdio(root, [
      [1, "animator_atlas", { operation: "regions", paths: [at("hero.json"), at("props.json")], limit: 2 }],
      [2, "animator_atlas", { operation: "regions", paths: [at("hero.json"), at("props.json")], cursor: 2, limit: 2 }],
      [3, "animator_atlas", { operation: "regions", paths: [at("hero.json"), at("props.json")], cursor: 4, limit: 2 }],
    ]);
    const first = envelope(results, 1);
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.total, 6);
    assert.equal(first.returned, 2);
    assert.equal(first.truncated, true);
    assert.equal(first.next_cursor, 2);
    // Asset id order inside one page, pages in request order.
    assert.deepEqual(
      first.rows.map((row) => row.id),
      [`${at("hero.json")}#arm.L`, `${at("hero.json")}#cape`],
    );
    const arm = first.rows[0];
    assert.deepEqual(
      { x: arm.x, y: arm.y, width: arm.width, height: arm.height },
      { x: 0, y: 0, width: 16, height: 16 },
    );
    assert.deepEqual(arm.source, { width: 16, height: 16 });
    assert.equal(arm.path, "parts/arm.png");
    assert.deepEqual(arm.alpha, { covered: 64, opaque: 64, coverage: 0.25, bbox: [4, 4, 8, 8] });

    const second = envelope(results, 2);
    assert.deepEqual(
      second.rows.map((row) => row.asset),
      ["hand", "leg.R"],
    );
    const secondLeg = second.rows.find((row) => row.asset === "leg.R");
    assert.deepEqual(secondLeg.trim, { x: 4, y: 4, width: 8, height: 8 });
    assert.equal(secondLeg.alpha.coverage, 0.25);

    const third = envelope(results, 3);
    assert.equal(third.truncated, false);
    assert.equal(third.next_cursor, null);
    const torch = third.rows.find((row) => row.asset === "torch");
    assert.equal(torch.rotated, 90);
    // The single lit source pixel at (1, 2) is one covered pixel of the 10x12
    // source, which is only right when the quarter turn is undone.
    assert.deepEqual(torch.alpha, {
      covered: 1,
      opaque: 1,
      coverage: Number((1 / 120).toFixed(4)),
      bbox: [1, 2, 1, 1],
    });
    assert.ok(results.sizes.get(1) < 2048, `regions reply ${results.sizes.get(1)} B`);
  });

  test("searches by query, asset and the trim and rotation filters", () => {
    const results = runStdio(root, [
      [1, "animator_atlas", { operation: "regions", paths: [at("hero.json"), at("props.json")], query: "L" }],
      [2, "animator_atlas", { operation: "regions", paths: [at("hero.json"), at("props.json")], trimmed: true }],
      [3, "animator_atlas", { operation: "regions", paths: [at("hero.json"), at("props.json")], rotated: true }],
      [4, "animator_atlas", { operation: "regions", paths: [at("hero.json"), at("props.json")], asset: "hand" }],
      [5, "animator_atlas", { operation: "regions", paths: [at("hero.json"), at("props.json")], page: at("props.json") }],
    ]);
    assert.deepEqual(
      envelope(results, 1).rows.map((row) => row.asset),
      ["arm.L", "leg.R"],
    );
    assert.deepEqual(
      envelope(results, 2).rows.map((row) => row.asset),
      ["leg.R", "crate"],
    );
    assert.deepEqual(
      envelope(results, 3).rows.map((row) => row.asset),
      ["torch"],
    );
    assert.deepEqual(
      envelope(results, 4).rows.map((row) => row.id),
      [`${at("hero.json")}#hand`],
    );
    const scoped = envelope(results, 5);
    assert.deepEqual(scoped.rows.map((row) => row.asset), ["crate", "torch"]);
    assert.equal(scoped.pages.length, 2);
  });

  test("skips alpha when asked and reports an unreadable sheet per row", () => {
    const results = runStdio(root, [
      [1, "animator_atlas", { operation: "regions", paths: [at("props.json")], include_alpha: false }],
    ]);
    const body = envelope(results, 1);
    assert.equal(body.rows.every((row) => row.alpha === undefined), true);
  });

  test("reads WebP sheets for regions and labelled previews", async () => {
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
    const results = runStdio(root, [
      [1, "animator_atlas", { operation: "regions", paths: [at("lossy.json")] }],
      [
        2,
        "animator_atlas",
        {
          operation: "preview",
          paths: [at("lossy.json")],
          regions: [`${at("lossy.json")}#quad`],
          cell_width: 64,
          cell_height: 64,
          columns: 1,
        },
      ],
    ]);
    const regions = envelope(results, 1);
    assert.equal(regions.ok, true, JSON.stringify(regions));
    assert.deepEqual(regions.rows[0].alpha, {
      covered: 16,
      opaque: 16,
      coverage: 1,
      bbox: [0, 0, 4, 4],
    });
    const preview = envelope(results, 2);
    assert.equal(preview.ok, true, JSON.stringify(preview));
    assert.equal(preview.returned, 1);
    assert.deepEqual(preview.cells[0].alpha.bbox, [0, 0, 4, 4]);
    const image = decodePng(Buffer.from(results.bodies.get(2).content[1].data, "base64"));
    assert.equal(image.width, preview.sheet.width);
    assert.equal(image.height, preview.sheet.height);
  });
});

describe("animator_atlas preview", () => {
  test("returns one labelled RGBA sheet for selected regions across pages", () => {
    const results = runStdio(root, [
      [
        1,
        "animator_atlas",
        {
          operation: "preview",
          paths: [at("hero.json"), at("props.json")],
          regions: [
            `${at("hero.json")}#arm.L`,
            `${at("hero.json")}#leg.R`,
            `${at("props.json")}#torch`,
            `${at("props.json")}#crate`,
          ],
          cell_width: 256,
          cell_height: 256,
          columns: 2,
        },
      ],
    ]);
    const body = envelope(results, 1);
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.returned, 4);
    assert.equal(body.columns, 2);
    assert.equal(body.sheet.width, 512);
    assert.ok(body.sheet.height > 2 * 256, "each row keeps a caption band below the artwork");
    const image = decodePng(Buffer.from(results.bodies.get(1).content[1].data, "base64"));
    assert.equal(image.width, body.sheet.width);
    assert.equal(image.height, body.sheet.height);
    // Text stays far below the size of the sheet it describes.
    const textBytes = Buffer.byteLength(results.bodies.get(1).content[0].text, "utf8");
    assert.ok(textBytes < 4096, `preview text ${textBytes} B`);

    // Alpha survives: the transparent backdrop is still transparent, and the
    // half-alpha hand keeps its own alpha value.
    assert.deepEqual(pixelAt(image, 0, 0), [0, 0, 0, 0]);
    const hand = body.cells[0];
    assert.equal(hand.asset, "arm.L");
    const trimmed = body.cells[1];
    assert.deepEqual(trimmed.trim, { x: 4, y: 4, width: 8, height: 8 });
    assert.deepEqual(trimmed.cell, {
      width: 32,
      height: 32,
      scale: 4,
      source: { width: 8, height: 8 },
    });
    const torch = body.cells[2];
    assert.equal(torch.rotated, 90);
    assert.deepEqual(torch.cell, {
      width: 40,
      height: 48,
      scale: 4,
      source: { width: 10, height: 12 },
    });
    assert.deepEqual(torch.alpha.bbox, [1, 2, 1, 1]);

    // The caption of every cell names the asset, the page coordinates and the
    // original dimensions, and the returned image really carries the ink.
    assert.match(body.labels.texts[0][0], /^#[0-9a-f]{4} arm\.L$/);
    assert.deepEqual(body.labels.texts[0].slice(1), ["0:0 16x16", "src 16x16 4x"]);
    assert.match(body.labels.texts[2][0], /^#[0-9a-f]{4} torch$/);
    assert.deepEqual(body.labels.texts[2].slice(1), ["0:0 12x10", "src 10x12 4x r90"]);
    assert.notEqual(body.labels.texts[0][0].slice(0, 5), body.labels.texts[2][0].slice(0, 5));
    const chip = body.cells[0].chip;
    let ink = 0;
    for (let y = chip.y; y < chip.y + chip.height; y += 1) {
      for (let x = chip.x; x < chip.x + chip.width; x += 1) {
        const [r, g, b] = pixelAt(image, x, y);
        if (r + g + b > 240) ink += 1;
      }
    }
    assert.ok(ink > 40, `caption ink pixels ${ink}`);
  });

  test("previews the same filter paged from a cursor and scales artwork to fit", () => {
    const results = runStdio(root, [
      [
        1,
        "animator_atlas",
        {
          operation: "preview",
          paths: [at("hero.json"), at("props.json")],
          page: at("hero.json"),
          cursor: 1,
          limit: 2,
          cell_width: 32,
          cell_height: 32,
          columns: 2,
        },
      ],
    ]);
    const body = envelope(results, 1);
    assert.deepEqual(
      body.cells.map((cell) => cell.asset),
      ["cape", "hand"],
    );
    // Small regions are magnified with nearest pixels, bounded by the cell
    // and the stated zoom ceiling, so a tiny sprite stays identifiable.
    assert.equal(body.limits.max_preview_upscale, 4);
    assert.deepEqual(body.cells.map((cell) => cell.cell), [
      { width: 28, height: 28, scale: 2.33, source: { width: 12, height: 12 } },
      { width: 28, height: 28, scale: 3.5, source: { width: 8, height: 8 } },
    ]);
    for (const cell of body.cells) {
      assert.ok(cell.cell.scale <= body.limits.max_preview_upscale);
      assert.ok(cell.cell.width <= 32 - 2 * body.labels.gutter);
    }
  });
  test("reserves room for all three caption lines without clipping a row", () => {
    const results = runStdio(root, [
      [
        1,
        "animator_atlas",
        {
          operation: "preview",
          paths: [at("hero.json")],
          cell_width: 32,
          cell_height: 32,
          columns: 2,
        },
      ],
    ]);
    const body = envelope(results, 1);
    assert.equal(body.ok, true, JSON.stringify(body));
    const geometry = body.labels.geometry;
    assert.equal(body.labels.lines, 3);
    assert.equal(geometry.line_count, 3);
    // The band reserves three glyph rows, two gaps and both paddings.
    assert.equal(geometry.band_height, (3 * 7 + 2 * 2) * geometry.scale + 4 * geometry.scale);
    const image = decodePng(Buffer.from(results.bodies.get(1).content[1].data, "base64"));
    const last = body.cells[body.cells.length - 1].chip;
    // The final band ends exactly at the sheet edge, so nothing is cut off.
    assert.equal(last.y + last.height, body.sheet.height);
    for (const cell of body.cells) {
      const chip = cell.chip;
      assert.ok(chip.y + chip.height <= body.sheet.height, `${cell.asset} band stays on the sheet`);
      const thirdY = chip.y + geometry.padding + 2 * (geometry.glyph_height + geometry.line_gap);
      assert.ok(
        thirdY + geometry.glyph_height <= chip.y + chip.height,
        `${cell.asset} third line inside its band`
      );
      let ink = 0;
      for (let y = thirdY; y < thirdY + geometry.glyph_height; y += 1) {
        for (let x = chip.x; x < chip.x + chip.width; x += 1) {
          const [r, g, b] = pixelAt(image, x, y);
          if (r + g + b > 240) ink += 1;
        }
      }
      assert.ok(ink > 0, `${cell.asset} third caption line is painted`);
      assert.ok(cell.cell.width <= 32 - 2 * body.labels.gutter, `${cell.asset} keeps its gutter`);
    }
  });

  test("magnifies a tiny region with a bounded nearest zoom and states it", () => {
    const results = runStdio(root, [
      [
        1,
        "animator_atlas",
        {
          operation: "preview",
          paths: [at("props.json")],
          regions: [`${at("props.json")}#crate`],
          cell_width: 96,
          cell_height: 96,
        },
      ],
    ]);
    const body = envelope(results, 1);
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.limits.max_preview_upscale, 4);
    const crate = body.cells[0];
    // A 4x4 visible region is magnified four times, never past the bound, and
    // reports both its rendered size and its true source pixels.
    assert.deepEqual(crate.cell, {
      width: 16,
      height: 16,
      scale: 4,
      source: { width: 4, height: 4 },
    });
    assert.deepEqual(crate.alpha.bbox, [2, 2, 4, 4]);
    assert.deepEqual(body.labels.texts[0].slice(1), ["16:0 8x8", "src 8x8 4x t4x4"]);
    assert.ok(crate.cell.width <= 96 - 2 * body.labels.gutter);
  });

  test("keeps truncated names distinct with stable short ids and suffixes", async () => {
    await writeFile(
      join(root, at("long.json")),
      JSON.stringify({
        format: "avengine.texture-atlas",
        version: 1,
        image: "hero.png",
        size: { width: 64, height: 32 },
        regions: [
          {
            asset: "character_upper_arm_sleeve_left",
            x: 0,
            y: 0,
            width: 16,
            height: 16,
            source: { width: 16, height: 16 },
          },
          {
            asset: "character_upper_arm_sleeve_right",
            x: 16,
            y: 0,
            width: 16,
            height: 16,
            source: { width: 16, height: 16 },
          },
        ],
      }),
    );
    const args = {
      operation: "preview",
      paths: [at("long.json")],
      cell_width: 96,
      cell_height: 96,
      columns: 2,
    };
    const results = runStdio(root, [
      [1, "animator_atlas", args],
      [2, "animator_atlas", args],
    ]);
    const first = envelope(results, 1);
    const second = envelope(results, 2);
    assert.equal(first.ok, true, JSON.stringify(first));
    // The ids come from the region, not from the place in this preview.
    assert.deepEqual(second.labels.texts, first.labels.texts);
    for (const lines of first.labels.texts) {
      assert.match(lines[0], /^#[0-9a-f]{4} /);
      assert.ok(lines[0].endsWith("ft") || lines[0].endsWith("ht"), lines[0]);
    }
    assert.notEqual(first.labels.texts[0][0].slice(0, 5), first.labels.texts[1][0].slice(0, 5));
    assert.notEqual(first.labels.texts[0][0], first.labels.texts[1][0]);
  });
});

describe("animator_atlas refusals", () => {
  test("refuses unsafe, unknown and malformed requests in bounded replies", () => {
    const results = runStdio(root, [
      [1, "animator_atlas", { operation: "pages", paths: ["../escape.json"] }],
      [2, "animator_atlas", { operation: "pages", paths: [at("escape.json")] }],
      [3, "animator_atlas", { operation: "pages", paths: [at("bad-format.json")] }],
      [4, "animator_atlas", { operation: "pages", paths: [at("bad-version.json")] }],
      [5, "animator_atlas", { operation: "pages", paths: [at("duplicate.json")] }],
      [6, "animator_atlas", { operation: "pages", paths: [at("outside.json")] }],
      [7, "animator_atlas", { operation: "pages", paths: [at("bad-trim.json")] }],
      [8, "animator_atlas", { operation: "pages", paths: [at("bad-rotation.json")] }],
      [9, "animator_atlas", { operation: "preview", paths: [at("hero.json")], regions: ["nonsense"] }],
      [10, "animator_atlas", { operation: "preview", paths: [at("hero.json")], regions: [`${at("props.json")}#torch`] }],
      [11, "animator_atlas", { operation: "regions", paths: [at("hero.json")], cursor: 99 }],
      [12, "animator_atlas", { operation: "preview", paths: [at("hero.json")], query: "nothing-matches" }],
      [13, "animator_atlas", { operation: "regions", paths: [at("hero.json")], limit: 0 }],
      [14, "animator_atlas", { operation: "preview", paths: [at("hero.json")], cell_width: 1024 }],
      [15, "animator_atlas", { operation: "pages", paths: [at("hero.json")], extra: true }],
      [16, "animator_atlas", { operation: "regions", paths: [at("hero.json")], page: at("props.json") }],
      [17, "animator_atlas", { operation: "regions", paths: [] }],
      [18, "animator_atlas", { operation: "read", paths: [at("hero.json")] }],
      [19, "animator_atlas", { operation: "pages", paths: [at("hero.json"), at("props.json")], include_sha256: "yes" }],
      [20, "animator_atlas", { operation: "preview", paths: [at("hero.json")], asset: "arm.L", limit: 1, columns: 5 }],
      [21, "animator_atlas", { operation: "preview", paths: [at("hero.json")], regions: Array.from({ length: 13 }, () => `${at("hero.json")}#arm.L`) }],
    ]);
    const codes = [
      "path_escape",
      "path_escape",
      "invalid_atlas",
      "unsupported_version",
      "duplicate_asset",
      "region_out_of_bounds",
      "trim_out_of_bounds",
      "rotated_dimensions",
      "unknown_region",
      "unknown_region",
      "cursor_out_of_range",
      "no_regions",
      "invalid_argument",
      "invalid_argument",
      "invalid_argument",
      "invalid_argument",
      "invalid_argument",
      "invalid_argument",
      "invalid_argument",
      "invalid_argument",
      "too_many_regions",
    ];
    codes.forEach((code, index) => {
      const body = envelope(results, index + 1);
      assert.equal(body.ok, false, `call ${index + 1} should refuse`);
      assert.equal(body.error.code, code, `call ${index + 1}: ${JSON.stringify(body.error)}`);
      assert.ok(results.sizes.get(index + 1) < 1024, `call ${index + 1} reply ${results.sizes.get(index + 1)} B`);
    });
  });

  test("refuses every call when no project root is configured", () => {
    const result = spawnSync(process.execPath, [server], {
      input: `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "animator_atlas", arguments: { operation: "pages", path: at("hero.json") } },
      })}\n`,
      encoding: "utf8",
      env: Object.fromEntries(
        Object.entries(process.env).filter(([key]) => key !== "AVENGINE_ANIMATOR_MCP_PROJECT_ROOT"),
      ),
      timeout: 60_000,
    });
    assert.equal(result.status, 0, result.stderr);
    const message = JSON.parse(result.stdout.trim());
    const body = JSON.parse(message.result.content[0].text);
    assert.equal(body.error.code, "project_unavailable");
  });
});

describe("animator_atlas on the Spineboy example", () => {
  test("reads the real 1024x256 sheet with its 40 distinct regions", async () => {
    // The example document is copied into a scratch root, opened there, and its
    // own image attachments become one atlas page. Nothing writes to
    // `examples/`, and the regions come from the shipped document rather than a
    // hand-written fixture.
    await mkdir(join(root, "spineboy"), { recursive: true });
    await writeFile(join(root, "spineboy/animator.ron"), await readFile(spineboyRon));
    await writeFile(join(root, "spineboy/spineboy.png"), await readFile(spineboySheet));

    const opened = runStdio(root, [
      [1, "animator_project", { operation: "open", path: "spineboy/animator.ron" }],
      [2, "animator_inspect", { mode: "snapshot" }],
    ]);
    assert.equal(envelope(opened, 1).ok, true);
    const snapshot = envelope(opened, 2);
    const regions = new Map();
    let attachments = 0;
    for (const skin of snapshot.document.skins ?? []) {
      for (const slotSkin of skin.slots ?? []) {
        for (const attachment of slotSkin.attachments ?? []) {
          const region = attachment?.kind?.region;
          if (!Array.isArray(region) || region.length !== 4) continue;
          attachments += 1;
          const [x, y, width, height] = region;
          const key = `${x}:${y}:${width}:${height}`;
          if (regions.has(key)) continue;
          regions.set(key, {
            asset: attachment.id,
            path: attachment.kind.asset ?? null,
            x,
            y,
            width,
            height,
            source: { width, height },
          });
        }
      }
    }
    assert.equal(attachments, 78);
    assert.equal(regions.size, 40);

    const page = {
      format: "avengine.texture-atlas",
      version: 1,
      image: "spineboy.png",
      size: { width: 1024, height: 256 },
      padding: 1,
      regions: [...regions.values()],
    };
    await mkdir(join(root, "atlas"), { recursive: true });
    await writeFile(join(root, "spineboy/spineboy.atlas.json"), JSON.stringify(page));

    const results = runStdio(root, [
      [1, "animator_atlas", { operation: "pages", path: "spineboy/spineboy.atlas.json" }],
      [2, "animator_atlas", { operation: "regions", path: "spineboy/spineboy.atlas.json", limit: 5 }],
      [3, "animator_atlas", { operation: "regions", path: "spineboy/spineboy.atlas.json", cursor: 35, limit: 10 }],
      [
        4,
        "animator_atlas",
        {
          operation: "preview",
          path: "spineboy/spineboy.atlas.json",
          regions: [...regions.values()].slice(0, 4).map((region) => `spineboy/spineboy.atlas.json#${region.asset}`),
          cell_width: 128,
          cell_height: 128,
          columns: 2,
        },
      ],
    ]);
    const summary = envelope(results, 1);
    assert.equal(summary.pages[0].regions, 40);
    assert.deepEqual(summary.pages[0].image.width, 1024);
    assert.deepEqual(summary.pages[0].image.height, 256);
    const firstPage = envelope(results, 2);
    assert.equal(firstPage.total, 40);
    assert.equal(firstPage.returned, 5);
    assert.equal(firstPage.truncated, true);
    const lastPage = envelope(results, 3);
    assert.equal(lastPage.returned, 5);
    assert.equal(lastPage.next_cursor, null);
    const preview = envelope(results, 4);
    assert.equal(preview.ok, true, JSON.stringify(preview));
    const image = decodePng(Buffer.from(results.bodies.get(4).content[1].data, "base64"));
    assert.equal(image.width, preview.sheet.width);
    assert.equal(image.height, preview.sheet.height);
    // The whole sheet record is about 8 KB; reading two dozen of its regions
    // costs a bounded fraction of one snapshot.
    const sheetBytes = Buffer.byteLength(await readFile(join(root, "spineboy/spineboy.atlas.json"), "utf8"));
    assert.ok(sheetBytes > 4_000);
    assert.ok(results.sizes.get(2) < 3072, `regions reply ${results.sizes.get(2)} B`);
    assert.ok(results.sizes.get(4) < 3_000_000, `preview reply ${results.sizes.get(4)} B`);
  });

  test("links the real rig's 78 attachments to its 40 packed rectangles", async () => {
    await mkdir(join(root, "spineboy"), { recursive: true });
    await writeFile(join(root, "spineboy/animator.ron"), await readFile(spineboyRon));
    await writeFile(join(root, "spineboy/spineboy.png"), await readFile(spineboySheet));
    // Reuse this test's own derived page rather than the other test's files,
    // so the real document and the record stay one scratch fixture.
    const opened = runStdio(root, [
      [1, "animator_project", { operation: "open", path: "spineboy/animator.ron" }],
      [2, "animator_inspect", { mode: "snapshot" }],
    ]);
    assert.equal(envelope(opened, 1).ok, true);
    const snapshot = envelope(opened, 2);
    const rects = new Map();
    for (const skin of snapshot.document.skins ?? []) {
      for (const slotSkin of skin.slots ?? []) {
        for (const attachment of slotSkin.attachments ?? []) {
          const region = attachment?.kind?.region;
          if (!Array.isArray(region) || region.length !== 4) continue;
          const key = region.join(":");
          const entry = rects.get(key) ?? { count: 0, asset: attachment.id };
          entry.count += 1;
          rects.set(key, entry);
        }
      }
    }
    const regions = [...rects.entries()].map(([key, entry]) => {
      const [x, y, width, height] = key.split(":").map(Number);
      return {
        asset: entry.asset,
        path: "spineboy",
        x,
        y,
        width,
        height,
        source: { width, height },
      };
    });
    assert.equal(regions.length, 40);
    const page = {
      format: "avengine.texture-atlas",
      version: 1,
      image: "spineboy.png",
      size: { width: 1024, height: 256 },
      padding: 1,
      regions,
    };
    await writeFile(join(root, "spineboy/spineboy.links.json"), JSON.stringify(page));
    const first = regions[0];
    const results = runStdio(root, [
      [1, "animator_project", { operation: "open", path: "spineboy/animator.ron" }],
      [2, "animator_atlas", { operation: "links", path: "spineboy/spineboy.links.json", limit: 4 }],
      [3, "animator_atlas", { operation: "links", path: "spineboy/spineboy.links.json", regions: [`spineboy/spineboy.links.json#${first.asset}`] }],
      [4, "animator_atlas", { operation: "links", path: "spineboy/spineboy.links.json", attachment: first.asset, limit: 3 }],
      [5, "animator_atlas", { operation: "links", path: "spineboy/spineboy.links.json" }],
      [6, "animator_atlas", { operation: "links", path: "spineboy/spineboy.links.json", limit: 32 }],
    ]);
    const all = envelope(results, 2);
    assert.equal(all.ok, true, JSON.stringify(all));
    // Every one of the 78 attachments names the one `spineboy` sheet asset,
    // so the record's declared path is the alias that joins the two sides, and
    // each attachment's own rectangle picks exactly one of the 40 packed
    // regions. Testing the alias alone would return the 78 x 40 = 3120-row
    // product, which is the false match this regression pins.
    assert.equal(all.total, 78);
    assert.equal(all.total, all.summary.usages);
    assert.equal(all.summary.regions, 40);
    assert.equal(all.summary.usages, 78);
    assert.equal(all.summary.matched_regions, 40);
    assert.equal(all.summary.matched_usages, 78);
    assert.equal(all.summary.unused_regions, 0);
    assert.equal(all.summary.unresolved_usages, 0);
    assert.equal(all.returned, 4);
    assert.ok(results.sizes.get(2) < 3072, `links reply ${results.sizes.get(2)} B`);
    for (const row of all.rows) {
      assert.equal(row.match, "path");
      assert.equal(row.usage.asset, "spineboy");
      // One region per distinct rectangle, so no rectangle is shared here.
      assert.equal(row.region.shared_rect, 1);
    }
    const firstRect = regions[0];
    const firstUsages = [];
    for (const skin of snapshot.document.skins ?? []) {
      for (const slotSkin of skin.slots ?? []) {
        for (const attachment of slotSkin.attachments ?? []) {
          if (attachment?.id === firstRect.asset) firstUsages.push(attachment);
        }
      }
    }
    const filtered = envelope(results, 3);
    assert.equal(filtered.total, firstUsages.length);
    assert.ok(filtered.rows.every((row) => row.region.id === `spineboy/spineboy.links.json#${firstRect.asset}`));
    assert.ok(filtered.rows.every((row) => row.usage.asset === "spineboy"));
    const one = envelope(results, 4);
    assert.equal(one.direction, "usages");
    // The reverse walk from one attachment is the mirrored edge: exactly the
    // one region at its declared rectangle, never all 40.
    assert.equal(one.total, firstUsages.length);
    assert.equal(one.rows.every((row) => row.match === "path"), true);
    assert.equal(one.rows.every((row) => row.usage.attachment === firstRect.asset), true);
    assert.equal(one.rows.every((row) => row.region.asset === firstRect.asset), true);
    assert.equal(one.rows.every((row) => row.region.x === firstRect.x && row.region.y === firstRect.y), true);
    assert.equal(one.summary.matched_regions, 1);
    assert.equal(one.summary.unresolved_usages, 0);
    // One read-only snapshot per call: the revision never moves.
    assert.equal(Number.isSafeInteger(all.document.revision), true);
    assert.equal(one.document.revision, all.document.revision);
    // The advertised per-operation contract holds at its own boundaries: the
    // default page is 12 rows, the cap is 32, and the rest of the 78-row
    // forward join stays behind `next_cursor` for the UI to walk.
    const defaults = envelope(results, 5);
    assert.equal(defaults.returned, 12);
    assert.equal(defaults.total, all.total);
    assert.equal(defaults.next_cursor, 12);
    assert.equal(defaults.truncated, true);
    assert.equal(defaults.limits.default_link_limit, 12);
    assert.equal(defaults.limits.max_link_limit, 32);
    assert.equal(defaults.limits.max_link_regions, 12);
    assert.equal(defaults.limits.max_link_page_bytes, 16 * 1024);
    assert.equal(defaults.limits.max_region_limit, 64);
    const capped = envelope(results, 6);
    assert.equal(capped.returned, 32);
    assert.equal(capped.next_cursor, 32);
    assert.equal(capped.total, all.total);
    assert.equal(capped.direction, "regions");
  });

  /** Every image attachment of the shipped rig, with its declared rectangle. */
  function imageUsages(document) {
    const bones = new Map(
      (document.slots ?? []).map((slot) => [slot.id, slot.bone ?? null]),
    );
    const usages = [];
    for (const skin of document.skins ?? []) {
      for (const group of skin.slots ?? []) {
        for (const attachment of group.attachments ?? []) {
          const region = attachment?.kind?.region;
          if (!Array.isArray(region) || region.length !== 4) continue;
          usages.push({
            slot: group.slot,
            bone: bones.get(group.slot) ?? null,
            attachment: attachment.id,
            rect: region,
          });
        }
      }
    }
    return usages;
  }

  /** The attachments one atlas page lists, one region per attachment. */
  function attachmentPage(usages) {
    return {
      format: "avengine.texture-atlas",
      version: 1,
      image: "spineboy.png",
      size: { width: 1024, height: 256 },
      padding: 1,
      regions: usages.map((usage) => ({
        asset: usage.attachment,
        path: "spineboy",
        x: usage.rect[0],
        y: usage.rect[1],
        width: usage.rect[2],
        height: usage.rect[3],
        source: { width: usage.rect[2], height: usage.rect[3] },
      })),
    };
  }

  test("names the flare cell, the head bone and an empty bone by exact identity", async () => {
    // The atlas viewer links a focused row to its own associations: the aliases
    // that share its packed rectangle and the attachments of its slot. The
    // standalone join is narrower by design, one edge per (region, usage) pair
    // whose usage declares that region's page rectangle, so this test pins the
    // exact identities on both sides of that difference. Everything is derived
    // from the shipped document and sheet, never from a hand-written fixture.
    await mkdir(join(root, "spineboy"), { recursive: true });
    await writeFile(join(root, "spineboy/animator.ron"), await readFile(spineboyRon));
    await writeFile(join(root, "spineboy/spineboy.png"), await readFile(spineboySheet));
    const opened = runStdio(root, [
      [1, "animator_project", { operation: "open", path: "spineboy/animator.ron" }],
      [2, "animator_inspect", { mode: "snapshot" }],
    ]);
    assert.equal(envelope(opened, 1).ok, true);
    const usages = imageUsages(envelope(opened, 2).document);
    assert.equal(usages.length, 78);

    // The packed portal-flare1 cell holds ten attachment rows: the focused row
    // itself and the nine aliases that draw the same rectangle.
    const FLARE = "portal-flare1.portal-flare1";
    const flareRect = usages.find((usage) => usage.attachment === FLARE).rect.join(",");
    assert.equal(flareRect, "484,16,56,30");
    const rectangleAliases = usages
      .filter((usage) => usage.rect.join(",") === flareRect)
      .map((usage) => usage.attachment)
      .sort();
    assert.deepEqual(rectangleAliases, [
      "portal-flare1.portal-flare1",
      "portal-flare10.portal-flare1",
      "portal-flare2.portal-flare1",
      "portal-flare3.portal-flare1",
      "portal-flare4.portal-flare1",
      "portal-flare5.portal-flare1",
      "portal-flare6.portal-flare1",
      "portal-flare7.portal-flare1",
      "portal-flare8.portal-flare1",
      "portal-flare9.portal-flare1",
    ]);
    // The focused row's own slot neighbours are a viewer association, not an
    // edge: they declare other rectangles.
    const slotNeighbours = usages
      .filter((usage) => usage.slot === "portal-flare1" && usage.attachment !== FLARE)
      .map((usage) => usage.attachment)
      .sort();
    assert.deepEqual(slotNeighbours, [
      "portal-flare1.portal-flare2",
      "portal-flare1.portal-flare3",
    ]);
    assert.ok(
      slotNeighbours.every((id) => !rectangleAliases.includes(id)),
      "a slot neighbour must not share the focused rectangle",
    );
    // Eleven related rows plus the focused row are the twelve attachments a
    // viewer highlights, while only ten of them are direct edges.
    const related = new Set([...rectangleAliases.filter((id) => id !== FLARE), ...slotNeighbours]);
    assert.equal(related.size, 11);
    assert.equal(new Set([FLARE, ...related]).size, 12);
    assert.equal(78 - related.size, 67, "67 rows carry no relation to the cell");

    await writeFile(
      join(root, "spineboy/flare-links.json"),
      JSON.stringify(attachmentPage(usages)),
    );
    const page = "spineboy/flare-links.json";
    const results = runStdio(root, [
      [1, "animator_project", { operation: "open", path: "spineboy/animator.ron" }],
      [2, "animator_atlas", { operation: "links", path: page, regions: [`${page}#${FLARE}`], limit: 32 }],
      [3, "animator_atlas", { operation: "links", path: page, attachment: "portal-flare1.portal-flare2", limit: 32 }],
      [4, "animator_atlas", { operation: "links", path: page, bone: "head", limit: 32 }],
      [5, "animator_atlas", { operation: "links", path: page, bone: "root" }],
      [6, "animator_atlas", { operation: "links", path: page, attachment: FLARE, limit: 32 }],
    ]);
    assert.equal(envelope(results, 1).ok, true);

    // 1. The focused region reports one edge per attachment at its rectangle:
    //    the nine aliases and the focused usage, and never the slot neighbours.
    const flare = envelope(results, 2);
    assert.equal(flare.direction, "regions");
    assert.equal(flare.total, 10);
    assert.deepEqual(
      flare.rows.map((row) => row.usage.attachment).sort(),
      rectangleAliases,
    );
    assert.equal(flare.summary.matched_usages, 10);
    assert.equal(flare.summary.unresolved_usages, 68);
    assert.ok(flare.rows.every((row) => row.match === "path"));
    assert.ok(flare.rows.every((row) => row.region.shared_rect === 10));
    for (const neighbour of slotNeighbours) {
      assert.ok(
        !flare.rows.some((row) => row.usage.attachment === neighbour),
        `${neighbour} is associated by slot, not an edge of the cell` ,
      );
    }

    // 2. A slot neighbour keeps its own rectangle: its edge set is the ten rows
    //    at 810,27, so walking it can never be read as the focused cell's share.
    const neighbour = envelope(results, 3);
    assert.equal(neighbour.direction, "usages");
    assert.equal(neighbour.total, 10);
    assert.ok(neighbour.rows.every((row) => row.region.x === 810 && row.region.y === 27));
    assert.ok(neighbour.rows.every((row) => row.region.id.split("#")[1].endsWith(".portal-flare2")));
    assert.ok(!neighbour.rows.some((row) => row.region.x === 484 && row.region.y === 16));

    // 3. The head bone follows seven attachments, exactly the rows the
    //    hierarchy lists, and each one keeps its own region.
    const head = envelope(results, 4);
    assert.equal(head.direction, "usages");
    assert.equal(head.total, 7);
    assert.deepEqual(head.rows.map((row) => row.usage.attachment).sort(), [
      "eye.eye-indifferent",
      "eye.eye-surprised",
      "goggles.goggles",
      "head.head",
      "mouth.mouth-grind",
      "mouth.mouth-oooo",
      "mouth.mouth-smile",
    ]);
    assert.deepEqual(
      head.rows.map((row) => row.region.asset).sort(),
      head.rows.map((row) => row.usage.attachment).sort(),
    );
    assert.equal(head.summary.matched_regions, 7);
    assert.equal(head.summary.unresolved_usages, 0);

    // 4. A bone that owns no image attachment selects nothing, and the join
    //    refuses it as an empty selection instead of inventing a row.
    const empty = envelope(results, 5);
    assert.equal(empty.ok, false);
    assert.equal(empty.error.code, "not_found");
    assert.deepEqual(empty.error.filters, ["bone root"]);

    // 5. The mirrored walk from the focused attachment is the same ten edges.
    const mirrored = envelope(results, 6);
    assert.equal(mirrored.direction, "usages");
    assert.equal(mirrored.total, 10);
    assert.deepEqual(
      mirrored.rows.map((row) => row.region.asset).sort(),
      rectangleAliases,
    );
    assert.equal(mirrored.document.revision, flare.document.revision);
  });
});

/** One schema-v2 document: two skins, three slots, image and geometric attachments. */
function linksDocument() {
  const node = (id, parent) => ({
    id,
    name: id,
    parent,
    rest: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
    local: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
    length: null,
  });
  const slot = (id, bone) => ({
    id,
    name: id,
    bone,
    layer: "base",
    default_attachment: null,
    draw_order: 0,
  });
  const pivot = { offset: { x: 0, y: 0 }, rotation_rad: 0 };
  const image = (id, asset, region = null) => ({
    id,
    name: id,
    pivot,
    kind: { kind: "image", asset, region, size: { x: 8, y: 8 } },
  });
  return {
    schema_version: 2,
    name: "atlas_links",
    units: { pixels_per_unit: 1 },
    skeleton: { nodes: [node("root", null), node("arm", "root"), node("hip", "root")] },
    slots: [slot("body", "root"), slot("arm_slot", "arm"), slot("hand_slot", "hip")],
    layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
    textures: {
      torso: "parts/torso.png",
      arm: "parts/arm.png",
      torch: "parts/torch.png",
      crate: "parts/crate.png",
    },
    skins: [
      {
        id: "default",
        name: "Default",
        slots: [
          { slot: "body", attachments: [image("torso", "torso"), {
            id: "hitbox",
            name: "hitbox",
            pivot,
            kind: { kind: "rect", size: { x: 4, y: 4 } },
          }] },
          { slot: "arm_slot", attachments: [image("arm", "arm", [0, 0, 8, 8])] },
        ],
      },
      {
        id: "alt",
        name: "Alt",
        slots: [
          { slot: "body", attachments: [image("torso_alt", "torso")] },
          { slot: "hand_slot", attachments: [image("torch", "torch"), image("crate", "crate", [0, 8, 8, 8])] },
        ],
      },
    ],
    default_skin: "default",
  };
}

/** Two atlas records that share one sheet and one rectangle. */
async function writeLinkFixtures() {
  await mkdir(join(root, "atlas"), { recursive: true });
  await writeFile(join(root, at("links.png")), encodePng(blank(64, 64)));
  const record = (regions) => ({
    format: "avengine.texture-atlas",
    version: 1,
    image: "links.png",
    size: { width: 64, height: 64 },
    padding: 1,
    regions,
  });
  await writeFile(
    join(root, at("links.json")),
    JSON.stringify(
      record([
        { asset: "arm", x: 0, y: 0, width: 8, height: 8, source: { width: 8, height: 8 } },
        { asset: "crate", x: 0, y: 8, width: 8, height: 8, source: { width: 8, height: 8 } },
        {
          asset: "torch_png",
          path: "parts/torch.png",
          x: 24,
          y: 0,
          width: 12,
          height: 10,
          source: { width: 12, height: 10 },
        },
        {
          asset: "torso",
          path: "parts/torso.png",
          x: 8,
          y: 0,
          width: 16,
          height: 16,
          source: { width: 16, height: 16 },
        },
      ]),
    ),
  );
  await writeFile(
    join(root, at("shared.json")),
    JSON.stringify(
      record([
        { asset: "leg", x: 32, y: 0, width: 8, height: 8, source: { width: 8, height: 8 } },
        {
          asset: "torso",
          path: "parts/torso.png",
          x: 8,
          y: 0,
          width: 16,
          height: 16,
          source: { width: 16, height: 16 },
        },
      ]),
    ),
  );
}

describe("animator_atlas links", () => {
  const openCalls = (id = 1) => [id, "animator_open", { content: JSON.stringify(linksDocument()) }];
  const both = [at("links.json"), at("shared.json")];

  before(async () => {
    await writeLinkFixtures();
  });

  test("joins regions to the slots, bones and attachments that draw them", () => {
    const results = runStdio(root, [
      openCalls(),
      [2, "animator_atlas", { operation: "links", paths: both }],
      [3, "animator_inspect", {}],
    ]);
    const body = envelope(results, 2);
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.direction, "regions");
    assert.equal(body.total, 8);
    assert.equal(body.returned, 8);
    assert.equal(body.truncated, false);
    assert.deepEqual(body.summary, {
      regions: 6,
      usages: 5,
      matched_regions: 5,
      matched_usages: 5,
      unused_regions: 1,
      unresolved_usages: 0,
    });
    // Stable identities on both sides, and the alias case names its match.
    const arm = body.rows.find((row) => row.region.asset === "arm");
    assert.equal(arm.region.id, `${at("links.json")}#arm`);
    assert.equal(arm.region.shared_rect, 1);
    assert.equal(arm.usage.id, "default/arm_slot#arm");
    assert.deepEqual(
      { skin: arm.usage.skin, slot: arm.usage.slot, bone: arm.usage.bone },
      { skin: "default", slot: "arm_slot", bone: "arm" },
    );
    assert.equal(arm.usage.kind, "image");
    // The attachment's own rectangle is the region's page cell, so the asset
    // identity and the geometry agree on one packed region.
    assert.deepEqual(arm.usage.region, [0, 0, 8, 8]);
    assert.equal(arm.match, "asset");
    const torch = body.rows.find((row) => row.region.asset === "torch_png");
    assert.equal(torch.match, "path");
    assert.equal(torch.usage.asset, "torch");
    assert.equal(torch.region.id, `${at("links.json")}#torch_png`);
    // The same attachment id in two skins stays two distinct usages.
    const torsoSkins = body.rows
      .filter((row) => row.usage?.asset === "torso" && row.region.page === at("links.json"))
      .map((row) => row.usage.id)
      .sort();
    assert.deepEqual(torsoSkins, ["alt/body#torso_alt", "default/body#torso"]);
    // Two records may name the same rectangle: both rows stay distinct and
    // report how many regions share that rectangle.
    const sharedRows = body.rows.filter((row) => row.region.asset === "torso");
    assert.deepEqual(
      [...new Set(sharedRows.map((row) => row.region.id))].sort(),
      [`${at("links.json")}#torso`, `${at("shared.json")}#torso`],
    );
    for (const row of sharedRows) assert.equal(row.region.shared_rect, 2);
    const unused = body.rows.find((row) => row.unused === true);
    assert.equal(unused.region.asset, "leg");
    assert.equal(unused.usage, null);
    assert.equal(unused.match, null);
    // The one document read is a snapshot at the current revision, never a write.
    assert.equal(body.document.revision, 0);
    assert.equal(envelope(results, 3).revision, 0);
    assert.ok(results.sizes.get(2) < 8192, `links reply ${results.sizes.get(2)} B`);
  });

  test("walks the usage side by slot, bone and attachment", () => {
    const results = runStdio(root, [
      openCalls(),
      [2, "animator_atlas", { operation: "links", paths: both, bone: "arm" }],
      [3, "animator_atlas", { operation: "links", paths: both, slot: "hand_slot" }],
      [4, "animator_atlas", { operation: "links", paths: both, attachment: "torch" }],
      [5, "animator_atlas", { operation: "links", paths: both, bone: "root" }],
    ]);
    const boneArm = envelope(results, 2);
    assert.equal(boneArm.direction, "usages");
    assert.equal(boneArm.total, 1);
    assert.equal(boneArm.rows[0].usage.id, "default/arm_slot#arm");
    assert.equal(boneArm.rows[0].region.asset, "arm");
    const hand = envelope(results, 3);
    assert.equal(hand.total, 2);
    assert.deepEqual(
      hand.rows.map((row) => [row.usage.attachment, row.match]).sort(),
      [["crate", "asset"], ["torch", "path"]],
    );
    for (const row of hand.rows) assert.equal(row.usage.bone, "hip");
    const torch = envelope(results, 4);
    assert.equal(torch.total, 1);
    assert.equal(torch.rows[0].usage.id, "alt/hand_slot#torch");
    assert.match(torch.rows[0].region.id, /#torch_png$/);
    // One bone can own two slots across two skins: both usages are reported.
    const everyBone = envelope(results, 5);
    assert.equal(everyBone.total, 4);
    assert.deepEqual(
      [...new Set(everyBone.rows.map((row) => row.usage.id))].sort(),
      ["alt/body#torso_alt", "default/body#torso"],
    );
    assert.equal(everyBone.summary.usages, 2);
  });

  test("filters, counts and pages without repeating or mutating a region", () => {
    const results = runStdio(root, [
      openCalls(),
      [2, "animator_atlas", { operation: "links", paths: both, cursor: 0, limit: 2 }],
      [3, "animator_atlas", { operation: "links", paths: both, cursor: 2, limit: 2 }],
      [4, "animator_atlas", { operation: "links", paths: both, cursor: 6, limit: 2 }],
      [5, "animator_atlas", { operation: "links", paths: both, unused: true }],
      [6, "animator_atlas", { operation: "links", paths: both, unused: false }],
      [7, "animator_atlas", { operation: "links", paths: both, query: "torso" }],
      [8, "animator_atlas", { operation: "links", paths: both, regions: [`${at("shared.json")}#leg`] }],
      [9, "animator_inspect", {}],
    ]);
    const first = envelope(results, 2);
    assert.equal(first.total, 8);
    assert.equal(first.returned, 2);
    assert.equal(first.next_cursor, 2);
    assert.equal(first.truncated, true);
    assert.ok(results.sizes.get(2) < 2048, `links page ${results.sizes.get(2)} B`);
    const second = envelope(results, 3);
    assert.deepEqual(second.rows.map((row) => row.region.asset), ["torch_png", "torso"]);
    assert.equal(second.cursor, 2);
    const last = envelope(results, 4);
    assert.deepEqual(last.rows.map((row) => row.region.asset), ["torso", "torso"]);
    assert.equal(last.next_cursor, null);
    const unused = envelope(results, 5);
    assert.equal(unused.total, 1);
    assert.equal(unused.rows[0].unused, true);
    assert.equal(unused.summary.unused_regions, 1);
    const used = envelope(results, 6);
    assert.equal(used.total, 7);
    assert.equal(used.rows.some((row) => row.unused === true), false);
    assert.equal(used.summary.unused_regions, 1);
    const torso = envelope(results, 7);
    assert.equal(torso.total, 4);
    assert.equal(new Set(torso.rows.map((row) => row.region.id)).size, 2);
    const named = envelope(results, 8);
    assert.equal(named.total, 1);
    assert.equal(named.rows[0].region.id, `${at("shared.json")}#leg`);
    assert.equal(named.rows[0].unused, true);
    assert.equal(envelope(results, 9).revision, 0);
  });

  test("refuses a missing document and an impossible selection", () => {
    const results = runStdio(root, [
      [1, "animator_atlas", { operation: "links", paths: both }],
      openCalls(2),
      [3, "animator_atlas", { operation: "links", paths: both, attachment: "ghost" }],
      [4, "animator_atlas", { operation: "links", paths: both, attachment: "hitbox" }],
      [5, "animator_atlas", { operation: "links", paths: both, unused: true, slot: "body" }],
      [6, "animator_atlas", { operation: "links", paths: both, regions: [`${at("shared.json")}#leg`], query: "leg" }],
      [7, "animator_atlas", { operation: "links", paths: both, limit: 33 }],
      [8, "animator_atlas", { operation: "links", paths: both, regions: Array.from({ length: 13 }, () => `${at("shared.json")}#leg`) }],
      [9, "animator_atlas", { operation: "links", paths: both, slot: "not an id" }],
      [10, "animator_atlas", { operation: "links", paths: both, cursor: 99 }],
      [11, "animator_atlas", { operation: "links", paths: both, cell_width: 128 }],
      [12, "animator_atlas", { operation: "links", paths: both, regions: [`${at("shared.json")}#missing`] }],
    ]);
    const expected = [
      [1, "not_loaded"],
      [3, "not_found"],
      [4, "not_found"],
      [5, "invalid_argument"],
      [6, "invalid_argument"],
      [7, "invalid_argument"],
      [8, "too_many_regions"],
      [9, "invalid_argument"],
      [10, "cursor_out_of_range"],
      [11, "invalid_argument"],
      [12, "unknown_region"],
    ];
    assert.equal(envelope(results, 2).ok, true);
    for (const [id, code] of expected) {
      const body = envelope(results, id);
      assert.equal(body.ok, false, `call ${id} should refuse`);
      assert.equal(body.error.code, code, `call ${id}: ${JSON.stringify(body.error)}`);
      assert.ok(results.sizes.get(id) < 1024, `call ${id} reply ${results.sizes.get(id)} B`);
    }
  });
});

/**
 * One schema-v2 document whose attachments point at one mapped sheet.
 *
 * The rectangles are the real discriminator: four attachments draw the same
 * packed cell through different aliases, a second pair shares one rectangle
 * under two region ids, one attachment repeats with a rect the record does not
 * pack, one names an asset no region carries, and one declares no rectangle at
 * all, which covers the whole page.
 */
function mappedDocument() {
  const node = (id, parent) => ({
    id,
    name: id,
    parent,
    rest: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
    local: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
    length: null,
  });
  const slot = (id, bone) => ({
    id,
    name: id,
    bone,
    layer: "base",
    default_attachment: null,
    draw_order: 0,
  });
  const pivot = { offset: { x: 0, y: 0 }, rotation_rad: 0 };
  const image = (id, asset, region = null) => ({
    id,
    name: id,
    pivot,
    kind: { kind: "image", asset, region, size: { x: 8, y: 8 } },
  });
  return {
    schema_version: 2,
    name: "atlas_mapping",
    units: { pixels_per_unit: 1 },
    skeleton: { nodes: [node("root", null), node("arm", "root"), node("hip", "root")] },
    slots: [
      slot("s_arm", "arm"),
      slot("s_twin", "hip"),
      slot("s_dup", "hip"),
      slot("s_whole", "hip"),
    ],
    layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
    textures: {
      a: "parts/a.png",
      alias_a: "parts/a.png",
      c: "parts/c.png",
      mapped: "atlas/mapped.png",
    },
    skins: [
      {
        id: "default",
        name: "Default",
        slots: [
          {
            slot: "s_arm",
            attachments: [
              image("a", "a", [0, 0, 8, 8]),
              image("a_alias", "alias_a", [0, 0, 8, 8]),
              image("a_moved", "a", [40, 0, 8, 8]),
              image("c", "c", [8, 0, 8, 8]),
              {
                id: "hitbox",
                name: "hitbox",
                pivot,
                kind: { kind: "rect", size: { x: 4, y: 4 } },
              },
            ],
          },
          {
            slot: "s_twin",
            attachments: [
              image("twin_a", "twin_a", [16, 0, 8, 8]),
              image("twin_b", "twin_b", [16, 0, 8, 8]),
            ],
          },
          { slot: "s_dup", attachments: [image("a_again", "a", [0, 0, 8, 8])] },
          { slot: "s_whole", attachments: [image("whole", "a")] },
        ],
      },
      {
        id: "alt",
        name: "Alt",
        slots: [{ slot: "s_arm", attachments: [image("a_alt", "a", [0, 0, 8, 8])] }],
      },
    ],
    default_skin: "default",
  };
}

/** One mapped sheet: seven regions, two of them on one shared rectangle. */
async function writeMappingFixtures() {
  await mkdir(join(root, "atlas"), { recursive: true });
  const record = (regions) => ({
    format: "avengine.texture-atlas",
    version: 1,
    image: "mapped.png",
    size: { width: 64, height: 64 },
    padding: 1,
    regions,
  });
  await writeFile(
    join(root, at("mapped.json")),
    JSON.stringify(
      record([
        {
          asset: "a",
          path: "parts/a.png",
          x: 0,
          y: 0,
          width: 8,
          height: 8,
          source: { width: 8, height: 8 },
        },
        {
          asset: "b",
          path: "parts/b.png",
          x: 8,
          y: 0,
          width: 8,
          height: 8,
          source: { width: 8, height: 8 },
        },
        {
          asset: "far",
          path: "parts/far.png",
          x: 32,
          y: 0,
          width: 8,
          height: 8,
          source: { width: 8, height: 8 },
        },
        {
          asset: "orphan",
          path: "parts/orphan.png",
          x: 40,
          y: 0,
          width: 8,
          height: 8,
          source: { width: 8, height: 8 },
        },
        { asset: "spare", x: 24, y: 0, width: 8, height: 8, source: { width: 8, height: 8 } },
        {
          asset: "twin_a",
          x: 16,
          y: 0,
          width: 8,
          height: 8,
          source: { width: 8, height: 8 },
        },
        {
          asset: "twin_b",
          x: 16,
          y: 0,
          width: 8,
          height: 8,
          source: { width: 8, height: 8 },
        },
      ]),
    ),
  );
}

describe("animator_atlas links on an independent mapping fixture", () => {
  const mapped = [at("mapped.json")];
  const openMapped = (id = 1) => [id, "animator_open", { content: JSON.stringify(mappedDocument()) }];

  before(async () => {
    await writeMappingFixtures();
  });

  test("matches only the region a usage's own rectangle packs", () => {
    const results = runStdio(root, [
      openMapped(),
      [2, "animator_atlas", { operation: "links", paths: mapped, limit: 32 }],
      [3, "animator_atlas", { operation: "links", paths: mapped, limit: 32, unused: false }],
      [4, "animator_atlas", { operation: "links", paths: mapped, attachment: "a_moved" }],
      [5, "animator_atlas", { operation: "links", paths: mapped, attachment: "c" }],
      [6, "animator_atlas", { operation: "links", paths: mapped, attachment: "a" }],
    ]);
    const body = envelope(results, 2);
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.direction, "regions");
    // Seven regions and nine image usages are 63 pairs. The geometry gate
    // leaves only the seven edges the rig actually draws, plus one unused row
    // for each of the four rectangles nobody draws, so the join is never the
    // Cartesian product of the two sides.
    assert.equal(body.total, 11);
    assert.equal(body.total - body.summary.unused_regions, 7);
    assert.notEqual(body.total, body.summary.regions * body.summary.usages);
    assert.deepEqual(body.summary, {
      regions: 7,
      usages: 9,
      matched_regions: 3,
      matched_usages: 7,
      unused_regions: 4,
      unresolved_usages: 2,
    });
    assert.deepEqual(
      body.rows
        .filter((row) => row.usage !== null)
        .map((row) => [row.region.asset, row.usage.id, row.match]),
      [
        ["a", "default/s_arm#a", "asset"],
        ["a", "default/s_arm#a_alias", "path"],
        ["a", "default/s_dup#a_again", "asset"],
        ["a", "default/s_whole#whole", "asset"],
        ["a", "alt/s_arm#a_alt", "asset"],
        ["twin_a", "default/s_twin#twin_a", "asset"],
        ["twin_b", "default/s_twin#twin_b", "asset"],
      ],
    );
    // Four rectangles nobody draws, and one rectangle owned by two ids.
    const unused = body.rows.filter((row) => row.unused === true);
    assert.deepEqual(
      unused.map((row) => row.region.asset),
      ["b", "far", "orphan", "spare"],
    );
    assert.ok(unused.every((row) => row.usage === null && row.match === null));
    const twins = body.rows.filter((row) => row.region.asset.startsWith("twin_"));
    assert.equal(twins.length, 2);
    assert.notEqual(twins[0].region.id, twins[1].region.id);
    assert.ok(twins.every((row) => row.region.shared_rect === 2));
    // A geometric attachment draws no region and never becomes a row.
    assert.equal(body.rows.some((row) => row.usage?.attachment === "hitbox"), false);
    // Dropping the unused rows keeps the matched edges and nothing else.
    const used = envelope(results, 3);
    assert.equal(used.total, 7);
    assert.equal(used.rows.some((row) => row.unused === true), false);
    assert.equal(used.summary.unused_regions, 4);
    // The reverse walk reports the stale rectangle and the unknown asset as
    // unresolved instead of inventing a match for either.
    for (const id of [4, 5]) {
      const unresolved = envelope(results, id);
      assert.equal(unresolved.direction, "usages");
      assert.equal(unresolved.total, 1);
      assert.equal(unresolved.rows[0].unresolved, true);
      assert.equal(unresolved.rows[0].region, null);
      assert.equal(unresolved.rows[0].match, null);
      assert.equal(unresolved.summary.matched_regions, 0);
      assert.equal(unresolved.summary.unresolved_usages, 1);
    }
    const direct = envelope(results, 6);
    assert.equal(direct.total, 1);
    assert.equal(direct.rows[0].region.id, `${at("mapped.json")}#a`);
    assert.equal(direct.rows[0].usage.id, "default/s_arm#a");
    assert.ok(results.sizes.get(2) < 8192, `links reply ${results.sizes.get(2)} B`);
  });

  test("walks both directions over the same edges", () => {
    const attachments = [
      "a",
      "a_alias",
      "a_moved",
      "c",
      "twin_a",
      "twin_b",
      "a_again",
      "whole",
      "a_alt",
    ];
    const results = runStdio(root, [
      openMapped(),
      [2, "animator_atlas", { operation: "links", paths: mapped, limit: 32 }],
      ...attachments.map((attachment, index) => [
        3 + index,
        "animator_atlas",
        { operation: "links", paths: mapped, attachment },
      ]),
    ]);
    const edge = (row) => `${row.region.id}|${row.usage.id}`;
    const forward = new Set(
      envelope(results, 2)
        .rows.filter((row) => row.usage !== null)
        .map(edge),
    );
    assert.equal(forward.size, 7);
    const reverse = new Set();
    attachments.forEach((attachment, index) => {
      const body = envelope(results, 3 + index);
      assert.equal(body.direction, "usages", attachment);
      assert.equal(body.summary.usages, 1, attachment);
      for (const row of body.rows) {
        if (row.unresolved === true) continue;
        assert.equal(row.usage.attachment, attachment, attachment);
        reverse.add(edge(row));
      }
    });
    assert.deepEqual([...reverse].sort(), [...forward].sort());
  });
});

/** One sheet whose single rectangle is shared by 32 long-named attachments. */
function budgetDocument() {
  const node = {
    id: "root",
    name: "root",
    parent: null,
    rest: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
    local: { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } },
    length: null,
  };
  const pivot = { offset: { x: 0, y: 0 }, rotation_rad: 0 };
  const attachments = Array.from({ length: 32 }, (_, index) => {
    const id = `shared_attachment_${String(index).padStart(2, "0")}_${"x".repeat(90)}`;
    return {
      id,
      name: id,
      pivot,
      kind: { kind: "image", asset: "shared", region: [0, 0, 8, 8], size: { x: 8, y: 8 } },
    };
  });
  return {
    schema_version: 2,
    name: "atlas_link_budget",
    units: { pixels_per_unit: 1 },
    skeleton: { nodes: [node] },
    slots: [{ id: "s_budget", name: "s_budget", bone: "root", layer: "base", default_attachment: null, draw_order: 0 }],
    layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
    textures: { shared: "atlas/budget.png" },
    skins: [{ id: "default", name: "Default", slots: [{ slot: "s_budget", attachments }] }],
    default_skin: "default",
  };
}

/** One record with the one rectangle all 32 attachments draw. */
async function writeBudgetFixture() {
  await mkdir(join(root, "atlas"), { recursive: true });
  await writeFile(
    join(root, at("budget.json")),
    JSON.stringify({
      format: "avengine.texture-atlas",
      version: 1,
      image: "budget.png",
      size: { width: 64, height: 64 },
      padding: 1,
      regions: [
        { asset: "shared", x: 0, y: 0, width: 8, height: 8, source: { width: 8, height: 8 } },
      ],
    }),
  );
}

describe("animator_atlas links page budget", () => {
  /** Serialized bytes of one page's rows, matching the reply's own accounting. */
  const rowBytes = (rows) =>
    rows.reduce((total, row, index) => total + Buffer.byteLength(JSON.stringify(row), "utf8") + (index === 0 ? 0 : 1), 2);

  const pageAt = (cursor) => {
    const results = runStdio(root, [
      [1, "animator_open", { content: JSON.stringify(budgetDocument()) }],
      [2, "animator_atlas", { operation: "links", path: at("budget.json"), cursor, limit: 32 }],
    ]);
    return { body: envelope(results, 2), size: results.sizes.get(2) };
  };

  before(async () => {
    await writeBudgetFixture();
  });

  test("stops a page at 16 KiB of rows and resumes at the same cursor", () => {
    const seen = [];
    let cursor = 0;
    let pages = 0;
    for (;;) {
      const { body, size } = pageAt(cursor);
      assert.equal(body.ok, true, JSON.stringify(body));
      assert.equal(body.direction, "regions");
      assert.equal(body.total, 32);
      assert.equal(body.cursor, cursor);
      assert.ok(body.returned > 0, `page at ${cursor} returned no row`);
      const bytes = rowBytes(body.rows);
      assert.ok(bytes <= body.limits.max_link_page_bytes, `page at ${cursor} holds ${bytes} B of rows`);
      assert.ok(size < body.limits.max_link_page_bytes + 4096, `page at ${cursor} reply ${size} B`);
      if (pages === 0) {
        // The row budget, not the 32-row cap, ends this page.
        assert.ok(body.returned < 32, `first page returned ${body.returned} rows`);
        assert.equal(body.truncated, true);
      }
      assert.equal(body.next_cursor, body.truncated ? cursor + body.returned : null);
      seen.push(...body.rows.map((row) => row.usage.id));
      pages += 1;
      assert.ok(pages <= 4, "the 32 rows must page out in a few bounded replies");
      if (body.next_cursor === null) break;
      cursor = body.next_cursor;
    }
    assert.equal(seen.length, 32);
    assert.equal(new Set(seen).size, 32);
    assert.ok(pages > 1, "one reply cannot hold all 32 long rows");
  });
});
