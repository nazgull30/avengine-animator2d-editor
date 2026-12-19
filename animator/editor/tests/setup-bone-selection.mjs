// Setup bone selection: real pointer hits on the drawn skeleton.
//
// The setup stage has no pose gizmo, so a joint used to be reachable only
// through the artwork under the pointer: a joint without a visible slot was
// unselectable and a joint under another slot's sprite selected the sprite's
// bone instead. This check clicks the bones the skeletal overlay actually
// draws - each joint, each shaft midpoint and each tip - at the default view,
// after zoom and pan, at device pixel ratio 2, and with the pan tool, and
// requires the inspector to name that joint. Every metric is text read from
// the page; no image is attached.
//
//   npm run build:pages   # with a prebuilt animator/crates/wasm-render/pkg
//   node tests/setup-bone-selection.mjs
//
// Without a built GPU package the run reports that gap. Chromium is required;
// WebKit is exercised when it can present the same stage.

import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const playwright = createRequire(import.meta.url)("playwright");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(editor, "dist");
/** Document saves the mutation check compares; outside the repository. */
const scratch = await mkdtemp(join(tmpdir(), "setup-bone-selection-"));
const nested = "/releases/v0.1.0/";
const manifest = await readFile(join(dist, "webgpu", "manifest.json"), "utf8").catch(
  () => null,
);
if (!manifest) {
  console.log(
    "skip: no dist/webgpu/manifest.json; run npm run build:pages with a built animator/crates/wasm-render/pkg",
  );
  process.exit(0);
}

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
  response.setHeader("Content-Type", TYPES[extname(file)] ?? "application/octet-stream");
  stream.on("error", () => {
    response.statusCode = 404;
    response.end();
  });
  stream.pipe(response);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const entry = `http://127.0.0.1:${server.address().port}${nested}`;

/** Joints closer than this are a shared origin and cannot be told apart. */
const SHARED_PX = 2;
/** Another bone this close to a click point makes the aim ambiguous. */
const JOINT_STEAL = 8;
const SHAFT_STEAL = 3;

function segmentDistance(point, start, end) {
  const dx = end.x - start.x,
    dy = end.y - start.y;
  const squared = dx * dx + dy * dy;
  if (!squared) return Math.hypot(point.x - start.x, point.y - start.y);
  const t = Math.max(
    0,
    Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / squared),
  );
  return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy));
}

/** Bones the skeletal overlay drew, in page coordinates, from its own CTM. */
async function readBones(page) {
  return page.evaluate(() => {
    const bones = [];
    for (const group of document.querySelectorAll(".setupBones svg > g > g")) {
      const path = group.querySelector("path");
      const matrix = path?.getScreenCTM();
      if (!path || !matrix) continue;
      const size = Number(/L([-\d.e]+) 0 L/.exec(path.getAttribute("d") ?? "")?.[1] ?? 0);
      if (!(size > 0)) continue;
      const start = new DOMPoint(0, 0).matrixTransform(matrix);
      const tip = new DOMPoint(size, 0).matrixTransform(matrix);
      bones.push({
        id: group.dataset.bone ?? "",
        start: { x: start.x, y: start.y },
        tip: { x: tip.x, y: tip.y },
      });
    }
    return bones;
  });
}

const midpoint = (bone) => ({
  x: (bone.start.x + bone.tip.x) / 2,
  y: (bone.start.y + bone.tip.y) / 2,
});

/** Why another bone could take this click, or `null` when the aim is clear. */
function shadowed(bones, bone, point, part) {
  for (const other of bones) {
    if (other.id === bone.id) continue;
    const joint = Math.hypot(point.x - other.start.x, point.y - other.start.y);
    // A tip is a joint of the next bone in most rigs, so compare tips too.
    const tip = Math.hypot(point.x - other.tip.x, point.y - other.tip.y);
    if (joint <= JOINT_STEAL || tip <= JOINT_STEAL) return `${other.id} joint`;
    if (part === "shaft" && segmentDistance(point, other.start, other.tip) <= SHAFT_STEAL)
      return `${other.id} shaft`;
  }
  return null;
}

async function selectedId(page) {
  return page.locator(".identity small").innerText();
}

