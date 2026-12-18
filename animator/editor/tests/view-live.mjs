// Exercise a production build without a listener, launcher, or user profile.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const dist = process.argv[2] ?? "dist";
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const origin = "http://127.0.0.1:39123";
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    return route.fulfill({ path: join(dist, url.pathname === "/" ? "index.html" : url.pathname) });
  });
  await page.addInitScript(() => {
    window.WebSocket = class {
      static OPEN = 1;
      readyState = 1;
      constructor() {
        window.peer = this;
        queueMicrotask(() => this.onopen());
      }
      receive(frame) { this.onmessage({ data: JSON.stringify(frame) }); }
      send(text) {
        const frame = JSON.parse(text);
        if (frame.type === "bridge_auth") {
          this.receive({ type: "bridge_auth_ok", protocol: frame.protocol });
        } else if (frame.type === "tool_result") this.resolve(frame);
      }
      close() { this.readyState = 3; }
    };
  });
  await page.goto(origin);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.locator("canvas").first().waitFor();
  await button("MCP · Disconnected").click();
  await page.getByLabel("MCP port").fill("39124");
  await page.getByLabel("MCP secret").fill("a".repeat(64));
  await button("Connect").click();
  await button("MCP · Connected").waitFor();
  await page.keyboard.press("Escape");
  let sequence = 0;
  async function tool(name, args = {}, ok = true) {
    const id = String(++sequence);
    const reply = await page.evaluate((request) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("bridge timeout")), 4000);
      window.peer.resolve = (frame) => { clearTimeout(timer); resolve(frame); };
      window.peer.receive(request);
    }), { type: "tool_request", id, name: `animator_${name}`, arguments: args });
    assert.equal(reply.id, id);
    const body = JSON.parse(reply.result.content[0].text);
    assert.equal(body.ok, ok, JSON.stringify(body.error));
    assert.equal(reply.result.isError, !ok);
    return body;
  }
  const snapshot = () => tool("inspect", { mode: "snapshot" });
  const initial = await snapshot();
  const doc = structuredClone(initial.document);
  doc.clips.push({ ...doc.clips[0], id: "second", name: "Second" });
  await tool("apply", { base_revision: 0, command: { type: "replace_document", document: doc } });
  const baseline = await snapshot();
  const view = async (args) => (await tool("view", args)).view;
  assert.equal((await view()).clip, "wave");
  const pan = { x: 23, y: -14 };
  const selected = await view({ clip: "second", joint: "chest", time_s: 0.321, zoom: 2, pan });
  assert.equal(selected.clip, "second");
  assert.equal(selected.time_s, 0.321);
  assert.equal(await page.getByLabel("Clip", { exact: true }).inputValue(), "second");
  assert.equal(await page.locator(".exactTime").textContent(), "0.321s");
  assert.deepEqual(selected.pan, pan);
  assert.equal(await page.locator(".tree .selected").innerText(), "Chest");
  const scale = page.locator(".toolbar code");
  assert.equal(await scale.innerText(), "200%");
  // The manual zoom and pan ended automatic framing, so a clip switch keeps the
  // view exactly where it was set instead of refitting.
  const switched = await view({ clip: "wave" });
  assert.equal(switched.clip, "wave");
  assert.equal(switched.zoom, 2);
  assert.deepEqual(switched.pan, pan);
  await view({ clip: "second", time_s: 0.321 });
  assert.equal(await scale.innerText(), "200%");
  for (const bad of [{ clip: "wave", joint: "unknown" }, { clip: "bad" }, { zoom: 0 },
    { fit: true, pan }, { pan: { x: 2 } }, { time_s: 3 }, { playing: 1 }, { extra: true }]) {
    await tool("view", bad, false);
    assert.deepEqual(await view(), selected);
  }
  const rotation = page.getByLabel("Rotation", { exact: true });
  await rotation.fill("17");
  await tool("view", { joint: "root" }, false);
  assert.equal(await rotation.inputValue(), "17");
  await rotation.press("Escape");
  await button("Zoom in").click();
  assert.equal((await view()).zoom, 2.2);
  assert.equal((await view({ playing: true })).playing, true);
  await button("Pause").waitFor();
  const frame = await page.locator(".transport code").textContent();
  await page.waitForFunction((previous) => document.querySelector(".transport code")?.textContent !== previous, frame);
  const paused = await view({ playing: false });
  assert.equal(paused.playing, false);
  assert.equal((await view()).time_s, paused.time_s);
  await button("Play").waitFor();
  await view({ fit: true });
  await page.waitForFunction(() => document.querySelector(".toolbar code")?.textContent !== "220%");
  const fitted = await view();
  assert.deepEqual(fitted.pan, { x: 0, y: 0 });
  assert.equal(fitted.fit_pending, false);
  assert.deepEqual(await snapshot(), baseline);
  const undo = await tool("undo", { base_revision: baseline.revision });
  assert.deepEqual((await snapshot()).document, initial.document);
  await button("Setup").click();
  assert.equal((await view()).mode, "Setup");
  const resumed = await view({ joint: "pelvis", time_s: 0.5, playing: true });
  assert.equal(resumed.mode, "Animate");
  assert.equal(resumed.playing, true);
  assert.equal((await view({ time_s: 0.25 })).playing, false);
  await tool("redo", { base_revision: undo.revision });
  assert.deepEqual((await snapshot()).document, baseline.document);
  assert.deepEqual(errors, []);
  console.log("PASS Orbit: clip/joint, seek, play/pause, zoom/pan/fit, local controls, draft, invalid requests, unchanged snapshot and undo/redo");
} finally {
  await browser.close();
}
