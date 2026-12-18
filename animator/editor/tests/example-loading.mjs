// Loading popup for example switches.
//
//   NODE_PATH=<playwright-modules> CHROMIUM_PATH=<chromium> \
//     node tests/example-loading.mjs <capture-dir> [dist-dir]
//
// Delayed Tank image requests keep the popup visible long enough to check its
// stage and real completed/total count, Russian strings, a warm cached switch,
// a failed load and retry, and cancellation. Screenshots and measured text
// metrics stay in the capture directory for visual review.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const [dir, dist = "dist"] = process.argv.slice(2);
assert(dir, "Usage: node tests/example-loading.mjs <capture-dir> [dist-dir]");
await mkdir(dir, { recursive: true });

const server = await preview({
  build: { outDir: dist, emptyOutDir: false },
  preview: { host: "127.0.0.1", port: 0, open: false },
});
const assetRequest = /\.(?:webp|png)(?:\?|$)/;
const metrics = {};
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let confirmations = 0;
  page.on("dialog", async (dialog) => {
    if (dialog.type() === "confirm") confirmations++;
    await dialog.accept();
  });
  let delay = 0;
  let fail = false;
  const delayAssets = async (route) => {
    if (fail) return route.fulfill({ status: 500, body: "failed asset" });
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    await route.continue();
  };
  await page.route(assetRequest, delayAssets);

  const button = (name) => page.getByRole("button", { name, exact: true });
  const popup = page.locator(".loadingPopover");
  const skin = page.locator('select[aria-label="Skin"]');
  const alert = page.locator("footer strong[role=alert]");
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  async function openExample(label) {
    await button("Examples").click();
    await page
      .getByRole("menu", { name: "Examples" })
      .getByRole("menuitem", { name: new RegExp(`^${label}`) })
      .click();
  }
  async function waitForSkin(value) {
    await page.waitForFunction(
      (expected) =>
        document.querySelector('select[aria-label="Skin"]')?.value === expected,
      value,
      { timeout: 60000 },
    );
    await settle();
  }
  async function rememberPopups(target = page) {
    await target.evaluate(() => {
      window.__loadingPopups = [];
      window.__loadingClicks = [];
      window.__loadingShown = false;
      new MutationObserver(() => {
        const present = !!document.querySelector(".loadingPopover");
        if (present && !window.__loadingShown)
          window.__loadingPopups.push({
            at: performance.now(),
            label: window.__loadingLabel,
          });
        window.__loadingShown = present;
      }).observe(document.body, { childList: true, subtree: true });
    });
  }

  const source = server.resolvedUrls.local[0];

  // Russian UI: the loader follows the editor's existing Help language setting.
  const ruContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ruContext.addInitScript(() =>
    localStorage.setItem("avengine.animator.help.language", "ru"),
  );
  const ruPage = await ruContext.newPage();
  ruPage.setDefaultTimeout(20000);
  const ruErrors = [];
  ruPage.on("pageerror", (error) => ruErrors.push(error.message));
  let ruDelay = 600;
  await ruPage.route(assetRequest, async (route) => {
    if (ruDelay) await new Promise((resolve) => setTimeout(resolve, ruDelay));
    await route.continue();
  });
  await ruPage.goto(source);
  await ruPage.locator(".stage canvas").waitFor();
  await ruPage.getByRole("button", { name: "Examples", exact: true }).click();
  await ruPage
    .getByRole("menu", { name: "Examples" })
    .getByRole("menuitem", { name: /^Tank/ })
    .click();
  const ruPopup = ruPage.locator(".loadingPopover");
  await ruPopup.waitFor();
  await ruPage.waitForFunction(() =>
    /Загрузка изображений/.test(
      document.querySelector(".loadingPopover")?.textContent ?? "",
    ),
  );
  assert.match(await ruPopup.innerText(), /Открытие «Tank»/);
  assert.match(await ruPopup.innerText(), /Загрузка изображений/);
  assert.match(await ruPopup.innerText(), /\d+ из \d+ изображений/);
  await ruPage.screenshot({ path: join(dir, "loading-ru.png") });
  await ruPage.getByRole("button", { name: "Отменить загрузку" }).click();
  await ruPopup.waitFor({ state: "detached" });
  assert.deepEqual(ruErrors, []);
  await ruContext.close();
  ruDelay = 0;

  await page.goto(source);
  await page.locator(".stage canvas").waitFor();
  assert.equal(await popup.count(), 0, "no popup while idle");

  // A cold Tank switch: delayed image responses keep the popup readable.
  delay = 450;
  await openExample("Tank");
  await popup.waitFor();
  await page.waitForFunction(() =>
    /Loading images/.test(
      document.querySelector(".loadingPopover")?.textContent ?? "",
    ),
  );
  assert.equal(await popup.getAttribute("role"), "dialog");
  assert.equal(await popup.getAttribute("aria-modal"), "false");
  assert.equal(await popup.getAttribute("aria-busy"), "true");
  assert.match(await popup.innerText(), /Opening Tank/);
  assert.match(await popup.innerText(), /Loading images/);
  assert.match(await popup.innerText(), /\d+ of \d+ images/);
  assert.doesNotMatch(await popup.innerText(), /%/);
  const progress = popup.locator("progress");
  const total = Number(await progress.getAttribute("max"));
  assert.ok(total > 0, "a known example declares its image count");
  await page.waitForFunction(() => {
    const bar = document.querySelector(".loadingPopover progress");
    return bar && Number(bar.getAttribute("value")) >= 1;
  });
  const before = Number(await progress.getAttribute("value"));
  assert.ok(before > 0 && before < total, `progress is real (${before}/${total})`);
  metrics.cold = await popup.evaluate((node) => ({
    text: node.innerText,
    box: node.getBoundingClientRect().toJSON(),
    progress: {
      value: Number(node.querySelector("progress")?.getAttribute("value")),
      max: Number(node.querySelector("progress")?.getAttribute("max")),
    },
  }));
  await page.screenshot({ path: join(dir, "loading-tank.png") });
  await waitForSkin("tank");
  await popup.waitFor({ state: "detached" });
  assert.equal(await alert.count(), 0);
  metrics.total = total;
  metrics.coldCompletedBeforeFinish = before;

  // Warm switches: remove interception so the browser can serve assets from
  // its own cache. Both packs are opened once before the measurements.
  delay = 0;
  await page.unroute(assetRequest, delayAssets);
  await openExample("Orbit");
  await waitForSkin("orbit");
  await openExample("Tank");
  await waitForSkin("tank");
  await openExample("Orbit");
  await waitForSkin("orbit");
  await rememberPopups();
  async function measuredOpen(label) {
    await page.evaluate((name) => {
      window.__loadingLabel = name;
      window.__loadingClicks.push({ at: performance.now(), label: name });
    }, label);
    await openExample(label);
    await waitForSkin(label.toLowerCase() === "mix and match" ? "mix-and-match" : label.toLowerCase());
  }
  await measuredOpen("Tank");
  await measuredOpen("Orbit");
  const warm = await page.evaluate(() => ({
    popups: window.__loadingPopups,
    clicks: window.__loadingClicks,
  }));
  metrics.warm = warm;
  // The popup is never shown before the 180ms delay, so a fast cached switch
  // does not flicker even when a slower one legitimately opens it.
  for (const shown of warm.popups) {
    const click = warm.clicks.filter((item) => item.at <= shown.at).at(-1);
    assert.ok(click, `popup ${shown.label} follows a click`);
    assert.ok(
      shown.at - click.at >= 170,
      `popup for ${shown.label} waited ${Math.round(shown.at - click.at)}ms`,
    );
  }

  // A failed example load reports the example and dismisses the popup.
  await page.route(assetRequest, delayAssets);
  fail = true;
  await openExample("Orbit");
  await waitForSkin("orbit");
  await openExample("Tank");
  await popup.waitFor({ state: "detached" });
  await alert.waitFor();
  assert.match(await alert.innerText(), /Cannot open tank\.ron/);
  await page.screenshot({ path: join(dir, "loading-failed.png") });
  metrics.failure = await alert.innerText();

  // Retry succeeds once assets are served again.
  fail = false;
  await openExample("Tank");
  await waitForSkin("tank");
  assert.equal(await alert.count(), 0);
  assert.equal(await popup.count(), 0);

  // Cancellation dismisses immediately and leaves no error behind.
  delay = 1200;
  await openExample("Orbit");
  await waitForSkin("orbit");
  await openExample("Tank");
  await popup.waitFor();
  await button("Cancel loading").click();
  await popup.waitFor({ state: "detached" });
  assert.equal(await alert.count(), 0);
  await page.screenshot({ path: join(dir, "loading-cancelled.png") });
  delay = 0;
  await page.waitForFunction(
    () => !document.querySelector('button[aria-haspopup="menu"]')?.disabled,
    undefined,
    { timeout: 15000 },
  );
  await openExample("Tank");
  await waitForSkin("tank");
  assert.equal(await alert.count(), 0);

  // The picker still lists and opens every shipped example.
  await button("Examples").click();
  const menu = page.getByRole("menu", { name: "Examples" });
  assert.equal(await menu.getByRole("menuitem").count(), 10);
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
  await writeFile(join(dir, "loading-metrics.json"), JSON.stringify(metrics, null, 2));
  console.log("PASS example loading popup", JSON.stringify(metrics));
} finally {
  await browser?.close();
  await server.close();
}