/** Click one bone feature and require the inspector to name that joint. */
async function expectBone(page, bones, bone, part, point, report) {
  const other = shadowed(bones, bone, point, part);
  if (other) {
    report.shadowed += 1;
    return;
  }
  await page.mouse.click(point.x, point.y);
  const picked = await page.locator(".webgpuStage").getAttribute("data-pick-bone");
  const selected = await selectedId(page);
  const artwork = JSON.parse(
    (await page.locator(".webgpuStage").getAttribute("data-pick")) ?? "{}",
  ).bone;
  if (artwork && artwork !== bone.id) report.overridden += 1;
  assert.equal(
    selected,
    bone.id,
    `${part} of ${bone.id} at ${Math.round(point.x)},${Math.round(point.y)} selected ${selected} (pointer resolved ${picked})`,
  );
  report.checked += 1;
}

/** Every joint, shaft midpoint and tip of the current view. */
async function checkView(page, expected) {
  const bones = await readBones(page);
  assert.equal(
    bones.length,
    expected,
    `the drawn skeleton names ${bones.length} bones, expected ${expected}`,
  );
  const report = { checked: 0, shadowed: 0, overridden: 0 };
  for (const bone of bones) {
    await expectBone(page, bones, bone, "joint", bone.start, report);
    await expectBone(page, bones, bone, "shaft", midpoint(bone), report);
    await expectBone(page, bones, bone, "tip", bone.tip, report);
  }
  assert(
    report.checked >= bones.length * 2,
    `only ${report.checked} unambiguous features of ${bones.length} bones were clickable`,
  );
  return { bones, report };
}

const saveDocument = async (page, path) => {
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save JSON", exact: true }).click();
  await (await pending).saveAs(path);
  return JSON.parse(await readFile(path, "utf8"));
};

