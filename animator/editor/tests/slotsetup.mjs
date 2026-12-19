import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/slotsetup.mjs <capture-dir>");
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
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const field = (name) => page.locator(`.slotSetup [name="${name}"]`);
  const save = async (name) => {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    const path = `${dir}/${name}.json`;
    await (await pending).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  };
  const capture = async (name) => {
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await page.screenshot({ path: `${dir}/${name}.png` });
    return page.locator(".stage canvas").screenshot();
  };
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  const orbit = await save("orbit");
  await click("Setup");
  await click("Head");
  await click("Slots · 1");
  await field("blend").selectOption("screen");
  await click("Apply slot");
  const edited = await save("orbit-screen");
  assert.equal(edited.slots.find((s) => s.bone === "head").blend_mode, "screen");
  await capture("orbit-screen");
  await click("Undo");
  assert.deepEqual(await save("orbit-undo"), orbit);
  const image = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 96;
    c.height = 40;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#ff8759";
    ctx.fillRect(0, 0, 96, 40);
    ctx.fillStyle = "#fff4c2";
    ctx.fillRect(65, 0, 10, 40);
    return c.toDataURL().split(",")[1];
  });
  const path = `${dir}/stripe.png`;
  await writeFile(path, Buffer.from(image, "base64"));
  async function bind() {
    assert.equal(
      await page.getByLabel("Asset ID", { exact: true }).inputValue(),
      "arm.stripe",
    );
    await page.locator(".image-bindings input").setInputFiles(path);
    await page.getByText("1 / 1 bound").waitFor();
  }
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
  await field("asset").fill("bad id");
  await click("Create slot");
  assert.equal(await field("asset").evaluate((e) => e.validity.valid), false);
  await field("asset").fill("arm.stripe");
  await field("width").fill("96");
  await field("height").fill("40");
  await click("Create slot");
  await button("Apply slot").waitFor();
  const missing = await capture("missing");
  await bind();
  const bound = await capture("bound");
  assert(!bound.equals(missing));
  for (const [key, value] of Object.entries({
    px: "30",
    py: "10",
    degrees: "25",
    order: "-7",
  }))
    await field(key).fill(value);
  await field("blend").selectOption("multiply");
  await click("Apply slot");
  const posed = await capture("pivot");
  assert(!posed.equals(bound));
  await click("Undo");
  assert((await capture("undo")).equals(bound));
  assert.equal(await field("blend").inputValue(), "normal");
  await click("Redo");
  assert((await capture("redo")).equals(posed));
  assert.equal(await field("blend").inputValue(), "multiply");
  await click("New clip");
  await click("Create clip");
  const rotation = page.getByRole("spinbutton", { name: "Rotation" });
  await rotation.fill("60");
  await rotation.press("Enter");
  await capture("animated");
  const doc = await save("character");
  assert.equal(doc.clips[0].transform_tracks[0].node, "joint_1");
  const slot = doc.slots[0],
    art = doc.skins[0].slots[0].attachments[0];
  assert.equal(slot.default_attachment, art.id);
  assert.equal(slot.draw_order, -7);
  assert.equal(slot.blend_mode, "multiply");
  assert.equal(slot.layer, "base");
  assert.equal(slot.bone, "joint_1");
  assert.deepEqual(art.kind, {
    kind: "image",
    asset: "arm.stripe",
    size: { x: 96, y: 40 },
    region: null,
  });
  assert.deepEqual(art.pivot.offset, { x: 30, y: 10 });
  assert(Math.abs(art.pivot.rotation_rad - (25 * Math.PI) / 180) < 1e-6);
  const open = async (name) => {
    const [dialog] = await Promise.all([
      page.waitForEvent("dialog").then(async (prompt) => {
        await prompt.accept();
        return prompt;
      }),
      page.getByLabel("Project file").setInputFiles(`${dir}/${name}.json`),
    ]);
    assert.equal(dialog.type(), "confirm");
    assert.equal(
      dialog.message(),
      `Local image bindings will be cleared. Discard unsaved changes and open ${name}.json?`,
    );
    await page.locator(".tree").getByText("Joint 1", { exact: true }).click();
    await click("Setup");
    await click("Slots · 1");
    await page.getByText("0 / 1 bound").waitFor();
  };
  await open("character");
  await bind();
  await capture("rebound");
  assert.deepEqual(await save("reopened"), doc);
  for (const kind of ["rect", "circle"]) {
    await click("Add slot");
    await page.getByLabel("Artwork").selectOption(kind);
    await click("Create slot");
    await button("Slots · 2").waitFor();
    assert.equal(
      (await save(kind)).skins[0].slots[1].attachments[0].kind.kind,
      kind,
    );
    await click("Delete slot");
    await button("Slots · 1").waitFor();
  }
  await click("Delete slot");
  assert.equal((await save("removed")).slots.length, 0);
  await click("Undo");
  assert.deepEqual(await save("restored"), doc);
  await click("Redo");
  assert.equal((await save("deleted")).slots.length, 0);
  art.kind.region = [0, 0, 32, 32];
  doc.layers.push({ ...doc.layers[0], id: "front", name: "Front" });
  doc.clips[0].draw_order_tracks.push({
    slot: slot.id,
    keys: [{ time_s: 0, draw_order: 3 }],
  });
  await writeFile(`${dir}/import.json`, JSON.stringify(doc));
  await open("import");
  assert(await button("Delete slot").isDisabled());
  await field("layer").selectOption("front");
  await click("Apply slot");
  slot.layer = "front";
  assert.deepEqual(await save("protected"), doc);
  assert.deepEqual(errors, []);
  console.log("slot setup OK");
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
