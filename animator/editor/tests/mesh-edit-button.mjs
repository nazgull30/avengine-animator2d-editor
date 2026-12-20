// Edit mesh button reachability and geometry editing workflow.
//
//   npm run build
//   node tests/mesh-edit-button.mjs <capture-dir>
//   BROWSER=webkit node tests/mesh-edit-button.mjs <capture-dir>
//
// Synthetic projects cover an image sprite converted in Setup, an existing
// mesh with Bone influence, and a linked mesh beside a visible concrete mesh.
// Built-in Spineboy, Mix and Match, Vine and Orbit exercise initial and image
// bone selections, real clicks, and rigid sprite feedback. Entering paint mode
// expands the influence legend over the top of the stage; the Edit mesh button
// must still receive a real pointer click, and opening the geometry editor must
// end painting so its own toolbar is clickable. The run checks unavailable
// feedback, visible vertices, vertex selection, drag with undo and redo, the
// geometry selection guard, selection changes, and exit/reentry. No image is
// read or compared.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { preview } from "vite";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/mesh-edit-button.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

const point = (x, y) => ({ x, y });
const transform = (translation = point(0, 0)) => ({
  translation,
  rotation_rad: 0,
  scale: point(1, 1),
});

const imageDocument = {
  schema_version: 1,
  name: "Edit mesh image",
  units: { pixels_per_unit: 1 },
  textures: { body: "parts/body.png" },
  skeleton: {
    nodes: [
      { id: "root", name: "Root", parent: null, rest: transform(), local: transform(), length: null },
      { id: "hip", name: "Hip", parent: "root", rest: transform(point(0, 40)), local: transform(point(0, 40)), length: 90 },
    ],
  },
  clips: [],
  masks: [],
  poses: [],
  default_skin: "default",
  slots: [
    { id: "leg", name: "Leg", bone: "hip", layer: "base", default_attachment: "part", draw_order: 0 },
  ],
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [
        {
          slot: "leg",
          attachments: [
            {
              id: "part",
              name: "Part",
              pivot: { offset: point(0, 0), rotation_rad: 0 },
              kind: { kind: "image", asset: "body", region: null, size: point(16, 16) },
            },
          ],
        },
      ],
    },
  ],
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
};

function mesh(asset, vertices, bone, triangles = [[0, 1, 2]]) {
  return {
    kind: "mesh",
    asset,
    region: null,
    vertices,
    uvs: vertices.map((_, i) => point(i % 2, i < 2 ? 1 : 0)),
    triangles,
    bone_influences: [{ bone, weights: vertices.map(() => 1) }],
  };
}

const PANEL = [point(-160, -40), point(-80, -40), point(-120, 40), point(-60, 40)];
const STRIP = [point(0, 0), point(140, 0), point(100, 90)];
const meshDocument = {
  schema_version: 3,
  name: "Edit mesh existing",
  units: { pixels_per_unit: 1 },
  skeleton: {
    nodes: [
      { id: "root", name: "Root", parent: null, rest: transform(), local: transform(), length: null },
      { id: "trim", name: "Trim", parent: "root", rest: transform(), local: transform(), length: 160 },
      { id: "marker", name: "Marker", parent: "root", rest: transform(point(-160, 120)), local: transform(point(-160, 120)), length: 40 },
    ],
  },
  clips: [
    {
      id: "still",
      name: "Still",
      duration_s: 1,
      looping: false,
      mask: null,
      transform_tracks: [],
      attachment_tracks: [],
      draw_order_tracks: [],
      events: [],
      mesh_deform_tracks: [],
    },
  ],
  slots: [
    { id: "cloth", name: "Cloth", bone: "root", layer: "base", default_attachment: "panel", draw_order: 0 },
    { id: "trim", name: "Trim", bone: "trim", layer: "base", default_attachment: "strip", draw_order: 1 },
  ],
  default_skin: "default",
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [
        {
          slot: "cloth",
          attachments: [{
            id: "panel",
            name: "Panel",
            pivot: { offset: point(0, 0), rotation_rad: 0 },
            kind: mesh("panel", PANEL, "root", [[0, 1, 2], [1, 3, 2]]),
          }],
        },
        {
          slot: "trim",
          attachments: [{
            id: "strip",
            name: "Strip",
            pivot: { offset: point(0, 0), rotation_rad: 0 },
            kind: mesh("strip", STRIP, "trim"),
          }],
        },
      ],
    },
  ],
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
};

