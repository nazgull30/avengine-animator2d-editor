// Tests for the local animator launcher.
//
//   node --test animator/launcher/server.test.mjs
//
// The launcher serves a built editor distribution only: there is no bridge
// child, session endpoint or private socket to start, so every test here needs
// nothing beyond a temporary directory and a loopback port.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { injectLauncherMeta, PAGES_MARKER, startAnimator } from "./server.mjs";

const INDEX_HTML = `<!doctype html><html><head><title>anim</title></head><body><div id="root"></div></body></html>`;
const NESTED_HTML = `<!doctype html><html><head><title>nested</title></head><body>n</body></html>`;

async function makeWorkspace(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "avengine-launcher-"));
  const dist = path.join(root, "dist");
  await fsp.mkdir(path.join(dist, "assets"), { recursive: true });
  await fsp.mkdir(path.join(dist, "nested"), { recursive: true });
  await fsp.writeFile(path.join(dist, "index.html"), INDEX_HTML);
  await fsp.writeFile(path.join(dist, "nested", "index.html"), NESTED_HTML);
  await fsp.writeFile(
    path.join(dist, "assets", "app.js"),
    "console.log('app');\n",
  );
  await fsp.writeFile(path.join(dist, ".env"), "SECRET=should-not-serve\n");
  await fsp.writeFile(path.join(dist, "notes.bin"), "binary\n");
  await fsp.writeFile(path.join(root, "outside.txt"), "must not be served\n");
  t.after(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });
  return { root, dist, outside: path.join(root, "outside.txt") };
}

async function startLauncher(t, workspace, options = {}) {
  const instance = await startAnimator({
    distDir: workspace.dist,
    port: 0,
    ...options,
  });
  t.after(async () => {
    await instance.close();
  });
  return instance;
}

function httpRequest(url, { method = "GET", headers = {}, path: pathName } = {}) {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: "127.0.0.1",
        port: target.port,
        method,
        path: pathName ?? target.pathname,
        headers,
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    request.on("error", reject);
    request.end();
  });
}

