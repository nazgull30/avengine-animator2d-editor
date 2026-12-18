#!/usr/bin/env node
// Verify an extracted static web ZIP in an isolated Chromium over nested HTTP.
//
//   npm run build:pages
//   node scripts/pack-web.mjs "$PWD/runs/release/avengine-animator-web-v0.1.0.zip" --force
//   mkdir -p runs/release/smoke-web && unzip -q runs/release/avengine-animator-web-v0.1.0.zip -d runs/release/smoke-web
//   NODE_PATH="$PWD/runs/node_modules" node scripts/verify-web.mjs \
//     runs/release/smoke-web/avengine-animator-web runs/release/captures-web
//
// The check mounts the bundle below `/releases/v0.1.0/`, not at the HTTP root,
// so every relative URL the Pages build emits is exercised the way a nested
// static host serves it. A request outside that prefix, a failed resource, a
// transport that does not advance fails the run. Play is pressed only once the
// footer names the opened example, its popup is gone and its clip is selected,
// then the clock must advance twice inside bounded timeouts. No image is
// inspected by eye: playback is accepted from the transport's own text clock.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIME = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".wasm", "application/wasm"],
  [".png", "image/png"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".svg", "image/svg+xml"],
  [".woff2", "font/woff2"],
  [".ico", "image/x-icon"],
  [".txt", "text/plain; charset=utf-8"],
  [".md", "text/markdown; charset=utf-8"],
]);

function plain(text) {
  return { type: "text/plain; charset=utf-8", body: Buffer.from(text) };
}

/**
 * Serve one extracted bundle below a nested prefix. Only files inside that
 * directory are reachable; a nested path without the trailing slash redirects,
 * mirroring a static host.
 */
export function createNestedServer(rootDir, prefix) {
  const root = path.resolve(rootDir);
  const mount = prefix.endsWith("/") ? prefix : `${prefix}/`;
  return createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      const answer = plain("bad request\n");
      response.writeHead(400, { "content-type": answer.type });
      response.end(answer.body);
      return;
    }
    if (pathname === prefix) {
      response.writeHead(301, { location: mount });
      response.end();
      return;
    }
    if (!pathname.startsWith(mount)) {
      const answer = plain("not found\n");
      response.writeHead(404, { "content-type": answer.type });
      response.end(answer.body);
      return;
    }
    const relative = pathname.slice(mount.length) || "index.html";
    const absPath = path.resolve(root, relative);
    if (absPath !== root && !absPath.startsWith(`${root}${path.sep}`)) {
      const answer = plain("forbidden\n");
      response.writeHead(403, { "content-type": answer.type });
      response.end(answer.body);
      return;
    }
    const info = await stat(absPath).catch(() => null);
    if (info === null || !info.isFile()) {
      const answer = plain("not found\n");
      response.writeHead(404, { "content-type": answer.type });
      response.end(answer.body);
      return;
    }
    const body = await readFile(absPath);
    response.writeHead(200, {
      "content-type": MIME.get(path.extname(absPath).toLowerCase()) ?? "application/octet-stream",
      "content-length": body.length,
      "cache-control": "no-store",
    });
    response.end(body);
  });
}

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");

const TRANSPORT_CLOCK = 'output[title="Seconds : frames"]';
const READY_TIMEOUT_MS = 20000;
const ADVANCE_TIMEOUT_MS = 10000;

/** Parse the transport's `seconds:frames` text into a monotonic tick count. */
export function clockTicks(text) {
  const match = /^(\d+):(\d+)$/.exec(text.trim());
  assert.ok(match, `unexpected transport clock ${JSON.stringify(text)}`);
  return Number(match[1]) * 10000 + Number(match[2]);
}

/**
 * Wait until one example pack is bound, not merely requested. The footer name
 * changes only after the new document, its art and its licence are in place,
 * so Play cannot land on the previous pack while the switch is still running.
 */
async function waitForExample(page, id, clipId) {
  await page.waitForFunction(
    (wanted) => document.querySelector("footer .documentName")?.title === wanted,
    `${id}.ron`,
    { timeout: READY_TIMEOUT_MS },
  );
  await page.waitForFunction(
    () => !document.querySelector(".loadingPopover"),
    undefined,
    { timeout: READY_TIMEOUT_MS },
  );
  await page.waitForFunction(
    (wanted) => {
      const select = document.querySelector('select[aria-label="Clip"]');
      return select?.value === wanted && select.options.length > 0;
    },
    clipId,
    { timeout: READY_TIMEOUT_MS },
  );
}

async function clockAdvance(page, previous, timeout) {
  const handle = await page.waitForFunction(
    (previousTicks) => {
      const text = document.querySelector('output[title="Seconds : frames"]')?.textContent?.trim();
      const match = /^(\d+):(\d+)$/.exec(text ?? "");
      if (!match) return false;
      const ticks = Number(match[1]) * 10000 + Number(match[2]);
      return ticks > previousTicks ? { text, ticks } : false;
    },
    previous,
    { timeout, polling: 50 },
  );
  return handle.jsonValue();
}

/**
 * Start playback only after the pack is bound, then require two bounded
 * advances of the transport clock. A relabel or a repaint cannot pass this,
 * and a lost Play click is reported with the transport state instead of a
 * generic timeout.
 */
