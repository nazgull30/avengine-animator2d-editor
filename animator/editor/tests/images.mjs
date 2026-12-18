import { createServer } from "vite";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const out = process.argv[2];
if (!out) throw Error("usage: node tests/images.mjs <capture-dir>");
await mkdir(out, { recursive: true });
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
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/images-test.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><body></body>",
    }),
  );
  await page.goto(server.resolvedUrls.local[0] + "images-test.html");
  const frames = await page.evaluate(async () =>
    (await import("/tests/images.browser.js")).test(),
  );
  Object.assign(frames, await page.evaluate(async () =>
    (await import("/tests/mesh.browser.js")).testMesh(),
  ));
  page.on("console", message => {
    if (message.text().startsWith("overlap-")) console.log(message.text());
  });
  Object.assign(frames, await page.evaluate(async video =>
    (await import("/tests/slot-overlap.browser.js")).testOverlap(video),
    process.argv.includes("--video"),
  ));
  if (errors.length) throw Error(errors.join("; "));
  for (const [name, url] of Object.entries(frames)) {
    await writeFile(
      join(out, `images-${name}.png`),
      Buffer.from(url.split(",")[1], "base64"),
    );
  }
  console.log(
    "PASS PNG/WebP, rigid and weighted meshes, orientation, pivot, shear, bounds, order, blend, masks, overlap, fallback, replacement, disposal and one cached straight-alpha decode shared by the GPU upload and the neutral image views",
  );
} finally {
  await browser?.close();
  await server.close();
}
