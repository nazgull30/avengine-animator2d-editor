// Real Chromium check for the Setup rig-semantics panel: tags keep custom
// roles, symmetry pairs commit canonically, support points round-trip through
// Save JSON, and every applied edit is one undoable revision.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/rigsemantics.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser, page;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  console.log(browser.version());
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const capture = (label) =>
    page.screenshot({ path: `${dir}/1280x720-${label}.png` });
  const save = async (label) => {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    const path = `${dir}/${label}.json`;
    await (await pending).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  };
  const open = async () => {
    await click("Setup");
    await click("Head");
    await page.locator(".rigSemantics").waitFor();
  };
  const details = (title) =>
    page.locator(".rigSemantics details").filter({ hasText: title });
  const summary = (title) => details(title).locator("summary").click();
  const annotationOf = (document, id) =>
    (document.annotations ?? []).find(
      (entry) => entry.target.kind === "node" && entry.target.node === id,
    );
  const tagsOf = (document, id) => annotationOf(document, id)?.tags ?? [];
  const pairNames = (document) =>
    (document.symmetric_pairs ?? []).map((pair) => [pair.left.node, pair.right.node]);

  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  const orbit = await save("orbit");
  await page.getByLabel("Project file").setInputFiles(`${dir}/orbit.json`);
  await page.locator(".rigSetup").waitFor({ state: "hidden" });

  // Roles are authored outside this panel; editing tags must keep them.
  const seeded = structuredClone(orbit);
  seeded.annotations = [
    { target: { kind: "node", node: "head" }, roles: ["socket"], tags: [] },
  ];
  await writeFile(`${dir}/roles.json`, JSON.stringify(seeded));
  await page.getByLabel("Project file").setInputFiles(`${dir}/roles.json`);
  await page.locator(".rigSetup").waitFor({ state: "hidden" });
  await open();
  assert.match(await details("Tags").innerText(), /Custom roles kept: socket/);

  // Invalid tag drafts stay in the panel and never reach the document.
  const tags = page.locator('.rigSemantics input[name="tags"]');
  await tags.fill("hero, hero");
  await click("Apply tags");
  assert.match(await details("Tags").locator("[role=alert]").innerText(), /Duplicate tag/);
  assert.deepEqual(tagsOf(await save("duplicate"), "head"), []);
  await tags.fill("hero, cloth");
  await click("Apply tags");
  const tagged = await save("tagged");
  assert.deepEqual(annotationOf(tagged, "head").roles, ["socket"]);
  assert.deepEqual(annotationOf(tagged, "head").tags, ["hero", "cloth"]);
  await capture("tags");
  await click("Undo");
  const untagged = await save("tags-undone");
  assert.deepEqual(annotationOf(untagged, "head").roles, ["socket"]);
  assert.deepEqual(tagsOf(untagged, "head"), []);
  await click("Redo");
  assert.deepEqual(tagsOf(await save("tags-redone"), "head"), ["hero", "cloth"]);

  // Symmetry pairs reject a self pair, then commit in canonical order.
  await open();
  await summary("Symmetry pairs");
  const right = details("Symmetry pairs").getByLabel("Pair right", { exact: true });
  await right.selectOption("node:head");
  await click("Add symmetry pair");
  assert.match(
    await details("Symmetry pairs").locator("[role=alert]").innerText(),
    /two different objects/,
  );
  assert.deepEqual(pairNames(await save("self-pair")), []);
  await right.selectOption("node:chest");
  await click("Add symmetry pair");
  const paired = await save("paired");
  assert.deepEqual(pairNames(paired), [["chest", "head"]]);
  assert.deepEqual(annotationOf(paired, "head").roles, ["socket"]);
  await capture("pairs");
  await click("Undo");
  assert.deepEqual(pairNames(await save("pair-undone")), []);
  await click("Redo");
  assert.deepEqual(pairNames(await save("pair-redone")), [["chest", "head"]]);
  await open();
  await summary("Symmetry pairs");
  await details("Symmetry pairs").getByRole("button", { name: /chest.*head/ }).click();
  assert.deepEqual(pairNames(await save("pair-removed")), []);

  // Support points author a local offset, survive an edit and undo.
  await open();
  await summary("Contact and support points");
  await click("Add support point");
  const point = details("Contact and support points").locator("form");
  await point.getByLabel("Name").fill("Foot plant");
  await point.getByLabel("Point joint", { exact: true }).selectOption("shin.L");
  await point.getByLabel("Local X").fill("10");
  await point.getByLabel("Local Y").fill("-5");
  await click("Create point");
  const planted = await save("support");
  assert.deepEqual(planted.contact_points, [
    { id: "support_1", name: "Foot plant", node: "shin.L", kind: "support", local: { x: 10, y: -5 } },
  ]);
  assert.deepEqual(annotationOf(planted, "head").tags, ["hero", "cloth"]);
  await capture("support");
  await open();
  await summary("Contact and support points");
  await details("Contact and support points").getByRole("button", { name: /^Foot plant ·/ }).click();
  await point.getByLabel("Local Y").fill("20");
  await click("Apply point");
  const moved = await save("support-moved");
  assert.equal(moved.contact_points.length, 1);
  assert.equal(moved.contact_points[0].local.y, 20);
  await click("Undo");
  assert.equal((await save("support-undone")).contact_points[0].local.y, -5);
  await click("Redo");
  assert.equal((await save("support-redone")).contact_points[0].local.y, 20);

  // A blank offset is refused by the form before any command is sent.
  await open();
  await summary("Contact and support points");
  await details("Contact and support points").getByRole("button", { name: /^Foot plant ·/ }).click();
  await point.getByLabel("Local X").fill("");
  assert.equal(await point.evaluate((form) => form.checkValidity()), false);
  await point.getByLabel("Local X").fill("10");
  await point.getByLabel("Local Y").fill("20");
  await click("Apply point");
  const final = await save("final");
  assert.deepEqual(annotationOf(final, "head"), {
    target: { kind: "node", node: "head" },
    roles: ["socket"],
    tags: ["hero", "cloth"],
  });
  await page.getByLabel("Project file").setInputFiles(`${dir}/final.json`);
  await page.locator(".rigSetup").waitFor({ state: "hidden" });
  assert.deepEqual(await save("reopened"), final);
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.httpServer.close();
}
