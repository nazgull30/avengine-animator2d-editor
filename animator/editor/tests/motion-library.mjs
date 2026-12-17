import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/motion-library.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const doc = JSON.parse(await readFile("demo/orbit.json", "utf8"));
doc.name = "Library test";
doc.clips.push({ ...doc.clips[0], id: "jump_test", name: "Leap" });
const server = await createServer({
  cacheDir: resolve(dir, ".vite"),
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
let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const dialog = page.getByRole("dialog", { name: "Transfer clip" });
  const button = (name) => dialog.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const field = (name) => dialog.getByLabel(name, { exact: true });
  const capture = (name) => page.screenshot({ path: `${dir}/${name}.png` });
  async function open(project = doc) {
    const picker = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await (
      await picker
    ).setFiles({
      name: "library.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(project)),
    });
    await page
      .locator(".documentName")
      .filter({ hasText: project.name })
      .waitFor();
    await page
      .getByRole("button", { name: "Transfer clip", exact: true })
      .click();
    await dialog.waitFor();
  }
  await page.goto(server.resolvedUrls.local[0], { timeout: 30000 });
  await open();
  await click("Save current clip");
  await field("Project clip").selectOption("jump_test");
  assert.equal(await field("Category").inputValue(), "jump");
  await field("Category").selectOption("run");
  await field("Label").fill("My leap");
  await capture("save");
  await click("Save motion");
  await button("My leap").waitFor();
  await click("Save current clip");
  await click("Save motion");
  await dialog.getByRole("alert").waitFor();
  console.log("Duplicate:", await dialog.getByRole("alert").innerText());
  await page.reload();
  await open();
  await click("Run");
  const searchBox = field("Search motions");
  await searchBox.fill("my leap");
  await button("My leap").waitFor();
  assert.equal(await button("Wave · Orbit").count(), 0);
  await searchBox.fill("wave");
  await button("Wave · Orbit").waitFor();
  assert.equal(await button("My leap").count(), 0);
  await searchBox.fill("no such motion");
  await dialog.getByText(/No motions match/).waitFor();
  await searchBox.fill("");
  await button("My leap").waitFor();
  await click("My leap");
  assert.equal(await field("Source clip").inputValue(), "jump_test");
  await dialog.getByText(/Compatible rig: all \d+ source joints map to Library test/).waitFor();
  await click("Preview transfer");
  await button("Insert clip").waitFor();
  await dialog.locator("canvas").waitFor();
  await capture("preview");
  assert.match(await page.locator("footer").innerText(), /r0\b/);
  await click("Insert clip");
  const current = page.getByLabel("Clip", { exact: true });
  assert.equal(await current.inputValue(), "jump_test_copy");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  assert.equal(
    await current.locator('option[value="jump_test_copy"]').count(),
    0,
  );
  await page
    .getByRole("button", { name: "Transfer clip", exact: true })
    .click();
  await click("Run");
  await click("My leap");
  await field("Source clip").waitFor();
  page.once("dialog", (d) => d.dismiss());
  await click("Delete My leap");
  await button("My leap").waitFor();
  page.once("dialog", (d) => d.accept());
  await click("Delete My leap");
  await button("My leap").waitFor({ state: "detached" });
  assert.equal(await field("Source clip").count(), 0);
  await click("Other");
  await click("Reach · Orbit");
  assert.equal(await field("Source clip").inputValue(), "clip-e0b08d383cd261bab5f937e19870dcb5");
  await capture("bundled");
  await page.reload();
  await open();
  await click("Run");
  await dialog.getByText(/No motions here/).waitFor();
  assert.equal(await button("My leap").count(), 0);
  await click("Other");
  await button("Wave · Orbit").press("Enter");
  assert.equal(await field("Source clip").inputValue(), "wave");
  const inserted = await field("New clip ID").inputValue();
  assert.equal(inserted, "wave_copy");
  await click("Preview transfer");
  await button("Insert clip").waitFor();
  await dialog.locator("canvas").waitFor();
  await capture("wave-preview");
  await click("Insert clip");
  assert.equal(await current.inputValue(), inserted);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  assert.equal(await current.locator(`option[value="${inserted}"]`).count(), 0);
  assert.equal(await current.locator(`option[value="${inserted}"]`).count(), 0);
  await page
    .getByRole("button", { name: "Transfer clip", exact: true })
    .click();
  const incompatible = structuredClone(doc);
  const rename = new Map(
    incompatible.skeleton.nodes.map((node, i) => [node.id, `joint_${i}`]),
  );
  for (const node of incompatible.skeleton.nodes) {
    node.id = rename.get(node.id);
    node.name = `Joint ${node.id}`;
    node.parent = node.parent ? rename.get(node.parent) : null;
  }
  for (const slot of incompatible.slots) slot.bone = rename.get(slot.bone);
  for (const clip of incompatible.clips)
    for (const track of clip.transform_tracks)
      if (rename.has(track.node)) track.node = rename.get(track.node);
  const clipsBefore = await current.locator("option").allTextContents();
  const revisionBefore = await page.locator("footer").innerText();
  await dialog.getByLabel("Source project").setInputFiles({
    name: "unrelated.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(incompatible)),
  });
  await dialog.getByText(/Incompatible rig: no source joint matches/).waitFor();
  await capture("incompatible");
  await click("Preview transfer");
  await dialog.getByRole("alert").waitFor();
  assert.match(await dialog.getByRole("alert").innerText(), /map|mapped/i);
  assert.equal(await page.locator("footer").innerText(), revisionBefore);
  await click("Cancel");
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(await current.locator("option").allTextContents(), clipsBefore);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: save, duplicate, reload, search across categories, compatible/incompatible transfer, preview, insert/undo, preserved refusal, dismiss/confirm delete, bundled categories",
  );
} catch (error) {
  const page = browser?.contexts()[0]?.pages()[0];
  if (page) await page.screenshot({ path: `${dir}/failure.png` });
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
