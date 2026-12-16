import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { unzipSync } from "fflate";
import { preview } from "vite";
import { spawnServer } from "./mcp-process.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
const linked = process.argv.includes("--linked");
assert(dir, "Usage: node tests/mesh-roundtrip.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const p = (x, y) => ({ x, y });
function bone(id, parent, y, angle) {
  const rest = { translation: p(0, y), rotation_rad: 0, scale: p(1, 1) };
  return { id, name: id, parent, rest, local: { ...rest, rotation_rad: angle }, length: null };
}
const target = { slot: "tile", attachment: "swatch" };
const fixture = {
  schema_version: 1, name: "Swatch", units: { pixels_per_unit: 1 },
  skeleton: { nodes: [bone("hub", null, 100, 0), bone("turn", "hub", 0, 0.3)] },
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
  slots: [{ id: "tile", name: "Tile", bone: "hub", layer: "base", default_attachment: "swatch", draw_order: 0 }],
  default_skin: "day",
  skins: [{ id: "day", name: "Day", slots: [{ slot: "tile", attachments: [{
    id: "swatch", name: "Swatch", pivot: { offset: p(0, 0), rotation_rad: 0 },
    kind: { kind: "image", asset: "ink", region: null, size: p(80, 80) },
  }] }] }],
  clips: [{ id: "bend", name: "Bend", duration_s: 1, looping: false, mask: null,
    transform_tracks: [], attachment_tracks: [], draw_order_tracks: [], events: [] }],
};
const mesh = doc => doc.skins[0].slots[0].attachments[0].kind;

// One outstanding request at a time on the same stdio transport as the launcher.
const child = spawnServer({ stdio: ["pipe", "pipe", "inherit"] });
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
let id = 0;
async function request(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
  const response = JSON.parse((await lines.next()).value);
  assert.equal(response.id, id);
  assert.ifError(response.error);
  return response.result;
}
async function call(name, args) {
  const result = await request("tools/call", { name, arguments: args });
  const text = result.content[0].text;
  assert.equal(result.isError, false, text);
  return JSON.parse(text);
}
const inspect = async () => (await call("animator_inspect", { mode: "snapshot" })).document;
async function generate() {
  await request("initialize", { protocolVersion: "2025-06-18", capabilities: {},
    clientInfo: { name: "mesh-roundtrip", version: "1" } });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  const opened = await call("animator_open", { content: JSON.stringify(fixture) });
  const converted = await call("animator_apply", { base_revision: opened.revision, command: {
    type: "convert_image_attachment_to_mesh", ...target,
    alpha: { width: 8, height: 8, coverage: Array(64).fill(1), threshold: 0.5, grid_step: 8 },
  } });
  const { vertices, triangles } = mesh(await inspect());
  assert(triangles.length > 0);
  const key = (time_s, x) => ({ type: "set_mesh_deform_key", clip: "bend", attachment: "swatch",
    time_s, offsets: [{ vertex: 0, offset: p(x, 0) }], interpolation: { mode: "linear" } });
  await call("animator_apply", { base_revision: converted.revision, commands: [
    { type: "set_mesh_vertex_weights", ...target, vertices: vertices.map((_, i) => i),
      bone_influences: ["hub", "turn"].map(bone => ({ bone, weights: vertices.map(() => 0.5) })) },
    key(0, 0), key(1 / 15, 20),
  ] });
  return inspect();
}

async function save(page, name) {
  await page.getByRole("button", { name: "Project", exact: true }).click();
  const pending = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Export Package ZIP" }).click();
  const path = `${dir}/${name}.zip`;
  await (await pending).saveAs(path);
  const files = unzipSync(await readFile(path));
  await call("animator_open", { content: new TextDecoder().decode(files["animator.ron"]) });
  return { path, files, doc: await inspect() };
}

// Locate actual texture pixels instead of assuming a fixed stage camera or zoom.
async function bounds(page, shot) {
  return page.evaluate(async data => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.canvas.width = img.width;
    ctx.canvas.height = img.height;
    ctx.drawImage(img, 0, 0);
    const pixels = ctx.getImageData(0, 0, img.width, img.height).data;
    let x = Infinity, y = 0, count = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] < 230 || pixels[i + 1] > 30 || pixels[i + 2] < 230) continue;
      count++;
      if ((i / 4) % img.width < x) {
        x = (i / 4) % img.width;
        y = Math.floor(i / 4 / img.width);
      }
    }
    return { x, y, count };
  }, shot.toString("base64"));
}

