// Deterministic texture atlas planning: coordinates, identity, limits.
//
//   node --test tests/atlas-plan.mjs
//
// `src/atlas.ts` has no imports, so it is transpiled to a temporary ESM copy
// and asserted directly. No browser and no captures.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function loadAtlas() {
  const source = await readFile(join(editor, "src/atlas.ts"), "utf8");
  const out = ts.transpileModule(source, {
    fileName: "atlas.ts",
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  }).outputText;
  const dir = await mkdtemp(join(tmpdir(), "atlas-plan-"));
  process.once("exit", () => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "atlas.mjs");
  await writeFile(file, out);
  return import(pathToFileURL(file).href);
}

const atlas = await loadAtlas();
const items = [
  { id: "zebra", width: 13, height: 7 },
  { id: "alpha", width: 5, height: 19 },
  { id: "middle", width: 8, height: 8 },
  { id: "alpha.two", width: 3, height: 2 },
];

function overlaps(a, b) {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

test("planning is deterministic and sorted by asset id", () => {
  const first = atlas.planAtlas(items);
  const second = atlas.planAtlas([...items].reverse());
  assert.deepEqual(first, second);
  assert.deepEqual(
    first.regions.map((region) => region.asset),
    ["alpha", "alpha.two", "middle", "zebra"],
  );
});

test("regions stay inside the sheet with a transparent gutter", () => {
  const plan = atlas.planAtlas(items);
  for (const region of plan.regions) {
    assert.ok(region.width > 0 && region.height > 0);
    assert.ok(region.x >= plan.padding);
    assert.ok(region.y >= plan.padding);
    assert.ok(region.x + region.width <= plan.width - plan.padding);
    assert.ok(region.y + region.height <= plan.height - plan.padding);
  }
  for (let a = 0; a < plan.regions.length; a += 1)
    for (let b = a + 1; b < plan.regions.length; b += 1) {
      const one = plan.regions[a];
      const two = plan.regions[b];
      assert.equal(overlaps(one, two), false);
      const gapX =
        one.x + one.width <= two.x
          ? two.x - (one.x + one.width)
          : two.x + two.width <= one.x
            ? one.x - (two.x + two.width)
            : 0;
      const gapY =
        one.y + one.height <= two.y
          ? two.y - (one.y + one.height)
          : two.y + two.height <= one.y
            ? one.y - (two.y + two.height)
            : 0;
      assert.ok(gapX >= 2 || gapY >= 2);
    }
});

test("metadata keeps asset identities and declared paths", () => {
  const plan = atlas.planAtlas(items);
  const paths = { zebra: "parts/zebra.png", alpha: "parts/a.png" };
  const metadata = atlas.atlasMetadata(plan, "hero.atlas.png", paths);
  assert.equal(metadata.format, "avengine.texture-atlas");
  assert.equal(metadata.version, 1);
  assert.equal(metadata.image, "hero.atlas.png");
  assert.deepEqual(metadata.size, { width: plan.width, height: plan.height });
  assert.deepEqual(
    metadata.regions.map((region) => region.asset),
    ["alpha", "alpha.two", "middle", "zebra"],
  );
  assert.equal(metadata.regions[0].path, "parts/a.png");
  assert.equal(metadata.regions[1].path, null);
  assert.deepEqual(metadata.regions[3].source, { width: 13, height: 7 });
  assert.deepEqual(
    JSON.parse(atlas.atlasJson(plan, "hero.atlas.png", paths)),
    metadata,
  );
});

test("repeated names do not merge distinct asset ids", () => {
  const plan = atlas.planAtlas([
    { id: "left", width: 4, height: 4 },
    { id: "right", width: 4, height: 4 },
  ]);
  assert.equal(plan.regions.length, 2);
  assert.notDeepEqual(
    [plan.regions[0].x, plan.regions[0].y],
    [plan.regions[1].x, plan.regions[1].y],
  );
});

test("limits and malformed input produce actionable errors", () => {
  assert.throws(
    () => atlas.planAtlas([]),
    (error) =>
      error.name === "AtlasError" &&
      error.issues[0].code === "empty" &&
      /no bound or declared images/.test(error.message),
  );
  assert.throws(
    () =>
      atlas.planAtlas([
        { id: "a", width: 1, height: 1 },
        { id: "a", width: 2, height: 2 },
      ]),
    (error) => error.issues[0].code === "duplicate_asset",
  );
  assert.throws(
    () => atlas.planAtlas([{ id: "a", width: 0, height: 2 }]),
    (error) => error.issues[0].code === "invalid_dimension",
  );
  assert.throws(
    () => atlas.planAtlas([{ id: "huge", width: 9000, height: 2 }]),
    (error) =>
      error.issues[0].code === "asset_too_large" &&
      /smaller image/.test(error.message),
  );
  assert.throws(
    () =>
      atlas.planAtlas(
        [
          { id: "a", width: 1, height: 1 },
          { id: "b", width: 1, height: 1 },
        ],
        { maxDimension: 4 },
      ),
    (error) => /cannot fit a/.test(error.message),
  );
  assert.throws(
    () =>
      atlas.planAtlas([{ id: "wide", width: 200, height: 200 }], {
        maxPixels: 1000,
      }),
    (error) =>
      error.issues[0].code === "too_large" &&
      /remove or shrink/.test(error.message),
  );
  assert.throws(
    () => atlas.planAtlas(items, { maxAssets: 2 }),
    (error) =>
      error.issues.some((issue) => issue.code === "too_many_assets"),
  );
});
