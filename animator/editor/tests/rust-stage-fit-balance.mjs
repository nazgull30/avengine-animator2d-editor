// Camera fit and the balance silhouette on the real Rust stage canvas.
//
//   node tests/rust-stage-fit-balance.mjs [capture-dir]
//
//   (the studio is served by Vite in dev; build the WebGPU package first with
//   animator/crates/wasm-render/build.sh)
//
// The PixiJS stage measured its own scene bounds and read its own pixels back.
// The Rust pane has neither, so the Fit control and the silhouette now read the
// sampled geometry. This check drives both on the presented canvas: it opens a
// fixture of plain rectangles, frames it, then zooms, pans and refits; it turns
// the balance overlay on and off and reads its own colours, its marker colours
// and the overlap with the artwork extent; it also compares the traced rings
// with the rectangles the document poses at that frame and with the camera the
// pane publishes, so one stale capture cannot agree with another. It also
// confirms that a fit does not disturb picking and that Preview still shows no
// balance overlay.
//
// The other layers over the pane (guides, overlays, mesh tools) are hidden only
// while the artwork extent is measured, so a fit is judged from the Rust
// surface alone. Every assertion is a text metric decoded from a pane
// screenshot; captures are written under the capture directory for visual
// review only and no image is attached anywhere. Without a built package,
// Playwright or a GPU adapter the run reports the gap and exits zero.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { decodePng } from "./png-metrics.mjs";

const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const captures = resolve(process.argv[2] ?? join(editor, "../../runs/rust-stage-fit-balance"));

const wasm = join(editor, "../crates/wasm-render/pkg/avengine_animator_wasm_render_bg.wasm");
const built = await readFile(wasm).then(() => true).catch(() => false);
if (!built) {
  console.log(`skip: the WebGPU package is not built at ${wasm}`);
  process.exit(0);
}

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch (error) {
  console.log(`skip: playwright is unavailable (${error.message.split("\n")[0]})`);
  process.exit(0);
}

await mkdir(captures, { recursive: true });
const server = await createServer({
  root: editor,
  logLevel: "error",
  server: { host: "127.0.0.1", port: 0 },
});
await server.listen();
const origin = server.resolvedUrls.local[0];

/**
 * Pane screenshot as decoded pixels, optionally of the Rust surface alone.
 *
 * Every layer stacked over the pane is a sibling of the stage element, so
 * hiding those siblings measures the artwork the renderer draws instead of the
 * guides, handles or in-pane tools around it.
 */
async function paneShot(page, name, { artworkOnly = false } = {}) {
  if (artworkOnly) await hideSiblings(page, true);
  const box = await page.locator(".rustStagePane").boundingBox();
  assert(box, "the Rust pane is laid out");
  const png = await page.screenshot({
    path: join(captures, `${name}.png`),
    clip: box,
  });
  if (artworkOnly) await hideSiblings(page, false);
  return decodePng(png);
}

function hideSiblings(page, hidden) {
  return page.evaluate((hide) => {
    for (const element of document.querySelectorAll(".rustStagePane > *"))
      if (!element.classList.contains("webgpuStage"))
        element.style.visibility = hide ? "hidden" : "";
  }, hidden);
}

/** Pixels within a colour tolerance of one overlay colour, with their bbox. */
function colourPixels(image, target, tolerance = 24) {
  const { width, height, pixels } = image;
  let count = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      const distance =
        Math.abs(pixels[at] - target[0]) +
        Math.abs(pixels[at + 1] - target[1]) +
        Math.abs(pixels[at + 2] - target[2]);
      if (distance > tolerance) continue;
      count += 1;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return { count, bbox: count ? [minX, minY, maxX, maxY] : null };
}

/**
 * True when a colour appears within `radius` pixels of one image point.
 *
 * A traced ring is a thin stroke, so a point on the outline only has to be near
 * it, while a region the silhouette does not cover has no such colour nearby.
 */
function colourNear(image, point, target, radius = 3, tolerance = 24) {
  const { width, height, pixels } = image;
  const x0 = Math.round(point.x);
  const y0 = Math.round(point.y);
  for (let y = y0 - radius; y <= y0 + radius; y++) {
    for (let x = x0 - radius; x <= x0 + radius; x++) {
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const at = (y * width + x) * 4;
      const distance =
        Math.abs(pixels[at] - target[0]) +
        Math.abs(pixels[at + 1] - target[1]) +
        Math.abs(pixels[at + 2] - target[2]);
      if (distance <= tolerance) return true;
    }
  }
  return false;
}

