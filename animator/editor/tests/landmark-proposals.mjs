// Real Chromium check for the Setup landmark-suggestions panel: suggestions stay
// opt-in and read-only until a person accepts a row, ambiguous and missing
// layers stay visible, geometry is a separate opt-in, the manual landmark pin is
// both survive save and reopen, every control follows the interface language, and
// the Rust stage keeps presenting Orbit while the panel is open. Every number
// this check reports is text: a blank stage or a renderer failure fails the run
// instead of leaving a picture for a person to inspect.
// both survive save and reopen, and every control follows the interface language.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { preview } from "vite";

import { captureMetrics, decodePng } from "./png-metrics.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/landmark-proposals.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser, page;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  console.log(browser.version());
  page = await browser.newPage({ viewport: { width: 1280, height: 1024 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  // A renderer failure is a console error or an uncaught exception, and the
  // stage status keeps its own receipt for a fallback or a lost device.
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const capture = (label) =>
    page.screenshot({ path: `${dir}/1280x1024-${label}.png` });
  // The Rust stage is the only renderer, so a fallback, a device loss or a blank
  // frame fails the run instead of being recorded as a picture.
  const stageCanvas = () => page.locator(".viewport canvas").first();
  const assertStage = async (label) => {
    const status = page.locator("[data-renderer-status]");
    await page.waitForFunction(() => {
      const line = document.querySelector("[data-renderer-status]");
      return line && ["webgpu", "recovered"].includes(line.dataset.rendererStatus);
    }, undefined, { timeout: 30000 });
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
    return metrics;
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
  const panel = () => page.locator(".landmarkProposals");
  const row = (layer) => panel().locator("li").filter({ hasText: layer }).first();
  const open = async () => {
    // Opening a project clears the selection and then returns the workspace to
    // Animate. Either reset can land between the two clicks below, so repeat
    // them until the panel really is on screen instead of reading a half
    // applied switch.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if ((await button("Setup").getAttribute("aria-pressed")) !== "true") await click("Setup");
      // A joint and its name can appear in more than one panel, so pick the
      // hierarchy entry explicitly instead of the first matching button.
      await page
        .locator(".tree")
        .getByRole("button", { name: "Head", exact: true })
        .click();
      if (await panel().waitFor({ timeout: 1500 }).then(() => true, () => false)) break;
      await page.waitForTimeout(200);
    }
    await panel().waitFor();
    // The title button is the only localized toggle; read the panel state
    // instead of a label so the same helper works in either language.
    if (!(await panel().locator(".landmarkProposalsCounts").count()))
      await panel().locator(".landmarkProposalsTitle button").click();
    await panel().locator(".landmarkProposalsCounts").waitFor();
  };
  const slotAnnotation = (document, slot) =>
    (document.annotations ?? []).find(
      (entry) => entry.target.kind === "slot" && entry.target.slot === slot,
    );
  const pivotOf = (document, attachment) => {
    for (const skin of document.skins)
      for (const group of skin.slots)
        for (const entry of group.attachments)
          if (entry.id === attachment) return entry.pivot;
    return undefined;
  };

  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".viewport").waitFor();
  // The stage is the renderer receipt for the whole run: it must present Orbit
  // and keep presenting it while the panel is used.
  await assertStage("orbit stage");
  await stageCanvas().screenshot({ path: `${dir}/1280x1024-stage.png` });
  const orbit = await save("orbit");

  // Two joints share a name and one layer carries it, so the engine reports a
  // tie instead of settling it; two renamed layers match no joint at all.
  const seeded = structuredClone(orbit);
  seeded.skeleton.nodes.find((node) => node.id === "thigh.L").name = "Plate";
  seeded.skeleton.nodes.find((node) => node.id === "thigh.R").name = "Plate";
  seeded.slots.find((slot) => slot.id === "slot.thigh.L").name = "Plate";
  seeded.slots.find((slot) => slot.id === "slot.thigh.R").name = "Armor B";
  seeded.slots.find((slot) => slot.id === "slot.shin.L").name = "Armor C";
  const seededPath = `${dir}/layers.json`;
  await writeFile(seededPath, JSON.stringify(seeded));
  await load(seededPath);
  await open();

  // Ambiguous and missing layers stay visible, with the reason spelled out.
  const counts = await panel().locator(".landmarkProposalsCounts").innerText();
  assert.match(counts, /1 ambiguous/);
  assert.match(counts, /2 missing/);
  assert.match(await row("slot.thigh.L").innerText(), /Ambiguous/);
  assert.match(await row("slot.thigh.L").innerText(), /thigh\.L/);
  assert.match(await row("slot.thigh.L").innerText(), /thigh\.R/);
  assert.match(await row("slot.thigh.R").innerText(), /No landmark/);
  assert.match(await row("slot.thigh.R").innerText(), /joint distance is off/);
  // The heading and its count must stay above the geometry controls instead of
  // overlapping them, and the joint selector shows a whole joint name.
  const head = await page.evaluate(() => {
    const element = document.querySelector(".landmarkProposals");
    const box = (selector) => {
      const rect = element.querySelector(selector).getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
    };
    const select = element.querySelector(".landmarkProposalsControls select");
    const style = getComputedStyle(select);
    const context = document.createElement("canvas").getContext("2d");
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const chosen = select.selectedOptions[0]?.textContent ?? "";
    return {
      title: box(".landmarkProposalsTitle"),
      heading: box(".landmarkProposalsTitle h4"),
      toggle: box(".landmarkProposalsToggle"),
      radius: box(".landmarkProposalsHead label:not(.landmarkProposalsToggle)"),
      counts: box(".landmarkProposalsCounts"),
      sticky: getComputedStyle(element.querySelector(".landmarkProposalsTitle h4")).position,
      select: {
        width: select.getBoundingClientRect().width,
        text: context.measureText(chosen).width + parseFloat(style.paddingLeft) * 2,
      },
    };
  });
  assert.equal(head.sticky, "static", "the panel heading does not pin over its controls");
  assert.ok(head.heading.bottom <= head.toggle.top, "the heading clears the distance checkbox");
  assert.ok(head.counts.top >= head.radius.bottom, "the counts clear the radius field");
  assert.ok(
    head.select.text <= head.select.width,
    `the joint selector clips its own name: ${head.select.text} > ${head.select.width}`
  );
  // The stage presents Orbit in English too, and its screenshot records the
  // panel state that the metrics above describe.
  await assertStage("stage with the panel open");
  await capture("english-panel");
  await capture("suggestions");

  // Suggesting is read-only: the document, revision and history stay untouched.
  assert.deepEqual(await save("suggested"), seeded);

  // Geometry is a separate opt-in and resolves a placed layer the name missed.
  await page.getByLabel("Use joint distance").check();
  await page.getByRole("spinbutton", { name: "Radius" }).fill("500");
  await panel().locator(".landmarkProposalsCounts", { hasText: "0 missing" }).waitFor();
  assert.match(await row("slot.thigh.R").innerText(), /distance/);
  await capture("geometry");

  // Accepting a manual landmark is one annotation revision, and undo removes it.
  await row("slot.thigh.L").getByRole("combobox").selectOption("thigh.L");
  await row("slot.thigh.L").getByRole("button", { name: "Accept landmark" }).click();
  await row("slot.thigh.L").filter({ hasText: "Accepted" }).waitFor();
  // The accepted row sits far down the scrolling inspector, so bring it into the
  // viewport before its capture and prove the person can see it.
  await row("slot.thigh.L").scrollIntoViewIfNeeded();
  const visible = await page.evaluate(() => {
    const list = [...document.querySelectorAll(".landmarkProposalsList li")].find((entry) =>
      entry.textContent.includes("Accepted"),
    );
    const rect = list.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, height: window.innerHeight };
  });
  assert.ok(visible.top >= 0, `the accepted row is above the viewport: ${visible.top}`);
  assert.ok(
    visible.bottom <= visible.height,
    `the accepted row is below the viewport: ${visible.bottom} > ${visible.height}`
  );
  await capture("accepted");
  const accepted = await save("accepted");
  assert.deepEqual(slotAnnotation(accepted, "slot.thigh.L").roles, ["landmark:thigh.L"]);
  assert.deepEqual(slotAnnotation(accepted, "slot.thigh.L").tags ?? [], []);
  assert.deepEqual(
    accepted.skeleton.nodes.map((node) => node.name),
    seeded.skeleton.nodes.map((node) => node.name),
  );
  assert.deepEqual(accepted.slots.map((slot) => slot.name), seeded.slots.map((slot) => slot.name));
  await click("Undo");
  assert.equal(slotAnnotation(await save("pin-undone"), "slot.thigh.L"), undefined);
  await click("Redo");
  assert.deepEqual(slotAnnotation(await save("pin-redone"), "slot.thigh.L").roles, [
    "landmark:thigh.L",
  ]);

  // The joint anchor override moves the layer's attachment anchor in one revision.
  const anchor = pivotOf(accepted, "orbit.shin.R");
  await row("slot.shin.R").getByRole("spinbutton", { name: "X slot.shin.R" }).fill("1.25");
  await row("slot.shin.R").getByRole("button", { name: "Move joint anchor" }).click();
  const anchored = await save("anchor");
  assert.equal(pivotOf(anchored, "orbit.shin.R").offset.x, 1.25);
  assert.equal(pivotOf(anchored, "orbit.shin.R").offset.y, anchor.offset.y);
  assert.equal(pivotOf(anchored, "orbit.shin.R").rotation_rad, anchor.rotation_rad);
  assert.deepEqual(slotAnnotation(anchored, "slot.thigh.L").roles, ["landmark:thigh.L"]);
  await click("Undo");
  assert.equal(pivotOf(await save("anchor-undone"), "orbit.shin.R").offset.x, anchor.offset.x);
  await click("Redo");
  await capture("accepted-anchor");

  // Save and reopen: the accepted pin reads back as a persisted annotation, the
  // moved anchor stays, and the panel reports the pin instead of a suggestion.
  const reopenedPath = `${dir}/reopened.json`;
  await writeFile(reopenedPath, JSON.stringify(await save("reopened")));
  await load(reopenedPath);
  await page.waitForTimeout(200);
  await open();
  assert.match(await row("slot.thigh.L").innerText(), /Accepted/);
  assert.match(await row("slot.thigh.L").innerText(), /thigh\.L/);
  assert.equal(
    await row("slot.thigh.L").getByRole("combobox").inputValue(),
    "thigh.L",
  );
  const reopened = await save("reopened-again");
  assert.deepEqual(slotAnnotation(reopened, "slot.thigh.L").roles, ["landmark:thigh.L"]);
  assert.equal(pivotOf(reopened, "orbit.shin.R").offset.x, 1.25);

  // A lock is reported and refused instead of overridden: a locked attachment
  // blocks its layer, a locked bone blocks the proposed joint, and a persisted
  // pin on a locked layer is listed as refused rather than shown as accepted.
  const locked = structuredClone(orbit);
  locked.locked_attachments = ["orbit.thigh.L"];
  locked.locked_bones = ["shin.R"];
  // The annotation keeps only what a person wrote: an empty `tags` list is
  // omitted on save, so the seed omits it too and the round-trip stays exact.
  locked.annotations = [
    { target: { kind: "slot", slot: "slot.thigh.L" }, roles: ["landmark:thigh.L"] },
  ];
  const lockedPath = `${dir}/locked-input.json`;
  await writeFile(lockedPath, JSON.stringify(locked));
  await load(lockedPath);
  await open();
  assert.match(
    await row("slot.thigh.L").innerText(),
    /A lock protects this layer's attachment/,
  );
  assert.equal(await row("slot.thigh.L").getByRole("combobox").isDisabled(), true);
  assert.equal(
    await row("slot.thigh.L").getByRole("button", { name: "Accept landmark" }).isDisabled(),
    true,
  );
  assert.match(
    await row("slot.shin.R").innerText(),
    /A bone lock protects the proposed joint/,
  );
  assert.equal(
    await row("slot.shin.R").getByRole("button", { name: "Accept landmark" }).isDisabled(),
    true,
  );
  assert.equal(
    await row("slot.shin.R")
      .getByRole("combobox")
      .locator('option[value="shin.R"]')
      .isDisabled(),
    true,
  );
  assert.match(await panel().innerText(), /refused assignments/i);
  assert.match(await panel().innerText(), /slot\.thigh\.L → thigh\.L · locked/);
  assert.deepEqual(await save("locked-document"), locked);
  await capture("locked");

  // The stale pin stays removable from the panel even while its layer is locked,
  // and clearing it is one annotation revision that leaves the lock alone.
  await row("slot.thigh.L").getByRole("button", { name: "Clear accepted landmark" }).click();
  const unlocked = await save("pin-cleared");
  assert.equal(slotAnnotation(unlocked, "slot.thigh.L"), undefined);
  assert.deepEqual(unlocked.locked_attachments, ["orbit.thigh.L"]);
  assert.deepEqual(unlocked.locked_bones, ["shin.R"]);
  assert.doesNotMatch(await panel().innerText(), /refused assignments/i);

  // Russian: every control of the panel follows the interface language.
  await page.evaluate(() =>
    localStorage.setItem("avengine.animator.help.language", "ru"),
  );
  await page.reload();
  await page.locator(".viewport").waitFor();
  await load(seededPath);
  await open();
  const russian = await panel().innerText();
  // Section headings are uppercased by CSS, so match without case.
  assert.match(russian, /предложения ориентиров/i);
  assert.match(russian, /ориентир/i);
  assert.match(russian, /принять ориентир/i);
  assert.match(russian, /смещение узла/i);
  assert.match(russian, /неоднозначно/i);
  assert.match(russian, /нет ориентира/i);
  assert.match(russian, /без узла/);
  assert.doesNotMatch(russian, /suggest landmarks/i);
  await capture("russian");

  // Russian lock wording keeps the same evidence readable and offers the same
  // escape from a refused pin.
  await load(lockedPath);
  await open();
  const russianLocked = await panel().innerText();
  assert.match(russianLocked, /замок/i);
  assert.match(russianLocked, /отклонённые привязки/i);
  assert.match(russianLocked, /снять ориентир/i);
  await assertStage("stage with the Russian panel open");
  const russianHead = await page.evaluate(() => {
    const element = document.querySelector(".landmarkProposals");
    const heading = element.querySelector(".landmarkProposalsTitle h4").getBoundingClientRect();
    const toggle = element.querySelector(".landmarkProposalsToggle").getBoundingClientRect();
    const counts = element.querySelector(".landmarkProposalsCounts").getBoundingClientRect();
    return {
      bottom: heading.bottom,
      top: toggle.top,
      countsTop: counts.top,
      countsBottom: counts.bottom,
    };
  });
  assert.ok(
    russianHead.bottom <= russianHead.top,
    "the Russian heading clears the distance checkbox"
  );
  assert.ok(
    russianHead.countsTop >= russianHead.bottom,
    "the Russian counts clear the heading"
  );
  await panel().scrollIntoViewIfNeeded();
  await capture("russian-panel");
  assert.deepEqual(errors, [], "the panel and the renderer logged no error");
} finally {
  await browser?.close();
  await server.close();
}
