// Mesh and weight overlays on the Rust stage, exercised in Chromium.
//
//   npm run build            # emits dist with the optional webgpu/ package
//   NODE_PATH=<modules> node tests/mesh-overlays-stage.mjs
//
// Two fixtures run on fresh pages at device-pixel ratios 1 and 2:
// - a weighted mesh with a lock, a corrective shape and a keyed deform track,
//   for the overlay accents, weight painting, camera, undo, redo and Escape;
// - the same mesh without blended previews, for vertex dragging, because an
//   active corrective or deform track correctly blocks geometry editing.
//
// Every check is a text metric: the overlay's primitive and accent counts, the
// shared origin and scale receipts, and the saved document before and after.
// No image is written or read.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const point = (x, y) => ({ x, y });
const transform = { translation: point(0, 0), rotation_rad: 0, scale: point(1, 1) };
const vertices = [point(-60, 40), point(20, 40), point(-20, 120)];
const triangles = [[0, 1, 2]];
const base = {
  schema_version: 3,
  name: "Weighted pennant",
  units: { pixels_per_unit: 1 },
  skeleton: {
    nodes: ["base", "end"].map((id, i) => ({
      id,
      name: id,
      parent: i ? "base" : null,
      rest: transform,
      local: transform,
      length: null,
    })),
  },
  slots: [
    {
      id: "cloth",
      name: "Cloth",
      bone: "base",
      layer: "art",
      default_attachment: "fabric",
      draw_order: 0,
    },
  ],
  default_skin: "default",
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [
        {
          slot: "cloth",
          attachments: [
            {
              id: "fabric",
              name: "Fabric",
              pivot: { offset: point(0, 0), rotation_rad: 0 },
              kind: {
                kind: "mesh",
                asset: "fabric",
                region: null,
                vertices,
                uvs: [point(0, 1), point(1, 1), point(0, 0)],
                triangles,
                bone_influences: [
                  { bone: "base", weights: [1, 0.5, 0] },
                  { bone: "end", weights: [0, 0.5, 1] },
                ],
                bone_weight_locks: [{ bone: "base", vertices: [1] }],
                corrective_shapes: [
                  {
                    id: "bend",
                    name: "Bend",
                    driver: "end",
                    from_deg: -90,
                    to_deg: 90,
                    offsets: [{ vertex: 2, offset: point(4, -3) }],
                  },
                ],
              },
            },
          ],
        },
      ],
    },
  ],
  layers: [{ id: "art", name: "Art", visible: true, locked: false, mask: null }],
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
      mesh_deform_tracks: [
        {
          attachment: "fabric",
          geometry: { vertices, triangles },
          keys: [
            {
              time_s: 0,
              offsets: [{ vertex: 0, offset: point(5, 0) }],
              interpolation: { mode: "linear" },
            },
          ],
        },
      ],
    },
  ],
};

/** The same mesh without previews, so geometry editing is not blocked. */
const editable = structuredClone(base);
delete editable.skins[0].slots[0].attachments[0].kind.corrective_shapes;
delete editable.clips[0].mesh_deform_tracks;

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;

/** Fresh page, project opened first, then an explicit Rust stage on the mesh. */
async function openFixture(deviceScaleFactor, doc, name) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());
  const button = (label) => page.getByRole("button", { name: label, exact: true });
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").first().waitFor();
  const pending = page.waitForEvent("filechooser");
  await button("Open").click();
  await (await pending).setFiles({
    name,
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(doc)),
  });
  await button("Bone influence").waitFor();
  await button("Setup").click();
  const fabric = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 8;
    canvas.getContext("2d").fillRect(0, 0, 8, 8);
    return canvas.toDataURL().split(",")[1];
  });
  await page.locator('.image-bindings input[type="file"]').setInputFiles({
    name: "fabric.png",
    mimeType: "image/png",
    buffer: Buffer.from(fabric, "base64"),
  });
  await page.getByText("Replace image", { exact: true }).waitFor();
  await page.getByLabel("Renderer").selectOption("webgpu");
  const host = page.locator('[data-renderer="webgpu"]');
  await host.waitFor();
  await page.waitForFunction(
    () => {
      const stage = document.querySelector('[data-renderer="webgpu"]');
      return stage && Number(stage.getAttribute("data-meshes")) > 0;
    },
    undefined,
    { timeout: 60_000 },
  );
  const save = async () => {
    const download = page.waitForEvent("download");
    await button("Save JSON").click();
    return JSON.parse(await readFile(await (await download).path(), "utf8"));
  };
  const weightsOf = (document) =>
    document.skins[0].slots[0].attachments[0].kind.bone_influences[0].weights;
  const vertexOf = (document) =>
    document.skins[0].slots[0].attachments[0].kind.vertices;
  return {
    context,
    page,
    errors,
    button,
    host,
    save,
    weightsOf,
    vertexOf,
    status: () =>
      page.locator(".rendererStatus").allTextContents().catch(() => []),
  };
}

