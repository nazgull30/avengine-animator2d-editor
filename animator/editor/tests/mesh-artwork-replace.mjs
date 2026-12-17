// Loopback Chromium check for replacing artwork under textured meshes.
//
//   npm run build
//   NODE_PATH="$PWD/../../runs/node_modules" node tests/mesh-artwork-replace.mjs <capture-dir>
//
// The rig is synthetic and every image is generated in the capture directory,
// so no binary asset is added. One asset (`atlas`) is shared by two mesh
// attachments with an explicit 8x8 pixel region at 4,4, and a second asset
// (`body`) is an ordinary image attachment used to keep the loose-save
// warning covered. Replacing artwork with a 16x16 PNG is compatible and leaves
// every mesh field untouched; an 8x8 PNG cannot hold the region, so the editor
// warns before it publishes bytes, Cancel keeps the previous image and the
// document, and accepting still edits no document field. A WebP replacement
// for `body` still triggers the stale-path warning on a loose save, and the
// package reopens with the same mesh geometry, UVs, weights and IDs.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { preview } from "vite";
import { unzipSync } from "fflate";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/mesh-artwork-replace.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

const point = (x, y) => ({ x, y });
const mesh = {
  kind: "mesh",
  asset: "atlas",
  region: [4, 4, 8, 8],
  vertices: [point(-57, -42), point(74, -25), point(-22, 61), point(65, 50)],
  uvs: [point(0, 1), point(1, 1), point(0, 0), point(1, 0)],
  triangles: [
    [0, 1, 2],
    [1, 3, 2],
  ],
  bone_influences: [
    { bone: "root", weights: [1, 1, 1, 1] },
  ],
};
const fixture = {
  schema_version: 2,
  name: "Mesh artwork",
  units: { pixels_per_unit: 2 },
  textures: { atlas: "textures/atlas.png", body: "parts/body.png" },
  skeleton: {
    nodes: [
      {
        id: "root",
        name: "Root",
        parent: null,
        rest: { translation: point(25, 55), rotation_rad: 0.37, scale: point(1.2, 0.85) },
        local: { translation: point(25, 55), rotation_rad: 0.37, scale: point(1.2, 0.85) },
        length: null,
      },
    ],
  },
  clips: [],
  constraints: [],
  masks: [],
  poses: [],
  default_skin: "default",
  slots: [
    { id: "cloth", name: "Cloth", bone: "root", layer: "base", default_attachment: "panel", draw_order: 0 },
    { id: "cloth_b", name: "Cloth B", bone: "root", layer: "base", default_attachment: "panel_b", draw_order: 1 },
    { id: "paint", name: "Paint", bone: "root", layer: "base", default_attachment: "body_image", draw_order: 2 },
  ],
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [
        {
          slot: "cloth",
          attachments: [
            { id: "panel", name: "Panel", pivot: { offset: point(4, -7), rotation_rad: 0.21 }, kind: mesh },
          ],
        },
        {
          slot: "cloth_b",
          attachments: [
            { id: "panel_b", name: "Panel B", pivot: { offset: point(0, 0), rotation_rad: 0 }, kind: mesh },
          ],
        },
        {
          slot: "paint",
          attachments: [
            {
              id: "body_image",
              name: "Body",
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
const meshOf = (document, slot) =>
  document.skins[0].slots.find((group) => group.slot === slot).attachments[0].kind;

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
const report = {};
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const button = (name) => page.getByRole("button", { name, exact: true });
  const panel = page.locator('section[aria-label="Image bindings"]');
  const alert = page.getByRole("alert").first();
  const footer = page.locator("footer");
  const panelText = async () => (await panel.innerText()).replaceAll("\n", " ");
  const footerText = async () => (await footer.innerText()).replaceAll("\n", " ");
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => resolve()),
          ),
        ),
    );

  const wasm = page.waitForResponse((response) => response.url().endsWith(".wasm"));
  await page.goto(server.resolvedUrls.local[0]);
  assert((await wasm).ok());
  await page.locator(".stage canvas").waitFor();

  async function saveJson(label, warning) {
    const dialog = warning ? page.waitForEvent("dialog") : null;
    const pending = page.waitForEvent("download");
    await button("Save JSON").click();
    if (dialog) {
      const prompt = await dialog;
      assert.equal(prompt.type(), "confirm");
      for (const part of warning) assert.match(prompt.message(), part);
      await prompt.accept();
    }
    const file = join(dir, `${label}.json`);
    await (await pending).saveAs(file);
    return JSON.parse(await readFile(file, "utf8"));
  }

  async function open(path) {
    const chooser = page.waitForEvent("filechooser");
    await button("Open").click();
    await (await chooser).setFiles(path);
    await page.locator(".stage canvas").waitFor();
    await settle();
  }

  async function bind(id, file) {
    if ((await panel.locator("select").inputValue()) !== id)
      await panel.locator("select").selectOption(id);
    const chooser = page.waitForEvent("filechooser");
    await panel.getByRole("button").first().click();
    await (await chooser).setFiles(join(dir, file));
    await settle();
  }

  async function bindWarn(id, file) {
    if ((await panel.locator("select").inputValue()) !== id)
      await panel.locator("select").selectOption(id);
    const prompt = page.waitForEvent("dialog");
    const chooser = page.waitForEvent("filechooser");
    await panel.getByRole("button").first().click();
    await (await chooser).setFiles(join(dir, file));
    return prompt;
  }

  for (const [name, mime, size, color] of [
    ["atlas-16.png", "image/png", 16, "#33cc66"],
    ["atlas-8.png", "image/png", 8, "#cc3366"],
    ["body-webp.webp", "image/webp", 16, "#3366cc"],
  ]) {
    const data = await page.evaluate(
      ({ mime, size, color }) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const context = canvas.getContext("2d");
        context.fillStyle = color;
        context.fillRect(0, 0, size, size);
        return canvas.toDataURL(mime);
      },
      { mime, size, color },
    );
    assert(data.startsWith(`data:${mime};`));
    await writeFile(join(dir, name), Buffer.from(data.split(",")[1], "base64"));
  }

  await writeFile(join(dir, "base.json"), JSON.stringify(fixture));
  await open(join(dir, "base.json"));
  await button("Setup").click();
  await panel.waitFor();
  assert.match(await footerText(), /2 missing images · Setup/);
  assert.match(await panelText(), /0 \/ 2 bound/);
  const base = await saveJson("base");
  assert.deepEqual(base, fixture, "opening the rig leaves the document intact");
  await page.screenshot({ path: join(dir, "missing.png") });

  // A larger PNG still contains the declared 8x8 region, so it is compatible:
  // no warning and no document field changes.
  await bind("atlas", "atlas-16.png");
  await panel.getByText("atlas-16.png").waitFor();
  assert.match(await panelText(), /1 \/ 2 bound/);
  const compatible = await saveJson("compatible");
  assert.deepEqual(compatible, base, "compatible artwork changes no mesh field");
  assert.deepEqual(meshOf(compatible, "cloth"), mesh, "UVs, weights and region survive");
  assert.deepEqual(meshOf(compatible, "cloth_b"), mesh, "the shared asset keeps both meshes");
  report.compatible = await panelText();
  await page.screenshot({ path: join(dir, "compatible.png") });

  // An 8x8 PNG cannot hold the 8x8 region starting at 4,4 for either mesh that
  // shares the asset, so the editor warns before publishing the bytes.
  const cancelled = await bindWarn("atlas", "atlas-8.png");
  await cancelled.dismiss();
  await settle();
  assert.match(await panelText(), /atlas-16\.png/, "Cancel keeps the previous image");
  assert.match(await panelText(), /1 \/ 2 bound/);
  assert.deepEqual(await saveJson("cancelled"), base, "Cancel changes no document field");
  await page.screenshot({ path: join(dir, "cancelled.png") });

  // Accepting applies the bytes and still edits no document field: the region,
  // UVs, weights, topology and IDs are exactly as authored. The stage reports
  // the region that no longer fits instead of silently rewriting the mesh.
  const prompt = await bindWarn("atlas", "atlas-8.png");
  assert.equal(prompt.type(), "confirm");
  assert.match(prompt.message(), /atlas: the new 8×8 image cannot hold the mesh regions 8×8 at 4,4/);
  assert.match(prompt.message(), /cloth \/ panel/);
  assert.match(prompt.message(), /cloth_b \/ panel_b/);
  assert.match(prompt.message(), /Cancel to keep the previous image/);
  report.warning = prompt.message();
  await prompt.accept();
  await settle();
  assert.match(await panelText(), /atlas-8\.png/);
  const accepted = await saveJson("accepted");
  assert.deepEqual(accepted, base, "accepting incompatible artwork writes no document field");
  assert.deepEqual(meshOf(accepted, "cloth"), mesh);
  assert.deepEqual(meshOf(accepted, "cloth_b"), mesh);
  assert.match(await page.locator(".stage [role=status]").innerText(), /invalid image region/);
  await page.screenshot({ path: join(dir, "accepted.png") });

  // Restore compatible artwork, then change the ordinary image's format so the
  // existing loose-save warning still appears before that stale path is kept.
  await bind("atlas", "atlas-16.png");
  await panel.getByText("atlas-16.png").waitFor();
  await bind("body", "body-webp.webp");
  await panel.getByText("body-webp.webp").waitFor();
  assert.match(await panelText(), /2 \/ 2 bound/);
  assert.equal((await footerText()).includes("missing image"), false);
  const staleWarning = [
    /body holds WEBP bytes but the document names parts\/body\.png/,
    /Export Package ZIP/,
  ];
  const dismiss = page.waitForEvent("dialog");
  await button("Save JSON").click();
  const stale = await dismiss;
  for (const part of staleWarning) assert.match(stale.message(), part);
  await stale.dismiss();
  await settle();
  assert.match(await footerText(), /Unsaved changes/);
  const loose = await saveJson("loose", staleWarning);
  assert.deepEqual(meshOf(loose, "cloth"), mesh, "the loose save keeps the mesh intact");
  assert.equal(loose.textures.atlas, "textures/atlas.png");
  assert.equal(loose.textures.body, "parts/body.png");
  report.loose = loose.textures;

  // The package carries both files, so reopening restores the same mesh with
  // the replacement bytes and the format-allocated path.
  const zipPending = page.waitForEvent("download");
  await button("Project").click();
  await page.getByRole("menuitem", { name: "Export Package ZIP" }).click();
  const zip = join(dir, "package.zip");
  await (await zipPending).saveAs(zip);
  const archive = unzipSync(new Uint8Array(await readFile(zip)));
  assert(Object.keys(archive).includes("textures/atlas.png"), Object.keys(archive).join(", "));
  assert.deepEqual(
    [...archive["textures/atlas.png"]],
    [...(await readFile(join(dir, "atlas-16.png")))],
  );
  const bodyEntry = Object.keys(archive).find((entry) => /body.*\.webp$/.test(entry));
  assert(bodyEntry, Object.keys(archive).join(", "));
  assert.deepEqual(
    [...archive[bodyEntry]],
    [...(await readFile(join(dir, "body-webp.webp")))],
  );
  report.entries = Object.keys(archive).sort();

  const zipChooser = page.waitForEvent("filechooser");
  await button("Project").click();
  await page.getByRole("menuitem", { name: "Open Package" }).click();
  await (await zipChooser).setFiles(zip);
  await page.locator(".stage canvas").waitFor();
  await settle();
  await button("Setup").click();
  await panel.waitFor();
  assert.match(await panelText(), /2 \/ 2 bound/);
  assert.match(await panelText(), /atlas\.png/);
  assert.equal(await page.locator(".stage [role=status]").count(), 0);
  report.reopened = await panelText();
  await page.screenshot({ path: join(dir, "reopened.png") });

  const reopened = await saveJson("reopened");
  assert.deepEqual(meshOf(reopened, "cloth"), mesh);
  assert.deepEqual(meshOf(reopened, "cloth_b"), mesh);
  assert.equal(reopened.textures.atlas, "textures/atlas.png");
  assert.match(reopened.textures.body, /\.webp$/);
  report.reopenedTextures = reopened.textures;

  assert.deepEqual(errors, []);
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  await server.close();
}
