// Real editor, intercepted static files and a private in-page bridge peer only.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { build } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = await mkdtemp(join(tmpdir(), "assets-live-"));
const origin = "http://127.0.0.1:39123";
const errors = [];
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  async function editor(mode) {
    const outDir = join(root, mode);
    await build({ mode, logLevel: "error", build: { outDir } });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(8000);
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      return route.fulfill({ path: join(outDir, url.pathname === "/" ? "index.html" : url.pathname) });
    });
    await page.addInitScript(() => {
      window.WebSocket = class {
        static OPEN = 1;
        readyState = 1;
        constructor() { window.peer = this; queueMicrotask(() => this.onopen()); }
        receive(frame) { this.onmessage({ data: JSON.stringify(frame) }); }
        send(text) {
          const frame = JSON.parse(text);
          if (frame.type === "bridge_auth") this.receive({ type: "bridge_auth_ok", protocol: frame.protocol });
          else if (frame.type === "tool_result") this.resolve(frame);
        }
        close() { this.readyState = 3; this.onclose({ code: 1000, reason: "" }); }
      };
    });
    await page.goto(origin);
    await page.locator("canvas").first().waitFor();
    return page;
  }
  const page = await editor("production");
  const button = name => page.getByRole("button", { name, exact: true });
  async function connect() {
    await button("MCP · Disconnected").click();
    await page.getByLabel("MCP port").fill("39124");
    await page.getByLabel("MCP secret").fill("a".repeat(64));
    await button("Connect").click();
    await button("MCP · Connected").waitFor();
    await page.keyboard.press("Escape");
  }
  await connect();
  let sequence = 0;
  async function tool(name, args, fails = false) {
    const id = String(++sequence);
    const reply = await page.evaluate(request => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("bridge timeout")), 5000);
      window.peer.resolve = frame => { clearTimeout(timer); resolve(frame); };
      window.peer.receive(request);
    }), { type: "tool_request", id, name: `animator_${name}`, arguments: args });
    assert.equal(reply.id, id);
    const body = JSON.parse(reply.result.content[0].text);
    assert.equal(reply.result.isError, fails, JSON.stringify(body.error));
    return body;
  }
  const call = (action, args = {}, fails) => tool("assets", { action, ...args }, fails);
  const list = () => call("list");
  async function stamp() {
    const { revision, state } = await list();
    return { revision, state };
  }
  const asset = "part";
  const png = Buffer.from(await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1]), "base64");
  async function upload(action, bytes = png) {
    const { transfer, chunk } = await call(action, { ...await stamp(), size: bytes.length,
      mime: action === "import" ? "application/zip" : "image/png", ...(action === "bind" ? { asset } : {}) });
    assert.equal(chunk, 768 * 1024);
    for (let offset = 0; offset < bytes.length;) {
      const data = bytes.subarray(offset, offset + chunk);
      const result = await call("write", { transfer, offset, data: data.toString("base64") });
      offset += data.length;
      assert.equal(result.offset, offset);
    }
    return { transfer };
  }
  const snapshot = () => tool("inspect", { mode: "snapshot" });
  const doc = (await snapshot()).document;
  // Orbit ships illustrated image attachments; this fixture needs one image
  // asset, so every envelope becomes a plain rect before the edited one.
  for (const skin of doc.skins)
    for (const slot of skin.slots)
      for (const entry of slot.attachments)
        entry.kind = { kind: "rect", size: entry.kind.size };
  const attachment = doc.skins[0].slots[0].attachments[0];
  attachment.kind = { kind: "image", asset, size: attachment.kind.size, region: null };
  doc.textures = { part: "textures/part.png" };
  doc.name = "Assets fixture";
  // Open a shape-only copy as its own project first: the default demo already
  // binds its shipped artwork, and this check owns an empty registry. The later
  // replace is the undoable step the bridge history below expects.
  const shapes = JSON.parse(JSON.stringify(doc));
  delete shapes.textures;
  for (const skin of shapes.skins)
    for (const slot of skin.slots)
      for (const entry of slot.attachments)
        entry.kind = { kind: "rect", size: entry.kind.size };
  await page.getByLabel("Project file", { exact: true }).setInputFiles({
    name: "assets.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(shapes)),
  });
  await page.waitForFunction(
    () => document.querySelector(".documentName")?.textContent?.trim() === "Assets fixture",
  );
  await tool("apply", {
    base_revision: (await list()).revision,
    command: { type: "replace_document", document: doc },
  });
  await button("Setup").click();
  const bindings = page.locator(".image-bindings");
  await bindings.getByText("0 / 1 bound").waitFor();
  const base = await snapshot();
  await call("finish", await upload("bind"));
  await bindings.getByText("1 / 1 bound").waitFor();
  assert.equal((await list()).textures[0].size, png.length);
  assert.deepEqual(await snapshot(), base);
  const undone = await tool("undo", { base_revision: base.revision });
  const redone = await tool("redo", { base_revision: undone.revision });
  base.revision = redone.revision;
  assert.deepEqual(await snapshot(), base);
  await call("finish", await upload("reference"));
  await button("Remove reference").waitFor();
  const stale = await upload("bind");
  await button("Remove reference").click();
  assert.match((await call("finish", stale, true)).error, /Stale/);
  await call("finish", await upload("reference"));
  await call("clear_reference", await stamp());
  await button("Remove reference").waitFor({ state: "detached" });

  // Deliberately fail a local replacement without changing the published generation.
  const old = await upload("bind");
  await page.evaluate(() => {
    const decode = window.createImageBitmap;
    window.createImageBitmap = () => new Promise((_, reject) => {
      window.failDecode = () => { window.createImageBitmap = decode; reject(Error("test")); };
    });
  });
  const local = bindings.locator('input[type="file"]');
  await local.setInputFiles({ name: "bad.png", mimeType: "image/png", buffer: png });
  await page.waitForFunction(() => !!window.failDecode);
  assert.match((await call("list", {}, true)).error, /pending/);
  await page.evaluate(() => window.failDecode());
  await bindings.getByText(/invalid PNG/).waitFor();
  assert.match((await call("finish", old, true)).error, /Stale/);
  await local.setInputFiles({ name: "good.png", mimeType: "image/png", buffer: png });
  await bindings.getByText("good.png").waitFor();
  assert.equal((await list()).textures[0].bound, true);

  const download = await call("export", await stamp());
  const parts = [];
  for (let offset = 0; offset < download.size;) {
    const part = await call("read", { transfer: download.transfer, offset });
    const data = Buffer.from(part.data, "base64");
    assert.ok(data.length && data.length <= download.chunk);
    parts.push(data);
    offset += data.length;
    assert.equal(part.offset, offset);
    assert.equal(part.done, offset === download.size);
  }
  const zip = Buffer.concat(parts);
  assert.equal(zip.length, download.size);
  const prompts = [];
  page.on("dialog", dialog => {
    prompts.push(dialog.message());
    return prompts.length === 1 ? dialog.dismiss() : dialog.accept();
  });
  assert.match((await call("finish", await upload("import", zip), true)).error, /declined/);
  assert.match(prompts[0], /Local image bindings will be cleared.*Discard unsaved/);
  assert.deepEqual(await snapshot(), base);
  await call("finish", await upload("import", zip));
  assert.equal(prompts.length, 2);
  assert.equal((await snapshot()).revision, 0);
  assert.equal((await tool("view", {})).view.mode, "Animate");
  await button("Setup").click();
  await bindings.getByText("1 / 1 bound").waitFor();
  await call("finish", await upload("bind")); // same generation, different registry: still dirty
  await call("finish", await upload("import", zip));
  assert.equal(prompts.length, 3);
  await button("Setup").click();
  await call("unbind", { ...await stamp(), asset });
  await bindings.getByText("0 / 1 bound").waitFor();
  assert.equal((await list()).textures[0].bound, false);
  const interrupted = await upload("bind");
  // Lose the socket after staging starts but before its bitmap can publish.
  await page.evaluate(transfer => {
    const decode = window.createImageBitmap;
    window.createImageBitmap = async (...args) => {
      window.createImageBitmap = decode;
      const bitmap = await decode(...args);
      window.pendingBitmap = bitmap;
      window.peer.close();
      return bitmap;
    };
    window.peer.receive({ type: "tool_request", id: "disconnect", name: "animator_assets",
      arguments: { action: "finish", ...transfer } });
  }, interrupted);
  await page.waitForFunction(() => window.pendingBitmap?.width === 0);
  await connect();
  assert.match((await call("finish", interrupted, true)).error, /Unknown/);
  assert.equal((await list()).textures[0].bound, false);
  // A bound mesh keeps its pixel region: MCP refuses a replacement image that
  // cannot hold it, and the editor keeps the previous binding and document.
  const small = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 8;
    canvas.height = 8;
    canvas.getContext("2d").fillRect(0, 0, 8, 8);
    return canvas.toDataURL().split(",")[1];
  }), "base64");
  const beforeMesh = await snapshot();
  const meshDoc = structuredClone(beforeMesh.document);
  meshDoc.schema_version = Math.max(meshDoc.schema_version ?? 1, 2);
  const target = meshDoc.skins[0].slots[0].attachments[0];
  target.kind = { kind: "mesh", asset, region: [0, 0, 300, 150],
    vertices: [[0, 0], [10, 0], [10, 10]], uvs: [[0, 0], [1, 0], [1, 1]],
    triangles: [[0, 1, 2]], bone_influences: [] };
  await tool("apply", { base_revision: beforeMesh.revision,
    command: { type: "replace_document", document: meshDoc } });
  const meshBase = await snapshot();
  await call("finish", await upload("bind"));
  assert.match((await call("finish", await upload("bind", small), true)).error, /mesh region 300×150/);
  assert.equal((await list()).textures[0].size, png.length);
  assert.deepEqual(await snapshot(), meshBase);
  await page.close();
  const pages = await editor("pages");
  assert.equal(await pages.getByRole("button", { name: /MCP ·/ }).count(), 0);
  assert.equal(await pages.evaluate(() => !!window.peer), false);
  assert.deepEqual(errors, []);
  console.log("PASS assets live: Orbit bind/unbind, ghost, pending/stale, ZIP discard + open, disconnect, Pages");
} finally {
  await browser?.close();
  await rm(root, { recursive: true, force: true });
}
