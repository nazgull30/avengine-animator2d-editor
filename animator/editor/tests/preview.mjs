import { createServer } from "vite";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const out = process.argv[2];
if (!out) throw Error("usage: node tests/preview.mjs <capture-dir>");
await mkdir(out, { recursive: true });
const root = fileURLToPath(new URL("../", import.meta.url));
const fixtures = await Promise.all(
  ["demo/orbit.json", "../crates/schema/tests/fixtures/rig_v1.json"].map(
    (path) => readFile(join(root, path), "utf8"),
  ),
);
const server = await createServer({
  root,
  server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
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
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await page.route("**/preview-test.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><body></body>",
    }),
  );
  await page.goto(server.resolvedUrls.local[0] + "preview-test.html");
  const captures = await page.evaluate(
    async (data) => (await import("/tests/preview.browser.ts")).test(data),
    fixtures,
  );
  if (errors.length) throw Error(errors.join("; "));
  for (const [name, data] of Object.entries(captures)) {
    const png = Buffer.from(data, "base64");
    await writeFile(join(out, `${name}.png`), png);
    console.log(
      `PASS ${name}: ${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`,
    );
  }
} finally {
  await browser?.close();
  await server.close();
}
