import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/motion-path.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const server = await preview({
  build: { outDir: process.argv[3] ?? "dist" },
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const canvas = page.locator(".stage canvas");
  const legend = page.locator(".speedLegend");
  const shot = async (name) => {
    await page.screenshot({ path: `${dir}/${name}.png` });
    return canvas.screenshot({ path: `${dir}/${name}-canvas.png` });
  };
  const select = (name) =>
    page.locator(".tree").getByText(name, { exact: true }).click();
  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();

  await select("Forearm.R");
  assert.equal(
    await button("Motion path").getAttribute("aria-pressed"),
    "false",
  );
  assert.equal(await legend.count(), 0);
  const off = await shot("orbit-off");
  await button("Motion path").click();
  assert.equal(
    await button("Motion path").getAttribute("aria-pressed"),
    "true",
  );
  await legend.waitFor();
  assert.match(await legend.innerText(), /Forearm\.R/);
  assert.match(await legend.innerText(), /0 u\/s/);
  assert.match(
    await legend.locator("i").evaluate((node) => getComputedStyle(node).backgroundImage),
    /linear-gradient/,
  );
  const on = await shot("orbit-path");
  assert(!off.equals(on), "speed path did not change the rendered canvas");

  const speedText = await legend.innerText();
  const measured = Number(/([0-9.]+) u\/s/.exec(
    speedText.replace("0 u/s", ""),
  )?.[1]);
  assert(Number.isFinite(measured) && measured > 0, `invalid legend speed: ${speedText}`);
  const analyze = button("Analyze");
  assert.equal(
    await analyze.evaluate((node) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      const hit = document.elementFromPoint(x + width / 2, y + height / 2);
      return hit === node || node.contains(hit);
    }),
    true,
    "transport playback controls covered the Analyze trigger",
  );
  await analyze.click();
  const dialog = page.getByRole("dialog", { name: "Motion analysis" });
  const row = dialog.locator("tbody tr").filter({
    has: page.locator("td", { hasText: /^forearm\.R$/ }),
  });
  await row.waitFor();
  const peak = await row.getByRole("button", { name: /peak speed/ }).innerText();
  const reference = Number(peak.trim().split(/\s+/)[0]);
  assert(
    Math.abs(reference - measured) <= Math.max(1e-4, reference * 1e-4),
    `legend ${measured} u/s does not match Motion analysis peak ${reference} u/s`,
  );
  await button("Close analysis").click();
  await button("Motion path").click();
  assert.equal(await legend.count(), 0);
  const restored = await shot("orbit-restored");
  assert(restored.equals(off), "turning Motion path off did not restore the canvas");

  await select("Root");
  const rootOff = await shot("orbit-root-off");
  await button("Motion path").click();
  await page.waitForFunction(() =>
    document.querySelector(".speedLegend")?.innerText.includes("Stationary"),
  );
  assert.match(await legend.innerText(), /Stationary · 0 u\/s/);
  const stationary = await shot("orbit-stationary");
  assert(!stationary.equals(rootOff), "stationary path was not rendered");
  await button("Motion path").click();
  assert.equal(await legend.count(), 0);
  assert((await shot("orbit-root-restored")).equals(rootOff));

  await select("Forearm.R");
  await button("Preview").click();
  const previewOff = await shot("orbit-preview-off");
  await button("Animate").click();
  await button("Motion path").click();
  await button("Preview").click();
  assert.equal(await button("Motion path").count(), 0);
  assert.equal(await legend.count(), 0);
  assert((await shot("orbit-preview")).equals(previewOff), "preview showed the motion path");
  console.log(
    `Orbit: legend peak ${measured} u/s matches Motion analysis ${reference} u/s; stationary, restore and preview passed`,
  );
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
