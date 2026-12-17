import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const [, , dir, outDir = "dist"] = process.argv;
assert(dir, "Usage: node tests/curve-group.mjs <capture-dir> [vite-outDir]");
await mkdir(dir, { recursive: true });
const server = await preview({ build: { outDir }, preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const button = name => page.getByRole("button", { name, exact: true });
  const key = (name, time) => button(`${name} key at ${time}s`);
  const joint = name => page.locator(".tree").getByText(name, { exact: true }).click();
  const channel = name => page.locator(".curveChannels button").filter({ hasText: name });
  const count = async n => assert.equal(await page.locator(".multiKeys strong").innerText(),
    `${n} ${n === 1 ? "key" : "keys"} selected`);
  const times = (doc, name) => doc.clips[0].transform_tracks
    .find(track => track.node === "arm")[name].map(k => Number(k.time_s.toFixed(6)));
  async function save(label) {
    const pending = page.waitForEvent("download");
    await button("Save JSON").click();
    const file = `${dir}/${label}.json`;
    await (await pending).saveAs(file);
    return JSON.parse(await readFile(file, "utf8"));
  }

  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  const rig = JSON.parse(await readFile("../crates/schema/tests/fixtures/rig_v1.json", "utf8"));
  rig.constraints = [];
  const arm = rig.clips[0].transform_tracks.find(track => track.node === "arm");
  arm.scale.splice(1, 0, { ...arm.scale[0], time_s: 0.1 }, { ...arm.scale[0], time_s: 0.4 });
  const picker = page.waitForEvent("filechooser");
  await button("Open").click();
  await (await picker).setFiles({ name: "rig.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(rig)) });
  await joint("Arm");
  await button("Graph").click();
  const base = await save("base");
  assert.deepEqual(times(base, "rotation"), [0, 0.4, 0.8, 1]);
  assert.deepEqual(times(base, "scale"), [0, 0.1, 0.4, 1]);

  // Ctrl-click selects keys across curves; the toolbar is available in Graph.
  async function pickCurves() {
    await joint("Arm");
    await channel("Rotation").click();
    await key("Rotation", 0.4).click();
    await key("Rotation", 0.8).click({ modifiers: ["Control"] });
    await channel("Scale X").click();
    await key("Scale X", 0.1).click({ modifiers: ["Control"] });
    await key("Scale X", 0.4).click({ modifiers: ["Control"] });
    await count(4);
  }
  await pickCurves();

  // Scaling from the earliest selected key halves every offset on every curve.
  await page.getByLabel("Timing factor").fill("0.5");
  await page.getByLabel("Timing factor").press("Tab");
  await button("Scale time").click();
  await count(4);
  const scaled = await save("scaled");
  assert.deepEqual(times(scaled, "rotation"), [0, 0.25, 0.45, 1]);
  assert.deepEqual(times(scaled, "scale"), [0, 0.1, 0.25, 1]);
  const offsets = (name, anchor) => times(scaled, name)
    .filter(t => t !== 0 && t !== 1).map(t => Number((t - anchor).toFixed(6)));
  assert.deepEqual(offsets("rotation", 0.1), [0.15, 0.35]);
  assert.deepEqual(offsets("scale", 0.1), [0, 0.15]);

  await button("Undo").click();
  assert.deepEqual(await save("scaled-undo"), base);
  await button("Redo").click();
  assert.deepEqual(await save("scaled-redo"), scaled);
  await button("Undo").click();
  assert.deepEqual(await save("scaled-reset"), base);

  // Dragging one selected curve key shifts the whole group by whole frames.
  await channel("Rotation").click();
  await key("Rotation", 0.4).click();
  await key("Rotation", 0.8).click({ modifiers: ["Control"] });
  await channel("Scale X").click();
  await key("Scale X", 0.4).click({ modifiers: ["Control"] });
  await count(3);
  await channel("Rotation").click();
  const plot = await page.locator(".curvePlot").boundingBox();
  const box = await key("Rotation", 0.8).boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const frame = (plot.width * (1 / 24)) / 1;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + frame * 2, y, { steps: 6 });
  await page.mouse.up();
  await count(3);
  const dragged = await save("dragged");
  const shift = 2 / 24;
  const round = values => values.map(value => Number(value.toFixed(6)));
  assert.deepEqual(times(dragged, "rotation"), round([0, 0.4 + shift, 0.8 + shift, 1]));
  assert.deepEqual(times(dragged, "scale"), round([0, 0.1, 0.4 + shift, 1]));
  await button("Undo").click();
  assert.deepEqual(await save("dragged-undo"), base);

  // A locked bone refuses the whole group edit without touching history.
  await button("Lock selected bone").click();
  const locked = await save("locked");
  assert.deepEqual(locked.locked_bones, ["arm"]);
  await pickCurves();
  await page.getByLabel("Timing factor").fill("0.5");
  await page.getByLabel("Timing factor").press("Tab");
  await button("Scale time").click();
  assert.match(await page.locator("footer [role=alert]").innerText(), /locked/);
  assert.deepEqual(await save("refused"), locked);
  await button("Unlock bone Arm").click();
  assert.deepEqual(errors, []);
  console.log("Curve editor group selection, preserved intervals, drag, scaling, lock refusal and undo passed");
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
