// Browser regression for responsive Review Player export on a large character.
//
//   node tests/review-player-responsive.mjs <capture-dir> [dist-dir]
//
// Opens the bundled Raptor example, exports all five clips through the production
// UI, and checks that the page paints progress across the later phases while the
// event loop keeps answering. It also verifies cancellation during asynchronous
// HTML assembly, a fresh successful export after cancellation, and the
// downloaded self-contained file rendering offline with no external requests.

import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { preview } from "vite";
import { parseEmbeddedDeck } from "../../review/core/safe-json.mjs";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
const dist = process.argv[3] ?? "dist";
assert(dir, "Usage: node tests/review-player-responsive.mjs <capture-dir> [dist-dir]");
await mkdir(dir, { recursive: true });
const engine = process.env.BROWSER === "webkit" ? "webkit" : "chromium";

const server = await preview({
  build: { outDir: dist, emptyOutDir: false },
  preview: { outDir: dist, host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser =
    engine === "webkit"
      ? await webkit.launch({ executablePath: process.env.BROWSER_PATH })
      : await chromium.launch({
          executablePath: process.env.CHROMIUM_PATH,
          args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
        });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(60000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/favicon|WebGL|WebGPU|GPU stall/i.test(message.text())) {
      errors.push(message.text());
    }
  });

  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await page.getByRole("button", { name: "Examples", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Raptor/ }).click();
  await page.locator(".stage canvas").waitFor();
  await page.locator('footer .documentName[title="raptor.ron"]').waitFor();
  await page.getByRole("combobox", { name: "Clip", exact: true }).locator('option[value="walk"]').waitFor({ state: "attached" });

  const launch = page.getByRole("button", { name: "Review Player (.html)", exact: true });
  const dialog = page.getByRole("dialog", { name: "Review Player (.html)" });
  const exportButton = dialog.getByRole("button", { name: "Export Review Player", exact: true });
  const download = dialog.getByRole("link", { name: "Download HTML", exact: true });
  const openDialog = async () => {
    await launch.click();
    await dialog.waitFor();
    await exportButton.waitFor();
    await page.waitForFunction(
      (node) => node instanceof HTMLButtonElement && !node.disabled,
      await exportButton.elementHandle(),
    );
  };

  const startInstrumentation = async () => {
    await page.evaluate(() => {
      const status = document.querySelector('dialog.reviewDialog [role="status"]');
      const profile = (window.__reviewResponsive = {
        start: 0,
        running: true,
        painted: [],
        statuses: [],
        timerGaps: [],
        rafGaps: [],
      });
      const read = () => ({
        text: (status.textContent ?? "").replace(/\s+/g, " ").trim(),
        phase: status.getAttribute("data-review-progress-phase"),
        completed: Number(status.getAttribute("data-review-progress-completed")),
        total: Number(status.getAttribute("data-review-progress-total")),
      });
      let lastPainted = "";
      let lastRaf = 0;
      const paint = (time) => {
        if (!profile.running) return;
        if (profile.start) {
          if (lastRaf) profile.rafGaps.push(time - lastRaf);
          lastRaf = time;
          const current = read();
          if (current.text !== lastPainted) {
            lastPainted = current.text;
            profile.painted.push({ at: time - profile.start, ...current });
          }
        }
        requestAnimationFrame(paint);
      };
      requestAnimationFrame(paint);
      let lastTimer = performance.now();
      const tick = () => {
        if (!profile.running) return;
        const now = performance.now();
        if (profile.start) profile.timerGaps.push(now - lastTimer);
        lastTimer = now;
        setTimeout(tick, 0);
      };
      setTimeout(tick, 0);
      const observer = new MutationObserver(() => {
        if (!profile.start) return;
        const current = read();
        const last = profile.statuses[profile.statuses.length - 1];
        if (!last || last.text !== current.text) {
          profile.statuses.push({ at: performance.now() - profile.start, ...current });
        }
      });
      observer.observe(status, { childList: true, subtree: true, characterData: true, attributes: true });
      profile.stop = () => {
        profile.running = false;
        const max = (values) => (values.length ? Math.max(...values) : 0);
        return {
          painted: profile.painted,
          statuses: profile.statuses,
          maxTimerGapMs: Math.round(max(profile.timerGaps) * 10) / 10,
          maxRafGapMs: Math.round(max(profile.rafGaps) * 10) / 10,
        };
      };
    });
  };

  await openDialog();
  await startInstrumentation();
  const startedAt = Date.now();
  await page.evaluate(() => {
    window.__reviewResponsive.start = performance.now();
  });
  await exportButton.click();
  await download.or(dialog.getByRole("alert").first()).first().waitFor({ timeout: 120000 });
  const elapsedMs = Date.now() - startedAt;
  assert.equal(await download.isVisible(), true, await dialog.innerText());
  const finalStatus = await dialog.getByRole("status").innerText();
  assert.match(finalStatus, /live Rust WASM/);
  const profile = await page.evaluate(() => window.__reviewResponsive.stop());

  assert.ok(profile.painted.length >= 6, `expected painted progress frames, saw ${profile.painted.length}`);
  const paintedPhases = new Set(profile.painted.map((entry) => entry.phase).filter(Boolean));
  assert.ok(paintedPhases.has("camera"), `expected painted camera progress: ${JSON.stringify(profile.painted)}`);
  assert.ok(paintedPhases.has("deck"), `expected painted deck progress: ${JSON.stringify(profile.painted)}`);
  assert.ok(paintedPhases.has("assemble"), `expected painted assemble progress: ${JSON.stringify(profile.painted)}`);
  assert.ok(
    profile.painted.some((entry) => /Writing HTML file/.test(entry.text) && /of 42 payloads/.test(entry.text)),
    "expected painted per-payload assemble progress",
  );
  for (const [index, entry] of profile.statuses.entries()) {
    if (!entry.phase) continue;
    assert.ok(entry.total > 0 && entry.completed >= 0 && entry.completed <= entry.total, JSON.stringify(entry));
    if (index > 0) {
      const previous = profile.statuses[index - 1];
      if (previous.phase) assert.ok(entry.completed >= previous.completed, "completed work units stay monotonic");
    }
  }
  // Two seconds of main-thread work used to block the event loop for 5-8 seconds.
  assert.ok(profile.maxTimerGapMs < 500, `main-thread gap ${profile.maxTimerGapMs}ms must stay responsive`);
  console.log(
    `Raptor export ${elapsedMs}ms, max timer gap ${profile.maxTimerGapMs}ms, max rAF gap ${profile.maxRafGapMs}ms, ` +
      `${profile.painted.length} painted progress states`,
  );

  await page.screenshot({ path: `${dir}/responsive-raptor-result.png` });
  const downloading = page.waitForEvent("download");
  await download.click();
  const file = await downloading;
  assert.equal(file.suggestedFilename(), "raptor-review.html");
  const htmlPath = `${dir}/${file.suggestedFilename()}`;
  await file.saveAs(htmlPath);
  const html = await readFile(htmlPath, "utf8");
  const { deck } = parseEmbeddedDeck(html);
  assert.equal(deck.mode, "interactive");
  assert.equal(deck.projects[0].clips.length, 5);
  assert.equal(deck.projects[0].textures.length, 38);
  assert.ok(deck.projects.every((project) => project.clips.every((clip) => clip.camera.scale > 0)));
  assert.match(html, /wasm-unsafe-eval/);
  assert.ok(!html.includes(process.cwd()), "exported HTML must not leak host paths");

  // The downloaded file renders offline with all network routes blocked.
  const offline = await browser.newContext({ viewport: { width: 960, height: 720 } });
  const externalRequests = [];
  await offline.route(/^https?:/i, (route) => {
    externalRequests.push(route.request().url());
    return route.abort();
  });
  const viewer = await offline.newPage();
  viewer.setDefaultTimeout(30000);
  const viewerErrors = [];
  viewer.on("pageerror", (error) => viewerErrors.push(error.message));
  await viewer.goto(pathToFileURL(htmlPath).href);
  const canvas = viewer.locator("#review-root canvas").first();
  await canvas.waitFor();
  const box = await canvas.boundingBox();
  assert.ok(box && box.width > 100 && box.height > 100, "offline player canvas is visible");
  let viewerText = "";
  for (let attempt = 0; attempt < 120; attempt += 1) {
    viewerText = await viewer.locator("#review-root").innerText();
    if (viewerText.trim().length > 0 && !/Loading|Загрузка/.test(viewerText)) break;
    await viewer.waitForTimeout(250);
  }
  assert.ok(viewerText.trim().length > 0 && !/Loading|Загрузка/.test(viewerText), "offline player rendered its UI");
  assert.match(viewerText, /Raptor/);
  assert.match(viewerText, /Gun Grab|Gun Holster|Jump|Roar|Walk/);
  await viewer.screenshot({ path: `${dir}/responsive-raptor-offline.png` });
  assert.deepEqual(externalRequests, []);
  assert.deepEqual(viewerErrors, []);
  await offline.close();

  // Cancel during asynchronous HTML assembly, then export again in the same dialog.
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await launch.click();
  await dialog.waitFor();
  await page.waitForFunction(
    (node) => node instanceof HTMLButtonElement && !node.disabled,
    await exportButton.elementHandle(),
  );
  await exportButton.click();
  await page.waitForFunction(
    () => document.querySelector('dialog.reviewDialog [role="status"]')?.getAttribute("data-review-progress-phase") === "assemble",
    undefined,
    { timeout: 30000 },
  );
  const cancel = dialog.getByRole("button", { name: "Cancel export", exact: true });
  await cancel.click();
  await dialog.getByText("Export cancelled.", { exact: true }).waitFor();
  await page.waitForTimeout(300);
  assert.equal(await dialog.getByRole("link", { name: "Download HTML", exact: true }).count(), 0);
  assert.equal(await exportButton.isDisabled(), false, "export is enabled again after cancellation");
  await page.screenshot({ path: `${dir}/responsive-raptor-cancelled.png` });

  await exportButton.click();
  await download.or(dialog.getByRole("alert").first()).first().waitFor({ timeout: 120000 });
  assert.equal(await download.isVisible(), true, "export after cancellation completes");
  assert.deepEqual(errors, []);
  console.log("review player responsive export verified in", dir);
} finally {
  await browser?.close();
  await server.httpServer.close();
}
