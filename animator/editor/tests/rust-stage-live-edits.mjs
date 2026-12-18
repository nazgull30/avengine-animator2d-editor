// Live edits on the actual Rust stage, each one after a project switch.
//
//   npm run build:pages        # with fresh animator/crates/wasm-render packages
//   node tests/rust-stage-live-edits.mjs [capture-dir]
//   AVENGINE_FORCE_WEBGL2=1 node tests/rust-stage-live-edits.mjs   # fallback backend
//
// The browser compatibility matrix switches projects on the WebGPU and WebGL2
// backends and reports what that costs, but it never edits a rig afterwards.
// This focused check covers the missing case and the missing gesture:
// - a bone-path control drag on the real Ribbon example, which is the only
//   shipped path-constraint rig, after switching Orbit -> Ribbon;
// - a mesh vertex move on the editable pennant fixture after opening it as a
//   new project;
// - a rest-pose rig edit in Setup after switching back to Orbit.
//
// A Rust stage must present for every one of them, so the assertions read the
// host receipts (`data-revision`, `data-draft`, `data-paints`, `data-items`)
// and the saved document. The drag is required to preview before release
// (`data-draft="1"` with the committed revision and document unchanged), to
// commit exactly one revision, and to leave no trace when Escape cancels it.
// One Undo must revert the whole gesture. Every measurement is text; no image
// is written or read.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const capture = process.argv[2];
const point = (x, y) => ({ x, y });
const transform = { translation: point(0, 0), rotation_rad: 0, scale: point(1, 1) };

/** The pennant mesh from `tests/mesh-overlays-stage.mjs`, previews removed. */
const mesh = {
  schema_version: 3,
  name: "Live-edit pennant",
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
                vertices: [point(-60, 40), point(20, 40), point(-20, 120)],
                uvs: [point(0, 1), point(1, 1), point(0, 0)],
                triangles: [[0, 1, 2]],
                bone_influences: [
                  { bone: "base", weights: [1, 0.5, 0] },
                  { bone: "end", weights: [0, 0.5, 1] },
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
    },
  ],
};

const gpuPackages = ["webgpu", "webgl2"].filter((name) =>
  existsSync(new URL(`../dist/${name}/manifest.json`, import.meta.url)),
);
if (!gpuPackages.length) {
  console.log(
    "skip: no dist/webgpu or dist/webgl2 manifest; run npm run build:pages with a built animator/crates/wasm-render package",
  );
  process.exit(0);
}

