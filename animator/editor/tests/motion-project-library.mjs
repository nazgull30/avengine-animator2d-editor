// From editor: node tests/motion-project-library.mjs <capture-dir> [--empty]
// --empty asserts the checkout really has no optional bundled sources.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = resolve(process.argv[2]);
await mkdir(dir, { recursive: true });
const doc = JSON.parse(await readFile("demo/orbit.json", "utf8"));
const server = await createServer({
  cacheDir: resolve(dir, ".vite"),
  resolve: { preserveSymlinks: true },
  build: { outDir: resolve(dir, "dist") },
  server: {
    host: "127.0.0.1",
    port: 0,
    open: false,
    hmr: false,
    watch: null,
    fs: { allow: [resolve(".."), resolve("../../examples")] },
  },
});
let browser, page;
try {
  await server.listen();
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-swiftshader"],
  });
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const url = server.resolvedUrls.local[0];
  await page.route("**/*", (route) => {
    if (route.request().url().startsWith(url)) return route.continue();
    errors.push(route.request().url());
    return route.abort();
  });
  await page.goto(url, { timeout: 30000 });
  await page.getByLabel("Project file", { exact: true }).setInputFiles({
    name: "target.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(doc)),
  });
  await page.locator(".documentName").filter({ hasText: doc.name }).waitFor();
  const dialog = page.getByRole("dialog", { name: "Transfer clip" });
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  const source = dialog.getByLabel("Motion source", { exact: true });
  const selected = dialog.getByLabel("Source clip", { exact: true });
  const capture = (name) =>
    page.screenshot({ path: resolve(dir, `${name}.png`) });
  await click("Transfer clip");
  await dialog.waitFor();
  if (process.argv.includes("--empty")) {
    assert.equal(
      await page.evaluate(async () => {
        const { bundledMotions } = await import(
          "/src/motionLibrary/catalog.ts"
        );
        return (await bundledMotions()).entries.length;
      }),
      0,
    );
    await dialog.getByText(/No motions here/).waitFor();
    await capture("empty");
  }
  const fixture = await page.evaluate(async (doc) => {
    const { createAnimatorSession } = await import("/src/session/session.ts");
    const { buildProjectZip, planProjectWrite } = await import(
      "/src/portable/io.ts"
    );
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 8;
    const context = canvas.getContext("2d");
    context.fillStyle = "#68efce";
    context.fillRect(0, 0, 8, 8);
    const png = await new Promise((resolve) => canvas.toBlob(resolve));
    doc.name = "Guest library";
    doc.clips[0].name = "Quiet wave";
    doc.clips.push({ ...doc.clips[0], id: "jump_test", name: "Leap" });
    doc.textures = { part: "nested/custom.png" };
    for (const slot of doc.skins[0].slots) {
      for (const a of slot.attachments) {
        a.kind = {
          kind: "image",
          asset: "part",
          size: { x: 25, y: 30 },
          region: null,
        };
      }
    }
    doc.skins[0].slots[0].attachments[0].kind.region = [1, 2, 4, 5];
    const scratch = await createAnimatorSession();
    try {
      scratch.loadJson(JSON.stringify(doc));
      const plan = await planProjectWrite(null, {
        documentText: scratch.exportRon().document,
        textures: doc.textures,
        readTexture: async () => png,
      });
      const zip = await buildProjectZip(plan);
      const oversizedPng = new Uint8Array(30);
      oversizedPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
      const header = new DataView(oversizedPng.buffer);
      header.setUint32(8, 13);
      oversizedPng.set([0x49, 0x48, 0x44, 0x52], 12);
      header.setUint32(16, 8193);
      header.setUint32(20, 1);
      const oversizedPlan = await planProjectWrite(null, {
        documentText: scratch.exportRon().document,
        textures: doc.textures,
        readTexture: async () => oversizedPng,
      });
      const oversizedZip = await buildProjectZip(oversizedPlan);
      return {
        bytes: [...new Uint8Array(await zip.arrayBuffer())],
        oversized: [...new Uint8Array(await oversizedZip.arrayBuffer())],
        png: [...new Uint8Array(await png.arrayBuffer())],
      };
    } finally {
      scratch.dispose();
    }
  }, doc);
  async function load(bytes, name = "guest.zip") {
    const chooser = page.waitForEvent("filechooser");
    await click("Load library");
    await (
      await chooser
    ).setFiles({
      name,
      mimeType: "application/zip",
      buffer: Buffer.from(bytes),
    });
  }
  await load("not a zip");
  await dialog.getByRole("alert").waitFor();
  assert.equal(await source.count(), 0);
  await load(fixture.bytes);
  await source.waitFor();
  assert.match(
    await source.locator("option:checked").innerText(),
    /Guest library · guest.zip \(2\)/,
  );
  await click("Quiet wave");
  assert.equal(await selected.inputValue(), "wave");
  await click("Leap");
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="Source clip"]')?.value ===
      "jump_test",
  );
  const image = dialog.locator(".motionMonitor svg image").first();
  await image.waitFor();
  await dialog
    .locator('.motionMonitor svg svg[viewBox="1 2 4 5"] image')
    .first()
    .waitFor();
  const href = await image.getAttribute("href");
  assert.match(href, /^blob:/);
  assert.deepEqual(
    await page.evaluate(
      async (url) => [
        ...new Uint8Array(await (await fetch(url)).arrayBuffer()),
      ],
      href,
    ),
    fixture.png,
  );
  await capture("pack");
  assert.match(await page.locator("footer").innerText(), /r0\b/);
  assert.equal(await page.locator(".documentName").innerText(), doc.name);
  await click("Preview transfer");
  await click("Insert clip");
  const current = page.getByLabel("Clip", { exact: true });
  assert.equal(await current.inputValue(), "jump_test_copy");
  await click("Undo");
  await click("Transfer clip");
  await load(fixture.bytes, "second.zip");
  await source
    .locator("option")
    .filter({ hasText: "second.zip" })
    .waitFor({ state: "attached" });
  assert.equal(await source.locator("option").count(), 3);
  await click("Remove library");
  await source.selectOption({ index: 1 });
  assert.match(await source.locator("option:checked").innerText(), /guest.zip/);
  await click("Leap");
  await selected.waitFor();
  await image.waitFor();
  const removed = await image.getAttribute("href");
  await click("Remove library");
  assert.equal(await source.count(), 0);
  assert.equal(await selected.count(), 0);
  assert.equal(
    await page.evaluate(
      async (url) =>
        fetch(url).then(
          () => false,
          () => true,
        ),
      removed,
    ),
    true,
  );
  await capture("removed");
  await page.evaluate(() => {
    window.__decodeCalls = 0;
    window.__decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = function (...args) {
      window.__decodeCalls++;
      return window.__decode.apply(this, args);
    };
  });
  try {
    await load(fixture.oversized, "oversized.zip");
    await source
      .locator("option")
      .filter({ hasText: "oversized.zip" })
      .waitFor({ state: "attached" });
    await click("Quiet wave");
    await dialog
      .locator(".motionMonitor svg line")
      .first()
      .waitFor({ state: "attached" });
    assert.equal(await dialog.locator(".motionMonitor svg image").count(), 0);
    assert.equal(await page.evaluate(() => window.__decodeCalls), 0);
    await capture("oversized");
    await click("Remove library");
  } finally {
    await page.evaluate(() => {
      HTMLImageElement.prototype.decode = window.__decode;
    });
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS: invalid ZIP, both clips, original bytes, unchanged target, transfer/undo, reopen, remove/revoke, oversized art skipped",
  );
} catch (error) {
  await page?.screenshot({ path: resolve(dir, "failure.png") });
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
