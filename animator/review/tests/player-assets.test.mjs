import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../assets/", import.meta.url);
const shell = await readFile(new URL("shell.html", root), "utf8");
const css = await readFile(new URL("deck.css", root), "utf8");
const state = await readFile(new URL("player/state.js", root), "utf8");
const ui = await readFile(new URL("player/ui.js", root), "utf8");
const bootstrap = await readFile(new URL("player/bootstrap.js", root), "utf8");
const scriptSources = { state, ui, bootstrap };
const allSources = { shell, css, ...scriptSources };

function count(haystack, needle) {
  let total = 0;
  let index = 0;
  while (true) {
    const found = haystack.indexOf(needle, index);
    if (found === -1) return total;
    total += 1;
    index = found + needle.length;
  }
}

test("shell contains exactly one of each injected marker", () => {
  assert.equal(count(shell, "<!--REVIEW_STYLE-->"), 1);
  assert.equal(count(shell, "<!--REVIEW_DATA-->"), 1);
  assert.equal(count(shell, "<!--REVIEW_SCRIPT-->"), 1);
  assert.match(shell, /<meta charset="utf-8">/);
  assert.match(shell, /<meta name="viewport"/);
  assert.match(shell, /id="review-root"/);
  assert.ok(shell.indexOf("<!--REVIEW_STYLE-->") < shell.indexOf("</head>"));
  assert.ok(shell.indexOf("<!--REVIEW_DATA-->") < shell.indexOf("<!--REVIEW_SCRIPT-->"));
});

test("shell CSP is offline live-only and allows inline style/script plus wasm", () => {
  assert.match(shell, /Content-Security-Policy/);
  for (const directive of [
    "default-src 'none'",
    "script-src 'unsafe-inline' 'wasm-unsafe-eval'",
    "style-src 'unsafe-inline'",
    "img-src blob: data:",
    "connect-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'"
  ]) {
    assert.ok(shell.includes(directive), `missing CSP directive: ${directive}`);
  }
});

test("player assets contain no network APIs, external URLs, dynamic code, or module syntax", () => {
  const networkPatterns = [/\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /EventSource/, /importScripts/, /new\s+Worker/, /navigator\.sendBeacon/];
  const urlPattern = /https?:\/\/|\/\/[a-z0-9-]+\.[a-z]{2,}/i;
  const dynamicPatterns = [/\beval\s*\(/, /new\s+Function\s*\(/];
  for (const [name, source] of Object.entries(allSources)) {
    for (const pattern of networkPatterns) assert.ok(!pattern.test(source), `${name} must not use ${pattern}`);
    for (const pattern of dynamicPatterns) assert.ok(!pattern.test(source), `${name} must not use ${pattern}`);
    const withoutSvgNamespace = source.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, "");
    assert.ok(!urlPattern.test(withoutSvgNamespace), `${name} must not contain external URLs`);
  }
  for (const [name, source] of Object.entries(scriptSources)) {
    assert.ok(!/^\s*import\s/m.test(source), `${name} must be a plain classic script`);
    assert.ok(!/^\s*export\s/m.test(source), `${name} must not export modules`);
    assert.ok(!/<\/script/i.test(source), `${name} must not close the inline script tag`);
    assert.ok(!/\bdocument\.write\s*\(/.test(source), `${name} must not use document.write`);
  }
});

test("live-only player has no GIF, download, or sidecar UI surface", () => {
  for (const [name, source] of Object.entries(allSources)) {
    assert.ok(!/\bgif\b/i.test(source), `${name} must not mention GIF`);
    assert.ok(!/downloadGif|canDownloadGif|createGifView|renderGif|gif-mode/i.test(source), `${name} must not implement GIF download`);
  }
  assert.ok(!/\.download\b/.test(ui), "UI must not create download links");
});

test("player scripts each register on the ReviewPlayer namespace as IIFEs", () => {
  for (const [name, source] of Object.entries(scriptSources)) {
    assert.match(source, /\(function\s*\([^)]*\)\s*\{/, `${name} should be an IIFE`);
    assert.match(source, /ReviewPlayer/, `${name} should register on globalThis.ReviewPlayer`);
  }
  assert.match(bootstrap, /RP\.mountReviewPlayer/);
  assert.match(ui, /RP\.mountReviewPlayer\s*=/);
  assert.match(ui, /RP\.openMode/);
  assert.match(state, /RP\.createPlaybackState\s*=/);
});

test("CSS includes responsive, focus, reduced-motion, and forced-colors support", () => {
  assert.match(css, /@media \(max-width: 860px\)/);
  assert.match(css, /@media \(max-width: 430px\)/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /forced-colors/);
  assert.match(css, /\.visually-hidden/);
});