/**
 * Bounds of the largest painted region of the Rust surface.
 *
 * A pane can show small glyphs or a hint through its transparent surface, so
 * the artwork is the biggest connected region that differs from the pane
 * backdrop rather than the union of every painted pixel.
 */
function artworkBounds(image) {
  const { width, height, pixels } = image;
  const colour = (at) => [pixels[at], pixels[at + 1], pixels[at + 2]];
  const backdrop = colour(0);
  const mask = new Uint8Array(width * height);
  for (let at = 0, pixel = 0; pixel < mask.length; pixel++, at += 4) {
    const [r, g, b] = colour(at);
    const distance =
      Math.abs(r - backdrop[0]) +
      Math.abs(g - backdrop[1]) +
      Math.abs(b - backdrop[2]);
    if (distance > 60) mask[pixel] = 1;
  }
  const seen = new Uint8Array(width * height);
  let best = null;
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    let count = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    while (stack.length) {
      const index = stack.pop();
      const x = index % width;
      const y = (index - x) / width;
      count += 1;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (!mask[next] || seen[next]) continue;
        seen[next] = 1;
        stack.push(next);
      }
    }
    if (!best || count > best.count)
      best = { count, bbox: [minX, minY, maxX, maxY] };
  }
  return { width, height, bbox: best?.bbox ?? null, painted: best?.count ?? 0 };
}

/**
 * The rectangles one clip time poses the document into, from the document
 * alone.
 *
 * The fixture keeps translation-only children, no rotation and plain rect
 * attachments, so a node's document position is the sum of its ancestors'
 * local translations and an attachment is the box its pivot offset centres. A
 * clip's translation keys replace a node's local translation and interpolate
 * linearly, exactly as the document declares. Nothing here reads the editor, so
 * the outline the stage paints is judged against independent geometry instead
 * of another capture.
 */
