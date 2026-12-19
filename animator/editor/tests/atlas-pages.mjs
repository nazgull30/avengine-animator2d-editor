// Atlas pages and regions, headlessly: identity, source pixels, search and hits.
//
//   node --test tests/atlas-pages.mjs
//
// `src/projectUi/atlasPages.ts` imports neither the DOM nor React, so it is
// transpiled to a temporary ESM copy and asserted directly. No browser, no
// captures and no project files.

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

async function loadPages() {
  const source = await readFile(join(editor, "src/projectUi/atlasPages.ts"), "utf8");
  const out = ts.transpileModule(source, {
    fileName: "atlasPages.ts",
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  }).outputText;
  const dir = await mkdtemp(join(tmpdir(), "atlas-pages-"));
  process.once("exit", () => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "atlasPages.mjs");
  await writeFile(file, out);
  return import(pathToFileURL(file).href);
}

const {
  buildAtlasPages,
  filterRegions,
  regionAtPixel,
  regionsAtPixel,
  regionsForBone,
  unusedRegions,
  linkReasons,
  atlasRegionKey,
  atlasPageAssets,
} = await loadPages();

const pivot = (x = 0, y = 0, rotation_rad = 0) => ({
  offset: { x, y },
  rotation_rad,
});

/** One skin with two slots, mirroring the shapes a project stores. */
function fixture(sizes = { sheet: { width: 64, height: 48 }, loose: { width: 10, height: 8 } }) {
  return {
    textures: { sheet: "parts/sheet.png", loose: "parts/loose.png" },
    bound: [],
    decoded: (asset) => sizes[asset] ?? `${asset}: missing image`,
    slots: [
      { id: "body", name: "Body", bone: "chest" },
      { id: "hand", name: "Hand", bone: "hand.bone" },
    ],
    skins: [
      {
        id: "default",
        name: "Default",
        slots: [
          {
            slot: "hand",
            attachments: [
              {
                id: "hand.left",
                name: "left hand",
                pivot: pivot(3.5, 2),
                kind: {
                  kind: "image",
                  asset: "sheet",
                  region: [32, 0, 32, 24],
                  size: { x: 16, y: 12 },
                },
              },
              {
                id: "hand.right",
                name: "right hand",
                pivot: pivot(-3.5, 2, Math.PI / 2),
                kind: {
                  kind: "image",
                  asset: "sheet",
                  region: [32, 0, 32, 24],
                  size: { x: 16, y: 12 },
                },
              },
              {
                id: "hand.icon",
                name: "icon",
                pivot: pivot(),
                kind: { kind: "circle", radius: 4 },
              },
            ],
          },
        ],
      },
      {
        id: "alt",
        name: "Alternate",
        slots: [
          {
            slot: "body",
            attachments: [
              {
                id: "body.torso",
                name: "torso",
                pivot: pivot(0, 6),
                kind: {
                  kind: "mesh",
                  asset: "sheet",
                  region: [0, 0, 32, 24],
                  vertices: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }],
                  uvs: [],
                  triangles: [],
                  bone_influences: [],
                },
              },
              {
                id: "body.plain",
                name: "plain",
                pivot: pivot(),
                kind: {
                  kind: "image",
                  asset: "loose",
                  region: null,
                  size: { x: 5, y: 4 },
                },
              },
            ],
          },
        ],
      },
    ],
  };
}

test("one page per texture asset, sorted by id", () => {
  const pages = buildAtlasPages(fixture());
  assert.deepEqual(
    pages.map((page) => page.asset),
    ["loose", "sheet"],
  );
  const sheet = pages[1];
  assert.deepEqual(sheet.size, { width: 64, height: 48 });
  assert.equal(sheet.path, "parts/sheet.png");
  assert.equal(sheet.problem, null);
  assert.equal(sheet.regions.length, 3);
  // Shared coordinates are one rectangle behind three attachments.
  assert.equal(sheet.rectangles, 2);
});