/** Overlay receipts shared by both fixtures. */
async function receipt(page) {
  const { stage, mesh } = await page.evaluate(() => {
    const stage = document.querySelector('[data-renderer="webgpu"]');
    const mesh = document.querySelector(".meshOverlays");
    const surface = mesh.querySelector("canvas");
    return {
      stage: JSON.parse(stage.dataset.view || "{}"),
      mesh: {
        markers: Number(mesh.dataset.markers),
        locks: Number(mesh.dataset.locks),
        corrective: Number(mesh.dataset.corrective),
        deform: Number(mesh.dataset.deform),
        ratio: Number(mesh.dataset.ratio),
        scale: Number(mesh.dataset.scale),
        origin: mesh.dataset.origin.split(",").map(Number),
        css: [mesh.clientWidth, mesh.clientHeight],
        backing: [surface.width, surface.height],
      },
    };
  });
  return { ...mesh, stage };
}

async function showWeightOverlay(run) {
  await run.button("Bone influence").click();
  await run.page.locator(".meshOverlays").waitFor();
  await run.page.waitForFunction(
    () => Number(document.querySelector(".meshOverlays")?.dataset.markers) > 0,
    undefined,
    { timeout: 30_000 },
  );
}

try {
  browser = await chromium.launch({
    headless: false,
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-webgpu"],
  });
  const results = [];
  for (const deviceScaleFactor of [1, 2]) {
    const dpr = `${deviceScaleFactor}x`;

    // Part A: accents, camera and weight painting on a blended pose.
    const weighted = await openFixture(deviceScaleFactor, base, "weights.json");
    const { page, button, host } = weighted;
    await showWeightOverlay(weighted);
    const shown = await receipt(page);
    assert.equal(shown.markers, 3, `${dpr} every vertex carries a weight marker`);
    assert.ok(shown.locks >= 1, `${dpr} the locked weight keeps its square`);
    assert.equal(shown.corrective, 1, `${dpr} the corrective preview marks its vertex`);
    assert.equal(shown.deform, 1, `${dpr} the deform preview marks its vertex`);
    assert.equal(shown.ratio, deviceScaleFactor, `${dpr} overlay ratio`);
    assert.deepEqual(
      shown.backing,
      [Math.round(shown.css[0] * deviceScaleFactor), Math.round(shown.css[1] * deviceScaleFactor)],
      `${dpr} overlay backing follows the pane`,
    );
    assert.ok(
      Math.abs(shown.origin[0] - shown.stage.originX) < 0.5 &&
        Math.abs(shown.origin[1] - shown.stage.originY) < 0.5,
      `${dpr} overlay origin matches the stage receipt`,
    );
    assert.ok(
      Math.abs(shown.scale - shown.stage.scale) < 1e-9,
      `${dpr} overlay scale matches the stage scale`,
    );

    // Zoom keeps the overlay on the stage camera.
    const box = await host.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -240);
    await page.waitForFunction(
      (before) => {
        const mesh = document.querySelector(".meshOverlays");
        return mesh && Math.abs(Number(mesh.dataset.scale) - before) > 1e-6;
      },
      shown.scale,
      { timeout: 10_000 },
    );
    const zoomed = await receipt(page);
    assert.ok(zoomed.scale > shown.scale, `${dpr} the wheel zooms the overlay`);
    assert.ok(
      Math.abs(zoomed.origin[0] - zoomed.stage.originX) < 0.5 &&
        Math.abs(zoomed.origin[1] - zoomed.stage.originY) < 0.5,
      `${dpr} the zoomed overlay stays on the stage origin`,
    );

    // Weight painting: a stroke commits weights, Escape cancels one.
    const weightedBefore = await weighted.save();
    await button("Paint weights").click();
    await page.getByLabel("Brush operation").selectOption("reduce");
    const painted = async (cancel) => {
      const origin = (await receipt(page)).origin;
      const scale = Number(await page.locator(".meshOverlays").getAttribute("data-scale"));
      const canvasBox = await host.boundingBox();
      const x = canvasBox.x + origin[0] - 55 * scale;
      const y = canvasBox.y + origin[1] - 40 * scale;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 6, y, { steps: 2 });
      if (cancel) await page.keyboard.press("Escape");
      await page.mouse.up();
      await page.keyboard.press("Escape");
    };
    await painted(true);
    const cancelled = await weighted.save();
    assert.deepEqual(
      weighted.weightsOf(cancelled),
      weighted.weightsOf(weightedBefore),
      `${dpr} Escape cancels the stroke before it commits`,
    );
    await painted(false);
    const stroke = await weighted.save();
    assert.notDeepEqual(
      weighted.weightsOf(stroke),
      weighted.weightsOf(cancelled),
      `${dpr} painting changes the selected bone weights`,
    );
    await button("Undo").click();
    assert.deepEqual(
      weighted.weightsOf(await weighted.save()),
      weighted.weightsOf(cancelled),
      `${dpr} undo restores the painted weights`,
    );
    await button("Redo").click();
    assert.deepEqual(
      weighted.weightsOf(await weighted.save()),
      weighted.weightsOf(stroke),
      `${dpr} redo reapplies the painted weights`,
    );
    assert.deepEqual(weighted.errors, [], `${dpr} no page errors`);
    await weighted.context.close();

    // Part B: vertex dragging needs a pose without blended previews.
    const plain = await openFixture(deviceScaleFactor, editable, "editable.json");
    await showWeightOverlay(plain);
    assert.equal(
      (await receipt(plain.page)).corrective,
      0,
      `${dpr} the editable pose has no corrective accent`,
    );
    const geometry = await plain.save();
    await plain.button("Edit mesh").click();
    const svg = plain.page.locator('svg[aria-label="Mesh vertices"]');
    await svg.waitFor();
    const grip = plain.page.locator('[data-vertex="0"]');
    const gripBox = await grip.boundingBox();
    await plain.page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2);
    await plain.page.mouse.down();
    await plain.page.mouse.move(
      gripBox.x + gripBox.width / 2 + 24,
      gripBox.y + gripBox.height / 2 - 12,
      { steps: 4 },
    );
    await plain.page.mouse.up();
    const dragged = await plain.save();
    assert.notDeepEqual(
      plain.vertexOf(dragged).map(({ x, y }) => [x, y]),
      plain.vertexOf(geometry).map(({ x, y }) => [x, y]),
      `${dpr} dragging a vertex moves the authored geometry`,
    );
    await plain.button("Undo").click();
    assert.deepEqual(
      plain.vertexOf(await plain.save()),
      plain.vertexOf(geometry),
      `${dpr} undo restores the vertex`,
    );
    await plain.button("Redo").click();
    assert.deepEqual(
      plain.vertexOf(await plain.save()),
      plain.vertexOf(dragged),
      `${dpr} redo reapplies the move`,
    );
    assert.deepEqual(plain.errors, [], `${dpr} no page errors in the editable fixture`);
    await plain.context.close();

    results.push({
      dpr: deviceScaleFactor,
      markers: shown.markers,
      locks: shown.locks,
      corrective: shown.corrective,
      deform: shown.deform,
      backing: shown.backing,
      zoom: Number((zoomed.scale / shown.scale).toFixed(3)),
    });
  }
  assert.equal(results.length, 2, "both device pixel ratios ran");
  console.log(
    `mesh overlays stage: ${results
      .map(
        (entry) =>
          `dpr${entry.dpr} markers=${entry.markers} locks=${entry.locks} ` +
          `corrective=${entry.corrective} deform=${entry.deform} ` +
          `backing=${entry.backing.join("x")} zoom=${entry.zoom}x`,
      )
      .join("; ")}`,
  );
} finally {
  await browser?.close();
  server.close();
}
