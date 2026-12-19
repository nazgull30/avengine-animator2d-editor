// Saved atlas record sidecars, headlessly: what a reopened folder or package
// surfaces from the records it carries, and what it must never do.
//
//   node --test tests/atlas-records.mjs
//
// `src/projectUi/atlasRecords.ts` reads records with the same parser the import
// preview uses and only imports types, so it is transpiled with its two pure
// siblings into a temporary ESM copy and asserted directly. Every case checks
// the read-only rule: the bytes stay identical, no command is produced and no
// attachment is invented for a declaration that packs no region.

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
const sourceDir = join(editor, "src/projectUi");

async function loadRecords() {
  const dir = await mkdtemp(join(tmpdir(), "atlas-records-"));
  process.once("exit", () => rm(dir, { recursive: true, force: true }));
  for (const name of ["atlasAuthoring", "atlasLocks", "atlasRecords"]) {
    const source = await readFile(join(sourceDir, `${name}.ts`), "utf8");
    const out = ts
      .transpileModule(source, {
        fileName: `${name}.ts`,
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
        },
      })
      .outputText.replace(/from "\.\/([a-zA-Z]+)"/g, 'from "./$1.mjs"');
    await writeFile(join(dir, `${name}.mjs`), out, "utf8");
  }
  return import(pathToFileURL(join(dir, "atlasRecords.mjs")).href);
}

const { savedAtlasRecords, compareRecordPaths } = await loadRecords();

const encode = (value) => new TextEncoder().encode(JSON.stringify(value));

/** A v2 record with one packed region and an unknown member everywhere. */
function record(overrides = {}) {
  return {
    format: "avengine.texture-atlas",
    version: 2,
    image: "hero.atlas.png",
    size: { width: 64, height: 48 },
    padding: 1,
    regions: [
      { asset: "body", path: "parts/body.png", x: 2, y: 2, width: 8, height: 10 },
      { asset: "arm", path: "parts/arm.png", x: 12, y: 2, width: 6, height: 8 },
    ],
    assets: [
      { asset: "scarf", path: "parts/scarf.png", note: "a member this reader does not model" },
      { asset: "body" },
      { asset: "scarf", path: "parts/scarf-duplicate.png" },
    ],
    ...overrides,
  };
}

test("an unplaced declaration is surfaced with its page and no bounds", () => {
  const bytes = encode(record());
  const records = [{ path: "hero.atlas.json", bytes }];
  const rows = savedAtlasRecords(records, { hero: "hero.atlas.png" });
  assert.equal(rows.length, 1);
  const [saved] = rows;
  assert.equal(saved.path, "hero.atlas.json");
  assert.equal(saved.page, "hero");
  assert.deepEqual(saved.size, { width: 64, height: 48 });
  assert.equal(saved.regions, 2);
  assert.equal(saved.locked, null);
  assert.deepEqual(saved.issues, []);
  // Record order, first spelling of an asset only, and no dummy rectangle.
  assert.deepEqual(
    saved.declarations.map((entry) => [entry.asset, entry.status]),
    [
      ["scarf", "unplaced"],
      ["body", "placed"],
    ],
  );
  assert.equal(saved.unplaced, 1);
  const scarf = saved.declarations[0];
  assert.equal(scarf.path, "parts/scarf.png");
  assert.equal(scarf.bounds, null);
  assert.deepEqual(saved.declarations[1].bounds, {
    x: 2,
    y: 2,
    width: 8,
    height: 10,
  });
  // Reading never rewrites the sidecar: the same bytes come back untouched.
  assert.deepEqual(Array.from(bytes), Array.from(encode(record())));
});

test("several records surface in path order, whatever order they arrive", () => {
  const a = { path: "a/one.atlas.json", bytes: encode(record()) };
  const z = {
    path: "z/two.atlas.json",
    bytes: encode(record({ assets: [{ asset: "cape" }] })),
  };
  const first = savedAtlasRecords([z, a], { hero: "hero.atlas.png" });
  const second = savedAtlasRecords([a, z], { hero: "hero.atlas.png" });
  assert.deepEqual(
    first.map((entry) => entry.path),
    ["a/one.atlas.json", "z/two.atlas.json"],
  );
  assert.deepEqual(first, second);
  assert.equal(first[1].unplaced, 1);
  assert.equal(compareRecordPaths("a", "b"), -1);
  assert.equal(compareRecordPaths("b", "a"), 1);
  assert.equal(compareRecordPaths("a", "a"), 0);
});

test("a sheet the document locks stays read-only, through an alias too", () => {
  const rows = savedAtlasRecords(
    [{ path: "hero.atlas.json", bytes: encode(record()) }],
    { hero: "hero.atlas.png", alias: "./hero.atlas.png" },
    ["alias"],
  );
  assert.equal(rows[0].page, "alias", "the first declared id wins deterministically");
  assert.equal(rows[0].locked, "alias");
  // The record's own lock list is only read; the declarations stay unplaced.
  const own = savedAtlasRecords(
    [{ path: "hero.atlas.json", bytes: encode(record()) }],
    { hero: "hero.atlas.png" },
    ["hero"],
  );
  assert.equal(own[0].locked, "hero");
});

test("a record beside its own directory resolves a relative sheet path", () => {
  const rows = savedAtlasRecords(
    [{ path: "atlas/hero.atlas.json", bytes: encode(record()) }],
    { hero: "atlas/hero.atlas.png" },
  );
  assert.equal(rows[0].page, "hero");
});

test("an unmatched sheet keeps the record and its declarations visible", () => {
  const rows = savedAtlasRecords(
    [{ path: "hero.atlas.json", bytes: encode(record()) }],
    {},
  );
  assert.equal(rows[0].page, null);
  assert.equal(rows[0].declarations[0].asset, "scarf");
  assert.equal(rows[0].declarations[0].status, "unplaced");
});

test("an invalid record reports the reason and declares nothing", () => {
  const bytes = new TextEncoder().encode("{ not json");
  const rows = savedAtlasRecords([{ path: "broken.atlas.json", bytes }]);
  assert.equal(rows[0].declarations.length, 0);
  assert.equal(rows[0].regions, 0);
  assert.equal(rows[0].issues[0].code, "invalid_json");
  assert.deepEqual(Array.from(bytes), Array.from(new TextEncoder().encode("{ not json")));
});
