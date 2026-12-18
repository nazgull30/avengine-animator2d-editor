import { createServer } from "vite";
import { createRequire } from "node:module";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const out = process.argv[2];
if (!out) throw Error("usage: node tests/preview.mjs <capture-dir>");
const BACKEND = process.env.AVENGINE_CAPTURE_BACKEND === "webgl2" ? "webgl2" : "webgpu";
const root = fileURLToPath(new URL("../", import.meta.url));
// The preview renders on the shared Rust offscreen renderer, so the run needs
// the package for the generation it verifies; without it the check reports the
// gap and exits zero instead of failing a checkout that never built it.
const pkg = join(root, BACKEND === "webgl2" ? "../crates/wasm-render/pkg-webgl" : "../crates/wasm-render/pkg");
try {
  await stat(join(pkg, "avengine_animator_wasm_render.js"));
} catch {
  console.log(`skip: the ${BACKEND} preview package is not built at ${pkg}`);
  process.exit(0);
}
await mkdir(out, { recursive: true });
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
  const address = server.httpServer.address();
  const port = typeof address === "object" && address ? address.port : null;
  if (!port) throw Error("Vite did not report a loopback port");
  const origin = `http://127.0.0.1:${port}`;
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: [
      BACKEND === "webgl2" ? "--use-angle=swiftshader" : "--enable-unsafe-webgpu",
      "--enable-unsafe-swiftshader",
      `--unsafely-treat-insecure-origin-as-secure=${origin}`,
      `--ip-address-space-overrides=127.0.0.1:${port}=public`,
    ],
  });
  const page = await browser.newPage();
  if (BACKEND === "webgl2") {
    // Hide WebGPU before any page script runs so the preview opens the WebGL2
    // fallback package instead of trying the richer generation first.
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "gpu", { get: () => undefined });
    });
  }
  await page
    .context()
    .grantPermissions(["local-network-access"], { origin });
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
  await page.goto(origin + "/preview-test.html");
  const captures = await page.evaluate(
    async ({ fixtures, backend }) =>
      (await import("/tests/preview.browser.ts")).test(fixtures, backend),
    { fixtures, backend: BACKEND },
  );
  if (errors.length) throw Error(errors.join("; "));
  for (const [name, data] of Object.entries(captures)) {
    const png = Buffer.from(data, "base64");
    await writeFile(join(out, `${name}.png`), png);
    console.log(
      `PASS ${BACKEND} ${name}: ${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`,
    );
  }
} finally {
  await browser?.close();
  await server.close();
}