function posedSilhouette(document, time_s) {
  const nodes = new Map(document.skeleton.nodes.map((node) => [node.id, node]));
  const tracks = new Map();
  for (const clip of document.clips ?? []) {
    if (time_s > clip.duration_s) continue;
    for (const track of clip.transform_tracks ?? [])
      if (track.translation?.length) tracks.set(track.node, track.translation);
  }
  const sampleTranslation = (track) => {
    if (time_s <= track[0].time_s) return { ...track[0].value };
    for (let index = 1; index < track.length; index++) {
      const previous = track[index - 1];
      const key = track[index];
      if (time_s > key.time_s) continue;
      const span = key.time_s - previous.time_s;
      if (!(span > 0)) return { ...key.value };
      const share = (time_s - previous.time_s) / span;
      return {
        x: previous.value.x + (key.value.x - previous.value.x) * share,
        y: previous.value.y + (key.value.y - previous.value.y) * share,
      };
    }
    return { ...track[track.length - 1].value };
  };
  const placed = new Map();
  const place = (node) => {
    const known = placed.get(node.id);
    if (known) return known;
    const parent = node.parent ? nodes.get(node.parent) : undefined;
    const origin = parent ? place(parent) : { x: 0, y: 0 };
    const local = tracks.has(node.id)
      ? sampleTranslation(tracks.get(node.id))
      : node.local.translation;
    const point = { x: origin.x + local.x, y: origin.y + local.y };
    placed.set(node.id, point);
    return point;
  };
  const bones = new Map(document.slots.map((slot) => [slot.id, slot.bone]));
  const skin = document.skins.find((entry) => entry.id === document.default_skin);
  const rects = [];
  for (const slot of skin.slots) {
    const attachment = slot.attachments[0];
    if (attachment?.kind?.kind !== "rect") continue;
    const origin = place(nodes.get(bones.get(slot.slot)));
    const centre = {
      x: origin.x + attachment.pivot.offset.x,
      y: origin.y + attachment.pivot.offset.y,
    };
    const half = {
      x: attachment.kind.size.x / 2,
      y: attachment.kind.size.y / 2,
    };
    rects.push({
      x0: centre.x - half.x,
      x1: centre.x + half.x,
      y0: centre.y - half.y,
      y1: centre.y + half.y,
    });
  }
  const strictlyInside = (rect, point) =>
    rect.x0 < point.x &&
    point.x < rect.x1 &&
    rect.y0 < point.y &&
    point.y < rect.y1;
  const touching = (a, b) =>
    a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;
  // Touching rectangles merge into one island because the traced alpha joins
  // them, which is why the overlay reports fewer rings than attachments.
  const group = rects.map((_, index) => index);
  const root = (index) =>
    group[index] === index ? index : (group[index] = root(group[index]));
  for (let a = 0; a < rects.length; a++)
    for (let b = a + 1; b < rects.length; b++)
      if (touching(rects[a], rects[b])) group[root(a)] = root(b);
  const rings = new Set(rects.map((_, index) => root(index))).size;
  const bbox = rects.reduce(
    (box, rect) => ({
      x0: Math.min(box.x0, rect.x0),
      x1: Math.max(box.x1, rect.x1),
      y0: Math.min(box.y0, rect.y0),
      y1: Math.max(box.y1, rect.y1),
    }),
    { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity },
  );
  // A rectangle corner sits on the union outline unless another rectangle
  // covers it strictly; a corner that lands on another edge stays an outline
  // vertex, so a shared edge is checked from both ends.
  const outline = [];
  for (const rect of rects)
    for (const point of [
      { x: rect.x0, y: rect.y0 },
      { x: rect.x1, y: rect.y0 },
      { x: rect.x0, y: rect.y1 },
      { x: rect.x1, y: rect.y1 },
    ])
      if (!rects.some((other) => strictlyInside(other, point)))
        outline.push(point);
  const centreOf = (rect) => ({
    x: (rect.x0 + rect.x1) / 2,
    y: (rect.y0 + rect.y1) / 2,
  });
  // The body's own centre and every rectangle a sibling covers entirely: a ring
  // around a covered rectangle would be a hole that is not there.
  const interior = [
    centreOf(rects[0]),
    ...rects
      .map(centreOf)
      .filter((point, index) =>
        rects.some(
          (other, at) => at !== index && strictlyInside(other, point),
        ),
      ),
  ];
  // Grid points of the union box that no rectangle covers, kept six units off
  // every painted edge so a two-and-a-half pixel stroke cannot reach them.
  const notch = [];
  for (let column = 1; column < 12; column++) {
    for (let row = 1; row < 12; row++) {
      const point = {
        x: bbox.x0 + ((bbox.x1 - bbox.x0) * column) / 12,
        y: bbox.y0 + ((bbox.y1 - bbox.y0) * row) / 12,
      };
      if (rects.some((rect) => strictlyInside(rect, point))) continue;
      const gap = Math.min(
        ...rects.map((rect) =>
          Math.max(
            rect.x0 - point.x,
            point.x - rect.x1,
            rect.y0 - point.y,
            point.y - rect.y1,
          ),
        ),
      );
      if (gap >= 6) notch.push(point);
    }
  }
  const area = rects.reduce(
    (total, rect) => total + (rect.x1 - rect.x0) * (rect.y1 - rect.y0),
    0,
  );
  return { rects, rings, bbox, outline, interior, notch, area };
}

