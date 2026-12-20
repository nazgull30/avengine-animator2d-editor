// The header label is the release version from the root package.json, injected
// by Vite at build time. It must stay beside the visible product name at both
// desktop and narrow widths, and must not repeat the number in source.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { preview } from "vite";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");
const engineName = process.env.BROWSER === "webkit" ? "webkit" : "chromium";
const engine = engineName === "webkit" ? webkit : chromium;
const dir = process.argv[2];
const dist = process.argv[3] ?? "dist";
assert(dir, "Usage: node tests/header-version.mjs <capture-dir> [dist-dir]");
await mkdir(dir, { recursive: true });

const rootPackage = JSON.parse(
  await readFile(new URL("../../../package.json", import.meta.url), "utf8"),
);
const editorPackage = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);
assert.equal(editorPackage.version, rootPackage.version);

const server = await preview({
  build: { outDir: dist, emptyOutDir: false },
  preview: { outDir: dist, host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await engine.launch(engineName === "chromium"
    ? {
        executablePath: process.env.CHROMIUM_PATH,
        args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
      }
    : {});
  for (const width of [1600, 1440, 1024]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(server.resolvedUrls.local[0]);
    await page.locator(".stage canvas").waitFor();

    const label = page.locator(".brand .appVersion");
    assert.equal(await label.innerText(), `v${rootPackage.version}`);
    assert(await label.isVisible(), `version label hidden at ${width}px`);
    assert.equal(await label.getAttribute("title"), `Version ${rootPackage.version}`);
    assert.equal(await page.title(), "Avengine Animator 2D");
    assert.equal(
      await page.locator(".brand .appName").isVisible(),
      width > 1479,
      `product name visibility changed at ${width}px`,
    );
    const brand = (await page.locator(".brand").innerText()).replace(/\s+/g, " ").trim();
    assert.match(
      brand,
      new RegExp(`^Avengine(?: Animator)? v${rootPackage.version.replaceAll(".", "\\.")}\\b`),
      `version is not beside the product name at ${width}px: ${brand}`,
    );
    assert(await page.getByRole("button", { name: "Setup", exact: true }).isVisible());
    await page.getByRole("button", { name: "Help", exact: true }).click();
    await page.getByRole("button", { name: "Русский", exact: true }).click();
    assert.equal(await page.locator("dialog.helpGuide").getAttribute("lang"), "ru");
    assert.equal(await label.innerText(), `v${rootPackage.version}`);
    assert(await label.isVisible(), `version label hidden in Russian at ${width}px`);
    await page.keyboard.press("Escape");
    assert.deepEqual(errors, []);
    await page.screenshot({ path: `${dir}/header-${width}.png` });
    await page.close();
  }
  console.log({ version: rootPackage.version });
} finally {
  await browser?.close();
  await server.httpServer.close();
}