async function playAndConfirm(page) {
  const play = page.getByRole("button", { name: "Play", exact: true });
  const pause = page.getByRole("button", { name: "Pause", exact: true });
  const clock = page.locator(TRANSPORT_CLOCK);
  const beforeText = (await clock.innerText()).trim();
  const before = clockTicks(beforeText);
  try {
    await play.click();
    await pause.waitFor({ timeout: ADVANCE_TIMEOUT_MS });
    const first = await clockAdvance(page, before, ADVANCE_TIMEOUT_MS);
    const second = await clockAdvance(page, first.ticks, ADVANCE_TIMEOUT_MS);
    await pause.click();
    return { before: beforeText, during: second.text };
  } catch (error) {
    const state = await page.evaluate(() => ({
      documentName: document.querySelector("footer .documentName")?.title ?? null,
      clip: document.querySelector('select[aria-label="Clip"]')?.value ?? null,
      clock: document.querySelector('output[title="Seconds : frames"]')?.textContent ?? null,
      label: document.querySelector('button[aria-label="Play"],button[aria-label="Pause"]')?.getAttribute("aria-label") ?? null,
      popup: document.querySelector(".loadingPopover")?.textContent ?? null,
    }));
    throw new Error(`${error.message}; transport ${JSON.stringify(state)}`);
  }
}

async function main() {
  const [distArg, captureArg = path.join(repo, "runs", "captures-web"), ...rest] = process.argv.slice(2);
  assert(distArg, "Usage: node scripts/verify-web.mjs <extracted-bundle-dir> [capture-dir] [--prefix /releases/v0.1.0]");
  const prefixIndex = rest.indexOf("--prefix");
  const prefix = prefixIndex >= 0 ? rest[prefixIndex + 1] : "/releases/v0.1.0";
  assert(prefix?.startsWith("/") && !prefix.endsWith("/"), "--prefix must be an absolute path without a trailing slash");
  const dist = path.resolve(distArg);
  const captureDir = path.resolve(captureArg);
  await mkdir(captureDir, { recursive: true });

  const { chromium } = createRequire(import.meta.url)("playwright");
  const server = createNestedServer(dist, prefix);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const mount = `${origin}${prefix}/`;

  let browser;
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(20000);
    const errors = [];
    const failures = [];
    const outside = [];
    const loaded = new Map();
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("requestfailed", (request) => failures.push(`${request.url()}: ${request.failure()?.errorText}`));
    page.on("response", (response) => {
      const url = response.url();
      if (!url.startsWith(origin) || url.startsWith("data:") || url.startsWith("blob:")) return;
      if (!url.startsWith(mount)) {
        outside.push(url);
        return;
      }
      const relative = new URL(url).pathname.slice(prefix.length + 1) || "index.html";
      loaded.set(relative, response.status());
    });

    await page.goto(mount);
    await page.locator(".stage canvas").waitFor();
    assert.equal(errors.length, 0, `page errors: ${errors.join("; ")}`);
    assert.equal(failures.length, 0, `failed requests: ${failures.join("; ")}`);
    assert.deepEqual(outside, [], `requests escaped the nested prefix: ${outside.join(", ")}`);

    const scripts = [...loaded.keys()].filter((name) => name.endsWith(".js"));
    const styles = [...loaded.keys()].filter((name) => name.endsWith(".css"));
    assert.ok(scripts.length > 0, "no built JavaScript was requested");
    assert.ok(styles.length > 0, "no built stylesheet was requested");
    for (const resource of ["index.html", ...scripts, ...styles]) {
      assert.equal(loaded.get(resource), 200, `${resource} did not return 200`);
    }
    for (const [resource, status] of loaded) {
      assert.equal(status, 200, `${resource} did not return 200`);
    }

    const button = (name) => page.getByRole("button", { name, exact: true });
    const clip = page.getByRole("combobox", { name: "Clip", exact: true });

    // Orbit opens from the bundled example catalog and uses no artwork, so it
    // is the shortest path from the shared WebAssembly module to a moving rig.
    await button("Examples").press("ArrowDown");
    const menu = page.getByRole("menu", { name: "Examples" });
    await menu.waitFor();
    await menu.getByRole("menuitem", { name: /^Orbit/ }).click();
    await waitForExample(page, "orbit", "wave");
    const wasm = [...loaded.keys()].filter((name) => name.endsWith(".wasm"));
    assert.ok(wasm.length > 0, "the editor never requested its WebAssembly module");
    for (const resource of wasm) assert.equal(loaded.get(resource), 200, `${resource} did not return 200`);

    const orbit = await playAndConfirm(page);
    await page.screenshot({ path: path.join(captureDir, "orbit-playback.png") });

    // Tank is the largest licensed pack: it proves the bundled art and the
    // noncommercial notice survive the nested static build.
    await button("Examples").press("ArrowDown");
    await page.getByRole("menu", { name: "Examples" }).getByRole("menuitem", { name: /^Tank/ }).click();
    await waitForExample(page, "tank", "drive");
    const options = await clip.locator("option").evaluateAll((items) => items.map((item) => item.value));
    assert.ok(options.includes("shoot"), "the Tank clips did not load");
    const images = [...loaded.keys()].filter((name) => /\.(png|webp)$/.test(name));
    assert.ok(images.length > 0, "the licensed example art never loaded");
    for (const resource of images) assert.equal(loaded.get(resource), 200, `${resource} did not return 200`);
    const tank = await playAndConfirm(page);
    await page.screenshot({ path: path.join(captureDir, "tank-playback.png") });
    assert.equal(errors.length, 0, `page errors after examples: ${errors.join("; ")}`);

    console.log(
      [
        `PASS nested prefix ${prefix}/`,
        `PASS ${scripts.length} scripts and ${styles.length} stylesheets from ${mount}`,
        `PASS WebAssembly ${wasm.join(", ")}`,
        `PASS ${images.length} example images`,
        `PASS Orbit wave playback ${orbit.before} -> ${orbit.during}`,
        `PASS Tank drive clips and playback ${tank.before} -> ${tank.during}`,
        `captures ${captureDir}`,
      ].join("\n"),
    );
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((error) => {
    console.error(`[verify-web] ${error?.message ?? error}`);
    process.exitCode = 1;
  });
}