let server, browser;
const errors = [];
async function open(file, input) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  page.on("pageerror", e => errors.push(String(e)));
  page.on("dialog", d => d.accept());
  await page.goto(server.resolvedUrls.local[0]);
  const stage = page.locator(".stage canvas");
  await stage.waitFor();
  await page.getByLabel(input, { exact: true }).setInputFiles(file);
  if (linked) await page.getByText("Swatch", { exact: true }).first().waitFor();
  else await page.getByRole("group", { name: "Mesh deformation" }).waitFor();
  const click = name => page.getByRole("button", { name, exact: true }).click();
  return { page, stage, click };
}
async function frames({ page, stage, click }, label) {
  // Refit both sessions to the painted geometry, not the pre-stroke bounds.
  await click("Fit");
  const shots = [];
  for (let frame = 0; frame <= 2; frame++) {
    if (frame) await click("Next frame");
    const shot = await stage.screenshot({ path: `${dir}/${label}-${frame}.png` });
    assert((await bounds(page, shot)).count > 500, "visible swatch");
    shots.push(shot);
  }
  assert(!shots[0].equals(shots[1]) && !shots[1].equals(shots[2]), "distinct deformation samples");
  return shots;
}
try {
  const original = await generate();
  if (linked) {
    original.schema_version = 3;
    original.skins.push({ id: "night", name: "Night", slots: [{ slot: "tile", attachments: [{
      id: "silk", name: "Silk", pivot: { offset: p(0, 0), rotation_rad: 0 },
      kind: { kind: "linked_mesh", source: "swatch", asset: "ink", region: null },
    }] }] });
    original.default_skin = "night";
    original.slots[0].default_attachment = "silk";
  }
  server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const first = await open({ name: "tile.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(original)) }, "Project file");
  const { page, stage, click } = first;
  const ink = Buffer.from(await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 8;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#ff00ff";
    ctx.fillRect(0, 0, 8, 8);
    return c.toDataURL().split(",")[1];
  }), "base64");
  await click("Setup");
  await page.locator(".image-bindings input[type=file]").setInputFiles({ name: "ink.png", mimeType: "image/png", buffer: ink });
  await page.getByText("1 / 1 bound").waitFor();
  await click("Animate");
  // Loose documents show bones by default; textured packages hide them.
  await click("Show skeleton");
  const before = await stage.screenshot();
  const corner = await bounds(page, before);
  assert(corner.count > 500);
  await click("Bone influence");
  await click("Paint weights");
  if (linked) await page.getByText(/Painting edits source swatch/).waitFor();
  await page.getByLabel("Weight brush").click({ position: { x: corner.x, y: corner.y } });
  await click("Bone influence");
  await page.mouse.move(0, 0);
  const saved = await save(page, "painted");
  const weights = mesh(saved.doc).bone_influences;
  const painted = weights[0].weights.indexOf(0.7);
  assert(painted >= 0);
  assert.deepEqual(weights, mesh(original).bone_influences.map((row, i) => ({
    ...row, weights: row.weights.with(painted, i === 0 ? 0.7 : 1 - 0.7),
  })));
  assert.deepEqual(mesh(saved.doc), { ...mesh(original), bone_influences: weights });
  assert.deepEqual(saved.doc.clips, original.clips);
  assert(Object.values(saved.files).some(bytes => ink.equals(bytes)));
  assert(!before.equals(await stage.screenshot()), "painting moved the textured corner");
  const expected = await frames(first, "painted");
  await page.context().close();
  const fresh = await open(saved.path, "Project package");
  const actual = await frames(fresh, "reopened");
  actual.forEach((shot, i) => assert(shot.equals(expected[i]), `frame ${i} changed`));
  const reopened = await save(fresh.page, "reopened");
  assert.deepEqual(reopened.doc, saved.doc);
  assert(Object.values(reopened.files).some(bytes => ink.equals(bytes)));
  if (linked) {
    const silk = doc => doc.skins[1].slots[0].attachments[0].kind;
    assert.deepEqual(silk(saved.doc), silk(original));
    const opened = await call("animator_open", { content: JSON.stringify(reopened.doc) });
    await call("animator_apply", { base_revision: opened.revision, command: {
      type: "detach_linked_mesh_attachment", slot: "tile", attachment: "silk",
    } });
    const detached = await inspect();
    assert.deepEqual(silk(detached), mesh(saved.doc));
    const independent = await open({ name: "detached.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(detached)) }, "Project file");
    await independent.click("Setup");
    await independent.page.locator(".image-bindings input[type=file]").setInputFiles({
      name: "ink.png", mimeType: "image/png", buffer: ink,
    });
    await independent.page.getByText("1 / 1 bound").waitFor();
    await independent.click("Animate");
    await independent.click("Show skeleton");
    // Move the painted corner clear of the influence legend.
    await independent.click("Zoom out");
    const pos = await bounds(independent.page, await independent.stage.screenshot());
    await independent.click("Bone influence");
    await independent.click("Paint weights");
    await independent.page.getByLabel("Weight brush").click({ position: { x: pos.x, y: pos.y } });
    const result = await save(independent.page, "independent");
    assert.notDeepEqual(silk(result.doc).bone_influences, weights);
    assert.deepEqual(mesh(result.doc), mesh(saved.doc));
    assert.deepEqual(result.doc.clips, original.clips);
  }
  assert.deepEqual(errors, []);
  console.log(`PASS Chromium ${browser.version()}: MCP mesh, brush, ZIP, three identical frames`);
} finally {
  child.kill();
  await browser?.close();
  await server?.close();
}
