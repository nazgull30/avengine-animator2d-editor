import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/mesh-keys.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const p = (x, y) => ({ x, y });
const pose = { translation: p(0, 100), rotation_rad: 0, scale: p(1, 1) };
const weighted = process.argv.includes("--weighted");
const influences = weighted ? [
  { bone: "pin", weights: [0.2, 0.8, 0.65] },
  { bone: "tip", weights: [0.8, 0.2, 0.35] },
] : [];
const fixture = {
  schema_version: 2, name: "Pennant", units: { pixels_per_unit: 1 },
  skeleton: { nodes: [{ id: "pin", name: "Pin", parent: null, rest: pose, local: pose, length: null }] },
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
  slots: [{ id: "flag", name: "Flag", bone: "pin", layer: "base", default_attachment: "silk", draw_order: 0 }],
  default_skin: "day",
  skins: [{ id: "day", name: "Day", slots: [{ slot: "flag", attachments: [{
    id: "silk", name: "Silk", pivot: { offset: p(0, 0), rotation_rad: 0 },
    kind: { kind: "mesh", asset: "dye", region: null, bone_influences: influences,
      vertices: [p(20, 0), p(-60, 50), p(-60, -50)],
      uvs: [p(1, 0.5), p(0, 0), p(0, 1)], triangles: [[0, 1, 2]] },
  }] }] }],
  clips: [{ id: "wave", name: "Wave", duration_s: 1, looping: false, mask: null,
    transform_tracks: [], attachment_tracks: [], draw_order_tracks: [], events: [] }],
};
if (weighted) {
  const rest = { ...pose, translation: p(10, 0) };
  fixture.skeleton.nodes.push({ id: "tip", name: "Tip", parent: "pin", rest,
    local: { ...rest, rotation_rad: 0.45, scale: p(1.2, 0.9) }, length: null });
}
const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  page.on("dialog", d => d.accept());
  const click = name => page.getByRole("button", { name, exact: true }).click();
  await page.goto(server.resolvedUrls.local[0]);
  const stage = page.locator(".stage canvas");
  await stage.waitFor();
  await page.getByLabel("Project file").setInputFiles({ name: "flag.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(fixture)) });
  const panel = page.getByRole("group", { name: "Mesh deformation" });
  await panel.waitFor();
  const png = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 16;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#ff00ff";
    ctx.fillRect(0, 0, 16, 16);
    return c.toDataURL().split(",")[1];
  });
  await click("Setup");
  await page.locator(".image-bindings input[type=file]").setInputFiles({ name: "dye.png",
    mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  await page.getByText("1 / 1 bound").waitFor();
  await click("Animate");
  // Measure actual textured triangle coverage, independently of the editor's key list.
  async function area(name) {
    const shot = await stage.screenshot({ path: `${dir}/${name}.png` });
    return page.evaluate(async data => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const pixels = ctx.getImageData(0, 0, img.width, img.height).data;
      let count = 0;
      for (let i = 0; i < pixels.length; i += 4)
        if (pixels[i] > 230 && pixels[i+1] < 30 && pixels[i+2] > 230) count++;
      return count;
    }, shot.toString("base64"));
  }
  const rest = await area("rest");
  assert(rest > 500);
  await click("Set key");
  await click("Next frame");
  await click("Next frame");
  const x = panel.getByLabel("Offset X");
  await x.fill("80");
  const draft = await area("draft");
  assert(draft > rest * 1.8);
  await panel.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await area("cancel"), rest);
  await x.fill("80");
  await click("Set key");
  assert.equal(await area("key"), draft);
  await click("Undo");
  assert.equal(await area("undo-set"), rest);
  await click("Redo");
  assert.equal(await area("redo-set"), draft);
  await click("Previous frame");
  const middle = await area("middle");
  assert(Math.abs(middle - (rest + draft) / 2) < rest * 0.05);
  await click("Next frame");
  await panel.getByLabel("Move to (s)").fill("0.375");
  await click("Move");
  assert.equal(await x.inputValue(), "80");
  assert.equal(await area("moved"), draft);
  await click("Undo");
  assert.equal(await panel.getByLabel("Delete mesh key at 0.375s").count(), 0);
  await click("Redo");
  await click("Delete mesh key at 0.375s");
  assert.equal(await area("deleted"), rest);
  await click("Undo");
  assert.equal(await area("undo"), draft);
  await click("Redo");
  assert.equal(await area("redo"), rest);
  if (weighted) {
    const download = page.waitForEvent("download");
    await click("Save JSON");
    const saved = JSON.parse(await readFile(await (await download).path(), "utf8"));
    assert.deepEqual(saved.skins[0].slots[0].attachments[0].kind.bone_influences, influences);
  }
  assert.deepEqual(errors, []);
  console.log(browser.version(), { rest, middle, draft });
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
