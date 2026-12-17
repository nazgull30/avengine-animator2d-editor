// Named export profile regression in loopback Chromium.
//
// Two layers of evidence:
//   * the validation module checks the stored shape directly: documented
//     defaults, clamping, a format from a newer build, duplicate names, the
//     profile cap, a damaged payload and the repair a later save performs;
//   * the production Orbit project drives the real Export Video dialog: a sheet
//     profile is saved with its own grid, the payload keeps no clip id, a page
//     reload re-applies the profile and the second export writes the same PNG
//     dimensions, a WebP profile saves, reloads and exports WebP, and a foreign
//     or damaged entry still opens on the defaults.
//
//   CHROMIUM_PATH=... NODE_PATH=... node tests/export-profiles.mjs <capture-dir>
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/export-profiles.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

const root = fileURLToPath(new URL("../", import.meta.url));
const KEY = "avengine.animator.exportProfiles";

/** PNG IHDR width and height. */
function pngSize(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return [view.getUint32(16), view.getUint32(20)];
}

let server;
let browser;
try {
  server = await createServer({
    root,
    server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
    logLevel: "error",
  });
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().includes("404 (Not Found)")) {
      errors.push(message.text());
    }
  });
  await page.goto(origin);

  const validation = await page.evaluate(async () => {
    const module = await import("/tests/export-profiles.browser.ts");
    return module.validation();
  });
  assert.equal(validation.saved, "Sheet 96");
  console.log("PASS validation: defaults, clamping, unknown format, damaged payload");

  const button = (name) => page.getByRole("button", { name, exact: true }).first();
  const stored = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), KEY);

  async function openOrbit() {
    await button("Help").click();
    await page
      .locator(".helpList button")
      .filter({ hasText: /Orbit:/ })
      .click();
    await button("Open Orbit example").click();
    await page.locator('footer .documentName[title="orbit.ron"]').waitFor();
    await page.locator(".stage canvas").waitFor();
  }

  async function openDialog() {
    await button("Export Video").click();
    const dialog = page.getByRole("dialog", { name: "Export Video" });
    await dialog.waitFor();
    return dialog;
  }

  async function closeDialog(dialog) {
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  }

  await openOrbit();
  let dialog = await openDialog();
  // The select label also carries its option text, so target the control itself.
  const profileSelect = () => dialog.locator(".videoProfiles select");
  const profileName = dialog.getByLabel("Profile name", { exact: true });
  assert.equal(await profileSelect().inputValue(), "", "a first run selects Defaults");
  assert.equal(await dialog.getByLabel("Cell width (px)", { exact: true }).count(), 0);

  // A sheet grid tuned in the dialog, saved under a name.
  await dialog.getByLabel("Sprite sheet", { exact: true }).check();
  await dialog.getByLabel("Cell width (px)", { exact: true }).fill("96");
  await dialog.getByLabel("Cell height (px)", { exact: true }).fill("72");
  await dialog.getByLabel("Padding (px)", { exact: true }).fill("6");
  await dialog.getByLabel("Columns", { exact: true }).fill("7");
  await profileName.fill("Sheet 96");
  await dialog.getByRole("button", { name: "Save profile", exact: true }).click();
  assert.equal(await profileSelect().inputValue(), "Sheet 96");

  const saved = await stored();
  assert.equal(saved.version, 1);
  assert.equal(saved.selected, "Sheet 96");
  assert.equal(saved.profiles.length, 1);
  assert.deepEqual(
    Object.keys(saved.profiles[0]).sort(),
    ["alpha", "background", "format", "limitKb", "name", "preset", "repeats", "sheet"],
  );
  assert.equal(saved.profiles[0].format, "sheet");
  assert.deepEqual(saved.profiles[0].sheet, {
    cellWidth: 96,
    cellHeight: 72,
    padding: 6,
    columns: 7,
  });
  assert(!JSON.stringify(saved).includes('"clip"'), "a profile stores no clip reference");
  assert(!JSON.stringify(saved).includes('"skin"'), "a profile stores no skin reference");

  // 48 frames at 24 fps on a 7 column grid: 7 * 96 + 8 * 6 x 7 * 72 + 8 * 6.
  const sheetLink = () => dialog.getByRole("link", { name: "Download Sprite sheet" });
  await button("Export Sprite sheet").click();
  await sheetLink().or(dialog.getByRole("alert")).first().waitFor({ timeout: 120_000 });
  assert(await sheetLink().isVisible(), await dialog.innerText());
  assert.match(
    await dialog.getByRole("status").innerText(),
    /Sprite sheet: 720×552 px/,
    "the saved grid is the exported grid",
  );
  const first = page.waitForEvent("download");
  await sheetLink().click();
  const firstFile = await first;
  assert.equal(firstFile.suggestedFilename(), "orbit-wave-sheet.png");
  const firstPath = join(dir, "orbit-wave-sheet.png");
  await firstFile.saveAs(firstPath);
  assert.deepEqual(pngSize(await readFile(firstPath)), [720, 552]);
  await closeDialog(dialog);

  // A reload starts on the defaults and re-applies the stored profile.
  await page.reload();
  await openOrbit();
  dialog = await openDialog();
  assert.equal(await dialog.getByLabel("Sprite sheet", { exact: true }).isChecked(), false);
  assert.equal(await dialog.getByLabel("Cell width (px)", { exact: true }).count(), 0);
  await dialog.locator(".videoProfiles select").selectOption("Sheet 96");
  assert(await dialog.getByLabel("Sprite sheet", { exact: true }).isChecked());
  assert.equal(await dialog.getByLabel("Cell width (px)", { exact: true }).inputValue(), "96");
  assert.equal(await dialog.getByLabel("Cell height (px)", { exact: true }).inputValue(), "72");
  assert.equal(await dialog.getByLabel("Padding (px)", { exact: true }).inputValue(), "6");
  assert.equal(await dialog.getByLabel("Columns", { exact: true }).inputValue(), "7");
  // The clip stays a project choice; it never comes from the profile.
  assert.equal(await dialog.getByLabel("Clip", { exact: false }).first().inputValue(), "wave");

  const reusedLink = () => dialog.getByRole("link", { name: "Download Sprite sheet" });
  await button("Export Sprite sheet").click();
  await reusedLink().or(dialog.getByRole("alert")).first().waitFor({ timeout: 120_000 });
  assert(await reusedLink().isVisible(), await dialog.innerText());
  assert.match(await dialog.getByRole("status").innerText(), /Sprite sheet: 720×552 px/);
  const second = page.waitForEvent("download");
  await reusedLink().click();
  const secondFile = await second;
  assert.equal(secondFile.suggestedFilename(), "orbit-wave-sheet.png");
  const secondPath = join(dir, "orbit-reel-sheet-reused.png");
  await secondFile.saveAs(secondPath);
  assert.deepEqual(pngSize(await readFile(secondPath)), [720, 552]);
  await closeDialog(dialog);

  // WebP is a shipped format: a WebP profile must save, survive a reload and
  // drive a real WebP export instead of falling back to MP4.
  dialog = await openDialog();
  await dialog.getByLabel("WebP", { exact: true }).check();
  await profileName.fill("Reel WebP");
  await dialog.getByRole("button", { name: "Save profile", exact: true }).click();
  const webpPayload = await stored();
  const webpEntry = webpPayload.profiles.find((entry) => entry.name === "Reel WebP");
  assert.equal(webpEntry.format, "webp", "a WebP profile records its format");
  await closeDialog(dialog);

  await page.reload();
  await openOrbit();
  dialog = await openDialog();
  await dialog.locator(".videoProfiles select").selectOption("Reel WebP");
  assert(
    await dialog.getByLabel("WebP", { exact: true }).isChecked(),
    "the WebP format survives a reload",
  );
  await button("Export WebP").click();
  const webpLink = dialog.getByRole("link", { name: "Download WebP" });
  await webpLink.or(dialog.getByRole("alert")).first().waitFor({ timeout: 120_000 });
  assert(await webpLink.isVisible(), await dialog.innerText());
  assert.match(
    await dialog.getByRole("status").innerText(),
    /Actual WebP: 360×360 · 48 frames · 2\.00 s/,
    "the restored profile exports WebP",
  );
  await closeDialog(dialog);
  console.log("PASS webp profile: saved, reloaded and exported as WebP");

  // A payload from another build keeps what this build understands and clears
  // a selection it cannot find; damaged JSON falls back to the defaults.
  await page.evaluate(
    ([key]) =>
      localStorage.setItem(
        key,
        JSON.stringify({
          version: 7,
          profiles: [{ name: "Broken", format: "avif", sheet: { cellWidth: "x" } }],
          selected: "Gone",
        }),
      ),
    [KEY],
  );
  await page.reload();
  await openOrbit();
  dialog = await openDialog();
  assert.equal(await dialog.locator(".videoProfiles select").inputValue(), "");
  assert.equal(
    await dialog.locator(".videoProfiles select").locator("option").count(),
    2,
    "the recovered profile is listed once",
  );
  await closeDialog(dialog);

  await page.evaluate((key) => localStorage.setItem(key, "{ not json"), KEY);
  await page.reload();
  await openOrbit();
  dialog = await openDialog();
  assert.equal(
    await dialog.locator(".videoProfiles select").locator("option").count(),
    1,
    "a damaged payload leaves only Defaults",
  );
  assert.equal(await dialog.getByLabel("File limit (KB)", { exact: true }).inputValue(), "300");
  await dialog.getByLabel("Profile name", { exact: true }).fill("Recovered");
  await dialog.getByRole("button", { name: "Save profile", exact: true }).click();
  const repaired = await stored();
  assert.equal(repaired.version, 1);
  assert.equal(repaired.selected, "Recovered");
  assert.equal(repaired.profiles.length, 1);
  assert.equal(
    await dialog.getByRole("button", { name: "Delete profile", exact: true }).count(),
    1,
  );
  await dialog.getByRole("button", { name: "Delete profile", exact: true }).click();
  const emptied = await stored();
  assert.deepEqual(emptied.profiles, []);
  assert.equal(emptied.selected, null);
  await closeDialog(dialog);

  // A browser that refuses storage access must still open the dialog on the
  // documented defaults instead of failing while the store initializes.
  await page.addInitScript(() =>
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Blocked", "SecurityError");
      },
    }),
  );
  await page.reload();
  await page.locator(".stage canvas").waitFor();
  await openOrbit();
  dialog = await openDialog();
  assert.equal(
    await dialog.locator(".videoProfiles select").locator("option").count(),
    1,
    "blocked storage leaves only Defaults",
  );
  assert.equal(await profileSelect().inputValue(), "", "blocked storage keeps Defaults");
  assert.equal(await dialog.getByLabel("File limit (KB)", { exact: true }).inputValue(), "300");
  assert.equal(await dialog.getByLabel("Cell width (px)", { exact: true }).count(), 0);
  await closeDialog(dialog);

  assert.deepEqual(errors, []);
  await writeFile(
    join(dir, "export-profiles.json"),
    JSON.stringify(
      {
        defaults: validation.defaults,
        saved: saved.profiles[0],
        repaired: repaired.profiles[0],
        first: { width: 720, height: 552, bytes: (await readFile(firstPath)).length },
        reused: { width: 720, height: 552, bytes: (await readFile(secondPath)).length },
      },
      null,
      2,
    ),
  );
  console.log("Export profiles verified");
} finally {
  await browser?.close();
  await server?.close();
}
