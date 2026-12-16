import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Pass an existing capture directory");
const server = await createServer({ server: { host: "127.0.0.1", port: 0, open: false } });
let browser, page;
try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const button = name => page.getByRole("button", { name, exact: true });
  const panel = page.locator(".modifier-stack");
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await page.getByLabel("Project file").setInputFiles("../crates/schema/tests/fixtures/rig_v1.ron");
  await page.locator(".documentName").filter({ hasText: "geometric_rig_v1" }).waitFor();
  for (const mode of ["Animate", "Setup"]) {
    await button(mode).click();
    await page.locator(".constraintToggle").click();
    await panel.waitFor();
    await button("Arm IK").press("Space");
    await button("Edit IK").waitFor();
    assert.equal(await button("Pause").count(), 0);
    if (mode === "Animate") {
      await button("Next frame").click();
      const at = await panel.locator(".ms-keys form button").innerText();
      assert.match(at, /key · 0\.\d+ s/);
      await panel.getByLabel("Key %").press("ArrowRight");
      assert.equal(await panel.locator(".ms-keys form button").innerText(), at);
      for (const value of ["0", "1.5", "121", "120"]) {
        const input = panel.getByLabel("FPS");
        await input.fill(value);
        assert.equal(await input.evaluate(el => el.checkValidity()), value === "120");
      }
      await panel.getByLabel("FPS").fill("30");
    }
    await page.locator(".constraintToggle").evaluate(el => el.scrollIntoView({ block: "start" }));
    console.log(mode, await panel.evaluate(el => [el.clientWidth, el.scrollWidth, el.clientHeight, el.scrollHeight]));
    await page.screenshot({ path: `${dir}/${mode}.png` });
    await button("Edit IK").click();
    await button("Apply IK").waitFor();
    await button("Cancel").click();
    await button("Add IK").click();
    assert(await button("Apply IK").isDisabled());
    await button("Cancel").click();
    await page.locator(".constraintToggle").click();
    await panel.waitFor({ state: "hidden" });
  }
  assert.deepEqual(errors, []);
  console.log(browser.version(), "v1 integrated panel OK");
} catch (error) {
  await page?.screenshot({ path: `${dir}/failure.png` });
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
