// Unplaced declarations headlessly: the record one batch of accepted regions is
// staged as, merged into a project's existing atlas file without losing a
// member or an existing declaration.
//
//   node --experimental-strip-types --test tests/atlas-declarations.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AtlasDeclarationError,
  declarationPath,
  declarationRecord,
  mergeRecords,
  withStaged,
  withoutStaged,
} from "../src/projectUi/atlasDeclarations.ts";

const page = {
  image: "orbit.atlas.png",
  width: 256,
  height: 128,
};

function bytesOf(text) {
  return new TextEncoder().encode(text);
}

function rows() {
  return [
    { asset: "orbit.region_1", rect: { x: 4, y: 6, width: 16, height: 12 } },
    {
      asset: "orbit.region_2",
      path: "parts/orbit.png",
      rect: { x: 32, y: 6, width: 8, height: 8 },
    },
  ];
}

test("a fresh record is a valid v2 atlas record with unplaced regions", () => {
  const record = declarationRecord(rows(), page);
  assert.equal(record.path, "orbit.atlas.json");
  assert.deepEqual(record.added, ["orbit.region_1", "orbit.region_2"]);
  assert.deepEqual(record.kept, []);
  const parsed = JSON.parse(record.text);
  assert.equal(parsed.format, "avengine.texture-atlas");
  assert.equal(parsed.version, 2);
  assert.equal(parsed.image, "orbit.atlas.png");
  assert.deepEqual(parsed.size, { width: 256, height: 128 });
  assert.equal(parsed.padding, 1);
  assert.deepEqual(parsed.regions, [
    {
      asset: "orbit.region_1",
      x: 4,
      y: 6,
      width: 16,
      height: 12,
      source: { width: 16, height: 12 },
    },
    {
      asset: "orbit.region_2",
      path: "parts/orbit.png",
      x: 32,
      y: 6,
      width: 8,
      height: 8,
      source: { width: 8, height: 8 },
    },
  ]);
  // No attachment, slot or pivot is invented anywhere in the record.
  assert.equal(record.text.includes("pivot"), false);
  assert.equal(record.text.includes("attachment"), false);
});

test("an existing record keeps its members, declarations and order", () => {
  const existingText = `${JSON.stringify(
    {
      format: "avengine.texture-atlas",
      version: 2,
      image: "orbit.atlas.png",
      size: { width: 256, height: 128 },
      padding: 2,
      generator: { build: 7 },
      page_layout: "shelf",
      regions: [
        {
          asset: "orbit.hand",
          x: 64,
          y: 0,
          width: 4,
          height: 4,
          trim: { x: 1, y: 1, width: 2, height: 2 },
          note: "kept for the art pass",
        },
      ],
      assets: [{ asset: "orbit.unused", license: "CC0" }],
    },
    null,
    2,
  )}\n`;
  const existing = { path: "orbit.atlas.json", bytes: bytesOf(existingText) };
  const record = declarationRecord(rows(), page, existing);
  const parsed = JSON.parse(record.text);
  assert.equal(parsed.padding, 2);
  assert.equal(parsed.page_layout, "shelf");
  assert.deepEqual(parsed.generator, { build: 7 });
  assert.deepEqual(parsed.assets, [
    { asset: "orbit.unused", license: "CC0" },
    { asset: "orbit.region_1", source: { width: 16, height: 12 } },
    {
      asset: "orbit.region_2",
      path: "parts/orbit.png",
      source: { width: 8, height: 8 },
    },
  ]);
  assert.deepEqual(parsed.regions[0], JSON.parse(existingText).regions[0]);
  assert.deepEqual(
    parsed.regions.map((region) => region.asset),
    ["orbit.hand", "orbit.region_1", "orbit.region_2"],
  );
  assert.deepEqual(record.added, ["orbit.region_1", "orbit.region_2"]);
});

test("a declaration the record already holds is kept, not rewritten", () => {
  const existingText = `${JSON.stringify({
    format: "avengine.texture-atlas",
    version: 2,
    image: "orbit.atlas.png",
    size: { width: 256, height: 128 },
    padding: 1,
    regions: [
      {
        asset: "orbit.region_1",
        x: 100,
        y: 100,
        width: 4,
        height: 4,
        source: { width: 4, height: 4 },
      },
    ],
  })}\n`;
  const record = declarationRecord(
    rows(),
    page,
    { path: "orbit.atlas.json", bytes: bytesOf(existingText) },
  );
  const parsed = JSON.parse(record.text);
  assert.equal(parsed.regions[0].x, 100);
  assert.deepEqual(record.kept, ["orbit.region_1"]);
  assert.deepEqual(record.added, ["orbit.region_2"]);
});

