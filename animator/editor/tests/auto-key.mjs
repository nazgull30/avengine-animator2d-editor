import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const [outDir, evidence] = process.argv.slice(2);
assert(outDir && evidence, "node tests/auto-key.mjs <built-dir> <evidence-dir>");
await mkdir(evidence, { recursive: true });
const server = await preview({
  build: { outDir },
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByRole("spinbutton", { name, exact: true });
  const toggle = button("Auto Key");
  const edit = async (name, value) => {
    await field(name).fill(String(value));
    await field(name).press("Enter");
  };
  const save = async (label) => {
    const download = page.waitForEvent("download");
    await button("Save JSON").click();
    const file = `${evidence}/${label}.json`;
    await (await download).saveAs(file);
    return JSON.parse(await readFile(file, "utf8"));
  };
  const arm = (doc) => doc.clips[0].transform_tracks.find((t) => t.node === "arm");
  const rig = JSON.parse(await readFile("../crates/schema/tests/fixtures/rig_v1.json", "utf8"));
  rig.constraints = [];
  const time_s = 0.413;
  arm(rig).rotation[1].time_s = time_s;
  arm(rig).rotation[1].interpolation = { mode: "linear" };
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  const picker = page.waitForEvent("filechooser");
  await button("Open").click();
  await (await picker).setFiles({
    name: "auto-key.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(rig)),
  });
  await page.locator(".tree").getByText("Arm", { exact: true }).click();
  await button("Animate").click();
  assert.equal(await toggle.getAttribute("aria-pressed"), "true");
  await button("Graph").click();
  await button(`Rotation key at ${time_s}s`).click();
  const base = await save("base");
  await field("Rotation").press("Enter");
  assert.deepEqual(await save("unchanged"), base);
  await edit("Rotation", 90);
  const changed = structuredClone(base);
  arm(changed).rotation[1].value = Math.PI / 2;
  assert.deepEqual(await save("auto-existing"), changed);
  await button("Undo").click();
  await edit("Position X", 17);
  const expected = structuredClone(base);
  arm(expected).translation = [{
    time_s, value: { x: 17, y: base.skeleton.nodes.find((n) => n.id === "arm").local.translation.y },
    interpolation: { mode: "stepped" },
  }];
  assert.deepEqual(await save("auto"), expected);
  await button("Undo").click();
  assert.deepEqual(await save("undo"), base);
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-pressed"), "false");
  assert(await field("Position X").evaluate((el) => el.readOnly));
  await field("Position X").press("ArrowUp");
  await field("Position X").press("Enter");
  assert.deepEqual(await save("blocked"), base);
  await edit("Rotation", 90);
  assert.deepEqual(await save("existing"), changed);
  await button("Animate").click();
  assert.equal(await toggle.getAttribute("aria-pressed"), "false");
  assert(await toggle.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return rect.right <= innerWidth && rect.left >= 0 && el.scrollWidth <= el.clientWidth;
  }));
  await page.screenshot({ path: `${evidence}/narrow.png` });
  await button("Key Position").click();
  const keyed = await save("manual");
  assert.equal(arm(keyed).translation.length, 1);
  assert.equal(arm(keyed).translation[0].time_s, time_s);
  arm(changed).translation = structuredClone(arm(keyed).translation);
  assert.deepEqual(keyed, changed);
  await edit("Position Y", 34);
  arm(changed).translation[0].value.y = 34;
  assert.deepEqual(await save("manual-edit"), changed);
  await button("Undo").click();
  assert.deepEqual(await save("manual-undo"), keyed);
  await button("Setup").click();
  assert.equal(await toggle.count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS Auto Key: exact time, changed channels, manual key, interpolation, undo, Setup, narrow toolbar");
} finally {
  await browser?.close();
  await server.close();
}
