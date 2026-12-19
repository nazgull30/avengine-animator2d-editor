// Atlas links on the rendered Spineboy project, in production Chromium.
//
//   npm run build:pages   # with built animator/crates/wasm-render/pkg and pkg-webgl
//   node tests/atlas-stage-links.mjs
//
// The run serves the production bundle from `dist` under a nested Pages path,
// opens the shipped Spineboy example through the character picker and drives
// the atlas viewer, the stage and the hierarchy with real pointer clicks. It
// covers both directions and both GPU backends: a region highlights its
// attachments on the stage and selects its bone, a joint picked in the
// hierarchy or on the drawn skeleton follows back to its regions, and touching
// an existing shared rectangle walks its aliases.
//
// The negative case is the one a texture-wide match would fail: selecting one
// region of the 1024 × 256 sheet must link only that region's own usages and
// never the 77 other rows that merely share the same texture. Captures land in
// runs/atlas-stage-links for a human or vision pass; nothing is read back into
// a model, and every assertion is a text metric from the page.
//
// Without a built GPU package the run reports that gap and exits zero.

import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { captureMetrics, decodePng } from "./png-metrics.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(editor, "dist");
const captures =
  process.env.TEST_CAPTURE_DIR ?? resolve(editor, "../../runs/atlas-stage-links");
const nested = "/releases/v0.1.0/";
/** Document saves the no-edit check compares; outside the repository. */
const scratch = await mkdtemp(join(tmpdir(), "atlas-stage-links-"));

for (const required of ["webgpu/manifest.json", "webgl2/manifest.json"]) {
  const built = await readFile(join(dist, required)).catch(() => null);
  if (!built) {
    console.log(
      `skip: no dist/${required}; run npm run build:pages with both wasm-render packages`,
    );
    process.exit(0);
  }
}
await mkdir(captures, { recursive: true });

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".ron": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
};

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (!url.pathname.startsWith(nested)) {
    response.statusCode = 404;
    response.end();
    return;
  }
  const relative = decodeURIComponent(url.pathname.slice(nested.length)) || "index.html";
  const file = normalize(join(dist, relative));
  if (!file.startsWith(dist + sep)) {
    response.statusCode = 403;
    response.end();
    return;
  }
  const stream = createReadStream(file);
  stream.on("error", () => {
    response.statusCode = 404;
    response.end();
  });
  response.setHeader("Content-Type", TYPES[extname(file)] ?? "application/octet-stream");
  stream.pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const entry = `http://127.0.0.1:${server.address().port}${nested}`;

/** A browser without `navigator.gpu`, which is the WebGL2 fallback's audience. */
const withoutWebgpu = () => {
  Object.defineProperty(window.navigator, "gpu", {
    value: undefined,
    configurable: true,
  });
};

/** Wait until the Rust stage presents a non-blank frame of the example. */
async function waitForFrame(canvas, page) {
  let metrics;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
    metrics = captureMetrics(decodePng(await canvas.screenshot()));
    if (metrics.opaque > 0.9 && metrics.nonUniform > 0.02) return metrics;
    await page.waitForTimeout(150);
  }
  assert.fail(`the stage canvas stayed blank: ${JSON.stringify(metrics)}`);
}

const selectedBone = (page) => page.locator(".identity small").innerText();
const stageLinks = (page) =>
  page.evaluate(() => document.querySelector(".stageOverlays")?.dataset.atlas ?? null);
const atlasCanvas = (page) => page.locator(".atlasViewerStage canvas");

/** The painted view, the followed-visibility flag and the selected caption. */
function atlasView(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector(".atlasViewerStage canvas");
    if (!canvas) return null;
    const [zoom, x, y] = (canvas.dataset.view ?? "0,0,0").split(",").map(Number);
    return {
      zoom,
      x,
      y,
      view: canvas.dataset.view ?? "",
      followedInView: canvas.dataset.followedInView ?? null,
      caption: canvas.dataset.caption ?? "",
    };
  });
}

/** Every visible atlas row, with its link and follow markers. */
function atlasRows(page) {
  return page.$$eval(".atlasViewerList [role=option]", (rows) =>
    rows.map((row) => ({
      title: row.getAttribute("title") ?? "",
      text: row.textContent ?? "",
      link: row.dataset.link ?? null,
      followed: row.dataset.followed ?? null,
      selected: row.getAttribute("aria-selected") === "true",
    })),
  );
}

async function saveDocument(page, path) {
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save JSON", exact: true }).click();
  const download = await pending;
  await download.saveAs(path);
  return JSON.parse(await readFile(path, "utf8"));
}

