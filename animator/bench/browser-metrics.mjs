//! Chromium metrics for the large project fixture.
//!
//! Complements `run.mjs`: this measures the same bounded fixture inside a real
//! Chromium. Two measurements run in separate contexts:
//!
//! - the production editor bundle (`animator/editor/dist`) plays the fixture and
//!   records presented frame intervals with `requestAnimationFrame`, the latency
//!   from a rotation edit to the next painted frames, the JS heap through CDP and
//!   the RSS of the whole Chromium process tree;
//! - a plain page loads the committed WebAssembly package directly, which is the
//!   same Rust store the bundle uses, and records exact linear memory before and
//!   after a load, edits and history states plus in-browser sampling and edit
//!   latency.
//!
//! WASM numbers are always labelled: `capacity` is the reserved linear memory
//! (`memory.buffer.byteLength`), `increment` is the growth a load or a history
//! state forced, and `snapshot_bytes` is the live document payload. Process RSS
//! and JS heap are reported separately and are never called WASM usage.
//!
//! Prerequisites (both exist in this repository's ignored `runs/` on the host
//! that produced the recorded results):
//!
//!   npm --prefix animator/editor ci
//!   npm --prefix animator/editor run build
//!   mkdir -p runs/pw && cd runs/pw && npm i playwright
//!
//! Usage:
//!   node animator/bench/browser-metrics.mjs [--json] [--frames 180] [--modes swiftshader,gpu]
//!     [--renderers auto|webgpu|webgl2] [--fixture <project file>]
//!
//! The app measurement reports the stage the editor actually presents, not an
//! assumed one. The studio has one renderer, the Rust stage, so `--renderers
//! webgpu` asks for its WebGPU package and `--renderers webgl2` shadows
//! `navigator.gpu` so its WebGL2 fallback presents instead; `auto` adds no query
//! parameter and measures the studio's own order. A page that presents no Rust
//! stage reports `backend: null` instead of being named after a renderer that no
//! longer exists, so a page without the stage cannot pass as a measured backend.
//! The record names the backend that presented, its adapter or surface format when the
//! status line prints one and the stage's own paint receipts. GPU execution time stays
//! explicitly unavailable: the probe creates and mutates no canvas context, and
//! the Rust stage exposes no timestamp query to read.

import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { cpus, loadavg, totalmem } from "node:os";
import { basename, dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { buildLargeProject } from "./project.mjs";
import {
  formatStageLine,
  gpuTimingReport,
  paintDelta,
  stageReport,
  stageRequest,
  stageUrl,
} from "./stage.mjs";

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");
const editorRoot = join(repoRoot, "animator/editor");
const distRoot = join(editorRoot, "dist");
const runDir = join(repoRoot, "runs");
const fixturePath = join(runDir, "bench-fixture.json");

const now = () => performance.now();
const round = (value, digits = 2) => Number(value.toFixed(digits));

function percentile(sorted, fraction) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index];
}

function summarize(samples) {
  const sorted = [...samples].sort((left, right) => left - right);
  return {
    count: samples.length,
    median_ms: round(percentile(sorted, 0.5)),
    p95_ms: round(percentile(sorted, 0.95)),
    max_ms: round(sorted[sorted.length - 1]),
  };
}

async function existing(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/// Resolve Playwright from the ignored local install, then from the editor.
async function resolvePlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    join(runDir, "pw/package.json"),
    join(editorRoot, "package.json"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const require = createRequire(candidate.endsWith("package.json") ? candidate : join(candidate, "package.json"));
      return require("playwright");
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error("Playwright is missing; install it under runs/pw as documented in the bench README.");
}

async function loadVite() {
  const require = createRequire(join(editorRoot, "package.json"));
  return import(pathToFileURL(require.resolve("vite")).href);
}

/// Minimal static server for the repository: the WASM harness needs the
/// committed package and the fixture over HTTP, and nothing else.
function serveRepository() {
  const types = {
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".wasm": "application/wasm",
    ".json": "application/json",
    ".html": "text/html",
  };
  const server = createServer(async (request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
    if (pathname === "/blank.html") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<!doctype html><meta charset=\"utf-8\"><title>bench</title>");
      return;
    }
    const target = normalize(join(repoRoot, pathname));
    if (!target.startsWith(repoRoot + "/")) {
      response.writeHead(403);
      response.end("forbidden");
      return;
    }
    try {
      const body = await readFile(target);
      response.writeHead(200, { "content-type": types[extname(target)] ?? "application/octet-stream" });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end("missing");
    }
  });
  return new Promise((resolveListen) => {
    server.listen(0, "127.0.0.1", () => resolveListen({ server, port: server.address().port }));
  });
}

