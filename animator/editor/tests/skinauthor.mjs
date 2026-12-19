import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/skinauthor.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const server = await preview({
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser, page;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  console.log(browser.version());
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("dialog", (d) => d.accept());
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const field = (name) => page.locator(`.slotSetup [name="${name}"]`);
  const select = (name) => page.getByRole("combobox", { name, exact: true });
  const skin = select("Skin"),
    art = select("Attachment");
  async function save(name, format = "JSON") {
    const pending = page.waitForEvent("download");
    await click(`Save ${format}`);
    const path = `${dir}/${name}.${format.toLowerCase()}`;
    await (await pending).saveAs(path);
    return format === "JSON" ? JSON.parse(await readFile(path, "utf8")) : path;
  }
  async function capture(name) {
    await page.evaluate(
      () =>
        new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(() => r())),
        ),
    );
    await page.screenshot({ path: `${dir}/${name}.png` });
    return page.locator(".stage canvas").screenshot();
  }
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await click("New project");
  // The mounted Setup panel adds one joint under the selected root.
  const skeleton = page.locator(".skeletonEdit");
  await skeleton
    .getByRole("spinbutton", { name: "World X", exact: true })
    .fill("80");
  await skeleton
    .getByRole("spinbutton", { name: "World Y", exact: true })
    .fill("0");
  await click("Place joint");
  await click("Slots · 0");
  await select("Artwork").selectOption("rect");
  await field("width").fill("155");
  await field("height").fill("35");
  await click("Create slot");
  const base = await save("base");
  const original = await capture("original");
  await click("Add alternate");
  await field("artName").fill("Disc");
  await select("Artwork").selectOption("circle");
  await field("radius").fill("64");
  await click("Create attachment");
  const disc = await art.inputValue();
  assert(await button("Delete slot").isDisabled());
  await click("Undo");
  assert.deepEqual(await save("undo-art"), base);
  await click("Redo");
  await art.selectOption(disc);
  await click("Set default");
  const variant = await save("variant");
  assert.equal(variant.slots[0].default_attachment, disc);
  assert(!original.equals(await capture("disc")));
  const local = page.locator(".skinPreview canvas");
  const revision = async () =>
    (await page.locator("footer").innerText()).match(/\br\d+\b/)[0];
  assert.equal(await local.count(), 0);
  await click("Add alternate");
  await field("artName").fill("Flag");
  await field("asset").fill("flag");
  await field("width").fill("100");
  await field("height").fill("50");
  await field("px").fill("90");
  await field("degrees").fill("90");
  await click("Create attachment");
  const flag = await art.inputValue();
  const withFlag = await save("with-flag");
  const flagRevision = await revision();
  const png = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 100;
    c.height = 50;
    const g = c.getContext("2d");
    g.fillStyle = "#ff7733";
    g.fillRect(0, 0, 100, 50);
    g.fillStyle = "#ffdd88";
    g.fillRect(0, 0, 30, 50);
    return c.toDataURL().split(",")[1];
  });
  await page
    .locator(".image-bindings input")
    .setInputFiles({
      name: "flag.png",
      mimeType: "image/png",
      buffer: Buffer.from(png, "base64"),
    });
  await page.getByText("1 / 1 bound").waitFor();
  await local.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await capture("bound-preview");
  const pixels = await local.evaluate((el) => {
    const g = el.getContext("2d");
    return [
      [290, 50],
      [290, 160],
      [150, 96],
    ].map(([x, y]) => Array.from(g.getImageData(x, y, 1, 1).data));
  });
  assert.deepEqual(pixels, [
    [255, 119, 51, 255],
    [255, 221, 136, 255],
    [0, 0, 0, 0],
  ]);
  await art.selectOption(disc);
  assert.equal(await local.count(), 0);
  await art.selectOption(flag);
  assert.equal(await revision(), flagRevision);
  assert.deepEqual(await save("after-preview"), withFlag);
  await click("Undo");
  assert.deepEqual(await save("undo-flag"), variant);
  await click("Duplicate skin");
  const copy = await skin.inputValue();
  assert.notEqual(copy, base.default_skin);
  await click("Undo");
  assert.equal(await skin.inputValue(), base.default_skin);
  assert.deepEqual(await save("undo-copy"), variant);
  await click("Redo");
  await skin.selectOption(copy);
  await field("skinName").fill("Night");
  await click("Rename skin");
  await field("radius").fill("20");
  await click("Apply slot");
  assert.equal(await skin.inputValue(), copy);
  await click("Add alternate");
  await select("Artwork").selectOption("rect");
  await field("artName").fill("Blade");
  await field("height").fill("210");
  await field("px").fill("105");
  await field("degrees").fill("30");
  await click("Create attachment");
  const blade = await art.inputValue();
  await click("Move first");
  const draft = await save("night");
  assert.deepEqual(draft.skins[0], variant.skins[0]);
  assert.deepEqual(draft.slots, variant.slots);
  assert.equal(draft.skins[1].name, "Night");
  const [first, second] = draft.skins[1].slots[0].attachments;
  assert.equal(first.id, blade);
  assert.equal(second.kind.radius, 20);
  const ids = draft.skins.flatMap((s) =>
    s.slots[0].attachments.map((a) => a.id),
  );
  assert.equal(new Set(ids).size, 5);
  const nightRevision = await revision();
  await local.evaluate((el) => el.scrollIntoView({ block: "nearest" }));
  const blank = await capture("alternate");
  const bladePreview = await local.screenshot();
  await art.selectOption(second.id);
  assert(!bladePreview.equals(await local.screenshot()));
  assert(blank.equals(await capture("circle-preview")));
  await skin.selectOption(base.default_skin);
  assert.equal(await local.count(), 0);
  await skin.selectOption(copy);
  await art.selectOption(blade);
  assert(bladePreview.equals(await local.screenshot()));
  assert.equal(await revision(), nightRevision);
  assert.deepEqual(await save("after-switch"), draft);
  await click("Make default");
  const promoted = await save("promoted");
  assert.equal(promoted.default_skin, copy);
  assert.equal(promoted.slots[0].default_attachment, blade);
  await click("Undo");
  assert.deepEqual(await save("undo-default"), draft);
  await click("Redo");
  assert.deepEqual(await save("redo-default"), promoted);
  await capture("default");
  await click("New clip");
  await click("Create clip");
  assert.equal(await local.count(), 0);
  await click("Next frame");
  await art.selectOption(second.id);
  await click("Add attachment key");
  const keyed = await save("keyed");
  assert.equal(
    keyed.clips[0].attachment_tracks[0].keys[0].attachment,
    second.id,
  );
  const frame = await capture("keyed");
  await click("Undo");
  assert(!frame.equals(await capture("undo-key")));
  await click("Redo");
  assert(frame.equals(await capture("redo-key")));
  await skin.selectOption(base.default_skin);
  assert(!frame.equals(await capture("other-skin")));
  await click("Setup");
  await click("Slots · 1");
  await click("Make default");
  const restored = await save("previous");
  assert.deepEqual(restored.clips, keyed.clips);
  assert.deepEqual(restored.slots, variant.slots);
  assert.deepEqual(restored.skins, keyed.skins);
  await click("Undo");
  const ron = await save("project", "RON");
  await page.getByLabel("Project file").setInputFiles(ron);
  await page.locator(".tree").getByText("Joint 1", { exact: true }).click();
  assert.equal(await skin.inputValue(), copy);
  assert.deepEqual(await save("reopened"), keyed);
  keyed.layers[0].locked = true;
  const path = `${dir}/locked.json`;
  await writeFile(path, JSON.stringify(keyed));
  await page.getByLabel("Project file").setInputFiles(path);
  await page.locator(".tree").getByText("Joint 1", { exact: true }).click();
  await click("Setup");
  await click("Slots · 1");
  await skin.selectOption(base.default_skin);
  assert(await button("Make default").isDisabled());
  assert.equal(await button("Add alternate").count(), 0);
  assert.equal(await button("Apply slot").count(), 0);
  assert.deepEqual(await save("unchanged"), keyed);
  // A skin may have an empty group or no group at all. Never null out
  // another skin's default just to promote an incomplete skin.
  for (const empty of [true, false]) {
    const partial = structuredClone(keyed);
    partial.name = `Partial ${empty}`;
    partial.layers[0].locked = false;
    if (empty) partial.skins[0].slots[0].attachments = [];
    else partial.skins[0].slots = [];
    const file = `${dir}/partial-${empty}.json`;
    await writeFile(file, JSON.stringify(partial));
    await page.getByLabel("Project file").setInputFiles(file);
    // The name marks when the opened document replaces the workspace, so the
    // next click cannot target the previous tree while the file is parsed.
    await page
      .locator(".documentName")
      .filter({ hasText: partial.name })
      .waitFor();
    await page.locator(".tree").getByText("Joint 1", { exact: true }).click();
    await click("Setup");
    await click("Slots · 1");
    await skin.selectOption(base.default_skin);
    assert(await button("Make default").isDisabled());
    await select("Artwork").selectOption("rect");
    await click("Create attachment");
    assert(await button("Make default").isEnabled());
    const repaired = await save(`filled-${empty}`);
    assert.equal(repaired.skins[0].slots[0].attachments.length, 1);
    assert.deepEqual(repaired.skins[1], partial.skins[1]);
    assert.deepEqual(repaired.clips, partial.clips);
    await click("Undo");
    assert.deepEqual(await save(`partial-undo-${empty}`), partial);
  }
  assert.deepEqual(errors, []);
  console.log("skin authoring OK");
} catch (e) {
  if (page) {
    console.error(await page.locator("footer").innerText());
    await page.screenshot({ path: `${dir}/failure.png` });
  }
  throw e;
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