test("regions keep their attachment identity, slot, skin and source pixels", () => {
  const sheet = buildAtlasPages(fixture()).find((page) => page.asset === "sheet");
  const left = sheet.regions.find((region) => region.attachment === "hand.left");
  assert.deepEqual(left.source, { x: 32, y: 0, width: 32, height: 24 });
  assert.equal(left.explicit, true);
  assert.equal(left.slot, "hand");
  assert.equal(left.slotName, "Hand");
  assert.equal(left.skin, "default");
  assert.equal(left.skinName, "Default");
  assert.equal(left.kind, "image");
  assert.deepEqual(left.rigSize, { width: 16, height: 12 });
  assert.deepEqual(left.pivot, { x: 3.5, y: 2, rotationRad: 0 });
  const right = sheet.regions.find((region) => region.attachment === "hand.right");
  assert.equal(right.pivot.rotationRad, Math.PI / 2);
  const torso = sheet.regions.find((region) => region.attachment === "body.torso");
  assert.equal(torso.kind, "mesh");
  assert.equal(torso.vertices, 3);
  assert.equal(torso.rigSize, null);
});

test("a region-less attachment covers the whole page", () => {
  const loose = buildAtlasPages(fixture()).find((page) => page.asset === "loose");
  assert.equal(loose.regions.length, 1);
  const [region] = loose.regions;
  assert.equal(region.explicit, false);
  assert.deepEqual(region.source, { x: 0, y: 0, width: 10, height: 8 });
  assert.deepEqual(region.rigSize, { width: 5, height: 4 });
});

test("a page with no bytes keeps its declared path and explains itself", () => {
  const pages = buildAtlasPages(fixture({ sheet: { width: 64, height: 48 } }));
  const loose = pages.find((page) => page.asset === "loose");
  assert.equal(loose.size, null);
  assert.match(loose.problem, /loose: missing image/);
  // Without a decoded size the whole-page region stays unknown, not guessed.
  assert.equal(loose.regions[0].source, null);
  assert.equal(loose.path, "parts/loose.png");
});

test("an undeclared bound asset still becomes a page", () => {
  const pages = buildAtlasPages({
    ...fixture(),
    textures: {},
    bound: ["extra"],
  });
  assert.deepEqual(
    pages.map((page) => page.asset),
    ["extra", "loose", "sheet"],
  );
  const extra = pages[0];
  assert.equal(extra.path, null);
  assert.match(extra.problem, /extra: missing image/);
  assert.equal(extra.regions.length, 0);
  assert.equal(atlasPageAssets({ sheet: "a.png" }, ["sheet"]).length, 1);
});

test("search matches every word against id, name, slot, skin and kind", () => {
  const sheet = buildAtlasPages(fixture()).find((page) => page.asset === "sheet");
  const ids = (query) => filterRegions(sheet.regions, query).map((row) => row.attachment);
  assert.deepEqual(ids(""), sheet.regions.map((row) => row.attachment));
  assert.deepEqual(ids("hand"), ["hand.left", "hand.right"]);
  assert.deepEqual(ids("body"), ["body.torso"]);
  assert.deepEqual(ids("right hand"), ["hand.right"]);
  assert.deepEqual(ids("ALT torso"), ["body.torso"]);
  assert.deepEqual(ids("mesh"), ["body.torso"]);
  assert.deepEqual(ids("nothing"), []);
});

test("a pixel hit picks the smallest containing region", () => {
  const sheet = buildAtlasPages(fixture()).find((page) => page.asset === "sheet");
  assert.equal(regionAtPixel(sheet.regions, 40, 4).attachment, "hand.left");
  assert.equal(regionAtPixel(sheet.regions, 4, 4).attachment, "body.torso");
  assert.equal(regionAtPixel(sheet.regions, 63, 47), null);
  assert.equal(regionAtPixel(sheet.regions, -1, 0), null);
});

