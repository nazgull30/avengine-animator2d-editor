// Activity console, footer latest entry, rigid-sprite warning and detached log
// window regression. Uses real pointer clicks on Orbit, Tank and Spineboy.
//
//   npm run build
//   node tests/activity-console.mjs <capture-dir>
//   BROWSER=webkit node tests/activity-console.mjs <capture-dir>
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { preview } from "vite";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2] ?? "../../runs/activity-console";
await mkdir(dir, { recursive: true });

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
const engineName = process.env.BROWSER === "webkit" ? "webkit" : "chromium";
const engine = engineName === "webkit" ? webkit : chromium;
let browser;

const settle = (page) =>
  page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

async function waitForReady(page) {
  await page.locator(".stage canvas").first().waitFor({ timeout: 60_000 });
  await page.waitForTimeout(800);
  await page.waitForFunction(() =>
    !(document.querySelector(".rendererStatus")?.innerText ?? "").includes("Starting"),
    undefined,
    { timeout: 60_000 },
  );
  await page.locator('[data-renderer="webgpu"] canvas').first().waitFor({ timeout: 60_000 });
  await settle(page);
}

async function openBundledInPlace(page, name, skin) {
  await page.getByRole("button", { name: "Examples", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Examples" });
  await menu.waitFor();
  const items = menu.getByRole("menuitem");
  const count = await items.count();
  for (let i = 0; i < count; i++) {
    if ((await items.nth(i).innerText()).startsWith(name)) {
      await items.nth(i).click();
      await page.waitForFunction((skin) =>
        document.querySelector('select[aria-label="Skin"]')?.value === skin,
        skin,
        { timeout: 60_000 },
      );
      await waitForReady(page);
      await page.getByRole("button", { name: "Setup", exact: true }).click();
      await page.getByRole("button", { name: "Edit mesh", exact: true }).waitFor({ timeout: 30_000 });
      await settle(page);
      return;
    }
  }
  assert.fail(`example ${name} is listed`);
}

async function realEditMesh(page) {
  const edit = page.getByRole("button", { name: "Edit mesh", exact: true });
  await edit.waitFor();
  const box = await edit.boundingBox();
  assert(box, "Edit mesh has a box");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await settle(page);
}

async function runEnglishScenario() {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    permissions: engineName === "chromium" ? ["clipboard-read", "clipboard-write"] : [],
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());

  await page.goto(server.resolvedUrls.local[0]);
  await waitForReady(page);

  const footer = page.locator("[data-activity-latest]");
  const consoleSection = page.locator("#activityConsole");
  const list = page.locator(".activityList");
  const entries = page.locator(".activityList li");

  await page.waitForFunction(() =>
    document.querySelector("[data-activity-latest]")?.textContent?.includes("Session started · Orbit"));
  assert.equal(await footer.getAttribute("data-severity"), "info");

  // Footer click opens the collapsible console.
  const footerBox = await footer.boundingBox();
  await page.mouse.click(footerBox.x + 4, footerBox.y + footerBox.height / 2);
  await consoleSection.waitFor({ state: "visible" });
  await page.locator(".activityList li").filter({ hasText: "Session started · Orbit" }).waitFor();
  assert.equal(await footer.getAttribute("aria-expanded"), "true");

  // Real edit, undo and redo land in the shared history.
  await page.locator(".tree button").filter({ hasText: "Pelvis" }).first().click();
  const rotation = page.getByRole("spinbutton", { name: "Rotation" });
  await rotation.fill("15");
  await rotation.press("Enter");
  await page.waitForFunction(() =>
    document.querySelector("[data-activity-latest]")?.textContent?.includes("Edit applied"));
  assert.equal(await footer.getAttribute("data-severity"), "success");
  await page.getByRole("button", { name: "Undo", exact: true }).first().click();
  await page.waitForFunction(() =>
    document.querySelector("[data-activity-latest]")?.textContent?.includes("Undo · r"));
  await page.getByRole("button", { name: "Redo", exact: true }).first().click();
  await page.waitForFunction(() =>
    document.querySelector("[data-activity-latest]")?.textContent?.includes("Redo · r"));

  // Orbit: attempted Edit mesh on rigid sprites shows the explanatory warning.
  await page.getByRole("button", { name: "Setup", exact: true }).click();
  await realEditMesh(page);
  const notice = page.locator(".meshTools .meshNotice");
  await notice.waitFor();
  const orbitNotice = await notice.innerText();
  assert.match(orbitNotice, /rigid sprites/i);
  assert.match(orbitNotice, /Mesh weights → Make rigid contour mesh/);
  assert.equal(await page.locator("[data-vertex]").count(), 0, "no geometry opened");
  await page.locator(".activityList li").filter({ hasText: "rigid sprites" }).waitFor();
  // A second attempted press does not duplicate the warning entry.
  await realEditMesh(page);
  assert.equal(
    await page.locator(".activityList li").filter({ hasText: "rigid sprites" }).count(),
    1,
    "duplicate warnings are suppressed",
  );

  // The shortcut opens the controls without changing the document revision.
  const revBefore = (await page.locator("footer").innerText()).match(/\br\d+\b/)?.[0];
  await notice.getByRole("button", { name: /Open Mesh weights to convert/ }).click();
  await page.locator('[data-mesh-weights-toggle][aria-pressed="true"]').waitFor();
  await page.getByRole("button", { name: "Make rigid contour mesh", exact: true }).waitFor();
  assert.equal(
    await page.getByRole("button", { name: "Edit mesh", exact: true }).getAttribute("aria-disabled"),
    "true",
    "opening Mesh weights never converts automatically",
  );
  const revAfter = (await page.locator("footer").innerText()).match(/\br\d+\b/)?.[0];
  assert.ok(revBefore);
  assert.equal(revAfter, revBefore, "the shortcut does not alter the document");
  await notice.getByRole("button", { name: "Dismiss warning" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".meshTools .meshNotice").length === 0);

  // Copy gives feedback without throwing.
  const copy = page.locator("#activityConsole").getByRole("button", { name: "Copy", exact: true });
  await copy.click();
  await page.waitForFunction(() => {
    const button = document.querySelector("#activityConsole .activityButton");
    return !!button && /Copied|Copy failed/.test(button.textContent ?? "");
  });

  // Detached window opens from the click, reuses one window and stays live.
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Open in separate window", exact: true }).click();
  const popup = await popupPromise;
  await popup.waitForFunction(() => !!document.querySelector("[data-list]"));
  assert.equal(await popup.title(), "Activity log");
  await popup.locator("li").filter({ hasText: "rigid sprites" }).waitFor();
  const pagesBefore = context.pages().length;
  await page.getByRole("button", { name: "Open in separate window", exact: true }).click();
  await page.waitForTimeout(250);
  assert.equal(context.pages().length, pagesBefore, "one detached window per editor");

  // Close mesh weights in main: the popup updates live.
  await page.locator('[data-mesh-weights-toggle]').click();
  await popup.locator("li").filter({ hasText: "Mesh weights closed" }).waitFor();

  // Clear from the detached view resets both views and the footer.
  await popup.getByRole("button", { name: "Clear", exact: true }).click();
  await page.waitForFunction(() =>
    document.querySelector("[data-activity-latest]")?.textContent?.includes("No activity yet"));
  assert.equal(await footer.getAttribute("data-severity"), "none");
  await popup.locator("li").filter({ hasText: "No activity yet" }).waitFor();
  await list.locator("li").filter({ hasText: "No activity yet" }).waitFor();

  // Closing and reopening keeps history and restores the log window.
  await popup.close();
  assert.equal(await footer.getAttribute("data-severity"), "none");
  await page.locator('[data-mesh-weights-toggle]').click();
  await page.waitForFunction(() =>
    document.querySelector("[data-activity-latest]")?.textContent?.includes("Mesh weights opened"));
  const reopenedPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Open in separate window", exact: true }).click();
  const reopened = await reopenedPromise;
  await reopened.waitForFunction(() => !!document.querySelector("[data-list]"));
  await reopened.locator("li").filter({ hasText: "Mesh weights opened" }).waitFor();
  await reopened.close();

  // A denied popup keeps the in-editor console open with feedback.
  await page.evaluate(() => { window.open = () => null; });
  await page.getByRole("button", { name: "Open in separate window", exact: true }).click();
  await page.locator("[data-activity-notice]").waitFor();
  assert.match(await page.locator("[data-activity-notice]").innerText(), /blocked the separate window/i);
  assert.equal(await consoleSection.isVisible(), true);
  await page.evaluate(() => { delete window.open; });

  // Switching to Tank in the same tab preserves history and shows the warning.
  await openBundledInPlace(page, "Tank", "tank");
  await page.waitForFunction(() =>
    document.querySelector("[data-activity-latest]")?.textContent?.includes("Example opened · Tank"));
  if (!(await consoleSection.isVisible())) {
    const box = await footer.boundingBox();
    await page.mouse.click(box.x + 4, box.y + box.height / 2);
    await consoleSection.waitFor({ state: "visible" });
  }
  await list.locator("li").filter({ hasText: "Mesh weights opened" }).waitFor();
  await realEditMesh(page);
  await notice.waitFor();
  assert.match(await notice.innerText(), /Mesh weights → Make rigid contour mesh/);
  await notice.getByRole("button", { name: "Dismiss warning" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".meshTools .meshNotice").length === 0);
  await page.locator(".activityList li").filter({ hasText: "rigid sprites" }).last().waitFor();
  // Tank is selected so the shortcut must be safe and leave the document alone.
  await realEditMesh(page);
  await notice.waitFor();
  await notice.getByRole("button", { name: /Open Mesh weights to convert/ }).click();
  await page.locator('[data-mesh-weights-toggle][aria-pressed="true"]').waitFor();
  await page.getByRole("button", { name: "Make rigid contour mesh", exact: true }).waitFor();
  assert.equal(
    await page.getByRole("button", { name: "Edit mesh", exact: true }).getAttribute("aria-disabled"),
    "true",
  );

  // Spineboy still opens the working mesh editor from a real click.
  await openBundledInPlace(page, "Spineboy", "spineboy");
  await realEditMesh(page);
  await page.waitForFunction(() => document.querySelectorAll("[data-vertex]").length > 0);
  assert.equal(await page.locator(".meshTools .meshNotice").count(), 0);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll("[data-vertex]").length === 0);
  if (!(await consoleSection.isVisible())) {
    const box = await footer.boundingBox();
    await page.mouse.click(box.x + 4, box.y + box.height / 2);
    await consoleSection.waitFor({ state: "visible" });
  }
  await list.locator("li").filter({ hasText: "Mesh geometry editing opened" }).last().waitFor();
  await list.locator("li").filter({ hasText: "Mesh geometry editing closed" }).last().waitFor();

  assert.deepEqual(errors, [], "no page errors");
  await context.close();
}