const linkDocument = {
  schema_version: 3,
  name: "Edit mesh linked",
  units: { pixels_per_unit: 1 },
  skeleton: {
    nodes: [
      { id: "root", name: "Root", parent: null, rest: transform(), local: transform(), length: null },
      { id: "trim", name: "Trim", parent: "root", rest: transform(), local: transform(), length: 160 },
    ],
  },
  clips: [
    {
      id: "still",
      name: "Still",
      duration_s: 1,
      looping: false,
      mask: null,
      transform_tracks: [],
      attachment_tracks: [],
      draw_order_tracks: [],
      events: [],
      mesh_deform_tracks: [],
    },
  ],
  slots: [
    { id: "cloth", name: "Cloth", bone: "root", layer: "base", default_attachment: "panel-link", draw_order: 0 },
    { id: "trim", name: "Trim", bone: "trim", layer: "base", default_attachment: "strip", draw_order: 1 },
  ],
  default_skin: "default",
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [{
        slot: "cloth",
        attachments: [
          {
            id: "source",
            name: "Source",
            pivot: { offset: point(0, 0), rotation_rad: 0 },
            kind: mesh("panel", PANEL, "root", [[0, 1, 2], [1, 3, 2]]),
          },
          {
            id: "panel-link",
            name: "Panel link",
            pivot: { offset: point(0, 0), rotation_rad: 0 },
            kind: { kind: "linked_mesh", source: "source", asset: "panel", region: null },
          },
        ],
      }, {
        slot: "trim",
        attachments: [{
          id: "strip",
          name: "Strip",
          pivot: { offset: point(0, 0), rotation_rad: 0 },
          kind: mesh("panel", STRIP, "trim", [[0, 1, 2]]),
        }],
      }],
    },
  ],
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
};

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
const engineName = process.env.BROWSER === "webkit" ? "webkit" : "chromium";
const engine = engineName === "webkit" ? webkit : chromium;
let browser;

const imageFixture = join(dir, "edit-mesh-image.json");
const meshFixture = join(dir, "edit-mesh-existing.json");
await writeFile(imageFixture, JSON.stringify(imageDocument));
await writeFile(meshFixture, JSON.stringify(meshDocument));
const linkFixture = join(dir, "edit-mesh-linked.json");
await writeFile(linkFixture, JSON.stringify(linkDocument));

async function settle(page) {
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function selectedJoint(page) {
  return (await page.locator(".tree .selected button[aria-pressed]").first().innerText()).trim();
}

async function handleCenter(page, index) {
  const box = await page.locator(`[data-vertex="${index}"]`).boundingBox();
  assert(box, `vertex ${index} has a handle`);
  return [box.x + box.width / 2, box.y + box.height / 2];
}

async function visibleVertex(page) {
  const count = await page.locator("[data-vertex]").count();
  for (let i = 0; i < count; i++) {
    const box = await page.locator(`[data-vertex="${i}"]`).boundingBox();
    if (!box) continue;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const hit = await page.evaluate(({ x, y }) =>
      document.elementFromPoint(x, y)?.getAttribute("data-vertex"), { x, y });
    if (hit === String(i)) return i;
  }
  assert.fail("a vertex handle is clear of stage controls");
}

async function openProject(page, file, title) {
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").first().waitFor({ timeout: 60_000 });
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await (await chooser).setFiles(file);
  await page.getByText(title, { exact: true }).first().waitFor();
  await page.getByRole("button", { name: "Setup", exact: true }).click();
}

async function openBundledExample(page, name, skin = name.toLowerCase()) {
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").first().waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: "Examples", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Examples" });
  await menu.waitFor();
  const items = menu.getByRole("menuitem");
  const count = await items.count();
  let found = false;
  for (let i = 0; i < count; i++) {
    if ((await items.nth(i).innerText()).startsWith(name)) {
      await items.nth(i).click();
      found = true;
      break;
    }
  }
  assert(found, `example ${name} is listed`);
  await page.waitForFunction((skin) =>
    document.querySelector('select[aria-label="Skin"]')?.value === skin,
    skin,
    { timeout: 60_000 },
  );
  await page.waitForTimeout(1200);
  await page.waitForFunction(() =>
    !(document.querySelector(".rendererStatus")?.innerText ?? "").includes("Starting"),
    undefined,
    { timeout: 60_000 },
  );
  await page.locator('[data-renderer="webgpu"] canvas').first().waitFor({ timeout: 60_000 });
  await settle(page);
  await page.getByRole("button", { name: "Setup", exact: true }).click();
  await page.getByRole("button", { name: "Edit mesh", exact: true }).waitFor({ timeout: 30_000 });
  await settle(page);
}

