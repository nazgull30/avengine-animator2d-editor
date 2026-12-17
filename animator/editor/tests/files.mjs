import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/files.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const server = await preview({
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
  });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error(error);
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const rotation = page.getByRole("spinbutton", { name: "Rotation" });
  const slider = page.getByRole("slider");
  const capture = async (label) => {
    await page.locator(".stage canvas").waitFor();
    await page.screenshot({ path: `${dir}/1280x720-${label}.png` });
  };
  // An open keeps working after the file chooser resolves: the previous
  // document stays editable and the "Open" button is enabled again before the
  // new document is committed. The committed document name is the read's own
  // finish marker for a rename, and a rejected read reports at the same late
  // point, so both are awaited instead of assuming the previous document.
  const nameShown = (name) =>
    page.waitForFunction(
      (wanted) => document.querySelector(".documentName")?.title === wanted,
      name,
    );
  const open = async (file, options = {}) => {
    const picker = page.waitForEvent("filechooser");
    const ask = options.action && page.waitForEvent("dialog");
    await button("Open").click();
    await (await picker).setFiles(file);
    let message;
    if (ask) {
      const dialog = await ask;
      message = dialog.message();
      await dialog[options.action]();
    }
    if (options.as) await nameShown(options.as);
    await button("Open").waitFor();
    console.log(
      "opened or rejected",
      file.name ?? file,
      await page.locator("footer").innerText(),
    );
    return message;
  };
  const json = (doc, name = "rig.json") => ({
    name,
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(doc)),
  });
  const key = async () => {
    await page.locator(".tree").getByText("Upper arm.R").click();
    const box = await slider.boundingBox();
    await page.mouse.click(box.x + (box.width * 18) / 48, box.y + 10);
    return rotation.inputValue();
  };
  await page.goto(server.resolvedUrls.local[0]);
  await capture("orbit");
  assert.equal(await key(), "91");
  await rotation.fill("23");
  await rotation.press("Enter");
  await page.getByText("Unsaved changes", { exact: false }).last().waitFor();
  const guarded = () =>
    page.evaluate(
      () =>
        !window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    );
  assert(await guarded());
  await capture("edited");
  const rig = "../crates/schema/tests/fixtures/rig_v1";
  const original = JSON.parse(await readFile(`${rig}.json`, "utf8"));
  // Keep the alternate camera and editing cases independent of the solver.
  const fixture = { ...original, constraints: [] };
  const discard = await open(json(fixture), {
    action: "dismiss",
    message: /Discard unsaved changes and open rig\.json\?/,
  });
  assert.match(discard, /Discard unsaved changes/);
  assert.equal(await rotation.inputValue(), "23");
  await open({
    name: "bad.ron",
    mimeType: "text/plain",
    buffer: Buffer.from("("),
  });
  assert.match(
    await page.getByRole("alert").innerText(),
    /Cannot open bad.ron/,
  );
  assert.equal(await rotation.inputValue(), "23");
  await capture("rejected");
  await button("Undo").click();
  assert.equal(await rotation.inputValue(), "91");
  await open(json({ schema_version: 1 }));
  await button("Redo").click();
  assert.equal(await rotation.inputValue(), "23");
  const downloads = [];
  for (const format of ["RON", "JSON"]) {
    const pending = page.waitForEvent("download");
    await button(`Save ${format}`).click();
    const download = await pending;
    assert.equal(download.suggestedFilename(), `orbit.${format.toLowerCase()}`);
    const path = `${dir}/${download.suggestedFilename()}`;
    await download.saveAs(path);
    downloads.push(path);
    assert.doesNotMatch(await page.locator("footer").innerText(), /Unsaved/);
  }
  assert.equal(await guarded(), false);
  for (const path of downloads) {
    await open(path, { as: path.split("/").pop() });
    assert.equal(await slider.getAttribute("aria-valuenow"), "0");
    assert.equal(await key(), "23");
    await capture(path.endsWith("ron") ? "ron" : "json");
  }
  const stage = page.locator(".stage canvas");
  const zoom = button("Zoom in").locator("../code");
  const waitFit = async () => {
    await stage.waitFor();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[aria-label="Zoom in"]')
          .parentElement.querySelector("code").textContent !== "100%",
    );
  };
  // A canvas screenshot includes the SVG handles and the grid above it. The
  // selected marker is a mint ring around the joint. Its integer bounds are
  // biased by up to a pixel where the grid and amber target clip the cardinal
  // pixels, so fit the visible outer ring to a circle and return the fitted
  // center in CSS pixels. The tip is along local +X.
  const markerCenter = async () =>
    page.evaluate(async (png) => {
      const image = await createImageBitmap(new Blob([png]));
      const { width, height } = image;
      const ctx = new OffscreenCanvas(width, height).getContext("2d");
      ctx.drawImage(image, 0, 0);
      image.close();
      const { data } = ctx.getImageData(0, 0, width, height);
      const points = [];
      let left = width, right = 0, top = height, bottom = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] === 101 && data[i + 1] === 255 && data[i + 2] === 207) {
          const x = (i / 4) % width, y = Math.floor(i / 4 / width);
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
          points.push([x, y]);
        }
      }
      if (points.length < 40) throw new Error("Missing selected joint marker");
      const seedX = (left + right) / 2, seedY = (top + bottom) / 2;
      const ring = points.filter(([x, y]) => {
        const distance = Math.hypot(x - seedX, y - seedY);
        return distance >= 9.5 && distance <= 12.5;
      });
      if (ring.length < 20) throw new Error("Marker ring is too clipped to measure");
      // Kasa circle fit: x^2 + y^2 = a*x + b*y + c, center (a/2, b/2).
      let Sx = 0, Sy = 0, Sxx = 0, Syy = 0, Sxy = 0, Sxz = 0, Syz = 0, Sz = 0;
      for (const [x, y] of ring) {
        const z = x * x + y * y;
        Sx += x; Sy += y; Sxx += x * x; Syy += y * y; Sxy += x * y;
        Sxz += x * z; Syz += y * z; Sz += z;
      }
      const n = ring.length;
      const matrix = [[Sxx, Sxy, Sx], [Sxy, Syy, Sy], [Sx, Sy, n]];
      const rhs = [Sxz, Syz, Sz];
      const det = (m) =>
        m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
        m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
        m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
      const scale = det(matrix);
      if (!scale) throw new Error("Degenerate marker ring fit");
      const solve = (column) =>
        det(matrix.map((row, i) => row.map((v, j) => (j === column ? rhs[i] : v)))) / scale;
      return { x: solve(0) / 2 + 0.5, y: solve(1) / 2 + 0.5 };
    }, new Uint8Array(await stage.screenshot()));
  const selectJoint = (name) =>
    page.locator(".tree").getByText(name, { exact: true }).click();
  const arm = original.skeleton.nodes.find((node) => node.id === "arm");
  const armTrack = original.clips[0].transform_tracks.find(
    (track) => track.node === arm.id,
  );
  const authoredDeg = (armTrack.rotation[0].value * 180) / Math.PI;
  const exportJson = async (label) => {
    const pending = page.waitForEvent("download");
    await button("Save JSON").click();
    const path = `${dir}/${label}.json`;
    await (await pending).saveAs(path);
    return readFile(path, "utf8");
  };
  const untouched = async () => {
    const status = await page.locator("footer").innerText();
    await rotation.focus();
    await rotation.blur();
    await rotation.focus();
    await rotation.press("Enter");
    assert.equal(await page.locator("footer").innerText(), status);
    assert(!(await guarded()));
  };
  const source = page
    .locator(".field")
    .filter({ has: rotation })
    .locator("small");
  for (const ext of ["json", "ron"]) {
    await open(`${rig}.${ext}`, { as: `rig_v1.${ext}` });
    await waitFit();
    assert.equal(await page.getByRole("alert").count(), 0);
    assert.equal(await slider.getAttribute("aria-valuenow"), "0");
    const before = await exportJson(`${ext}-before`);
    await selectJoint("Body");
    assert.equal(await source.innerText(), "Sampled");
    const bodyDeg = Number(await rotation.inputValue());
    await untouched();
    await selectJoint("Arm");
    assert.equal(await source.innerText(), "Key");
    assert.equal(authoredDeg, 0);
    assert.equal(await rotation.inputValue(), "0");
    const solved = page.getByLabel("Solved local Rotation");
    const armDeg = Number(
      (await solved.innerText()).match(/-?\d+(?:\.\d+)?/)[0],
    );
    assert.equal(armDeg, -32.9159);
    await untouched();
    assert.equal(await exportJson(`${ext}-untouched`), before);
    await rotation.fill("17");
    await rotation.press("Enter");
    assert.equal(await rotation.inputValue(), "17");
    assert(await guarded());
    const edited = JSON.parse(await exportJson(`${ext}-edited`));
    const expected = JSON.parse(before);
    expected.clips[0].transform_tracks.find(
      (t) => t.node === arm.id,
    ).rotation[0].value = (17 * Math.PI) / 180;
    assert.deepEqual(edited, expected);
    await button("Undo").click();
    assert.equal(await rotation.inputValue(), "0");
    assert.equal(await exportJson(`${ext}-undo`), before);
    const elbow = await markerCenter();
    await capture(`ik-${ext}-arm`);
    await selectJoint("IK Target");
    const goal = await markerCenter();
    await capture(`ik-${ext}-goal`);
    const angle = ((bodyDeg + armDeg) * Math.PI) / 180;
    const length = (arm.length * parseFloat(await zoom.innerText())) / 100;
    const errorPx = Math.hypot(
      elbow.x + length * Math.cos(angle) - goal.x,
      elbow.y - length * Math.sin(angle) - goal.y,
    );
    console.log({ ext, authoredDeg, bodyDeg, armDeg, elbow, goal, errorPx });
    assert(errorPx < 1, `${ext} IK tip missed target by ${errorPx}px`);
    await button("Last frame").click(); // Next open must reset the playhead.
  }
  await open(json(fixture), { as: "rig.json" });
  assert.equal(await slider.getAttribute("aria-valuemax"), "24");
  await waitFit();
  await capture("rig-default");
  const initialZoom = parseFloat(await zoom.innerText());
  assert(initialZoom > 300);
  const box = await stage.boundingBox();
  const cx = box.x + box.width / 2,
    cy = box.y + box.height / 2;
  await page.mouse.click(cx - 45, cy);
  assert.equal(await page.locator(".identity small").innerText(), "body");
  const fitted = await stage.screenshot();
  await page.keyboard.down("Alt");
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 70, cy + 40, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Alt");
  assert(!fitted.equals(await stage.screenshot()), "pan");
  await page.mouse.wheel(0, -120);
  await page.waitForFunction(
    (before) =>
      parseFloat(
        document
          .querySelector('[aria-label="Zoom in"]')
          .parentElement.querySelector("code").textContent,
      ) > before,
    initialZoom,
  );
  const moved = await stage.evaluate((el) => el.parentElement.style.cssText);
  await button("Play").click();
  await page.waitForFunction(
    () =>
      document.querySelector("[role=slider]").getAttribute("aria-valuenow") !==
      "0",
  );
  await button("Pause").click();
  assert.equal(
    await stage.evaluate((el) => el.parentElement.style.cssText),
    moved,
  );
  await button("Last frame").click();
  await rotation.fill("35");
  await rotation.press("Enter");
  assert.equal(
    await stage.evaluate((el) => el.parentElement.style.cssText),
    moved,
  );
  await button("Undo").click();
  await button("First frame").click();
  await button("Fit").click();
  assert(fitted.equals(await stage.screenshot()), "fit restores camera");
  const scaled = structuredClone(fixture);
  scaled.units.pixels_per_unit = 32;
  scaled.skeleton.nodes[0].local.translation = { x: 100, y: -70 };
  const scaledArm = scaled.clips[0].transform_tracks.find(
    (t) => t.node === arm.id,
  );
  scaledArm.scale[0].value.x = 1.000012345;
  await open(json(scaled));
  await waitFit();
  await selectJoint("Arm");
  assert.match(await page.locator(".properties dl").innerText(), /1\.2 u/);
  assert.equal(await page.locator(".field-value").first().innerText(), "u");
  await capture("scaled");
  const scaleY = page.getByRole("spinbutton", { name: "Scale Y" });
  await scaleY.fill("1.7");
  await scaleY.press("Enter");
  const vectorEdit = JSON.parse(await exportJson("vector-edit"));
  assert.deepEqual(
    vectorEdit.clips[0].transform_tracks.find((t) => t.node === arm.id)
      .scale[0],
    {
      ...armTrack.scale[0],
      value: { x: scaledArm.scale[0].value.x, y: 1.7 },
    },
  );
  const scaledZoom = parseFloat(await zoom.innerText());
  assert(Math.abs((scaledZoom * 32) / initialZoom - 1) < 0.01);
  // A 1000x parent transform should change the zoom, not handle size.
  scaled.skeleton.nodes[0].local.scale = { x: 1000, y: 1000 };
  await open(json(scaled, "large.json"), { as: "large.json" });
  await waitFit();
  const largeZoom = parseFloat(await zoom.innerText());
  assert(Math.abs((largeZoom * 1000) / scaledZoom - 1) < 0.01);
  // The target has no geometry. Click just outside its visible dot.
  const scale = (box.height - 96) / 2.25;
  await page.mouse.click(
    cx + (1.5 - 0.525) * scale + 8,
    cy + (1.125 - 0.5) * scale,
  );
  assert.equal(await page.locator(".identity small").innerText(), "ik_target");
  await capture("large");
  console.log({ initialZoom, scaledZoom, largeZoom, box });
  await page.getByLabel("Skin", { exact: true }).selectOption("alt");
  await button("Fit").click();
  await capture("rig");
  fixture.clips.push({
    ...fixture.clips[0],
    id: "still",
    name: "Still",
    duration_s: 0.03,
    looping: false,
    transform_tracks: [],
    attachment_tracks: [],
    draw_order_tracks: [],
    events: [],
  });
  await open(json(fixture));
  // A reopened document with the same name has no visible identity, so wait for
  // its own clip list before driving it.
  const clips = page.getByLabel("Clip", { exact: true });
  await clips.locator('option[value="still"]').waitFor({ state: "attached" });
  await button("Last frame").click();
  await clips.selectOption("still");
  assert.equal(await slider.getAttribute("aria-valuemax"), "1");
  assert.equal(await slider.getAttribute("aria-valuenow"), "0");
  await button("Last frame").click();
  assert.equal(await slider.getAttribute("aria-valuenow"), "1");
  fixture.clips = [];
  const kind = fixture.skins[0].slots[0].attachments[0].kind;
  Object.assign(kind, { kind: "image", asset: "body.png", region: null });
  await open(json(fixture));
  await page.getByText(/No clips/).waitFor();
  assert.equal(await slider.count(), 0);
  await button("1 missing image · Setup").click();
  await page.locator('input[accept^="image/png"]').setInputFiles({
    name: "body.png",
    mimeType: "image/png",
    buffer: await page.screenshot({
      clip: { x: 0, y: 0, width: 16, height: 16 },
    }),
  });
  await page.locator('.ib-status[data-bound="true"]').waitFor();
  // A local image binding is an unsaved change of its own, so reopening the
  // same document asks before the binding is cleared.
  const cleared = await open(json(fixture), {
    action: "accept",
    message: /Local image bindings will be cleared\./,
  });
  assert.match(cleared, /bindings will be cleared/);
  await button("1 missing image · Setup").waitFor();
  await capture("no-clips");
  assert.deepEqual(errors, []);
  console.log(
    "Both exports reopened, history preserved, alternate clips/skins and image reset passed.",
  );
} finally {
  await browser?.close();
  await server.close();
}
