import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/overlays.mjs <capture-dir> [outDir]");
await mkdir(dir, { recursive: true });
const server = await preview({
  build: { outDir: process.argv[3] ?? "dist" },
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
  page.on("pageerror", (e) => errors.push(String(e)));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const onion = "Onion skin",
    trail = "Motion trail";
  const canvas = page.locator(".stage canvas");
  const shot = async (name) => {
    await page.screenshot({ path: `${dir}/${name}.png` });
    return canvas.screenshot({ path: `${dir}/${name}-canvas.png` });
  };
  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  for (const [prefix, joint] of [
    ["orbit", "Forearm.R"],
    ["ik", "Arm"],
  ]) {
    if (prefix === "ik") {
      const picker = page.waitForEvent("filechooser");
      await click("Open");
      await (
        await picker
      ).setFiles("../crates/schema/tests/fixtures/rig_v1.json");
    }
    await page.locator(".tree").getByText(joint, { exact: true }).click();
    for (const label of [onion, trail])
      assert.equal(await button(label).getAttribute("aria-pressed"), "false");
    const status = async () =>
      Promise.all(
        [".identity small", ".toolbar code", "footer"].map((s) =>
          page.locator(s).innerText(),
        ),
      );
    const before = await status();
    const off = await shot(`${prefix}-off`);
    await click(onion);
    const ghosts = await shot(`${prefix}-onion`);
    assert(!off.equals(ghosts), `${prefix}: ghosts missing`);
    await click(trail);
    const both = await shot(`${prefix}-both`);
    assert(!ghosts.equals(both), `${prefix}: trail missing`);
    assert.deepEqual(await status(), before);
    await click("Loop");
    assert(
      !both.equals(await shot(`${prefix}-no-loop`)),
      "first frame still wraps",
    );
    await click("Loop");
    await click(onion);
    assert(!off.equals(await shot(`${prefix}-trail`)));
    await click(trail);
    assert(off.equals(await shot(`${prefix}-restored`)));
    await click("Preview");
    const previewOff = await shot(`${prefix}-preview-off`);
    await click("Animate");
    await click(onion);
    await click(trail);
    await click("Preview");
    assert.equal(await button(onion).count(), 0);
    assert(previewOff.equals(await shot(`${prefix}-preview`)));
    await click("Animate");
    await click("Zoom in");
    const zoom = await shot(`${prefix}-zoom`);
    assert(!zoom.equals(both));
    const box = await canvas.boundingBox();
    await page.mouse.move(box.x + 80, box.y + 100);
    await page.mouse.down({ button: "middle" });
    await page.mouse.move(box.x + 110, box.y + 110, { steps: 3 });
    await page.mouse.up({ button: "middle" });
    const pan = await shot(`${prefix}-pan`);
    assert(!pan.equals(zoom));
    assert.equal((await status())[0], before[0]);
    if (prefix === "orbit") {
      // A stepped key one frame ahead changes the cached future but not the current pose.
      await click("Next frame");
      const x = page.getByRole("spinbutton", { name: "Position X" });
      await x.fill("80");
      await x.press("Enter");
      await click("Previous frame");
      assert(!pan.equals(await shot("orbit-edited-neighbor")));
      await click("Undo");
      assert(pan.equals(await shot("orbit-undo")));
    }
    await click("Play");
    await page.waitForFunction(
      () =>
        Number(
          document.querySelector("[role=slider]").getAttribute("aria-valuenow"),
        ) > 0,
    );
    await click("Pause");
    console.log(prefix, "overlays, loop, preview, pan/zoom, playback passed");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
