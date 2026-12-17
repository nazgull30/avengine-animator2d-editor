import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/time-map.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const orbit = JSON.parse(await readFile("demo/orbit.json", "utf8"));
const eventDoc = structuredClone(orbit);
eventDoc.name = "Timed wave";
eventDoc.clips[0].events = [
  { time_s: 1.5, id: "mapped", payload: {} },
];
const server = await preview({
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByLabel(name, { exact: true });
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
    await (await picker).setFiles({
      name: "time-map.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(doc)),
    });
    await page.locator("footer", { hasText: /r0/ }).waitFor();
  };
  const dialog = page.getByRole("dialog", { name: "Time map" });
  const recentRows = () =>
    page.locator(".recentEvents > div > div").allTextContents();
  const playFor = async (milliseconds) => {
    await button("First frame").click();
    await button("Play").evaluate((element) => element.click());
    await page.clock.fastForward(milliseconds);
    await button("Pause").evaluate((element) => element.click());
  };

  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await shot("before");

  // A legacy document without a map keeps its bytes and schema version.
  await open(orbit);
  const legacy = await save("legacy");
  assert.equal(legacy.schema_version, 1);
  assert.equal(legacy.clips[0].time_map, undefined);
  assert.equal(JSON.stringify(legacy).includes("time_map"), false);
  assert.equal(legacy.clips[0].duration_s, orbit.clips[0].duration_s);

  await open(eventDoc);
  await page.clock.install({ time: new Date("2025-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2025-01-01T00:00:02Z"));
  // The authored event at 1.5s has not fired yet at playback 1.1s.
  await playFor(1100);
  assert.deepEqual(await recentRows(), []);

  await button("Time map").click();
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /Inactive · keys play at 1×/);
  await field("Segment start (s)").fill("0.5");
  await field("Segment end (s)").fill("1.5");
  await field("Speed (×)").fill("2");
  await button("Apply time map").click();
  await dialog.waitFor({ state: "detached" });
  const mapped = await save("mapped");
  assert.equal(mapped.schema_version, 5);
  assert.deepEqual(mapped.clips[0].time_map, {
    points: [
      { playback_s: 0, source_s: 0 },
      { playback_s: 0.5, source_s: 0.5 },
      { playback_s: 1, source_s: 1.5 },
      { playback_s: 2, source_s: 2 },
    ],
  });
  // Keys, events and payloads keep their authored source times.
  assert.deepEqual(mapped.clips[0].transform_tracks, legacy.clips[0].transform_tracks);
  assert.deepEqual(mapped.clips[0].events, eventDoc.clips[0].events);
  assert.equal(mapped.clip_notes, undefined);
  // The mapped event now fires at playback 1s instead of 1.5s.
  await playFor(1100);
  assert.deepEqual(await recentRows(), ["1s mapped {}"]);
  await shot("mapped");

  // Undo removes the map and restores the legacy event timing; redo restores it.
  await button("Undo").click();
  const undone = await save("undo");
  assert.equal(undone.clips[0].time_map, undefined);
  assert.equal(undone.schema_version, 1);
  await button("Redo").click();
  assert.deepEqual((await save("redo")).clips[0].time_map, mapped.clips[0].time_map);

  // Reset removes the map without touching keys or events and keeps v5.
  await button("Time map").click();
  assert.match(await dialog.innerText(), /Active · 4 tie points/);
  await button("Reset time map").click();
  await dialog.waitFor({ state: "detached" });
  const reset = await save("reset");
  assert.equal(reset.clips[0].time_map, undefined);
  assert.equal(reset.schema_version, 5);
  assert.deepEqual(reset.clips[0].transform_tracks, legacy.clips[0].transform_tracks);
  assert.deepEqual(reset.clips[0].events, eventDoc.clips[0].events);
  await button("Undo").click();
  assert.deepEqual((await save("reset-undo")).clips[0].time_map, mapped.clips[0].time_map);

  // A saved map opens again byte-for-byte and retimes the same way.
  const saved = await save("saved");
  await open(saved);
  await button("Time map").click();
  assert.match(await dialog.innerText(), /Active · 4 tie points/);
  await button("Cancel").click();
  assert.deepEqual(await save("reopen"), saved);

  // Retargeting through the UI preserves the map and scales both axes by speed.
  await open(orbit);
  const target = await save("target");
  await button("Transfer clip").click();
  await field("Source project").setInputFiles({
    name: "time-map-source.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(saved)),
  });
  await page.getByRole("combobox", { name: "Source clip" }).selectOption("wave");
  await field("New clip ID").fill("wave-mapped");
  await field("Speed").fill("2");
  await button("Preview transfer").click();
  const transferAlert = page.locator(".transfer [role=alert]");
  await transferAlert.or(field("Preview time")).waitFor();
  if (await transferAlert.isVisible())
    assert.fail(await transferAlert.innerText());
  await field("Preview time").waitFor();
  await button("Insert clip").click();
  await page.getByRole("dialog", { name: "Transfer clip" }).waitFor({ state: "detached" });
  const retargeted = await save("retarget");
  const copy = retargeted.clips.at(-1);
  assert.equal(copy.id, "wave-mapped");
  assert.equal(copy.duration_s, 1);
  assert.deepEqual(copy.time_map, {
    points: [
      { playback_s: 0, source_s: 0 },
      { playback_s: 0.25, source_s: 0.25 },
      { playback_s: 0.5, source_s: 0.75 },
      { playback_s: 1, source_s: 1 },
    ],
  });
  assert.deepEqual(copy.events, [{ time_s: 0.75, id: "mapped", payload: {} }]);
  await button("Undo").click();
  assert.deepEqual(await save("retarget-undo"), target);

  assert.deepEqual(errors, []);
  console.log(
    "PASS time map: legacy, segment speed, event timing, undo/redo, reset, save/reopen, retarget UI",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
