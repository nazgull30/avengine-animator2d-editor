// Real Chromium acceptance for the procedural motion-variants dialog.
//
//   npm --prefix animator/editor run build
//   NODE_PATH=<playwright-core node_modules> CHROMIUM_PATH=<chromium> \
//     node animator/editor/tests/motion-variants-ui.mjs <capture-dir>
//
// Drives the editor controls: preview two deterministic variants, compare
// their sampled channels, bake one interval as a single revision, keep the
// keys outside the interval, undo once, and refuse a bake that touches a locked
// key.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const dir = process.argv[2];
assert(dir, "Usage: node tests/motion-variants-ui.mjs <capture-dir>");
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
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByLabel(name, { exact: true });
  const dialog = page.locator("dialog.variantsDialog");
  async function save(name) {
    const pending = page.waitForEvent("download");
    await button("Save JSON").click();
    const path = `${dir}/${name}.json`;
    await (await pending).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  }
  const trackOf = (doc) =>
    doc.clips
      .find((clip) => clip.id === "wave")
      .transform_tracks.find((track) => track.node === "upper_arm.R");
  const outside = (track, strict) =>
    Object.fromEntries(
      Object.entries(track)
        .filter(([channel]) => channel !== "node")
        .map(([channel, keys]) => [
          channel,
          keys.filter((key) =>
            strict ? key.time_s < 0.5 || key.time_s > 1.5 : key.time_s >= 0.5 && key.time_s <= 1.5,
          ),
        ]),
    );
  async function configure() {
    await button("Motion variants").click();
    await dialog.waitFor();
    await field("Seed").fill("7");
    await field("Variant count").fill("2");
    await field("Key interval (s)").fill("0.5");
    await field("Sample count").fill("21");
    await field("Channel joint").selectOption("upper_arm.R");
    await field("Rotation amplitude (°)").fill("20");
    await field("X amplitude (units)").fill("0.2");
    await field("Support joint").selectOption("root");
    await field("Interval start (s)").fill("0.5");
    await field("Interval end (s)").fill("1.5");
    await field("Bake fps").fill("20");
  }

  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await page.locator(".tree").getByText("Upper arm.R", { exact: true }).click();
  const original = await save("original");
  const source = trackOf(original);

  await configure();
  await button("Preview variants").click();
  await dialog.getByText(/Variant 1 vs 2/).waitFor();
  const compareText = await dialog.getByText(/Variant 1 vs 2/).innerText();
  const differences = Number(/·\s*(\d+) channel differences/.exec(compareText)?.[1]);
  assert.ok(differences > 0, `variants should differ: ${compareText}`);
  assert.match(await dialog.innerText(), /drift/);
  await page.screenshot({ path: `${dir}/1280x720-variants-compare.png` });

  await button("Bake interval").click();
  await dialog.getByText(/one undo/).waitFor();
  assert.match(await dialog.innerText(), /Baked variant 1/);
  await button("Close").click();
  await dialog.waitFor({ state: "hidden" });
  const baked = await save("baked");
  const bakedTrack = trackOf(baked);
  assert.deepEqual(outside(bakedTrack, true), outside(source, true));
  const inside = outside(bakedTrack, false);
  const authored = outside(source, false);
  assert.ok(
    Object.keys(inside).some((channel) =>
      inside[channel].some(
        (key, index) =>
          index >= authored[channel].length ||
          key.value !== authored[channel][index].value ||
          key.time_s !== authored[channel][index].time_s,
      ),
    ),
    "bake should write new sampled keys inside the interval",
  );
  assert.equal(baked.locked_keys, original.locked_keys);

  await button("Undo").click();
  const restored = await save("restored");
  assert.deepEqual(restored, original);

  // Locked keys refuse the bake and leave the document untouched.
  await button("Lock Rotation key at 0.75s").click();
  const locked = await save("locked");
  await configure();
  await button("Preview variants").click();
  await dialog.getByText(/Variant 1 vs 2/).waitFor();
  await button("Bake interval").click();
  assert.match(await dialog.locator("[role=alert]").innerText(), /locked/);
  await page.screenshot({ path: `${dir}/1280x720-variants-refused.png` });
  await button("Close").click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(await save("refused"), locked);
  await button("Unlock Rotation key at 0.75s").click();

  assert.deepEqual(errors, []);
  console.log(`motion variants UI: ${differences} sampled channel differences, checks passed`);
} finally {
  if (browser) await browser.close().catch(() => {});
  await server.close().catch(() => {});
}
