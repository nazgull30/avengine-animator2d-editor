// From animator/editor: node --test tests/recovery-interrupt.mjs
// Optional RECOVERY_INTERRUPT_CHROMIUM points at a Chromium executable.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");

test("an interrupted tab restores a separate draft and leaves the original file alone", { timeout: 120000 }, async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "recovery-interrupt-out-"));
  const workDir = await mkdtemp(join(tmpdir(), "recovery-interrupt-work-"));
  const originalPath = join(workDir, "original.json");
  let server, browser;
  t.after(async () => {
    await browser?.close();
    await server?.close();
    await rm(outDir, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  });
  const options = { logLevel: "error", build: { outDir }, preview: { host: "127.0.0.1", port: 0 } };
  await build(options);
  server = await preview(options);
  browser = await chromium.launch({ executablePath: process.env.RECOVERY_INTERRUPT_CHROMIUM });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  let page = await context.newPage();
  const errors = [];
  let accept = true;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", async (dialog) => { if (accept) await dialog.accept(); else await dialog.dismiss(); });
  page.setDefaultTimeout(8000);
  const origin = server.resolvedUrls.local[0];
  const button = (name) => page.getByRole("button", { name, exact: true });
  const drafts = () => button("Autosave & recovery").click();
  const saved = () => page.locator('.draftTrigger[data-state="saved"]').waitFor();
  const rows = () => page.locator(".draftRow");
  const field = () => page.getByLabel("Rotation", { exact: true }).and(page.locator("input"));
  async function edit(value) {
    if (await field().evaluate((input) => input.readOnly)) await button("Key Rotation").click();
    await field().fill(String(value));
    await field().press("Enter");
    await page.locator('.draftTrigger[data-state="pending"]').waitFor();
    await saved();
  }
  async function download() {
    const pending = page.waitForEvent("download");
    await button("Save JSON").click();
    return JSON.parse(await readFile(await (await pending).path(), "utf8"));
  }
  try {
    await page.goto(origin);
    const initial = await download();
    await writeFile(originalPath, JSON.stringify(initial));
    const original = await readFile(originalPath);
    await page.locator('input[aria-label="Project file"]').setInputFiles(originalPath);
    await page.locator('footer .documentName[title="original.json"]').waitFor();
    await edit(33);
    const expected = await download();
    assert.ok(expected.clips.length);
    await drafts();
    await rows().waitFor();
    assert.equal(await rows().count(), 1);
    await button("Close recovery").click();
    // Kill the renderer instead of reloading, so no page lifecycle event can
    // flush a last-moment draft; only the already committed one can survive.
    const cdp = await context.newCDPSession(page);
    const crashed = page.waitForEvent("crash");
    void cdp.send("Page.crash").catch(() => undefined);
    await crashed;
    await page.close().catch(() => undefined);
    page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("dialog", async (dialog) => { if (accept) await dialog.accept(); else await dialog.dismiss(); });
    await page.goto(origin);
    await drafts();
    await page.getByText("original.json", { exact: true }).waitFor();
    assert.equal(await rows().count(), 1);
    await button("Restore").click();
    await page.locator('footer .documentName[title="original.json"]').waitFor();
    await button("Animate").click();
    assert.equal(await field().inputValue(), "33");
    const restored = await download();
    assert.deepEqual(restored.clips, expected.clips);
    assert.deepEqual(await readFile(originalPath), original);
    // A second project keeps its own draft: deleting one leaves the other.
    await button("Help").click();
    await page.locator(".helpList button").filter({ hasText: /Orbit:/ }).click();
    await button("Open Orbit example").click();
    await page.locator('footer .documentName[title="orbit.ron"]').waitFor();
    await edit(51);
    await drafts();
    await page.getByText("original.json", { exact: true }).waitFor();
    await page.getByText("orbit.ron", { exact: true }).waitFor();
    assert.equal(await rows().count(), 2);
    await button("Delete original.json").click();
    await page.getByText("original.json", { exact: true }).waitFor({ state: "detached" });
    await page.getByText("orbit.ron", { exact: true }).waitFor();
    assert.equal(await rows().count(), 1);
    await button("Delete orbit.ron").click();
    await page.getByText("No local drafts yet.").waitFor();
    await button("Close recovery").click();
    assert.deepEqual(await readFile(originalPath), original);
    assert.deepEqual(errors, []);
  } catch (error) {
    if (process.env.RECOVERY_INTERRUPT_EVIDENCE)
      await page.screenshot({ path: join(process.env.RECOVERY_INTERRUPT_EVIDENCE, "failure.png") }).catch(() => undefined);
    throw error;
  }
});
