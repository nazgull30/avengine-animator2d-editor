import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
const dist = process.argv[3] ?? "dist";
assert(dir, "Usage: node tests/retarget.mjs <capture-dir> [dist-dir]");
await mkdir(dir, { recursive: true });
const target = JSON.parse(await readFile("demo/orbit.json", "utf8"));
target.name = "Tall rig";
target.masks = [
  {
    id: "lower",
    name: "Lower",
    nodes: ["pelvis"],
    slots: ["slot.thigh.L"],
    invert: false,
  },
];
const source = JSON.parse(
  JSON.stringify(target)
    .replaceAll('"pelvis"', '"hip"')
    .replaceAll('"lower"', '"base"')
    .replaceAll('"slot.thigh.L"', '"left"')
    .replaceAll('"orbit.thigh.L"', '"leg"'),
);
source.name = "Short rig";
const hip = source.skeleton.nodes[1];
hip.rest.translation.y = hip.local.translation.y = 70;
const move = structuredClone(source.clips[0]);
source.clips.push(move);
move.name = "Bounce";
move.id = "bounce";
move.mask = "base";
const time_s = 0.317;
move.transform_tracks[1].translation = [
  { time_s: 0, value: { x: 0, y: 70 }, interpolation: { mode: "linear" } },
  { time_s, value: { x: 3, y: 80 }, interpolation: { mode: "linear" } },
];
move.events.push({ time_s, id: "step", payload: { side: "left" } });
move.attachment_tracks.push({
  slot: "left",
  keys: [{ time_s, attachment: "leg" }],
});
const constrained = structuredClone(source);
constrained.constraints.push({
  id: "follow",
  name: "Follow",
  enabled: true,
  blend: 1,
  kind: {
    kind: "transform",
    node: "head",
    target: "root",
    translation: true,
    rotation: false,
    scale: false,
    offset: source.skeleton.nodes[0].rest,
  },
});
const server = await preview({
  build: { outDir: dist, emptyOutDir: false },
  preview: { outDir: dist, host: "127.0.0.1", port: 0, open: false },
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
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  const field = (name) => page.getByLabel(name, { exact: true });
  const capture = (label) =>
    page.screenshot({ path: `${dir}/1280x720-${label}.png` });
  const file = (doc) => ({
    name: "project.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(doc)),
  });
  async function open(doc) {
    const picker = page.waitForEvent("filechooser");
    await click("Open");
    await (await picker).setFiles(file(doc));
    await page.locator(".documentName").filter({ hasText: doc.name }).waitFor();
  }
  async function save(label, format = "JSON") {
    const pending = page.waitForEvent("download");
    await click(`Save ${format}`);
    const path = `${dir}/${label}.${format.toLowerCase()}`;
    await (await pending).saveAs(path);
    return format === "JSON" ? JSON.parse(await readFile(path, "utf8")) : path;
  }
  const alert = page.locator(".transfer [role=alert]");
  const mappingFeedback = () => page.locator(".transferMaps > small").innerText();
  const rowNote = (label) =>
    field(label).evaluate((el) => el.closest("label").title);
  async function start(input) {
    await click("Transfer clip");
    await field("Source project").setInputFiles(input);
    await alert.or(page.locator(".transfer fieldset").first()).waitFor();
    if (await alert.isVisible()) throw Error(await alert.innerText());
    await page
      .getByRole("combobox", { name: "Source clip" })
      .selectOption("bounce");
    // The source renames `pelvis` to `hip`, and automatic mapping resolves it by
    // limb role, so the row starts filled instead of empty.
    assert.equal(await field("Joint root").inputValue(), "root");
    assert.equal(await field("Joint hip").inputValue(), "pelvis");
    assert.equal(await rowNote("Joint hip"), "hip → pelvis (automatic name match)");
    assert.equal(
      await mappingFeedback(),
      "12 of 12 joints mapped · 12 still automatic (11 by ID, 1 by name)",
    );
    // Clearing the suggestion must be reported as cleared, and it keeps the
    // missing-joint validation path reachable for the explicit clear below.
    await field("Joint hip").selectOption("");
    assert.equal(await field("Joint hip").inputValue(), "");
    assert.equal(
      await rowNote("Joint hip"),
      "hip: suggestion pelvis cleared, pick a target or leave it unmapped",
    );
    assert.equal(
      await mappingFeedback(),
      "11 of 12 joints mapped · 11 still automatic (11 by ID) · 1 cleared · 1 left to map",
    );
    await field("Translation X").fill("2");
    await field("Translation Y").fill("1.5");
    await field("Joint hip").selectOption("pelvis");
    // Reselecting the suggested target restores the automatic feedback.
    assert.equal(await rowNote("Joint hip"), "hip → pelvis (automatic name match)");
    assert.equal(
      await mappingFeedback(),
      "12 of 12 joints mapped · 12 still automatic (11 by ID, 1 by name)",
    );
    for (const [label, value] of [
      ["Slot left", "slot.thigh.L"],
      ["Attachment leg", "orbit.thigh.L"],
      ["Mask base", "lower"],
    ]) {
      const summary = page
        .locator(".transfer summary")
        .filter({ hasText: label.split(" ")[0] });
      await summary.click();
      await field(label).selectOption(value);
      await summary.click();
    }
  }
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await open(source);
  const original = await save("source");
  const ron = await save("source", "RON");
  await open(target);
  const before = await save("target");
  await start(file(constrained));
  await click("Preview transfer");
  // A source with an active modifier must be answered before it can transfer;
  // either the bake question or the constraint warning is an acceptable refusal.
  assert.match(await alert.innerText(), /Bake source motion|Disable.*follow.*source/i);
  await capture("constraint");
  await click("Cancel");
  await start(file(source));
  await field("Joint hip").selectOption("root");
  // A manual override on an automatic row is reported as changed, and the rows
  // the user did not touch keep their automatic values.
  assert.equal(
    await rowNote("Joint hip"),
    "hip → root (changed; the suggestion was pelvis)",
  );
  assert.equal(
    await mappingFeedback(),
    "12 of 12 joints mapped · 11 still automatic (11 by ID) · 1 changed",
  );
  assert.equal(await field("Joint root").inputValue(), "root");
  await click("Preview transfer");
  assert.match(await alert.innerText(), /mapped twice/);
  await capture("duplicate");
  // Only the explicit clear keeps `hip` unmapped, so the hierarchy error still
  // comes from a missing joint rather than from an untouched suggestion.
  await field("Joint hip").selectOption("");
  assert.equal(
    await mappingFeedback(),
    "11 of 12 joints mapped · 11 still automatic (11 by ID) · 1 cleared · 1 left to map",
  );
  await click("Preview transfer");
  assert.match(await alert.innerText(), /hierarch/i);
  await field("Joint hip").selectOption("pelvis");
  await click("Preview transfer");
  await field("Preview time").waitFor();
  await click("Edit mapping");
  assert.equal(await field("Joint hip").inputValue(), "pelvis");
  await click("Preview transfer");
  await click("Cancel");
  assert.deepEqual(await save("cancel"), before);
  await start(ron);
  await field("New clip ID").fill("jump");
  await page.locator(".transferMaps").evaluate((el) => (el.scrollTop = 0));
  await capture("mapping");
  await click("Preview transfer");
  await page.locator("dialog canvas").waitFor();
  await field("Preview time").evaluate((el) => {
    el.valueAsNumber = 0.317;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.getByText(/Preview · 0.317/).waitFor();
  await capture("preview");
  await click("Insert clip");
  assert.equal(await field("Clip").inputValue(), "jump");
  assert.match(await page.locator("footer").innerText(), /r1\b/);
  await capture("insert");
  const after = await save("insert");
  assert.deepEqual({ ...after, clips: after.clips.slice(0, -1) }, before);
  const copy = after.clips.at(-1),
    track = copy.transform_tracks[1];
  assert.equal(track.node, "pelvis");
  assert.equal(copy.mask, "lower");
  assert.deepEqual(track.translation[1].value, { x: 6, y: 132 });
  assert.equal(
    track.translation[1].time_s,
    original.clips[1].transform_tracks[1].translation[1].time_s,
  );
  assert.deepEqual(copy.events, original.clips[1].events);
  assert.equal(copy.attachment_tracks[0].keys[0].attachment, "orbit.thigh.L");
  await click("Undo");
  assert.deepEqual(await save("undo"), before);
  await click("Redo");
  assert.deepEqual(await save("redo"), after);
  // Simulate a selection change arriving outside the inert editor while previewing.
  await start(file(source));
  await click("Preview transfer");
  await field("Preview time").waitFor();
  await page.locator('select[aria-label="Clip"]').evaluate((el) => {
    el.selectedIndex = el.selectedIndex === 0 ? 1 : 0;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.locator("dialog.transfer").waitFor({ state: "detached" });
  assert.deepEqual(await save("selection-change"), after);
  await open(original);
  assert.deepEqual(await save("source-again"), original);
  await open(after);
  assert.deepEqual(await save("reopen"), after);
  await field("Clip").selectOption("jump");
  await click("Clip settings");
  await field("Clip name").fill("Edited");
  await click("Save changes");
  assert.equal((await save("edited")).clips.at(-1).name, "Edited");
  await page.reload();
  // Reopen the same synthetic project and transfer one of its own clips back
  // through the file source, which keeps the ID-derivation, scrub, insert and
  // undo checks local to the project instead of a bundled motion document.
  const picker = page.waitForEvent("filechooser");
  await click("Open");
  await (await picker).setFiles(file(source));
  await page.locator(".documentName").filter({ hasText: source.name }).waitFor();
  await field("Clip").selectOption("bounce");
  await click("Animate");
  const reopened = await save("reopened");
  await click("Transfer clip");
  await field("Source project").setInputFiles(file(source));
  await page.getByRole("combobox", { name: "Source clip" }).selectOption("bounce");
  const derived = await field("New clip ID").inputValue();
  assert.ok(derived && derived !== "bounce", `unexpected derived ID ${derived}`);
  assert.equal(await field("Joint root").inputValue(), "root");
  await click("Preview transfer");
  await field("Preview time").waitFor();
  await capture("reopened-preview");
  await field("Preview time").press("ArrowRight");
  assert.ok(Number(await field("Preview time").inputValue()) > 0);
  await click("Insert clip");
  assert.equal(await field("Clip").inputValue(), derived);
  const inserted = await save("reopened-insert");
  assert.deepEqual(inserted.clips.slice(0, -1), reopened.clips);
  assert.equal(inserted.clips.at(-1).id, derived);
  await click("Undo");
  const undone = await save("reopened-undo");
  assert.deepEqual(undone.clips, reopened.clips);
  assert.equal(JSON.stringify(undone), JSON.stringify(reopened));
  console.log("PASS: reopened project, scrub, insert with a derived ID, undo");
  assert.deepEqual(errors, []);
  console.log(
    "PASS: JSON, RON, constraints, maps, cancel, preview, fractional keys, undo/redo, export/reopen, edit",
  );
} finally {
  await browser?.close();
  await server.close();
}