test("a page-level assets[] row also counts as a declaration", () => {
  const existingText = `${JSON.stringify({
    format: "avengine.texture-atlas",
    version: 2,
    image: "orbit.atlas.png",
    size: { width: 256, height: 128 },
    regions: [],
    assets: [{ asset: "orbit.region_1", source: { width: 4, height: 4 } }],
  })}\n`;
  const record = declarationRecord(
    rows(),
    page,
    { path: "orbit.atlas.json", bytes: bytesOf(existingText) },
  );
  assert.deepEqual(record.kept, ["orbit.region_1"]);
  const parsed = JSON.parse(record.text);
  assert.deepEqual(parsed.assets, [
    { asset: "orbit.region_1", source: { width: 4, height: 4 } },
    { asset: "orbit.region_2", path: "parts/orbit.png", source: { width: 8, height: 8 } },
  ]);
});

test("refusals are stable codes with an actionable sentence", () => {
  const code = (run) => {
    try {
      run();
    } catch (error) {
      assert.ok(error instanceof AtlasDeclarationError);
      return error.code;
    }
    return null;
  };
  assert.equal(code(() => declarationRecord([], page)), "no_regions");
  assert.equal(
    code(() =>
      declarationRecord(
        [
          { asset: "orbit.region_1", rect: { x: 0, y: 0, width: 1, height: 1 } },
          { asset: "orbit.region_1", rect: { x: 2, y: 2, width: 1, height: 1 } },
        ],
        page,
      ),
    ),
    "duplicate_asset",
  );
  assert.equal(
    code(() =>
      declarationRecord(
        [{ asset: "1bad", rect: { x: 0, y: 0, width: 1, height: 1 } }],
        page,
      ),
    ),
    "invalid_asset",
  );
  assert.equal(
    code(() =>
      declarationRecord(
        [{ asset: "orbit.a", rect: { x: 0, y: 0, width: 0, height: 1 } }],
        page,
      ),
    ),
    "invalid_record",
  );
  assert.equal(
    code(() => declarationRecord(rows(), page, { path: "bad.atlas.json", bytes: bytesOf("{") })),
    "invalid_record",
  );
  assert.equal(
    code(() =>
      declarationRecord(rows(), page, {
        path: "v3.atlas.json",
        bytes: bytesOf(
          JSON.stringify({
            format: "avengine.texture-atlas",
            version: 3,
            image: "orbit.atlas.png",
            size: { width: 256, height: 128 },
            regions: [],
          }),
        ),
      }),
    ),
    "unsupported_version",
  );
  const declared = declarationRecord(rows(), page);
  assert.equal(
    code(() => declarationRecord(rows(), page, { path: "a.atlas.json", bytes: bytesOf(declared.text) })),
    "already_declared",
  );
});

test("a record name follows the project file and the atlas build", () => {
  assert.equal(declarationPath("orbit.ron"), "orbit.atlas.json");
  assert.equal(declarationPath("orbit.json"), "orbit.atlas.json");
  assert.equal(declarationPath("orbit.atlas.png"), "orbit.atlas.json");
  assert.equal(declarationPath(""), "project.atlas.json");
});

test("staging replaces only its own path and a save merges by path", () => {
  const openedRecord = {
    path: "orbit.atlas.json",
    bytes: bytesOf(
      JSON.stringify({
        format: "avengine.texture-atlas",
        version: 2,
        image: "orbit.atlas.png",
        size: { width: 256, height: 128 },
        regions: [],
      }),
    ),
  };
  const other = { path: "extra.atlas.json", bytes: bytesOf("{}") };
  const first = declarationRecord(rows(), page);
  const staged = withStaged([], first);
  assert.deepEqual(staged.map((file) => file.path), ["orbit.atlas.json"]);
  assert.deepEqual(withoutStaged(staged, "orbit.atlas.json"), []);
  const merged = mergeRecords([openedRecord, other], staged);
  assert.deepEqual(
    merged.map((file) => file.path),
    ["extra.atlas.json", "orbit.atlas.json"],
  );
  // The staged bytes win over the opened ones; the untouched record is exact.
  assert.equal(merged[1].bytes, staged[0].bytes);
  assert.equal(merged[0], other);
});
