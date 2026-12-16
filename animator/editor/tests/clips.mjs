import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/clips.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const orbit = JSON.parse(await readFile("demo/orbit.json", "utf8"));
const server = await preview({
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  console.log(browser.version());
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
  });
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e);
  });
  page.setDefaultTimeout(7500);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const capture = (label) =>
    page.screenshot({ path: `${dir}/1280x720-${label}.png` });
  const clip = page.getByLabel("Clip", { exact: true });
  const name = page.getByLabel("Clip name");
  const duration = page.getByLabel("Duration (seconds)");
  const looping = page.getByLabel("Authored looping");
  const rotation = page.getByRole("spinbutton", { name: "Rotation" });
  const frame = () => page.getByRole("slider").getAttribute("aria-valuenow");
  const footer = () => page.locator("footer").innerText();
  const open = async (doc) => {
    const picker = page.waitForEvent("filechooser");
    await click("Open");
    await (
      await picker
    ).setFiles({
      name: "library.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(doc)),
    });
    await button("Open").waitFor();
  };
  const save = async (label) => {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    const path = `${dir}/${label}.json`;
    await (await pending).saveAs(path);
    assert.match(await footer(), /In memory/);
    return JSON.parse(await readFile(path, "utf8"));
  };
  const remove = async (cancel = false) => {
    await click("Clip settings");
    const prompt = page.waitForEvent("dialog");
    const deleting = click("Delete clip");
    const modal = await prompt;
    assert.equal(modal.type(), "confirm");
    if (cancel) await modal.dismiss();
    else await modal.accept();
    await deleting;
    if (cancel) await click("Cancel");
  };
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await open({ ...orbit, clips: [] });
  await page.getByText(/No clips/).waitFor();
  await capture("empty");
  const rest = await save("empty");
  await click("New clip");
  await name.fill("Rise");
  await click("Create clip");
  const rise = await clip.inputValue();
  assert(rise);
  assert.match(await footer(), /Unsaved changes/);
  await click("Undo");
  await page.getByText(/No clips/).waitFor();
  await click("Redo");
  assert.equal(await clip.inputValue(), rise);
  await click("Last frame");
  await rotation.fill("35");
  await rotation.press("Enter");
  const first = await save("first");
  assert.equal(first.clips[0].transform_tracks[0].rotation[0].time_s, 1);
  assert.deepEqual({ ...first, clips: [] }, rest);
  await click("Play");
  await click("Duplicate clip");
  await capture("duplicate");
  await click("Create clip");
  const copy = await clip.inputValue();
  assert.notEqual(copy, rise);
  assert.equal(await frame(), "0");
  assert(await button("Play").isVisible());
  await click("Clip settings");
  await name.fill("Fall");
  await duration.fill("0");
  await click("Save changes");
  const error = page.getByRole("dialog").getByRole("alert");
  assert.match(await error.innerText(), /greater than zero/);
  await duration.fill("0.5");
  await click("Save changes");
  assert.match(await error.innerText(), /key/i);
  await capture("rejected");
  await duration.fill("2");
  await looping.check();
  await click("Save changes");
  assert.equal(await clip.inputValue(), copy);
  assert.equal(await button("Loop").getAttribute("aria-pressed"), "true");
  await click("Last frame");
  await click("Undo");
  assert.equal(await frame(), "0");
  assert.equal(await button("Loop").getAttribute("aria-pressed"), "false");
  await click("Redo");
  await capture("renamed");
  const pair = await save("pair");
  assert.deepEqual(pair, {
    ...first,
    clips: [
      first.clips[0],
      {
        ...first.clips[0],
        id: copy,
        name: "Fall",
        duration_s: 2,
        looping: true,
      },
    ],
  });
  await open(pair);
  await clip.selectOption(copy);
  assert.equal(await rotation.inputValue(), "35");
  await rotation.fill("12");
  await rotation.press("Enter");
  await remove(true);
  assert.equal(await clip.inputValue(), copy);
  await remove();
  assert.equal(await clip.inputValue(), rise);
  assert.deepEqual(await save("remaining"), first);
  await remove();
  await page.getByText(/No clips/).waitFor();
  await click("Undo");
  assert.equal(await clip.inputValue(), rise);
  assert.match(await footer(), /In memory/);
  await click("Redo");
  assert.deepEqual(await save("deleted"), rest);
  const events = {
    ...first,
    clips: [
      {
        ...first.clips[0],
        events: [{ time_s: 1, id: "end", payload: { test: "ok" } }],
      },
    ],
  };
  await open(events);
  await click("Clip settings");
  await looping.check();
  await click("Save changes");
  assert.match(await error.innerText(), /event/i);
  await capture("event-rejected");
  await duration.fill("1.5");
  await click("Save changes");
  assert.equal(await button("Loop").getAttribute("aria-pressed"), "true");
  await click("Undo");
  await click("New clip");
  await click("Create clip");
  assert.notEqual(await clip.inputValue(), rise);
  assert.equal(await rotation.inputValue(), "0");
  await click("Undo");
  assert.equal(await clip.inputValue(), rise);
  assert.match(await footer(), /In memory/);
  assert.deepEqual(await save("preserved"), events);
  assert.deepEqual(errors, []);
  console.log("clip library OK");
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
