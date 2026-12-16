import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/motion-preview.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const server = await createServer({
  cacheDir: resolve(dir, ".vite"),
  build: { outDir: resolve(dir, "dist") },
  server: {
    host: "127.0.0.1",
    port: 0,
    open: false,
    hmr: false,
    watch: null,
    fs: { allow: [resolve(".."), resolve("../../examples")] },
  },
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const url = server.resolvedUrls.local[0];
  await page.route("**/*", (route) => {
    if (route.request().url().startsWith(url)) return route.continue();
    errors.push(route.request().url());
    return route.abort();
  });
  await page.goto(url, { timeout: 30000 });
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Open", exact: true }).click();
  const doc = JSON.parse(await readFile("demo/orbit.json", "utf8"));
  doc.name = "Preview test";
  await (
    await picker
  ).setFiles({
    name: "preview.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(doc)),
  });
  await page.locator(".documentName").filter({ hasText: doc.name }).waitFor();
  await page
    .getByRole("button", { name: "Transfer clip", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Transfer clip" });
  const button = (name) => dialog.getByRole("button", { name, exact: true });
  await dialog.waitFor();
  await page.evaluate(async () => {
    const { AnimatorSession } = await import("/src/session/session.ts");
    const live = new Set();
    window.stats = { live: 0, closed: 0, samples: 0, peak: 0 };
    for (const method of ["loadRon", "sample", "dispose"]) {
      const original = AnimatorSession.prototype[method];
      AnimatorSession.prototype[method] = function (...args) {
        if (method === "loadRon") live.add(this);
        if (method === "dispose" && live.delete(this)) window.stats.closed++;
        if (method === "sample" && live.has(this)) window.stats.samples++;
        window.stats.live = live.size;
        window.stats.peak = Math.max(live.size, window.stats.peak);
        return original.apply(this, args);
      };
    }
  });
  const monitor = dialog.locator(".motionMonitor");
  const svg = monitor.locator("svg");
  const markup = () => svg.evaluate((el) => el.innerHTML);
  async function frames(name) {
    await svg.locator("line").first().waitFor({ state: "attached" });
    assert.equal(await svg.locator("image").count(), 0);
    assert.equal(await svg.locator("circle").count(), (await svg.locator("line").count()) + 1);
    const box = await svg.getAttribute("viewBox");
    const before = await markup();
    const first = await monitor.screenshot({ path: `${dir}/${name}-a.png` });
    await page.waitForFunction(
      (html) =>
        document.querySelector(".motionMonitor svg")?.innerHTML !== html,
      before,
    );
    await page.waitForTimeout(137);
    const second = await monitor.screenshot({ path: `${dir}/${name}-b.png` });
    assert(!first.equals(second), `${name} frames must change`);
    assert.equal(await svg.getAttribute("viewBox"), box);
    console.log(name, box);
  }
  await button("Save current clip").click();
  await dialog.getByLabel("Label", { exact: true }).fill("Personal wave");
  await dialog.getByLabel("Category", { exact: true }).selectOption("run");
  await button("Save motion").click();
  await button("Personal wave").focus();
  await frames("personal");
  await button("Other").click();
  await button("Reach · Orbit").hover();
  await monitor.getByRole("img", { name: "Reach · Orbit preview" }).waitFor();
  await frames("reach");
  await button("Other").focus();
  await page.keyboard.press("Tab");
  for (const label of ["Wave · Orbit", "Reach · Orbit"]) {
    assert(await button(label).evaluate((el) => el === document.activeElement));
    await monitor.getByRole("img", { name: `${label} preview` }).waitFor();
    await frames(label.split(" ")[0].toLowerCase() + "-keyboard");
    if (label === "Wave · Orbit") await page.keyboard.press("Tab");
  }
  await page.screenshot({ path: `${dir}/picker.png` });
  assert.equal(await dialog.getByLabel("Source clip").count(), 0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForTimeout(100);
  const still = await markup();
  await page.waitForTimeout(200);
  assert.equal(still, await markup());
  assert.equal(await page.evaluate(() => window.stats.peak), 1);
  await page.keyboard.press("Enter");
  await dialog.getByLabel("Source clip", { exact: true }).waitFor();
  await page.keyboard.press("Tab");
  await button("Other").focus();
  await monitor.getByRole("img", { name: "Reach · Orbit preview" }).waitFor();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.waitForFunction(() => window.stats.live === 0);
  const stats = await page.evaluate(() => window.stats);
  assert(stats.closed >= 3);
  assert.match(await page.locator("footer").innerText(), /r0\b/);
  assert.deepEqual(errors, []);
  console.log("PASS", stats);
} catch (error) {
  await browser
    ?.contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: `${dir}/failure.png` });
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