/// RSS of this launch's whole Chromium process tree, in bytes.
///
/// Only the browser process carries the marker switch; renderers, GPU and
/// utility processes are found by walking parent links, so the number is the
/// real memory cost of the page rather than one process's share.
async function processTreeMemory(marker) {
  const { stdout } = await execFileAsync("ps", ["-axo", "pid=,ppid=,rss=,command="], { maxBuffer: 16 * 1024 * 1024 });
  const processes = new Map();
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    processes.set(Number(match[1]), { parent: Number(match[2]), rss: Number(match[3]) * 1024, command: match[4] });
  }
  const children = new Map();
  for (const [pid, entry] of processes) {
    if (!children.has(entry.parent)) children.set(entry.parent, []);
    children.get(entry.parent).push(pid);
  }
  const roots = [...processes].filter(([, entry]) => entry.command.includes(marker)).map(([pid]) => pid);
  const seen = new Set();
  const pending = [...roots];
  while (pending.length > 0) {
    const pid = pending.pop();
    if (seen.has(pid)) continue;
    seen.add(pid);
    pending.push(...(children.get(pid) ?? []));
  }
  let rss = 0;
  for (const pid of seen) rss += processes.get(pid)?.rss ?? 0;
  return { rss_bytes: rss, process_count: seen.size };
}

async function jsHeap(cdp) {
  const { metrics } = await cdp.send("Performance.getMetrics");
  const byName = Object.fromEntries(metrics.map((metric) => [metric.name, metric.value]));
  return {
    used_bytes: Math.round(byName.JSHeapUsedSize ?? 0),
    total_bytes: Math.round(byName.JSHeapTotalSize ?? 0),
    nodes: Math.round(byName.Nodes ?? 0),
    task_duration_s: round(byName.TaskDuration ?? 0, 3),
  };
}

/// The live stage, read from the DOM only.
///
/// The probe never calls `getContext` and never mutates a canvas: asking a
/// presented WebGPU canvas for a WebGL2 context would create a second context,
/// or report a false negative on a browser that has both. The container's
/// `data-renderer-backend`, the paint receipts, the canvas backing store and the
/// status line are enough to name the real backend.
async function stageInfo(page, requested = "auto") {
  const facts = await page.evaluate(() => {
    const host = document.querySelector('[data-renderer="webgpu"]');
    const canvas =
      host?.querySelector("canvas") ??
      [...document.querySelectorAll("canvas")].find((candidate) => candidate.getBoundingClientRect().width > 0) ??
      null;
    const status = document.querySelector("[data-renderer-status]");
    return {
      host: host
        ? {
            backend: host.dataset.rendererBackend ?? null,
            generation: host.dataset.rendererGeneration ?? null,
            paints: host.dataset.paints ?? null,
            draws: host.dataset.drawCode ?? null,
            meshes: host.dataset.meshes ?? null,
            // Placeholder batches: artwork the document names but this page never
            // received, drawn on the host's white texel rather than failing.
            missing_textures: host.dataset.missingTextures ?? null,
            frame_time_s: host.dataset.frameTime ?? null,
          }
        : null,
      canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
      status: status
        ? {
            backend: status.dataset.rendererBackend ?? null,
            // The status element also holds the retry button and a decorative
            // dot; the label is the one span with text.
            text:
              [...status.querySelectorAll("span")]
                .map((span) => span.textContent.trim())
                .filter(Boolean)
                .at(-1) ?? null,
          }
        : null,
      webgpu: typeof navigator.gpu === "object",
    };
  });
  return stageReport({ requested, ...facts });
}

/// Open the editor on one requested stage and wait for a canvas to present.
async function openStage(page, previewUrl, renderer = "auto") {
  const request = stageRequest(renderer);
  if (request.shadow_webgpu) {
    // A browser without `navigator.gpu`, which is the fallback's own audience.
    await page.addInitScript(() => {
      Object.defineProperty(window.navigator, "gpu", { value: undefined, configurable: true });
    });
  }
  await page.goto(stageUrl(previewUrl, renderer));
  // The Rust stage is the only stage, so the wait requires its container's
  // canvas with a published backend; a stage that never presents fails the probe
  // instead of being measured as a blank page.
  await page.waitForFunction(() => {
    const host = document.querySelector('[data-renderer="webgpu"]');
    return Boolean(host?.querySelector("canvas")) && host.dataset.rendererBackend !== undefined;
  });
  return request;
}

const launchModes = {
  swiftshader: {
    label: "headless (SwiftShader)",
    args: ["--enable-unsafe-swiftshader"],
  },
  gpu: {
    label: "headless (GPU attempt)",
    args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"],
  },
};

