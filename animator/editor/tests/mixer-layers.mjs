// Editor animation layer stack: order, weight, mask, visibility, persistence.
//
//   node tests/mixer-layers.mjs <capture-dir>
//
// Starts the built editor on loopback with Vite preview and drives it with the
// cached Chromium named by CHROMIUM_PATH. Every comparison is a byte comparison
// of the stage canvas PNG; no image is inspected by eye.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/mixer-layers.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

const document = JSON.parse(
  await readFile(new URL("../demo/orbit.json", import.meta.url)),
);
// Each clip animates the root rotation only; a head-only mask excludes it.
const makeClip = (id, values) => ({
  ...document.clips[0],
  id,
  name: id,
  looping: false,
  transform_tracks: [
    {
      ...document.clips[0].transform_tracks[0],
      rotation: values.map((value, time_s) => ({
        value,
        time_s,
        interpolation: { mode: "linear" },
      })),
    },
  ],
});
document.clips = [
  makeClip("A", [0.25, 0.25]),
  makeClip("B", [0.75, 0.5]),
  makeClip("C", [1.1, 1.1]),
];
document.masks = [
  { id: "head", name: "Head", nodes: ["head"], slots: [], invert: false },
];
const file = `${dir}/layers.json`;
await writeFile(file, JSON.stringify(document));
const key = `avengine.animator.mix.${file.split("/").pop()}`;

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const combo = (name) => page.getByRole("combobox", { name, exact: true });
  const layer = (index) => ({
    clip: combo(`Layer ${index} clip`),
    mode: combo(`Layer ${index} mode`),
    weight: page.getByRole("slider", { name: `Layer ${index} weight`, exact: true }),
    offset: page.getByRole("spinbutton", { name: `Layer ${index} offset`, exact: true }),
    mask: combo(`Layer ${index} mask`),
    visible: page.getByRole("button", { name: `Layer ${index} visible`, exact: true }),
  });
  const stage = page.locator(".stage canvas");
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  async function capture(name) {
    await settle();
    await page.screenshot({ path: `${dir}/1280x720-${name}.png` });
    return stage.screenshot({ path: `${dir}/${name}-pose.png` });
  }
  async function open() {
    const picker = page.waitForEvent("filechooser");
    await button("Open").click();
    await (await picker).setFiles(file);
    await stage.waitFor();
    await combo("Clip").locator('option[value="C"]').waitFor({ state: "attached" });
  }
  async function stored() {
    return page.evaluate((name) => localStorage.getItem(name), key);
  }
  const preview_ = () => button("Preview").click();

  await page.goto(server.resolvedUrls.local[0]);
  await stage.waitFor();
  await open();
  await combo("Clip").selectOption("A");
  await preview_();

  // Solo captures of each clip, with no mixed layers.
  const soloA = await capture("solo-a");
  await combo("Clip").selectOption("B");
  const soloB = await capture("solo-b");
  await combo("Clip").selectOption("C");
  const soloC = await capture("solo-c");
  await combo("Clip").selectOption("A");
  assert(!soloA.equals(soloB) && !soloB.equals(soloC) && !soloA.equals(soloC));

  // Override at unit weight equals that clip alone; later layers win.
  await button("Add layer").click();
  assert.equal(await layer(1).clip.inputValue(), "B");
  await layer(1).weight.fill("1");
  await layer(1).mode.selectOption("override");
  assert.equal((await capture("layer-b")).toString("base64"), soloB.toString("base64"));
  await button("Add layer").click();
  assert.equal(await layer(2).clip.inputValue(), "C");
  await layer(2).weight.fill("1");
  await layer(2).mode.selectOption("override");
  const stacked = await capture("stack-c-last");
  assert.ok(stacked.equals(soloC), "topmost override layer contributes last");

  // Reorder: moving C above B makes B the topmost layer.
  await button("Move layer 2 up").click();
  assert.equal(await layer(1).clip.inputValue(), "C");
  assert.ok((await capture("stack-b-last")).equals(soloB), "order changes the result");
  await button("Move layer 1 down").click();
  assert.ok((await capture("stack-c-last-again")).equals(stacked));

  // Visibility: hiding the winning layer restores the pose underneath, and
  // showing it again restores the exact previous result.
  await layer(2).visible.click();
  assert.ok((await capture("hidden-c")).equals(soloB), "hidden layer restores the pose below");
  await layer(2).visible.click();
  assert.ok((await capture("shown-c")).equals(stacked), "visible again restores the stack");
  const persistedStack = await stored();
  assert.match(persistedStack, /"version":2/);

  // A layer mask keeps the primary pose on the excluded root channel.
  await button("Remove layer 2").click();
  await button("Remove layer 1").click();
  await page.getByText(/Primary clip alone/).waitFor();
  await button("Add layer").click();
  await layer(1).weight.fill("1");
  await layer(1).mode.selectOption("override");
  await layer(1).mask.selectOption("head");
  assert.ok((await capture("masked")).equals(soloA), "mask excludes the only keyed channel");
  await layer(1).mask.selectOption("");
  assert.ok((await capture("unmasked")).equals(soloB));

  // The stack survives a document edit and its undo.
  await button("Animate").click();
  const rotation = page.getByRole("spinbutton", { name: "Rotation" });
  const original = await rotation.inputValue();
  await rotation.fill("0.33");
  await rotation.blur();
  await button("Undo").click();
  assert.equal(await rotation.inputValue(), original);
  await preview_();
  assert.equal(await layer(1).clip.inputValue(), "B");
  assert.equal(await layer(1).weight.inputValue(), "1");
  assert.equal(await layer(1).mask.inputValue(), "");

  // Save and reopen: order, weight, offset, mask and visibility come back and
  // sample the same pose.
  await button("Add layer").click();
  await layer(2).clip.selectOption("C");
  await layer(2).weight.fill("0.25");
  await layer(2).offset.fill("0.5");
  await layer(2).mask.selectOption("head");
  await layer(2).visible.click();
  const saved = await capture("saved-stack");
  const before = await stored();
  await page.reload();
  await stage.waitFor();
  await open();
  await combo("Clip").selectOption("A");
  await preview_();
  assert.equal(await layer(1).clip.inputValue(), "B");
  assert.equal(await layer(1).weight.inputValue(), "1");
  assert.equal(await layer(2).clip.inputValue(), "C");
  assert.equal(await layer(2).weight.inputValue(), "0.25");
  assert.equal(await layer(2).offset.inputValue(), "0.5");
  assert.equal(await layer(2).mask.inputValue(), "head");
  assert.equal(await layer(2).visible.getAttribute("aria-pressed"), "false");
  assert.ok((await capture("reopened-stack")).equals(saved), "reopened stack samples the same pose");
  assert.equal(await stored(), before);

  // A browser entry from the single-second-clip editor opens as one layer.
  await page.evaluate(
    ([name, value]) => localStorage.setItem(name, value),
    [key, JSON.stringify({ second: "C", mode: "additive", weight: 0.25, offset: 0.5, mask: "head" })],
  );
  await page.reload();
  await stage.waitFor();
  await open();
  await preview_();
  assert.equal(await layer(1).clip.inputValue(), "C");
  assert.equal(await layer(1).mode.inputValue(), "additive");
  assert.equal(await layer(1).weight.inputValue(), "0.25");
  assert.equal(await layer(1).offset.inputValue(), "0.5");
  assert.equal(await layer(1).mask.inputValue(), "head");

  // A layer whose clip no longer exists is dropped, not sampled.
  await page.evaluate(
    ([name, value]) => localStorage.setItem(name, value),
    [key, JSON.stringify({ version: 2, layers: [{ clip: "ghost", weight: 1, mode: "override", offset: 0, mask: "", enabled: true }] })],
  );
  await page.reload();
  await stage.waitFor();
  await open();
  await preview_();
  await page.getByText(/Primary clip alone/).waitFor();

  assert.deepEqual(errors, []);
  console.log(
    "PASS layer order, weights, masks, visibility, undo, save/reopen, legacy migration and pruning",
  );
} finally {
  await browser?.close();
  await server.close();
}
