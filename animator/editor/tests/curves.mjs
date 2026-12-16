import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/curves.mjs <capture-dir>");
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
  for (const fractional of [false, true]) {
    const page = await browser.newPage({
      viewport: fractional
        ? { width: 1440, height: 900 }
        : { width: 1280, height: 720 },
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const button = (name) => page.getByRole("button", { name, exact: true });
    const channel = (name) =>
      page.locator(".curveChannels button").filter({ hasText: name });
    const mode = page.getByLabel("Outgoing interpolation");
    const input = (name) => page.getByRole("spinbutton", { name, exact: true });
    const set = async (name, value) => {
      await input(name).fill(String(value));
      await input(name).press("Enter");
    };
    const prefix = `${dir}/${fractional ? "rig" : "orbit"}`;
    const shot = (label) => page.screenshot({ path: `${prefix}-${label}.png` });
    const save = async (label) => {
      const download = page.waitForEvent("download");
      await button("Save JSON").click();
      const file = `${prefix}-${label}.json`;
      await (await download).saveAs(file);
      return JSON.parse(await readFile(file, "utf8"));
    };
    await page.goto(server.resolvedUrls.local[0]);
    await page.locator(".stage canvas").waitFor();
    const track = (doc) =>
      doc.clips[0].transform_tracks.find(
        (t) => t.node === (fractional ? "arm" : "upper_arm.R"),
      );
    if (fractional) {
      const rig = JSON.parse(
        await readFile("../crates/schema/tests/fixtures/rig_v1.json", "utf8"),
      );
      rig.constraints = [];
      track(rig).translation = [
        {
          time_s: 0.2,
          value: { x: 1, y: 5 },
          interpolation: { mode: "linear" },
        },
        {
          time_s: 0.8,
          value: { x: 9, y: 1 },
          interpolation: { mode: "linear" },
        },
      ];
      const picker = page.waitForEvent("filechooser");
      await button("Open").click();
      await (
        await picker
      ).setFiles({
        name: "rig.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(rig)),
      });
    }
    await page
      .locator(".tree")
      .getByText(fractional ? "Arm" : "Upper arm.R", { exact: true })
      .click();
    await button("Graph").click();
    const base = await save("base");
    const expected = structuredClone(base);
    const rotation = track(expected).rotation;
    const paths = page.locator(".graph path[data-mode]");
    assert.deepEqual(
      await paths.evaluateAll((nodes) =>
        nodes.map((n) => n.getAttribute("data-mode")),
      ),
      rotation.slice(0, -1).map((k) => k.interpolation.mode),
    );
    await button(`Rotation key at ${fractional ? 0.8 : 0}s`).click();
    await shot("rotation");
    if (!fractional) {
      await channel("Position X").click();
      await page.getByText(/No Position X keys/).waitFor();
      assert.equal(await mode.count(), 0);
      await channel("Rotation").click();
      await mode.selectOption("linear");
      rotation[0].interpolation = { mode: "linear" };
      assert.deepEqual(await save("linear"), expected);
      await mode.selectOption("cubic_bezier");
      const before = await save("before");
      const handle = page.locator(".easeHandle").first();
      const box = await handle.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x - 70, box.y - 66, { steps: 10 });
      assert.match(await page.locator("footer").innerText(), /r2\b/);
      await page.mouse.up();
      assert.match(await page.locator("footer").innerText(), /r3\b/);
      const after = await save("drag");
      const curve = track(after).rotation[0].interpolation;
      assert.equal(curve.control1.x, 0);
      assert(curve.control1.y > 1);
      const dragged = structuredClone(before);
      track(dragged).rotation[0].interpolation.control1 = curve.control1;
      assert.deepEqual(after, dragged);
      await shot("drag");
      await button("Undo").click();
      assert.deepEqual(await save("undo"), before);
      await button("Redo").click();
      assert.deepEqual(await save("redo"), after);
      await button("Rotation key at 2s").click();
      assert.equal(await mode.count(), 0);
      await button("Animate").click();
      await button("Insert Scale key").click();
      await button("Graph").click();
      await channel("Scale X").click();
      assert.equal(await page.locator(".curveKey").count(), 1);
      assert.equal(await mode.count(), 0);
    } else {
      assert.equal(await page.locator(".exactTime").innerText(), "0.8s");
      assert.match(await paths.nth(0).getAttribute("d"), /H40 V/);
      assert.match(await paths.nth(1).getAttribute("d"), /L80 /);
      const cubic = await paths.nth(2).getAttribute("d");
      const controls = cubic.split("C")[1].split(" ").map(Number);
      assert.deepEqual(
        controls.map((n) => Number(n.toFixed(5))),
        [85, 96.25, 85, 62.5, 100, 62.5],
      );
      await mode.selectOption("stepped");
      rotation[2].interpolation = { mode: "stepped" };
      await channel("Scale Y").click();
      await button("Scale Y key at 0s").click();
      await mode.selectOption("stepped");
      track(expected).scale[0].interpolation = { mode: "stepped" };
      await channel("Scale X").click();
      assert.equal(await mode.inputValue(), "stepped");
      await channel("Position Y").click();
      await button("Position Y key at 0.2s").click();
      await mode.selectOption("cubic_bezier");
      await set("Control 2 X", 2);
      assert.equal(await input("Control 2 X").inputValue(), "1");
      await set("Control 1 X", 0.25);
      await set("Control 2 X", 0.75);
      await set("Control 1 Y", 1.5);
      await set("Control 2 Y", 1.5);
      track(expected).translation[0].interpolation = {
        mode: "cubic_bezier",
        control1: { x: 0.25, y: 1.5 },
        control2: { x: 0.75, y: 1.5 },
      };
      assert.deepEqual(await save("edited"), expected);
      await shot("overshoot");
      await channel("Position X").click();
      await page.locator(".curvePlot").click();
      // Symmetric x controls: s=.5, eased y=1.25, including the paired axis.
      assert.equal(await input("Position X").inputValue(), "11");
      assert.equal(await input("Position Y").inputValue(), "0");
      await shot("midpoint");
      await button("Undo").click();
      assert.notEqual(await input("Position X").inputValue(), "11");
      await button("Redo").click();
      assert.equal(await input("Position X").inputValue(), "11");
      assert.deepEqual(await save("redo"), expected);
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log(prefix, "passed");
  }
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
