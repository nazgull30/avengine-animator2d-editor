import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { preview } from "vite";
import { parseEmbeddedDeck } from "../../review/core/safe-json.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/review-player-ui.mjs <capture-dir> [dist-dir]");
await mkdir(dir, { recursive: true });

const server = await preview({
  build: { outDir: process.argv[3] ?? "dist" },
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(server.resolvedUrls.local[0]);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Help").click();
  await page.locator(".helpList button").filter({ hasText: /Orbit:/ }).click();
  await button("Open Orbit example").click();
  await page.locator('footer .documentName[title="orbit.ron"]').waitFor();
  await page.locator(".stage canvas").waitFor();

  const launch = page.getByRole("button", { name: "Review Player (.html)", exact: true });
  await launch.waitFor();
  await launch.click();
  const dialog = page.getByRole("dialog", { name: "Review Player (.html)" });
  await dialog.waitFor();

  // The static extractability warning is visible before any export starts.
  assert.match(await dialog.innerText(), /can extract/i);
  assert.match(await dialog.innerText(), /WebGL2/);

  const title = dialog.getByLabel("Title", { exact: true });
  assert.equal(await title.inputValue(), "Orbit");
  assert.equal(await dialog.getByLabel("Width (px)", { exact: true }).inputValue(), "1280");
  assert.equal(await dialog.getByLabel("Height (px)", { exact: true }).inputValue(), "960");
  assert.equal(await dialog.getByLabel("Stepping FPS", { exact: true }).inputValue(), "50");
  assert.equal(await dialog.getByLabel("Margin (px)", { exact: true }).inputValue(), "16");
  assert.equal(await dialog.getByLabel("Background", { exact: true }).inputValue(), "#f1eee6");
  const select = (name) => dialog.getByRole("combobox", { name, exact: true });
  assert.equal(await select("Resolution preset").inputValue(), "hd");
  assert.equal(await select("Player language").inputValue(), "en");
  assert.equal(await select("Fixed camera scope").inputValue(), "clip");
  assert.equal(await select("Fixed camera fit").inputValue(), "artwork");

  const clipRows = dialog.locator(".reviewClipList li");
  const clipCount = await clipRows.count();
  assert.ok(clipCount >= 1, "Orbit example exposes at least one clip");
  const firstClip = clipRows.nth(0);
  const firstLabel = await firstClip.locator(".reviewClipName input").inputValue();
  const include = firstClip.getByRole("checkbox", { name: `Include ${firstLabel}`, exact: true });
  assert.equal(await include.isChecked(), true);
  const clipLabel = firstClip.getByRole("textbox", { name: `Label for ${firstLabel}`, exact: true });
  assert.equal(await clipLabel.inputValue(), firstLabel);
  const hold = firstClip.getByRole("spinbutton", {
    name: `Hold before repeat (ms) for ${firstLabel}`,
    exact: true,
  });
  assert.equal(await hold.inputValue(), "0");

  const exportButton = dialog.getByRole("button", {
    name: "Export Review Player",
    exact: true,
  });
  await exportButton.waitFor();
  await page.waitForFunction(
    (node) => node instanceof HTMLButtonElement && !node.disabled,
    await exportButton.elementHandle(),
  );
  const status = dialog.getByRole("status");
  assert.match(await status.innerText(), new RegExp(`${clipCount} of ${clipCount} clips selected`));
  assert.match(await status.innerText(), /estimated HTML size ~/);

  // Unchecking one clip leaves many selected; clearing every clip blocks export.
  await include.uncheck();
  if (clipCount > 1) {
    assert.match(await status.innerText(), new RegExp(`${clipCount - 1} of ${clipCount} clips selected`));
    assert.equal(await exportButton.isDisabled(), false);
  } else {
    assert.equal(await exportButton.isDisabled(), true);
    assert.match(await dialog.getByRole("alert").first().innerText(), /Select at least one clip/);
  }
  if (clipCount > 1) {
    await dialog.getByRole("button", { name: "Clear", exact: true }).click();
    assert.equal(await exportButton.isDisabled(), true);
    assert.match(await dialog.getByRole("alert").first().innerText(), /Select at least one clip/);
  }
  await dialog.getByRole("button", { name: "Select all", exact: true }).click();
  assert.equal(await exportButton.isDisabled(), false);
  assert.equal(await include.isChecked(), true);

  // Switching the preset drives width/height; manual edits become custom.
  const preset = select("Resolution preset");
  await preset.selectOption("fhd");
  assert.equal(await dialog.getByLabel("Width (px)", { exact: true }).inputValue(), "1920");
  assert.equal(await dialog.getByLabel("Height (px)", { exact: true }).inputValue(), "1080");
  await preset.selectOption("hd");
  assert.equal(await dialog.getByLabel("Width (px)", { exact: true }).inputValue(), "1280");
  assert.equal(await dialog.getByLabel("Height (px)", { exact: true }).inputValue(), "960");

  await title.fill("Orbit Review");
  await select("Player language").selectOption("ru");
  await dialog.getByLabel("Margin (px)", { exact: true }).fill("24");
  await hold.fill("250");
  await clipLabel.fill("Wave Loop");

  // Sample the status from browser tasks so a frozen microtask chain at 3% fails.
  await page.evaluate(() => {
    const status = document.querySelector('dialog.reviewDialog [role="status"]');
    window.__reviewStatusLog = [];
    const sample = () => {
      const text = (status?.textContent ?? "").replace(/\s+/g, " ").trim();
      const log = window.__reviewStatusLog;
      if (log[log.length - 1] !== text) log.push(text);
    };
    sample();
    window.__reviewStatusTimer = setInterval(sample, 5);
  });
  await exportButton.click();
  const download = dialog.getByRole("link", { name: "Download HTML", exact: true });
  await download.or(dialog.getByRole("alert").first()).first().waitFor({ timeout: 120000 });
  assert.equal(await download.isVisible(), true, await dialog.innerText());
  const resultText = await status.innerText();
  assert.match(resultText, /live Rust WASM/);
  assert.match(resultText, new RegExp(`${clipCount} clips`));
  const progressLog = await page.evaluate(() => {
    clearInterval(window.__reviewStatusTimer);
    return window.__reviewStatusLog;
  });
  const progressFrames = progressLog.filter((text) => /^\d+% · /.test(text));
  assert.ok(
    progressFrames.some((text) => !/^3% · Reading current character$/.test(text)),
    `expected intermediate progress phases before completion, saw ${JSON.stringify(progressLog)}`,
  );
  assert.ok(
    progressFrames.some((text) => /Fitting fixed camera|Building review deck|Writing HTML file/.test(text)),
    `expected a later export phase to paint, saw ${JSON.stringify(progressLog)}`,
  );
  assert.ok(
    progressLog.some((text) => /live Rust WASM/.test(text)),
    `expected completed status, saw ${JSON.stringify(progressLog)}`,
  );
  await page.screenshot({ path: `${dir}/review-dialog-result.png` });

  const downloading = page.waitForEvent("download");
  await download.click();
  const file = await downloading;
  assert.equal(file.suggestedFilename(), "orbit-review.html");
  const htmlPath = `${dir}/${file.suggestedFilename()}`;
  await file.saveAs(htmlPath);
  const html = await readFile(htmlPath, "utf8");
  const { deck, payloads } = parseEmbeddedDeck(html);
  assert.equal(deck.mode, "interactive");
  assert.equal(deck.title, "Orbit Review");
  assert.equal(deck.language, "ru");
  assert.equal(deck.background, "#F1EEE6");
  assert.deepEqual(deck.capture.camera, {
    scope: "clip",
    fit: "artwork",
    paddingPx: 24,
    explicit: null,
  });
  assert.equal(deck.capture.width, 1280);
  assert.equal(deck.capture.height, 960);
  assert.equal(deck.capture.fps, 50);
  assert.equal(deck.capture.stepMs, 20);
  assert.equal(deck.projects.length, 1);
  const project = deck.projects[0];
  assert.equal(project.source.kind, "editor-current");
  assert.equal(project.source.path, null);
  assert.match(project.source.documentSha256, /^[0-9a-f]{64}$/);
  assert.ok(Number.isInteger(project.source.revision) && project.source.revision >= 0);
  assert.equal(project.clips.length, clipCount);
  assert.equal(typeof project.clips[0].id, "string");
  assert.equal(project.clips[0].label, "Wave Loop");
  assert.equal(project.clips[0].holdMs, 250);
  assert.equal(typeof project.clips[0].looping, "boolean");
  assert.equal(typeof project.clips[0].still, "boolean");
  assert.ok(project.clips[0].camera.scale > 0);
  assert.equal(project.clips[0].camera.originPx.length, 2);
  assert.equal(project.textures.length, 11);
  assert.ok(payloads.size >= 11 + 4);
  const kinds = new Set(deck.payloads.map((entry) => entry.kind));
  assert(deck.payloads.every((entry) => entry.kind !== "gif"));
  assert(kinds.has("document"));
  assert(kinds.has("texture"));
  assert(kinds.has("wasm"));
  assert(kinds.has("glue"));
  assert(deck.warnings.some((warning) => warning.code === "interactive_extractable"));
  assert(html.includes("wasm-unsafe-eval"));
  assert(!html.includes(process.cwd()));
  console.log("exported", html.length, "bytes", project.clips[0].camera);

  // The downloaded file is self-contained and renders live through WebGL2.
  const viewer = await browser.newPage({ viewport: { width: 960, height: 720 } });
  viewer.setDefaultTimeout(30000);
  const viewerErrors = [];
  viewer.on("pageerror", (error) => viewerErrors.push(error.message));
  await viewer.goto(pathToFileURL(htmlPath).href);
  const canvas = viewer.locator("#review-root canvas").first();
  await canvas.waitFor();
  const box = await canvas.boundingBox();
  assert.ok(box && box.width > 100 && box.height > 100, "player canvas has a visible frame");
  const rendered = await viewer.waitForFunction(
    () => {
      const root = document.getElementById("review-root");
      return Boolean(root && root.innerText.trim().length > 0 && !/Загрузка анимации/.test(root.innerText));
    },
    undefined,
    { timeout: 30000 },
  );
  assert.ok(rendered);
  const viewerText = await viewer.locator("#review-root").innerText();
  assert.match(viewerText, /Wave Loop/);
  assert.match(viewerText, /Orbit Review|Orbit/);
  await viewer.screenshot({ path: `${dir}/review-player-file.png` });
  assert.deepEqual(viewerErrors, []);
  await viewer.close();

  assert.deepEqual(errors, []);
  console.log("review player UI verified in", dir);
} finally {
  await browser?.close();
  await server.httpServer.close();
}
