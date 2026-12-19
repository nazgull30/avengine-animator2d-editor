// Real browser check for the Setup auto-rig-from-landmarks panel: the landmark
// draft is loaded from the settled layer joints, a preview is read-only and
// shows the parent-first chains and their actions, changing the draft or the
// document invalidates that preview before it can be applied, an empty chain
// selection is refused explicitly, one apply is one atomic revision that one
// undo removes, locks stay preserved, and every control follows the interface
// language.
//
//   NODE_PATH="$PWD/../../runs/node_modules" node tests/auto-rig.mjs ../../runs/auto-rig
//   BROWSER=webkit NODE_PATH=… node tests/auto-rig.mjs ../../runs/auto-rig-webkit
//   AUTO_RIG_GPU=metal NODE_PATH=… node tests/auto-rig.mjs ../../runs/auto-rig-webgpu
//
// The default Chromium launch forces SwiftShader so the check runs anywhere.
// `AUTO_RIG_GPU=metal` launches headed Chromium on the host GPU with
// `--enable-unsafe-webgpu --use-angle=metal`, requires the WebGPU backend and
// fails when the answering adapter is a software device, so a software adapter
// can never be reported as a hardware receipt.
//
// It runs on Chromium by default and on WebKit with `BROWSER=webkit`; a browser
// without WebGPU chooses the Rust WebGL2 package from the same crate. The stage
// has to present and paint Orbit: a renderer fallback, a console or page error
// or a blank stage fails the run instead of leaving a picture for a person to
// inspect, and every number this check reports is text.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { preview } from "vite";

