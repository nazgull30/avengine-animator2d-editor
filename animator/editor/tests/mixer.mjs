import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/mixer.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const doc = JSON.parse(
  await readFile(new URL("../demo/orbit.json", import.meta.url)),
);
// At 1 s the second clip is exactly the midpoint of the two start poses.
const makeClip = (id, values) => ({
  ...doc.clips[0],
  id,
  name: id,
  looping: false,
  transform_tracks: [
    {
      ...doc.clips[0].transform_tracks[0],
      rotation: values.map((value, time_s) => ({
        value,
        time_s,
        interpolation: { mode: "linear" },
      })),
    },
  ],
});
doc.clips = [makeClip("A", [0.25, 0.25]), makeClip("B", [0.75, 0.5])];
doc.masks = [
  { id: "head", name: "Head", nodes: ["head"], slots: [], invert: false },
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
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
  });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) =>
    page.getByRole(
      {
        Frame: "slider",
        "Layer 1 weight": "slider",
        "Layer 1 offset": "spinbutton",
      }[name] ?? "combobox",
      { name, exact: true },
    );
  const open = async () => {
    const picker = page.waitForEvent("filechooser");
    await button("Open").click();
    await (
      await picker
    ).setFiles({
      name: "pair.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(doc)),
    });
    await page.locator(".tree").waitFor();
    await field("Clip")
      .locator('option[value="B"]')
      .waitFor({ state: "attached" });
  };
  const exported = async () => {
    const download = page.waitForEvent("download");
    await button("Save JSON").click();
    return readFile(await (await download).path(), "utf8");
  };
  const capture = async (name) => {
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await page.screenshot({ path: `${dir}/${name}.png` });
    return page
      .locator(".stage canvas")
      .screenshot({ path: `${dir}/${name}-pose.png` });
  };
  const weight = (value) => field("Layer 1 weight").fill(String(value));
  await page.goto(server.resolvedUrls.local[0]);
  await button("Preview").click();
  await page.getByText(/Mixing needs two clips/).waitFor();
  await capture("empty");
  await button("Animate").click();
  await open();
  const before = await exported();
  const rotation = page.getByRole("spinbutton", { name: "Rotation" });
  const original = await rotation.inputValue();
  await capture("animate");
  await button("Preview").click();
  const a = await capture("solo-a");
  await field("Clip").selectOption("B");
  const b = await capture("solo-b");
  assert(!a.equals(b));
  const ruler = field("Frame");
  const box = await ruler.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + 8);
  const mid = await capture("solo-mid");
  assert(!mid.equals(a) && !mid.equals(b));
  await field("Clip").selectOption("A");
  await button("Add layer").click();
  assert.equal(await field("Layer 1 clip").inputValue(), "B");
  await field("Layer 1 mode").selectOption("crossfade");
  assert(mid.equals(await capture("half")), "crossfade midpoint");
  await weight(0);
  assert(a.equals(await capture("zero")), "crossfade start");
  await weight(1);
  assert(b.equals(await capture("one")), "crossfade end");
  await field("Layer 1 offset").fill("1");
  assert(mid.equals(await capture("offset")), "second clock");
  await field("Layer 1 offset").fill("0");
  await field("Layer 1 mode").selectOption("override");
  assert(b.equals(await capture("override")));
  await field("Layer 1 mode").selectOption("additive");
  const add = await capture("additive");
  assert(!add.equals(a) && !add.equals(b));
  await field("Layer 1 mask").selectOption("head");
  assert(a.equals(await capture("masked")), "excluded root retains A");
  await field("Layer 1 mask").selectOption("");
  await field("Layer 1 mode").selectOption("crossfade");
  await page.mouse.click(box.x + box.width / 2, box.y + 8);
  assert(mid.equals(await capture("scrub")));
  await button("First frame").click();
  await button("Play").click();
  await page.waitForFunction(
    () => Number(document.querySelector(".ruler").ariaValueNow) >= 3,
  );
  await button("Pause").click();
  assert(!b.equals(await capture("played")));
  await button("First frame").click();
  await button("Animate").click();
  await capture("returned");
  assert.equal(await rotation.inputValue(), original);
  assert.equal(await field("Clip").inputValue(), "A");
  assert.equal(await ruler.getAttribute("aria-valuenow"), "0");
  assert.match(await page.locator("footer").innerText(), /In memory.*r0/s);
  assert.equal(await exported(), before);
  await button("Preview").click();
  assert.equal(await field("Layer 1 clip").inputValue(), "B");
  assert.equal(await field("Layer 1 mode").inputValue(), "crossfade");
  await open();
  await button("Preview").click();
  assert.equal(await field("Layer 1 clip").inputValue(), "B", "reopened project restores the layer");
  assert.deepEqual(errors, []);
  console.log(
    "PASS mixer endpoints, midpoint, offset, modes, mask, scrub/play, clean return, export and reopen",
  );
} finally {
  await browser?.close();
  await server.close();
}