async function runImageConversion(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const panel = page.locator('section[aria-label="Mesh weights"]');

  await openProject(page, imageFixture, "Edit mesh image");
  const png = join(dir, "body-16.png");
  const data = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 16;
    const context = canvas.getContext("2d");
    context.clearRect(0, 0, 16, 16);
    context.fillStyle = "#57c8a4";
    context.fillRect(0, 0, 16, 16);
    context.clearRect(0, 0, 4, 4);
    context.clearRect(12, 0, 4, 4);
    context.clearRect(0, 12, 4, 4);
    context.clearRect(12, 12, 4, 4);
    return canvas.toDataURL("image/png");
  });
  assert(data.startsWith("data:image/png;"));
  await writeFile(png, Buffer.from(data.split(",")[1], "base64"));

  const bindings = page.locator('section[aria-label="Image bindings"]');
  await bindings.waitFor();
  if ((await bindings.locator("select").inputValue()) !== "body")
    await bindings.locator("select").selectOption("body");
  const bytes = page.waitForEvent("filechooser");
  await bindings.getByRole("button").first().click();
  await (await bytes).setFiles(png);
  await bindings.getByText("body-16.png").waitFor();
  await settle(page);

  await page.locator(".tree button").filter({ hasText: "Hip" }).first().click();
  assert.equal(await selectedJoint(page), "Hip");

  // No mesh in this skin: the button stays inert but explains the missing
  // prerequisite on a real click instead of ignoring it silently.
  const unavailable = button("Edit mesh");
  assert.equal(await unavailable.getAttribute("aria-disabled"), "true",
    "image-only skin marks Edit mesh unavailable");
  assert.equal(await unavailable.getAttribute("title"), "No mesh attachments in this skin");
  const unavailableBox = await unavailable.boundingBox();
  await page.mouse.click(unavailableBox.x + unavailableBox.width / 2, unavailableBox.y + unavailableBox.height / 2);
  await settle(page);
  await page.locator('.meshTools [role="status"]').filter({ hasText: "rigid sprites" }).waitFor();
  assert.equal(await button("Done").count(), 0, "unavailable Edit mesh opens nothing");
  assert.equal(await page.locator("[data-vertex]").count(), 0);
  assert.equal(await selectedJoint(page), "Hip", "the unavailable hint keeps the selected bone");

  // Converting starts in paint mode with the expanded brush toolbar over the stage.
  await button("Mesh weights").click();
  await panel.waitFor();
  await panel.getByLabel("Contour grid step", { exact: true }).fill("8");
  await panel.getByRole("button", { name: "Make rigid contour mesh", exact: true }).click();
  await page.waitForFunction(
    () => /Rigid contour mesh/.test(
      document.querySelector('section[aria-label="Mesh weights"]')?.textContent ?? "",
    ),
    undefined,
    { timeout: 30_000 },
  );
  await page.locator(".brushControls").waitFor();
  assert.equal(await page.locator(".brushControls").isVisible(), true);

  // A real pointer click, not a DOM click, must reach the Edit mesh button.
  await button("Edit mesh").click({ timeout: 15_000 });
  await page.getByLabel("Mesh attachment", { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll(".brushControls").length === 0);
  const vertices = await page.locator("[data-vertex]").count();
  assert(vertices > 0, "Edit mesh opens visible vertex handles");
  assert.equal(await page.locator(".brushControls").count(), 0, "geometry editing ends paint mode");
  assert.equal(
    await button("Paint weights").first().getAttribute("aria-pressed"),
    "false",
    "paint is released when geometry editing starts",
  );
  assert.equal(await selectedJoint(page), "Hip");

  // Bone hierarchy picks must not change selection while geometry editing owns the stage.
  await page.locator(".tree button").filter({ hasText: "Root" }).first().click();
  assert.equal(await selectedJoint(page), "Hip", "geometry editing keeps the selected bone");
  assert.equal(await page.locator("[data-vertex]").count(), vertices);

  // Select a vertex, drag it, undo and redo the move.
  const vertex = await visibleVertex(page);
  const [startX, startY] = await handleCenter(page, vertex);
  await page.mouse.click(startX, startY);
  assert.match(await page.locator(".meshTools").innerText(), new RegExp(`Vertex ${vertex}`));
  const handle = `[data-vertex="${vertex}"]`;
  const before = Number(await page.locator(handle).getAttribute("cx"));
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 30, startY - 12, { steps: 4 });
  await page.mouse.up();
  await page.waitForFunction(
    ([selector, cx]) =>
      Number(document.querySelector(selector)?.getAttribute("cx")) - cx > 20,
    [handle, before],
  );
  const moved = Number(await page.locator(handle).getAttribute("cx"));
  await button("Undo").click();
  await page.waitForFunction(
    ([selector, cx]) =>
      Math.abs(Number(document.querySelector(selector)?.getAttribute("cx")) - cx) < 0.5,
    [handle, before],
  );
  await button("Redo").click();
  await page.waitForFunction(
    ([selector, cx]) =>
      Math.abs(Number(document.querySelector(selector)?.getAttribute("cx")) - cx) < 0.5,
    [handle, moved],
  );

  // Exit, change selection outside mesh mode, and reenter the geometry editor.
  await button("Done").click();
  await page.waitForFunction(() => document.querySelectorAll("[data-vertex]").length === 0);
  assert.equal(await button("Edit mesh").count(), 1);
  await button("Close mesh weights").click();
  await page.locator(".tree button").filter({ hasText: "Root" }).first().click();
  assert.equal(await selectedJoint(page), "Root", "selection works again after closing mesh mode");
  await button("Edit mesh").click({ timeout: 15_000 });
  await page.waitForFunction(() => document.querySelectorAll("[data-vertex]").length > 0);
  assert.equal(await page.locator(".brushControls").count(), 0, "reentry keeps paint off");
  await button("Done").click();
  await page.waitForFunction(() => document.querySelectorAll("[data-vertex]").length === 0);
}

