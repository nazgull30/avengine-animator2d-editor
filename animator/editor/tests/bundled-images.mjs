import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { preview } from "vite";

// Real Open of an art-dependent project in a fresh isolated Chromium. A rig that
// declares art binds only what the user supplies: opening the file reports every
// declared id as missing, an upload binds it, a JSON round-trip and a recovered
// draft keep the same declarations, and a custom attachment stays unbound.
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
const dist = process.argv[3] ?? "dist";
const rig =
  process.argv[4] ??
  fileURLToPath(new URL("./fixtures/textured/rig.json", import.meta.url));
const partsRoot = join(fileURLToPath(new URL("./fixtures/textured/parts", import.meta.url)));
assert(dir, "Usage: node tests/bundled-images.mjs <capture-dir> [dist-dir] [rig.json]");
await mkdir(dir, { recursive: true });
const profile = join(dir, "chromium-profile");
await rm(profile, { recursive: true, force: true });
const server = await preview({
  build: { outDir: dist, emptyOutDir: false },
  preview: { outDir: dist, host: "127.0.0.1", port: 0, open: false },
});
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    viewport: { width: 1440, height: 900 },
  });
  const page = context.pages()[0] ?? (await context.newPage());
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const canvas = page.locator(".stage canvas");
  const footer = page.locator("footer");
  const missingButton = page.locator("footer .missing");
  const shot = (label) => page.screenshot({ path: `${dir}/${label}.png` });

  async function missing() {
    if (!(await missingButton.count())) return 0;
    const text = await missingButton.innerText();
    const count = Number(text.match(/(\d+) missing/)?.[1]);
    assert(Number.isInteger(count) && count > 0, `unexpected missing text ${text}`);
    return count;
  }

  async function settle() {
    await page.locator('.project button[aria-label="New project"]:enabled').waitFor();
    await canvas.waitFor();
  }

  async function open(path, name = basename(path)) {
    const chooser = page.waitForEvent("filechooser");
    // The editor asks before a file replaces a project that changed since it was
    // opened; an accepted confirm is the intended answer for these fixtures.
    const acceptConfirm = (dialog) => {
      if (dialog.type() === "confirm") void dialog.accept();
    };
    page.on("dialog", acceptConfirm);
    try {
      await button("Open").click();
      await (await chooser).setFiles(path);
      await page.waitForFunction(
        (wanted) => document.querySelector("footer .documentName")?.title === wanted,
        name,
      );
    } finally {
      page.off("dialog", acceptConfirm);
    }
    await settle();
  }

  async function bindings() {
    await button("Setup").click();
    const section = page.getByRole("region", { name: "Image bindings" });
    await section.waitFor();
    const summary = await section.locator("h3 span").innerText();
    const match = summary.match(/^(\d+) \/ (\d+) bound$/);
    assert(match, `unexpected bindings summary ${summary}`);
    const options = await section.locator("option").allInnerTexts();
    return {
      bound: Number(match[1]),
      total: Number(match[2]),
      missingIds: options.filter((text) => text.endsWith("· Missing")).map((text) => text.replace(" · Missing", "")),
    };
  }

  /** Upload one part for the currently selected asset id. */
  async function upload(id, file) {
    const section = page.getByRole("region", { name: "Image bindings" });
    await section.locator("select").selectOption(id);
    const chooser = page.waitForEvent("filechooser");
    await page.locator(".ib-drop").click();
    await (await chooser).setFiles(join(partsRoot, file));
    await page.locator(".ib-status[data-bound=true]").waitFor();
  }

  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  const results = {};

  // 1. A rig that declares two images and ships none of them.
  await open(rig);
  const before = await bindings();
  await shot("01-external-art-open");
  assert.equal(before.total, 2, `the rig declares ${before.total} images`);
  assert.equal(before.bound, 0, "nothing is bound before an upload");
  assert.deepEqual([...before.missingIds].sort(), ["body", "head"]);
  assert.equal(await missing(), before.total, "every declared id is reported missing");
  results.opened = before;

  // 2. Both uploads bind, and the footer stops reporting missing images.
  await upload("body", "body.png");
  await upload("head", "head.png");
  const bound = await bindings();
  await shot("02-part-uploads");
  assert.equal(bound.bound, bound.total, "every declared id is bound after its upload");
  assert.deepEqual(bound.missingIds, []);
  assert.equal(await missing(), 0, "a fully bound rig reports nothing missing");
  results.uploads = bound;

  // 3. The JSON export keeps the declarations and reopens without binding them:
  //    a plain file project carries paths, not art.
  await button("Animate").click();
  const pending = page.waitForEvent("download");
  await button("Save JSON").click();
  const json = join(dir, "rig-export.json");
  await (await pending).saveAs(json);
  const document = JSON.parse(await readFile(json, "utf8"));
  assert.deepEqual(Object.keys(document.textures).sort(), ["body", "head"]);
  await open(json);
  const reopened = await bindings();
  await shot("03-json-reopen");
  assert.equal(reopened.total, before.total);
  // A file project carries paths, not art: reopening drops the previous
  // bindings and reports every declared id as missing again.
  assert.equal(reopened.bound, 0, "the reopened project binds nothing on its own");
  assert.equal(await missing(), reopened.total);
  results.reopened = reopened;

  // 4. An extra attachment outside the declared map stays unbound.
  document.name = "Mixed";
  document.skins[0].slots[0].attachments.push({
    id: "custom.custom_prop",
    name: "Custom prop",
    pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
    kind: {
      kind: "image",
      asset: "custom_prop",
      region: null,
      size: { x: 16, y: 16 },
    },
  });
  const mixed = join(dir, "mixed.json");
  await writeFile(mixed, JSON.stringify(document));
  await button("Animate").click();
  await open(mixed);
  const mixedBound = await bindings();
  await shot("04-mixed-custom");
  assert.deepEqual([...mixedBound.missingIds].sort(), ["body", "custom_prop", "head"]);
  assert.equal(mixedBound.bound, 0);
  assert.equal(await missing(), 3, "every declared id of a fresh open is missing");
  results.mixed = mixedBound;
  await button("Animate").click();

  // 5. Recovery: the draft of an art-dependent project restores its declarations
  //    and still reports the same unbound ids.
  {
    await open(mixed);
    await page.locator(".tree").getByText("Body", { exact: true }).click();
    const rotation = page.getByRole("spinbutton", { name: "Rotation" });
    await rotation.fill("7");
    await rotation.press("Enter");
    await footer.getByText("Unsaved changes").waitFor();
    // Wait for the debounced write to land, not for a guessed delay.
    await page.locator('.draftTrigger[data-state="saved"]').waitFor();
    page.once("dialog", (dialog) => dialog.accept());
    await page.reload();
    await canvas.waitFor();
    await page.getByRole("button", { name: "Autosave & recovery" }).click();
    const dialog = page.getByRole("dialog", { name: "Autosave & recovery" });
    await dialog.waitFor();
    // The list loads asynchronously; "No local drafts yet." ends the wait.
    await page.waitForFunction(() => {
      const list = document.querySelector('dialog[aria-label="Autosave & recovery"]');
      if (!list) return false;
      return (
        list.textContent.includes("No local drafts yet.") ||
        [...list.querySelectorAll("button")].some(
          (item) => item.textContent.trim() === "Restore",
        )
      );
    });
    await shot("05-recovery-list");
    const drafts = await dialog.getByRole("button", { name: "Restore", exact: true }).count();
    assert(drafts > 0, `no local draft was offered: ${await dialog.innerText()}`);
    page.once("dialog", (prompt) => prompt.accept());
    await dialog.getByRole("button", { name: "Restore", exact: true }).first().click();
    await settle();
    const restored = await bindings();
    await shot("06-recovery-restored");
    const restoredMissing = await missing();
    assert.deepEqual(restored, mixedBound, "a restored draft left declared ids unbound");
    assert.equal(restoredMissing, mixedBound.total);
    results.recovery = { drafts, restored, missing: restoredMissing };
  }

  assert.deepEqual(errors, [], `page errors: ${errors.join("; ")}`);
  console.log("PASS", JSON.stringify(results));
} finally {
  await context?.close();
  await server.close();
}
