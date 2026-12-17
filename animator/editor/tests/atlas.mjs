// Texture atlas packing in real Chromium.
//
// Downloads the sheet and its JSON region map through the editor dialog, then
// reconstructs every region in a canvas and compares pixels and alpha. Two
// assets deliberately use the same file name with different dimensions.
//
//   NODE_PATH=../../runs/node_modules node --test tests/atlas.mjs

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";
import { createServer } from "vite";
import { unzipSync } from "fflate";

const { chromium } = createRequire(import.meta.url)("playwright");
const specs = [
  { id: "left", name: "tile.png", width: 6, height: 4, r: 220, g: 30, b: 40 },
  { id: "right", name: "tile.png", width: 4, height: 6, r: 20, g: 200, b: 80 },
  { id: "wide", name: "wide.png", width: 10, height: 3, r: 40, g: 60, b: 230 },
];
const textures = {
  left: "art/left.png",
  right: "art/right.png",
  wide: "art/wide.png",
};

test("packs deterministic atlas downloads with pixel-perfect regions", async () => {
  const server = await createServer({
    server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
  });
  let browser;
  try {
    await server.listen();
    const origin = server.resolvedUrls.local[0];
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
      args: ["--enable-unsafe-swiftshader"],
    });
    const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && !/WebSocket|\[vite\]/.test(message.text()))
        errors.push(message.text());
    });
    await page.route("**/atlas-test.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><body><script type="module" src="/tests/atlas.browser.jsx"></script></body>`,
      }),
    );
    await page.goto(origin + "atlas-test.html");
    await page.waitForFunction(() => window.fixture);
    await page.evaluate(
      (specs) => Promise.all(specs.map((spec) => window.fixture.load(spec))),
      specs,
    );
    await page.evaluate((textures) => window.fixture.openProject(textures), textures);
    const before = await page.evaluate(() => window.fixture.projectState());

    // The Project menu exposes one command; choosing it opens the dialog.
    await page.evaluate(() => window.fixture.mountMenu());
    await page.getByRole("button", { name: "Project", exact: true }).click();
    await page
      .getByRole("menuitem", { name: "Pack texture atlas…", exact: true })
      .click();
    assert.equal(await page.evaluate(() => window.fixture.packed), 1);

    async function download(textures, filename) {
      await page.evaluate(
        ({ textures, filename }) => window.fixture.mountDialog(textures, filename),
        { textures, filename },
      );
      await page.getByRole("dialog", { name: "Pack texture atlas" }).waitFor();
      const pending = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download atlas" }).click();
      const event = await pending;
      assert.equal(event.suggestedFilename(), "hero.atlas.zip");
      const archive = unzipSync(
        new Uint8Array(await readFile(await event.path())),
      );
      return {
        "hero.atlas.png": Buffer.from(archive["hero.atlas.png"]),
        "hero.atlas.json": Buffer.from(archive["hero.atlas.json"]),
      };
    }

    async function assertBuild(files) {
      assert.deepEqual(Object.keys(files).sort(), [
        "hero.atlas.json",
        "hero.atlas.png",
      ]);
      const metadata = JSON.parse(files["hero.atlas.json"].toString("utf8"));
      assert.equal(metadata.format, "avengine.texture-atlas");
      assert.equal(metadata.version, 1);
      assert.equal(metadata.image, "hero.atlas.png");
      assert.equal(metadata.padding, 1);
      assert.deepEqual(
        metadata.regions.map((region) => region.asset),
        ["left", "right", "wide"],
      );
      for (const region of metadata.regions) {
        const spec = specs.find((item) => item.id === region.asset);
        assert.deepEqual(
          [region.width, region.height],
          [spec.width, spec.height],
        );
        assert.equal(region.path, textures[region.asset]);
        assert.ok(region.x >= 1 && region.y >= 1);
        assert.ok(region.x + region.width <= metadata.size.width - 1);
        assert.ok(region.y + region.height <= metadata.size.height - 1);
      }
      const pixels = await page.evaluate(
        ({ base64, metadata }) => window.fixture.compareAtlas(base64, metadata),
        {
          base64: files["hero.atlas.png"].toString("base64"),
          metadata,
        },
      );
      assert.deepEqual(pixels.size, [metadata.size.width, metadata.size.height]);
      assert.equal(pixels.transparentPadding, true);
      assert.equal(pixels.transparentTail, true);
      for (const region of pixels.regions) {
        assert.equal(region.alphaExact, true, `${region.asset} alpha`);
        assert.equal(region.opaqueExact, true, `${region.asset} opaque RGB`);
        assert.ok(region.clear > 0, `${region.asset} has transparent pixels`);
      }
      assert.ok(pixels.regions.some((region) => region.partial > 0));
      return metadata;
    }

    const first = await assertBuild(await download(textures, "hero.ron"));
    const second = await assertBuild(await download(textures, "hero.ron"));
    assert.deepEqual(
      first.regions.map(({ asset, x, y, width, height }) => ({
        asset,
        x,
        y,
        width,
        height,
      })),
      second.regions.map(({ asset, x, y, width, height }) => ({
        asset,
        x,
        y,
        width,
        height,
      })),
    );
    const after = await page.evaluate(() => window.fixture.projectState());
    assert.deepEqual(after, before);

    // A declared asset without bytes names the asset and the recovery step.
    await page.evaluate(() => {
      window.fixture.images.clear("right");
      window.fixture.mountDialog(
        { left: "art/left.png", right: "art/right.png", wide: "art/wide.png" },
        "hero.ron",
      );
    });
    const alert = page.getByRole("alert");
    await alert.waitFor();
    assert.match(await alert.textContent(), /right has no image bytes/);
    assert.match(await alert.textContent(), /bind it in Setup/);
    assert.equal(
      await page.getByRole("button", { name: "Download atlas" }).isDisabled(),
      true,
    );
    await page.evaluate(() => {
      window.fixture.images.clear("left");
      window.fixture.images.clear("wide");
      window.fixture.mountDialog({}, "hero.ron");
    });
    await page.waitForFunction(() =>
      document.querySelector('[role="alert"]')?.textContent?.includes("no bound"),
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS atlas menu, download, region metadata, repeated names, differing sizes, alpha reconstruction, transparent gutters, determinism, unchanged document and actionable errors",
    );
  } finally {
    await browser?.close();
    await server.close();
  }
});