async function runExistingMesh(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  await openProject(page, meshFixture, "Edit mesh existing");
  await page.locator(".tree button").filter({ hasText: "Trim" }).first().click();
  await button("Bone influence").click();
  await page.getByLabel("Influence mesh", { exact: true }).selectOption({ label: "Strip · strip" });
  await page.waitForFunction(
    () => Number(document.querySelector(".meshOverlays")?.dataset.markers) === 3,
    undefined,
    { timeout: 30_000 },
  );
  await button("Paint weights").first().click();
  await page.locator(".brushControls").waitFor();
  await button("Edit mesh").click({ timeout: 15_000 });
  await page.waitForFunction(() => document.querySelectorAll(".brushControls").length === 0);
  assert.equal(
    await page.getByLabel("Mesh attachment", { exact: true }).inputValue(),
    JSON.stringify(["default", "trim", "strip"]),
    "Edit mesh opens the influenced existing mesh",
  );
  assert.equal(await page.locator("[data-vertex]").count(), 3);
  assert.equal(await page.locator(".brushControls").count(), 0, "existing mesh editing ends paint mode");
  assert.equal(await selectedJoint(page), "Trim");
  await button("Done").click();
  assert.equal(await page.locator("[data-vertex]").count(), 0);
  // Changing the selected joint and reentering keeps the button reachable.
  await page.locator(".tree button").filter({ hasText: "Marker" }).first().click();
  await button("Edit mesh").click({ timeout: 15_000 });
  assert.equal(await page.locator("[data-vertex]").count(), 3);
  await button("Done").click();
}

async function runBundledSpineboy(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  await openBundledExample(page, "Spineboy");
  await button("Edit mesh").click({ timeout: 15_000 });
  await page.waitForFunction(() => document.querySelectorAll("[data-vertex]").length > 0);
  assert((await page.locator("[data-vertex]").count()) > 0, "Spineboy opens geometry handles");
  assert.equal(await page.locator(".brushControls").count(), 0);
  const selectedBefore = await selectedJoint(page);
  await page.locator(".tree button").filter({ hasText: "hip" }).first().click();
  assert.equal(await selectedJoint(page), selectedBefore, "Spineboy geometry editing keeps the selected bone");
  let moved = false;
  const vertexCount = await page.locator("[data-vertex]").count();
  for (let index = 0; index < vertexCount && !moved; index += 1) {
    const box = await page.locator(`[data-vertex="${index}"]`).boundingBox();
    if (!box) continue;
    const startX = box.x + box.width / 2, startY = box.y + box.height / 2;
    const hit = await page.evaluate(({ x, y }) =>
      document.elementFromPoint(x, y)?.getAttribute("data-vertex"), { x: startX, y: startY });
    if (hit !== String(index)) continue;
    await page.mouse.click(startX, startY);
    const handle = `[data-vertex="${index}"]`;
    const before = Number(await page.locator(handle).getAttribute("cx"));
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 24, startY, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(150);
    const after = Number(await page.locator(handle).getAttribute("cx"));
    if (Math.abs(after - before) > 2) {
      moved = true;
      await button("Undo").click();
      await page.waitForFunction(
        ([selector, cx]) => Math.abs(Number(document.querySelector(selector)?.getAttribute("cx")) - cx) < 0.5,
        [handle, before],
      );
    }
  }
  assert.equal(moved, true, "Spineboy vertex drag moves geometry");
  await button("Done").click();
  await page.waitForFunction(() => document.querySelectorAll("[data-vertex]").length === 0);
  // An image bone selection still opens the skin's eligible displayed mesh.
  await page.locator(".tree button").filter({ hasText: "rear-thigh" }).first().click();
  assert.equal(await selectedJoint(page), "rear-thigh");
  await button("Edit mesh").click({ timeout: 15_000 });
  await page.waitForFunction(() => document.querySelectorAll("[data-vertex]").length > 0);
  assert((await page.locator("[data-vertex]").count()) > 0, "Spineboy opens from an image bone");
  await button("Done").click();
  await page.waitForFunction(() => document.querySelectorAll("[data-vertex]").length === 0);
}

