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
// directory with the numbers they were taken at, and are never compared.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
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
  await capture("06-locked-0.375s-ru.png");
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
  await page.locator('button[aria-label="Close pose checks"]').click();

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
    `PASS: pose checks at ${AT}s seek exactly, the locked layer keeps the time and explains itself in EN/RU, the selective weight repair clears the seam gap at the same sample (${sheetState} sheet), and undo restores the original finding`,
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
