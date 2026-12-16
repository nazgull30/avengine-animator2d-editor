// Capture and acceptance for the example-pack character menu.
//
//   node tests/example-picker.mjs <capture-dir> [dist-dir] [packs|empty] [rig.json]
//
// With `packs` the build carries the example pack under `examples/` and the menu
// lists it; with `empty` the same build without that tree hides the menu entry
// and still opens a hand-picked rig. `rig.json` is an optional loose project the
// empty case opens after the menu check, by default the textured fixture, so the
// bindings region has art to report.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const fixtures = fileURLToPath(new URL("./fixtures/textured/rig.json", import.meta.url));
const [dir, dist = "dist", mode = "packs", looseFile = fixtures] = process.argv.slice(2);
assert(dir && ["packs", "empty"].includes(mode),
  "Usage: node tests/example-picker.mjs <capture-dir> [dist-dir] [packs|empty] [rig.json]");
await mkdir(dir, { recursive: true });
const server = await preview({
  build: { outDir: dist, emptyOutDir: false },
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const shot = (name) => page.screenshot({ path: join(dir, `${name}.png`) });
  const trigger = button("Characters");
  const clip = page.getByRole("combobox", { name: "Clip", exact: true });
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  if (mode === "empty") {
    assert.equal(await trigger.count(), 0);
    assert(await button("Open").isEnabled());
    await shot("standalone");
    if (looseFile) {
      await page.getByLabel("Project file", { exact: true }).setInputFiles(looseFile);
      await page.waitForFunction(() =>
        document.querySelector(".documentName")?.title?.endsWith(".json"));
      const clips = await clip.locator("option").evaluateAll((items) =>
        items.map((item) => item.value));
      assert.deepEqual(clips, ["aim_cycle"]);
      await button("Setup").click();
      const bindings = page.getByRole("region", { name: "Image bindings" });
      // The fixture declares two image ids and none are bound before an upload.
      assert.equal(await bindings.locator("h3 span").innerText(), "0 / 2 bound");
      await shot("standalone-loose");
    }
    console.log("PASS standalone without example packs");
  } else {
    // One example pack ships with the studio; the menu is built from the pack
    // table, so the list is exactly the directories the build found.
    const packs = ["Orbit"];
    await trigger.press("ArrowDown");
    const menu = page.getByRole("menu", { name: "Characters" });
    await menu.waitFor();
    assert.deepEqual(await menu.getByRole("menuitem").allTextContents(), packs);
    await page.keyboard.press("End");
    assert.equal(await page.locator(":focus").innerText(), "Orbit");
    await shot("characters");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    let confirmations = 0;
    page.on("dialog", async (dialog) => {
      if (dialog.type() === "confirm") confirmations++;
      await dialog.accept();
    });
    const id = "orbit";
    await trigger.click();
    await menu.getByRole("menuitem", { name: "Orbit", exact: true }).click();
    await page.waitForFunction((id) =>
      document.querySelector('select[aria-label="Skin"]')?.value === id, id);
    assert.equal(await clip.inputValue(), "wave");
    const clips = await clip.locator("option").evaluateAll((items) =>
      items.map((item) => item.value));
    // The example ships at least the documented Wave clip; every listed clip is
    // selectable and keeps its value.
    assert.ok(clips.includes("wave"), `expected a wave clip, got ${JSON.stringify(clips)}`);
    assert.equal(clips[0], "wave");
    for (const value of clips) {
      await clip.selectOption(value);
      assert.equal(await clip.inputValue(), value);
    }
    // The example rig is drawn from procedural shapes, so it declares no art and
    // reports nothing missing.
    assert.equal(await page.locator("footer .missing").count(), 0);
    await shot(`${id}-${clips.at(-1)}`);
    await button("Setup").click();
    // Binding a rig that declares no art is covered by bundled-images.mjs, which
    // uses a rig with declared parts; here only the absence of a missing-image
    // report is asserted.
    assert.equal(await page.locator("footer .missing").count(), 0);
    console.log("Orbit", clips.join(","));
    await button("Animate").click();
    assert.equal(confirmations, 0);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