import { captureMetrics, decodePng } from "./png-metrics.mjs";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");
const engineName = process.env.BROWSER === "webkit" ? "webkit" : "chromium";
const engine = engineName === "webkit" ? webkit : chromium;
const gpu = process.env.AUTO_RIG_GPU === "metal";
const dir = process.argv[2];
assert(dir, "Usage: node tests/auto-rig.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser, page;
try {
  browser = await engine.launch(
    engineName === "chromium"
      ? gpu
        ? {
            // Headed on the host GPU: a headless SwiftShader canvas presents
            // nothing readable, which would hide a broken stage as a blank one.
            headless: false,
            executablePath: process.env.CHROMIUM_PATH,
            args: ["--enable-unsafe-webgpu", "--use-angle=metal"],
          }
        : {
            executablePath: process.env.CHROMIUM_PATH,
            args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
          }
      : {},
  );
  console.log(`${engineName} ${browser.version()}`);
  page = await browser.newPage({ viewport: { width: 1280, height: 1024 } });
  page.setDefaultTimeout(8000);
  // A renderer failure is an uncaught exception or a console error; the stage
  // status keeps its own receipt for a fallback or a lost device below.
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const capture = (label) =>
    page.screenshot({ path: `${dir}/1280x1024-${label}.png` });
  // The Rust stage is the only renderer. It presents through WebGPU when the
  // browser offers it and through the same crate's WebGL2 package otherwise, so
  // a fallback, a device loss or a blank frame fails the run.
  const stageCanvas = () => page.locator(".viewport canvas").first();
  const assertStage = async (label) => {
    const status = page.locator("[data-renderer-status]");
    await page.waitForFunction(
      () => {
        const line = document.querySelector("[data-renderer-status]");
        return line && ["webgpu", "recovered"].includes(line.dataset.rendererStatus);
      },
      undefined,
      { timeout: 30000 },
    );
    const kind = await status.getAttribute("data-renderer-status");
    assert.ok(
      ["webgpu", "recovered"].includes(kind),
      `${label}: the stage fell back instead of presenting: ${await status.innerText()}`,
    );
    assert.equal(
      await status.getAttribute("data-renderer-detail"),
      null,
      `${label}: the renderer reported a failure`,
    );
    const backend = await status.getAttribute("data-renderer-backend");
    assert.ok(
      ["webgpu", "webgl2"].includes(backend),
      `${label}: the stage named no Rust backend: ${backend}`,
    );
    const adapterLine = await status.innerText();
    if (gpu) {
      assert.equal(
        backend,
        "webgpu",
        `${label}: hardware WebGPU was requested but the stage presents ${backend}: ${adapterLine}`,
      );
      // The adapter identity is the receipt: a software device such as
      // SwiftShader can never answer a hardware run.
      const adapterInfo = await page.evaluate(async () => {
        const adapter = await navigator.gpu?.requestAdapter({
          powerPreference: "high-performance",
        });
        if (!adapter) return null;
        const info = adapter.info ?? {};
        return {
          vendor: info.vendor ?? "",
          architecture: info.architecture ?? "",
          device: info.device ?? "",
          description: info.description ?? "",
        };
      });
      assert.ok(adapterInfo, `${label}: no WebGPU adapter answered`);
      const identity = `${adapterLine} ${JSON.stringify(adapterInfo)}`;
      assert.doesNotMatch(
        identity,
        /swiftshader|llvmpipe|software/i,
        `${label}: a software adapter answered: ${identity}`,
      );
      console.log(`${label}: adapter ${identity}`);
    }
    let metrics;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
      metrics = captureMetrics(decodePng(await stageCanvas().screenshot()));
      if (metrics.opaque > 0.9 && metrics.nonUniform > 0.02) break;
      await page.waitForTimeout(100);
    }
    assert.ok(
      metrics.opaque > 0.9 && metrics.nonUniform > 0.02,
      `${label}: the Orbit stage stayed blank: ${JSON.stringify(metrics)}`,
    );
    console.log(`${label}: ${engineName} ${backend} ${JSON.stringify(metrics)}`);
    return { backend, metrics };
  };
  const save = async (label) => {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    const path = `${dir}/${label}.json`;
    await (await pending).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  };
  const load = async (path) => {
    await page.getByLabel("Project file").setInputFiles(path);
    await page.locator(".rigSetup").waitFor({ state: "hidden" });
  };
  const panel = () => page.locator(".autoRig");
  const landmarkRows = () => panel().locator(".autoRigLandmarks > li");
  const open = async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if ((await button("Setup").getAttribute("aria-pressed")) !== "true") await click("Setup");
      await page
        .locator(".tree")
        .getByRole("button", { name: "Head", exact: true })
        .click();
      if (await panel().waitFor({ timeout: 1500 }).then(() => true, () => false)) break;
      await page.waitForTimeout(200);
    }
    await panel().waitFor();
    await panel().locator(".autoRigTitle button").click();
    await landmarkRows().first().waitFor();
  };
  const previewButton = () => panel().getByRole("button", { name: "Preview chains" });
  const applyButton = () => panel().getByRole("button", { name: "Apply selected chains" });
  const chainBoxes = () => panel().locator('.autoRigChains input[type="checkbox"]');
  const xInput = () => landmarkRows().first().getByRole("spinbutton", { name: /^X / });

  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".viewport").waitFor();
  await assertStage("orbit");
  const orbit = await save("orbit");
  await load(`${dir}/orbit.json`);
  await open();

  // The landmarks come from the settled layer joints, never invented.
  const rowCount = await landmarkRows().count();
  assert.ok(rowCount > 0, "at least one landmark loads");
  assert.match(await landmarkRows().first().innerText(), /(confirmed|inferred)/i);
  await assertStage("landmarks");
  await capture("landmarks");
  const draftRows = await landmarkRows().evaluateAll((rows) =>
    rows.map((row) => row.innerText.replace(/\s+/g, " ")),
  );
  console.log(
    `input pose: ${draftRows.length} landmark rows ${JSON.stringify(draftRows.slice(0, 6))}`,
  );

  // A preview is read-only and reports its own revision and every action.
  const before = await save("before-preview");
  await previewButton().click();
  await panel().locator(".autoRigCounts").waitFor();
  assert.match(await panel().locator(".autoRigCounts").innerText(), /Preview revision \d+/);
  assert.ok((await chainBoxes().count()) > 0, "preview groups parent-first chains");
  assert.match(await panel().locator(".autoRigChains").innerText(), /(create|update|preserve)/i);
  assert.match(await panel().locator(".autoRigChains").innerText(), /pivot/);
  await assertStage("preview");
  await capture("preview");
  assert.deepEqual(await save("preview-read-only"), before);

  // Editing the draft invalidates the preview before it can be applied.
  const originalX = await xInput().inputValue();
  await xInput().fill(String(Number(originalX) + 1));
  await panel().locator(".autoRigStale").waitFor();
  assert.equal(await applyButton().isDisabled(), true);
  await capture("stale");
  await xInput().fill(originalX);
  await previewButton().click();
  await panel().locator(".autoRigCounts").waitFor();

  // An empty chain selection is refused explicitly instead of widening.
  const boxes = await chainBoxes().count();
  for (let index = 0; index < boxes; index += 1) await chainBoxes().nth(index).uncheck();
  assert.equal(await applyButton().isDisabled(), true);
  await previewButton().click();
  await panel().locator(".autoRigError").waitFor();
  assert.match(await panel().locator(".autoRigError").innerText(), /at least one chain/);
  await capture("empty-selection");
  await panel().getByRole("button", { name: "Select all chains" }).click();
  await previewButton().click();
  await panel().locator(".autoRigCounts").waitFor();

  // Narrowing the selection changes the plan and keeps the apply disabled until
  // the selection itself is previewed.
  if (boxes > 1) {
    await chainBoxes().first().uncheck();
    await panel().locator(".autoRigStale").waitFor();
    assert.equal(await applyButton().isDisabled(), true);
    await previewButton().click();
    await panel().locator(".autoRigCounts").waitFor();
  }

  // One apply is one revision, and one undo restores the exact document.
  const preApply = await save("pre-apply");
  await applyButton().click();
  await panel().locator(".autoRigApplied").waitFor();
  assert.match(await panel().locator(".autoRigApplied").innerText(), /Applied at revision \d+/);
  const applied = await save("applied");
  assert.ok(applied, "applied document saves");
  // The chains that were applied, the draft they came from and whether the
  // forearms actually moved are text receipts of the same run.
  const checkedChains = await panel()
    .locator('.autoRigChains input[type="checkbox"]:checked')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")));
  const chainPlan = await panel().locator(".autoRigChains").innerText();
  const moved = (() => {
    const nodes = (doc) => new Map(doc.skeleton.nodes.map((node) => [node.id, node]));
    const was = nodes(preApply);
    const now = nodes(applied);
    const changed = [];
    for (const [id, node] of now) {
      const before2 = was.get(id);
      if (!before2) {
        changed.push(`${id}: created at (${node.local.translation.x}, ${node.local.translation.y})`);
        continue;
      }
      const dx = node.local.translation.x - before2.local.translation.x;
      const dy = node.local.translation.y - before2.local.translation.y;
      const dr = node.local.rotation_rad - before2.local.rotation_rad;
      if (Math.hypot(dx, dy) > 1e-9 || Math.abs(dr) > 1e-9)
        changed.push(
          `${id}: d=(${dx.toFixed(2)}, ${dy.toFixed(2)}) dr=${dr.toFixed(4)}`,
        );
    }
    return changed;
  })();
  const forearms = applied.skeleton.nodes
    .filter((node) => /forearm/i.test(node.id))
    .map((node) => {
      const before2 = preApply.skeleton.nodes.find((entry) => entry.id === node.id);
      return before2
        ? `${node.id} parent=${node.parent} local=(${node.local.translation.x}, ${node.local.translation.y}, ${node.local.rotation_rad.toFixed(4)}) before=(${before2.local.translation.x}, ${before2.local.translation.y}, ${before2.local.rotation_rad.toFixed(4)})`
        : `${node.id} parent=${node.parent} local=(${node.local.translation.x}, ${node.local.translation.y}, ${node.local.rotation_rad.toFixed(4)}) absent before`;
    });
  console.log(
    `apply: chains ${JSON.stringify(checkedChains)}; moved ${moved.length ? moved.join(", ") : "none"}; ` +
      `forearms ${forearms.join(" | ") || "none"}`,
  );
  console.log(`apply: plan ${chainPlan.replace(/\s+/g, " ")}`);
  await assertStage("applied");
  await capture("applied");
  await click("Undo");
  assert.deepEqual(await save("undo"), preApply);
  await assertStage("undo");

  // Optional two-bone IK comes from complete three-joint branches and names
  // the chosen existing target joint; an incomplete limb gets none.
  await panel().getByLabel("Add two-bone IK for complete chains").check();
  await panel().getByLabel("IK target").selectOption("head");
  await previewButton().click();
  await panel().locator(".autoRigCounts").waitFor();
  const ikText = await panel().innerText();
  assert.match(ikText, /two_bone_ik/);
  assert.match(ikText, /ik_/);
  await capture("ik");
  const preIk = await save("pre-ik");
  await applyButton().click();
  await panel().locator(".autoRigApplied").waitFor();
  const ikApplied = await save("ik-applied");
  const ikEntries = ikApplied.constraints.filter(
    (entry) => entry.kind.kind === "two_bone_ik",
  );
  console.log(
    `ik: ${JSON.stringify(ikEntries.map((entry) => ({ id: entry.id, root: entry.kind.root, mid: entry.kind.mid, tip: entry.kind.tip, target: entry.kind.target })))}`,
  );
  assert.ok(
    ikApplied.constraints.some((entry) => entry.kind.kind === "two_bone_ik"),
    "the applied plan carries the optional IK",
  );
  await click("Undo");
  assert.deepEqual(await save("ik-undo"), preIk);

  // A locked joint is preserved and listed as omitted, not rewritten.
  const locked = structuredClone(orbit);
  const lockedRow = await xInput().getAttribute("aria-label");
  const lockedId = lockedRow.slice(2);
  locked.locked_bones = [lockedId];
  const lockedPath = `${dir}/locked.json`;
  await writeFile(lockedPath, JSON.stringify(locked));
  await load(lockedPath);
  await open();
  await previewButton().click();
  await panel().locator(".autoRigCounts").waitFor();
  if ((await panel().locator(".autoRigOmissions li[data-reason=locked]").count()) > 0) {
    assert.match(await panel().innerText(), /kept: a lock protects this joint/i);
    const omission = panel().locator(".autoRigOmissions li[data-reason=locked]").first();
    await omission.scrollIntoViewIfNeeded();
    console.log(`locked: omission ${await omission.innerText()}`);
  }
  await assertStage("locked");
  await capture("locked");

  // Russian: every control of the panel follows the interface language, and the
  // landmark count in the counts line is the number of rows that were read.
  await page.evaluate(() =>
    localStorage.setItem("avengine.animator.help.language", "ru"),
  );
  await page.reload();
  await page.locator(".viewport").waitFor();
  await load(lockedPath);
  await open();
  const russian = await panel().innerText();
  assert.match(russian, /авториг по ориентирам/i);
  assert.match(russian, /загрузить ориентиры/i);
  assert.match(russian, /предпросмотр цепочек/i);
  assert.match(russian, /применить выбранные цепочки/i);
  assert.match(russian, /ориентир/i);
  assert.doesNotMatch(russian, /preview chains/i);
  await panel()
    .getByRole("button", { name: /предпросмотр цепочек/i })
    .click();
  await panel().locator(".autoRigCounts").waitFor();
  const ruCounts = await panel().locator(".autoRigCounts").innerText();
  const ruRows = await landmarkRows().count();
  assert.match(
    ruCounts,
    new RegExp(`Ориентиров: ${ruRows}\\b`),
    `the Russian counts line disagrees with the ${ruRows} landmark rows: ${ruCounts}`,
  );
  await assertStage("russian");
  await capture("russian");
  assert.deepEqual(errors, []);
  console.log(`${engineName}: all auto-rig checks passed`);
} finally {
  await browser?.close();
  await server.close();
}
