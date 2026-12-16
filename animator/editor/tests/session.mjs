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
  await page.route("**/session-test.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><body></body>",
    }),
  );
  await page.goto(server.resolvedUrls.local[0] + "session-test.html");
  const result = await page.evaluate(
    async (args) =>
      (await import("/tests/session.browser.ts")).test(args.orbit, args.rig),
    { orbit: orbitText, rig: rigText },
  );
  if (errors.length) throw Error(errors.join("; "));
  console.log("PASS session WASM load, Orbit frame 18, edit, undo/redo");
  console.log(
    `PASS stale rejection, invalid-load preservation, atomic batch, rollback, export/reimport, dispose`,
  );
  console.log(
    `PASS typed playback start/ties/multi-wrap/stale/invalid input with unchanged revision and history`,
  );
  console.log(
    `PASS typed motion diagnostics peaks/bounds/loop gaps, contact slip, joint violation, invalid budget/structured errors and unchanged history`,
  );
  console.log(
    `PASS typed mix override/additive mask/discrete policies and crossfade endpoints/midpoint, invalid weight/blend, structured errors and unchanged history`,
  );
  console.log(
    `PASS typed retarget JSON/RON preview, distinct proportions, fractional keys, stale/bad maps/constraints, replace_document undo and export`,
  );
  console.log(
    `PASS typed breathing/walk previews, collision/bindings/easing/range/stale/parse structured errors and unchanged revision/history`,
  );
  console.log(
    `PASS typed procedural replace_document undo/redo export/reopen sampling`,
  );
  console.log(JSON.stringify({ pkgDir, result }));
} finally {
  await browser?.close();
  await server.close();
}
