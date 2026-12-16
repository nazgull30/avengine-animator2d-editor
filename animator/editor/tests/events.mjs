import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/events.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const server = await preview({
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(7500);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const shot = (name) => page.screenshot({ path: `${dir}/${name}.png` });
  const save = async (name) => {
    const pending = page.waitForEvent("download");
    await button("Save JSON").click();
    const file = `${dir}/${name}.json`;
    await (await pending).saveAs(file);
    return JSON.parse(await readFile(file, "utf8"));
  };
  const open = async (doc) => {
    const picker = page.waitForEvent("filechooser");
    await button("Open").click();
    await (
      await picker
    ).setFiles({
      name: "events.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(doc)),
    });
    await page.locator("footer", { hasText: /r0/ }).waitFor();
  };
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await shot("before");
  const base = await save("base");
  const key = (id, time_s, payload = {}) => ({ id, time_s, payload });
  base.clips[0].events = [
    key("first", 0),
    key("hit", 0.123),
    key("second", 0),
    key("tie", 0.123, { keep: "yes" }),
  ];
  await open(base);
  await button("Events: hit, tie at 0.123s").click();
  const list = page.getByLabel("Clip events", { exact: true });
  await list.selectOption("3");
  const id = page.getByLabel("Event ID");
  const time = page.getByLabel("Time (s)", { exact: true });
  const payload = page.getByLabel(/Payload ·/);
  assert.equal(await id.inputValue(), "tie");
  assert.equal(await time.inputValue(), "0.123");
  assert.equal(await page.locator(".exactTime").textContent(), "0.123s");
  await shot("tie");
  await payload.fill('{"bad":1}');
  await button("Save event").click();
  await page.getByRole("alert").waitFor();
  assert.match(await page.locator("footer").innerText(), /r0\b/);
  await id.fill("later");
  await time.fill("0.2375");
  await payload.fill('{"sound":"铃声","tag":"two words"}');
  await button("Save event").click();
  const edited = structuredClone(base);
  edited.clips[0].events[3] = key("later", 0.2375, {
    sound: "铃声",
    tag: "two words",
  });
  assert.deepEqual(await save("edit"), edited);
  await button("Undo").click();
  assert.deepEqual(await save("undo"), base);
  await button("Redo").click();
  assert.deepEqual(await save("redo"), edited);
  await button("Add event").click();
  assert.equal(await time.inputValue(), "0.2375");
  await id.fill("extra");
  await button("Save event").click();
  const added = structuredClone(edited);
  added.clips[0].events.push(key("extra", 0.2375));
  assert.deepEqual(await save("add"), added);
  await button("Events: later, extra at 0.2375s").click();
  await list.selectOption("4");
  await button("Delete event").click();
  assert.deepEqual(await save("delete"), edited);
  await button("Undo").click();
  await open(await save("export"));
  await button("Events: later, extra at 0.2375s").waitFor();
  assert.deepEqual(await save("reopen"), added);
  const recent = page.locator(".recentEvents > div > div");
  const rows = () => recent.allTextContents();
  await page.getByRole("slider").click({ position: { x: 200, y: 10 } });
  assert.deepEqual(await rows(), []);
  await button("First frame").click();
  await page.locator(".recentEvents summary").click();
  await page.clock.install({ time: new Date("2025-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2025-01-01T00:00:02Z"));
  const press = (name) => button(name).evaluate((el) => el.click());
  await press("Play");
  await press("Pause");
  assert.deepEqual(await rows(), ["0s first {}", "0s second {}"]);
  await press("Play");
  await page.clock.fastForward(2100);
  await press("Pause");
  const expected = [
    "0s first {}",
    "0s second {}",
    "0.123s hit {}",
    '0.2375s later {"sound":"铃声","tag":"two words"}',
    "0.2375s extra {}",
    "2s first {}",
    "2s second {}",
  ];
  assert.deepEqual(await rows(), expected);
  await shot("wrap");
  await press("Play");
  await page.clock.fastForward(50);
  await press("Pause");
  assert.deepEqual(await rows(), [...expected, "2.123s hit {}"]);
  await press("Last frame");
  assert.deepEqual(await rows(), [...expected, "2.123s hit {}"]);
  await page.clock.resume();
  const once = structuredClone(added);
  once.clips[0].looping = false;
  once.clips[0].events = [key("begin", 0), key("end", 2)];
  await open(once);
  await button("Events: begin at 0s").waitFor();
  await page.clock.pauseAt(new Date("2025-01-01T00:01:00Z"));
  await press("Play");
  await page.clock.fastForward(2100);
  await button("Play").waitFor();
  assert.deepEqual(await rows(), ["0s begin {}", "2s end {}"]);
  await press("Loop");
  await press("Play");
  await page.clock.fastForward(4100);
  await press("Pause");
  assert.deepEqual(await rows(), [
    "0s begin {}",
    "2s end {}",
    "2s begin {}",
    "4s end {}",
    "4s begin {}",
  ]);
  assert.deepEqual(errors, []);
  console.log(
    "PASS events: exact ties, payload validation, atomic edit/add/delete, undo/redo, export/reopen, scrub, pause/resume and loop zero",
    await rows(),
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
