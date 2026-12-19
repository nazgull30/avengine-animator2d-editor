import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/tooltips.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const server = await preview({
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const tip = page.getByRole("tooltip");
  const hidden = () => tip.waitFor({ state: "hidden" });
  const capture = (name) =>
    page.screenshot({ path: `${dir}/1280x720-${name}.png` });
  async function verify(control, name, pattern) {
    assert.equal(await tip.locator("strong").innerText(), name);
    assert.match(await tip.innerText(), pattern);
    assert.match(
      await control.getAttribute("aria-describedby"),
      /animator-button-hint/,
    );
    const box = await tip.boundingBox();
    assert(
      box &&
        box.x >= 0 &&
        box.y >= 0 &&
        box.x + box.width <= 1280 &&
        box.y + box.height <= 720,
    );
    assert(
      await tip.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(
          document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
        );
      }),
    );
  }
  const check = (name, pattern) => verify(button(name), name, pattern);
  await page.goto(server.resolvedUrls.local[0]);
  await button("Animate").click();
  const rotation = page.getByRole("spinbutton", { name: "Rotation" });
  await rotation.fill("35");
  await rotation.press("Enter");
  const footer = page.locator("footer");
  const dirty = await footer.innerText();
  assert.match(dirty, /Unsaved changes/);
  const help = button("Help");
  const start = await help.boundingBox();
  await help.hover();
  assert.equal(await tip.count(), 0);
  await check("Help", /F1/);
  assert(!(await help.getAttribute("title")));
  assert.deepEqual(await help.boundingBox(), start);
  await capture("hover-en");
  await page.keyboard.press("Escape");
  await hidden();
  await page.mouse.move(600, 300);
  assert.match(await help.getAttribute("title"), /F1/);
  // A hint follows real pointer movement. Hover is also re-targeted when the
  // page changes under a still pointer (a dialog closing reveals the launcher
  // beneath it), and that must not raise a hint: next to the stage it paints
  // over the frame a browser check captures, and the person never asked for it.
  await help.hover();
  await check("Help", /F1/);
  await page.keyboard.press("Escape");
  await hidden();
  await help.evaluate((el) =>
    el.dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }),
    ),
  );
  const raised = await page
    .waitForFunction(
      () => document.getElementById("animator-button-hint") !== null,
      null,
      // Longer than the delay a hover hint waits before it appears.
      { timeout: 900 },
    )
    .then(
      () => true,
      () => false,
    );
  assert.equal(raised, false, "hover without pointer movement raises no hint");
  await page.mouse.move(600, 300);
  assert.match(await help.getAttribute("title"), /F1/);
  await button("Undo").focus();
  await page.keyboard.press("Tab");
  await check("Redo", /Shift \+ Z/);
  assert(await button("Redo").evaluate((el) => el === document.activeElement));
  await page.evaluate(() => window.dispatchEvent(new Event("scroll")));
  await hidden();
  await button("Play").hover();
  await check("Play", /Space/);
  await button("Play").click();
  await hidden();
  await page.mouse.move(600, 300);
  await button("Pause").hover();
  await check("Pause", /Space/);
  await button("Pause").click();
  await button("New clip").hover();
  await check("New clip", /blank clip/);
  await capture("library-en");
  await help.click();
  await button("Русский").click();
  assert.equal(
    await page.locator("html").getAttribute("data-help-language"),
    "ru",
  );
  await button("Close Help").click();
  await button("New clip").hover();
  await check("New clip", /Создать/);
  await capture("library-ru");
  await button("New clip").click();
  await button("Cancel").hover();
  await check("Cancel", /Отменить/);
  assert(await tip.evaluate((el) => !!el.closest("dialog:modal")));
  await capture("dialog-ru");
  await page.keyboard.press("Escape");
  await hidden();
  assert(await button("Cancel").isVisible());
  await page.keyboard.press("Escape");
  await button("Cancel").waitFor({ state: "hidden" });
  await button("Setup").click();
  // Setup creates a child joint from its skeleton editing panel, which is the
  // mounted control: arm the stage, then place the joint by hand. The panel
  // follows the help language, so its hint resolves from the stable key.
  const panel = page.locator(".skeletonEdit");
  await panel.waitFor();
  assert.equal(await panel.getAttribute("data-language"), "ru");
  const onStage = panel.locator(".skeletonArm");
  const placeJoint = panel.locator(".skeletonPlace button[type=submit]");
  await onStage.hover();
  await verify(onStage, await onStage.innerText(), /дочерний/);
  await page.mouse.move(600, 300);
  await hidden();
  await placeJoint.hover();
  await verify(placeJoint, await placeJoint.innerText(), /дочерний/);
  await page.mouse.move(600, 300);
  await hidden();
  await button("Animate").click();
  await help.click();
  await button("English").click();
  await button("Close Help").click();
  await button("New clip").hover();
  await check("New clip", /blank clip/);
  assert.equal(await footer.innerText(), dirty);
  // The hint follows a rebinding and the real keys keep dispatch.
  const binding = (name) => page.getByLabel(`${name} shortcut`, { exact: true });
  const shortcuts = async () => {
    await button("Keyboard shortcuts").click();
    await page.locator(".shortcutGuide[open]").waitFor();
  };
  const rebind = async (name, key) => {
    await button(`Change ${name} shortcut`).click();
    await binding(name)
      .filter({ hasText: "Press keys" })
      .waitFor();
    await page.keyboard.press(key);
    await binding(name)
      .filter({ hasText: key.toUpperCase() })
      .waitFor();
  };
  await shortcuts();
  assert.equal(await binding("Open help").innerText(), "F1");
  assert.equal(await binding("Play or pause").innerText(), "Space");
  await binding("Open help")
    .filter({ hasText: "F1" })
    .waitFor();
  await rebind("Open help", "h");
  await rebind("Play or pause", "p");
  await button("Done").click();
  await page.locator(".shortcutGuide").waitFor({ state: "hidden" });
  await page.mouse.move(600, 300);
  await help.hover();
  await check("Help", /^H$/m);
  assert.equal(await tip.locator("kbd").innerText(), "H");
  await capture("hover-rebound-help");
  await page.mouse.move(600, 300);
  await hidden();
  await page.keyboard.press("h");
  await page.locator(".helpGuide[open]").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".helpGuide").waitFor({ state: "hidden" });
  // Closing a dialog returns focus to its launcher, which owns its own keys.
  await page.evaluate(() =>
    document.activeElement instanceof HTMLElement
      ? document.activeElement.blur()
      : undefined,
  );
  await button("Play").hover();
  await check("Play", /^P$/m);
  assert.equal(await tip.locator("kbd").innerText(), "P");
  await page.mouse.move(600, 300);
  await hidden();
  await page.keyboard.press("p");
  await button("Pause").waitFor();
  await page.keyboard.press("p");
  await button("Play").waitFor();
  await shortcuts();
  await button("Reset all to defaults").click();
  await button("Done").click();
  await page.locator(".shortcutGuide").waitFor({ state: "hidden" });
  await page.evaluate(() =>
    document.activeElement instanceof HTMLElement
      ? document.activeElement.blur()
      : undefined,
  );
  await page.keyboard.press("h");
  await page.waitForTimeout(300);
  assert.equal(await page.locator(".helpGuide[open]").count(), 0);
  await page.keyboard.press("F1");
  await page.locator(".helpGuide[open]").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".helpGuide").waitFor({ state: "hidden" });
  await page.evaluate(() =>
    document.activeElement instanceof HTMLElement
      ? document.activeElement.blur()
      : undefined,
  );
  await button("Play").hover();
  await check("Play", /^Space$/m);
  assert.equal(await tip.locator("kbd").innerText(), "Space");
  await page.mouse.move(600, 300);
  await hidden();
  assert.equal(await footer.innerText(), dirty);
  assert.deepEqual(errors, []);
  console.log(
    "PASS hover, focus, bounds, dismiss, playback, language, modal, setup, rebinding, dirty state",
  );
} finally {
  await browser?.close();
  await server.close();
}
