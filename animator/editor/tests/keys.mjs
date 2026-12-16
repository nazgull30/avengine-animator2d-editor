import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/keys.mjs <capture-dir>");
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
      viewport: { width: 1280, height: 720 },
    });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const name = fractional ? "rig" : "orbit";
    const id = fractional ? "arm" : "upper_arm.R";
    const from = fractional ? 0.8 : 0.75;
    const end = fractional ? 24 : 48;
    const target = fractional ? 15 : 21;
    const button = (name) => page.getByRole("button", { name, exact: true });
    const key = (t) => button(`Rotation key at ${t}s`);
    const footer = () => page.locator("footer").innerText();
    const shot = (label) =>
      page.screenshot({ path: `${dir}/${name}-${label}.png` });
    const save = async (label) => {
      const pending = page.waitForEvent("download");
      await button("Save JSON").click();
      const file = `${dir}/${name}-${label}.json`;
      await (await pending).saveAs(file);
      return JSON.parse(await readFile(file, "utf8"));
    };
    await page.goto(server.resolvedUrls.local[0]);
    await page.locator(".stage canvas").waitFor();
    if (fractional) {
      const picker = page.waitForEvent("filechooser");
      await button("Open").click();
      const rig = JSON.parse(
        await readFile("../crates/schema/tests/fixtures/rig_v1.json", "utf8"),
      );
      rig.constraints = [];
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
    const base = await save("base");
    const track = (doc) =>
      doc.clips[0].transform_tracks.find((t) => t.node === id);
    await key(from).click();
    assert.equal(await key(from).getAttribute("aria-pressed"), "true");
    await shot("selected");
    const drag = async (frame) => {
      const box = await key(from).boundingBox();
      const lane = await page.getByRole("slider").boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(
        lane.x + (lane.width * frame) / end,
        box.y + box.height / 2,
        { steps: 5 },
      );
      await page.mouse.up();
    };
    await drag(24);
    assert.match(
      await page.getByRole("alert").innerText(),
      /already at frame 24/,
    );
    assert.match(await footer(), /r0\b/);
    await shot("collision");
    await drag(target);
    assert.match(await footer(), /Unsaved changes.*r1/s);
    assert(
      await key(target / 24).evaluate((el) => el === document.activeElement),
    );
    await shot("moved");
    const moved = structuredClone(base);
    track(moved).rotation.find((k) => k.time_s === from).time_s = target / 24;
    assert.deepEqual(await save("moved"), moved);
    await button("Undo").click();
    assert.deepEqual(await save("undo"), base);
    await button("Redo").click();
    assert.deepEqual(await save("redo"), moved);
    await button("Undo").click();
    await key(from).press("Enter");
    await button("Insert Scale key").press("Enter");
    const inserted = await save("insert");
    const added = track(inserted).scale.find((k) => k.time_s === from);
    assert(added);
    assert.equal(added.interpolation.mode, "stepped");
    assert.equal(+added.value.x.toFixed(4), fractional ? 1.08 : 1);
    const expected = structuredClone(base);
    track(expected).scale.push(added);
    track(expected).scale.sort((a, b) => a.time_s - b.time_s);
    assert.deepEqual(inserted, expected);
    await shot("insert");
    await button(`Scale key at ${from}s`).press("Delete");
    assert.deepEqual(await save("delete"), base);
    await button("Insert Position key").click();
    assert.equal(
      await button(`Position key at ${from}s`).getAttribute("aria-pressed"),
      "true",
    );
    await button("Delete Position key").click();
    assert.deepEqual(await save("position-removed"), base);
    await key(from).press("Shift+ArrowLeft");
    const previous = (Math.ceil(from * 24) - 1) / 24;
    assert.equal(await key(previous).getAttribute("aria-pressed"), "true");
    await page.keyboard.press("Shift+ArrowRight");
    assert.equal(
      await key(Math.ceil(from * 24) / 24).getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(await page.locator(".identity small").innerText(), id);
    assert.deepEqual(errors, []);
    console.log(
      name,
      "collision, drag, history, insert, delete, keyboard, full exports passed",
    );
    await page.close();
  }
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
