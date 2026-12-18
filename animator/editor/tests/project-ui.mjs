// Run from animator/editor with a built Vite output and an empty evidence directory:
// node tests/project-ui.mjs <outDir> <evidence> [orbit-folder-with-sibling-zip]
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { preview } from "vite";
import { unzipSync } from "fflate";

const { chromium } = createRequire(import.meta.url)("playwright");
const [outDir, evidence, example = "../../examples/orbit"] = process.argv.slice(2);
const project = resolve(evidence, "textured");
// The committed terms of the licensed example the picker offers.
const tankLicencePath = fileURLToPath(
  new URL("../../../examples/tank/license.txt", import.meta.url),
);
await mkdir(evidence, { recursive: true });
const server = await preview({
  build: { outDir: resolve(outDir) },
  preview: { host: "127.0.0.1", port: 0 },
});
let browser, page;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-swiftshader"],
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === origin)
      return route.continue();
    errors.push(route.request().url());
    return route.abort();
  });
  await page.goto(origin);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const menu = async (label) => {
    await button("Project").click();
    await page.getByRole("menuitem", { name: label, exact: true }).click();
  };
  const input = async (label, file) => {
    const picker = page.waitForEvent("filechooser");
    await menu(label);
    await (await picker).setFiles(file);
  };
  const ready = async () => {
    await page.waitForFunction(() =>
      document.querySelector(".portableProject > button:enabled"),
    );
    assert.equal(
      await page
        .locator("footer [role=alert]")
        .textContent({ timeout: 200 })
        .catch(() => null),
      null,
    );
  };
  const clean = async (expected = true) =>
    assert.equal(await page.locator("footer .dirty").count(), expected ? 0 : 1);
  const capture = async (name) => {
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await page.screenshot({ path: resolve(evidence, name + ".png") });
  };
  const expectArt = async () => {
    await ready();
    assert.equal(
      await page.locator(".documentName").textContent(),
      "Textured Orbit",
    );
    assert.equal(await page.locator("footer .missing").count(), 0);
    await clean();
  };
  await button("Project").waitFor();
  await page.evaluate(() => {
    window.showDirectoryPicker = undefined;
  });
  const ron = await readFile(resolve(example, "animator.ron"), "utf8");
  const packaged = unzipSync(await readFile(resolve(example) + ".zip"));
  assert.equal(Buffer.from(packaged["animator.ron"]).toString(), ron);
  await input("Open Package", resolve(example) + ".zip");
  const clips = page.getByLabel("Clip", { exact: true }).locator("option");
  await clips.filter({ hasText: "Reach" }).waitFor({ state: "attached" });
  assert.deepEqual(await clips.allTextContents(), ["Wave", "Reach"]);
  await capture("orbit");
  // The shipped example is illustrated. Derive the shape-only rig this scenario
  // needs by dropping its artwork bindings, then give two envelopes distinct
  // original PNGs so a replacement, dropped binding or re-encoded image is
  // observable in the ZIP.
  const shapes = ron
    .replace(/\n {4}textures: \{[\s\S]*?\n {4}\},/, "")
    .replace(
      /kind: "image",\n(\s*)asset: "orbit\.[^"]+",\n\s*region: None,/g,
      'kind: "rect",',
    );
  const textured = shapes.replace('name: "Orbit",', `name: "Textured Orbit",
    textures: {"left": "parts/left.png", "right": "parts/right.png"},`);
  await mkdir(resolve(project, "parts"), { recursive: true });
  let document = textured;
  for (const [asset, color] of [["left", "#48a2dc"], ["right", "#ef8654"]]) {
    document = document.replace('kind: "rect",', `kind: "image", asset: "${asset}", region: None,`);
    const png = await page.evaluate((color) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 16;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 16, 16);
      return canvas.toDataURL().split(",")[1];
    }, color);
    await writeFile(resolve(project, `parts/${asset}.png`), Buffer.from(png, "base64"));
  }
  await writeFile(resolve(project, "animator.ron"), document);
  await input("Open Project folder", project);
  await expectArt();
  await capture("folder");
  // Substitute only the OS picker: Chromium supplies real origin-private handles,
  // file streams and directory traversal in this isolated browser context.
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle("my-project", { create: true });
    window.showDirectoryPicker = async () => dir;
  });
  await menu("Save Project");
  await ready();
  await menu("Open Project folder");
  await expectArt();
  const archive = async (name) => {
    const downloaded = page.waitForEvent("download");
    await menu("Export Package ZIP");
    const path = resolve(evidence, name + ".zip");
    await (await downloaded).saveAs(path);
    await ready();
    await clean();
    return { path, entries: unzipSync(new Uint8Array(await readFile(path))) };
  };
  const original = await archive("original");
  const paths = Object.keys(original.entries).filter(
    (path) => path !== "animator.ron",
  );
  assert.deepEqual(paths.sort(), ["parts/left.png", "parts/right.png"]);
  assert.notDeepEqual(original.entries[paths[0]], original.entries[paths[1]]);
  for (const path of paths)
    assert.deepEqual(
      Buffer.from(original.entries[path]),
      await readFile(resolve(project, path)),
    );
  await button("Setup").click();
  const id = await page.getByLabel("Asset ID", { exact: true }).inputValue();
  const path = `parts/${id}.png`;
  const other = paths.find((p) => p !== path);
  await page
    .locator(".image-bindings input[type=file]")
    .setInputFiles(resolve(project, other));
  await page.locator("footer .dirty").waitFor({ state: "attached" });
  const loose = page.waitForEvent("download");
  await button("Save RON").click();
  await loose;
  await clean(false);
  let declined = false;
  page.once("dialog", async (dialog) => {
    declined = dialog.message().includes("Replace");
    await dialog.dismiss();
  });
  await menu("Save Project");
  await ready();
  assert.ok(declined);
  await clean(false);
  page.once("dialog", (dialog) => dialog.accept());
  await menu("Save Project");
  await ready();
  await clean();
  await menu("Open Project folder");
  await expectArt();
  const edited = await archive("edited");
  assert.deepEqual(edited.entries[path], original.entries[other]);
  await input("Open Package", original.path);
  await expectArt();
  await capture("package");
  const roundtrip = await archive("reopened");
  assert.deepEqual(roundtrip.entries, original.entries);
  await page.evaluate(() => {
    window.showDirectoryPicker = async () => {
      throw new DOMException("cancel", "AbortError");
    };
  });
  await menu("Open Project folder");
  await expectArt();
  await page.setViewportSize({ width: 960, height: 600 });
  await button("Project").press("ArrowDown");
  await page.locator("[role=menuitem]:focus").waitFor();
  await capture("narrow");
  await page.keyboard.press("Escape");
  assert.equal(await button("Project").getAttribute("aria-expanded"), "false");
  // Start with an unbound v1 rig, then race a pending open with an image edit.
  const rig = JSON.parse(await readFile("demo/orbit.json", "utf8"));
  // Strip the shipped portable artwork so this stays the unbound rig the race
  // needs, then point one envelope at a texture the project does not carry.
  delete rig.textures;
  for (const skin of rig.skins)
    for (const slot of skin.slots)
      for (const entry of slot.attachments)
        entry.kind = { kind: "rect", size: entry.kind.size };
  const attachment = rig.skins[0].slots[0].attachments[0];
  attachment.kind = {
    kind: "image",
    asset: "part",
    size: attachment.kind.size,
    region: null,
  };
  await page.getByLabel("Project file", { exact: true }).setInputFiles({
    name: "unbound.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(rig)),
  });
  await page.locator("footer .missing").click();
  await page.evaluate(() => {
    window.showDirectoryPicker = () =>
      new Promise((resolve) => {
        window.finishOpen = async () =>
          resolve(
            await (
              await navigator.storage.getDirectory()
            ).getDirectoryHandle("my-project"),
          );
      });
  });
  await menu("Open Project folder");
  await page
    .locator(".image-bindings input[type=file]")
    .setInputFiles(resolve(project, other));
  await page.locator("footer .dirty").waitFor({ state: "attached" });
  await page.evaluate(() => window.finishOpen());
  await page.getByText(/Project changed while opening/).waitFor();
  await clean(false);
  const added = await archive("new-binding");
  assert.deepEqual(added.entries["textures/part.png"], original.entries[other]);
  await input("Open Package", added.path);
  await ready();
  assert.equal(await page.locator("footer .missing").count(), 0);
  assert.equal(await page.locator(".documentName").textContent(), "Orbit");
  // A licensed example keeps its third-party terms through every step the
  // picker starts: the exported ZIP, a reopen with a second export, and a
  // folder save that is opened again. The bytes are compared against the
  // committed pack, so a rewrite of the CRLF text would fail here.
  const tankLicense = await readFile(tankLicencePath);
  page.on("dialog", (dialog) => dialog.accept());
  const openExample = async (label) => {
    await page.getByRole("button", { name: "Examples", exact: true }).press("ArrowDown");
    await page.getByRole("menuitem", { name: label }).click();
    await ready();
  };
  await openExample("Tank");
  const licensed = await archive("licensed");
  assert.deepEqual(Buffer.from(licensed.entries["license.txt"]), tankLicense);
  const order = Object.keys(licensed.entries);
  assert.equal(order.at(-1), "animator.ron");
  assert.equal(order.at(-2), "license.txt", "terms sit before the document");
  await capture("licensed");
  await input("Open Package", licensed.path);
  await ready();
  const reexported = await archive("licensed-reopened");
  assert.deepEqual(reexported.entries, licensed.entries);
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle("licensed-project", { create: true });
    window.showDirectoryPicker = async () => dir;
  });
  await menu("Save Project");
  await ready();
  const savedTerms = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle("licensed-project");
    const file = await (await dir.getFileHandle("license.txt")).getFile();
    return Array.from(new Uint8Array(await file.arrayBuffer()));
  });
  assert.deepEqual(Buffer.from(savedTerms), tankLicense);
  await menu("Open Project folder");
  await ready();
  const folderTerms = await archive("licensed-folder");
  assert.deepEqual(Buffer.from(folderTerms.entries["license.txt"]), tankLicense);
  // A project that ships no terms exports none, so the licence never leaks
  // from the pack that was open before the switch.
  await openExample("Orbit");
  const unlicensed = await archive("unlicensed");
  assert.equal("license.txt" in unlicensed.entries, false);
  assert.deepEqual(errors, []);
  console.log(
    `Folder fallback → Chromium directory → ZIP → ZIP: ${paths.length} byte-identical textures. Replacement, cancel, loose save, keyboard, stale open and new binding passed.`,
  );
} catch (error) {
  console.error(
    await page
      ?.locator("footer")
      .textContent({ timeout: 1000 })
      .catch(() => "No editor"),
  );
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
