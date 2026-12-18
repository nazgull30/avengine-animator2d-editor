// Cost of switching examples in the built editor: the first open of every
// shipped pack and a repeat open once the browser cache is warm.
//
//   node tests/example-load-performance.mjs <run-dir> [dist-dir] [--json]
//
// The app is served from `dist` over loopback and Chromium is throttled through
// CDP to a fixed round-trip latency and bandwidth, so the per-image request
// waterfall a real static host exposes is visible and identical between the
// before and after runs of one change. Nothing is asserted about absolute
// timing: the script prints and stores the durations, request counts and bytes
// it observed, and fails only when a pack does not finish opening, a request
// fails, a repeat open refetches an example's own files, or an art pack asks
// for none of its parts. Each duration also splits into `bind_ms`, from the
// menu click until the footer names the new document, and `settle_ms`, the
// two animation frames the test spends proving the packed frame painted. The
// split separates real document, art and licence binding from that fixed wait;
// a warm open with zero art refetches still reports both.
//
// Latency and bandwidth default to 40 ms and 40 Mbit/s. `LATENCY_MS`,
// `DOWNLOAD_KBPS`, `UPLOAD_KBPS` and `EXAMPLES` (a comma-separated pack id list)
// override them.

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const editorRoot = fileURLToPath(new URL("..", import.meta.url));
const runsRoot = fileURLToPath(new URL("../../../runs", import.meta.url));

/// Resolve Playwright from the ignored local install, then from the editor.
function playwright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    join(runsRoot, "pw/package.json"),
    join(editorRoot, "package.json"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const require = createRequire(
        candidate.endsWith("package.json") ? candidate : join(candidate, "package.json"),
      );
      return require("playwright");
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error(
    "Playwright is missing; install it under runs/pw as documented in the bench README.",
  );
}

async function vite() {
  const require = createRequire(join(editorRoot, "package.json"));
  return import(pathToFileURL(require.resolve("vite")).href);
}

const PACKS = [
  { id: "fabric", label: "Fabric", art: true },
  { id: "mix-and-match", label: "Mix and Match", art: true },
  { id: "orbit", label: "Orbit", art: false },
  { id: "owl", label: "Owl", art: true },
  { id: "raptor", label: "Raptor", art: true },
  { id: "ribbon", label: "Ribbon", art: true },
  { id: "spineboy", label: "Spineboy", art: true },
  { id: "stretchyman", label: "Stretchyman", art: true },
  { id: "tank", label: "Tank", art: true },
  { id: "vine", label: "Vine", art: true },
];

const args = process.argv.slice(2);
const jsonOnly = args.includes("--json");
const [runDirArg, distArg = "dist"] = args.filter((arg) => !arg.startsWith("--"));
assert(runDirArg, "Usage: node tests/example-load-performance.mjs <run-dir> [dist-dir] [--json]");
const runDir = resolve(runDirArg);
const dist = resolve(editorRoot, distArg);
await mkdir(runDir, { recursive: true });

const latency = Number(process.env.LATENCY_MS ?? 40);
const downloadKbps = Number(process.env.DOWNLOAD_KBPS ?? 40000);
const uploadKbps = Number(process.env.UPLOAD_KBPS ?? 20000);
const wanted = process.env.EXAMPLES
  ? new Set(process.env.EXAMPLES.split(",").map((id) => id.trim()))
  : undefined;
const packs = wanted ? PACKS.filter((pack) => wanted.has(pack.id)) : PACKS;
assert(packs.length > 0, "EXAMPLES selected no shipped pack");

