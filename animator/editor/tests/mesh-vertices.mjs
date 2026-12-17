// Run against the production editor: node tests/mesh-vertices.mjs <capture-dir>
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Supply a capture directory");
await mkdir(dir, { recursive: true });
const point = (x, y) => ({ x, y });
const transform = { translation: point(25, 55), rotation_rad: 0.37, scale: point(1.2, 0.85) };
const mesh = {
  kind: "mesh", asset: "atlas", region: null,
  vertices: [point(-57, -42), point(74, -25), point(-22, 61), point(65, 50)],
  uvs: [point(0, 1), point(1, 1), point(0, 0), point(1, 0)], triangles: [[0, 1, 2], [1, 3, 2]],
  bone_influences: [{ bone: "root", weights: [1, 1, 1, 1] }],
  bone_weight_locks: [{ bone: "root", vertices: [0] }],
};
const fixture = {
  schema_version: 2, name: "Asymmetric", units: { pixels_per_unit: 2 },
  skeleton: { nodes: [{ id: "root", name: "Root", parent: null, rest: transform, local: transform, length: null }] },
  clips: [], default_skin: "default",
  slots: [{ id: "cloth", name: "Cloth", bone: "root", layer: "base", default_attachment: "panel", draw_order: 0 }],
  skins: [{ id: "default", name: "Default", slots: [{ slot: "cloth", attachments: [
    { id: "panel", name: "Panel", pivot: { offset: point(4, -7), rotation_rad: 0.21 }, kind: mesh },
  ] }] }],
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
};
const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser, page;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => {
    console.error(e.message);
    errors.push(String(e));
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const capture = (name) => page.screenshot({ path: `${dir}/${name}.png` });
  const download = async () => {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    return JSON.parse(await readFile(await (await pending).path(), "utf8"));
  };
  const save = async () => (await download()).skins[0].slots[0].attachments[0].kind;
  const open = async (doc) => {
    await page.getByLabel("Project file").setInputFiles({
      name: `${doc.name}.json`, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)),
    });
    await page.getByText(doc.name, { exact: true }).first().waitFor();
    await click("Setup");
    await click("Edit mesh");
  };
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  await click("Setup");
  assert(await button("Edit mesh").isDisabled(), "Orbit has no visible meshes");
  await capture("orbit-setup");
  const orbit = await download();
  await open(fixture);
  const vertex = (i) => page.locator(`[data-vertex="${i}"]`);
  const center = async (i) => {
    const r = await vertex(i).boundingBox();
    return [r.x + r.width / 2, r.y + r.height / 2];
  };
  const edge = (key) => page.locator(`[data-edge="${key}"]`);
  await edge("0-1").click();
  assert(await button("Flip diagonal").isDisabled());
  assert.match(await page.locator(".meshTools").innerText(), /interior edge/);
  const wireframe = () => page.locator("[data-triangle]").evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute("points")));
  const originalLines = await wireframe();
  const original = await save();
  await edge("1-2").click();
  assert.equal(await edge("1-2").getAttribute("stroke"), "#ff9842");
  await capture("diagonal-before");
  await click("Flip diagonal");
  await edge("0-3").waitFor();
  assert.equal(await edge("1-2").count(), 0);
  const flippedLines = await wireframe();
  assert.notDeepEqual(flippedLines, originalLines);
  const flipped = await save();
  assert.notDeepEqual(flipped.triangles, original.triangles);
  assert.deepEqual({ ...flipped, triangles: original.triangles }, original);
  await capture("diagonal-after");
  await click("Undo");
  await edge("1-2").waitFor();
  assert.deepEqual(await wireframe(), originalLines);
  assert.deepEqual(await save(), original);
  await click("Redo");
  await edge("0-3").waitFor();
  assert.deepEqual(await wireframe(), flippedLines);
  assert.deepEqual(await save(), flipped);
  await click("Undo");
  await vertex(0).click();
  assert(await button("Remove vertex").isDisabled());
  assert.match(await page.locator(".meshTools").innerText(), /weight lock/);
  await capture("protected");
  const [a, b, c] = await Promise.all([0, 1, 2].map(center));
  const centroid = a.map((v, i) => (v + b[i] + c[i]) / 3);
  await click("Add vertex");
  await page.mouse.click(...centroid);
  await vertex(4).waitFor();
  const inserted = await save();
  assert.equal(inserted.triangles.length, 4);
  assert(Math.abs(inserted.vertices[4].x + 5/3) < 0.6 && Math.abs(inserted.vertices[4].y + 2) < 0.6);
  const drag = async (target) => {
    await page.mouse.move(...await center(4));
    await page.mouse.down();
    await page.mouse.move(...target, { steps: 4 });
    await page.mouse.up();
  };
  const destination = centroid.map((v, i) => (v + b[i]) / 2);
  await drag(destination);
  const moved = await save();
  assert(Math.abs(moved.vertices[4].x - 36.1667) < 0.8 && Math.abs(moved.vertices[4].y + 13.5) < 0.8);
  await capture("moved");
  await drag(a.map((v, i) => v + (v - centroid[i]) * 0.2));
  assert.deepEqual(await save(), moved, "rejected inversion is atomic");
  assert.match(await page.locator(".meshTools").innerText(), /reverse or flatten triangle/);
  await capture("rejected");
  await click("Remove vertex");
  assert.equal((await save()).vertices.length, 4);
  await click("Undo");
  assert.deepEqual(await save(), moved);
  await click("Undo");
  assert.deepEqual(await save(), inserted);
  await click("Undo");
  assert.equal((await save()).vertices.length, 4);
  await click("Redo");
  assert.deepEqual(await save(), inserted);
  await click("Done");
  assert.equal(await vertex(0).count(), 0);
  const concave = structuredClone(fixture);
  concave.name = "Concave";
  concave.skins[0].slots[0].attachments[0].kind.vertices = [
    point(-60, -60), point(60, -60), point(0, -30), point(60, 60),
  ];
  await open(concave);
  const before = await download();
  await edge("1-2").click();
  await click("Flip diagonal");
  assert.match(await page.locator(".meshTools").innerText(), /clockwise.*Choose another interior edge/);
  assert.deepEqual(await download(), before);
  await capture("diagonal-rejected");
  await click("Done");
  // A bending strip: the right edge follows the elbow; the left edge stays
  // on the root, so its corrective displacement can be measured in isolation.
  const bent = structuredClone(fixture);
  bent.name = "Bent strip";
  const rest = { translation: point(0, 0), rotation_rad: 0, scale: point(1, 1) };
  Object.assign(bent.skeleton.nodes[0], { rest, local: rest });
  bent.skeleton.nodes.push({ id: "elbow", name: "Elbow", parent: "root", rest,
    local: { ...rest, rotation_rad: Math.PI / 4 }, length: null });
  const strip = bent.skins[0].slots[0].attachments[0];
  strip.pivot = { offset: point(0, 0), rotation_rad: 0 };
  strip.kind.bone_influences = [{ bone: "root", weights: [1, 0, 1, 0] }, { bone: "elbow", weights: [0, 1, 0, 1] }];
  await open(bent);
  // Opening a different pose refits the view. The left edge spans 35 local X units.
  const height = async () => {
    const [a, b] = await Promise.all([0, 2].map((i) => vertex(i).evaluate((v) => [v.cx.baseVal.value, v.cy.baseVal.value])));
    return 35 * (a[1] - b[1]) / (b[0] - a[0]);
  };
  const neutral = await height();
  await click("Correctives (0)");
  const field = (name) => page.locator(`.correcting [name="${name}"]`);
  await field("id").fill("fold");
  await field("driver").selectOption("elbow");
  await vertex(2).click();
  await click("Add offset #2");
  await field("y2").fill("20");
  await field("to").fill("0");
  await click("Create shape");
  await page.getByText(/Choose distinct start/).waitFor();
  await field("to").fill("90");
  await click("Create shape");
  await button("Apply shape").waitFor();
  const half = await height() - neutral;
  assert(Math.abs(half - 10) < 0.01);
  await field("y2").fill("40");
  await click("Apply shape");
  const near = (a, b) => assert(Math.abs(a - b) < 0.01, `${a} vs ${b}`);
  near(await height(), neutral + 2 * half);
  await click("Undo");
  near(await height(), neutral + half);
  await click("Redo");
  near(await height(), neutral + 2 * half);
  await capture("corrective-bent");
  const saved = await download();
  assert.deepEqual(saved.skins[0].slots[0].attachments[0].kind.corrective_shapes[0].offsets,
    [{ vertex: 2, offset: point(0, 40) }]);
  await click("Remove shape");
  near(await height(), neutral);
  await click("Undo");
  await download();
  await click("Done");
  for (const [degrees, factor] of [[0, 0], [45, 2], [90, 4], [110, 0]]) {
    saved.name = `Reload ${degrees}`;
    saved.skeleton.nodes[1].local.rotation_rad = degrees * Math.PI / 180;
    await open(saved);
    near(await height(), neutral + factor * half);
    await click("Correctives (1)");
    assert.equal(await field("driver").inputValue(), "elbow");
    assert.equal(await field("y2").inputValue(), "40");
    await capture(`corrective-${degrees}`);
    await click("Done");
  }
  // Use a temporary mesh on Orbit's first slot, leaving the example untouched.
  orbit.schema_version = 2;
  orbit.name = "Orbit mesh";
  orbit.skins[0].slots[0].attachments[0].kind = {
    ...mesh, bone_influences: [], bone_weight_locks: [],
    vertices: mesh.vertices.map(({ x, y }) => point(x / 3, y / 2)),
  };
  await open(orbit);
  await click("Zoom in");
  const [x, y] = await center(0);
  await page.keyboard.down("Alt");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 33, y - 18, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.up("Alt");
  const [p, q, r] = await Promise.all([0, 1, 2].map(center));
  await click("Add vertex");
  await page.mouse.click(...p.map((v, i) => (v + q[i] + r[i]) / 3));
  await vertex(4).waitFor();
  assert(Math.abs(p[0] - x - 33) < 1 && Math.abs(p[1] - y + 18) < 1);
  const rigid = await save();
  assert.equal(rigid.vertices.length, 5);
  assert(Math.abs(rigid.vertices[4].x + 5/9) < 1 && Math.abs(rigid.vertices[4].y + 1) < 1);
  await capture("orbit-inserted");
  await click("Correctives (0)");
  await field("id").fill("test_fold");
  await click("Create shape");
  await button("Apply shape").waitFor();
  assert.equal((await save()).corrective_shapes[0].id, "test_fold");
  await click("Undo");
  await click("Correctives (0)");
  await click("Undo");
  assert.equal((await save()).vertices.length, 4);
  await click("Preview");
  assert.equal(await vertex(0).count(), 0);
  await capture("orbit-preview");
  assert.deepEqual(errors, []);
  console.log(`Chromium ${browser.version()}: Orbit, vertex, diagonal and bent mesh corrective checks passed`);
} catch (error) {
  if (page) {
    await page.screenshot({ path: `${dir}/failure.png` });
    console.error((await page.locator("body").innerText()).slice(-700));
  }
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
