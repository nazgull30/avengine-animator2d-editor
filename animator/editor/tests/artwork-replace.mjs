// Loopback Chromium check for replacing an artwork file on an existing image
// binding.
//
//   npm run build
//   NODE_PATH="$PWD/../../runs/node_modules" node tests/artwork-replace.mjs <capture-dir>
//
// The rig is the committed synthetic `tests/fixtures/textured` fixture and every
// replacement image is generated in the capture directory, so the check adds no
// binary asset and never rewrites the fixture. It opens the loose JSON (which
// carries texture IDs only, so both images start missing), replaces one file,
// then asserts from the saved document and the DOM text that the texture IDs,
// the attachment IDs and their asset references survive, that each binding
// reports its own state, that an invalid file keeps the previous bytes, that a
// replacement is outside undo history, and that a package export reopens with
// the same IDs and both files bound. A format change makes a loose save warn
// before it would keep a stale declared path; a rasterized SVG replacement
// keeps that `.png` path truthful and its package PNG bytes are exact. The
// stage's rendered pixels are sampled too: binding the PNG visibly replaces the
// body, a refused file leaves that frame untouched and binding the WebP adds
// the second part, so the check never rests on the bindings rows alone.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { preview } from "vite";
import { unzipSync } from "fflate";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/artwork-replace.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

const fixture = JSON.parse(
  await readFile("tests/fixtures/textured/rig.json", "utf8"),
);
const declared = { ...fixture.textures };
assert.deepEqual(Object.keys(declared).sort(), ["body", "head"]);
const attachmentRefs = (document) =>
  document.skins.flatMap((skin) =>
    skin.slots.flatMap((slot) =>
      slot.attachments.map(({ id, kind }) => `${id}:${kind.asset ?? ""}`),
    ),
  );
const refs = ["body_image:body", "head_image:head"];
assert.deepEqual(attachmentRefs(fixture), refs);