const browser = await playwright.chromium.launch({
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const lines = [];
try {
  // ---- the default view ---------------------------------------------------
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`${entry}?renderer=webgpu`);
  await page.locator(".webgpuStage canvas").waitFor();
  const before = await saveDocument(page, join(scratch, "before.json"));
  await page.getByRole("button", { name: "Setup", exact: true }).click();
  if (!(await page.locator(".setupBones svg").count())) {
    await page.getByRole("button", { name: "Show skeleton", exact: true }).click();
  }
  await page.locator(".setupBones svg > g > g path").first().waitFor();
  const expected = before.skeleton.nodes.filter((node) => node.length > 0).length;
  const base = await checkView(page, expected);
  assert(
    base.report.overridden > 0,
    "no click had to override the artwork pick, so the reported overlap was not exercised",
  );
  // Selecting a joint is not an edit: the document has to be untouched.
  const after = await saveDocument(page, join(scratch, "after.json"));
  assert.deepEqual(after, before, "selecting joints on the stage changed the document");
  lines.push(
    `default view: ${base.report.checked} features, ${base.report.shadowed} ambiguous, ${base.report.overridden} artwork picks overridden`,
  );

  // ---- zoom and pan -------------------------------------------------------
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  const zoomed = await readBones(page);
  assert(zoomed.length === expected, "zooming kept every bone");
  const zoomedReport = { checked: 0, shadowed: 0, overridden: 0 };
  for (const bone of zoomed) {
    await expectBone(page, zoomed, bone, "joint", bone.start, zoomedReport);
  }
  const box = await page.locator(".webgpuStage").boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 24);
  await page.mouse.up({ button: "middle" });
  const panned = await readBones(page);
  assert(
    Math.abs(panned[0].start.x - zoomed[0].start.x) > 10,
    "the middle-button pan moved the bones",
  );
  const pannedReport = { checked: 0, shadowed: 0, overridden: 0 };
  for (const bone of panned) {
    await expectBone(page, panned, bone, "joint", bone.start, pannedReport);
    await expectBone(page, panned, bone, "shaft", midpoint(bone), pannedReport);
  }
  lines.push(
    `zoom and pan: ${zoomedReport.checked + pannedReport.checked} features, ${zoomedReport.shadowed + pannedReport.shadowed} ambiguous`,
  );

  // ---- the pan tool and the artwork pick ----------------------------------
  await page.getByRole("button", { name: "Pan", exact: true }).click();
  const held = await selectedId(page);
  await page.mouse.click(panned[0].start.x, panned[0].start.y);
  assert.equal(
    await selectedId(page),
    held,
    "the pan tool must not select a joint on a click",
  );
  await page.getByRole("button", { name: "Animate", exact: true }).click();
  // Animate keeps the renderer's artwork pick: the click has to resolve to the
  // bone of the sprite under the pointer, which the stage reports as data-pick.
  // The pose changes with the clip, so a joint measured in the rest pose can
  // land outside every slot: an empty pick names no bone and the editor keeps
  // its current selection, which is what the joint-only pass above tolerates
  // too. Walk the first bones that do resolve a sprite instead, and require
  // that at least one of them agrees with the stage.
  let animateSelected = "";
  for (const bone of panned) {
    await page.mouse.click(midpoint(bone).x, midpoint(bone).y);
    const artwork = JSON.parse(
      (await page.locator(".webgpuStage").getAttribute("data-pick")) ?? "{}",
    ).bone;
    if (!artwork) continue;
    animateSelected = await selectedId(page);
    assert.equal(
      animateSelected,
      artwork,
      `animate selected ${animateSelected} but the artwork pick resolved ${artwork}`
    );
    break;
  }
  assert(animateSelected, "no animate click on the drawn skeleton named a sprite bone");
  await page.getByRole("button", { name: "Setup", exact: true }).click();
  assert.deepEqual(errors, [], "the stage raised no page error");
  await context.close();
  lines.push(`pan tool and animate artwork pick: ${animateSelected}`);

  // ---- device pixel ratio 2 ----------------------------------------------
  const dense = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 2,
  });
  const densePage = await dense.newPage();
  densePage.setDefaultTimeout(60_000);
  await densePage.goto(`${entry}?renderer=webgpu`);
  await densePage.locator(".webgpuStage canvas").waitFor();
  await densePage.getByRole("button", { name: "Setup", exact: true }).click();
  if (!(await densePage.locator(".setupBones svg").count())) {
    await densePage.getByRole("button", { name: "Show skeleton", exact: true }).click();
  }
  await densePage.locator(".setupBones svg > g > g path").first().waitFor();
  const denseBones = await readBones(densePage);
  const denseReport = { checked: 0, shadowed: 0, overridden: 0 };
  for (const bone of denseBones) {
    await expectBone(densePage, denseBones, bone, "joint", bone.start, denseReport);
    await expectBone(densePage, denseBones, bone, "shaft", midpoint(bone), denseReport);
  }
  await dense.close();
  lines.push(
    `ratio 2: ${denseReport.checked} features, ${denseReport.shadowed} ambiguous`,
  );

  // ---- WebKit presents the same stage ------------------------------------
  let webkit = null;
  try {
    webkit = await playwright.webkit.launch();
  } catch (error) {
    lines.push(`webkit: not launched (${String(error).split("\n")[0]})`);
  }
  if (webkit) {
    const wk = await webkit.newContext({ viewport: { width: 1280, height: 720 } });
    const wkPage = await wk.newPage();
    wkPage.setDefaultTimeout(60_000);
    const wkErrors = [];
    wkPage.on("pageerror", (error) => wkErrors.push(String(error)));
    await wkPage.goto(`${entry}?renderer=webgpu`);
    const presented = await wkPage
      .locator(".webgpuStage canvas")
      .waitFor({ timeout: 60_000 })
      .then(() => true)
      .catch(() => false);
    if (!presented) {
      lines.push(
        `webkit: no stage (${(await wkPage.locator("[data-renderer-status]").innerText().catch(() => "no status")).slice(0, 80)})`,
      );
    } else {
      await wkPage.getByRole("button", { name: "Setup", exact: true }).click();
      if (!(await wkPage.locator(".setupBones svg").count())) {
        await wkPage.getByRole("button", { name: "Show skeleton", exact: true }).click();
      }
      await wkPage.locator(".setupBones svg > g > g path").first().waitFor();
      const wkBones = await readBones(wkPage);
      const wkReport = { checked: 0, shadowed: 0, overridden: 0 };
      for (const bone of wkBones) {
        await expectBone(wkPage, wkBones, bone, "joint", bone.start, wkReport);
      }
      assert.deepEqual(wkErrors, [], "WebKit raised no page error");
      lines.push(
        `webkit: ${wkReport.checked} joints, ${wkReport.shadowed} ambiguous`,
      );
    }
    await webkit.close();
  }
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
  await rm(scratch, { recursive: true, force: true });
}
console.log(lines.join("\n"));
