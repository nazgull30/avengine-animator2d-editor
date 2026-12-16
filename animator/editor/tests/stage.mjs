import { createServer } from "vite";
import { createRequire } from "node:module";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const [, , out, samplesDir] = process.argv;
if (!out) throw Error("usage: node tests/stage.mjs <capture-dir> [sample-dir]");
await mkdir(out, { recursive: true });
const samples = {};
if (samplesDir)
  for (const frame of [0, 18, 24]) {
    samples[frame] = JSON.parse(
      await readFile(join(samplesDir, `orbit-${frame}.json`), "utf8"),
    );
  }
const server = await createServer({
  server: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.route("**/stage-test.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><body></body>",
    }),
  );
  await page.goto(server.resolvedUrls.local[0] + "stage-test.html");
  const frames = await page.evaluate(
    async (data) => (await import("/tests/stage.browser.js")).test(data),
    samples,
  );
  console.log(
    "PASS synthetic matrix, shapes, reorder, visibility, camera, selection and preview",
  );
  for (const { frame, height, painted, changed, before, after } of frames) {
    for (const [label, url] of Object.entries({ before, after })) {
      await writeFile(
        join(out, `orbit-${frame}-960x${height}-${label}.png`),
        Buffer.from(url.split(",")[1], "base64"),
      );
    }
    console.log({ frame, height, painted, changed });
    if (painted <= 18000 || changed >= 200)
      throw Error(`Orbit mismatch at ${frame}`);
  }
} finally {
  await browser?.close();
  await server.close();
}