test("two aliases on one rectangle keep separate rows and a stable hit order", () => {
  const sheet = buildAtlasPages(fixture()).find((page) => page.asset === "sheet");
  const left = sheet.regions.find((region) => region.attachment === "hand.left");
  const right = sheet.regions.find((region) => region.attachment === "hand.right");
  // Same packed rectangle, different slots rows: identity is not the id alone.
  assert.deepEqual(left.source, right.source);
  assert.equal(atlasRegionKey(left), "default/hand/hand.left");
  assert.equal(atlasRegionKey(right), "default/hand/hand.right");
  assert.notEqual(atlasRegionKey(left), atlasRegionKey(right));
  const hits = regionsAtPixel(sheet.regions, 40, 4);
  // Both aliases sit on the same cell, and the smaller rectangle still first.
  assert.deepEqual(
    hits.map(atlasRegionKey),
    ["default/hand/hand.left", "default/hand/hand.right"],
  );
  assert.equal(hits.length, 2);
  // A different cell reaches only its own rectangle.
  assert.deepEqual(
    regionsAtPixel(sheet.regions, 4, 4).map(atlasRegionKey),
    ["alt/body/body.torso"],
  );
});

test("an empty project has no pages and no regions", () => {
  const pages = buildAtlasPages({
    textures: {},
    bound: [],
    decoded: () => "missing image",
    skins: [],
    slots: [],
  });
  assert.deepEqual(pages, []);
});

test("a region names its slot's bone", () => {
  const sheet = buildAtlasPages(fixture()).find((page) => page.asset === "sheet");
  assert.equal(
    sheet.regions.find((region) => region.attachment === "hand.left").bone,
    "hand.bone",
  );
  assert.equal(
    sheet.regions.find((region) => region.attachment === "body.torso").bone,
    "chest",
  );
});

test("linked rows prefer the shared rectangle, then slot and bone", () => {
  const pages = buildAtlasPages(fixture());
  const sheet = pages.find((page) => page.asset === "sheet");
  const left = sheet.regions.find((region) => region.attachment === "hand.left");
  const right = sheet.regions.find((region) => region.attachment === "hand.right");
  const torso = sheet.regions.find((region) => region.attachment === "body.torso");
  const linked = linkReasons(sheet.regions, left);
  assert.equal(linked.get(atlasRegionKey(right)), "rectangle");
  assert.equal(linked.has(atlasRegionKey(torso)), false);
  assert.equal(linked.has(atlasRegionKey(left)), false, "the focus is not its own link");
  // The shared coordinates are the strongest reason, even though the slot and
  // bone also match; a different rectangle still matches by bone.
  const torsoLinked = linkReasons(sheet.regions, torso);
  assert.equal(torsoLinked.size, 0);
});

test("slots shared by two skins link by slot and bone across pages", () => {
  const shared = {
    textures: { atlas: "parts/atlas.png" },
    bound: [],
    decoded: () => ({ width: 64, height: 64 }),
    slots: [{ id: "hand", name: "Hand", bone: "hand.bone" }],
    skins: [
      {
        id: "default",
        name: "Default",
        slots: [
          {
            slot: "hand",
            attachments: [
              {
                id: "hand.open",
                name: "open",
                pivot: pivot(),
                kind: { kind: "image", asset: "atlas", region: [0, 0, 16, 16], size: { x: 8, y: 8 } },
              },
            ],
          },
        ],
      },
      {
        id: "closed",
        name: "Closed",
        slots: [
          {
            slot: "hand",
            attachments: [
              {
                id: "hand.fist",
                name: "fist",
                pivot: pivot(),
                kind: { kind: "image", asset: "atlas", region: [16, 0, 16, 16], size: { x: 8, y: 8 } },
              },
            ],
          },
        ],
      },
    ],
  };
  const [page] = buildAtlasPages(shared);
  const open = page.regions.find((region) => region.attachment === "hand.open");
  const fist = page.regions.find((region) => region.attachment === "hand.fist");
  assert.equal(open.bone, "hand.bone");
  assert.equal(fist.bone, "hand.bone");
  assert.equal(linkReasons(page.regions, open).get(atlasRegionKey(fist)), "slot");
  assert.deepEqual(
    regionsForBone(page.regions, "hand.bone").map((region) => region.attachment),
    ["hand.fist", "hand.open"],
  );
  assert.deepEqual(
    unusedRegions(page.regions, "default").map((region) => region.attachment),
    ["hand.fist"],
  );
  assert.deepEqual(unusedRegions(page.regions, "closed"), [
    page.regions.find((region) => region.attachment === "hand.open"),
  ]);
});