async function runBundledOrbit(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  await openBundledExample(page, "Orbit");
  const edit = button("Edit mesh");
  await edit.waitFor();
  assert.equal(await edit.getAttribute("aria-disabled"), "true", "Orbit has no mesh to edit");
  assert.equal(await edit.getAttribute("title"), "No mesh attachments in this skin");
  const box = await edit.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await settle(page);
  const hint = page.locator('.meshTools [role="status"]');
  await hint.filter({ hasText: "rigid sprites" }).waitFor();
  assert.equal(await page.locator("[data-vertex]").count(), 0);
  assert.equal(await button("Done").count(), 0);
  const before = await selectedJoint(page);
  await page.locator(".tree button").filter({ hasText: "Pelvis" }).first().click();
  assert.notEqual(await selectedJoint(page), before, "missing mesh hint does not lock stage selection");
  assert.equal(await hint.isVisible(), true);
}

async function runLinkedMesh(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  await openProject(page, linkFixture, "Edit mesh linked");
  await button("Edit mesh").click({ timeout: 15_000 });
  const picker = page.getByLabel("Mesh attachment", { exact: true });
  await picker.waitFor();
  const options = await picker.locator("option").evaluateAll((nodes) => nodes.map((node) => ({
    value: node.value,
    text: node.textContent ?? "",
  })));
  const editable = options.find((option) => option.text.includes("strip"));
  const linked = options.find((option) => option.text.includes("panel-link"));
  assert(editable && linked, "linked fixture lists the link and another visible mesh");
  if ((await picker.inputValue()) !== linked.value) await picker.selectOption(linked.value);
  const message = page.locator('.meshTools [role="status"]')
    .filter({ hasText: 'Linked mesh. Edit source attachment "source"' });
  await message.waitFor();
  assert.equal(await page.locator("[data-vertex]").count(), 0, "linked mesh shows no handles");
  const before = await selectedJoint(page);
  await page.locator(".tree button").filter({ hasText: "Trim" }).first().click();
  assert.equal(await selectedJoint(page), "Trim", "linked mesh notice does not lock selection");
  assert.notEqual(before, "Trim");
  await picker.selectOption(editable.value);
  await page.waitForFunction(() => document.querySelectorAll("[data-vertex]").length > 0);
  assert.equal(await page.locator("[data-vertex]").count(), 3, "visible mesh becomes editable");
  await button("Done").click();
  await page.waitForFunction(() => document.querySelectorAll("[data-vertex]").length === 0);
}

async function runBundledImageMeshes(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  for (const [example, skin, bone, minimum] of [
    ["Mix and Match", "mix-and-match", "neck", 1],
    ["Vine", "vine", "vine-control2", 100],
  ]) {
    await openBundledExample(page, example, skin);
    await page.locator(".tree button").filter({ hasText: new RegExp(`^${bone}$`) }).first().click();
    await button("Edit mesh").click({ timeout: 15_000 });
    await page.waitForFunction(() => document.querySelectorAll("[data-vertex]").length > 0);
    assert((await page.locator("[data-vertex]").count()) >= minimum,
      `${example} opens geometry handles from an image bone`);
    await button("Done").click();
    await page.waitForFunction(() => document.querySelectorAll("[data-vertex]").length === 0);
  }
}

try {
  browser = await engine.launch(engineName === "chromium"
    ? {
        executablePath: process.env.CHROMIUM_PATH,
        args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
      }
    : {});
  async function runScenario(scenario) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await scenario(page);
    assert.deepEqual(errors, [], "no page errors");
    await context.close();
  }

  await runScenario(runImageConversion);
  await runScenario(runExistingMesh);
  await runScenario(runBundledSpineboy);
  await runScenario(runBundledOrbit);
  await runScenario(runLinkedMesh);
  await runScenario(runBundledImageMeshes);
  console.log(`${engineName} ${browser.version()}: Edit mesh button checks passed`);
} finally {
  await browser?.close();
  await server.close();
}
