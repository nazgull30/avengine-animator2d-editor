import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/slotkeys.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const doc = JSON.parse(await readFile("demo/orbit.json", "utf8"));
const clip = doc.clips[0];
doc.clips.push({ ...structuredClone(clip), id: "other", name: "Other" });
clip.events.push({ time_s: 0.5, id: "beat", payload: {} });
clip.mask = "exclude";
doc.masks.push(
  {
    id: "exclude",
    name: "Exclude",
    nodes: [],
    slots: ["masked"],
    invert: true,
  },
  {
    id: "layer_mask",
    name: "Layer mask",
    nodes: ["root"],
    slots: [],
    invert: false,
  },
);
doc.layers.push(
  { ...doc.layers[0], id: "locked", locked: true },
  { ...doc.layers[0], id: "filtered", mask: "layer_mask" },
);
for (const id of ["badge", "pin", "locked", "masked", "filtered"]) {
  const layer = ["locked", "filtered"].includes(id) ? id : "body";
  doc.slots.push({
    id,
    name: id,
    bone: "root",
    layer,
    default_attachment: id === "badge" ? "dot" : null,
    draw_order: 50,
  });
  doc.skins[0].slots.push({
    slot: id,
    attachments: (id === "badge" ? ["dot", "bar"] : [`${id}.dot`]).map(
      (name) => ({
        id: name,
        name,
        pivot: { offset: { x: 0, y: 150 }, rotation_rad: 0 },
        kind:
          name === "bar"
            ? { kind: "rect", size: { x: 170, y: 44 } }
            : { kind: "circle", radius: 22 },
      }),
    ),
  });
}
clip.draw_order_tracks.push({
  slot: "pin",
  keys: [{ time_s: 0.127, draw_order: 8 }],
});
const fixture = `${dir}/fixture.json`;
await writeFile(fixture, JSON.stringify(doc));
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
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("dialog", (d) => d.accept());
  const panel = page.locator(".slotKeys");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const slot = panel.getByRole("combobox", { name: "Slot", exact: true }),
    art = panel.getByRole("combobox", { name: "Attachment", exact: true }),
    order = panel.getByLabel("Order", { exact: true });
  const open = async (path) => {
    await page.getByLabel("Project file").setInputFiles(path);
    await panel.waitFor();
  };
  async function save(name, format = "JSON") {
    const download = page.waitForEvent("download");
    await click("Save " + format);
    const path = `${dir}/${name}.${format.toLowerCase()}`;
    await (await download).saveAs(path);
    return format === "JSON" ? JSON.parse(await readFile(path, "utf8")) : path;
  }
  async function capture(name) {
    await panel.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.evaluate(
      () =>
        new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(() => r())),
        ),
    );
    await page.screenshot({ path: `${dir}/${name}.png` });
    return page
      .locator(".stage canvas")
      .screenshot({ path: `${dir}/${name}-canvas.png` });
  }
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await open(fixture);
  const base = await save("base");
  for (const id of ["masked", "locked", "filtered"]) {
    await slot.selectOption(id);
    assert(await button("Add attachment key").isDisabled());
    assert(await button("Add order key").isDisabled());
  }
  await slot.selectOption("badge");
  for (let i = 0; i < 3; i++) await click("Next frame");
  const original = await capture("before");
  await art.selectOption("bar");
  await click("Add attachment key");
  const bar = await capture("bar");
  assert(!bar.equals(original));
  await order.fill("-100");
  await click("Add order key");
  const behind = await capture("behind");
  assert(!behind.equals(bar));
  await click("Undo");
  assert((await capture("undo")).equals(bar));
  await click("Redo");
  assert((await capture("redo")).equals(behind));
  await order.fill("-99");
  await click("Change order key");
  await art.selectOption("");
  await click("Change attachment key");
  assert(!(await capture("hide")).equals(behind));
  await click("Undo");
  assert.equal(await art.inputValue(), "bar");
  await slot.selectOption("pin");
  await panel.locator(".slotKeyRow button").first().click();
  await slot.selectOption("badge");
  await art.selectOption("");
  await click("Add attachment key");
  await click("Previous frame");
  assert.equal(await art.inputValue(), "dot");
  assert.equal(await order.inputValue(), "50");
  await click("Next frame");
  assert.equal(await art.inputValue(), "bar");
  assert.equal(await order.inputValue(), "-99");
  await click("Next frame");
  assert.equal(await art.inputValue(), "");
  await panel.locator(".slotKeyRow button").first().click();
  assert((await capture("seek")).equals(behind));
  const edited = await save("edited");
  const expected = structuredClone(base);
  expected.clips[0].attachment_tracks.push({
    slot: "badge",
    keys: [
      { time_s: 0.125, attachment: "bar" },
      { time_s: 0.127, attachment: null },
    ],
  });
  expected.clips[0].draw_order_tracks.push({
    slot: "badge",
    keys: [{ time_s: 0.125, draw_order: -99 }],
  });
  assert.deepEqual(edited, expected);
  const ron = await save("edited", "RON");
  await click("Delete attachment key at 0.127s");
  await click("Delete attachment key at 0.125s");
  await click("Delete order key at 0.125s");
  assert.deepEqual(await save("removed"), base);
  await open(ron);
  await button("Delete attachment key at 0.127s").waitFor();
  assert.deepEqual(await save("reopened"), expected);
  await panel.locator(".slotKeyRow button").first().click();
  assert((await capture("reopened")).equals(behind));
  assert.deepEqual(errors, []);
  console.log(
    "PASS: masks, locks, stepped attachment/hide and order, exact seek, pixels, undo/redo, preservation, deletion and RON reopen",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
