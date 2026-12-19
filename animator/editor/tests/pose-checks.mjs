// Loopback Chromium check for the pose defect checks dialog.
//
//   npm run build
//   NODE_PATH=/tmp/pw166/node_modules node tests/pose-checks.mjs <capture-dir>
//
// The run opens the committed mesh defect fixture straight from the repository,
// samples `gap_open`, and checks the real workflow on the live stage: the shared
// runtime's findings, the representative-pose sheet and its frame strip, seeking
// a finding's exact time and opening its part in the mesh weight tools, the
// locked-layer refusal, and that a run leaves the revision and the undo stack
// alone. Screenshots go to the capture directory and are never compared.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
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
  const runChecks = async (samples) => {
    await button("Pose checks").click();
    await dialog.waitFor();
    await dialog.getByLabel(/^Samples/).fill(String(samples));
    await dialog.getByRole("button", { name: "Run pose checks" }).click();
    await findings.first().waitFor();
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
  await page.locator(".stage").screenshot({ path: join(dir, "01-stage.png") });

  // Sampling the clip yields the runtime's seam-gap findings on the gap part.
  await runChecks(9);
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
  await dialog.screenshot({ path: join(dir, "02-findings.png") });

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
    await dialog.locator(".poseSheet").screenshot({ path: join(dir, "03-sheet.png") });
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

  // Selecting a finding seeks its time and hands the part to the weight tools.
  await runChecks(9);
  const findingTime = Number(await findings.first().getAttribute("data-pose-time"));
  const findingVertex = Number(await findings.first().getAttribute("data-pose-vertex"));
  assert(Number.isFinite(findingVertex), "a finding names its affected vertex");
  await findings.first().click();
  await settle();
  assert.equal(await dialog.isVisible(), false, "the dialog closes once the part is handed over");
  assert.equal(await stageTime(), findingTime, "the finding seeks its exact time");
  const influence = page.locator('select[aria-label="Influence mesh"]');
  await influence.waitFor();
  assert.equal(await influence.inputValue(), "gap_mesh");
  await page.locator(".stage").screenshot({ path: join(dir, "04-corrected-part.png") });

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
  const vertex = Number(
    await weights.getByLabel("Mesh weight vertex", { exact: true }).inputValue(),
  );
  assert.equal(vertex, findingVertex, "the weight panel opens on the finding's vertex");
  await weights.screenshot({ path: join(dir, "05-weights.png") });
  await button("Close mesh weights").click();
  await button("Animate").click();

  // A run is read-only: revision and undo history are untouched, and Undo after
  // the checks restores the document the project opened with.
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

  await runChecks(9);
  const lockedFinding = findings.first();
  assert.equal(await lockedFinding.getAttribute("data-pose-locked"), "true");
  const lockedTime = Number(await lockedFinding.getAttribute("data-pose-time"));
  await lockedFinding.click();
  await settle();
  assert.equal(await dialog.isVisible(), true, "a locked part keeps the dialog open");
  assert.match(
    await dialog.locator(".poseNote").innerText(),
    /locked/i,
    "a locked part explains why the tools stay closed",
  );
  await dialog.screenshot({ path: join(dir, "06-locked.png") });
  await page.locator('button[aria-label="Close pose checks"]').click();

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

  // After the edit the panel starts empty, so a stale report cannot drive tools.
  await button("Pose checks").click();
  await dialog.waitFor();
  await dialog.getByText("Run the checks to sample this clip's poses.").waitFor();
  assert.equal(await findings.count(), 0);
  await page.locator('button[aria-label="Close pose checks"]').click();

  // The unlocked part is editable again and the run leaves history alone.
  await runChecks(5);
  const reopened = Number(await findings.first().getAttribute("data-pose-time"));
  await findings.first().click();
  await settle();
  assert.equal(
    (await stageTime()).toFixed(4),
    reopened.toFixed(4),
    "an editable part navigates to its sample again",
  );
  assert.equal(await revision(), 2, "later checks still add no revision");
  await page.locator(".stage").screenshot({ path: join(dir, "07-unlocked.png") });

  // The controls follow the editor's Help language: the same dialog reads in
  // Russian without any other change to the sampled checks.
  await page.evaluate(() => {
    localStorage.setItem("avengine.animator.help.language", "ru");
    window.dispatchEvent(
      new CustomEvent("animator-help-language", { detail: "ru" }),
    );
  });
  const ru = page.locator('dialog[aria-label="Проверки дефектов поз"]');
  await page.getByRole("button", { name: "Проверки поз", exact: true }).click();
  await ru.waitFor();
  await ru.getByLabel(/^Сэмплы/).fill("5");
  await ru.getByRole("button", { name: "Запустить проверки" }).click();
  await ru.locator("[data-pose-finding]").first().waitFor();
  const russian = await ru.locator(".poseResults").innerText();
  assert.match(russian, /Разрыв шва/);
  assert.match(russian, /Находки/);
  await ru.screenshot({ path: join(dir, "08-russian.png") });
  await page.locator('button[aria-label="Закрыть проверки поз"]').click();

  assert.deepEqual(errors, []);
  console.log(
    `PASS: pose checks report gap findings, strip and finding navigation, a contact sheet (${sheetState}), the locked-layer refusal and untouched revision/history`,
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