let browser;
/** Set by a failing assertion so the cleanup below cannot hide it. */
let failed = false;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-webgpu"],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const legend = page.locator(".balanceLegend");
  const overlays = page.locator(".stageOverlays");
  // Transport frame, so a support-point check runs on a posed frame.
  const setFrame = async (target) => {
    const slider = page.getByRole("slider", { name: "Frame" });
    const box = await slider.boundingBox();
    await slider.click({ position: { x: (box.width * target) / 48, y: 8 } });
    for (let attempt = 0; attempt < 6; attempt++) {
      const value = Number(await slider.getAttribute("aria-valuenow"));
      if (value === target) return;
      await button(value < target ? "Next frame" : "Previous frame").click();
    }
    assert.equal(Number(await slider.getAttribute("aria-valuenow")), target);
  };

  await page.goto(`${origin}?renderer=webgpu`);
  await page.locator("footer .documentName").waitFor();
  const presented = await page
    .waitForFunction(
      () =>
        ["webgpu", "fallback"].includes(
          document.querySelector("[data-renderer-status]")?.dataset.rendererStatus,
        ),
      undefined,
      { timeout: 60_000 },
    )
    .then(() => true)
    .catch(() => false);
  if (!presented) {
    console.log("skip: no renderer status was published; the GPU stage is unchecked");
    await context.close();
    process.exit(0);
  }
  const status = await page.evaluate(
    () => document.querySelector("[data-renderer-status]")?.dataset.rendererStatus,
  );
  if (status !== "webgpu") {
    console.log(`skip: the stage fell back to ${status}, so no Rust canvas presented`);
    await context.close();
    process.exit(0);
  }
  await page.locator(".webgpuStage[data-renderer-backend]").waitFor();

  const fixture = await readFile(
    new URL("./fixtures/silhouette-balance.json", import.meta.url),
  );
  const picker = page.waitForEvent("filechooser");
  await button("Open").click();
  await (await picker).setFiles({
    name: "silhouette-balance.json",
    mimeType: "application/json",
    buffer: fixture,
  });
  await page.waitForFunction(
    () => document.querySelector(".documentName")?.title === "silhouette-balance.json",
  );
  // Setup presents the rest pose, so a fit has one measured pose and the
  // artwork must be exactly centred; the animated clip is exercised below.
  await button("Setup").click();
  for (const name of ["Show skeleton", "Show grid"]) {
    if ((await button(name).getAttribute("aria-pressed")) === "true")
      await button(name).click();
  }
  await page.waitForTimeout(500);

  const artwork = async (name) =>
    artworkBounds(await paneShot(page, name, { artworkOnly: true }));
  const fitOnce = async (name) => {
    await button("Fit").click();
    await page.waitForTimeout(500);
    return artwork(name);
  };
  const cameraNow = () =>
    page.evaluate(() => {
      const host = document.querySelector(".webgpuStage");
      const view = JSON.parse(host?.dataset.view ?? "{}");
      return { scale: view.scale, originX: view.originX, originY: view.originY };
    });
  const framed = (metrics, label) => {
    assert(metrics.bbox, `${label}: the Rust surface paints artwork`);
    const [minX, minY, maxX, maxY] = metrics.bbox;
    const inset = [minX, minY, metrics.width - 1 - maxX, metrics.height - 1 - maxY];
    assert(
      Math.min(...inset) >= 40,
      `${label}: a fit leaves its 48 px padding, got insets ${inset.join("/")}`,
    );
    const centreX = (minX + maxX) / 2;
    const centreY = (minY + maxY) / 2;
    assert(
      Math.abs(centreX - (metrics.width - 1) / 2) <= 8 &&
        Math.abs(centreY - (metrics.height - 1) / 2) <= 8,
      `${label}: a fit centres the artwork, got ${centreX.toFixed(1)}/${centreY.toFixed(1)}`,
    );
    assert(
      (maxY - minY) / metrics.height >= 0.8,
      `${label}: the tight axis fills the pane, got ` +
        `${((maxY - minY) / metrics.height).toFixed(2)}`,
    );
    return metrics.bbox;
  };

  const fitted = await fitOnce("fit");
  const fittedBox = framed(fitted, "first fit");
  const fittedCamera = await cameraNow();
  assert(fittedCamera.scale > 0, "the presented camera reports a scale");

  // A manual zoom leaves the fit until the control is used again.
  for (let step = 0; step < 3; step++) await button("Zoom out").click();
  await page.waitForTimeout(300);
  const zoomed = await artwork("zoomed");
  assert(
    zoomed.bbox[3] - zoomed.bbox[1] < fittedBox[3] - fittedBox[1],
    "zooming out shrinks the painted artwork",
  );
  assert.notEqual((await cameraNow()).scale, fittedCamera.scale);
  const refitBox = framed(await fitOnce("refit"), "refit after zoom");
  assert.deepEqual(refitBox, fittedBox, "Fit restores the same framing after a zoom");
  assert.deepEqual(await cameraNow(), fittedCamera);

  // The same holds after a pan: the pane keeps the camera the user moved.
  const pane = await page.locator(".rustStagePane").boundingBox();
  await button("Pan").click();
  await page.waitForTimeout(150);
  assert.equal(
    await button("Pan").getAttribute("aria-pressed"),
    "true",
    "the pan tool is the active tool",
  );
  await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
  await page.mouse.down();
  await page.mouse.move(pane.x + pane.width / 2 + 90, pane.y + pane.height / 2 + 40, {
    steps: 6,
  });
  await page.mouse.up();
  // The selection tool is how the toolbar leaves pan; Fit then reframes from
  // the panned camera.
  await button("Select joint").click();
  await page.waitForTimeout(150);
  assert.equal(
    await button("Pan").getAttribute("aria-pressed"),
    "false",
    "the selection tool leaves pan",
  );
  await page.waitForTimeout(300);
  const panned = await artwork("panned");
  assert.notDeepEqual(panned.bbox, fittedBox, "panning moves the painted artwork");
  assert.deepEqual(
    framed(await fitOnce("refit-after-pan"), "refit after pan"),
    fittedBox,
    "Fit restores the same framing after a pan",
  );

  // A click on the artwork still selects its bone after a fit.
  const pickBone = async () => {
    await page.mouse.click(pane.x + pane.width / 2, pane.y + pane.height / 2);
    await page.waitForTimeout(200);
    return page.evaluate(
      () => document.querySelector(".webgpuStage")?.dataset.pick ?? "",
    );
  };
  const picked = JSON.parse((await pickBone()) || "{}");
  assert(picked.bone, `the artwork selects its bone, got ${JSON.stringify(picked)}`);
  await fitOnce("fit-before-select");
  const pickedAgain = JSON.parse((await pickBone()) || "{}");
  assert.equal(pickedAgain.bone, picked.bone, "a fit keeps the same selection hit");

  // Balance on a posed frame: nothing is painted before the control is on.
  await button("Animate").click();
  await page.waitForTimeout(400);
  await setFrame(24);
  await page.waitForTimeout(400);
  // Animate gives the pane its transport bar, so refit before reading it.
  await fitOnce("fit-animate");
  const silhouette = [0x74, 0xd8, 0xff];
  const centreOfMass = [0xff, 0x98, 0x42];
  const supportPoint = [0x74, 0xf4, 0xd0];
  const off = await paneShot(page, "balance-off");
  assert.equal(colourPixels(off, silhouette).count, 0, "no silhouette before the overlay");
  assert.equal(await overlays.getAttribute("data-balance"), "0");
  const offArtwork = artworkBounds(
    await paneShot(page, "balance-off-art", { artworkOnly: true }),
  );

  await button("Silhouette and balance").click();
  await legend.waitFor();
  await page.waitForTimeout(500);
  assert.match(await legend.innerText(), /Inside/);
  assert.equal(await legend.getAttribute("data-relation"), "inside");
  const on = await paneShot(page, "balance-on");
  const rings = colourPixels(on, silhouette);
  assert(rings.count > 100, `the silhouette rings are painted, got ${rings.count} pixels`);
  // What the overlay may trace is the connected outline of the alpha the stage
  // paints, and the posed rectangles are known from the document alone: the
  // lower rectangle lies inside the body and the swayed upper rectangle touches
  // its top edge, so the union is one island with no hole.
  const fixtureDocument = JSON.parse(String(fixture));
  const frameMax = Number(
    await page.getByRole("slider", { name: "Frame" }).getAttribute("aria-valuemax"),
  );
  const posed = posedSilhouette(
    fixtureDocument,
    (24 / frameMax) * (fixtureDocument.clips[0]?.duration_s ?? 0),
  );
  assert.equal(posed.rings, 1, "the posed rectangles overlap into one island");
  assert.equal(
    Number(await overlays.getAttribute("data-balance")),
    posed.rings,
    "the overlay traces one ring per connected island of the painted alpha",
  );
  for (const [index, edge] of [
    [0, "left"],
    [1, "top"],
    [2, "right"],
    [3, "bottom"],
  ]) {
    assert(
      Math.abs(rings.bbox[index] - offArtwork.bbox[index]) <= 6,
      `the silhouette ${edge} edge sits on the artwork, got ` +
        `${rings.bbox[index]} against ${offArtwork.bbox[index]}`,
    );
  }
  // The same outline once more, this time projected from the posed rectangles
  // through the camera the pane publishes, so a ring that only matched the
  // artwork capture cannot drift along with it.
  const camera = await cameraNow();
  const stageBox = await page.locator(".webgpuStage").boundingBox();
  assert(stageBox, "the Rust surface is laid out");
  const toPane = (point) => ({
    x: stageBox.x - pane.x + camera.originX + point.x * camera.scale,
    y: stageBox.y - pane.y + camera.originY - point.y * camera.scale,
  });
  const projected = [
    toPane({ x: posed.bbox.x0, y: posed.bbox.y1 }),
    toPane({ x: posed.bbox.x1, y: posed.bbox.y1 }),
    toPane({ x: posed.bbox.x0, y: posed.bbox.y0 }),
    toPane({ x: posed.bbox.x1, y: posed.bbox.y0 }),
  ];
  const expected = [
    Math.min(...projected.map((point) => point.x)),
    Math.min(...projected.map((point) => point.y)),
    Math.max(...projected.map((point) => point.x)),
    Math.max(...projected.map((point) => point.y)),
  ];
  for (const [index, edge] of [
    [0, "left"],
    [1, "top"],
    [2, "right"],
    [3, "bottom"],
  ]) {
    assert(
      Math.abs(rings.bbox[index] - expected[index]) <= 3,
      `the silhouette ${edge} edge follows the posed rectangles, got ` +
        `${rings.bbox[index]} against ${expected[index].toFixed(1)}`,
    );
  }
  // Every outer corner of the posed union carries the stroke, the covered lower
  // rectangle adds no inner ring, and the concave gap stays empty.
  for (const corner of posed.outline) {
    assert(
      colourNear(on, toPane(corner), silhouette),
      `the ring follows the posed corner ${corner.x}/${corner.y}`,
    );
  }
  for (const point of posed.interior) {
    assert(
      !colourNear(on, toPane(point), silhouette, 0),
      `no ring crosses the posed interior at ${point.x}/${point.y}`,
    );
  }
  assert(posed.notch.length > 0, "the posed union has a concave gap to check");
  for (const point of posed.notch) {
    assert(
      !colourNear(on, toPane(point), silhouette),
      `the ring stays out of the concave gap at ${point.x}/${point.y}`,
    );
  }
  // A two-and-a-half pixel stroke cannot cover a large share of the union,
  // while a filled silhouette would.
  assert(
    rings.count < (posed.area * camera.scale ** 2) / 4,
    `the silhouette is one stroke, not a fill, got ${rings.count} of ` +
      `${Math.round(posed.area * camera.scale ** 2)} pixels`,
  );
  assert(colourPixels(on, centreOfMass).count > 4, "the centre of mass is drawn");
  assert.match(await legend.innerText(), /2 supports/);
  assert(
    colourPixels(on, supportPoint, 40).count > 4,
    "the two support points are drawn",
  );

  // Turning it off restores exactly the artwork that was painted before.
  await button("Silhouette and balance").click();
  assert.equal(await legend.count(), 0);
  await page.waitForTimeout(500);
  const restored = await paneShot(page, "balance-restored");
  assert.deepEqual(
    restored.pixels,
    off.pixels,
    "turning the balance overlay off restores the pane",
  );

  // Preview keeps the clean surface: no legend, no silhouette.
  await button("Silhouette and balance").click();
  await legend.waitFor();
  await button("Preview").click();
  await page.waitForTimeout(500);
  assert.equal(await legend.count(), 0, "Preview shows no balance legend");
  assert.equal(
    colourPixels(await paneShot(page, "preview"), silhouette).count,
    0,
    "Preview paints no balance overlay",
  );
  await button("Animate").click();

  assert.deepEqual(errors, []);
  console.log(
    `Rust stage fit and balance: framing ${fittedBox.join("/")} at scale ` +
      `${fittedCamera.scale}; zoom and pan refit to the same box; ` +
      `${rings.count} silhouette pixels on the artwork extent; ` +
      `${posed.rings} ring through ${posed.outline.length} posed corners and ` +
      `${posed.notch.length} empty gaps; ` +
      `picking, restore and Preview isolation passed`,
  );
} catch (error) {
  failed = true;
  throw error;
} finally {
  await browser?.close();
  // The dev server's plugin watchers keep the process alive after a run.
  await Promise.race([
    server.close(),
    new Promise((done) => setTimeout(done, 5_000)),
  ]);
  // A clean run ends here, because the dev server's watchers keep the loop
  // alive; a failure propagates so the assertion reaches the console.
  if (!failed) process.exit(0);
}
