import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/live.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const server = await preview({
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    // Enabling fallback alone leaves full Chromium on the host GPU, where
    // repeated captures of the same paused pose can differ at shape edges.
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const errors = [];
  for (const [width, height] of [
    [1280, 720],
    [1440, 900],
  ]) {
    const page = await browser.newPage({ viewport: { width, height } });
    page.setDefaultTimeout(7500);
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e);
    });
    const prefix = `${dir}/${width}x${height}`;
    const button = (name) => page.getByRole("button", { name, exact: true });
    const field = (name) => page.getByRole("spinbutton", { name });
    const slider = page.getByRole("slider");
    const frame = async () =>
      Number(await slider.getAttribute("aria-valuenow"));
    const capture = async (name) => {
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      await page.screenshot({ path: `${prefix}-${name}.png` });
      return page.locator(".stage canvas").screenshot({
        path: `${prefix}-${name}-canvas.png`,
      });
    };
    const edit = async (label, value) => {
      await field(label).fill(String(value));
      await field(label).press("Enter");
      assert.equal(Number(await field(label).inputValue()), value);
    };
    const wasm = page.waitForResponse((r) => r.url().endsWith(".wasm"));
    await page.goto(server.resolvedUrls.local[0]);
    assert((await wasm).ok());
    await page.locator(".stage canvas").waitFor();
    await page.locator(".tree").getByText("Forearm.R").click();
    assert.equal(
      await page.locator(".identity small").innerText(),
      "forearm.R",
    );
    await page.locator(".tree").getByText("Upper arm.R").click();
    const box = await slider.boundingBox();
    await page.mouse.move(box.x + 1, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + (box.width * 18) / 48, box.y + 10, {
      steps: 4,
    });
    await page.mouse.up();
    assert.equal(await frame(), 18);
    assert.equal(await field("Rotation").inputValue(), "91");
    const before = await capture("18");
    await edit("Rotation", 20);
    const after = await capture("18-edit");
    assert(!after.equals(before), "rotation did not change canvas");
    await button("Undo").click();
    assert.equal(await field("Rotation").inputValue(), "91");
    assert(
      before.equals(await capture("18-undo")),
      "undo did not restore canvas",
    );
    await button("Redo").click();
    assert(after.equals(await capture("18-redo")), "redo did not restore edit");
    await button("Undo").click();
    for (const [label, value] of [
      ["Position X", 85],
      ["Scale Y", 1.5],
    ]) {
      await edit(label, value);
      assert(!before.equals(await capture(label.replace(" ", "-"))));
      await button("Undo").click();
    }
    await button("Play").click();
    await page.waitForFunction(
      () =>
        document
          .querySelector("[role=slider]")
          .getAttribute("aria-valuenow") !== "18",
    );
    await button("Pause").click();
    console.log(
      width,
      height,
      "TRS, undo/redo, playback paused at",
      await frame(),
    );
    await button("Setup").click();
    await page.getByText("No image attachments in this document.").waitFor();
    await capture("setup");
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
