// Real editor bundle; Playwright intercepts HTTP and the loopback WebSocket.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const outDir = await mkdtemp(join(tmpdir(), "media-live-"));
let browser;
try {
  await build({ logLevel: "error", build: { outDir } });
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const origin = "http://127.0.0.1:39123";
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    return route.fulfill({ path: join(outDir, url.pathname === "/" ? "index.html" : url.pathname) });
  });
  const secret = randomBytes(32).toString("hex");
  const protocol = "avengine-animator-mcp-bridge-v1";
  let peer, receive, sequence = 0;
  await page.routeWebSocket("**/*", socket => {
    socket.onMessage(text => {
      const frame = JSON.parse(text);
      if (!peer) {
        if (new URL(socket.url()).origin !== "ws://127.0.0.1:39124" ||
            frame.type !== "bridge_auth" || frame.protocol !== protocol || frame.secret !== secret)
          return socket.close();
        peer = socket;
        socket.send(JSON.stringify({ type: "bridge_auth_ok", protocol }));
      } else if (receive) receive(frame);
      else errors.push("Unexpected bridge reply");
    });
  });
  await page.goto(origin);
  await page.locator(".stage > canvas").waitFor();
  const button = name => page.getByRole("button", { name, exact: true });
  await button("MCP · Disconnected").click();
  await page.getByLabel("MCP port").fill("39124");
  await page.getByLabel("MCP secret").fill(secret);
  await button("Connect").click();
  await button("MCP · Connected").waitFor();
  await page.keyboard.press("Escape");
  async function call(name, args = {}, error) {
    const id = String(++sequence);
    const reply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error(`${name} timeout`)), 10000);
      receive = frame => { clearTimeout(timer); receive = null; resolve(frame); };
      peer.send(JSON.stringify({ type: "tool_request", id, name: `animator_${name}`, arguments: args }));
    });
    assert.equal(reply.type, "tool_result");
    assert.equal(reply.id, id);
    const { content, isError } = reply.result;
    const body = JSON.parse(content[0].text);
    assert.equal(isError, !!error, JSON.stringify(body.error));
    assert.equal(body.ok, !error);
    if (error) {
      assert.equal(body.error.code, error);
      assert.equal(content.length, 1);
    }
    return name === "screenshot" ? { body, image: content[1] } : body;
  }
  let prompts = 0;
  page.on("dialog", dialog => {
    if (dialog.type() !== "confirm" || !dialog.message().startsWith("Share the current stage")) {
      errors.push("Unexpected prompt");
      return dialog.dismiss();
    }
    return ++prompts === 2 ? dialog.accept() : dialog.dismiss();
  });
  await call("screenshot", { selector: "body" }, "invalid_arguments");
  assert.equal(prompts, 0);
  await call("screenshot", {}, "permission_denied");
  const { body, image } = await call("screenshot");
  assert.equal(prompts, 2);
  assert.equal(body.mode, "stage");
  assert.equal(image.type, "image");
  assert.equal(image.mimeType, "image/png");
  const opaque = await page.evaluate(async data => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const rgba = ctx.getImageData(0, 0, img.width, img.height).data;
    let count = 0;
    for (let i = 3; i < rgba.length; i += 4) if (rgba[i] === 255) count++;
    return count;
  }, image.data);
  assert.ok(opaque > 100);
  const snapshot = () => call("inspect", { mode: "snapshot" });
  const initial = await snapshot();
  const document = structuredClone(initial.document);
  assert.equal(document.clips[0].id, "wave");
  document.clips.push({ ...document.clips[0], id: "second", name: "Second" });
  await call("apply", { base_revision: initial.revision, command: { type: "replace_document", document } });
  const baseline = await snapshot();
  const base_revision = baseline.revision;
  const clips = page.getByLabel("Clip", { exact: true });
  await clips.selectOption("second");
  assert.equal((await call("view")).view.clip, "second");
  const { entry } = await call("library", { action: "save", label: "Live Orbit", base_revision });
  assert.equal(entry.clip_id, "second");
  const list = await call("library", { action: "list", source: "saved", query: "Live Orbit" });
  assert.deepEqual(list.entries, [entry]);
  assert.deepEqual(await snapshot(), baseline);
  const transfer = { action: "transfer", base_revision, source: "saved", id: entry.id,
    updated_at: entry.updated_at, target_clip: "from_library", bake_fps: 30, target_stack: "suppress" };
  const result = await call("library", transfer);
  assert.equal(result.revision, base_revision + 1);
  const added = clips.locator('option[value="from_library"]');
  await added.waitFor({ state: "attached" });
  await call("library", transfer, "stale_revision");
  await call("undo", { base_revision: result.revision });
  await added.waitFor({ state: "detached" });
  assert.deepEqual((await snapshot()).document, baseline.document);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ prompts, opaque, clip: entry.clip_id, transferred: result.revision, restored: true }));
} finally {
  try { await browser?.close(); } finally { await rm(outDir, { recursive: true, force: true }); }
}
