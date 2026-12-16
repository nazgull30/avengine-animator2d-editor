// From animator/editor: node --test tests/recovery-live.mjs
// Optional RECOVERY_EVIDENCE points to a directory for Chromium captures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");

test("recover committed clip edits locally without changing save semantics", { timeout: 90000 }, async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "recovery-live-"));
  let server, browser;
  t.after(async () => {
    await browser?.close();
    await server?.close();
    await rm(outDir, { recursive: true, force: true });
  });
  const options = { logLevel: "error", build: { outDir }, preview: { host: "127.0.0.1", port: 0 } };
  await build(options);
  server = await preview(options);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [], prompts = [];
  let accept = true;
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", async (d) => {
    prompts.push(d.message());
    if (accept) await d.accept(); else await d.dismiss();
  });
  page.setDefaultTimeout(6000);
  const capture = async (name) => {
    if (!process.env.RECOVERY_EVIDENCE) return;
    await mkdir(process.env.RECOVERY_EVIDENCE, { recursive: true });
    await page.screenshot({ path: join(process.env.RECOVERY_EVIDENCE, name + ".png") });
  };
  const click = (name) => page.getByRole("button", { name, exact: true }).click();
  const drafts = () => click("Autosave & recovery");
  const close = () => click("Close recovery");
  const empty = () => page.getByText("No local drafts yet.").waitFor();
  const saved = () => page.locator('.draftTrigger[data-state="saved"]').waitFor();
  const field = page.getByLabel("Rotation", { exact: true }).and(page.locator("input"));
  async function edit(value) {
    if (await field.evaluate((input) => input.readOnly)) await click("Key Rotation");
    await field.fill(String(value));
    await field.press("Enter");
    await page.locator('.draftTrigger[data-state="pending"]').waitFor();
  }
  async function download() {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    return JSON.parse(await readFile(await (await pending).path(), "utf8"));
  }
  try {
    await page.goto(server.resolvedUrls.local[0]);
    await drafts(); await empty(); await close();
    await capture("before");
    await edit(33); await saved();
    const edited = await download();
    await page.keyboard.press("Control+z");
    await page.locator('.draftTrigger[data-state="pending"]').waitFor(); await saved();
    assert.notEqual(await field.inputValue(), "33");
    await page.keyboard.press("Control+Shift+z");
    await page.locator('.draftTrigger[data-state="pending"]').waitFor(); await saved();
    assert.equal(await field.inputValue(), "33");
    await page.reload();
    await drafts(); await page.locator(".draftRow").waitFor();
    await capture("recover");
    await click("Restore"); await click("Animate");
    assert.deepEqual((await download()).clips, edited.clips);
    await capture("restored");
    await drafts();
    accept = false;
    await click("Delete orbit.json");
    assert.match(prompts.at(-1), /Delete the local draft/);
    accept = true;
    await click("Delete orbit.json"); await empty(); await close();
    await edit(51);
    await click("New project");
    await page.locator('.draftTrigger[data-state="ready"]').waitFor();
    assert.match(prompts.at(-1), /Discard unsaved changes/);
    await drafts(); await page.locator(".draftRow").waitFor();
    assert.equal(await page.locator(".draftRow").count(), 1);
    accept = false;
    await click("Restore");
    await page.locator('.draftTrigger:enabled').waitFor();
    assert.match(prompts.at(-1), /Discard unsaved changes and open orbit.json/);
    accept = true;
    await drafts(); await click("Restore"); await click("Animate");
    assert.equal(await field.inputValue(), "51");
    await drafts(); await click("Delete orbit.json"); await empty(); await close();
    await page.reload(); await drafts(); await empty(); await close();
    await click("Help");
    await page.locator(".helpList button").filter({ hasText: /Orbit:/ }).click();
    await click("Open Orbit example");
    await page.locator('footer .documentName[title="orbit.ron"]').waitFor();
    await drafts(); await empty(); await close();
    await edit(28); await saved();
    await page.reload(); await drafts();
    await page.getByText("orbit.ron", { exact: true }).waitFor();
    await click("Restore");
    await page.locator('footer .documentName[title="orbit.ron"]').waitFor();
    assert.equal(await page.locator("footer .missing").count(), 0);
    await click("Animate");
    await capture("orbit");
    await click("New project");
    await page.locator('footer .documentName[title="Untitled.json"]').waitFor();
    assert.match(prompts.at(-1), /Discard unsaved changes/);
    await page.reload();
    await page.evaluate(() => {
      IDBObjectStore.prototype.put = () => { throw new DOMException("full", "QuotaExceededError"); };
    });
    await edit(29);
    await page.locator('.draftTrigger[data-state="error"]').waitFor();
    await drafts(); await page.getByText(/Local storage full/).waitFor(); await close();
    await page.addInitScript(() => Object.defineProperty(window, "indexedDB", { value: null }));
    await page.reload(); await drafts();
    await page.getByText(/Local recovery unavailable/).waitFor();
    await capture("unavailable"); await close();
    assert.ok((await download()).clips.length);
    assert.deepEqual(errors, []);
  } catch (error) {
    await capture("failure");
    console.error(errors, prompts, await page.locator(".draftTrigger").getAttribute("data-state", { timeout: 500 }));
    throw error;
  }
});
