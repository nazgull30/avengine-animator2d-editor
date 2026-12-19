// Loopback Chromium check for the manual mesh weight authoring workflow.
//
//   npm run build
//   NODE_PATH=/tmp/pw166/node_modules node tests/mesh-weight-authoring.mjs <capture-dir>
//
// One synthetic rig carries a single image part on the hip slot, with a knee
// joint below it. The PNG is generated in the capture directory, so no binary
// asset is committed. The run opens the project, binds the artwork, then walks
// the workflow the Help topic documents: convert the part without a chain and
// undo that, convert it rigidly and undo and redo that, convert it into a
// deformable contour mesh with normalized automatic weights, undo and redo
// that, inspect one vertex, lock a bone, refuse a rigid bind against the lock,
// change the other share numerically, undo that, paint a real stroke on the
// stage, and confirm mesh-mode selection isolation. Every assertion is text or
// a numeric weight; screenshots are written to the capture directory and never
// compared.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/mesh-weight-authoring.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

const point = (x, y) => ({ x, y });
const transform = (translation = point(0, 0)) => ({
  translation,
  rotation_rad: 0,
  scale: point(1, 1),
});

const document = {
  schema_version: 1,
  name: "Weight part",
  units: { pixels_per_unit: 1 },
  textures: { body: "parts/body.png" },
  skeleton: {
    nodes: [
      { id: "root", name: "Root", parent: null, rest: transform(), local: transform(), length: null },
      { id: "hip", name: "Hip", parent: "root", rest: transform(point(0, 40)), local: transform(point(0, 40)), length: 90 },
      { id: "knee", name: "Knee", parent: "hip", rest: transform(point(0, -90)), local: transform(point(0, -90)), length: 90 },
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

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
const report = {};

try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const button = (name) => page.getByRole("button", { name, exact: true });
  const panel = page.locator('section[aria-label="Mesh weights"]');
  const tools = page.locator('section[aria-label="Image bindings"]');
  const text = async (locator) => (await locator.innerText()).replaceAll("\n", " ");
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => resolve()),
          ),
        ),
    );
  const share = async (bone) =>
    Number(await panel.getByLabel(`Weight of ${bone}`, { exact: true }).inputValue());
  const selectedJoint = async () =>
    (await page.locator(".tree .selected button[aria-pressed]").first().innerText()).trim();

  // A 16x16 PNG: a solid ring with transparent corners, so the traced contour
  // has an interior and the grid step adds lattice vertices.
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").first().waitFor();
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
  const png = join(dir, "body-16.png");
  await writeFile(png, Buffer.from(data.split(",")[1], "base64"));
  await writeFile(join(dir, "fixture.json"), JSON.stringify(document));

  const chooser = page.waitForEvent("filechooser");
  await button("Open").click();
  await (await chooser).setFiles(join(dir, "fixture.json"));
  await page.locator(".stage canvas").first().waitFor();
  await page.getByText("Weight part", { exact: true }).first().waitFor();
  await button("Setup").click();

  // Bind the artwork through the existing image assets panel.
  await tools.waitFor();
  if ((await tools.locator("select").inputValue()) !== "body")
    await tools.locator("select").selectOption("body");
  const bytes = page.waitForEvent("filechooser");
  await tools.getByRole("button").first().click();
  await (await bytes).setFiles(png);
  await tools.getByText("body-16.png").waitFor();
  await settle();
  await page.screenshot({ path: join(dir, "01-bound.png") });

  // Opening the panel on the slot bone itself leaves no chain to weight, which is
  // the MCP `contour` without a chain: the image becomes an unweighted contour
  // mesh that follows its slot bone, in one revision.
  await page.locator(".tree button").filter({ hasText: "Hip" }).first().click();
  assert.equal(await selectedJoint(), "Hip");
  await button("Mesh weights").click();
  await panel.waitFor();
  await panel.getByText("image part").waitFor();
  assert.match(await text(panel), /hip · base layer · image part/);
  // The sprite keeps following its slot bone: opening the panel is not a
  // conversion, so the part gains no mesh vertices and no undo step.
  assert.equal(
    await page.locator("[data-weight-vertex]").count(),
    0,
    "an image sprite stays an image until a conversion button is pressed",
  );
  await panel.getByLabel("Contour grid step", { exact: true }).fill("8");
  await page.screenshot({ path: join(dir, "02-panel.png") });
  await panel.getByRole("button", { name: "Make deformable mesh", exact: true }).click();
  await page.waitForFunction(
    () =>
      /press Auto weights/.test(
        document.querySelector('section[aria-label="Mesh weights"]')?.textContent ?? "",
      ),
    undefined,
    { timeout: 30_000 },
  );
  assert.match(
    await text(panel),
    /Select a joint below hip and press Auto weights/,
    "a conversion without a chain leaves the contour unweighted",
  );
  assert.match(await text(panel), /This mesh has no weights yet/);
  await page.screenshot({ path: join(dir, "02b-unweighted.png") });
  await button("Undo").click();
  await panel.getByRole("button", { name: "Make deformable mesh", exact: true }).waitFor();
  assert.match(await text(panel), /image part/, "one undo restores the image");
  await button("Close mesh weights").click();

  // Select the chain tip before the panel opens again: mesh mode then owns the
  // stage, and a hierarchy pick cannot change the bone under the panel.
  await page.locator(".tree button").filter({ hasText: "Knee" }).first().click();
  assert.equal(await selectedJoint(), "Knee");
  await button("Mesh weights").click();
  await panel.waitFor();
  await panel.getByText("image part").waitFor();
  await panel.getByLabel("Contour grid step", { exact: true }).fill("8");

  // A rigid bind on an image writes nothing: the sprite already follows the
  // slot bone, which is what the MCP tool answers with `changed: false`, so no
  // conversion happens and the part gains no geometry.
  await panel.getByRole("button", { name: "Bind rigidly to hip", exact: true }).click();
  await page.waitForFunction(
    () =>
      /already follows hip/.test(
        document.querySelector('section[aria-label="Mesh weights"]')?.textContent ?? "",
      ),
    undefined,
    { timeout: 30_000 },
  );
  assert.equal(await page.locator("[data-weight-vertex]").count(), 0, "a rigid sprite bind converts nothing");
  assert.match(await text(panel), /image part/);
  await page.screenshot({ path: join(dir, "02c-rigid-sprite.png") });

  // The conversion is its own explicitly labelled action: a rigid contour mesh
  // binds every vertex to the slot bone in one undoable revision.
  await panel.getByRole("button", { name: "Make rigid contour mesh", exact: true }).click();
  await page.waitForFunction(
    () => /Rigid contour mesh/.test(document.querySelector('section[aria-label="Mesh weights"]')?.textContent ?? ""),
    undefined,
    { timeout: 30_000 },
  );
  assert.match(await text(panel), /Rigid contour mesh: \d+ vertices at full weight on hip/);
  assert.match(await text(panel), /Total 100%/);
  assert.equal(await share("hip"), 1);
  await page.screenshot({ path: join(dir, "03-rigid.png") });
  // A conversion starts in paint mode, so release the brush before picking a
  // vertex on the stage.
  await panel.getByRole("button", { name: "Paint weights", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll("[data-weight-vertex]").length > 0);

  // The conversion and the rigid weighting are one atomic revision, so a single
  // undo restores the image part and a single redo brings the weighted mesh
  // back.
  await button("Undo").click();
  await panel.getByRole("button", { name: "Make deformable mesh", exact: true }).waitFor();
  assert.match(await text(panel), /image part/, "one undo restores the image part");
  await button("Redo").click();
  // The redo restores the weighted mesh; the conversion notice belongs to the
  // revision it described, so the test reads the mesh itself instead of it.
  await page.waitForFunction(
    () =>
      document.querySelector('section[aria-label="Mesh weights"] .influenceBone')
        ?.textContent === "hip",
    undefined,
    { timeout: 30_000 },
  );
  assert.equal(await share("hip"), 1, "one redo restores the rigid weights");
  await button("Undo").click();
  await panel.getByRole("button", { name: "Make deformable mesh", exact: true }).waitFor();

  // The deformable path converts and weights the hip-to-knee chain in one click.
  await panel.getByRole("button", { name: "Make deformable mesh", exact: true }).click();
  await page.waitForFunction(
    () => /Deformable contour mesh/.test(document.querySelector('section[aria-label="Mesh weights"]')?.textContent ?? ""),
    undefined,
    { timeout: 30_000 },
  );
  const converted = await text(panel);
  assert.match(converted, /Deformable contour mesh: \d+ vertices weighted across hip → knee/);
  assert.match(converted, /Total 100%/);
  const bones = await panel.locator(".influenceBone").allInnerTexts();
  assert.deepEqual(bones, ["hip", "knee"], "both chain bones influence the mesh");
  await page.screenshot({ path: join(dir, "04-deformable.png") });
  // The expanded brush toolbar is a stage overlay, so the fit reserves the height
  // it really occupies: no influence marker is drawn under it and every vertex
  // stays reachable without moving the camera by hand.
  await panel.getByRole("button", { name: "Paint weights", exact: true }).waitFor();
  // A fit-to-view reserves the expanded toolbar; the toolbar is not a pane, so
  // only this explicit fit frames for it and the stage never jumps on its own.
  await button("Fit").click();
  await page.waitForTimeout(300);
  const toolbar = page.locator(".influenceLegend");
  await toolbar.getByRole("button", { name: "Collapse brush controls", exact: true }).waitFor();
  const toolbarBox = await toolbar.boundingBox();
  assert(toolbarBox, "the brush toolbar is on the stage");
  const drawnTop = await page.evaluate(() => {
    const canvas = document.querySelector(".meshOverlays canvas");
    const frame = canvas.getBoundingClientRect();
    const ratio = canvas.width / (canvas.clientWidth || 1);
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    for (let y = 0; y < canvas.height; y++)
      for (let x = 0; x < canvas.width; x++)
        if (pixels[(y * canvas.width + x) * 4 + 3] > 0) return frame.top + y / ratio;
    return null;
  });
  assert(drawnTop !== null, "the influence overlay draws the weighted mesh");
  assert(
    drawnTop > toolbarBox.y + toolbarBox.height,
    `the top of the mesh (${drawnTop}) stays below the expanded toolbar (${toolbarBox.y + toolbarBox.height})`
  );
  await page.screenshot({ path: join(dir, "04b-toolbar.png") });

  // The collapse control gives the stage back without a fit: the toolbar shrinks
  // while the camera keeps exactly the framing it had.
  const cameraKeyOf = () =>
    page.locator(".meshOverlays").evaluate((node) => [node.dataset.scale, node.dataset.origin]);
  const cameraBefore = await cameraKeyOf();
  await toolbar.getByRole("button", { name: "Collapse brush controls", exact: true }).click();
  await page.waitForTimeout(200);
  const collapsedBox = await toolbar.boundingBox();
  assert(collapsedBox && collapsedBox.height < toolbarBox.height, "the toolbox collapses");
  assert.deepEqual(await cameraKeyOf(), cameraBefore, "collapsing the toolbar keeps the camera");
  await toolbar.getByRole("button", { name: "Expand brush controls", exact: true }).click();
  await page.waitForTimeout(200);
  await panel.getByRole("button", { name: "Paint weights", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll("[data-weight-vertex]").length > 0);
  // The hotspot is a ring, so the top vertex is clickable and selecting it keeps
  // the influence colour underneath: only the pixels around it change.
  const topHotspot = await page.locator("[data-weight-vertex]").evaluateAll((nodes) =>
    nodes
      .map((node) => ({ index: Number(node.dataset.weightVertex), ...node.getBoundingClientRect().toJSON() }))
      .sort((a, b) => a.top - b.top)[0],
  );
  const hotspotCentre = [topHotspot.x + topHotspot.width / 2, topHotspot.y + topHotspot.height / 2];
  const influencePixel = () =>
    page.evaluate(({ cx, cy }) => {
      const canvas = document.querySelector(".meshOverlays canvas");
      const frame = canvas.getBoundingClientRect();
      const ratio = canvas.width / (canvas.clientWidth || 1);
      const x = Math.round((cx - frame.left) * ratio);
      const y = Math.round((cy - frame.top) * ratio);
      return Array.from(canvas.getContext("2d").getImageData(x, y, 1, 1).data);
    }, { cx: hotspotCentre[0], cy: hotspotCentre[1] });
  const colourBefore = await influencePixel();
  await page.mouse.click(hotspotCentre[0], hotspotCentre[1]);
  await settle();
  assert.equal(
    await panel.getByLabel("Mesh weight vertex", { exact: true }).inputValue(),
    String(topHotspot.index),
    "the top vertex hotspot is clickable",
  );
  assert(colourBefore[3] > 0, "the vertex draws its influence colour");
  assert.deepEqual(
    await influencePixel(),
    colourBefore,
    "the selection ring leaves the influence colour visible",
  );
  await page.screenshot({ path: join(dir, "04c-selection-ring.png") });
  // The deformable conversion is one revision as well: one undo restores the
  // image part and one redo restores the weighted contour mesh.
  await button("Undo").click();
  await panel.getByRole("button", { name: "Make deformable mesh", exact: true }).waitFor();
  assert.match(
    await text(panel),
    /image part/,
    "one undo restores the image part after weighting",
  );
  await button("Redo").click();
  await page.waitForFunction(
    () =>
      document.querySelectorAll('section[aria-label="Mesh weights"] .influenceBone').length === 2,
    undefined,
    { timeout: 30_000 },
  );
  assert.deepEqual(
    await panel.locator(".influenceBone").allInnerTexts(),
    ["hip", "knee"],
    "one redo restores the deformable weights",
  );

  // Inspect vertex 0: both chain bones share it and the total is one.
  await panel.getByLabel("Mesh weight vertex", { exact: true }).fill("0");
  await settle();
  const hip0 = await share("hip");
  const knee0 = await share("knee");
  assert.ok(Math.abs(hip0 + knee0 - 1) < 1e-6, `vertex 0 sums to 1 (${hip0} + ${knee0})`);
  assert.ok(await page.locator('[data-weight-vertex="0"]').count(), "vertex 0 has a stage hotspot");
  assert.equal(
    await page.locator("[data-weight-vertex]").count(),
    16,
    "every mesh vertex is pickable on the stage",
  );

  // Pick vertex 1 on its stage hotspot, then move its hip share numerically.
  await page.locator('[data-weight-vertex="1"]').click();
  await settle();
  assert.equal(
    await panel.getByLabel("Mesh weight vertex", { exact: true }).inputValue(),
    "1",
    "a stage hotspot selects its vertex",
  );
  const hip1 = await share("hip");
  const knee1 = await share("knee");
  assert.ok(Math.abs(hip1 + knee1 - 1) < 1e-6, "vertex 1 sums to 1 before the edit");
  const hipField = panel.getByLabel("Weight of hip", { exact: true });
  await hipField.fill("0.2");
  await hipField.press("Enter");
  await page.waitForFunction(
    (want) =>
      Math.abs(
        Number(document.querySelector('input[aria-label="Weight of hip"]').value) - want,
      ) < 1e-3,
    0.2,
    { timeout: 10_000 },
  );
  assert.ok(Math.abs((await share("hip")) - 0.2) < 1e-3, "the typed share commits");
  assert.ok(Math.abs((await share("knee")) - 0.8) < 1e-3, "the free bone takes the remainder");
  assert.match(await text(panel), /Total 100%/);
  await page.screenshot({ path: join(dir, "05-numeric.png") });

  // Undo returns the automatic share of that vertex.
  await button("Undo").click();
  await page.waitForFunction(
    (before) =>
      Math.abs(
        Number(document.querySelector('input[aria-label="Weight of hip"]').value) - before,
      ) < 1e-3,
    hip1,
    { timeout: 10_000 },
  );
  assert.ok(Math.abs((await share("hip")) - hip1) < 1e-3, "undo returns the automatic share");

  // Lock the hip at vertex 1: its field becomes read-only and the knee keeps
  // the remainder, because a locked cell is never rewritten.
  await panel.getByLabel("Lock hip at vertex 1", { exact: true }).click();
  await page.waitForFunction(
    () =>
      /hip locked at vertex 1/.test(
        document.querySelector('section[aria-label="Mesh weights"]')?.textContent ?? "",
      ),
  );
  assert.equal(
    await panel.getByLabel("Weight of hip", { exact: true }).isDisabled(),
    true,
    "a locked cell cannot be typed over",
  );
  assert.ok(
    Math.abs((await share("knee")) - (1 - hip1)) < 1e-3,
    "the free bone holds exactly the locked budget",
  );
  await page.screenshot({ path: join(dir, "06-locked.png") });

  // A rigid bind cannot rewrite that locked cell, so the whole request is
  // refused and every share stays where it was, like the MCP tool's atomic
  // refusal of a conflicting manual payload.
  await panel.getByRole("button", { name: "Bind rigidly to hip", exact: true }).click();
  await page.waitForFunction(
    () =>
      /Unlock it before binding rigidly/.test(
        document.querySelector('section[aria-label="Mesh weights"]')?.textContent ?? "",
      ),
    undefined,
    { timeout: 30_000 },
  );
  assert.ok(Math.abs((await share("hip")) - hip1) < 1e-3, "a refused bind keeps the locked share");
  assert.ok(
    Math.abs((await share("knee")) - (1 - hip1)) < 1e-3,
    "a refused bind keeps the free share",
  );

  // Paint a real stroke over vertex 0, then confirm the lock at vertex 1 held.
  await panel.getByLabel("Mesh weight vertex", { exact: true }).fill("0");
  await settle();
  const paintedBefore = await share("knee");
  const box = await page.locator('[data-weight-vertex="0"]').boundingBox();
  assert(box, "vertex 0 has a hotspot");
  const centre = [box.x + box.width / 2, box.y + box.height / 2];
  await panel.getByRole("button", { name: "Paint weights", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector("[data-weight-vertex]"));
  await page.mouse.move(centre[0], centre[1]);
  await page.mouse.down();
  await page.mouse.move(centre[0] + 6, centre[1] + 4, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  await panel.getByRole("button", { name: "Paint weights", exact: true }).click();
  await page.waitForFunction(
    () => document.querySelectorAll("[data-weight-vertex]").length > 0,
  );
  await page.waitForTimeout(200);
  const painted = await share("knee");
  assert.ok(
    Math.abs(painted - paintedBefore) > 0.01,
    `the stroke changed vertex 0 (${paintedBefore} to ${painted})`,
  );
  assert.ok(Math.abs((await share("hip")) + painted - 1) < 1e-6, "the vertex still sums to 1");
  // A successful stroke moves the document past the refused bind, so the panel
  // drops that notice instead of showing a refusal that no longer applies.
  assert.doesNotMatch(
    await text(panel),
    /Unlock it before binding rigidly/,
    "a successful paint clears the refused bind notice",
  );
  await panel.getByLabel("Mesh weight vertex", { exact: true }).fill("1");
  await settle();
  assert.ok(
    Math.abs((await share("hip")) - hip1) < 1e-3,
    "the locked vertex survived the stroke",
  );
  report.paint = { paintedBefore, painted };
  await page.screenshot({ path: join(dir, "07-painted.png") });

  // Mesh mode isolates selection: hierarchy picks never swap the bone.
  await page.locator(".tree button").filter({ hasText: "Root" }).first().click();
  await settle();
  assert.equal(await selectedJoint(), "Knee", "a hierarchy pick keeps the bone in mesh mode");
  await button("Close mesh weights").click();
  await page.locator(".tree button").filter({ hasText: "Root" }).first().click();
  await settle();
  assert.equal(await selectedJoint(), "Root", "closing the panel restores normal selection");
  await page.screenshot({ path: join(dir, "08-closed.png") });

  await button("Help").click();
  const dialog = page.getByRole("dialog", { name: "Animator Help" });
  await dialog.waitFor();
  const search = dialog.getByLabel("Search Help");
  await search.fill("Mesh weights");
  await search.press("Enter");
  await dialog.getByRole("heading", { name: "Bind a part and author mesh weights" }).waitFor();
  const article = await dialog.getByRole("article").innerText();
  assert.match(article, /Make deformable mesh/);
  assert.match(article, /Make rigid contour mesh/);
  assert.match(article, /already follows/);
  assert.match(article, /Auto weights/);
  assert.match(article, /locked/i);
  await dialog.getByRole("button", { name: "Русский", exact: true }).click();
  await dialog.getByRole("heading", { name: "Привязка части и веса меша" }).waitFor();
  const russian = await dialog.getByRole("article").innerText();
  assert.match(russian, /Auto weights/);
  assert.match(russian, /Make rigid contour mesh/);
  assert.match(russian, /уже следует/);
  assert.match(russian, /Lock/);
  await page.screenshot({ path: join(dir, "09-help-ru.png") });
  await button("Close Help").click();

  assert.deepEqual(errors, [], "no page errors");
  console.log(JSON.stringify(report));
  console.log("chromium PASS rigid, deformable, auto weights, locks, numeric edit, paint, isolation, help");
} finally {
  await browser?.close();
  await server.close();
}