/** One backend: open Spineboy, then exercise every link direction. */
async function runBackend(backend) {
  const webgl2 = backend === "webgl2";
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  const stage = page.locator('[data-renderer="webgpu"]');
  const canvas = stage.locator("canvas");
  try {
    if (webgl2) await page.addInitScript(withoutWebgpu);
    await page.goto(`${entry}?renderer=webgpu`);
    await canvas.waitFor();
    await page
      .locator("[data-renderer-status]")
      .filter({ hasText: webgl2 ? "WebGL2" : "WebGPU" })
      .waitFor();
    if (webgl2)
      assert.equal(
        await page.locator("[data-renderer-status]").getAttribute("data-renderer-backend"),
        "webgl2",
        "the fallback backend presents",
      );

    // A real example pack, loaded by the real document parser and image loader.
    await page.getByRole("button", { name: "Examples" }).click();
    await page.getByRole("menuitem").filter({ hasText: "Spineboy" }).click();
    await page.waitForFunction(
      () => document.querySelector(".documentName")?.textContent?.includes("Spineboy"),
      undefined,
      { timeout: 60_000 },
    );
    await page.waitForFunction(
      () =>
        document.querySelector('[data-renderer="webgpu"]')?.getAttribute("data-draw-code") ===
        "0",
      undefined,
      { timeout: 60_000 },
    );
    const frame = await waitForFrame(canvas, page);
    const before = await saveDocument(page, join(scratch, `${backend}-before.json`));

    // The viewer is non-modal: the stage and hierarchy stay clickable beside it.
    await page.getByRole("button", { name: "Project", exact: true }).click();
    await page.getByRole("menuitem").filter({ hasText: "Inspect texture atlas" }).click();
    const dialog = page.getByRole("dialog", { name: "Texture atlas viewer" });
    await dialog.waitFor();
    await page.locator(".atlasViewerList [role=option]").first().waitFor();
    assert.match(
      await dialog.locator(".atlasViewerCount").innerText(),
      /^78 of 78 regions · 40 rectangles$/,
      "the shipped sheet carries every attachment on its own page",
    );
    await page.screenshot({ path: `${captures}/${backend}-atlas-open.png` });

    // 1. Region -> stage and hierarchy. The twelve attachments that sample the
    //    packed portal-flare cell are linked; the other 66 rows are not.
    const search = dialog.getByRole("searchbox", { name: "Search regions" });
    await search.fill("portal-flare1.portal-flare1");
    const flareRow = page.locator(".atlasViewerList [role=option]").first();
    await flareRow.click();
    await page.waitForFunction(
      () => document.querySelector(".identity small")?.textContent === "flare1",
      undefined,
      { timeout: 15_000 },
    );
    await page.waitForFunction(
      () => document.querySelector(".stageOverlays")?.dataset.atlas === "12",
      undefined,
      { timeout: 20_000 },
    );
    assert.match(
      await dialog.getByLabel("Region details").innerText(),
      /2 same slot · 9 shared rectangle/,
      "the link summary names the reasons behind the twelve attachments",
    );
    assert.ok(
      (await atlasView(page)).zoom > 8,
      "an explicit list pick still zooms to its own cell",
    );
    await page.screenshot({ path: `${captures}/${backend}-region-links.png` });

    // 2. The negative case: with the whole sheet listed, only real usages link.
    await search.fill("");
    await page.waitForFunction(
      () => document.querySelectorAll(".atlasViewerList [role=option]").length === 78,
      undefined,
      { timeout: 15_000 },
    );
    const linked = await atlasRows(page);
    const shared = linked.filter((row) => row.link === "rectangle");
    const slots = linked.filter((row) => row.link === "slot");
    assert.equal(shared.length, 9, "nine aliases of the packed rectangle link");
    assert.equal(slots.length, 2, "two attachments of the same slot link");
    assert.equal(linked.filter((row) => row.link).length, 11, "nothing else links");
    assert.equal(
      linked.filter((row) => row.link === null).length,
      67,
      "67 unrelated rows sharing the texture stay unlinked",
    );
    for (const unrelated of ["head.head", "muzzle-ring.muzzle-ring", "exhaust3.hoverglow-small"]) {
      const row = linked.find((entry) => entry.title.startsWith(`${unrelated} ·`));
      assert.ok(row, `${unrelated} is listed`);
      assert.equal(row.link, null, `${unrelated} must not link to the flare cell`);
    }
    assert.equal(await stageLinks(page), "12", "the stage outlines exactly the linked art");

    // 3. A real click on the sheet itself: the packed cell walks its aliases and
    //    still links the same twelve attachments, never the rest of the page.
    await dialog.getByRole("button", { name: "Fit page" }).click();
    const [zoom, viewX, viewY] = await atlasCanvas(page).evaluate((element) =>
      element.dataset.view.split(",").map(Number),
    );
    const box = await atlasCanvas(page).boundingBox();
    await page.mouse.click(
      box.x + viewX + 512 * zoom,
      box.y + viewY + 31 * zoom,
    );
    await page.waitForFunction(
      () =>
        document
          .querySelector(".atlasViewerStage canvas")
          ?.dataset.selected.includes("/portal-flare"),
      undefined,
      { timeout: 15_000 },
    );
    const selectedKey = await atlasCanvas(page).evaluate(
      (element) => element.dataset.selected,
    );
    const slot = selectedKey.split("/")[1];
    const picked = await selectedBone(page);
    assert.equal(picked, slot.replace("portal-", ""), "the cell selects its slot's bone");
    // The row the walk lands on is the row the list, the caption and the page
    // must name: another alias of the same rectangle is not good enough.
    const alias = await page.evaluate(() => {
      const list = document.querySelector(".atlasViewerList");
      const row = list?.querySelector('[role=option][aria-selected="true"]');
      const canvas = document.querySelector(".atlasViewerStage canvas");
      if (!list || !row) return null;
      const outer = list.getBoundingClientRect();
      const inner = row.getBoundingClientRect();
      return {
        selected: canvas?.dataset.selected ?? "",
        slotName: row.getAttribute("title")?.split(" · ")[1] ?? "",
        visible: inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1,
        caption: canvas?.dataset.caption ?? "",
      };
    });
    assert.ok(alias, "the shared cell selects one alias row");
    assert.equal(alias.selected, selectedKey, "the row and the page agree on the alias");
    assert.equal(slot, "portal-flare10", "the walk reaches the next alias of the cell");
    assert.ok(alias.visible, "the selected alias row is scrolled into the list");
    assert.ok(
      alias.slotName.length > 0 &&
        alias.caption.endsWith(` · ${alias.slotName}`),
      `the painted caption names the selected alias, got ${alias.caption}`,
    );
    assert.equal(await stageLinks(page), "12", "the cell links the same twelve");
    await page.screenshot({ path: `${captures}/${backend}-shared-cell.png` });
    // The non-modal promise: with the page and the list stepped aside, the
    // hierarchy and the stage behind the viewer take real pointer clicks.
    const compact = dialog.getByRole("button", { name: "Minimize atlas viewer" });
    await compact.click();
    assert.equal(await dialog.getAttribute("data-compact"), "on");
    assert.equal(await stageLinks(page), "12", "minimizing keeps the highlight");
    await page.screenshot({ path: `${captures}/${backend}-minimized-viewer.png` });

    // 4. Hierarchy -> region. The head bone owns seven attachments. The cell
    //    pick above left the page at the alias zoom, so the hierarchy pick must
    //    reveal the head art instead of keeping that far-off cell in frame.
    const stale = await atlasView(page);
    assert.ok(stale.zoom > 8, `the alias pick left the view at ${stale.zoom}`);
    const joints = page.getByLabel("Search joints");
    await joints.fill("head");
    await page.locator(".tree .row button").filter({ hasText: /^head$/ }).first().click();
    assert.equal(await selectedBone(page), "head");
    await page.waitForFunction(
      () => document.querySelector(".stageOverlays")?.dataset.atlas === "7",
      undefined,
      { timeout: 15_000 },
    );
    await dialog.getByRole("button", { name: "Restore atlas viewer" }).click();
    assert.equal(await dialog.getAttribute("data-compact"), "off");
    assert.match(
      await dialog.locator(".atlasViewerFollow").innerText(),
      /Following head/,
      "the viewer names the joint it followed",
    );
    // Visibility, not only the count: the seven rows are inside the frame and
    // the stale alias zoom that hid them is gone.
    await page.waitForFunction(
      () =>
        document.querySelector(".atlasViewerStage canvas")?.dataset
          .followedInView === "yes",
      undefined,
      { timeout: 15_000 },
    );
    const revealed = await atlasView(page);
    assert.equal(
      revealed.followedInView,
      "yes",
      "the followed head art sits inside the canvas",
    );
    assert.ok(revealed.zoom <= 8, `the reveal fits the art, got ${revealed.zoom}`);
    assert.ok(revealed.zoom < stale.zoom, "the stale alias zoom is no longer kept");
    const followed = (await atlasRows(page)).filter((row) => row.followed === "on");
    assert.equal(followed.length, 7, "all seven head-bone attachments follow");
    assert.ok(
      followed.some((row) => row.title.startsWith("head.head ·")),
      "the head artwork follows the head bone",
    );
    await page.screenshot({ path: `${captures}/${backend}-hierarchy-follow.png` });

    // A pick whose art is already inside the frame keeps the user's pan and
    // zoom: fit the page, leave it through a joint with no regions, and come
    // back to the head bone without the view moving.
    await dialog.getByRole("button", { name: "Fit page" }).click();
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
    const keptView = (await atlasView(page)).view;
    await compact.click();
    await joints.fill("root");
    await page.locator(".tree .row button").filter({ hasText: /^root$/ }).first().click();
    assert.equal(await selectedBone(page), "root");
    await page.waitForFunction(
      () => document.querySelector(".stageOverlays")?.dataset.atlas === "0",
      undefined,
      { timeout: 15_000 },
    );
    await joints.fill("head");
    await page.locator(".tree .row button").filter({ hasText: /^head$/ }).first().click();
    await page.waitForFunction(
      () => document.querySelector(".stageOverlays")?.dataset.atlas === "7",
      undefined,
      { timeout: 15_000 },
    );
    await dialog.getByRole("button", { name: "Restore atlas viewer" }).click();
    assert.equal(await dialog.getAttribute("data-compact"), "off");
    await page.waitForFunction(
      (expected) =>
        document.querySelector(".atlasViewerStage canvas")?.dataset.view === expected,
      keptView,
      { timeout: 15_000 },
    );
    assert.equal(
      (await atlasView(page)).view,
      keptView,
      "an already visible pick preserves the user's pan and zoom",
    );
    await page.screenshot({ path: `${captures}/${backend}-follow-preserved.png` });
    await compact.click();
    assert.equal(await dialog.getAttribute("data-compact"), "on");
    await joints.fill("");

    // 5. Stage -> region. Click the drawn head bone in Setup and require the
    //    atlas to follow it with the same seven attachments.
    await page.getByRole("button", { name: "Setup", exact: true }).click();
    const skeleton = page.getByRole("button", { name: "Show skeleton" });
    if ((await skeleton.getAttribute("aria-pressed")) !== "true") await skeleton.click();
    await page.locator('.setupBones [data-bone="head"] path').waitFor();
    const ends = await page.evaluate(() => {
      const path = document.querySelector('.setupBones [data-bone="head"] path');
      const matrix = path.getScreenCTM();
      const size = Number(/L([-\d.e]+) 0 L/.exec(path.getAttribute("d"))?.[1] ?? 0);
      const start = new DOMPoint(0, 0).matrixTransform(matrix);
      const tip = new DOMPoint(size, 0).matrixTransform(matrix);
      return {
        start: { x: start.x, y: start.y },
        tip: { x: tip.x, y: tip.y },
        middle: { x: (start.x + tip.x) / 2, y: (start.y + tip.y) / 2 },
      };
    });
    for (const point of [ends.middle, ends.tip, ends.start]) {
      await page.mouse.click(point.x, point.y);
      if ((await selectedBone(page)) === "head") break;
    }
    assert.equal(await selectedBone(page), "head", "a stage click selects the head bone");
    await page.waitForFunction(
      () => document.querySelector(".stageOverlays")?.dataset.atlas === "7",
      undefined,
      { timeout: 15_000 },
    );
    await dialog.getByRole("button", { name: "Restore atlas viewer" }).click();
    assert.match(await dialog.locator(".atlasViewerFollow").innerText(), /Following head/);
    await page.screenshot({ path: `${captures}/${backend}-stage-follow.png` });

    // 6. Closing clears the highlight and leaves the editor's selection alone.
    await dialog.getByRole("button", { name: "Close atlas viewer" }).click();
    await page.waitForFunction(() => !document.querySelector("dialog.atlasViewer"), undefined, {
      timeout: 15_000,
    });
    assert.equal(await stageLinks(page), "0", "closing drops the atlas highlight");
    assert.equal(await selectedBone(page), "head", "closing keeps the joint selection");

    // Nothing in this run edited the project: the exported document is identical.
    const after = await saveDocument(page, join(scratch, `${backend}-after.json`));
    assert.deepEqual(after, before, "atlas and selection clicks never edit the document");
    assert.deepEqual(errors, [], "the run raised no page error");
    return {
      backend,
      metrics: frame,
      rectangles: shared.length,
      linked: followed.length,
    };
  } finally {
    await context.close();
  }
}

let browser;
try {
  // Headed Chromium on the host GPU: a headless SwiftShader WebGPU canvas
  // presents nothing readable, which would make a blank canvas look like a
  // broken link rather than a missing compositor.
  browser = await chromium.launch({
    headless: false,
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-webgpu", "--use-angle=metal"],
  });
  const lines = [];
  for (const backend of ["webgpu", "webgl2"]) {
    const result = await runBackend(backend);
    lines.push(
      `${result.backend}: ${result.metrics.width}x${result.metrics.height} ${result.metrics.colours} colours, ` +
        `${result.rectangles} rectangle aliases, ${result.linked} head attachments followed`,
    );
  }
  console.log(
    `atlas stage links: ${lines.join("; ")}; region, shared cell, hierarchy and stage both ways, document unchanged`,
  );
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
  await rm(scratch, { recursive: true, force: true });
}
