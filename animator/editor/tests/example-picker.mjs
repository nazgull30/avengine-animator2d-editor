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
  const trigger = button("Examples");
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
    // Five example packs ship with the studio; the menu is built from the pack
    // table, so the list is exactly the directories the build found. Two of them
    // carry third-party art, and only those entries are marked.
    const packs = ["Fabric", "Orbit", "Ribbon", "Tank", "Vine"];
    await trigger.press("ArrowDown");
    const menu = page.getByRole("menu", { name: "Examples" });
    await menu.waitFor();
    const licensed = new Set(["Tank", "Vine"]);
    const items = menu.getByRole("menuitem");
    assert.equal(await items.count(), packs.length);
    for (const [index, label] of packs.entries()) {
      const item = items.nth(index);
      // The accessible name is the pack's own label: the licence marker is a
      // visual note, and no upstream product or vendor name reaches the menu.
      assert.equal((await item.innerText()).split("\n")[0], label);
      assert.equal(
        await item.locator(".characterPicker-license").count(),
        licensed.has(label) ? 1 : 0,
      );
      const title = await item.getAttribute("title");
      if (licensed.has(label)) {
        assert.match(title ?? "", new RegExp(`examples/${label.toLowerCase()}/license.txt`));
        // The notice reaches assistive technology too, not only the eye.
        assert.equal(await item.getAttribute("aria-label"), null);
        assert.match(
          (await item.evaluate((node) => node.textContent ?? "")),
          /Noncommercial art/,
        );
      } else assert.equal(title, null);
    }
    assert.doesNotMatch(await menu.innerText(), /esoteric|spine/i);
    // Marked entries stay listed with their marker when the open request runs.
    await page.keyboard.press("End");
    assert.equal(await page.locator(":focus").innerText(), "Vine\nNoncommercial art");
    await shot("characters");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    let confirmations = 0;
    page.on("dialog", async (dialog) => {
      if (dialog.type() === "confirm") confirmations++;
      await dialog.accept();
    });
    // Every shipped pack opens from the menu and starts on its documented
    // clip. `art` marks a pack that binds declared textures, so opening the
    // next example asks before clearing those bindings.
    // `licensed` marks art that ships under a third-party noncommercial licence.
    // The pack keeps that licence beside its document and the studio never
    // renames or drops it.
    const shipped = [
      { id: "fabric", label: "Fabric", skin: "fabric", firstClip: "breeze", art: true },
      { id: "orbit", label: "Orbit", skin: "orbit", firstClip: "wave", art: false },
      { id: "ribbon", label: "Ribbon", skin: "ribbon", firstClip: "travel", art: true },
      { id: "tank", label: "Tank", skin: "tank", firstClip: "drive", art: true, licensed: true },
      { id: "vine", label: "Vine", skin: "vine", firstClip: "grow", art: true, licensed: true },
    ];
    let expectedConfirmations = 0;
    for (const [index, pack] of shipped.entries()) {
      if (index > 0 && shipped[index - 1].art) expectedConfirmations++;
      await trigger.click();
      // A licensed entry's accessible name carries the notice, so the entry is
      // addressed by position rather than by an exact label match.
      await items.nth(index).click();
      await page.waitForFunction((skin) =>
        document.querySelector('select[aria-label="Skin"]')?.value === skin, pack.skin);
      assert.equal(await clip.inputValue(), pack.firstClip);
      const clips = await clip.locator("option").evaluateAll((items) =>
        items.map((item) => item.value));
      // The pack ships its documented clip first; every listed clip is
      // selectable and keeps its value.
      assert.ok(clips.includes(pack.firstClip),
        `expected ${pack.firstClip} in ${JSON.stringify(clips)}`);
      assert.equal(clips[0], pack.firstClip);
      for (const value of clips) {
        await clip.selectOption(value);
        assert.equal(await clip.inputValue(), value);
      }
      // A pack declares its own art or none; either way nothing is missing.
      assert.equal(await page.locator("footer .missing").count(), 0);
      await shot(`${pack.id}-${clips.at(-1)}`);
      await button("Setup").click();
      // Binding declared art is covered by bundled-images.mjs; here only the
      // absence of a missing-image report is asserted.
      assert.equal(await page.locator("footer .missing").count(), 0);
      console.log(pack.label, clips.join(","));
      assert.equal(confirmations, expectedConfirmations);
    }
    await button("Animate").click();
    assert.equal(confirmations, expectedConfirmations);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
