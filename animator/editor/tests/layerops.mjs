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
  await page.route("**/layerops-test.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><body></body>",
    }),
  );
  await page.goto(server.resolvedUrls.local[0] + "layerops-test.html");
  const result = await page.evaluate(
    async (args) =>
      (await import("/tests/layerops.browser.ts")).test(args.orbit, args.rig),
    { orbit: orbitText, rig: rigText },
  );
  if (errors.length) throw Error(errors.join("; "));
  console.log(
    "PASS layer array order drives the real drawable order, reorder/undo/redo and index guards",
  );
  console.log(
    "PASS create/rename/visibility/lock on locked and unlocked layers, derived and explicit ids",
  );
  console.log(
    "PASS safe removal of empty unreferenced layers and slot-reference reporting",
  );
  console.log(
    "PASS named mask create/edit with explicit node and slot membership, inversion and locked-layer guards",
  );
  console.log(
    "PASS layer and clip mask assignment/clear effects through real sampling, no dangling removal",
  );
  console.log(
    "PASS existing schema validation rejects dangling masks, slot layers and duplicate ids atomically",
  );
  console.log("PASS history, stale revision and RON reopen of layer and mask state");
  console.log(JSON.stringify({ pkgDir, result }));
} finally {
  await browser?.close();
  await server.close();
}
