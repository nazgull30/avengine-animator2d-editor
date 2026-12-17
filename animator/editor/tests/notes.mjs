import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/notes.mjs <capture-dir>");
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
      name: "notes.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(doc)),
    });
    await page.locator("footer", { hasText: /r0/ }).waitFor();
  };
  const text = () => page.getByLabel("Note text");
  const time = () => page.getByLabel("Time (s)", { exact: true });
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await shot("before");
  const legacy = await save("legacy");
  assert.equal(legacy.clip_notes, undefined);
  const clipId = legacy.clips[0].id;
  const notes = (clip, time_s, value) => ({ clip, time_s, text: value });

  const base = structuredClone(legacy);
  base.clip_notes = [
    notes(clipId, 0, "Start"),
    notes(clipId, 0.42, "Mid"),
  ];
  await open(base);
  await button("Notes · 2").waitFor();
  await button("Note: Mid at 0.42s").click();
  assert.equal(await time().inputValue(), "0.42");
  assert.equal(await text().inputValue(), "Mid");
  assert.equal(await page.locator(".exactTime").textContent(), "0.42s");
  await shot("marker");

  await page.getByLabel("Clip notes", { exact: true }).selectOption("1");
  await text().fill("Mid beat");
  await time().fill("0.75");
  await button("Save note").click();
  const edited = structuredClone(base);
  edited.clip_notes[1] = notes(clipId, 0.75, "Mid beat");
  assert.deepEqual(await save("edit"), edited);
  await button("Undo").click();
  assert.deepEqual(await save("undo"), base);
  await button("Redo").click();
  assert.deepEqual(await save("redo"), edited);

  await button("Note: Mid beat at 0.75s").click();
  assert.equal(await time().inputValue(), "0.75");
  await button("Close note").click();
  await button("Add note").click();
  assert.equal(await time().inputValue(), "0.75");
  assert.equal(await text().inputValue(), "");
  await text().fill("Extra");
  await button("Save note").click();
  const added = structuredClone(edited);
  added.clip_notes.push(notes(clipId, 0.75, "Extra"));
  assert.deepEqual(await save("add"), added);

  await button("Note: Extra at 0.75s").click();
  await button("Delete note").click();
  assert.deepEqual(await save("delete"), edited);

  await button("Note: Mid beat at 0.75s").click();
  await text().fill("  ");
  await button("Save note").click();
  await page.getByRole("alert").waitFor();
  await button("Close note").click();
  assert.deepEqual(await save("reject"), edited);

  await open(edited);
  await button("Note: Mid beat at 0.75s").waitFor();
  assert.deepEqual(await save("reopen"), edited);

  const two = structuredClone(edited);
  two.clips.push({ ...two.clips[0], id: "wave2", name: "Wave 2" });
  two.clip_notes.push(notes("wave2", 0.25, "Other clip"));
  await open(two);
  await button("Notes · 2").waitFor();
  await page.getByLabel("Clip", { exact: true }).selectOption("wave2");
  await button("Notes · 1").waitFor();
  await button("Note: Other clip at 0.25s").waitFor();
  assert.equal(await page.getByLabel("Note: Mid beat at 0.75s").count(), 0);
  await shot("isolated");

  await button("Clip settings").click();
  await page.getByLabel("Clip name").fill("Renamed clip");
  await button("Save changes").click();
  await button("Notes · 1").waitFor();
  await button("Note: Other clip at 0.25s").waitFor();
  const renamed = await save("renamed");
  assert.equal(renamed.clips[1].name, "Renamed clip");
  assert.deepEqual(renamed.clip_notes, two.clip_notes);
  await button("Note: Other clip at 0.25s").click();
  assert.equal(await text().inputValue(), "Other clip");
  await button("Close note").click();

  await open(renamed);
  await button("Notes · 2").waitFor();
  await button("Note: Mid beat at 0.75s").waitFor();
  assert.deepEqual(await save("renamed-reopen"), renamed);

  const locked = structuredClone(renamed);
  locked.locked_tracks = [
    { clip: locked.clips[0].id, node: locked.skeleton.nodes[0].id },
  ];
  await open(locked);
  await button("Note: Mid beat at 0.75s").click();
  assert.equal(await time().inputValue(), "0.75");
  await text().fill("Locked beat");
  await button("Save note").click();
  const lockedEdit = structuredClone(locked);
  lockedEdit.clip_notes = lockedEdit.clip_notes.map((note) =>
    note.text === "Mid beat"
      ? notes(note.clip, note.time_s, "Locked beat")
      : note,
  );
  const lockedSaved = await save("locked-edit");
  assert.deepEqual(lockedSaved.clip_notes, lockedEdit.clip_notes);
  assert.deepEqual(lockedSaved.locked_tracks, locked.locked_tracks);
  await button("Undo").click();
  const lockedUndo = await save("locked-undo");
  assert.deepEqual(lockedUndo.clip_notes, locked.clip_notes);
  assert.deepEqual(lockedUndo.locked_tracks, locked.locked_tracks);
  await open(lockedSaved);
  await button("Note: Locked beat at 0.75s").click();
  assert.equal(await time().inputValue(), "0.75");
  assert.equal(await text().inputValue(), "Locked beat");
  await button("Close note").click();
  assert.deepEqual(await save("locked-reopen"), lockedSaved);
  assert.deepEqual(errors, []);
  console.log(
    "PASS notes: legacy, add, edit, delete, validation, undo/redo, reopen, per-clip isolation, rename and track locks",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