test("serves built dist with the launcher marker injected in memory", async (t) => {
  const workspace = await makeWorkspace(t);
  const launcher = await startLauncher(t, workspace);
  const before = await fsp.readFile(path.join(workspace.dist, "index.html"), "utf8");

  const response = await httpRequest(launcher.url);
  assert.equal(response.status, 200);
  const html = response.body.toString("utf8");
  assert.match(html, /<meta name="avengine-animator-launcher" content="1">/);
  assert.ok(html.includes('<div id="root">'));
  assert.match(response.headers["content-type"], /^text\/html/);
  assert.equal(response.headers["cache-control"], "no-cache");
  assert.equal(response.headers["x-content-type-options"], "nosniff");
  for (const name of Object.keys(response.headers)) {
    assert.ok(!name.startsWith("access-control-"), `unexpected CORS header ${name}`);
  }

  const nested = await httpRequest(`${launcher.url}nested/`);
  assert.equal(nested.status, 200);
  assert.match(nested.body.toString("utf8"), /avengine-animator-launcher/);

  const asset = await httpRequest(`${launcher.url}assets/app.js`);
  assert.equal(asset.status, 200);
  assert.match(asset.headers["content-type"], /^text\/javascript/);
  assert.ok(!asset.body.toString("utf8").includes("avengine-animator-launcher"));

  const after = await fsp.readFile(path.join(workspace.dist, "index.html"), "utf8");
  assert.equal(
    crypto.createHash("sha256").update(after).digest("hex"),
    crypto.createHash("sha256").update(before).digest("hex"),
  );

  const head = await httpRequest(launcher.url, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
});

test("serves the lazy WebGPU package beside the bundle", async (t) => {
  const workspace = await makeWorkspace(t);
  const gpu = path.join(workspace.dist, "webgpu");
  await fsp.mkdir(gpu, { recursive: true });
  await fsp.writeFile(
    path.join(gpu, "manifest.json"),
    JSON.stringify({
      format: 1,
      entry: "avengine_animator_wasm_render.js",
      wasm: "avengine_animator_wasm_render_bg.wasm",
      files: [],
    }),
  );
  await fsp.writeFile(
    path.join(gpu, "avengine_animator_wasm_render.js"),
    "export default async () => {};\n",
  );
  await fsp.writeFile(
    path.join(gpu, "avengine_animator_wasm_render_bg.wasm"),
    Buffer.from([0x00, 0x61, 0x73, 0x6d]),
  );
  const launcher = await startLauncher(t, workspace);

  const manifest = await httpRequest(`${launcher.url}webgpu/manifest.json`);
  assert.equal(manifest.status, 200);
  assert.match(manifest.headers["content-type"], /^application\/json/);
  assert.equal(JSON.parse(manifest.body.toString("utf8")).format, 1);

  const module = await httpRequest(
    `${launcher.url}webgpu/avengine_animator_wasm_render.js`,
  );
  assert.equal(module.status, 200);
  assert.match(module.headers["content-type"], /^text\/javascript/);

  const wasm = await httpRequest(
    `${launcher.url}webgpu/avengine_animator_wasm_render_bg.wasm`,
  );
  assert.equal(wasm.status, 200);
  assert.equal(wasm.headers["content-type"], "application/wasm");
});

test("refuses traversal, unlisted files, dotfiles and bad hosts", async (t) => {
  const workspace = await makeWorkspace(t);
  const launcher = await startLauncher(t, workspace);

  for (const hostile of [
    "/%2e%2e/outside.txt",
    "/../outside.txt",
    "/..%2foutside.txt",
    "/.env",
    "/notes.bin",
  ]) {
    const response = await httpRequest(launcher.url, { path: hostile });
    assert.ok(
      response.status === 400 || response.status === 404,
      `${hostile} -> ${response.status}`,
    );
    assert.ok(!response.body.toString("utf8").includes("must not be served"));
    assert.ok(!response.body.toString("utf8").includes("should-not-serve"));
  }

  const wrongHost = await httpRequest(launcher.url, {
    headers: { Host: "localhost:1" },
  });
  assert.equal(wrongHost.status, 421);

  const wrongOrigin = await httpRequest(launcher.url, {
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(wrongOrigin.status, 403);

  const write = await httpRequest(launcher.url, { method: "POST" });
  assert.equal(write.status, 405);

  // The retired session endpoint is an ordinary static miss now.
  const session = await httpRequest(launcher.url, {
    path: "/__animator/session",
    method: "POST",
  });
  assert.equal(session.status, 405);
});

test("meta injection is idempotent and works without a head", () => {
  const once = injectLauncherMeta(INDEX_HTML);
  assert.equal(injectLauncherMeta(once), once);
  const bare = injectLauncherMeta("<div>bare</div>");
  assert.match(bare, /^<meta name="avengine-animator-launcher" content="1"><div>bare/);
});

test("a GitHub Pages bundle is refused instead of being served", async (t) => {
  const workspace = await makeWorkspace(t);
  await fsp.writeFile(path.join(workspace.dist, PAGES_MARKER), "");
  await assert.rejects(
    () => startAnimator({ distDir: workspace.dist, port: 0 }),
    (error) => {
      assert.equal(error.code, "pages_bundle");
      assert.match(error.message, /GitHub Pages bundle/);
      assert.match(error.message, /without `--mode pages`/);
      return true;
    },
  );
});

test("a missing dist directory is rejected before serving", async (t) => {
  const workspace = await makeWorkspace(t);
  await assert.rejects(
    () => startAnimator({ distDir: path.join(workspace.root, "absent"), port: 0 }),
    (error) => {
      assert.equal(error.code, "invalid_argument");
      assert.match(error.message, /distDir does not exist/);
      return true;
    },
  );
});
