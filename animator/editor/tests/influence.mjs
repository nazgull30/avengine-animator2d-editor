import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/influence.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const point = (x, y) => ({ x, y });
const transform = { translation: point(0, 0), rotation_rad: 0, scale: point(1, 1) };
const slots = ["left", "right"].map((id, draw_order) => ({
  id, name: id, bone: "base", layer: "art", default_attachment: id, draw_order,
}));
const fixture = {
  schema_version: 3, name: "Two pennants", units: { pixels_per_unit: 1 },
  skeleton: { nodes: ["base", "end", "unused"].map((id, i) => ({
    id, name: id, parent: i ? "base" : null, rest: transform, local: transform, length: null,
  })) },
  slots, default_skin: "default",
  skins: [{ id: "default", name: "Default", slots: slots.map(({ id }, i) => ({
    slot: id, attachments: [{ id, name: id, pivot: { offset: point(0, 0), rotation_rad: 0 }, kind: {
      kind: "mesh", asset: "fabric", region: null,
      vertices: [point(-120 + 140 * i, 50), point(-30 + 140 * i, 50), point(-100 + 140 * i, 150)],
      uvs: [point(0, 1), point(1, 1), point(0, 0)], triangles: [[0, 1, 2]],
      bone_influences: [{ bone: "base", weights: [1, 0.5, 0] }, { bone: "end", weights: [0, 0.5, 1] }],
      bone_weight_locks: [{ bone: "base", vertices: [1] }],
    } }],
  })) }],
  layers: [{ id: "art", name: "Art", visible: true, locked: false, mask: null }],
  clips: [{ id: "still", name: "Still", duration_s: 1, looping: false, mask: null,
    transform_tracks: [], attachment_tracks: [], draw_order_tracks: [], events: [] }],
};
fixture.skins.push({ id: "alternate", name: "Alternate", slots: [{ slot: "left", attachments: [{
  id: "banner", name: "Banner", pivot: { offset: point(50, 0), rotation_rad: 0 },
  kind: { kind: "linked_mesh", source: "left", asset: "stripe", region: null },
}] }] });
fixture.clips.push({ ...fixture.clips[0], id: "swap", name: "Swap",
  attachment_tracks: [{ slot: "left", keys: [{ time_s: 0, attachment: "banner" }] }] });
const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const button = name => page.getByRole("button", { name, exact: true });
  const canvas = page.locator(".stage canvas");
  const toggle = button("Bone influence");
  const save = async () => {
    const pending = page.waitForEvent("download");
    await button("Save JSON").click();
    return JSON.parse(await readFile(await (await pending).path(), "utf8"));
  };
  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  assert.match((await save()).name, /orbit/i);
  assert.equal(await toggle.count(), 0);
  await page.screenshot({ path: `${dir}/orbit.png` });
  const pending = page.waitForEvent("filechooser");
  await button("Open").click();
  await (await pending).setFiles({ name: "flags.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fixture)) });
  await toggle.waitFor();
  const baseline = await save();
  await button("Show skeleton").click();
  const yellowVertices = async locked => {
    const png = await canvas.screenshot();
    const { xs, square } = await page.evaluate(async data => {
      const image = await createImageBitmap(await (await fetch(data)).blob());
      const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
      const xs = [];
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] === 253 && pixels[i + 1] === 224 && pixels[i + 2] === 71) xs.push(i / 4 % image.width);
      }
      // Detect a white 15px square independently of the vertex fill.
      const white = i => pixels[i] > 240 && pixels[i + 1] > 240 && pixels[i + 2] > 240;
      const stride = image.width * 4;
      const edge = (start, step) => {
        for (let k = 1; k < 15; k++) if (!white(start + k * step)) return false;
        return true;
      };
      for (let i = 0; i < pixels.length - 15 * stride; i += 4) {
        if (white(i) && edge(i, 4) && edge(i, stride) && edge(i + 15 * stride, 4) && edge(i + 60, stride))
          return { xs, square: i / 4 % image.width };
      }
      return { xs, square: null };
    }, `data:image/png;base64,${png.toString("base64")}`);
    if (locked) assert(square !== null && Math.abs(square + 7 - xs[0]) <= 5, "white lock around vertex");
    else assert.equal(square, null, "no lock outline");
    return xs;
  };
  assert.equal((await yellowVertices(false)).length, 0);
  await toggle.click();
  const legend = page.locator(".influenceLegend");
  assert.match(await legend.innerText(), /base · base/);
  assert.match(await legend.innerText(), /□ Locked/);
  const left = await yellowVertices(true);
  assert(left.length > 30);
  const skin = page.getByLabel("Skin", { exact: true });
  const clip = page.getByLabel("Clip", { exact: true });
  await skin.selectOption("alternate");
  await clip.selectOption("swap");
  assert.equal(await page.getByLabel("Influence mesh").inputValue(), "banner");
  assert.match(await legend.innerText(), /□ Locked/);
  const linked = await yellowVertices(true);
  assert(linked.length > 30 && Math.min(...linked) > Math.max(...left), "source lock follows link pivot");
  await page.screenshot({ path: `${dir}/linked.png` });
  await clip.selectOption("still");
  await skin.selectOption("default");
  assert.deepEqual(await yellowVertices(true), left);
  await toggle.click();
  assert.equal((await yellowVertices(false)).length, 0);
  await toggle.click();
  await page.getByLabel("Influence mesh").selectOption("right");
  const right = await yellowVertices(true);
  assert(right.length > 30 && Math.min(...right) > Math.max(...left));
  await page.locator(".tree").getByRole("button", { name: "end", exact: true }).click();
  assert.match(await legend.innerText(), /end · end/);
  assert.deepEqual(await yellowVertices(false), right, "same 50% weight without lock");
  await page.screenshot({ path: `${dir}/selected.png` });
  await page.locator(".tree").getByRole("button", { name: "unused", exact: true }).click();
  assert.match(await legend.innerText(), /No influence for this bone/);
  assert.equal((await yellowVertices(false)).length, 0);
  await page.locator(".tree").getByRole("button", { name: "end", exact: true }).click();
  assert.deepEqual(await save(), baseline);
  await button("Layers and masks").click();
  await page.locator(".layerManager").getByLabel("Visible", { exact: true }).and(page.locator("input")).uncheck();
  await button("Close layers and masks").click();
  assert.match(await legend.innerText(), /hidden/);
  assert.equal((await yellowVertices(false)).length, 0);
  await button("Undo").click();
  assert.match(await legend.innerText(), /100%/);
  await toggle.click();
  assert.equal(await legend.count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS Orbit, influence toggle, mesh and bone selection, layer visibility, undo and JSON");
} finally {
  await browser?.close();
  await server.close();
}
