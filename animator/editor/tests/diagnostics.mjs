import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { build, preview } from "vite";
import { resolve } from "node:path";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/diagnostics.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const outDir = resolve(dir, "diagnostics-dist");
await build({ build: { outDir, emptyOutDir: false } });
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
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
  });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog", { name: "Motion analysis" });
  const field = (name) => dialog.getByLabel(name);
  const run = () => button("Run analysis").click();
  const open = () => button("Analyze").click();
  const capture = (name) =>
    page.screenshot({ path: `${dir}/1280x720-${name}.png` });
  const gap = button("forearm.R · loop gap at 2s");
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await capture("orbit");
  await button("Analyze").press("Space");
  await gap.waitFor();
  assert.match(await gap.innerText(), /Local 0 \/ 0 \/ 0/);
  assert.equal(await dialog.locator("tbody tr").count(), 12);
  const issues = dialog.getByRole("region", { name: "Motion issues" });
  const filter = field("Filter by issue type");
  assert.equal(await issues.count(), 0);
  await dialog.getByText("Issue thresholds", { exact: true }).click();
  await field("Floor Y").fill("10000");
  await run();
  await dialog.getByText(/choose at least one floor joint/).waitFor();
  const floorJoint = dialog.getByRole("group", { name: "Floor joints" })
    .getByRole("checkbox", { name: "forearm.R", exact: true });
  await floorJoint.check();
  await field("Rotation speed").fill("1");
  await field("Speed (u/s)").fill("0");
  await run();
  await filter.selectOption("ground_penetration");
  assert.equal(await issues.locator(".issueJump").count(), 1);
  assert.match(await issues.innerText(), /forearm\.R/);
  await filter.selectOption("speed_spike");
  assert.match(await issues.innerText(), /\/ 0 u\/s/);
  await filter.selectOption("rotation_spike");
  assert.match(await issues.innerText(), /\/ 1 °\/s/);
  await capture("thresholds");
  // Floor Y is a signed world Y coordinate: a negative floor below every joint
  // is a valid request that finds no penetration, not a rejected threshold.
  // Editing invalidates the report and resets its issue filter.
  await field("Floor Y").fill("-10000");
  await run();
  await filter.selectOption("ground_penetration");
  await issues.getByText("No matching issues in these results.").waitFor();
  assert.equal(await issues.locator(".issueJump").count(), 0);
  await capture("negative-floor");
  await field("Floor Y").fill("10000");
  await run();
  await filter.selectOption("ground_penetration");
  assert.equal(await issues.locator(".issueJump").count(), 1);
  assert.match(await issues.innerText(), /forearm\.R/);
  await capture("floor-recovery");
  await field("Rotation speed").fill("-1");
  assert.equal(await issues.count(), 0);
  await run();
  await dialog.getByRole("alert").waitFor();
  await field("Rotation speed").fill("");
  await field("Speed (u/s)").fill("");
  await field("Floor Y").fill("");
  await floorJoint.uncheck();
  await dialog.getByText("Issue thresholds", { exact: true }).click();
  await field("Samples").fill("2");
  await run();
  assert(await dialog.getByRole("alert").isVisible());
  assert.equal(await dialog.locator("table").count(), 0);
  await field("Samples").fill("8");
  await field("Joint for checks").selectOption("forearm.R");
  await field("Contact slide").check();
  await field("Start (s)").fill("0.24");
  await field("End (s)").fill("0.22");
  await run();
  await dialog.getByText(/must precede/).waitFor();
  await field("End (s)").fill("0.26");
  await field("Slide threshold").fill("0.01");
  await field("Local rotation limits").check();
  await field("Min (°)").fill("100");
  await field("Max (°)").fill("90");
  await run();
  await dialog.getByText(/cannot exceed/).waitFor();
  await field("Min (°)").fill("0");
  await run();
  await dialog.getByText(/10 evaluations/).waitFor();
  const slide = button("forearm.R · slide at 0.26s");
  assert.match(await slide.innerText(), /Exceeded/);
  assert.match(
    await dialog
      .getByRole("button", { name: /forearm.R · rotation/ })
      .innerText(),
    /Outside by 27°/,
  );
  await capture("violations");
  const finding = issues.getByTitle("Jump to forearm.R at 0.26 s · error");
  assert.match(await finding.innerText(), /F6/);
  await finding.click();
  assert.equal(await page.locator(".identity small").innerText(), "forearm.R");
  assert.equal(await page.locator(".exactTime").innerText(), "0.26s");
  await capture("seek");
  assert.match(await page.locator("footer").innerText(), /\br0\b/);
  await open();
  await slide.click();
  assert.equal(await page.locator(".exactTime").innerText(), "0.26s");
  await open();
  await dialog.getByRole("button", { name: /forearm.R · rotation/ }).click();
  assert.equal(await page.locator(".exactTime").innerText(), `${4 / 7}s`);
  console.log(
    "Orbit: 12 joints, rejected samples/interval/limits, slide at 0.26s, rotation outside by 27°",
  );
  await button("First frame").click();
  const rotation = page.getByRole("spinbutton", { name: "Rotation" });
  await rotation.fill("42");
  await rotation.press("Enter");
  await open();
  assert.match(await gap.innerText(), /Local 0 \/ 50 \/ 0/);
  assert.equal(await dialog.locator(".motionCheck").count(), 0);
  assert.equal(await issues.count(), 0);
  await gap.scrollIntoViewIfNeeded();
  await capture("gap");
  await gap.click();
  assert.equal(
    await page.getByRole("slider").getAttribute("aria-valuenow"),
    "48",
  );
  await button("Undo").click();
  await open();
  assert.match(await gap.innerText(), /Local 0 \/ 0 \/ 0/);
  await page.keyboard.press("Escape");
  await button("Redo").click();
  await button("First frame").click();
  assert.equal(await rotation.inputValue(), "42");
  await button("Undo").click();
  assert.equal(await rotation.inputValue(), "92");
  await open();
  await page.keyboard.press("Escape");
  console.log("50° loop gap, endpoint jump, undo, analysis, redo, undo passed");
  const doc = JSON.parse(await readFile("demo/orbit.json", "utf8"));
  doc.clips[0].transform_tracks
    .find((t) => t.node === "forearm.R")
    .rotation.at(-1).value += Math.PI / 2;
  doc.clips.push({ ...doc.clips[0], id: "once", name: "Once", looping: false });
  const picker = page.waitForEvent("filechooser");
  await button("Open").click();
  await (
    await picker
  ).setFiles({
    name: "gap.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(doc)),
  });
  await page
    .locator('select[aria-label="Clip"] option[value="once"]')
    .waitFor({ state: "attached" });
  await open();
  assert.match(await gap.innerText(), /Local 0 \/ 90 \/ 0/);
  await button("Close analysis").click();
  await page.getByLabel("Clip", { exact: true }).selectOption("once");
  await open();
  assert.equal(await dialog.getByText("Not looping").count(), 12);
  assert.equal(await gap.count(), 0);
  await dialog.getByRole("button", { name: /forearm.R · peak speed/ }).click();
  assert.equal(await page.locator(".identity small").innerText(), "forearm.R");
  assert.deepEqual(errors, []);
  console.log(
    "Replacement: 90° authored gap; clip switch: 12 non-loop rows and peak navigation passed",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
