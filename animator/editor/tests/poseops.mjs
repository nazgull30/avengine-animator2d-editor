import { createServer } from "vite";
import { createRequire } from "node:module";
import { access, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const orbitText = await readFile(join(editorRoot, "demo/orbit.json"), "utf8");
const rigText = await readFile(
  join(editorRoot, "../crates/schema/tests/fixtures/rig_v1.json"),
  "utf8",
);

const pkgDir = resolve(editorRoot, "../crates/wasm/pkg");
try {
  await access(join(pkgDir, "avengine_animator_wasm.js"));
  await access(join(pkgDir, "avengine_animator_wasm_bg.wasm"));
} catch {
  throw Error(
    "Missing generated browser WASM package at animator/crates/wasm/pkg. " +
      "Build it first with animator/crates/wasm/build.sh; see animator/crates/wasm/README.md.",
  );
}

const server = await createServer({
  root: editorRoot,
  server: {
    host: "127.0.0.1",
    port: 0,
    open: false,
    fs: { allow: [editorRoot, resolve(editorRoot, "..")] },
  },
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
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.route("**/poseops-test.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><body></body>",
    }),
  );
  await page.goto(server.resolvedUrls.local[0] + "poseops-test.html");
  const result = await page.evaluate(
    async (args) =>
      (await import("/tests/poseops.browser.ts")).test(args.orbit, args.rig),
    { orbit: orbitText, rig: rigText },
  );
  if (errors.length) throw Error(errors.join("; "));
  console.log(
    "PASS pose capture whole rig/subset from sampled locals, derived ids, one replace_document, undo/redo and stale revision",
  );
  console.log(
    "PASS active-constraint capture guard, explicit pre-solve locals, id/name/node/sample guards",
  );
  console.log(
    "PASS rename/delete guards and order, exact fractional stamping, collision reject/replace, interpolation preservation, channel subsets, masks and atomic failures",
  );
  console.log(
    "PASS rest-relative stamping from a nontrivial evaluated baseline, absolute parity, repeated application, one-step undo and relative guards",
  );
  console.log("PASS RON reopen and revision accounting");
  console.log(JSON.stringify({ pkgDir, result }));
} finally {
  await browser?.close();
  await server.close();
}
