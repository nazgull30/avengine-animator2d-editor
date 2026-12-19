// Loopback Chromium check for the pose defect checks dialog.
//
//   npm run build
//   NODE_PATH=/tmp/pw166/node_modules node tests/pose-checks.mjs <capture-dir>
//
// The run opens the committed mesh defect fixture straight from the repository,
// samples `gap_open`, and checks the real workflow on the live stage: the shared
// runtime's findings, the representative-pose sheet and its frame strip, seeking
// a finding's exact time and opening its part in the mesh weight tools, the
// locked-layer refusal in both languages, a selective weight repair that clears
// the seam gap at the same sample and an undo that restores it, and that a run
// leaves the revision and the undo stack alone. Screenshots go to the capture
// directory with the numbers they were taken at; the three stage captures at
// the sample are decoded and compared as pixels, with the shared camera and
// playhead recorded beside them.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/pose-checks.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const fixture = fileURLToPath(
  new URL("../../mcp/tests/fixtures/mesh-defects/defect_mesh.ron", import.meta.url),
);
// The sample the lock and the repair are checked at: 0.375 s is sample 3 of the
// nine the dialog takes over gap_open's one second, and both seam findings of
// the runtime's report name it.
const AT = 0.375;
const SAMPLES = 9;

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    // Software WebGPU on this machine reports a lost device before the first
    // frame, so the stage would be indistinguishable from a defect.
    args: ["--enable-unsafe-webgpu", "--use-angle=metal"],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(45_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const button = (name) => page.getByRole("button", { name, exact: true });
  const dialog = page.locator('dialog[aria-label="Pose defect checks"]');
  const findings = dialog.locator("[data-pose-finding]");
  const strip = dialog.locator("[data-strip-time]");
  const revision = async () => {
    const text = await page.locator("footer").innerText();
    const match = /r(\d+)/.exec(text);
    assert(match, `footer names the revision: ${text}`);
    return Number(match[1]);
  };
  const exactTime = async () => {
    const label = page.locator(".exactTime");
    if (!(await label.count())) return null;
    return Number((await label.innerText()).replace("s", ""));
  };
  /** The stage playhead: an exact sample when one is set, else the frame time. */
  const stageTime = async () => {
    const exact = await exactTime();
    if (exact !== null) return exact;
    const code = await page.locator(".transport code").innerText();
    return Number(code.replace(/\D/g, "")) / 24;
  };
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => resolve()),
          ),
        ),
    );
  /** The transport ruler, the control that moves the stage playhead. */
  const seekFrame = async (target) => {
    const ruler = page.getByRole("slider", { name: "Frame" });
    const max = Number(await ruler.getAttribute("aria-valuemax"));
    assert(target <= max, `frame ${target} is inside the clip's ${max} frames`);
    const box = await ruler.boundingBox();
    await ruler.click({
      position: {
        x: Math.round((box.width * target) / Math.max(1, max)),
        y: Math.round(box.height / 2),
      },
    });
    for (let step = 0; step < 8; step += 1) {
      const landed = Number(await ruler.getAttribute("aria-valuenow"));
      if (landed === target) break;
      await ruler.press(landed < target ? "ArrowRight" : "ArrowLeft");
    }
    const landed = Number(await ruler.getAttribute("aria-valuenow"));
    assert.equal(landed, target, `the ruler landed on frame ${landed}, wanted ${target}`);
    await settle();
  };
  const runChecks = async (samples, scope = dialog, runLabel = "Run pose checks") => {
    await scope.getByLabel(/^(Samples|Сэмплы)/).fill(String(samples));
    await scope.getByRole("button", { name: runLabel }).click();
    await scope.locator("[data-pose-finding]").first().waitFor();
  };
  /** Every finding the report lists at one sampled time, as the row states it. */
  const findingsAt = (time, scope = dialog) =>
    scope.locator(`[data-pose-finding][data-pose-time="${time}"]`);
  /**
   * The numbers the row layout is judged by: the badge's own box against the
   * row it sits in and the results pane around it, plus the same for the
   * explanation. Positive overflow means something is painted outside its box.
   */
  const layout = async (scope = dialog) => {
    const row = scope.locator(`[data-pose-finding][data-pose-time="${AT}"]`).first();
    await row.waitFor();
    return row.evaluate((node) => {
      const rowBox = node.getBoundingClientRect();
      const badge = node.querySelector("[data-pose-lock]");
      const badgeBox = badge.getBoundingClientRect();
      const pane = document.querySelector(".poseResults");
      const paneBox = pane.getBoundingClientRect();
      const note = pane.querySelector("[data-pose-note]");
      return {
        row: {
          width: +rowBox.width.toFixed(2),
          client: node.clientWidth,
          scroll: node.scrollWidth,
        },
        pane: {
          width: +paneBox.width.toFixed(2),
          client: pane.clientWidth,
          scroll: pane.scrollWidth,
        },
        badge: {
          layer: badge.getAttribute("data-pose-lock"),
          text: badge.textContent,
          width: +badgeBox.width.toFixed(2),
          client: badge.clientWidth,
          scroll: badge.scrollWidth,
          right: +badgeBox.right.toFixed(2),
          rowContentRight: +(rowBox.right - 8).toFixed(2),
          inset: +(rowBox.right - 8 - badgeBox.right).toFixed(2),
        },
        note: note && {
          text: note.textContent,
          layer: note.getAttribute("data-pose-note-layer"),
          client: note.clientWidth,
          scroll: note.scrollWidth,
          right: +note.getBoundingClientRect().right.toFixed(2),
          paneContentRight: +(paneBox.right - 16).toFixed(2),
        },
      };
    });
  };
  const measured = {};
  const capture = async (name) => {
    await page.screenshot({ path: join(dir, name), fullPage: false });
  };
  /** Camera and playhead the stage host itself reports for one capture. */
  const stageState = async () => {
    const host = page.locator(".stage.webgpuStage").first();
    return {
      camera: JSON.parse(await host.getAttribute("data-camera")),
      time: Number((await stageTime()).toFixed(4)),
      renderer: await page.locator(".rendererStatus").getAttribute("data-renderer-status"),
    };
  };
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  /** Decode one Chromium PNG capture to RGBA pixels, without an image tool. */
  const decodePng = (buffer) => {
    assert(
      buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
      "a PNG capture",
    );
    let offset = 8;
    let header;
    const idat = [];
    while (offset < buffer.length) {
      const length = buffer.readUInt32BE(offset);
      const type = buffer.toString("ascii", offset + 4, offset + 8);
      const data = buffer.subarray(offset + 8, offset + 8 + length);
      if (type === "IHDR") {
        header = {
          width: data.readUInt32BE(0),
          height: data.readUInt32BE(4),
          depth: data[8],
          colorType: data[9],
          interlace: data[12],
        };
      } else if (type === "IDAT") idat.push(data);
      offset += 12 + length;
    }
    assert(header, "the capture has a header");
    assert.equal(header.depth, 8, "eight-bit channels");
    assert([2, 6].includes(header.colorType), "RGB or RGBA pixels");
    assert.equal(header.interlace, 0, "no interlacing");
    const channels = header.colorType === 6 ? 4 : 3;
    const raw = inflateSync(Buffer.concat(idat));
    const stride = header.width * channels;
    const unfiltered = Buffer.alloc(stride * header.height);
    let line = 0;
    for (let y = 0; y < header.height; y += 1) {
      const filter = raw[line];
      const row = raw.subarray(line + 1, line + 1 + stride);
      const out = unfiltered.subarray(y * stride, (y + 1) * stride);
      for (let x = 0; x < stride; x += 1) {
        const left = x >= channels ? out[x - channels] : 0;
        const up = y > 0 ? unfiltered[(y - 1) * stride + x] : 0;
        const upLeft =
          y > 0 && x >= channels ? unfiltered[(y - 1) * stride + x - channels] : 0;
        out[x] =
          (filter === 0
            ? row[x]
            : filter === 1
              ? row[x] + left
              : filter === 2
                ? row[x] + up
                : filter === 3
                  ? row[x] + ((left + up) >> 1)
                  : row[x] + paeth(left, up, upLeft)) & 0xff;
      }
      line += stride + 1;
    }
    const pixels = Buffer.alloc(header.width * header.height * 4);
    for (let index = 0, target = 0; index < unfiltered.length; index += channels, target += 4) {
      pixels[target] = unfiltered[index];
      pixels[target + 1] = unfiltered[index + 1];
      pixels[target + 2] = unfiltered[index + 2];
      pixels[target + 3] = channels === 4 ? unfiltered[index + 3] : 255;
    }
    return { ...header, channels, pixels };
  };
  /** How much of one capture is painted and how varied it is. */
  const paintStats = (image) => {
    const counts = new Map();
    for (let index = 0; index < image.pixels.length; index += 4) {
      const key =
        (image.pixels[index] << 16) |
        (image.pixels[index + 1] << 8) |
        image.pixels[index + 2];
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    let dominant = 0;
    for (const count of counts.values()) dominant = Math.max(dominant, count);
    return {
      width: image.width,
      height: image.height,
      colors: counts.size,
      dominantShare: +(dominant / (image.width * image.height)).toFixed(4),
    };
  };
  /** Pixel comparison of two captures, all channels, exact. */
  const comparePng = (first, second) => {
    assert.equal(first.width, second.width, "compared captures share a width");
    assert.equal(first.height, second.height, "compared captures share a height");
    let differentPixels = 0;
    let deltaSum = 0;
    for (let index = 0; index < first.pixels.length; index += 4) {
      const delta =
        Math.abs(first.pixels[index] - second.pixels[index]) +
        Math.abs(first.pixels[index + 1] - second.pixels[index + 1]) +
        Math.abs(first.pixels[index + 2] - second.pixels[index + 2]);
      if (delta > 0) {
        differentPixels += 1;
        deltaSum += delta;
      }
    }
    return {
      differentPixels,
      totalPixels: first.width * first.height,
      meanDelta: differentPixels ? +(deltaSum / differentPixels).toFixed(3) : 0,
    };
  };
  /** One painted stage capture with the camera, playhead and its own hash. */
  const stageShot = async (name) => {
    await settle();
    const state = await stageState();
    const buffer = await page.locator(".stage.webgpuStage").screenshot();
    await writeFile(join(dir, name), buffer);
    const image = decodePng(buffer);
    return {
      ...state,
      name,
      buffer,
      image,
      paint: paintStats(image),
      hash: createHash("sha256").update(buffer).digest("hex"),
    };
  };
  /** The refusal the dialog paints, scrolled into the results pane and visible. */
  const revealState = async (target) => {
    await target.scrollIntoViewIfNeeded();
    await settle();
    return target.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const pane = node.closest(".poseResults").getBoundingClientRect();
      const body = node.closest(".poseBody").getBoundingClientRect();
      const dialog = node.closest("dialog").getBoundingClientRect();
      const style = getComputedStyle(node);
      const inside = (inner, outer) =>
        inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;
      return {
        text: node.textContent,
        visible:
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          box.width > 0 &&
          box.height > 0,
        top: +box.top.toFixed(2),
        bottom: +box.bottom.toFixed(2),
        paneTop: +pane.top.toFixed(2),
        paneBottom: +pane.bottom.toFixed(2),
        insidePane: inside(box, pane),
        insideBody: inside(box, body),
        insideDialog: inside(box, dialog),
      };
    });
  };

  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").first().waitFor();
  const chooser = page.waitForEvent("filechooser");
  await button("Open").click();
  await (await chooser).setFiles(fixture);
  await page.getByText("mesh_defects", { exact: true }).first().waitFor();
  // The live stage is the Rust host: it must present before anything is sampled.
  await page.waitForFunction(
    () => {
      const status = document.querySelector(".rendererStatus");
      return (
        status !== null &&
        ["webgpu", "recovered"].includes(
          status.getAttribute("data-renderer-status") ?? "",
        )
      );
    },
    undefined,
    { timeout: 60_000 },
  );

  const clipSelect = page.getByLabel("Clip", { exact: true });
  await clipSelect.selectOption("gap_open");
  await settle();
  assert.equal(await revision(), 0, "a freshly opened project is revision 0");
  await page.locator(".stage").screenshot({ path: join(dir, "01-stage-0.000s.png") });

  // Sampling the clip yields the runtime's seam-gap findings on the gap part.
  await button("Pose checks").click();
  await dialog.waitFor();
  await runChecks(SAMPLES);
  const summary = await dialog.locator(".poseResults").innerText();
  assert.match(summary, /9 \/ 9/);
  assert.match(summary, /Seam gap/);
  assert.equal(
    await findings.first().getAttribute("data-pose-part"),
    "gap/gap_mesh",
  );
  const kinds = await findings.evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute("data-pose-finding")),
  );
  // gap_open opens a seam and lets the same part drift, so both kinds are the
  // shared runtime's own findings; nothing here re-measures them.
  assert(kinds.includes("gap"), "gap_open reports seam gaps");
  assert.match(summary, /Detached part/);
  assert((await strip.count()) >= 2, "the frame strip lists representative poses");
  assert.equal(await page.locator('button[aria-label="Close pose checks"]').count(), 1);
  const original = await findingsAt(AT).first().evaluate((node) => ({
    time: Number(node.getAttribute("data-pose-time")),
    part: node.getAttribute("data-pose-part"),
    kind: node.getAttribute("data-pose-finding"),
    vertex: node.getAttribute("data-pose-vertex"),
    location: node.querySelector(".poseWhere").textContent,
    value: node.querySelector(".poseValue").textContent,
  }));
  assert.equal(original.time, AT, "the report samples 0.375 s");
  assert.equal(original.part, "gap/gap_mesh");
  assert.equal(original.kind, "gap");
  await capture("02-findings-0.375s.png");

  // The contact sheet is rendered by the shared offscreen renderer; a build
  // without that package reports the gap and keeps the strip usable.
  const sheet = dialog.locator("[data-pose-sheet]");
  await page.waitForFunction(
    () =>
      document.querySelector('[data-pose-sheet="ready"], [data-pose-sheet="unavailable"]'),
    undefined,
    { timeout: 60_000 },
  );
  const sheetState = await sheet.getAttribute("data-pose-sheet");
  if (sheetState === "ready") {
    // The sheet is an `img` in the scrolling results pane: wait for its own
    // readiness, scroll it in, and judge the box the user actually sees.
    await sheet.scrollIntoViewIfNeeded();
    await settle();
    const sheetBox = await sheet.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const pane = node.closest(".poseResults").getBoundingClientRect();
      return {
        complete: node.complete,
        naturalWidth: node.naturalWidth,
        naturalHeight: node.naturalHeight,
        width: +box.width.toFixed(2),
        height: +box.height.toFixed(2),
        insidePane:
          box.top >= pane.top - 0.5 && box.bottom <= pane.bottom + 0.5,
      };
    });
    assert(sheetBox.complete, "the sheet image finished loading");
    assert(sheetBox.naturalWidth > 0, "the sheet has painted pixels");
    assert(sheetBox.insidePane, "the sheet is scrolled into the results pane");
    measured.sheetView = sheetBox;
    await dialog.locator(".poseSheet").screenshot({ path: join(dir, "03-sheet-0.375s.png") });
  } else {
    console.log("gap: the offscreen renderer package is absent; the contact sheet was not rendered");
  }

  // A strip frame seeks the stage to that sampled time.
  const stripTime = Number(await strip.nth(1).getAttribute("data-strip-time"));
  await strip.nth(1).click();
  await settle();
  assert.equal(
    Number((await stageTime()).toFixed(4)),
    Number(stripTime.toFixed(4)),
    "a strip frame seeks its sample",
  );

  // Selecting a finding seeks its exact time and hands the part to the tools.
  await button("Pose checks").click();
  await dialog.waitFor();
  await runChecks(SAMPLES);
  await findingsAt(AT).first().click();
  await settle();
  assert.equal(await dialog.isVisible(), false, "the dialog closes once the part is handed over");
  assert.equal(await stageTime(), AT, "the finding seeks its exact 0.375 s sample");
  const influence = page.locator('select[aria-label="Influence mesh"]');
  await influence.waitFor();
  assert.equal(await influence.inputValue(), "gap_mesh", "the finding names its part");
  await page.locator(".stage").screenshot({ path: join(dir, "04-part-0.375s.png") });
  // One painted stage capture on the exact sample for the camera and pixel
  // comparison against the repaired and undone stages below.
  const beforeRepairStage = await stageShot("11-stage-before-repair-0.375s.png");

  // The same part is preselected in Setup's mesh weight panel, at the vertex the
  // finding named, so the existing tools do the correction.
  await button("Setup").click();
  await button("Mesh weights").click();
  const weights = page.locator('section[aria-label="Mesh weights"]');
  await weights.waitFor();
  assert.equal(
    await weights.getByLabel("Mesh weight part", { exact: true }).inputValue(),
    "gap/gap_mesh",
  );
  const vertexInput = weights.getByLabel("Mesh weight vertex", { exact: true });
  assert.equal(await vertexInput.inputValue(), original.vertex, "the weight panel opens on the finding's vertex");
  await weights.screenshot({ path: join(dir, "05-weights-0.375s.png") });
  await button("Close mesh weights").click();
  await button("Animate").click();

  // A run is read-only: revision and undo history are untouched.
  assert.equal(await revision(), 0, "pose checks never bump the revision");

  // A locked layer keeps the time change and refuses to open the part.
  await button("Layers and masks").click();
  const layers = page.locator('dialog[aria-label="Layers and masks"]');
  await layers.waitFor();
  await layers.locator("button").filter({ hasText: "Base" }).first().click();
  await layers.getByLabel("Locked").check();
  await page.locator('dialog[aria-label="Layers and masks"] button[aria-label="Close layers and masks"]').click();
  await settle();
  assert.equal(await revision(), 1, "the lock is one edit");

  await button("Pose checks").click();
  await dialog.waitFor();
  await runChecks(SAMPLES);
  const locked = await findingsAt(AT).first();
  assert.equal(await locked.getAttribute("data-pose-locked"), "true");
  assert.equal(await locked.getAttribute("data-pose-part"), "gap/gap_mesh");
  // Selecting the locked finding is the blocked edit: the time moves and the
  // explanation appears in place of the tools.
  await locked.click();
  await settle();
  assert.equal(await dialog.isVisible(), true, "a locked part keeps the dialog open");
  assert.equal(await stageTime(), AT, "a locked finding still seeks its exact sample");
  assert.equal(
    await page.locator('section[aria-label="Mesh weights"]').count(),
    0,
    "a locked part opens no weight tools",
  );
  assert.equal(await revision(), 1, "a refused correction is not an edit");
  const en = await layout();
  // The badge is a pill of its own words inside the row, not a squeezed cell:
  // it is wide enough for its text (the shared `em` divider rule had squeezed
  // it to 1px), its text is not clipped and it ends inside the row's content
  // edge, and neither the row nor the pane scrolls sideways.
  assert.equal(en.badge.layer, "base");
  assert.equal(en.badge.text, "locked");
  assert(en.badge.width >= 48, `the locked badge keeps its words: ${en.badge.width}px`);
  assert(en.badge.width > en.badge.client * 0.9, "the badge is not a collapsed divider");
  assert(en.badge.scroll <= en.badge.client + 1, "the badge's text fits the badge");
  assert(en.badge.inset >= 0, "the badge ends inside the row");
  assert(en.row.scroll <= en.row.client, "the finding row does not scroll sideways");
  assert(en.pane.scroll <= en.pane.client, "the results pane does not scroll sideways");
  assert(en.note, "the finding states why the tools stay closed");
  assert.match(en.note.text, /Layer “base” is locked/);
  assert.match(en.note.text, /Unlock the layer/);
  assert.equal(en.note.layer, "base");
  assert(en.note.scroll <= en.note.client + 1, "the explanation fits its pane width");
  assert(en.note.right <= en.note.paneContentRight + 0.5, "the explanation ends inside the pane");
  measured.lockedEn = { ...en, revision: await revision(), at: AT };
  // Selecting the locked finding has to reveal the refusal in the pane, not
  // merely attach it to a row that sits below the fold.
  const enReveal = await revealState(dialog.locator("[data-pose-note]"));
  assert(enReveal.visible, "the refusal is painted");
  assert(enReveal.insidePane, "the refusal and unlock instruction are scrolled into the pane");
  assert(enReveal.insideDialog, "the refusal stays inside the dialog");
  assert.match(enReveal.text, /Unlock the layer/);
  measured.lockedEn.reveal = enReveal;
  await dialog.locator(".poseResults").screenshot({
    path: join(dir, "06a-locked-refusal-en-0.375s.png"),
  });
  await page.locator('button[aria-label="Close pose checks"]').click();

  // The same dialog reads in Russian without any other change to the sample.
  await page.evaluate(() => {
    localStorage.setItem("avengine.animator.help.language", "ru");
    window.dispatchEvent(
      new CustomEvent("animator-help-language", { detail: "ru" }),
    );
  });
  const ru = page.locator('dialog[aria-label="Проверки дефектов поз"]');
  await page.getByRole("button", { name: "Проверки поз", exact: true }).click();
  await ru.waitFor();
  await runChecks(SAMPLES, ru, "Запустить проверки");
  const russian = await ru.locator(".poseResults").innerText();
  assert.match(russian, /Разрыв шва/);
  assert.match(russian, /Находки/);
  await ru.locator(`[data-pose-finding][data-pose-time="${AT}"]`).first().click();
  await settle();
  assert.equal(await ru.isVisible(), true, "the Russian dialog also stays open");
  assert.equal(await stageTime(), AT, "the Russian finding seeks the same exact sample");
  assert.equal(
    await page.locator('section[aria-label="Mesh weights"]').count(),
    0,
    "the Russian locked part opens no weight tools",
  );
  const ruLayout = await layout(ru);
  assert.equal(ruLayout.badge.layer, "base");
  assert.equal(ruLayout.badge.text, "заблокировано");
  assert(ruLayout.badge.width >= 48, `the Russian badge keeps its words: ${ruLayout.badge.width}px`);
  assert(ruLayout.badge.width > ruLayout.badge.client * 0.9, "the Russian badge is not a collapsed divider");
  assert(ruLayout.badge.scroll <= ruLayout.badge.client + 1, "the Russian badge text fits");
  assert(ruLayout.badge.inset >= 0, "the Russian badge ends inside the row");
  assert(ruLayout.row.scroll <= ruLayout.row.client, "the Russian row does not scroll sideways");
  assert(ruLayout.pane.scroll <= ruLayout.pane.client, "the Russian pane does not scroll sideways");
  assert(ruLayout.note, "the Russian finding states why the tools stay closed");
  assert.match(ruLayout.note.text, /Слой «base» заблокирован/);
  assert.match(ruLayout.note.text, /Разблокируйте слой/);
  assert.equal(ruLayout.note.layer, "base");
  assert(ruLayout.note.scroll <= ruLayout.note.client + 1, "the Russian explanation fits");
  assert(ruLayout.note.right <= ruLayout.note.paneContentRight + 0.5);
  measured.lockedRu = { ...ruLayout, revision: await revision(), at: AT };
  // The Russian refusal and its unlock instruction have to be scrolled into
  // view as well, so the evidence shows what the user can read after the click.
  const ruReveal = await revealState(ru.locator("[data-pose-note]"));
  assert(ruReveal.visible, "the Russian refusal is painted");
  assert(ruReveal.insidePane, "the Russian refusal is scrolled into the pane");
  assert(ruReveal.insideDialog, "the Russian refusal stays inside the dialog");
  assert.match(ruReveal.text, /Разблокируйте слой/);
  measured.lockedRu.reveal = ruReveal;
  await ru.locator(".poseResults").screenshot({
    path: join(dir, "06-locked-0.375s-ru.png"),
  });
  await capture("06b-locked-dialog-0.375s-ru.png");
  await page.locator('button[aria-label="Закрыть проверки поз"]').click();
  // Back to English for the repair, whose labels are read from the editor.
  await page.evaluate(() => {
    localStorage.setItem("avengine.animator.help.language", "en");
    window.dispatchEvent(
      new CustomEvent("animator-help-language", { detail: "en" }),
    );
  });

  // Undo rolls back the lock itself: every revision is a new command, so the
  // undo lands one revision above the lock and no diagnostics call ever sat in
  // the history between them.
  await button("Undo").click();
  await settle();
  assert.equal(await revision(), 2, "undo rolls back only the lock");
  await button("Layers and masks").click();
  await layers.waitFor();
  await layers.locator("button").filter({ hasText: "Base" }).first().click();
  assert.equal(await layers.getByLabel("Locked").isChecked(), false, "the layer is unlocked again");
  await page.locator('dialog[aria-label="Layers and masks"] button[aria-label="Close layers and masks"]').click();
  await settle();
  assert.equal(await dialog.isVisible(), false, "an edit discards a report that described the old document");

  // The repair is a selective weight edit at the seam the finding named: both
  // gap_bone vertices of the two seam pairs (4 and 7) take the seam's root side,
  // so the pair shares one bone and cannot split. Nothing else is touched.
  await button("Pose checks").click();
  await dialog.waitFor();
  await runChecks(SAMPLES);
  await findingsAt(AT).first().click();
  await settle();
  assert.equal(await stageTime(), AT, "the unlocked finding seeks the same exact sample");
  assert.equal(await influence.inputValue(), "gap_mesh", "the unlocked finding names its part");
  await button("Setup").click();
  await button("Mesh weights").click();
  await weights.waitFor();
  const repairedRevision = await revision();
  for (const vertex of [4, 7]) {
    await vertexInput.fill(String(vertex));
    await settle();
    assert.equal(await vertexInput.inputValue(), String(vertex), "the panel moved to the seam vertex");
    const cell = weights.getByLabel("Weight of root", { exact: true });
    await cell.fill("1");
    await cell.press("Enter");
    await settle();
    assert.equal(await cell.inputValue(), "1", `root owns vertex ${vertex}`);
  }
  assert.equal(await revision(), repairedRevision + 2, "each seam vertex is one weight edit");
  await weights.screenshot({ path: join(dir, "07-repair-weights-0.375s.png") });
  await button("Close mesh weights").click();
  await button("Animate").click();

  // The same sample is clean after the repair: the seam gap at 0.375 s is gone.
  await button("Pose checks").click();
  await dialog.waitFor();
  await dialog.getByLabel(/^Samples/).fill(String(SAMPLES));
  await dialog.getByRole("button", { name: "Run pose checks" }).click();
  await dialog.getByText(/9 \/ 9/).waitFor();
  const afterRepair = await findingsAt(AT).count();
  const gapAfterRepair = await dialog
    .locator(`[data-pose-finding="gap"][data-pose-time="${AT}"]`)
    .count();
  assert.equal(afterRepair, 0, `no finding is left at ${AT} s after the repair`);
  assert.equal(gapAfterRepair, 0, "the seam gap at 0.375 s is repaired");
  measured.repair = {
    at: AT,
    vertices: [4, 7],
    revision: await revision(),
    findingsAtSample: afterRepair,
    gapAtSample: gapAfterRepair,
  };
  await capture("08-repaired-0.375s.png");
  // The repaired dialog has no finding at 0.375 s to click, so the transport
  // ruler takes the stage back to that exact sample before the capture.
  await page.locator('button[aria-label="Close pose checks"]').click();
  await seekFrame(Math.round(AT * 24));
  assert.equal(await stageTime(), AT, "the repaired stage returns to the sample");
  const repairedStage = await stageShot("12-stage-repaired-0.375s.png");

  // Undo returns the seam to its original weights. Undo is an edit, so the
  // report that described the repaired document is discarded and the panel
  // starts empty instead of driving tools from a stale finding.
  for (let step = 0; step < 2; step += 1) await button("Undo").click();
  await settle();
  await button("Pose checks").click();
  await dialog.waitFor();
  await dialog.getByText("Run the checks to sample this clip's poses.").waitFor();
  assert.equal(await findings.count(), 0, "an edit discards the repaired report");
  measured.discarded = { at: AT, findings: 0, revision: await revision() };
  await page.locator('button[aria-label="Close pose checks"]').click();

  // The same sample now reports exactly the finding the project opened with.
  await button("Pose checks").click();
  await dialog.waitFor();
  await runChecks(SAMPLES);
  const restored = await findingsAt(AT).first().evaluate((node) => ({
    time: Number(node.getAttribute("data-pose-time")),
    part: node.getAttribute("data-pose-part"),
    kind: node.getAttribute("data-pose-finding"),
    vertex: node.getAttribute("data-pose-vertex"),
    location: node.querySelector(".poseWhere").textContent,
    value: node.querySelector(".poseValue").textContent,
  }));
  assert.deepEqual(restored, original, "undo restores the original finding at 0.375 s");
  assert.equal(await revision(), 6, "two weight edits and two undos are four revisions above the unlocked project");
  measured.undo = {
    at: AT,
    finding: restored,
    revision: await revision(),
    findingsAtSample: await findingsAt(AT).count(),
  };
  await capture("09-undo-restored-0.375s.png");
  await page.locator('button[aria-label="Close pose checks"]').click();
  const undoneStage = await stageShot("13-stage-undo-0.375s.png");
  // The same camera and the same exact sample are required for all three
  // painted captures; the repair changes pixels and the undo restores them.
  const beforeVsRepair = comparePng(beforeRepairStage.image, repairedStage.image);
  const beforeVsUndo = comparePng(beforeRepairStage.image, undoneStage.image);
  for (const shot of [beforeRepairStage, repairedStage, undoneStage]) {
    assert.equal(shot.time, AT, `${shot.name} is captured at ${AT} s`);
    assert(
      ["webgpu", "recovered"].includes(shot.renderer),
      `${shot.name} is presented by the live renderer`,
    );
    assert(shot.paint.colors >= 8, `${shot.name} has painted relief`);
    assert(shot.paint.dominantShare < 0.995, `${shot.name} is not a flat placeholder`);
    assert.deepEqual(shot.camera, beforeRepairStage.camera, `${shot.name} shares the camera`);
  }
  assert.equal(
    beforeVsUndo.differentPixels,
    0,
    "undo repaints the pre-repair stage at the same sample",
  );
  assert(beforeVsRepair.differentPixels > 0, "the repair changes the painted stage");
  measured.stage = {
    at: AT,
    camera: beforeRepairStage.camera,
    captures: [beforeRepairStage, repairedStage, undoneStage].map(
      ({ name, time, renderer, hash, paint }) => ({ name, time, renderer, hash, paint }),
    ),
    beforeVsRepair,
    beforeVsUndo,
  };
  await writeFile(
    join(dir, "stage-comparison.json"),
    `${JSON.stringify(measured.stage, null, 2)}\n`,
  );

  // The unlocked part is editable and the run still leaves history alone.
  await button("Pose checks").click();
  await dialog.waitFor();
  await runChecks(5);
  const reopened = Number(await findings.first().getAttribute("data-pose-time"));
  await findings.first().click();
  await settle();
  assert.equal(
    (await stageTime()).toFixed(4),
    reopened.toFixed(4),
    "an editable part navigates to its sample again",
  );
  assert.equal(await revision(), 6, "later checks still add no revision");
  await page.locator(".stage").screenshot({
    path: join(dir, "10-unlocked-part.png"),
  });

  assert.deepEqual(errors, []);
  measured.errors = errors.length;
  measured.sheet = sheetState;
  measured.revision = await revision();
  await writeFile(join(dir, "metrics.json"), `${JSON.stringify(measured, null, 2)}\n`);
  console.log(
    `PASS: pose checks at ${AT}s seek exactly, the locked layer keeps the time and explains itself in EN/RU, the selective weight repair clears the seam gap at the same sample (${sheetState} sheet), the three stage captures share one camera and undo repaints the pre-repair pixels, and undo restores the original finding`,
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
