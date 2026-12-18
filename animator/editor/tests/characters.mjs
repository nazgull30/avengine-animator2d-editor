import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
const dist = process.argv[3] ?? "dist";
assert(dir, "Usage: node tests/characters.mjs <capture-dir> [dist-dir]");
await mkdir(dir, { recursive: true });
const server = await preview({
  build: { outDir: dist, emptyOutDir: false },
  preview: { outDir: dist, host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const trigger = button("Examples");
  const first = page.getByRole("menuitem", { name: "Fabric", exact: true });
  const orbit = page.getByRole("menuitem", { name: "Orbit", exact: true });
  const clip = page.getByLabel("Clip", { exact: true });
  const canvas = page.locator(".stage canvas");
  const footer = page.locator("footer");
  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  await trigger.press("Enter");
  await first.waitFor();
  // The menu opens on its first entry, which is the alphabetically first pack.
  assert(await first.evaluate((item) => item === document.activeElement));
  await page.screenshot({ path: `${dir}/characters.png` });
  await page.keyboard.press("Escape");
  await orbit.waitFor({ state: "hidden" });
  assert(await trigger.evaluate((item) => item === document.activeElement));
  await trigger.click();
  await orbit.waitFor();
  await page.locator(".brand svg").first().click();
  await orbit.waitFor({ state: "hidden" });
  const chooser = page.waitForEvent("filechooser");
  await button("Open").click();
  assert.equal(await (await chooser).element().getAttribute("aria-label"), "Project file");

  const rotation = page.getByRole("spinbutton", { name: "Rotation" });
  await rotation.fill("35");
  await rotation.press("Enter");
  const dirty = await footer.innerText();
  async function choose(action) {
    await trigger.click();
    const prompt = page.waitForEvent("dialog");
    const opening = action === "dismiss" ? orbit.click() : orbit.press("Enter");
    const dialog = await prompt;
    const message = dialog.message();
    await dialog[action]();
    await opening;
    assert.match(message, /Discard unsaved changes and open orbit\.ron/);
    await button("Open").waitFor();
  }
  await choose("dismiss");
  assert.equal(await footer.innerText(), dirty);
  assert.equal(await clip.inputValue(), "wave");
  await choose("accept");
  // The open binds the example's portable artwork after the document loads, so
  // wait for the remounted project before screenshotting its stage canvas.
  await page.waitForFunction(
    () => document.querySelector(".documentName")?.textContent?.trim() === "Orbit",
  );
  await canvas.waitFor();
  assert.equal(await clip.inputValue(), "wave");
  assert.doesNotMatch(await footer.innerText(), /missing|Cannot/);
  const ids = await clip.locator("option").evaluateAll((options) => options.map((o) => o.value));
  const labels = await clip.locator("option").evaluateAll((options) => options.map((o) => o.textContent));
  assert.ok(ids.includes("wave"), `expected the example's wave clip, got ${JSON.stringify(ids)}`);
  assert.match(labels[ids.indexOf("wave")], /Wave/);
  assert.deepEqual(
    await clip.locator("option").evaluateAll((options) => options.map((o) => o.value)),
    ids,
  );
  // The example rig is drawn from procedural shapes, so rendering is checked by
  // the stage producing drawn pixels rather than by a particular artwork colour.
  const png = await canvas.screenshot({ path: `${dir}/orbit.png` });
  const drawn = await page.evaluate(async (data) => {
    const bitmap = await createImageBitmap(await (await fetch(data)).blob());
    const { width, height } = bitmap;
    const ctx = new OffscreenCanvas(width, height).getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    let count = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3] > 0) count++;
    return count;
  }, `data:image/png;base64,${png.toString("base64")}`);
  assert(drawn > 1000, `Expected drawn shapes, found ${drawn} opaque pixels`);
  for (const [index, id] of ids.entries()) {
    await clip.selectOption(id);
    assert.equal(await clip.inputValue(), id);
    assert((await clip.locator("option:checked").innerText()).includes(labels[index]));
  }
  assert.deepEqual(errors, []);
  console.log({ ids, drawn });
} finally {
  await browser?.close();
  await server.httpServer.close();
}
