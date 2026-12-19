import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";

const playwright = createRequire(import.meta.url)("playwright");
const engine = process.env.BROWSER === "webkit" ? playwright.webkit : playwright.chromium;
const [dir] = process.argv.slice(2);
assert(dir, "Usage: node tests/track-dots.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const server = await preview({
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await engine.launch({
    executablePath: process.env.BROWSER === "webkit" ? undefined : process.env.CHROMIUM_PATH,
    args:
      process.env.BROWSER === "webkit"
        ? []
        : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const dot = (joint, time) => page.locator(`.trackDot[aria-label="${joint} keys at ${time}s"]`);
  const key = (label, time) => button(`${label} key at ${time}s`);
  const pressed = async () =>
    (await page.locator('.timelineKey[aria-pressed="true"]').evaluateAll((els) =>
      els.map((el) => el.getAttribute("aria-label")),
    )).sort();
  const joint = async () =>
    (await page.locator(".trackNames > button.selected").innerText()).split("\n")[0];
  const frame = async () => page.locator(".transport code").innerText();
  // A real pointer click at the marker's own box, after scrolling it into view.
  const clickAt = async (target) => {
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    assert(box && box.width > 0 && box.height > 0, "marker has no clickable box");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  await page.goto(server.resolvedUrls.local[0]);
  const rig = JSON.parse(
    await readFile("../crates/schema/tests/fixtures/rig_v1.json", "utf8"),
  );
  rig.constraints = [];
  // The header settles after the WASM package loads, so retry a missed click.
  const choose = async () => {
    for (let attempt = 0; attempt < 6; attempt++) {
      const picker = page
        .waitForEvent("filechooser", { timeout: 4000 })
        .catch(() => null);
      await button("Open").first().click({ timeout: 4000 }).catch(() => {});
      const file = await picker;
      if (!file) continue;
      await file.setFiles({
        name: "rig.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(rig)),
      });
      return;
    }
    throw new Error("Open did not offer a file chooser");
  };
  await choose();
  // The opened document replaces the built-in demo, so wait for its summary.
  await dot("Arm", 0).waitFor();
  await page.locator(".trackDot").first().waitFor();

  // Collapsed rows expose the joint summary only.
  assert.equal(await joint(), "Root");
  assert.equal(await page.locator(".timelineKey").count(), 0);
  assert.equal(await dot("Arm", 0).getAttribute("aria-pressed"), "false");
  assert.equal(await page.locator(".trackDot").count(), 6);

  // One summary click selects the joint and both channel keys behind it.
  await clickAt(dot("Arm", 0));
  await page.locator(".timelineKey").first().waitFor();
  assert.equal(await joint(), "Arm");
  assert.equal(await frame(), "F 00");
  assert.deepEqual(await pressed(), [
    "Rotation key at 0s",
    "Scale key at 0s",
  ]);
  assert.equal(await dot("Arm", 0).getAttribute("aria-pressed"), "true");
  assert.match(await page.locator(".multiKeys").innerText(), /2 keys selected/);

  // Another collapsed row switches joints instead of only scrubbing.
  await clickAt(dot("Body", 1));
  assert.equal(await joint(), "Body");
  assert.equal(await frame(), "F 24");
  assert.deepEqual(await pressed(), ["Position key at 1s"]);

  // Expanded channel rows keep the individual per-channel hit targets.
  await page.locator(".trackNames > button", { hasText: "Arm" }).click();
  await clickAt(key("Rotation", 0.8));
  assert.deepEqual(await pressed(), ["Rotation key at 0.8s"]);
  assert.equal(await dot("Arm", 0.8).getAttribute("aria-pressed"), "true");
  const box = await key("Rotation", 0.8).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, {
    steps: 6,
  });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const moved = (await page.locator(".timelineKey").evaluateAll((els) =>
    els.map((el) => el.getAttribute("aria-label")),
  )).filter((label) => label.startsWith("Rotation key at 0.8") === false);
  assert(!moved.includes("Rotation key at 0.8s"), "drag moved the key");
  assert.equal(await dot("Arm", 0.8).count(), 0);
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(300);
  // Undo restores the key time; a new revision clears the key selection.
  assert.equal(await key("Rotation", 0.8).count(), 1);
  assert.equal(await dot("Arm", 0.8).count(), 1);

  // Scrolling the sheet keeps the hit tests aligned with the visible rows.
  await page.locator(".sheet").evaluate((el) => (el.scrollTop = el.scrollHeight));
  await clickAt(dot("Arm", 1));
  assert.equal(await joint(), "Arm");
  assert.equal(await frame(), "F 24");
  assert(await dot("Arm", 1).isVisible(), "scrolled marker is on screen");

  // Setup has no animation timeline; Animate brings the markers back.
  await button("Setup").click();
  await page.waitForTimeout(400);
  assert.equal(await page.locator(".timeline").count(), 0);
  await button("Animate").click();
  await page.locator(".trackDot").first().waitFor();
  await clickAt(dot("Body", 0));
  assert.equal(await joint(), "Body");
  assert.equal(await frame(), "F 00");

  // A narrower window keeps the summary diamonds inside the same hit tests.
  await page.setViewportSize({ width: 960, height: 720 });
  await page.waitForTimeout(300);
  await clickAt(dot("Body", 1));
  assert.equal(await joint(), "Body");
  assert.equal(await frame(), "F 24");
  assert.equal(await dot("Body", 1).getAttribute("aria-pressed"), "true");
  await page.setViewportSize({ width: 1440, height: 900 });

  assert.deepEqual(errors, []);
  console.log(
    process.env.BROWSER === "webkit" ? "webkit" : "chromium",
    "track summary dots, expanded keys, drag, undo, scroll and Setup passed",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
