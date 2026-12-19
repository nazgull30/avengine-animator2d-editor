// Mesh vertex selection across the stage overlay and the setup editor.
//
//   npm run build
//   node tests/mesh-vertex-selection.mjs <capture-dir>
//   BROWSER=webkit node tests/mesh-vertex-selection.mjs <capture-dir>
//
// A synthetic project carries two mesh attachments on two bones. With the
// second bone selected and **Bone influence** on, the overlay draws that mesh's
// vertices; **Edit mesh** must open the same mesh rather than the first one in
// the skin, and its handles must sit exactly where the overlay markers are at
// device-pixel ratios 1 and 2 and after zooming. In **Animate** the visible
// vertices are not handles: the deformation keys live in **Slot keys** →
// **Mesh deformation**. Every check is a text or geometry metric; no image is
// written or compared.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { preview } from "vite";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/mesh-vertex-selection.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

const point = (x, y) => ({ x, y });
const transform = { translation: point(0, 0), rotation_rad: 0, scale: point(1, 1) };
const PANEL = [point(-160, -40), point(-80, -40), point(-120, 40), point(-60, 40)];
const STRIP = [point(0, 0), point(140, 0), point(100, 90)];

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

const document = {
  schema_version: 3,
  name: "Two meshes",
  units: { pixels_per_unit: 1 },
  skeleton: {
    nodes: [
      { id: "root", name: "Root", parent: null, rest: transform, local: transform, length: null },
      { id: "trim", name: "Trim", parent: "root", rest: transform, local: transform, length: 160 },
      {
        id: "marker",
        name: "Marker",
        parent: "root",
        rest: { translation: point(-160, 120), rotation_rad: 0, scale: point(1, 1) },
        local: { translation: point(-160, 120), rotation_rad: 0, scale: point(1, 1) },
        length: 40,
      },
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

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
const engine = process.env.BROWSER === "webkit" ? webkit : chromium;
const engineName = process.env.BROWSER === "webkit" ? "webkit" : "chromium";
let browser;

/** Shared overlay projection and the setup handle it must match. */
async function projection(page) {
  return page.evaluate(() => {
    const overlay = document.querySelector(".meshOverlays");
    const rect = overlay.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      origin: overlay.dataset.origin.split(",").map(Number),
      scale: Number(overlay.dataset.scale),
      markers: Number(overlay.dataset.markers),
      deform: Number(overlay.dataset.deform),
    };
  });
}

function predicted(view, vertex) {
  return [
    view.left + view.origin[0] + vertex.x * view.scale,
    view.top + view.origin[1] - vertex.y * view.scale,
  ];
}

async function handleCenter(page, index) {
  const box = await page.locator(`[data-vertex="${index}"]`).boundingBox();
  assert(box, `vertex ${index} has a handle`);
  return [box.x + box.width / 2, box.y + box.height / 2];
}

async function selectedJoint(page) {
  return (await page.locator(".tree .selected button[aria-pressed]").first().innerText()).trim();
}

async function openFixture(page) {
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").first().waitFor({ timeout: 60_000 });
  const pending = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await (await pending).setFiles({
    name: "two-meshes.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(document)),
  });
  await page.getByText("Two meshes", { exact: true }).first().waitFor();
  await page.getByRole("button", { name: "Setup", exact: true }).click();
  await page.getByText("Trim", { exact: true }).first().click();
  await page.getByRole("button", { name: "Bone influence", exact: true }).click();
  await page.getByLabel("Influence mesh", { exact: true }).selectOption({ label: "Strip · strip" });
  await page.waitForFunction(
    () => Number(document.querySelector(".meshOverlays")?.dataset.markers) === 3,
    undefined,
    { timeout: 30_000 },
  );
}

async function runRatio(deviceScaleFactor) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const dpr = `${deviceScaleFactor}x`;
  await openFixture(page);

  const before = await projection(page);
  assert.equal(before.markers, 3, `${dpr} the influenced mesh draws its three markers`);

  await button("Edit mesh").click();
  const picker = page.getByLabel("Mesh attachment", { exact: true });
  assert.equal(
    await picker.inputValue(),
    JSON.stringify(["default", "trim", "strip"]),
    `${dpr} Edit mesh opens the influenced mesh, not the first mesh in the skin`,
  );
  assert.equal(await page.locator("[data-vertex]").count(), 3, `${dpr} only that mesh has handles`);

  const first = await handleCenter(page, 0);
  const expected = predicted(before, STRIP[0]);
  const elsewhere = predicted(before, PANEL[0]);
  assert(
    Math.hypot(first[0] - expected[0], first[1] - expected[1]) < 0.75,
    `${dpr} handle 0 sits on its overlay marker (${first} vs ${expected})`,
  );
  assert(
    Math.hypot(first[0] - elsewhere[0], first[1] - elsewhere[1]) > 50,
    `${dpr} handle 0 is not the hidden panel mesh`,
  );

  // Bone joints, artwork and misses behind the vertex layer must not move
  // the selected joint; hierarchy clicks and keyboard activation must not
  // either until the geometry editor closes.
  const frozen = async (label) => {
    assert.equal(await selectedJoint(page), "Trim", `${dpr} ${label} keeps the selected bone`);
    assert.equal(await page.locator("[data-vertex]").count(), 3, `${dpr} ${label} keeps the geometry editor open`);
  };
  await page.mouse.click(...predicted(before, point(-160, 120)));
  await frozen("a bone joint");
  await page.mouse.click(...predicted(before, PANEL[0]));
  await frozen("artwork away from the mesh");
  await page.mouse.click(...predicted(before, point(-240, 220)));
  await frozen("a stage miss");
  const rootRow = page.locator(".tree button").filter({ hasText: "Root" }).first();
  await rootRow.click();
  await frozen("a hierarchy click");
  await rootRow.focus();
  await page.keyboard.press("Enter");
  await frozen("a keyboard hierarchy pick");

  await button("Zoom in").click();
  await button("Zoom in").click();
  await page.waitForTimeout(150);
  const zoomed = await projection(page);
  const zoomedHandle = await handleCenter(page, 0);
  const zoomedExpected = predicted(zoomed, STRIP[0]);
  assert(
    Math.hypot(zoomedHandle[0] - zoomedExpected[0], zoomedHandle[1] - zoomedExpected[1]) < 0.75,
    `${dpr} zoom keeps handles on their markers (${zoomedHandle} vs ${zoomedExpected})`,
  );

  await page.locator('[data-vertex="0"]').click();
  assert.match(
    await page.locator(".meshTools").innerText(),
    /Vertex 0/,
    `${dpr} clicking a handle selects the vertex`,
  );
  assert.equal(await selectedJoint(page), "Trim", `${dpr} a vertex over the root joint keeps the bone`);
  const [x, y] = await handleCenter(page, 0);
  const cx = Number(await page.locator('[data-vertex="0"]').getAttribute("cx"));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 30, y - 12, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  const moved = Number(await page.locator('[data-vertex="0"]').getAttribute("cx"));
  assert(moved - cx > 20, `${dpr} dragging a handle moves the rest vertex (${cx} to ${moved})`);
  assert.match(await page.locator(".meshTools").innerText(), /Vertex 0/);

  await button("Undo").click();
  await page.waitForFunction(
    (before) => Math.abs(Number(document.querySelector('[data-vertex="0"]')?.getAttribute("cx")) - before) < 0.5,
    cx,
  );
  await button("Redo").click();
  await page.waitForFunction(
    (after) => Math.abs(Number(document.querySelector('[data-vertex="0"]')?.getAttribute("cx")) - after) < 0.5,
    moved,
  );
  // Alt belongs to the stage while Edit mesh is open: the vertex layer has to
  // hand the pointer over, so the gesture pans the camera and edits nothing.
  // Handle coordinates are projections, so the vertex follows the camera; the
  // invariant is its offset from the camera origin and an untouched revision.
  const still = await projection(page);
  const anchor = await handleCenter(page, 0);
  const anchorCx = Number(await page.locator('[data-vertex="0"]').getAttribute("cx"));
  const footer = await page.locator("footer").innerText();
  await page.keyboard.down("Alt");
  await page.mouse.move(anchor[0], anchor[1]);
  await page.mouse.down();
  await page.mouse.move(anchor[0] + 40, anchor[1] + 24, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await page.waitForTimeout(200);
  const panned = await projection(page);
  assert(
    Math.hypot(panned.origin[0] - still.origin[0], panned.origin[1] - still.origin[1]) > 10,
    `${dpr} Alt-drag pans the camera (origin ${still.origin} to ${panned.origin})`
  );
  const pannedCx = Number(await page.locator('[data-vertex="0"]').getAttribute("cx"));
  assert(
    Math.abs(pannedCx - panned.origin[0] - (anchorCx - still.origin[0])) < 0.5,
    `${dpr} Alt-drag moves the camera and not the vertex (${anchorCx} to ${pannedCx})`
  );
  assert.equal(await page.locator("footer").innerText(), footer, `${dpr} Alt-drag edits nothing`);

  // A miss on a bone after the camera moved is still a miss, so the exit
  // alone restores the normal stage pick.
  await page.mouse.click(...predicted(panned, point(-160, 120)));
  assert.equal(await selectedJoint(page), "Trim", `${dpr} a bone miss after panning keeps the bone`);
  await page.keyboard.press("Escape");
  assert.equal(await selectedJoint(page), "Trim", `${dpr} Escape keeps the selected bone`);
  assert.equal(await page.locator("[data-vertex]").count(), 3, `${dpr} Escape keeps the vertex layer open`);


  // A mode change unmounts the geometry editor and releases the selection
  // guard, so the hierarchy works again in Animate.
  await button("Animate").click();
  await page.waitForTimeout(200);
  assert.equal(await page.locator("[data-vertex]").count(), 0, `${dpr} a mode change closes the vertex layer`);
  await page.locator(".tree button").filter({ hasText: "Root" }).first().click();
  assert.equal(await selectedJoint(page), "Root", `${dpr} a mode change restores normal selection`);
  await button("Setup").click();
  await button("Edit mesh").click();
  await page.waitForFunction(() => document.querySelectorAll("[data-vertex]").length === 3);
  await button("Done").click();
  await page.waitForTimeout(150);
  assert.equal(await page.locator("[data-vertex]").count(), 0, `${dpr} Done closes the vertex layer`);
  await page.mouse.click(...predicted(panned, point(-160, 120)));
  await page.waitForTimeout(150);
  assert.equal(await selectedJoint(page), "Marker", `${dpr} exit restores normal bone picks`);
  await page.locator(".tree button").filter({ hasText: "Trim" }).first().click();
  assert.equal(await selectedJoint(page), "Trim", `${dpr} the hierarchy selects again after exit`);
  await button("Animate").click();
  await page.waitForTimeout(300);
  assert.equal(await button("Edit mesh").count(), 0, `${dpr} Animate offers no geometry editor`);
  assert.equal(await page.locator("[data-vertex]").count(), 0, `${dpr} Animate has no vertex handles`);
  const animated = await projection(page);
  assert.equal(animated.markers, 3, `${dpr} the influence overlay stays visible in Animate`);

  const slotKeys = page.getByRole("region", { name: "Slot keys" });
  const keys = slotKeys.getByRole("group", { name: "Mesh deformation" });
  await keys.waitFor();
  await keys.locator("select").first().selectOption("1");
  await keys.locator('input[name="x"]').fill("5");
  await keys.locator('input[name="y"]').fill("3");
  await keys.getByRole("button", { name: "Set key", exact: true }).click();
  await page.waitForFunction(
    () => Number(document.querySelector(".meshOverlays")?.dataset.deform) === 1,
    undefined,
    { timeout: 10_000 },
  );
  assert.match(await keys.innerText(), /1 offsets/, `${dpr} the deform key is listed`);
  assert.equal(await page.locator("[data-vertex]").count(), 0, `${dpr} keying adds no handles`);

  await button("Undo").click();
  await page.waitForFunction(
    () => Number(document.querySelector(".meshOverlays")?.dataset.deform) === 0,
    undefined,
    { timeout: 10_000 },
  );
  assert.doesNotMatch(await keys.innerText(), /1 offsets/, `${dpr} undo removes the deform key`);
  await button("Redo").click();
  await page.waitForFunction(
    () => Number(document.querySelector(".meshOverlays")?.dataset.deform) === 1,
    undefined,
    { timeout: 10_000 },
  );
  assert.match(await keys.innerText(), /1 offsets/, `${dpr} redo restores the deform key`);

  if (deviceScaleFactor === 2) {
    await button("Help").click();
    const dialog = page.getByRole("dialog", { name: "Animator Help" });
    await dialog.waitFor();
    const search = dialog.getByLabel("Search Help");
    await search.fill("Edit mesh");
    await search.press("Enter");
    const article = dialog.getByRole("article");
    await article.getByRole("heading", { name: "Mesh geometry and deformation" }).waitFor();
    const text = await article.innerText();
    assert.match(text, /Bone influence/);
    assert.match(text, /Mesh deformation/);
    assert.match(text, /Set key/);
    assert.match(text, /overlay rather than drag handles/);
    await page.getByRole("button", { name: "Close Help" }).click();
  }

  assert.deepEqual(errors, [], `${dpr} no page errors`);
  await context.close();
  console.log(`${dpr} PASS influenced-mesh selection, drag, zoom, Animate deform keys`);
}

try {
  browser = await engine.launch(engineName === "chromium"
    ? {
        executablePath: process.env.CHROMIUM_PATH,
        args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
      }
    : {});
  for (const ratio of [1, 2]) await runRatio(ratio);
  console.log(`${engineName} ${browser.version()}: mesh vertex selection checks passed`);
} finally {
  await browser?.close();
  await server.close();
}