/// Production bundle: playback intervals, UI edit latency and memory.
async function measureApp({ chromium, previewUrl, mode, renderer = "auto", frames, marker, projectPath = fixturePath }) {
  const args = [...launchModes[mode].args, `--benchmark-run=${marker}`, "--enable-precise-memory-info", "--disable-dev-shm-usage"];
  const request = stageRequest(renderer);
  if (request.query === "webgpu" && !request.shadow_webgpu) args.push("--enable-unsafe-webgpu");
  const browser = await chromium.launch({ args });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.setDefaultTimeout(120000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");

    const beforePage = await processTreeMemory(marker);
    await openStage(page, previewUrl, renderer);
    const afterPage = await processTreeMemory(marker);
    const baseHeap = await jsHeap(cdp);

    const picker = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Open", exact: true }).click();
    const loadStarted = now();
    await (await picker).setFiles(projectPath);
    // The title is the opened file name, so the load is complete even when the
    // document's own name matches the project already in memory.
    await page.waitForFunction(
      (name) => document.querySelector(".documentName")?.getAttribute("title") === name,
      basename(projectPath),
      { timeout: 180000 },
    );
    const loadMs = now() - loadStarted;
    const documentName = await page.locator(".documentName").innerText();
    const afterLoad = await processTreeMemory(marker);
    const loadHeap = await jsHeap(cdp);
    const stageAtLoad = await stageInfo(page, renderer);

    // Playback: play the active clip and record presented frame intervals over
    // three runs, so one slow frame of this shared host cannot set the result.
    await page.getByRole("button", { name: "Animate", exact: true }).click();
    const playbackRuns = [];
    for (let run = 0; run < 3; run += 1) {
      await page.getByRole("button", { name: "Play", exact: true }).click();
      playbackRuns.push(
        await page.evaluate(async (count) => {
          const stamps = [];
          const ruler = document.querySelector(".ruler");
          const host = document.querySelector('[data-renderer="webgpu"]');
          const paintsBefore = host?.dataset.paints ?? null;
          const startFrame = ruler?.getAttribute("aria-valuenow");
          await new Promise((resolveFrames) => {
            const tick = (stamp) => {
              stamps.push(stamp);
              if (stamps.length >= count) resolveFrames();
              else requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          });
          return {
            stamps,
            startFrame,
            endFrame: ruler?.getAttribute("aria-valuenow"),
            paintsBefore,
            paintsAfter: host?.dataset.paints ?? null,
          };
        }, frames),
      );
      await page.getByRole("button", { name: "Pause", exact: true }).click();
      await page.getByRole("button", { name: "First frame", exact: true }).click();
    }
    const intervals = [];
    for (const playback of playbackRuns) {
      for (let index = 1; index < playback.stamps.length; index += 1) {
        intervals.push(playback.stamps[index] - playback.stamps[index - 1]);
      }
    }
    const longFrames = intervals.filter((interval) => interval > 25).length;
    const afterPlayback = await processTreeMemory(marker);
    const playbackHeap = await jsHeap(cdp);
    // Read the stage once playback has settled: a fallback is a state change,
    // not an event, so only the later read names the backend still presenting.
    const stage = await stageInfo(page, renderer);

    // UI edit latency: the same rotation edit a user makes, timed twice. The
    // synchronous number is the store apply plus the React commit; the painted
    // number is dominated by the display cadence of the next two frames.
    // The fixture's generated bone is the preferred edit target, so a recorded
    // number stays comparable; another project falls back to the first tree node
    // that edits a rotation at all.
    const generatedBone = page.locator(".tree").getByText("Gen Bone 0", { exact: true });
    const rotate = page.getByRole("spinbutton", { name: "Rotation" });
    if ((await generatedBone.count()) > 0) {
      await generatedBone.click();
    } else {
      const rows = page.locator(".tree .row");
      const candidates = Math.min(await rows.count(), 8);
      let picked = false;
      for (let index = 0; index < candidates && !picked; index += 1) {
        await rows.nth(index).click();
        picked = (await rotate.count()) > 0;
      }
      if (!picked) throw new Error("no tree node exposes a rotation field");
    }
    const startValue = Number(await rotate.inputValue());
    const syncEdits = [];
    const paintedEdits = [];
    for (let index = 0; index < 5; index += 1) {
      const latency = await page.evaluate(async (delta) => {
        const input = [...document.querySelectorAll("input")].find(
          (candidate) => candidate.getAttribute("aria-label") === "Rotation",
        );
        const footer = document.querySelector("footer");
        if (!input || !footer) throw new Error("rotation field or footer missing");
        const revisionOf = () => Number(/r(\d+)/.exec(footer.textContent ?? "")?.[1] ?? -1);
        const before = revisionOf();
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
        input.focus();
        const started = performance.now();
        setter.call(input, String(Number(input.value) + delta));
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        // The footer renders the store revision, so its text change is the exact
        // commit marker: the store applied the edit and React rendered it.
        await new Promise((resolveCommit, rejectCommit) => {
          const timer = setTimeout(() => rejectCommit(new Error("edit did not commit")), 2000);
          const observer = new MutationObserver(() => {
            if (revisionOf() === before) return;
            clearTimeout(timer);
            observer.disconnect();
            resolveCommit();
          });
          observer.observe(footer, { subtree: true, childList: true, characterData: true });
          if (revisionOf() !== before) {
            clearTimeout(timer);
            observer.disconnect();
            resolveCommit();
          }
        });
        const sync = performance.now() - started;
        await new Promise((resolvePaint) => requestAnimationFrame(() => requestAnimationFrame(resolvePaint)));
        return { sync, painted: performance.now() - started, revision: revisionOf() };
      }, 1 + index);
      syncEdits.push(latency.sync);
      paintedEdits.push(latency.painted);
    }
    const dirty = (await page.locator("footer").innerText()).includes("Unsaved changes");
    const endValue = Number(await rotate.inputValue());
    const revisionNow = Number(/r(\d+)/.exec(await page.locator("footer").innerText())?.[1] ?? -1);
    const afterEdits = await processTreeMemory(marker);
    const editHeap = await jsHeap(cdp);

    await browser.close();
    return {
      mode,
      label: launchModes[mode].label,
      requested_renderer: renderer,
      stage,
      stage_at_load: stageAtLoad,
      document_name: documentName,
      load_ms: round(loadMs),
      playback: {
        frames: intervals.length + 1,
        runs: playbackRuns.length,
        stage_paints: paintDelta(playbackRuns.at(-1)?.paintsBefore, playbackRuns.at(-1)?.paintsAfter),
        intervals: summarize(intervals),
        frames_per_second_at_median: round(1000 / Math.max(percentile([...intervals].sort((a, b) => a - b), 0.5), 0.001), 1),
        long_frames: longFrames,
        long_frame_ratio: round(longFrames / Math.max(intervals.length, 1), 4),
        advanced: playbackRuns.every((run) => run.startFrame !== run.endFrame),
      },
      ui_edit: {
        sync: summarize(syncEdits),
        painted: summarize(paintedEdits),
        committed: dirty && endValue !== startValue,
        start_value: startValue,
        end_value: endValue,
        revision: revisionNow,
      },
      memory: {
        js_heap_before_load: baseHeap,
        js_heap_after_load: loadHeap,
        js_heap_after_playback: playbackHeap,
        js_heap_after_edits: editHeap,
        process_before_page: beforePage,
        process_after_page: afterPage,
        process_after_load: afterLoad,
        process_after_playback: afterPlayback,
        process_after_edits: afterEdits,
      },
      page_errors: errors.slice(0, 5),
    };
  } finally {
    await browser.close().catch(() => {});
  }
}

/// Plain page: exact WebAssembly capacity, growth and in-browser store latency.
async function measureWasm({ chromium, staticUrl, contentUrl, mode, marker }) {
  const args = [...launchModes[mode].args, `--benchmark-run=${marker}-wasm`, "--disable-dev-shm-usage"];
  const browser = await chromium.launch({ args });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(120000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${staticUrl}/blank.html`);
    const store = await page.evaluate(async ({ moduleUrl, fixtureUrl }) => {
      const module = await import(moduleUrl);
      return module.measureStore(fixtureUrl, 120);
    }, { moduleUrl: `${staticUrl}/animator/bench/wasm-browser.mjs`, fixtureUrl: contentUrl });
    const history = [];
    for (const depth of [8, 64]) {
      const historyPage = await browser.newPage();
      historyPage.on("pageerror", (error) => errors.push(error.message));
      await historyPage.goto(`${staticUrl}/blank.html`);
      history.push(
        await historyPage.evaluate(async ({ moduleUrl, fixtureUrl, wanted }) => {
          const module = await import(moduleUrl);
          return module.measureHistory(fixtureUrl, wanted);
        }, { moduleUrl: `${staticUrl}/animator/bench/wasm-browser.mjs`, fixtureUrl: contentUrl, wanted: depth }),
      );
      await historyPage.close();
    }
    return { mode, store, history, page_errors: errors.slice(0, 5) };
  } finally {
    await browser.close().catch(() => {});
  }
}
/// Representative mesh loads for the CPU-versus-GPU comparison.
///
/// Each entry keeps the fixture's skeleton, clips and key counts and varies only
/// mesh count and grid density, so a difference between two rows is a difference
/// in vertices and draw calls rather than in rig complexity.
const MESH_LOADS = [
  { name: "lean", params: { meshes: 2, meshColumns: 8, meshRows: 6 } },
  { name: "default", params: {} },
  { name: "wide", params: { meshes: 48, meshColumns: 12, meshRows: 8 } },
  { name: "dense", params: { meshes: 12, meshColumns: 32, meshRows: 24 } },
  { name: "max", params: { meshes: 48, meshColumns: 32, meshRows: 24 } },
];

/// One playback window measured inside the page.
///
/// The presented stamps are `requestAnimationFrame` arrivals, which is the
/// cadence the browser offered. The window also brackets the Rust stage's own
/// paint counter, so a presented interval can be read beside the number of
/// frames the stage actually painted. GPU execution time is not measured here:
/// the Rust stage exposes no timestamp query, and the probe creates no context
/// and touches no existing one, so a missing GPU number stays missing.
async function playbackWindow(page, frames) {
  return page.evaluate(async (count) => {
    const host = document.querySelector('[data-renderer="webgpu"]');
    const paintsBefore = host?.dataset.paints ?? null;
    const stamps = [];
    performance.mark("bench-window-start");
    for (let index = 0; index < count; index += 1) {
      await new Promise((resolveFrame) => requestAnimationFrame(resolveFrame));
      stamps.push(performance.now());
      performance.mark(`bench-frame-${index}`);
    }
    performance.mark("bench-window-end");
    return {
      stamps,
      paints_before: paintsBefore,
      paints_after: host?.dataset.paints ?? null,
    };
  }, frames);
}

/// Split one traced window into renderer-main, GPU-process and present time.
///
/// The thread that spends the most time in top-level tasks is the renderer main
/// thread, and the same rule finds the GPU process main thread among the `gpu`
/// category events. Task-level totals are used so nested events are not counted
/// twice, and every number is reported per frame so it can be compared with the
/// presented interval directly. These are CPU-side command submission costs, not
/// hardware execution time.
function attributeTrace(chunks, frames) {
  const marks = new Map();
  for (const event of chunks) {
    if (typeof event.name === "string" && event.name.startsWith("bench-") && !marks.has(event.name)) marks.set(event.name, event.ts);
  }
  const start = marks.get("bench-window-start");
  const end = marks.get("bench-window-end");
  if (start === undefined || end === undefined) return null;
  const inside = chunks.filter((event) => event.ph === "X" && event.dur > 0 && event.ts >= start && event.ts + event.dur <= end);
  const perThread = new Map();
  for (const event of inside) {
    const key = `${event.tid}|${event.name}|${event.cat}`;
    const entry = perThread.get(key) ?? { tid: event.tid, name: event.name, cat: event.cat, total: 0 };
    entry.total += event.dur;
    perThread.set(key, entry);
  }
  const entries = [...perThread.values()];
  const mainThread = entries
    .filter((entry) => entry.name === "ThreadControllerImpl::RunTask")
    .sort((left, right) => right.total - left.total)[0];
  const gpuTids = new Set(entries.filter((entry) => entry.cat.split(",").includes("gpu")).map((entry) => entry.tid));
  const gpuThread = entries
    .filter((entry) => entry.name === "ThreadControllerImpl::RunTask" && gpuTids.has(entry.tid) && entry.tid !== mainThread?.tid)
    .sort((left, right) => right.total - left.total)[0];
  const onThread = (tid, names) =>
    entries.filter((entry) => entry.tid === tid && names.includes(entry.name)).reduce((total, entry) => total + entry.total, 0) / 1000 / frames;
  const gpuOnThread = (names) => onThread(gpuThread?.tid, names);
  return {
    window_ms: round((end - start) / 1000),
    frames,
    renderer_main_thread_tasks_ms_per_frame: round(onThread(mainThread?.tid, ["ThreadControllerImpl::RunTask"])),
    renderer_script_ms_per_frame: round(onThread(mainThread?.tid, ["FunctionCall"])),
    renderer_paint_ms_per_frame: round(onThread(mainThread?.tid, ["Paint", "Layerize"])),
    gpu_process_tasks_ms_per_frame: round(gpuOnThread(["ThreadControllerImpl::RunTask"])),
    gpu_command_buffer_flush_ms_per_frame: round(gpuOnThread(["CommandBuffer::Flush"])),
    events: inside.length,
  };
}

/// Production bundle at one mesh load: pacing, then traced attribution.
async function measureMeshLoad({ chromium, previewUrl, mode, renderer = "auto", frames, marker, fixturePath, label }) {
  const args = [...launchModes[mode].args, `--benchmark-run=${marker}`, "--disable-dev-shm-usage"];
  const request = stageRequest(renderer);
  if (request.query === "webgpu" && !request.shadow_webgpu) args.push("--enable-unsafe-webgpu");
  const browser = await chromium.launch({ args });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.setDefaultTimeout(120000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const cdp = await page.context().newCDPSession(page);
    await openStage(page, previewUrl, renderer);
    const picker = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Open", exact: true }).click();
    const loadStarted = now();
    await (await picker).setFiles(fixturePath);
    await page.waitForFunction(
      (name) => document.querySelector(".documentName")?.getAttribute("title") === name,
      basename(fixturePath),
      { timeout: 180000 },
    );
    const loadMs = now() - loadStarted;
    const stageAtLoad = await stageInfo(page, renderer);
    await page.getByRole("button", { name: "Animate", exact: true }).click();

    // Phase A: presented cadence, no tracing, so the pacing number is the one a
    // user sees rather than a trace-perturbed estimate.
    await page.getByRole("button", { name: "Play", exact: true }).click();
    const paced = await playbackWindow(page, frames);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await page.getByRole("button", { name: "First frame", exact: true }).click();
    const intervals = [];
    for (let index = 1; index < paced.stamps.length; index += 1) intervals.push(paced.stamps[index] - paced.stamps[index - 1]);

    // Phase B: the same playback under a trace, with timer queries attempted.
    const chunks = [];
    cdp.on("Tracing.dataCollected", (event) => chunks.push(...event.value));
    const traced = new Promise((resolveTrace) => cdp.once("Tracing.tracingComplete", resolveTrace));
    await cdp.send("Tracing.start", {
      categories: "devtools.timeline,gpu,viz,toplevel,blink.user_timing",
      transferMode: "ReportEvents",
    });
    await page.getByRole("button", { name: "Play", exact: true }).click();
    const window = await playbackWindow(page, frames);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await cdp.send("Tracing.end");
    await traced;
    const trace = attributeTrace(chunks, frames);
    const stage = await stageInfo(page, renderer);

    return {
      mode,
      label,
      requested_renderer: renderer,
      stage,
      stage_at_load: stageAtLoad,
      load_ms: round(loadMs),
      pacing: {
        frames: intervals.length + 1,
        intervals: summarize(intervals),
        long_frames: intervals.filter((interval) => interval > 25).length,
        advanced: paced.stamps[paced.stamps.length - 1] > paced.stamps[0],
        stage_paints: paintDelta(window.paints_before, window.paints_after),
      },
      gpu_timer_query: gpuTimingReport(),
      trace,
      page_errors: errors.slice(0, 5),
    };
  } finally {
    await browser.close().catch(() => {});
  }
}

/// Rust sampling cost for one mesh load, measured on the in-process path.
async function cpuSampleCost(params) {
  const { stdout } = await execFileAsync(
    process.execPath,
    ["animator/bench/run.mjs", "--scenario", "sample", "--params", JSON.stringify(params), "--json"],
    { cwd: repoRoot, maxBuffer: 16 * 1024 * 1024 },
  );
  const line = stdout.trim().split("\n").filter(Boolean).pop();
  const parsed = JSON.parse(line);
  return { workload: parsed.workload, core: parsed.core_frame, mcp: parsed.frame, fps: parsed.core_frames_per_second_at_median };
}

/// One row per mesh load, CPU beside GPU beside pacing.
function formatMeshTable(report) {
  const lines = [];
  lines.push(`node ${report.environment.node} ${report.environment.platform}/${report.environment.arch}, load ${report.environment.load_average_1m}`);
  lines.push("| Load | Meshes | Vertices | CPU sample median | CPU sample p95 | Paced interval median | p95 | Long frames | Renderer main thread | GPU process | GPU timing |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const entry of report.loads) {
    for (const app of entry.apps) {
      const trace = app.trace ?? {};
      lines.push(
        `| ${entry.name} (${app.mode}/${app.stage.backend}) | ${entry.summary.workload.meshes} | ${entry.summary.meshVertices} | ${entry.cpu.core.median_ms} ms | ${entry.cpu.core.p95_ms} ms | ${app.pacing.intervals.median_ms} ms | ${app.pacing.intervals.p95_ms} ms | ${app.pacing.long_frames} | ${trace.renderer_main_thread_tasks_ms_per_frame ?? "n/a"} ms/frame | ${trace.gpu_process_tasks_ms_per_frame ?? "n/a"} ms/frame | ${app.gpu_timer_query.available ? `${app.gpu_timer_query.median_ms} ms` : "unavailable"} (${app.pacing.stage_paints ?? "n/a"} stage paints) |`,
      );
    }
  }
  return lines.join("\n");
}


function environmentReport() {
  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpu: cpus()[0]?.model ?? "unknown",
    cpu_count: cpus().length,
    total_memory_bytes: totalmem(),
    load_average_1m: round(loadavg()[0], 2),
  };
}

function formatTable(report) {
  const lines = [];
  lines.push(`node ${report.environment.node} ${report.environment.platform}/${report.environment.arch}, load ${report.environment.load_average_1m}`);
  lines.push(`fixture ${report.fixture.name}: ${report.fixture.clips} clips, ${report.fixture.nodes} nodes, ${(report.fixture.bytes / 1048576).toFixed(2)} MiB JSON`);
  for (const app of report.apps) {
    lines.push("");
    lines.push(`## ${app.label}`);
    lines.push(formatStageLine(app.stage));
    lines.push(`open to first stage paint ${app.load_ms} ms`);
    lines.push("");
    lines.push("| Cost | Median | p95 | Max |");
    lines.push("| --- | --- | --- | --- |");
    lines.push(`| playback frame interval (${app.playback.frames - 1} intervals) | ${app.playback.intervals.median_ms} ms | ${app.playback.intervals.p95_ms} ms | ${app.playback.intervals.max_ms} ms |`);
    lines.push(`| UI edit, store and React commit | ${app.ui_edit.sync.median_ms} ms | ${app.ui_edit.sync.p95_ms} ms | ${app.ui_edit.sync.max_ms} ms |`);
    lines.push(`| UI edit to painted frames | ${app.ui_edit.painted.median_ms} ms | ${app.ui_edit.painted.p95_ms} ms | ${app.ui_edit.painted.max_ms} ms |`);
    lines.push(`playback runs ${app.playback.runs}, frames over 25 ms ${app.playback.long_frames} of ${app.playback.frames - 1} (${(app.playback.long_frame_ratio * 100).toFixed(1)}%), frame advanced ${app.playback.advanced}`);
    lines.push("");
    const mib = (value) => `${(value / 1048576).toFixed(2)} MiB`;
    const rss = (entry) => `${mib(entry.rss_bytes)} (${entry.process_count} procs)`;
    lines.push(`process RSS before page ${rss(app.memory.process_before_page)}, after load ${rss(app.memory.process_after_load)}, after playback ${rss(app.memory.process_after_playback)}, after edits ${rss(app.memory.process_after_edits)}`);
    lines.push(`JS heap after load used ${mib(app.memory.js_heap_after_load.used_bytes)}, reserved ${mib(app.memory.js_heap_after_load.total_bytes)}; after edits used ${mib(app.memory.js_heap_after_edits.used_bytes)}, reserved ${mib(app.memory.js_heap_after_edits.total_bytes)}`);
  }
  if (report.wasm) {
    const { store, history } = report.wasm;
    const mib = (value) => `${(value / 1048576).toFixed(2)} MiB`;
    lines.push("");
    lines.push("## WebAssembly store in Chromium");
    lines.push("| Cost | Median | p95 | Max |");
    lines.push("| --- | --- | --- | --- |");
    lines.push(`| in-store frame sample | ${store.frame.median_ms} ms | ${store.frame.p95_ms} ms | ${store.frame.max_ms} ms |`);
    lines.push(`| store edit | ${store.edit.median_ms} ms | ${store.edit.p95_ms} ms | ${store.edit.max_ms} ms |`);
    lines.push(`| snapshot serialize | ${store.snapshot_ms} ms | | |`);
    lines.push("");
    lines.push(`capacity reserved before load ${mib(store.capacity_before_bytes)}, after load ${mib(store.capacity_after_load_bytes)} (increment ${mib(store.load_increment_bytes)}), after 32 edits ${mib(store.capacity_after_edits_bytes)} (increment ${mib(store.edits_increment_bytes)})`);
    lines.push(`live document ${mib(store.sizes.snapshot_bytes)}, RON ${mib(store.sizes.export_ron_bytes)}`);
    lines.push("");
    lines.push("| History depth | Capacity after edits | History increment | Per state | Released by undo |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const entry of history) {
      lines.push(`| ${entry.depth} | ${mib(entry.capacity_after_edits_bytes)} | ${mib(entry.history_increment_bytes)} | ${mib(entry.per_state_bytes)} | ${mib(entry.undo_release_bytes)} |`);
    }
  }
  return lines.join("\n");
}

async function main() {
  const argv = process.argv.slice(2);
  const valueOf = (flag) => {
    const index = argv.indexOf(flag);
    return index === -1 ? undefined : argv[index + 1];
  };
  const frames = Number(valueOf("--frames") ?? 180);
  const projectPath = resolve(valueOf("--fixture") ?? fixturePath);
  const modes = (valueOf("--modes") ?? "swiftshader,gpu").split(",").filter((mode) => mode in launchModes);
  const renderers = (valueOf("--renderers") ?? "auto").split(",").filter(Boolean);
  for (const renderer of renderers) stageRequest(renderer);
  await mkdir(runDir, { recursive: true });
  if (!(await existing(distRoot))) throw new Error("editor dist is missing; run npm --prefix animator/editor run build");
  if (!(await existing(fixturePath))) {
    const built = buildLargeProject();
    await writeFile(fixturePath, built.content);
  }
  const fixture = JSON.parse(await readFile(fixturePath, "utf8"));
  const fixtureSummary = {
    name: fixture.name,
    clips: fixture.clips.length,
    nodes: fixture.skeleton.nodes.length,
    bytes: (await readFile(fixturePath)).length,
  };

  const { chromium } = await resolvePlaywright();
  const playwrightVersion = JSON.parse(await readFile(join(runDir, "pw/package.json"), "utf8")).dependencies?.playwright ?? "unknown";
  const { preview } = await loadVite();
  const previewServer = await preview({
    root: editorRoot,
    preview: { host: "127.0.0.1", port: 0, open: false },
  });
  const { server: staticServer, port: staticPort } = await serveRepository();
  const staticUrl = `http://127.0.0.1:${staticPort}`;
  if (argv.includes("--mesh-loads")) {
    try {
      const report = {
        generated_at: new Date().toISOString(),
        environment: { ...environmentReport(), playwright: playwrightVersion, chromium: chromium.executablePath() },
        loads: [],
      };
      // The sweep defaults to hardware only; pass `--modes` to add the software
      // rasterizer as an upper bound for rasterization.
      const meshModes = valueOf("--modes") ? modes : ["gpu"];
      const selection = valueOf("--mesh-loads");
      const loads = selection && !selection.startsWith("--") ? MESH_LOADS.filter((load) => selection.split(",").includes(load.name)) : MESH_LOADS;
      for (const load of loads) {
        const built = buildLargeProject(load.params);
        const path = join(runDir, `bench-fixture-${load.name}.json`);
        await writeFile(path, built.content);
        const cpu = await cpuSampleCost(load.params);
        const apps = [];
        // The sweep follows the same renderer selection as the app run.
        const loadRenderers = valueOf("--renderers") ? renderers : ["auto"];
        for (const mode of meshModes) {
          for (const renderer of loadRenderers) {
            apps.push(
              await measureMeshLoad({
                chromium,
                previewUrl: previewServer.resolvedUrls.local[0],
                mode,
                renderer,
                frames,
                marker: `bench-${load.name}-${mode}-${renderer}-${Date.now()}`,
                fixturePath: path,
                label: `${load.name} ${launchModes[mode].label} ${stageRequest(renderer).label}`,
              }),
            );
          }
        }
        report.loads.push({ name: load.name, params: load.params, summary: built.summary, cpu, apps });
      }
      process.stdout.write(
        argv.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : `${formatMeshTable(report)}\n\n${JSON.stringify(report.loads)}\n`,
      );
    } finally {
      await staticServer.close();
      await previewServer.close();
    }
    return;
  }
  try {
    const report = {
      generated_at: new Date().toISOString(),
      environment: { ...environmentReport(), playwright: playwrightVersion, chromium: chromium.executablePath() },
      fixture: fixtureSummary,
      apps: [],
      wasm: null,
    };
    for (const mode of modes) {
      for (const renderer of renderers) {
        report.apps.push(
          await measureApp({
            chromium,
            previewUrl: previewServer.resolvedUrls.local[0],
            mode,
            renderer,
            projectPath,
            frames,
            marker: `bench-${mode}-${renderer}-${Date.now()}`,
          }),
        );
      }
    }
    report.wasm = await measureWasm({
      chromium,
      staticUrl,
      contentUrl: `${staticUrl}/runs/bench-fixture.json`,
      mode: modes[0] ?? "swiftshader",
      marker: `bench-wasm-${Date.now()}`,
    });
    if (argv.includes("--json")) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatTable(report)}\n\n${JSON.stringify({ apps: report.apps, wasm: report.wasm })}\n`);
    }
  } finally {
    await staticServer.close();
    await previewServer.close();
  }
}

await main();
