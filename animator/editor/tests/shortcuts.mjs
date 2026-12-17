import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(7500);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const shortcut = (name) =>
    page.getByLabel(`${name} shortcut`, { exact: true });
  const frame = async () => {
    const text = await page.locator(".transport code").innerText();
    return Number(/F\s+(\d+)/.exec(text)[1]);
  };
  const openDialog = async () => {
    await button("Keyboard shortcuts").click();
    await page.locator(".shortcutGuide[open]").waitFor();
  };
  const closeDialog = async () => {
    await button("Done").click();
    await page.locator(".shortcutGuide").waitFor({ state: "hidden" });
    await blur();
  };
  const blur = () =>
    page.evaluate(() =>
      document.activeElement instanceof HTMLElement
        ? document.activeElement.blur()
        : undefined,
    );
  const startCapture = async (name) => {
    await button(`Change ${name} shortcut`).click();
    await shortcut(name).filter({ hasText: "Press keys" }).waitFor();
  };

  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await page.locator(".transport code").waitFor();

  // Text inputs keep their own keys and never drive playback.
  const search = page.getByLabel("Search joints");
  await search.fill("");
  await blur();

  // Default Space dispatch, then a rebound command.
  await page.keyboard.press("Space");
  await button("Pause").waitFor();
  await page.keyboard.press("Space");
  await button("Play").waitFor();

  await openDialog();
  assert.equal(await shortcut("Play or pause").innerText(), "Space");
  assert.equal(await shortcut("Next frame").innerText(), "→");
  await startCapture("Play or pause");
  await page.keyboard.press("p");
  await shortcut("Play or pause").filter({ hasText: "P" }).waitFor();
  await closeDialog();

  await page.keyboard.press("Space");
  await page.waitForTimeout(250);
  await button("Play").waitFor();
  await page.keyboard.press("p");
  await button("Pause").waitFor();
  await page.keyboard.press("p");
  await button("Play").waitFor();

  // The binding survives a reload.
  await page.reload();
  await page.locator(".stage canvas").waitFor();
  await page.keyboard.press("p");
  await button("Pause").waitFor();
  await page.keyboard.press("p");
  await button("Play").waitFor();
  await openDialog();
  assert.equal(await shortcut("Play or pause").innerText(), "P");

  // A used combination is refused and names its owner.
  const undoBinding = await shortcut("Undo").innerText();
  await startCapture("Undo");
  await page.keyboard.press("p");
  const conflict = page.locator(".shortcutNotice[role=alert]");
  await conflict.waitFor();
  assert.match(await conflict.innerText(), /already used by Play or pause/);
  assert.equal(await shortcut("Undo").innerText(), undoBinding);
  assert.equal(await shortcut("Play or pause").innerText(), "P");

  // Reset one action and then all actions.
  await button("Reset Play or pause shortcut").click();
  assert.equal(await shortcut("Play or pause").innerText(), "Space");
  await startCapture("Next frame");
  await page.keyboard.press("n");
  await shortcut("Next frame").filter({ hasText: "N" }).waitFor();
  await closeDialog();
  const before = await frame();
  await page.keyboard.press("n");
  assert.equal(await frame(), before + 1);
  await page.keyboard.press("ArrowRight");
  assert.equal(await frame(), before + 1);
  await openDialog();
  await button("Reset all to defaults").click();
  assert.equal(await shortcut("Next frame").innerText(), "→");
  await closeDialog();
  await page.keyboard.press("ArrowRight");
  assert.equal(await frame(), before + 2);

  // A browser that refuses storage access keeps the editor and its defaults
  // usable, and an in-memory rebind works without a persistence failure.
  await page.addInitScript(() =>
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Blocked", "SecurityError");
      },
    }),
  );
  await page.reload();
  await page.locator(".stage canvas").waitFor();
  await page.locator(".transport code").waitFor();
  await page.keyboard.press("Space");
  await button("Pause").waitFor();
  await page.keyboard.press("Space");
  await button("Play").waitFor();
  await openDialog();
  assert.equal(await shortcut("Play or pause").innerText(), "Space");
  await startCapture("Next frame");
  await page.keyboard.press("n");
  await shortcut("Next frame").filter({ hasText: "N" }).waitFor();
  await closeDialog();
  await page.reload();
  await page.locator(".stage canvas").waitFor();
  await openDialog();
  assert.equal(await shortcut("Next frame").innerText(), "→");
  await closeDialog();

  assert.deepEqual(errors, []);
  console.log("shortcuts: dispatch, text safety, conflicts, persistence and reset verified");
} finally {
  await browser?.close();
  await server.close();
}