async function runRussianScenario() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("avengine.animator.help.language", "ru");
  });
  await page.goto(server.resolvedUrls.local[0]);
  await waitForReady(page);
  const footer = page.locator("[data-activity-latest]");
  await page.waitForFunction(() =>
    /Сессия запущена/.test(document.querySelector("[data-activity-latest]")?.textContent ?? ""));
  const box = await footer.boundingBox();
  await page.mouse.click(box.x + 4, box.y + box.height / 2);
  await page.locator("#activityConsole").waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Очистить", exact: true }).waitFor();
  await page.getByRole("button", { name: "Копировать", exact: true }).waitFor();
  await page.getByRole("button", { name: "Открыть в отдельном окне", exact: true }).waitFor();
  await page.getByRole("button", { name: "Setup", exact: true }).click();
  await realEditMesh(page);
  const notice = page.locator(".meshTools .meshNotice");
  await notice.waitFor();
  const text = await notice.innerText();
  assert.match(text, /жёстких спрайтов/);
  assert.match(text, /Веса меша → Сделать жёсткий контурный меш/);
  await page.getByRole("button", { name: "Закрыть предупреждение" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".meshTools .meshNotice").length === 0);
  await page.locator(".activityList li").filter({ hasText: "Веса меша" }).first().waitFor();
  assert.deepEqual(errors, [], "no page errors");
  await context.close();
}

try {
  browser = await engine.launch(engineName === "chromium"
    ? {
        executablePath: process.env.CHROMIUM_PATH,
        args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
      }
    : {});
  await runEnglishScenario();
  await runRussianScenario();
  console.log(`${engineName} ${browser.version()}: activity console checks passed`);
} finally {
  await browser?.close();
  await server.close();
}