const server = await preview({
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
const report = {};
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const button = (name) => page.getByRole("button", { name, exact: true });
  const panel = page.locator('section[aria-label="Image bindings"]');
  const alert = page.getByRole("alert").first();
  const footer = page.locator("footer");
  const panelText = async () => (await panel.innerText()).replaceAll("\n", " ");
  const footerText = async () => (await footer.innerText()).replaceAll("\n", " ");
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => resolve()),
          ),
        ),
    );
  /** Per-asset state in the mounted Image bindings panel, selection restored. */
  const bindingStatus = async (id) => {
    const select = panel.locator("select");
    const previous = await select.inputValue();
    await select.selectOption(id);
    await settle();
    const status = await panel.locator(".ib-status").innerText();
    await select.selectOption(previous);
    await settle();
    return status;
  };
  const stage = page.locator(".stage canvas");
  /** Encoded stage frame, so a replacement is judged on rendered pixels. */
  const stageShot = async () => (await stage.screenshot()).toString("base64");
  /** Count pixels that differ between two stage frames. */
  const stageChanged = (before, after) =>
    page.evaluate(
      async ([first, second]) => {
        const load = (source) =>
          new Promise((resolve, reject) => {
            const image = new Image();
            image.onload = () => resolve(image);
            image.onerror = reject;
            image.src = `data:image/png;base64,${source}`;
          });
        const [left, right] = await Promise.all([load(first), load(second)]);
        if (left.width !== right.width || left.height !== right.height)
          return -1;
        const sheet = document.createElement("canvas");
        sheet.width = left.width;
        sheet.height = left.height;
        const paint = sheet.getContext("2d", { willReadFrequently: true });
        paint.drawImage(left, 0, 0);
        const firstPixels = paint.getImageData(0, 0, left.width, left.height).data;
        paint.clearRect(0, 0, left.width, left.height);
        paint.drawImage(right, 0, 0);
        const secondPixels = paint.getImageData(0, 0, right.width, right.height).data;
        let count = 0;
        for (let i = 0; i < firstPixels.length; i += 4) {
          const delta =
            Math.abs(firstPixels[i] - secondPixels[i]) +
            Math.abs(firstPixels[i + 1] - secondPixels[i + 1]) +
            Math.abs(firstPixels[i + 2] - secondPixels[i + 2]) +
            Math.abs(firstPixels[i + 3] - secondPixels[i + 3]);
          if (delta > 8) count += 1;
        }
        return count;
      },
      [before, after],
    );
  /** Pixels close to one colour, to prove the new artwork was drawn. */
  const stageTint = (shot, [r, g, b], tolerance = 48) =>
    page.evaluate(
      async ([source, channels, limit]) => {
        const image = new Image();
        image.src = `data:image/png;base64,${source}`;
        await image.decode();
        const sheet = document.createElement("canvas");
        sheet.width = image.width;
        sheet.height = image.height;
        const paint = sheet.getContext("2d", { willReadFrequently: true });
        paint.drawImage(image, 0, 0);
        const { data } = paint.getImageData(0, 0, image.width, image.height);
        let count = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (
            Math.abs(data[i] - channels[0]) <= limit &&
            Math.abs(data[i + 1] - channels[1]) <= limit &&
            Math.abs(data[i + 2] - channels[2]) <= limit &&
            data[i + 3] > 200
          )
            count += 1;
        }
        return count;
      },
      [shot, [r, g, b], tolerance],
    );

  const wasm = page.waitForResponse((response) =>
    response.url().endsWith(".wasm"),
  );
  await page.goto(server.resolvedUrls.local[0]);
  assert((await wasm).ok());
  await page.locator(".stage canvas").waitFor();

  /**
   * Save JSON and return the downloaded document. `warning` names the parts the
   * loose-save warning must mention; it is absent when the document's declared
   * paths already match the bound bytes.
   */
  async function saveJson(label, warning) {
    const dialog = warning ? page.waitForEvent("dialog") : null;
    const pending = page.waitForEvent("download");
    await button("Save JSON").click();
    if (dialog) {
      const prompt = await dialog;
      assert.equal(prompt.type(), "confirm");
      for (const part of warning) assert.match(prompt.message(), part);
      await prompt.accept();
    }
    const file = join(dir, `${label}.json`);
    await (await pending).saveAs(file);
    return JSON.parse(await readFile(file, "utf8"));
  }
  const staleWarning = [
    /head holds WEBP bytes but the document names parts\/head\.png/,
    /Export Package ZIP/
  ];


  async function open(path) {
    const chooser = page.waitForEvent("filechooser");
    await button("Open").click();
    await (await chooser).setFiles(path);
    await page.locator(".stage canvas").waitFor();
    await settle();
  }

  async function bind(id, file) {
    if ((await panel.locator("select").inputValue()) !== id)
      await panel.locator("select").selectOption(id);
    const chooser = page.waitForEvent("filechooser");
    await panel.getByRole("button").first().click();
    await (await chooser).setFiles(join(dir, file));
    await settle();
    assert.equal(await panel.locator("select").inputValue(), id);
  }

  // Two synthetic files: an 8×8 PNG for one ID and a WebP for the other, so the
  // replacement covers a same-format byte swap and a format change.
  for (const [name, mime, color] of [
    ["body-new.png", "image/png", "#33cc66"],
    ["head-new.webp", "image/webp", "#cc3366"],
  ]) {
    const data = await page.evaluate(
      ({ mime, color }) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 8;
        const context = canvas.getContext("2d");
        context.fillStyle = color;
        context.fillRect(0, 0, 8, 8);
        return canvas.toDataURL(mime);
      },
      { mime, color },
    );
    assert(data.startsWith(`data:${mime};`));
    await writeFile(join(dir, name), Buffer.from(data.split(",")[1], "base64"));
  }

  // A loose JSON stores texture IDs only, so both declared images start unbound.
  await writeFile(join(dir, "base.json"), JSON.stringify(fixture));
  await open(join(dir, "base.json"));
  await page.getByRole("button", { name: "Setup", exact: true }).click();
  await panel.waitFor();
  assert.match(await footerText(), /2 missing images · Setup/);
  assert.match(await bindingStatus("body"), /Missing/);
  assert.match(await bindingStatus("head"), /Missing/);
  assert.match(await panelText(), /0 \/ 2 bound/);
  const base = await saveJson("base");
  assert.deepEqual(Object.keys(base.textures).sort(), ["body", "head"]);
  assert.deepEqual(attachmentRefs(base), refs);
  assert.deepEqual(base, fixture, "opening a loose rig leaves the document intact");
  await page.screenshot({ path: join(dir, "missing.png") });
  const missingStage = await stageShot();

  // Replace `body`: the ID, the attachment and its asset reference stay put,
  // and only the binding status for the still-unbound `head` remains.
  await bind("body", "body-new.png");
  await panel.getByText("body-new.png").waitFor();
  assert.match(await panelText(), /1 \/ 2 bound/);
  assert.match(await footerText(), /1 missing image · Setup/);
  assert.match(await bindingStatus("body"), /Bound/);
  assert.match(await bindingStatus("head"), /Missing/);
  const replaced = await saveJson("replaced-body");
  assert.deepEqual(replaced.textures, base.textures, "texture IDs and paths survive");
  assert.deepEqual(attachmentRefs(replaced), refs, "rig bindings survive");
  assert.deepEqual(replaced, base, "only the image file changed, not the document");
  report.replaced = await panelText();
  await page.screenshot({ path: join(dir, "replaced.png") });
  // The stage itself must show the replacement, not only the bindings rows.
  const bodyStage = await stageShot();
  const bodyPixels = await stageChanged(missingStage, bodyStage);
  assert.ok(bodyPixels > 0, "binding body redraws the stage");
  const bodyTint = await stageTint(bodyStage, [0x33, 0xcc, 0x66]);
  assert.ok(bodyTint > 0, "the replacement's green body is visible on the stage");
  report.stage = { changed: bodyPixels, green: bodyTint };

  // A replacement is local state: undo at revision zero changes nothing and
  // leaves the new bytes bound.
  await button("Undo").click();
  await settle();
  assert.match(await panelText(), /body-new\.png/);
  assert.deepEqual(await saveJson("undo-no-history"), base);
  assert.match(await footerText(), /1 missing image/);

  // An invalid file is refused, the previous bytes are kept and the count holds.
  const broken = join(dir, "broken.png");
  await writeFile(broken, "not an image");
  const chooser = page.waitForEvent("filechooser");
  await panel.getByRole("button").first().click();
  await (await chooser).setFiles(broken);
  await alert.waitFor();
  assert.match(await alert.innerText(), /Previous image kept/);
  assert.match(await panelText(), /body-new\.png/);
  assert.match(await footerText(), /1 missing image/);
  assert.deepEqual(await saveJson("after-invalid"), base);
  await page.screenshot({ path: join(dir, "invalid.png") });
  const invalidStage = await stageShot();
  assert.equal(
    await stageChanged(bodyStage, invalidStage),
    0,
    "the refused file leaves the stage as it was",
  );

  // Bind the remaining WebP: a format change keeps the declared ID in the
  // document while the saved package allocates a path for the new bytes.
  await bind("head", "head-new.webp");
  await panel.getByText("head-new.webp").waitFor();
  assert.match(await panelText(), /2 \/ 2 bound/);
  assert.equal((await footerText()).includes("missing image"), false);
  assert.match(await bindingStatus("body"), /Bound/);
  assert.match(await bindingStatus("head"), /Bound/);
  const headStage = await stageShot();
  assert.ok(
    (await stageChanged(bodyStage, headStage)) > 0,
    "binding head draws the second part on the stage",
  );

  // A loose save cannot rename the declared path, so it warns before a
  // format-changed replacement would leave that path stale. Dismissing the
  // warning writes nothing and keeps the project open and unsaved.
  const warning = page.waitForEvent("dialog");
  await button("Save JSON").click();
  const prompt = await warning;
  assert.equal(prompt.type(), "confirm");
  for (const part of staleWarning) assert.match(prompt.message(), part);
  await prompt.dismiss();
  await settle();
  assert.match(await panelText(), /2 \/ 2 bound/);
  assert.match(await footerText(), /Unsaved changes/);
  // Accepting it writes the document alone, exactly as the warning says.
  const bound = await saveJson("bound", staleWarning);
  assert.deepEqual(bound.textures, base.textures, "loose JSON keeps the IDs");
  assert.deepEqual(attachmentRefs(bound), refs);
  report.bound = (await panel.innerText()).replaceAll("\n", " | ");

  // A document edit remains one undo step and does not disturb the bindings.
  await page.locator(".tree").getByText("Body", { exact: true }).click();
  const skeleton = page.locator(".skeletonEdit");
  const worldX = skeleton.getByRole("spinbutton", { name: "World X", exact: true });
  // Place one rig child with the mounted Setup control, away from the parent
  // origin that the panel refuses, and keep the whole edit as one revision.
  await worldX.fill(String(Number(await worldX.inputValue()) + 40));
  await button("Place joint").click();
  await settle();
  assert.notDeepEqual(await saveJson("edited", staleWarning), base, "the bone edit changed the document");
  await button("Undo").click();
  await settle();
  assert.deepEqual(await saveJson("edited-undo", staleWarning), base);
  assert.match(await panelText(), /2 \/ 2 bound/);
  assert.match(await panelText(), /body-new\.png/);
  await panel.locator("select").selectOption("head");
  await settle();
  assert.match(await panelText(), /head-new\.webp/);
  assert.match(await bindingStatus("body"), /Bound/);
  assert.match(await bindingStatus("head"), /Bound/);

  // The package keeps both files, so reopening it restores the same IDs with
  // artwork bound and both bindings reporting their file.
  const zipPending = page.waitForEvent("download");
  await button("Project").click();
  await page.getByRole("menuitem", { name: "Export Package ZIP" }).click();
  const zip = join(dir, "package.zip");
  await (await zipPending).saveAs(zip);
  const archive = unzipSync(new Uint8Array(await readFile(zip)));
  const entries = Object.keys(archive).sort();
  assert(entries.includes("parts/body.png"), entries.join(", "));
  assert(entries.includes("textures/head.webp"), entries.join(", "));
  // The package carries the replacement bytes, not the fixture's own part.
  assert.deepEqual(
    [...archive["textures/head.webp"]],
    [...(await readFile(join(dir, "head-new.webp")))],
  );
  assert.notDeepEqual(
    [...archive["parts/body.png"]],
    [...(await readFile("tests/fixtures/textured/parts/body.png"))],
  );
  assert.deepEqual(
    [...archive["parts/body.png"]],
    [...(await readFile(join(dir, "body-new.png")))],
  );
  report.entries = entries;

  const zipChooser = page.waitForEvent("filechooser");
  await button("Project").click();
  await page.getByRole("menuitem", { name: "Open Package" }).click();
  await (await zipChooser).setFiles(zip);
  await page.locator(".stage canvas").waitFor();
  await settle();
  await page.getByRole("button", { name: "Setup", exact: true }).click();
  await panel.waitFor();
  assert.match(await panelText(), /2 \/ 2 bound/);
  // The package names files by the save plan, so the ID survives the rename.
  assert.match(await panelText(), /body\.png/);
  await panel.locator("select").selectOption("head");
  await settle();
  assert.match(await panelText(), /head\.webp/);
  assert.match(await bindingStatus("body"), /Bound/);
  assert.match(await bindingStatus("head"), /Bound/);
  assert.equal((await footerText()).includes("missing image"), false);
  await page.screenshot({ path: join(dir, "reopened.png") });

  const reopened = await saveJson("reopened");
  assert.deepEqual(Object.keys(reopened.textures).sort(), ["body", "head"]);
  assert.deepEqual(attachmentRefs(reopened), refs);
  assert.equal(reopened.textures.body, declared.body, "a same-format part keeps its path");
  assert.match(reopened.textures.head, /\.webp$/, "the format change allocates a WebP path");
  report.reopened = reopened.textures;
  // An SVG is rasterized to PNG at its own viewport, so a declared `.png` path
  // stays truthful: the loose save needs no warning and the package carries
  // exact PNG bytes under that path.
  const svg = join(dir, "body-art.svg");
  await writeFile(
    svg,
    '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="10" viewBox="0 0 12 10">' +
      '<rect width="12" height="10" fill="#ff8800"/></svg>',
  );
  await bind("body", "body-art.svg");
  await panel.getByText("body-art.png").waitFor();
  assert.match(await panelText(), /2 \/ 2 bound/);
  const svgLoose = await saveJson("svg-loose");
  assert.deepEqual(svgLoose.textures, reopened.textures, "a rasterized SVG keeps a PNG path");
  assert.deepEqual(attachmentRefs(svgLoose), refs);

  const svgZipPending = page.waitForEvent("download");
  await button("Project").click();
  await page.getByRole("menuitem", { name: "Export Package ZIP" }).click();
  const svgZip = join(dir, "package-svg.zip");
  await (await svgZipPending).saveAs(svgZip);
  const svgArchive = unzipSync(new Uint8Array(await readFile(svgZip)));
  const raster = svgArchive[reopened.textures.body];
  assert(raster, Object.keys(svgArchive).join(", "));
  assert.deepEqual(
    [...raster.subarray(0, 8)],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    "the package carries PNG bytes for the SVG",
  );
  const rasterView = new DataView(raster.buffer, raster.byteOffset, raster.byteLength);
  assert.equal(rasterView.getUint32(16), 12, "rasterized width");
  assert.equal(rasterView.getUint32(20), 10, "rasterized height");
  assert.notDeepEqual(
    [...raster],
    [...(await readFile("tests/fixtures/textured/parts/body.png"))],
  );
  assert.deepEqual(
    [...svgArchive[reopened.textures.head]],
    [...(await readFile(join(dir, "head-new.webp")))],
  );

  // Reopen that package and then its loose document: the package restores the
  // rasterized bytes, the loose document keeps IDs and paths but no bytes.
  const svgChooser = page.waitForEvent("filechooser");
  await button("Project").click();
  await page.getByRole("menuitem", { name: "Open Package" }).click();
  await (await svgChooser).setFiles(svgZip);
  await page.locator(".stage canvas").waitFor();
  await settle();
  await page.getByRole("button", { name: "Setup", exact: true }).click();
  await panel.waitFor();
  assert.match(await panelText(), /2 \/ 2 bound/);
  assert.match(await panelText(), /Bound body\.png/);
  assert.match(await bindingStatus("body"), /Bound/);

  await open(join(dir, "bound.json"));
  await page.getByRole("button", { name: "Setup", exact: true }).click();
  await panel.waitFor();
  assert.match(await panelText(), /0 \/ 2 bound/);
  assert.match(await footerText(), /2 missing images/);
  const looseAgain = await saveJson("loose-reopen");
  assert.deepEqual(looseAgain.textures, base.textures);
  assert.deepEqual(attachmentRefs(looseAgain), refs);
  report.svg = { path: reopened.textures.body, bytes: raster.byteLength };


  assert.deepEqual(errors, []);
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  await server.close();
}
