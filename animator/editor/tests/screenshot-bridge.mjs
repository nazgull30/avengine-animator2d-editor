// Run from animator/editor. The in-memory hooks exercise the real production
// stage and session without a listener, a bridge secret or a user profile.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const outDir = await mkdtemp(join(tmpdir(), "screenshot-bridge-"));
let browser;
try {
  await build({
    logLevel: "error",
    build: { outDir },
    plugins: [{
      name: "screenshot-test-only",
      enforce: "pre",
      transform(source, id) {
        if (id.endsWith("/src/bridge/screenshot.ts")) {
          return source + "\nwindow.testShot = toolScreenshot;";
        }
        if (id.endsWith("/src/session/session.ts")) {
          return source.replace("this.backend = backend;", "$& (window.testSessions ??= []).push(this);");
        }
      },
    }],
  });
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1680, height: 960 }, deviceScaleFactor: 2 });
  page.setDefaultTimeout(15000);
  const origin = "http://127.0.0.1:39123";
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    return route.fulfill({ path: join(outDir, url.pathname === "/" ? "index.html" : url.pathname) });
  });
  await page.goto(origin);
  await page.locator(".stage > canvas").waitFor();
  await page.waitForFunction(() => window.testShot && window.testSessions?.some(s => !s.disposed && s.loaded));
  await page.evaluate(async () => {
    const sessions = window.testSessions.filter(s => !s.disposed && s.loaded);
    if (sessions.length !== 1) throw Error(`Expected one editor session, got ${sessions.length}`);
    const session = window.current = sessions[0];
    const original = window.original = session.snapshot().document;
    if (!original.clips.some(c => c.id === "wave")) throw Error("Orbit not loaded");
    for (const name of ["First", "Second"]) {
      const document = structuredClone(original);
      document.clips[0].name = name;
      session.apply(session.revision, { type: "replace_document", document });
    }
    session.undo(session.revision);
    window.baseline = JSON.stringify(session.snapshot());
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  let approvals = 0;
  page.on("dialog", dialog => {
    if (dialog.type() !== "confirm" || !dialog.message().startsWith("Share the current stage")) {
      errors.push("Unexpected dialog");
      return dialog.dismiss();
    }
    return ++approvals === 1 ? dialog.dismiss() : dialog.accept();
  });
  const capture = (args = {}) => page.evaluate(args => window.testShot(window.current, args), args);
  assert.equal(JSON.parse((await capture({ selector: "body" })).content[0].text).error.code, "invalid_arguments");
  const denied = await capture();
  assert.equal(denied.content.length, 1);
  assert.equal(JSON.parse(denied.content[0].text).error.code, "permission_denied");
  const result = await capture();
  const info = JSON.parse(result.content[0].text);
  assert.equal(result.isError, false, JSON.stringify(info));
  assert.equal(info.mode, "stage");
  assert.equal(Math.max(info.width, info.height), 1024);
  const image = result.content[1];
  assert.equal(image.type, "image");
  assert.equal(image.mimeType, "image/png");
  const bytes = Buffer.byteLength(JSON.stringify({ type: "tool_result", id: "1", result }));
  assert.ok(bytes < 8 * 1024 * 1024);
  const pixels = await page.evaluate(async data => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const rgba = ctx.getImageData(0, 0, img.width, img.height).data;
    let opaque = 0, clear = 0;
    for (let i = 3; i < rgba.length; i += 4) {
      if (rgba[i] === 255) opaque++;
      if (!rgba[i]) clear++;
    }
    return { width: img.width, height: img.height, opaque, clear };
  }, image.data);
  assert.equal(pixels.width, info.width);
  assert.equal(pixels.height, info.height);
  assert.ok(pixels.opaque > 100 && pixels.clear > 100);
  await page.evaluate(() => {
    const privateLayer = document.createElement("div");
    privateLayer.style.cssText = "position:fixed;inset:0;background:red;z-index:99999";
    privateLayer.textContent = "private dialog and reference";
    document.querySelector(".stage").append(privateLayer);
  });
  assert.ok((await capture()).content[1].data === image.data, "DOM overlays must not change the PNG");
  await page.evaluate(async () => {
    document.querySelector(".stage").dispatchEvent(new WheelEvent("wheel", { deltaY: -180, bubbles: true }));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.ok((await capture()).content[1].data !== image.data, "Zoom must change the live stage PNG");
  assert.equal(approvals, 4);
  const history = await page.evaluate(() => {
    const s = window.current;
    const unchanged = window.baseline === JSON.stringify(s.snapshot());
    s.redo(s.revision);
    const redo = s.snapshot().document.clips[0].name;
    s.undo(s.revision);
    const undo = s.snapshot().document.clips[0].name;
    s.undo(s.revision);
    return { unchanged, redo, undo, restored: JSON.stringify(s.snapshot().document) === JSON.stringify(window.original) };
  });
  assert.deepEqual(history, { unchanged: true, redo: "Second", undo: "First", restored: true });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ info, bytes, pixels, approvals, history }));
} finally {
  try { await browser?.close(); } finally { await rm(outDir, { recursive: true, force: true }); }
}
