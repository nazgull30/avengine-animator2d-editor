// Editor panel placement: sizes, visibility, persistence, recovery and reset.
//
//   node tests/layout-panels.mjs <capture-dir>
//
// Serves the built editor on loopback with Vite preview and drives it with the
// Chromium named by CHROMIUM_PATH. Every check reads element geometry or
// stored text; no image is inspected by eye.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/layout-panels.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

const KEY = "avengine.animator.layout";
const server = await preview({
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  async function geometry() {
    return page.evaluate(() => {
      const size = (selector) => {
        const element = document.querySelector(selector);
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        return { width: Math.round(rect.width), height: Math.round(rect.height) };
      };
      return {
        hierarchy: size(".hierarchy"),
        inspector: size(".inspector"),
        timeline: size("section.timeline"),
        stage: size(".viewport"),
      };
    });
  }
  async function stored() {
    return page.evaluate((name) => localStorage.getItem(name), KEY);
  }
  async function waitWidth(selector, width) {
    await page.waitForFunction(
      ({ selector, width }) => {
        const element = document.querySelector(selector);
        return (
          element && Math.round(element.getBoundingClientRect().width) === width
        );
      },
      { selector, width },
    );
  }
  async function openMenu() {
    const trigger = page.getByRole("button", { name: "Layout", exact: true });
    if ((await trigger.getAttribute("aria-expanded")) !== "true") {
      await trigger.click();
    }
    return page.getByRole("menu", { name: "Layout", exact: true });
  }

  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".hierarchy").waitFor();
  await page.locator("section.timeline").waitFor();
  const initial = await geometry();
  assert.deepEqual(initial.hierarchy, { width: 249, height: initial.hierarchy.height });
  assert.equal(initial.inspector.width, 267);
  assert.equal(initial.timeline.height, 216);
  assert.ok(initial.stage.width > 0);

  // Dragging the hierarchy divider stores the new width.
  const split = page.locator(".split.x").first();
  const box = await split.boundingBox();
  await page.mouse.move(box.x + 1, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 41, box.y + 20, { steps: 5 });
  await page.mouse.up();
  await waitWidth(".hierarchy", 289);
  let saved = JSON.parse(await stored());
  assert.equal(saved.left, 289);
  assert.equal(saved.right, 267);
  assert.equal(saved.bottom, 216);
  assert.deepEqual(saved.hidden, []);

  // Hiding the inspector keeps every other panel and is persisted.
  await openMenu();
  await page
    .getByRole("menuitemcheckbox", { name: "Inspector", exact: true })
    .click();
  await page.locator(".inspector").waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  saved = JSON.parse(await stored());
  assert.deepEqual(saved.hidden, ["inspector"]);

  // Reopening the editor with the same browser storage restores placement and
  // visibility without resetting the other panels.
  await page.reload();
  await page.locator(".hierarchy").waitFor();
  await page.locator("section.timeline").waitFor();
  await waitWidth(".hierarchy", 289);
  assert.equal((await page.locator(".inspector").count()), 0);
  const restored = await geometry();
  assert.equal(restored.hierarchy.width, 289);
  assert.equal(restored.timeline.height, 216);
  assert.ok(restored.stage.width > 0);

  // The hidden panel comes back through the same menu.
  const menu = await openMenu();
  const inspectorItem = page.getByRole("menuitemcheckbox", {
    name: "Inspector",
    exact: true,
  });
  assert.equal(await inspectorItem.getAttribute("aria-checked"), "false");
  await inspectorItem.click();
  await page.locator(".inspector").waitFor();
  assert.equal(await inspectorItem.getAttribute("aria-checked"), "true");
  await menu.getByText("Reset layout").click();
  await waitWidth(".hierarchy", 249);
  assert.equal((await geometry()).inspector.width, 267);
  assert.equal((await geometry()).timeline.height, 216);
  saved = JSON.parse(await stored());
  assert.deepEqual(saved, {
    version: 1,
    left: 249,
    right: 267,
    bottom: 216,
    hidden: [],
  });

  // A layout saved on a larger window is recovered inside a smaller one: the
  // side panels shrink before the stage does and the timeline stays reachable.
  await page.setViewportSize({ width: 960, height: 500 });
  // `addInitScript` seeds storage before the app reads it on the next load,
  // so no pending effect from the resize can race the injected layout.
  await page.addInitScript(
    ({ name, value }) => localStorage.setItem(name, value),
    {
      name: KEY,
      value: JSON.stringify({
        version: 1,
        left: 360,
        right: 370,
        bottom: 450,
        hidden: ["timeline"],
      }),
    },
  );
  await page.reload();
  await page.locator(".hierarchy").waitFor();
  await page.locator(".inspector").waitFor();
  await waitWidth(".hierarchy", 360);
  const small = await geometry();
  assert.deepEqual(small.inspector, { width: 276, height: small.inspector.height });
  assert.equal(await page.locator("section.timeline").count(), 0);
  assert.ok(small.stage.width >= 320);
  saved = JSON.parse(await stored());
  assert.equal(saved.left, 360);
  assert.equal(saved.right, 276);
  assert.equal(saved.bottom, 246);
  assert.deepEqual(saved.hidden, ["timeline"]);

  // The timeline hidden before the smaller window stays hideable there too.
  const smallMenu = await openMenu();
  await smallMenu.getByText("Reset layout").click();
  await page.locator("section.timeline").waitFor();
  assert.equal((await geometry()).timeline.height, 154);
  assert.equal((await geometry()).hierarchy.width, 249);

  assert.deepEqual(errors, []);
  console.log("layout-panels: ok");
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
