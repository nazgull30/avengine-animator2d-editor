// From animator/editor: node --test tests/slot-clips.mjs
import { createRequire } from "node:module";
import { test } from "node:test";
import { createServer } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");

test("sampled slot clipping matches decoded WebM", { timeout: 60000 }, async (t) => {
  const server = await createServer({ server: { host: "127.0.0.1", port: 0, hmr: false } });
  t.after(() => server.close());
  await server.listen();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.resolvedUrls.local[0]);
  const results = await page.evaluate(async () => (await import("/tests/slot-clips.browser.js")).compare());
  console.table(results);
});
