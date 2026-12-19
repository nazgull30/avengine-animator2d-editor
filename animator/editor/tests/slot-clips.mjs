// From animator/editor: node --test tests/slot-clips.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";
import { createServer } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");

test("sampled slot clipping matches decoded WebM", { timeout: 120000 }, async (t) => {
  const server = await createServer({ server: { host: "127.0.0.1", port: 0, hmr: false } });
  t.after(() => server.close());
  await server.listen();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(15000);
  page.on("dialog", dialog => dialog.accept());
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const open = async file => {
    await page.getByLabel("Project file").setInputFiles(file);
    const slots = page.getByRole("button", { name: /^Slots ·/ });
    await slots.waitFor({ state: "hidden" });
    await click("Setup");
    await slots.click();
    await page.getByText(/^Range masks ·/).click();
  };
  const save = async () => {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    return JSON.parse(await readFile(await (await pending).path(), "utf8"));
  };
  const file = doc => ({ name: "moving.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await open(file(await page.evaluate(async () => (await import("/tests/slot-clips.browser.js")).movingFixture())));
  const red = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "red";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL().split(",")[1];
  });
  await page.getByLabel("Asset ID", { exact: true }).selectOption("image");
  await page.locator(".image-bindings input").setInputFiles({
    name: "image.png", mimeType: "image/png", buffer: Buffer.from(red, "base64"),
  });
  await page.getByText(/1 \/ \d+ bound/).waitFor();
  const stage = () => page.locator(".stage canvas").screenshot();
  // The mask editing overlay is a sibling SVG painted over the canvas box, so
  // an element screenshot would include its translucent polygon and vertex
  // circles. These checks judge the rendered artwork, not the editing chrome,
  // and a seek redraws asynchronously, so a capture waits for two equal shots.
  await page.addStyleTag({ content: ".maskHandles { visibility: hidden !important; }" });
  const settle = async () => {
    let shot = await stage();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await page.waitForTimeout(50);
      const next = await stage();
      if (Buffer.compare(shot, next) === 0) return next;
      shot = next;
    }
    return shot;
  };
  await click("Add range mask");
  const form = page.locator(".rangeMask");
  const bone = form.getByRole("combobox", { name: "Bone", exact: true });
  await bone.selectOption("carrier");
  await form.getByLabel("Start slot").selectOption("mesh");
  await form.getByText(/End slot must/).waitFor();
  await form.getByLabel("End slot").selectOption("image");
  await form.getByLabel(/polygon/).fill("-40,65\n-40,-65\n100,0");
  await click("Apply range mask");
  const normal = await settle();
  const edit = () => click("Edit Range 1 · mesh – image");
  await edit();
  await form.getByLabel("Invert").check();
  await form.getByRole("button", { name: "Cancel" }).click();
  assert.ok(normal.equals(await settle()), "cancel changed stage");
  await edit();
  assert.equal(await form.getByLabel("Invert").isChecked(), false);
  await form.getByLabel("Invert").check();
  await click("Apply range mask");
  assert.ok(!normal.equals(await settle()), "invert did not change live stage");
  assert.equal((await save()).slot_range_masks[0].invert, true);
  await click("Undo");
  const authored = await save();
  assert.equal(authored.slot_range_masks[0].invert, false);
  await click("Redo");
  assert.equal((await save()).slot_range_masks[0].invert, true);
  await open(file(authored));
  await edit();
  assert.equal(await bone.inputValue(), "carrier");
  await click("Remove range mask");
  assert.deepEqual((await save()).slot_range_masks ?? [], []);
  await click("Undo");
  assert.deepEqual((await save()).slot_range_masks, authored.slot_range_masks);
  await open("../../examples/orbit/animator.ron");
  await click("Add range mask");
  await click("Apply range mask");
  assert.equal((await save()).slot_range_masks.length, 1);
  await click("Undo");
  assert.deepEqual((await save()).slot_range_masks ?? [], []);
  // Run offscreen renderers without a competing live editor WebGL context.
  await page.route("**/render.html", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto(new URL("render.html", server.resolvedUrls.local[0]).href);
  const results = await page.evaluate(async doc => (await import("/tests/slot-clips.browser.js")).compare(doc), authored);
  console.table(results);
});
