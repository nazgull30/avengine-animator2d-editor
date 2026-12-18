// The editor shell declares its own icon. Without a `<link rel="icon">` the
// browser probes `/favicon.ico` on every page load, the launcher refuses that
// unknown file with 404, and Chromium logs the refusal as a console error. The
// CLI video harness fails on any page error, so the implicit probe failed an
// otherwise successful four-format export run.
//
//   node --test tests/editor-shell.mjs
//
// No browser and no build: the shell and its public assets are read from source,
// laid out the way `vite build` copies them, and requested through the real
// launcher. The icon has to stay root-absolute so a document served from a
// nested path resolves the same file instead of a path relative to itself.

import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { resolvePaths } from "../../launcher/build.mjs";
import { startAnimator } from "../../launcher/server.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EDITOR = path.join(HERE, "..");
const REPO_ROOT = path.resolve(HERE, "../../..");
const PATHS = resolvePaths({ root: REPO_ROOT });

/** The declared icon href of the first `<link rel="icon">` in a shell document. */
function iconHref(html) {
  const tags = [...html.matchAll(/<link\b[^>]*>/gi)].map(([tag]) => tag);
  const icons = tags.filter((tag) => /\brel\s*=\s*["']?icon\b/i.test(tag));
  assert.equal(icons.length, 1, "the shell declares exactly one icon");
  const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(icons[0])?.[1];
  assert.ok(href, `the icon link has an href: ${icons[0]}`);
  return href;
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, { headers: { Host: new URL(url).host } }, (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            type: res.headers["content-type"],
            body: Buffer.concat(chunks),
          }),
        );
      })
      .on("error", reject);
  });
}

test("the shell declares an icon the launcher serves from a nested path too", async (t) => {
  const html = await fsp.readFile(path.join(EDITOR, "index.html"), "utf8");
  const href = iconHref(html);
  assert.match(
    href,
    /^\/[^/]/,
    "the icon is root-absolute so a nested document reaches the same file",
  );

  // `vite build` copies `public/` to the output root, so the declared target is
  // the same relative path under `public/` and under the served bundle.
  const svg = await fsp.readFile(path.join(EDITOR, "public", href.slice(1)), "utf8");
  assert.match(svg, /^<svg[\s>]/, "the icon is a text SVG");
  assert.ok(
    !/<script\b|\bhref\s*=\s*["']https?:/i.test(svg),
    "the icon carries no script or external reference",
  );

  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "avengine-shell-"));
  t.after(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });
  const dist = path.join(root, "dist");
  await fsp.mkdir(path.join(dist, "nested"), { recursive: true });
  await fsp.writeFile(path.join(dist, "index.html"), html);
  await fsp.writeFile(path.join(dist, "nested", "index.html"), html);
  await fsp.writeFile(path.join(dist, href.slice(1)), svg);

  const launcher = await startAnimator({
    distDir: dist,
    mcpServer: PATHS.mcpServer,
    checkoutRoot: root,
    port: 0,
    ipc: false,
  });
  t.after(async () => {
    await launcher.close();
  });

  const icon = await httpGet(new URL(href, launcher.url).href);
  assert.equal(icon.status, 200, `GET ${href}`);
  assert.equal(icon.type, "image/svg+xml");
  assert.equal(icon.body.toString("utf8"), svg);

  const nested = await httpGet(new URL("nested/", launcher.url).href);
  assert.equal(nested.status, 200);
  assert.equal(iconHref(nested.body.toString("utf8")), href);
  const nestedIcon = await httpGet(new URL(iconHref(nested.body.toString("utf8")), `${launcher.url}nested/`).href);
  assert.equal(nestedIcon.status, 200, "the nested document resolves the same icon");
  assert.equal(nestedIcon.body.toString("utf8"), svg);

  // The launcher still refuses the bare probe it never has to receive; the
  // declared icon is what keeps that request from happening at all.
  const probe = await httpGet(new URL("/favicon.ico", launcher.url).href);
  assert.equal(probe.status, 404);
});
