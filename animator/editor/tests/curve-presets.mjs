import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/curve-presets.mjs <capture-dir>");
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
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const group = page.getByRole("group", { name: "Curve presets" });
  const mode = page.getByLabel("Outgoing interpolation");
  const save = async (label) => {
    const download = page.waitForEvent("download");
    await button("Save JSON").click();
    const file = `${dir}/${label}.json`;
    await (await download).saveAs(file);
    return JSON.parse(await readFile(file, "utf8"));
  };
  const key = (doc) => doc.clips[0].transform_tracks.find(
    (t) => t.node === "upper_arm.R",
  ).rotation[0];
  const select = async () => {
    await page.locator(".tree").getByText("Upper arm.R", { exact: true }).click();
    await button("Graph").click();
    await button("Rotation").click();
    await button("Rotation key at 0s").click();
  };
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await select();
  await mode.selectOption("stepped");
  const before = await save("before");
  const names = ["Ease In", "Ease Out", "Ease In Out", "Smooth", "Snappy", "Subtle Overshoot"];
  assert.equal(await group.locator("button svg path").count(), names.length);
  for (const name of names) assert.equal(await button(name).getAttribute("title"), name);
  const preset = button("Subtle Overshoot");
  await preset.focus();
  await page.keyboard.press("Enter");
  assert.equal(await preset.getAttribute("aria-pressed"), "true");
  assert.equal(await mode.inputValue(), "cubic_bezier");
  const expected = structuredClone(before);
  key(expected).interpolation = {
    mode: "cubic_bezier",
    control1: { x: 0.3, y: 0.8 },
    control2: { x: 0.48, y: 1.28 },
  };
  assert.deepEqual(await save("preset"), expected);
  await preset.click();
  await button("Undo").click();
  assert.deepEqual(await save("undo"), before);
  await button("Redo").click();
  assert.deepEqual(await save("redo"), expected);
  await page.setViewportSize({ width: 1024, height: 720 });
  await page.screenshot({ path: `${dir}/narrow.png` });
  const x = page.getByRole("spinbutton", { name: "Control 1 X" });
  await x.fill("0.300001");
  await x.press("Enter");
  await group.getByText("Custom").waitFor();
  assert.equal(await group.locator('[aria-pressed="true"]').count(), 0);
  key(expected).interpolation.control1.x = 0.300001;
  assert.deepEqual(await save("custom"), expected);
  await page.screenshot({ path: `${dir}/custom.png` });
  await button("Undo").click();
  assert.equal(await preset.getAttribute("aria-pressed"), "true");
  await button("Rotation key at 2s").click();
  assert.equal(await group.locator("button:disabled").count(), names.length);
  for (const label of ["preset", "custom"]) {
    await page.reload();
    await page.locator(".stage canvas").waitFor();
    const picker = page.waitForEvent("filechooser");
    await button("Open").click();
    await (await picker).setFiles(`${dir}/${label}.json`);
    await select();
    await group.getByText(label === "preset" ? "Subtle Overshoot" : "Custom").waitFor();
    assert.deepEqual(await save(`reopened-${label}`), JSON.parse(await readFile(`${dir}/${label}.json`, "utf8")));
  }
  assert.deepEqual(errors, []);
  console.log("Curve presets passed");
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