const { chromium } = playwright();
const { preview } = await vite();
// Hashed build output is cacheable; GitHub Pages allows ten minutes, and the
// same header is served here so a repeat open reuses the parts instead of
// revalidating them against this local server.
const server = await preview({
  build: { outDir: dist, emptyOutDir: false },
  preview: {
    outDir: dist,
    host: "127.0.0.1",
    port: 0,
    open: false,
    headers: { "Cache-Control": "public, max-age=600" },
  },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(60000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => void dialog.accept());

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  // One measurement window at a time. It records every request started while it
  // is open, keeps counting bytes until each of them settles, and resolves once
  // the caller seals it and nothing it saw is still in flight.
  let window = null;
  const live = new Map();
  function finish(record) {
    if (!record) return;
    live.delete(record.id);
    const owner = record.window;
    if (!owner) return;
    owner.inflight -= 1;
    owner.maybeResolve();
  }
  cdp.on("Network.requestWillBeSent", ({ requestId, request }) => {
    const record = { id: requestId, url: request.url, bytes: 0, type: undefined, mime: undefined, window };
    live.set(requestId, record);
    if (!window) return;
    window.requests.push(record);
    window.inflight += 1;
  });
  cdp.on("Network.responseReceived", ({ requestId, response }) => {
    const record = live.get(requestId);
    if (record) {
      record.status = response.status;
      record.type = response.type;
      record.mime = response.mimeType;
      record.cached = Boolean(
        response.fromDiskCache || response.fromServiceWorker || response.fromPrefetchCache,
      );
    }
  });
  cdp.on("Network.loadingFinished", ({ requestId, encodedDataLength }) => {
    const record = live.get(requestId);
    if (record) record.bytes = encodedDataLength;
    finish(record);
  });
  cdp.on("Network.loadingFailed", ({ requestId, errorText, canceled }) => {
    const record = live.get(requestId);
    if (record) {
      record.failed = errorText;
      record.canceled = canceled;
    }
    finish(record);
  });

  function openWindow() {
    assert.equal(window, null, "one measurement window at a time");
    const state = { requests: [], inflight: 0, sealed: false };
    const promise = new Promise((resolve) => {
      state.maybeResolve = () => {
        if (!state.sealed || state.inflight > 0) return;
        window = null;
        resolve(state.requests);
      };
    });
    // Seal once the pack is painted: later requests belong to the next window.
    state.close = () => {
      state.sealed = true;
      state.maybeResolve();
    };
    window = state;
    return { state, promise };
  }

  const button = (name) => page.getByRole("button", { name, exact: true });
  const trigger = button("Examples");
  const canvas = page.locator(".stage canvas");
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );

  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  await trigger.waitFor();
  // Throttle only the example switching; the app's own boot is not measured.
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency,
    downloadThroughput: Math.round((downloadKbps * 1024) / 8),
    uploadThroughput: Math.round((uploadKbps * 1024) / 8),
    connectionType: "cellular3g",
  });

  /// Open one pack from the Examples menu; the footer's document name changes
  /// only after its art is bound, and two animation frames let it paint. The
  /// previous open leaves the trigger disabled while it reads, so wait for it.
  async function openFromMenu(pack) {
    await trigger.waitFor();
    await page.waitForFunction(
      () =>
        !document.querySelector('.project button[aria-label="Examples"]')?.disabled,
    );
    await trigger.click();
    await trigger.press("ArrowDown");
    const menu = page.getByRole("menu", { name: "Examples" });
    await menu.waitFor();
    const item = menu.getByRole("menuitem").nth(PACKS.indexOf(pack));
    assert.equal((await item.innerText()).split("\n")[0], pack.label);
    const { state, promise } = openWindow();
    const started = performance.now();
    try {
      await item.click();
      await page.waitForFunction(
        (wantedName) =>
          document.querySelector("footer .documentName")?.title === wantedName,
        `${pack.id}.ron`,
        { timeout: 120000 },
      );
      const bound = performance.now();
      await settle();
      const settled = performance.now();
      state.close();
      return {
        ms: settled - started,
        bind_ms: bound - started,
        settle_ms: settled - bound,
        requests: await promise,
      };
    } catch (error) {
      state.close();
      throw error;
    }
  }

  const summarize = (requests) => {
    // Part images are fetched as blobs, so their response MIME type names them;
    // the app itself requests no image at boot.
    const example = requests.filter((record) =>
      (record.mime ?? "").startsWith("image/"),
    );
    return {
      requests: requests.length,
      bytes: requests.reduce((sum, record) => sum + record.bytes, 0),
      failed: requests
        .filter((record) => record.failed)
        .map((record) => `${record.url} ${record.failed}`),
      exampleRequests: example.length,
      // A part served from the HTTP cache is reused, not downloaded again.
      // A large part that comes back over the network in a repeat open is a
      // real refetch; a small one may be revalidated without its bytes.
      refetched: example.filter((record) => !record.cached && record.bytes > 4096).length,
      exampleBytes: example.reduce((sum, record) => sum + record.bytes, 0),
    };
  };

  // A repeat open is timed after opening another pack, so the footer name has
  // to change and the measurement cannot finish before the work starts. The
  // anchor pack carries no art, so it only re-reads one cached document.
  const anchor = PACKS.find((candidate) => !candidate.art);
  await openFromMenu(anchor);
  const results = [];
  for (const pack of packs) {
    const first = await openFromMenu(pack);
    if (pack !== anchor) await openFromMenu(anchor);
    const repeat = await openFromMenu(pack);
    const result = {
      id: pack.id,
      label: pack.label,
      art: pack.art,
      first: { ms: Math.round(first.ms), bind_ms: Math.round(first.bind_ms), settle_ms: Math.round(first.settle_ms), ...summarize(first.requests) },
      repeat: { ms: Math.round(repeat.ms), bind_ms: Math.round(repeat.bind_ms), settle_ms: Math.round(repeat.settle_ms), ...summarize(repeat.requests) },
    };
    results.push(result);
    if (!jsonOnly)
      console.log(
        `${result.id.padEnd(16)}first ${String(result.first.ms).padStart(6)} ms ` +
          `(bind ${String(result.first.bind_ms).padStart(4)} / settle ${String(result.first.settle_ms).padStart(3)}) ` +
          `${String(result.first.requests).padStart(3)} req ` +
          `${String(result.first.bytes).padStart(9)} B   repeat ` +
          `${String(result.repeat.ms).padStart(4)} ms ` +
          `(bind ${String(result.repeat.bind_ms).padStart(4)} / settle ${String(result.repeat.settle_ms).padStart(3)}) ` +
          `${String(result.repeat.requests).padStart(2)} req`,
      );
  }

  const report = {
    measured_at: new Date().toISOString(),
    dist,
    throttling: { latency_ms: latency, download_kbps: downloadKbps, upload_kbps: uploadKbps },
    browser: browser.version(),
    results,
    totals: {
      first_ms: results.reduce((sum, result) => sum + result.first.ms, 0),
      first_requests: results.reduce((sum, result) => sum + result.first.requests, 0),
      first_bytes: results.reduce((sum, result) => sum + result.first.bytes, 0),
      repeat_ms: results.reduce((sum, result) => sum + result.repeat.ms, 0),
      repeat_requests: results.reduce((sum, result) => sum + result.repeat.requests, 0),
      repeat_bytes: results.reduce((sum, result) => sum + result.repeat.bytes, 0),
      first_bind_ms: results.reduce((sum, result) => sum + result.first.bind_ms, 0),
      first_settle_ms: results.reduce((sum, result) => sum + result.first.settle_ms, 0),
      repeat_bind_ms: results.reduce((sum, result) => sum + result.repeat.bind_ms, 0),
      repeat_settle_ms: results.reduce((sum, result) => sum + result.repeat.settle_ms, 0),
    },
  };
  const output = join(runDir, "example-load-performance.json");
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
  if (!jsonOnly) {
    console.log(
      `total            first ${String(report.totals.first_ms).padStart(6)} ms ` +
        `(bind ${String(report.totals.first_bind_ms).padStart(5)} / settle ${String(report.totals.first_settle_ms).padStart(4)}) ` +
        `${String(report.totals.first_requests).padStart(3)} req ` +
        `${String(report.totals.first_bytes).padStart(9)} B   repeat ` +
        `${String(report.totals.repeat_ms).padStart(4)} ms ` +
        `(bind ${String(report.totals.repeat_bind_ms).padStart(4)} / settle ${String(report.totals.repeat_settle_ms).padStart(3)}) ` +
        `${String(report.totals.repeat_requests).padStart(2)} req`,
    );
    console.log(`stored ${output}`);
  }

  const failures = results.flatMap((result) => [
    ...result.first.failed.map((line) => `${result.id}: ${line}`),
    ...result.repeat.failed.map((line) => `${result.id}: ${line}`),
  ]);
  const repeatRefetches = results
    .filter((result) => result.repeat.refetched > 0)
    .map((result) => `${result.id}: ${result.repeat.refetched}`);
  const silentPacks = results.filter((result) => result.art && !result.first.exampleRequests);
  assert.deepEqual(errors, [], `page errors: ${errors.join("; ")}`);
  assert.deepEqual(failures, [], `failed requests: ${failures.join("; ")}`);
  assert.deepEqual(repeatRefetches, [], `repeat opens refetched: ${repeatRefetches.join(", ")}`);
  assert.deepEqual(
    silentPacks.map((result) => result.id),
    [],
    "art packs must request their declared parts",
  );
  assert.equal(results.length, packs.length);
} finally {
  await browser?.close();
  await server.httpServer.close();
}
