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
  // The influence markers live on the mesh overlay canvas above the Rust
  // stage, so the driver reads that layer instead of the presented frame.
  const canvas = page.locator(".meshOverlays canvas");
  // The overlay repaints in an effect after the edit and after the stage hand
  // over its next sample. Two equal snapshots are not enough on their own: a
  // gesture such as a middle-button pan reaches the camera, the stage and the
  // overlay in one commit, so snapshots taken before that commit are equal and
  // stale - the markers then sit at the pre-pan columns. Wait for the stage to
  // present once more (a bounded wait, since an edit that only toggles a layer
  // does not repaint it) and then for two equal frames of the repainted layer.
  const stableImage = () => page.evaluate(async () => {
    const element = document.querySelector(".meshOverlays canvas");
    const stage = document.querySelector(".webgpuStage");
    const frame = () => new Promise(done => requestAnimationFrame(done));
    const paints = () => Number(stage?.dataset.paints ?? 0);
    const start = paints();
    for (let attempt = 0; attempt < 8 && paints() === start; attempt++) await frame();
    const snapshot = () => element.toDataURL();
    let previous = snapshot();
    for (let attempt = 0; attempt < 40; attempt++) {
      await frame();
      const next = snapshot();
      if (next === previous) return next;
      previous = next;
    }
    return previous;
  });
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
  await button("Setup").click();
  const fabric = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 8;
    canvas.getContext("2d").fillRect(0, 0, 8, 8);
    return canvas.toDataURL().split(",")[1];
  });
  await page.locator('.image-bindings input[type="file"]').setInputFiles({
    name: "fabric.png", mimeType: "image/png", buffer: Buffer.from(fabric, "base64"),
  });
  await page.getByText("Replace image", { exact: true }).waitFor();
  await button("Animate").click();
  const baseline = await save();
  await button("Show skeleton").click();
  const yellowVertices = async locked => {
    // Read the overlay canvas itself: its own pixels are the influence layer,
    // while a composited screenshot also carries the presented frame and the
    // skeleton handles under its transparent areas.
    const png = await stableImage();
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
    }, png);
    if (locked) assert(square !== null && Math.abs(square + 7 - xs[0]) <= 5, "white lock around vertex");
    else assert.equal(square, null, "no lock outline");
    return xs;
  };
  assert.equal((await yellowVertices(false)).length, 0);
  async function exportGif() {
    await button("Export Video").click();
    await page.getByLabel("GIF", { exact: true }).check();
    await button("Export GIF").click();
    const link = page.getByRole("link", { name: "Download GIF" });
    await link.or(page.getByRole("dialog").getByRole("alert")).first().waitFor({ timeout: 30000 });
    assert(await link.isVisible(), await page.getByRole("dialog").innerText());
    const bytes = await link.evaluate(async a => Array.from(new Uint8Array(await (await fetch(a.href)).arrayBuffer())));
    await button("Close video export").click();
    return bytes;
  }
  const cleanGif = await exportGif();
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
  await button("Zoom out").click();
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + 120, box.y + 180);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(box.x + 95, box.y + 210);
  await page.mouse.up({ button: "middle" });
  // Locate the sampled dots independently of the editor's camera math.
  // The overlay canvas keeps its own backing store, so dot positions are
  // converted back to the CSS pixels the pointer uses.
  const ratio = await canvas.evaluate(element => element.width / (element.clientWidth || 1));
  const locateDots = async () => page.evaluate(async ({ data, ratio }) => {
    // `stableImage` hands over the canvas data URL, which a raw Blob cannot
    // decode as PNG; fetch it the way the marker reader above does.
    const image = await createImageBitmap(await (await fetch(data)).blob());
    const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
    return [0x2563eb, 0xfde047, 0xef4444].map(rgb => {
      const points = [];
      for (let i = 0; i < pixels.length; i += 4) {
        if ((pixels[i] << 16 | pixels[i + 1] << 8 | pixels[i + 2]) === rgb)
          points.push([i / 4 % image.width, Math.floor(i / 4 / image.width)]);
      }
      return points[Math.floor(points.length / 2)].map(value => value / ratio);
    });
  }, { data: await stableImage(), ratio });
  const originalDots = await locateDots();
  let dots = originalDots;
  assert(dots.every(Boolean), "all three vertices in view");
  const move = i => page.mouse.move(box.x + dots[i][0], box.y + dots[i][1]);
  await button("Paint weights").click();
  await page.getByLabel("Radius", { exact: false }).and(legend.locator("input")).fill("16");
  await page.getByLabel("Strength", { exact: false }).and(legend.locator("input")).fill("25");
  await move(0);
  await page.mouse.down();
  const brush = page.locator(".weightBrush");
  const staged = brush.locator("circle[transform]");
  const cursor = brush.locator('circle[stroke="white"]');
  assert.equal(await staged.getAttribute("fill"), "#22d3ee", "25% staged before release");
  assert.equal(await cursor.getAttribute("r"), "16");
  await page.screenshot({ path: `${dir}/brush.png` });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.deepEqual(await save(), baseline, "Escape discards the draft");
  await move(0);
  await page.mouse.down();
  await page.locator(".weightBrush").dispatchEvent("pointercancel");
  await page.mouse.up();
  assert.deepEqual(await save(), baseline, "pointer cancellation discards the draft");
  await move(0);
  await button("Zoom in").click();
  const zoomed = await locateDots();
  assert(zoomed[1][0] - zoomed[0][0] > dots[1][0] - dots[0][0]);
  dots = zoomed;
  await page.mouse.move(box.x + dots[0][0] + 24, box.y + dots[0][1]);
  await page.mouse.down();
  assert.equal(await staged.count(), 0, "vertex outside screen radius is not staged after zoom in");
  await move(0);
  assert.equal(await cursor.getAttribute("r"), "16", "screen radius is unchanged after zoom in");
  await page.mouse.wheel(0, -180);
  await legend.getByLabel(/Radius/).fill("32");
  await legend.getByLabel(/Strength/).fill("60");
  await page.getByLabel("Brush operation").selectOption("reduce");
  assert.match(await brush.textContent(), /Zoom paused · Settings apply next stroke/);
  assert.equal(await cursor.getAttribute("r"), "16");
  assert.equal(await staged.getAttribute("fill"), "#22d3ee");
  await move(1);
  await move(0);
  await page.mouse.up();
  const expected = structuredClone(baseline);
  const rows = expected.skins[0].slots[1].attachments[0].kind.bone_influences;
  rows[0].weights[0] = 0.75;
  rows[1].weights[0] = 0.25;
  assert.deepEqual(await save(), expected, "one dose, locked neighbor and other mesh unchanged");
  await button("Zoom out").click();
  dots = originalDots;
  await legend.getByLabel(/Strength/).fill("25");
  await move(0);
  await page.mouse.down();
  assert.equal(await cursor.getAttribute("r"), "32", "new radius applies on next stroke");
  await move(2);
  await page.mouse.up();
  rows[0].weights = [1, 0.5, 0.25];
  rows[1].weights = [0, 0.5, 0.75];
  assert.deepEqual(await save(), expected, "reduce distributes to unlocked peers");
  await button("Undo").click();
  rows[0].weights = [0.75, 0.5, 0];
  rows[1].weights = [0.25, 0.5, 1];
  assert.deepEqual(await save(), expected, "one undo restores the entire stroke");
  await move(0);
  await page.mouse.down();
  // Change revision before release, without sending another pointer event.
  await button("Undo").evaluate(el => el.click());
  await page.mouse.up();
  assert.deepEqual(await save(), baseline, "stale draft cannot replace the undone state");
  await button("Redo").click();
  assert.deepEqual(await save(), expected, "cancellation preserves redo");
  await button("Undo").click();
  await page.locator(".tree").getByRole("button", { name: "unused", exact: true }).click();
  await page.getByLabel("Brush operation").selectOption("add");
  await move(1);
  await page.mouse.down();
  await page.mouse.up();
  rows[0].weights = [1, 0.5, 0];
  rows[1].weights = [0, 0.25, 1];
  rows.push({ bone: "unused", weights: [0, 0.25, 0] });
  assert.deepEqual(await save(), expected, "new row uses only the remaining unlocked weight");
  await button("Undo").click();
  await page.locator(".tree").getByRole("button", { name: "end", exact: true }).click();
  assert.equal(await brush.count(), 1);
  assert.deepEqual(await exportGif(), cleanGif, "painting mode does not affect exported frames");
  await button("Preview").click();
  assert.equal(await brush.count(), 0);
  assert.equal(await legend.count(), 0);
  assert.equal((await yellowVertices(false)).length, 0, "no influence dots in Preview");
  await button("Animate").click();
  await toggle.click();
  assert.equal(await legend.count(), 0);
  const single = await browser.newPage();
  await single.goto(server.resolvedUrls.local[0]);
  const open = single.waitForEvent("filechooser");
  await single.getByRole("button", { name: "Open", exact: true }).click();
  fixture.skins[0].slots[0].attachments[0].kind.bone_influences = [{ bone: "base", weights: [1, 1, 1] }];
  await (await open).setFiles({ name: "single.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fixture)) });
  await single.getByRole("button", { name: "Bone influence" }).click();
  await single.getByRole("button", { name: "Paint weights" }).click();
  assert.match(await single.locator(".influenceLegend").innerText(), /Only one influence/);
  await single.close();
  assert.deepEqual(errors, []);
  console.log("PASS Orbit, influence toggle, mesh and bone selection, layer visibility, brush, cancellation, undo and JSON");
} finally {
  await browser?.close();
  await server.close();
}