const server = await preview({
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;

try {
  browser = await chromium.launch({
    headless: false,
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-webgpu"],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());
  const button = (name) => page.getByRole("button", { name, exact: true });
  const host = page.locator('[data-renderer="webgpu"]');
  const overlays = page.locator(".stageOverlays");
  const exampleLabels = { orbit: "Orbit", ribbon: "Ribbon" };
  const evidence = { backend: {}, path: {}, mesh: {}, rig: {} };
  // `AVENGINE_FORCE_WEBGL2=1` removes `navigator.gpu` before the studio starts,
  // so the same live edits run on the fallback backend a browser without WebGPU
  // uses. Every assertion below already reads the backend it presented on.
  if (process.env.AVENGINE_FORCE_WEBGL2 === "1") {
    await page.addInitScript(() => {
      Object.defineProperty(window.navigator, "gpu", {
        value: undefined,
        configurable: true,
      });
    });
  }

  const fact = async (name) => Number(await host.getAttribute(name));
  const backend = async () => {
    const status = page.locator("[data-renderer-status]");
    return {
      kind: await status.getAttribute("data-renderer-status"),
      backend: await status.getAttribute("data-renderer-backend"),
    };
  };
  const save = async (name) => {
    const pending = page.waitForEvent("download");
    await button("Save JSON").click();
    const download = await pending;
    const text = await readFile(await download.path(), "utf8");
    if (capture) {
      await mkdir(capture, { recursive: true });
      await writeFile(join(capture, `${name}.json`), text);
    }
    return JSON.parse(text);
  };
  /** Wait for a presented Rust stage and report which backend it uses. */
  async function ensureRust() {
    await host.locator("canvas").waitFor();
    await page.waitForFunction(
      () => {
        const stage = document.querySelector('[data-renderer="webgpu"]');
        return (
          stage &&
          stage.dataset.draft === "0" &&
          Number(stage.dataset.revision) >= 0 &&
          Number(stage.dataset.items) > 0
        );
      },
      undefined,
      { timeout: 90_000 },
    );
    const mode = await backend();
    assert.ok(
      mode.backend === "webgpu" || mode.backend === "webgl2",
      `a real Rust device presents, not PixiJS: ${JSON.stringify(mode)}`,
    );
    return mode;
  }
  async function chooseRust() {
    if ((await host.count()) === 0) {
      assert.equal(await page.locator('select[aria-label="Renderer"]').count(), 1);
      await page.locator('select[aria-label="Renderer"]').selectOption("webgpu");
    }
    evidence.backend = await ensureRust();
  }
  async function openExample(skin) {
    await button("Examples").click();
    const menu = page.getByRole("menu", { name: "Examples" });
    await menu.waitFor();
    const items = menu.getByRole("menuitem");
    for (let index = 0; index < (await items.count()); index += 1) {
      if ((await items.nth(index).innerText()).startsWith(exampleLabels[skin])) {
        await items.nth(index).click();
        await page.waitForFunction(
          (value) =>
            document.querySelector('select[aria-label="Skin"]')?.value === value,
          skin,
          { timeout: 90_000 },
        );
        return;
      }
    }
    assert.fail(`example ${skin} is listed in the Examples menu`);
  }
  /** Centre of a locator, read after Playwright settles its box. */
  async function box(locator) {
    const rect = await locator.boundingBox();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  }
  const waitRevision = (expected) =>
    page.waitForFunction(
      (revision) =>
        Number(document.querySelector('[data-renderer="webgpu"]')?.dataset.revision) ===
          revision && document.querySelector('[data-renderer="webgpu"]')?.dataset.draft === "0",
      expected,
      { timeout: 20_000 },
    );
  const waitPreview = () =>
    page.waitForFunction(
      () => document.querySelector('[data-renderer="webgpu"]')?.dataset.draft === "1",
      undefined,
      { timeout: 20_000 },
    );

  // 0. Default start: the Rust stage presents, then the first project switch.
  await page.goto(server.resolvedUrls.local[0]);
  await ensureRust();
  assert.notEqual(
    await page.evaluate(() => document.querySelector('[data-renderer="webgpu"]')),
    null,
    "the studio starts on the Rust renderer",
  );

  // 1. Path control drag on Ribbon after switching Orbit -> Ribbon.
  await openExample("orbit");
  await page.locator(".stage canvas").first().waitFor();
  await openExample("ribbon");
  await chooseRust();
  const ribbonRevision = await fact("data-revision");
  await button("Setup").click();
  // The Rust overlay only draws a path when the skeleton overlay is on, and a
  // textured project starts with it off.
  const skeleton = button("Show skeleton");
  if ((await skeleton.getAttribute("aria-pressed")) !== "true") await skeleton.click();
  await page.locator(".constraintToggle").click();
  await button("Travel 0").click();
  const control = page
    .locator('.overlayHandle.control:not([aria-disabled="true"])')
    .first();
  await control.waitFor();
  assert.equal(
    await control.getAttribute("data-handle"),
    "1 control1",
    "the first cubic tangent is the grab target",
  );
  const before = await save("path-before");
  const scale = Number(await overlays.getAttribute("data-scale"));
  assert.ok(Number.isFinite(scale) && scale > 0, `a measured stage scale: ${scale}`);
  const segment = before.constraints[0].kind.path.segments[0];
  const start = await box(control);
  const paintedBefore = await fact("data-paints");

  // 1a. Preview before release, then Escape: no commit, no trace.
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 36, start.y + 24, { steps: 4 });
  await waitPreview();
  const liveAt = await box(control);
  assert.ok(
    Math.abs(liveAt.x - (start.x + 36)) < 1.5 &&
      Math.abs(liveAt.y - (start.y + 24)) < 1.5,
    `the handle follows the pointer before release: ${JSON.stringify({ liveAt, start })}`,
  );
  assert.equal(
    await fact("data-revision"),
    ribbonRevision,
    "a live path drag keeps the committed revision",
  );
  assert.ok(
    (await fact("data-paints")) > paintedBefore,
    "the Rust stage repaints the preview before release",
  );
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.mouse.move(5, 5);
  await page.waitForFunction(
    () => document.querySelector('[data-renderer="webgpu"]')?.dataset.draft === "0",
    undefined,
    { timeout: 20_000 },
  );
  assert.deepEqual(await save("path-cancelled"), before, "Escape discards the drag");
  assert.equal(await fact("data-revision"), ribbonRevision, "Escape adds no revision");
  const restored = await box(control);
  assert.ok(
    Math.abs(restored.x - start.x) < 0.5 && Math.abs(restored.y - start.y) < 0.5,
    "Escape puts the handle back",
  );

  // 1b. The same drag commits once, is one undo step and redos in one step.
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 36, start.y + 24, { steps: 4 });
  await waitPreview();
  await page.mouse.up();
  await waitRevision(ribbonRevision + 1);
  const after = await save("path-after");
  const movedSegment = after.constraints[0].kind.path.segments[0];
  assert.ok(
    Math.abs(movedSegment.control1.x - (segment.control1.x + 36 / scale)) < 0.5 &&
      Math.abs(movedSegment.control1.y - (segment.control1.y - 24 / scale)) < 0.5,
    `the committed tangent matches the drag: ${JSON.stringify(movedSegment.control1)}`,
  );
  assert.deepEqual(
    { ...movedSegment, control1: segment.control1 },
    segment,
    "only the grabbed tangent moved",
  );
  assert.deepEqual(
    after.constraints[0].kind.path.segments[1],
    before.constraints[0].kind.path.segments[1],
  );
  await button("Undo").click();
  await page.waitForFunction(
    (revision) =>
      Number(document.querySelector('[data-renderer="webgpu"]')?.dataset.revision) > revision,
    ribbonRevision + 1,
    { timeout: 20_000 },
  );
  assert.deepEqual(await save("path-undo"), before, "one Undo reverts the whole drag");
  await button("Redo").click();
  assert.deepEqual(await save("path-redo"), after, "one Redo reapplies it");
  evidence.path = {
    backend: evidence.backend,
    handle: "1 control1",
    screen: { dx: 36, dy: 24 },
    world: {
      dx: movedSegment.control1.x - segment.control1.x,
      dy: movedSegment.control1.y - segment.control1.y,
    },
    scale,
    previewPaints: (await fact("data-paints")) - paintedBefore,
  };

  // 2. A mesh vertex edit after opening the pennant as a new project.
  const pending = page.waitForEvent("filechooser");
  await button("Open").click();
  await (await pending).setFiles({
    name: "pennant.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(mesh)),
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
  await chooseRust();
  const meshRevision = await fact("data-revision");
  const geometry = await save("mesh-before");
  const vertexOf = (document) =>
    document.skins[0].slots[0].attachments[0].kind.vertices;
  await button("Edit mesh").click();
  const grip = page.locator('[data-vertex="0"]');
  await grip.waitFor();
  const gripStart = await box(grip);
  await page.mouse.move(gripStart.x, gripStart.y);
  await page.mouse.down();
  await page.mouse.move(gripStart.x + 24, gripStart.y - 12, { steps: 4 });
  await page.mouse.up();
  await waitRevision(meshRevision + 1);
  const dragged = await save("mesh-after");
  const movedVertices = vertexOf(dragged);
  assert.notDeepEqual(
    movedVertices.map(({ x, y }) => [x, y]),
    vertexOf(geometry).map(({ x, y }) => [x, y]),
    "a mesh vertex move reaches the document",
  );
  assert.equal(movedVertices.length, vertexOf(geometry).length);
  assert.ok((await fact("data-items")) > 0, "the Rust stage draws the edited mesh");
  await button("Undo").click();
  assert.deepEqual(vertexOf(await save("mesh-undo")), vertexOf(geometry));
  await button("Redo").click();
  assert.deepEqual(vertexOf(await save("mesh-redo")), movedVertices);
  evidence.mesh = {
    backend: evidence.backend,
    moved: movedVertices.map(({ x, y }) => [x, y]),
    origin: vertexOf(geometry).map(({ x, y }) => [x, y]),
  };

  // 3. A rest-pose rig edit after switching back to Orbit.
  await openExample("orbit");
  await chooseRust();
  const rigRevision = await fact("data-revision");
  await button("Setup").click();
  await button("Head").click();
  const rigBefore = await save("rig-before");
  const angle = page.locator('.rigSetup [name="angle"]');
  await angle.waitFor();
  const authored = Number(await angle.inputValue());
  await angle.fill("42");
  await button("Apply joint").click();
  await waitRevision(rigRevision + 1);
  const rigged = await save("rig-after");
  const node = (document) =>
    document.skeleton.nodes.find((candidate) => candidate.id === "head");
  assert.notDeepEqual(node(rigged).local, node(rigBefore).local);
  assert.ok((await fact("data-paints")) > 0, "the Rust stage repaints the rig edit");
  await button("Undo").click();
  assert.deepEqual(node(await save("rig-undo")), node(rigBefore));
  await button("Redo").click();
  assert.deepEqual(node(await save("rig-redo")), node(rigged));
  evidence.rig = {
    backend: evidence.backend,
    joint: "head",
    angle: { before: authored, after: Number(await angle.inputValue()) },
  };

  assert.deepEqual(errors, [], "no page error during any live edit");
  if (capture) {
    await mkdir(capture, { recursive: true });
    await writeFile(
      join(capture, "rust-stage-live-edits.json"),
      JSON.stringify(evidence, null, 2),
    );
  }
  console.log(
    `PASS ${evidence.backend.backend} path control drag (preview, Escape, one undo), ` +
      "mesh vertex move and rig rest edit after project switches",
  );
  await context.close();
} finally {
  await browser?.close();
  await server.close();
}
